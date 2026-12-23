import http from 'node:http'
import { Request as NodeFetchRequest, Headers as NodeFetchHeaders } from 'node-fetch'

/**
 * 把内置弹幕服务（上游 danmu_api 的 fetch 风格 worker）接到 Fastify 上。
 *
 * 上游的入口是 handleRequestWithTrace(webRequest, env, platform, clientIp)：
 * 入参是标准 Request、出参是标准 Response，本身不带服务器。
 * 所以这里只在协议层做一次转换，业务逻辑一行都不用改：
 *
 *   播放器/浏览器 → Fastify(/danmaku、/api/v2/*) → Request → worker → Response → 回包
 *
 * 另外支持可选独立端口：配置 danmu.service.port > 0 时再起一个 http 监听，
 * 保持了原实现「本机 9321」的用法，但它和主服务是同一份代码、同一份缓存。
 */

const WebRequest = typeof globalThis.Request === 'function' ? globalThis.Request : NodeFetchRequest
const WebHeaders = typeof globalThis.Headers === 'function' ? globalThis.Headers : NodeFetchHeaders

/** 逐跳头不能透传：透传了 Transfer-Encoding/Content-Length 会让 fastify 自己再算一遍 */
const HOP_HEADERS = new Set([
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
    'te', 'trailer', 'transfer-encoding', 'upgrade',
    'content-length', 'host', 'accept-encoding',
])

const hasBody = (method) => !['GET', 'HEAD'].includes(String(method || 'GET').toUpperCase())

const clientIpOf = (request) => {
    const forwarded = request?.headers?.['x-forwarded-for']
    if (forwarded) return String(forwarded).split(',')[0].trim()
    return request?.ip || request?.raw?.socket?.remoteAddress || '127.0.0.1'
}

/**
 * 回包里的绝对地址（上游 /danmaku 会拼 /api/v2/comment/... 这种链接）取请求自身的 Host，
 * 这样电视盒用 192.168.x.x 访问时拿到的也是 192.168.x.x，不会变成 127.0.0.1。
 */
const originOf = (request) => {
    const host = request?.headers?.host
    if (host && /^[A-Za-z0-9._\-:\[\]]+$/.test(host)) return `http://${host}`
    return 'http://127.0.0.1'
}

const toWebRequest = (request, origin = originOf(request)) => {
    const url = new URL(request.raw?.url || request.url || '/', origin)
    const headers = new WebHeaders()
    for (const [key, value] of Object.entries(request.headers || {})) {
        if (value === undefined || value === null) continue
        if (HOP_HEADERS.has(key.toLowerCase())) continue
        if (Array.isArray(value)) value.forEach(item => headers.append(key, String(item)))
        else headers.set(key, String(value))
    }
    const method = String(request.method || 'GET').toUpperCase()
    let body
    if (hasBody(method)) {
        const raw = request.body
        if (typeof raw === 'string' || Buffer.isBuffer(raw)) {
            body = raw
        } else if (raw !== undefined && raw !== null) {
            body = JSON.stringify(raw)
            if (!headers.has('content-type')) headers.set('content-type', 'application/json')
        }
    }
    return new WebRequest(url.toString(), {method, headers, body, redirect: 'manual'})
}

const sendWebResponse = async (reply, webResponse) => {
    reply.code(webResponse.status || 200)
    webResponse.headers.forEach((value, key) => {
        if (!HOP_HEADERS.has(key.toLowerCase())) reply.header(key, value)
    })
    const buffer = Buffer.from(await webResponse.arrayBuffer())
    return reply.send(buffer)
}

const EMPTY_DANMU = '<?xml version="1.0" encoding="UTF-8"?><i/>'

/**
 * 注册对外路由。
 *
 * 播放器侧真正会用到的是这几个：
 *   GET  /danmaku?name=&episode=            上游搜索并返回候选条目（json）或直接弹幕
 *   GET  /api/v2/fongmi/danmaku?name=&episode=  Fongmi/TVBox 兼容入口
 *   GET  /api/v2/search/episodes?anime=     本项目 /danmu-proxy 自动匹配用的接口
 *   GET  /api/v2/comment/{id}?format=xml    真正取弹幕 XML
 */
export const mountDanmuRoutes = (fastify, {handle}) => {
    const handler = async (request, reply) => {
        try {
            const webRequest = toWebRequest(request)
            const webResponse = await handle(webRequest, clientIpOf(request))
            return await sendWebResponse(reply, webResponse)
        } catch (e) {
            console.error('[danmu] 内置弹幕服务请求失败:', request.url, e?.message || e)
            if (String(request.url || '').includes('/danmaku')) {
                reply.header('Content-Type', 'application/json; charset=utf-8')
                return reply.code(502).send(JSON.stringify({
                    errorCode: 1,
                    success: false,
                    errorMessage: e?.message || '内置弹幕服务异常',
                }))
            }
            return reply.code(502).send(EMPTY_DANMU)
        }
    }
    fastify.all('/danmaku', handler)
    fastify.all('/danmaku/*', handler)
    fastify.all('/api/v2', handler)
    fastify.all('/api/v2/*', handler)
    // Arcane / danmu_api 客户端自动弹幕链路会在地址前拼 token（如 /87654321/api/v2/match、
    // /87654321/api/config、/87654321/api/v2/comment/{id}），token 剥离与校验由 worker 自己做。
    // 这里必须把带 token 前缀的路径也接进来，否则会被 Fastify 直接 404，导致自动匹配/推送失效
    // （手动搜索走 /danmu-proxy 不带 token，所以此前看不出问题）。
    fastify.all('/api', handler)
    fastify.all('/api/*', handler)
    fastify.all('/:token/api', handler)
    fastify.all('/:token/api/*', handler)
    fastify.all('/:token/danmaku', handler)
    fastify.all('/:token/danmaku/*', handler)
}

const readNodeBody = (req) => new Promise((resolve) => {
    if (!hasBody(req.method)) return resolve(undefined)
    const chunks = []
    req.on('data', chunk => chunks.push(chunk))
    req.on('end', () => resolve(chunks.length ? Buffer.concat(chunks) : undefined))
    req.on('error', () => resolve(undefined))
})

/**
 * 独立端口监听（可选）。用于兼容「本机 9321」的老用法：
 * 有些播放器/工具是直接写死 http://<ip>:9321 的。
 */
export const startStandaloneServer = async (cfg, handle) => {
    const server = http.createServer(async (req, res) => {
        try {
            const origin = `http://${req.headers.host || `127.0.0.1:${cfg.port}`}`
            const url = new URL(req.url || '/', origin)
            const headers = new WebHeaders()
            for (const [key, value] of Object.entries(req.headers || {})) {
                if (value === undefined) continue
                if (HOP_HEADERS.has(key.toLowerCase())) continue
                if (Array.isArray(value)) value.forEach(item => headers.append(key, String(item)))
                else headers.set(key, String(value))
            }
            const body = await readNodeBody(req)
            const webRequest = new WebRequest(url.toString(), {
                method: String(req.method || 'GET').toUpperCase(),
                headers,
                body,
                redirect: 'manual',
            })
            const webResponse = await handle(webRequest, req.socket?.remoteAddress || '127.0.0.1')
            res.statusCode = webResponse.status || 200
            webResponse.headers.forEach((value, key) => {
                if (!HOP_HEADERS.has(key.toLowerCase())) res.setHeader(key, value)
            })
            res.end(Buffer.from(await webResponse.arrayBuffer()))
        } catch (e) {
            console.error('[danmu] 独立端口请求失败:', e?.message || e)
            res.statusCode = 502
            res.end(EMPTY_DANMU)
        }
    })
    await new Promise((resolve, reject) => {
        const onError = (error) => reject(error)
        server.once('error', onError)
        server.listen(cfg.port, '0.0.0.0', () => {
            server.off('error', onError)
            resolve()
        })
    })
    server.on('error', (error) => {
        console.error(`[danmu] 内置弹幕服务 ${cfg.port} 端口异常:`, error?.message || error)
    })
    return server
}
