import axios from 'axios'
import {assertSafeUrl} from '../../util/safe-url.js'
import {TIMEOUT_NORMAL} from '../../util/timeouts.js'

/**
 * cms.js 与 t4.js 原本是两份近乎逐字相同的实现，真正的差异只有三处：
 *   1) 首页参数：cms 走 `ac=class`，t4 走 `filter=true`
 *   2) 播放：cms 直接把 id 当直链返回；t4 先请求 `play=id&flag=..`，拿不到 url 且 id 本身是 http 链接时才回退
 *   3) meta 上的类型标记：cms 为 `cms: true`，t4 为 `t4: true`
 * 这里用 flavor 区分，站源 key、注册路径、请求参数与响应结构都和拆分前完全一致。
 */
const FLAVORS = {
    cms: {
        homeParams: () => ({ac: 'class'}),
        metaFlag: 'cms',
        playDirect: true,
    },
    t4: {
        homeParams: () => ({filter: true}),
        metaFlag: 't4',
        playDirect: false,
    },
}

/** 地址校验结果短缓存：同一 CMS/T4 每次列表/详情都做 DNS 解析太浪费，5 分钟内复用 */
const SAFE_ADDR_TTL = 5 * 60 * 1000;
const safeAddrCache = new Map();

/**
 * CMS/T4 的网络出口：部分采集站对国内直连 / 系统代理会 RST，只有本机 Karing 混合端口可达
 * （与橙果/瓜子等源同一现象）。这里按「地址」记忆可用出口——直连优先，失败再轮换 Karing 端口，
 * 成功后缓存复用，避免每个请求都重新探测；出口失效时下次请求自动重探。
 */
const PROXY_CANDIDATES = [3066, 3057, 3065, 3067, 7890, 10809]
    .map((port) => ({host: '127.0.0.1', port, protocol: 'http'}));
const PROXY_TTL = 10 * 60 * 1000;
const proxyByAddr = new Map(); // address -> {proxy, at}

const EMPTY = {
    home: () => ({class: [], filters: {}, list: []}),
    category: () => ({page: 1, pagecount: 1, limit: 20, total: 0, list: []}),
    detail: () => ({list: []}),
    play: () => ({parse: 0, url: '', header: {}}),
    search: () => ({page: 1, pagecount: 1, limit: 20, total: 0, list: []}),
}

export function createCmsSpider(name, address, flavor) {
    const conf = FLAVORS[flavor]
    if (!conf) throw new Error(`未知的 CMS 类型: ${flavor}`)

    const api = axios.create({
        baseURL: address,
        timeout: TIMEOUT_NORMAL,
    })

    // 地址来自用户配置；与自定义源保持同一套 SSRF 策略（私网/环回按环境策略放行）
    async function assertAddress() {
        const now = Date.now();
        const at = safeAddrCache.get(address);
        if (!at || now - at > SAFE_ADDR_TTL) {
            await assertSafeUrl(address);
            safeAddrCache.set(address, now);
            if (safeAddrCache.size > 512) {
                safeAddrCache.delete(safeAddrCache.keys().next().value);
            }
        }
    }

    /** 取该地址记忆的出口；没有或过期则默认直连 */
    function cachedProxy() {
        const rec = proxyByAddr.get(address);
        if (rec && Date.now() - rec.at < PROXY_TTL) return rec.proxy;
        return false;
    }

    /**
     * 发请求并按需轮换出口：用当前出口请求，失败（网络层错误或 5xx/空响应）就换下一个出口重试，
     * 直到拿到有效数据或试完一圈。成功的出口写回缓存，后续请求直接复用。
     */
    async function checkedGet(params) {
        await assertAddress();
        const candidates = [false, ...PROXY_CANDIDATES];
        let proxy = cachedProxy();
        // 从记忆的出口开始，最多试完所有候选
        const start = candidates.indexOf(proxy);
        for (let i = 0; i < candidates.length; i++) {
            try {
                const resp = await api.get('', {params, proxy, timeout: TIMEOUT_NORMAL, validateStatus: () => true});
                if (resp.status === 200 && resp.data && typeof resp.data === 'object') {
                    if (proxyByAddr.get(address)?.proxy !== proxy) {
                        proxyByAddr.set(address, {proxy, at: Date.now()});
                        if (proxyByAddr.size > 512) proxyByAddr.delete(proxyByAddr.keys().next().value);
                    }
                    return resp;
                }
            } catch (_) { /* 换下一个出口 */ }
            const idx = candidates.indexOf(proxy);
            proxy = candidates[(idx + 1) % candidates.length];
            if (proxy === candidates[start]) break; // 转了一圈回到起点，放弃
        }
        // 全部出口失败：用最后一次的出口再发一次，让上层看到真实错误
        return api.get('', {params, proxy});
    }

    function init() {
        return {}
    }

    async function home() {
        try {
            const {data} = await checkedGet(conf.homeParams())
            if (data && typeof data === 'object' && !Array.isArray(data.list)) data.list = []
            return data || EMPTY.home()
        } catch (e) {
            console.warn(`[${name}] home failed:`, e?.message || e)
            return EMPTY.home()
        }
    }

    async function category(req) {
        try {
            const {data} = await checkedGet({
                ac: 'detail',
                t: req.body.id,
                pg: req.body.page || 1
            })
            return data || EMPTY.category()
        } catch (e) {
            console.warn(`[${name}] category failed:`, e?.message || e)
            return EMPTY.category()
        }
    }

    async function detail(req) {
        try {
            const {data} = await checkedGet({
                ac: 'detail',
                ids: req.body.id,
            })
            return data || EMPTY.detail()
        } catch (e) {
            console.warn(`[${name}] detail failed:`, e?.message || e)
            return EMPTY.detail()
        }
    }

    async function play(req) {
        if (conf.playDirect) {
            return {
                url: req.body.id
            }
        }
        try {
            const {data} = await checkedGet({
                play: req.body.id,
                flag: req.body.flag,
            })
            if (!data?.url && !data?.urls && req.body.id.startsWith('http')) {
                return {
                    url: req.body.id
                }
            }
            return data || EMPTY.play()
        } catch (e) {
            console.warn(`[${name}] play failed:`, e?.message || e)
            return EMPTY.play()
        }
    }

    async function search(req) {
        try {
            const {data} = await checkedGet({
                ac: 'list',
                wd: req.body.wd,
            })
            return data || EMPTY.search()
        } catch (e) {
            console.warn(`[${name}] search failed:`, e?.message || e)
            return EMPTY.search()
        }
    }

    async function test() {
        try {
            const {data} = await checkedGet(conf.homeParams())
            const ok = !!data && typeof data === 'object' && (Array.isArray(data.class) || Array.isArray(data.list))
            return {ok, message: ok ? '' : '上游返回格式异常'}
        } catch (e) {
            return {ok: false, message: e?.message || '上游不可用'}
        }
    }

    return {
        meta: {
            key: name,
            name,
            type: 3,
            [conf.metaFlag]: true,
            // 配置中心行内删除按钮识别用（「+ 添加」→ CMS/T4 自建源）
            deletable: true,
            deleteKind: conf.metaFlag,
        },
        api: async (fastify) => {
            fastify.post('/init', init);
            fastify.post('/home', home);
            fastify.post('/category', category);
            fastify.post('/detail', detail);
            fastify.post('/play', play);
            fastify.post('/search', search);
            fastify.post('/test', test);
            fastify.get('/test', test);
        },
    }
}
