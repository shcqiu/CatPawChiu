import httpReq from "./util/req.js";

/**
 * /ky-hot 热门搜索路由（P2 第3批从 router.js 原样抽出）。
 * 缓存随 registerKyHot 调用创建，与原先在 router 插件内创建一致：
 * 服务重启/重新注册后缓存清空，不跨实例保留。
 * httpClient 仅供测试注入假上游，生产默认仍是原来的 httpReq。
 */
export function registerKyHot(fastify, httpClient = httpReq) {
    // 热门搜索（Arcane 搜索页「热门搜索」面板）：
    // 客户端会请求 /ky-hot?sd=YYYY-MM-DD&vt=2&plt=0，数据来自 ky.live 的 fullhot 日榜。
    // 上游当天可能还没出数据（plt=0 时 data 为 null），所以按 sd 向前回溯最多 7 天取最近一期有数据的。
    const kyHotCache = new Map()
    const KY_HOT_TTL = 10 * 60 * 1000
    const pad2 = (n) => String(n).padStart(2, '0')
    const fmtDay = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
    fastify.get('/ky-hot', async (request, reply) => {
        const {sd, vt = 2, plt = 0} = request.query || {}
        if (!sd) return reply.code(400).send({error: 'missing sd param'})
        const base = new Date(`${sd}T00:00:00Z`)
        if (isNaN(base.getTime())) return reply.code(400).send({error: 'invalid sd format'})
        const cacheKey = `${vt}|${plt}|${sd}`
        const hit = kyHotCache.get(cacheKey)
        if (hit && Date.now() - hit.at < KY_HOT_TTL) {
            return reply.header('Cache-Control', 'no-store').send(hit.data)
        }
        const days = []
        for (let i = 0; i < 7; i++) {
            const d = new Date(base)
            d.setUTCDate(d.getUTCDate() - i)
            days.push(fmtDay(d))
        }
        let lastErr = null
        try {
            for (const day of days) {
                try {
                    const resp = await httpClient.get('https://www.ky.live/api/fullhot', {
                        params: {vt, sd: day, plt},
                        headers: {
                            'User-Agent': 'Mozilla/5.0',
                            Referer: 'https://www.ky.live/pc.html',
                            Accept: 'application/json, text/plain, */*',
                        },
                        timeout: 8000,
                    })
                    const body = resp.data || {}
                    if (Array.isArray(body.data) && body.data.length > 0) {
                        const payload = {...body, used_sd: day}
                        kyHotCache.set(cacheKey, {at: Date.now(), data: payload})
                        if (kyHotCache.size > 32) kyHotCache.delete(kyHotCache.keys().next().value)
                        return reply.header('Cache-Control', 'no-store').send(payload)
                    }
                } catch (e) {
                    lastErr = e
                }
            }
            if (lastErr) {
                return reply.code(502).send({error: 'ky.live 7天回退均失败', message: lastErr?.message || String(lastErr)})
            }
            return reply.header('Cache-Control', 'no-store').send({status: true, message: '', data: [], used_sd: days[days.length - 1]})
        } catch (e) {
            return reply.code(502).send({error: 'ky.live 上游失败', message: e?.message || String(e)})
        }
    })
}
