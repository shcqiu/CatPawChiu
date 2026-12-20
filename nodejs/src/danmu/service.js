import fs from 'fs'
import {
    getServiceConfig,
    getServiceConfigSync,
    buildHandlerEnv,
    getServiceBaseUrl,
    getServiceLoopbackUrl,
    getMainServerPort,
} from './config.js'
import { mountDanmuRoutes, startStandaloneServer } from './bridge.js'

/**
 * 内置弹幕服务（上游 huangxd-/danmu_api）的接入层。
 *
 * 目标：让本项目自己就能提供弹幕能力，不再依赖上游那种外挂包里的独立服务。
 * 一份服务同时挂在两条链路上：
 *   1. 主服务（9988）：/danmaku、/api/v2/fongmi/danmaku、/api/v2/*，跨设备可直接访问；
 *   2. 可选独立端口（danmu.service.port，例如 9321）：兼容写死端口的播放器。
 * 播放侧的 messageToDart / danmuPush 推送链路保持原样，只是弹幕来源换成了自己的服务。
 */
const state = {
    registered: false,
    enabled: false,
    cfg: null,
    error: '',
    errorAt: 0,
    startedAt: 0,
    standalone: null,
}

let handler = null

const ensureCacheDir = async (dir) => {
    try {
        await fs.promises.mkdir(dir, {recursive: true})
        await fs.promises.mkdir(`${dir}/local-danmu`, {recursive: true})
        return true
    } catch (e) {
        console.error('[danmu] 创建缓存目录失败:', dir, e?.message || e)
        return false
    }
}

const loadHandler = async (cfg) => {
    // 动态引入：服务关闭时不必把上游 worker 拉起来，也就不会读 env / 建缓存
    const worker = await import('../danmu-service/worker.js')
    if (typeof worker.handleRequestWithTrace !== 'function') {
        throw new Error('danmu-service worker 缺少 handleRequestWithTrace')
    }
    // 上游的缓存工具直接读 process.env.DANMU_CACHE_DIR（见 utils/cache-util.js 的移植补丁）
    process.env.DANMU_CACHE_DIR = cfg.cacheDir
    const env = buildHandlerEnv(cfg)
    return (request, clientIp) => worker.handleRequestWithTrace(request, env, 'node', clientIp)
}

const closeStandalone = async () => {
    const server = state.standalone
    state.standalone = null
    if (!server) return
    await new Promise((resolve) => server.close(() => resolve()))
}

/**
 * 启动内置弹幕服务并把路由挂到 fastify 上。
 * 失败不阻塞整个配置服务：记下原因，/danmu/service 里能查到。
 */
export const registerDanmuService = async (fastify, server) => {
    const cfg = await getServiceConfig(server)
    state.cfg = cfg
    state.error = ''
    state.enabled = false
    if (!cfg.enabled) {
        console.log('[danmu] 内置弹幕服务已关闭（danmu.service.enabled=false）')
        state.registered = true
        return state
    }
    try {
        await ensureCacheDir(cfg.cacheDir)
        handler = await loadHandler(cfg)
        mountDanmuRoutes(fastify, {handle: handler})
        // 路由挂上就算就绪：这时已经能出弹幕了。主服务还没 listen，地址算不出来是正常的，
        // 不能因为算地址失败就把整个服务判成「没起来」（之前就是这么误报的）。
        state.enabled = true
        state.startedAt = Date.now()
        state.error = ''
        state.errorAt = 0
        // 健康探测：配置页用它判断「服务是不是真的在跑」，不依赖启动快照里的 enabled
        fastify.get('/danmu/service/health', async (request, reply) => {
            reply.send({code: 0, data: {ok: true, at: Date.now(), startedAt: state.startedAt}})
        })
        if (cfg.port > 0) {
            try {
                state.standalone = await startStandaloneServer(cfg, handler)
                console.log(`[danmu] 内置弹幕服务独立端口已监听: ${cfg.port}`)
            } catch (e) {
                // 端口被占（老版本可能还占着 9321）时退回只走主服务，不影响功能
                state.error = `独立端口 ${cfg.port} 监听失败：${e?.message || e}`
                console.error('[danmu]', state.error)
            }
        }
        fastify.addHook('onClose', async () => {
            await closeStandalone()
        })
        let readyUrl = ''
        try {
            readyUrl = getServiceBaseUrl(cfg, server)
        } catch (e) {
            readyUrl = '（待主服务监听后确定）'
        }
        console.log(`[danmu] 内置弹幕服务已就绪: ${readyUrl}`)
    } catch (e) {
        state.enabled = false
        state.error = e?.message || String(e)
        state.errorAt = Date.now()
        console.error('[danmu] 内置弹幕服务启动失败:', state.error)
    }
    state.registered = true
    return state
}

/** 状态查询：配置页/排障时看这个就够了，令牌只回显掩码 */
export const getDanmuServiceStatus = (server) => {
    const cfg = state.cfg || getServiceConfigSync(server)
    const maskToken = cfg.token ? `${cfg.token.slice(0, 2)}****${cfg.token.slice(-2)}` : ''
    return {
        enabled: state.enabled,
        configured: cfg.enabled,
        // 启动时读到的配置值（state.cfg 是启动快照，重启后才会刷新）
        configEnabled: state.cfg ? Boolean(state.cfg.enabled) : null,
        registered: state.registered,
        error: state.error,
        errorAt: state.errorAt,
        healthRoute: '/danmu/service/health',
        upstream: 'huangxd-/danmu_api',
        baseUrl: getServiceBaseUrl(cfg, server),
        loopbackUrl: getServiceLoopbackUrl(cfg, server),
        mainPort: getMainServerPort(server),
        standalonePort: cfg.port > 0 ? cfg.port : 0,
        standaloneRunning: Boolean(state.standalone),
        routes: ['/danmaku', '/api/v2/fongmi/danmaku', '/api/v2/search/episodes', '/api/v2/comment/{id}', '/danmu-proxy', '/bili-danmu'],
        token: maskToken,
        otherServer: cfg.otherServer,
        sourceOrder: cfg.sourceOrder,
        cacheDir: cfg.cacheDir,
        localCacheEnabled: cfg.localCacheEnabled,
        startedAt: state.startedAt,
    }
}

const isBuiltinEntry = (item) => Boolean(item) && (item.builtin === true || String(item.name || '') === '内置')

/**
 * 把「内置」这一条弹幕源地址写进 danmu.urls。
 *
 * 为什么要动态改写：地址里的端口要等 fastify listen 之后才知道（默认 9988，被占会 +1），
 * 而且局域网 IP 每台机器都不一样，写死在 index.config.js 里必然出错。
 * 只覆盖标记为「内置」的那一条，用户自己加的其它弹幕源保持原样。
 * 服务关掉/启动失败时把这条摘掉，免得播放器去请求一个死地址。
 */
export const withBuiltinDanmuUrls = (danmu, server) => {
    const cfg = state.cfg || getServiceConfigSync(server)
    const base = {...(danmu || {})}
    const urls = Array.isArray(base.urls)
        ? base.urls.filter(item => item && typeof item === 'object').map(item => ({...item}))
        : []
    const running = state.registered ? state.enabled : cfg.enabled
    if (!running) {
        return {...base, urls: urls.filter(item => !isBuiltinEntry(item))}
    }
    const entry = {
        address: getServiceBaseUrl(cfg, server),
        // 服务自己取弹幕走回环，避免防火墙/多网卡导致自己都连不上自己
        loopback: getServiceLoopbackUrl(cfg, server),
        name: '内置',
        builtin: true,
    }
    const index = urls.findIndex(isBuiltinEntry)
    if (index >= 0) urls[index] = {...urls[index], ...entry}
    else urls.unshift(entry)
    return {...base, urls}
}

/** 单独给一条内置源（拿不到 server 时的兜底用） */
export const getBuiltinDanmuEntry = (server) => {
    const list = withBuiltinDanmuUrls({urls: []}, server).urls
    return list.find(isBuiltinEntry) || null
}

/** 配置端改服务参数：写 DB 的 /danmu/service，下次启动生效（缓存目录/端口这类要重启） */
export const setDanmuServiceConfig = async (server, patch) => {
    const current = await getServiceConfig(server)
    const next = {...current, ...(patch || {})}
    await server.db.push('/danmu/service', next)
    return next
}
