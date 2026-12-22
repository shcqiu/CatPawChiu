/**
 * 通用多域名择优（smart-url）
 *
 * 与旧的 fastest-url.js（axios.head 看状态码）不同，这里完全照观影（gying）的做法：
 *   GET 指定路径 + 内容校验 → 并发跑两轮取每个域名的最好成绩 → 冠军再复核一次
 *   → 选延迟最低；结果写 DB 记忆（TTL 30min，过期不阻塞当前请求、后台续测）；
 *   网络失败可 failover 拉黑当前域名换次快的；配置端 latency===0 视为「手动固定」永不过期。
 *
 * 为什么不能用 HEAD：301 跳转页 / 域名停放页 / 反爬壳页也会返回 200、甚至延迟更低，
 * 会把真实域名挤掉（虎斑 xhban.xyz 就是这样导致分类永远为空、列表永远没条目）。
 *
 * 用法：createSmartUrl({id, dbPath, getUrls, probePaths, validate, ...}) 返回单例（同 id 幂等），
 * spider 侧调 pick(server)，配置端调 state()/probe()/forget()/pin()。
 * 所有实例注册在 SMART 表里，domain-speed.js 用 getSmart(id) 统一取用。
 */
import req from './req.js';
import {load} from 'cheerio';

export const DEFAULT_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 13_2_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0.3 Mobile/15E148 Safari/604.1';

const DEFAULT_TTL = 30 * 60 * 1000;      // 择优记忆有效期
const DEFAULT_BAD_TTL = 10 * 60 * 1000;  // 故障域名拉黑时长
const DEFAULT_TIMEOUT = 7000;            // 单次探测超时
/**
 * 测速轮数默认 1。
 *
 * 原来写 2，但 `runRounds` 是把所有轮次**一次性并发**塞进 tasks 的 ——
 * 两轮在同一瞬间起跑，测出来的 RTT 几乎一样，「多轮采样」实际退化成
 * 「同一时刻对同一个 URL 抢两次」，只多花一倍流量（分类页 190KB × N），
 * 抗偶发 reset 的收益远小于成本。
 * 真正的抗抖动交给 fetchPage 的域名对冲，不再靠重复请求同一个域名。
 */
const DEFAULT_ROUNDS = 1;
const MIN_BODY = 300;                    // 短于这个基本都是跳转壳

/** 明显的停放页 / 反爬拦截页 / meta 跳转页 */
const SHELL_RE = /<meta[^>]+http-equiv\s*=\s*["']?refresh|域名停放|domain parked|just a moment|access denied|cloudflare parking|this domain is (?:for sale|parked)/i;

/**
 * 域名停放商特征。
 *
 * 停放页正文往往有 5KB 以上、带 CSS/JS，`looksReal` 那套「够长 + 有标签」判据拦不住；
 * 而且标记通常写在**页面尾部**（实测虎斑 xhban.xyz 的 parklogic 出现在第 4713 字节，
 * 而 SHELL_RE 只扫前 4000 字节），于是被判成「软通过」——
 * 结果是这个停放域名被择优选中，源里分类和列表全空，用户以为站源坏了。
 * 这些标记只在停放页出现，正常站点不会有，所以整篇扫一遍。
 */
const PARKED_RE = /parklogic\.com|sedoparking|sedo\.com|bodis\.com|parkingcrew|hugedomains|afternic\.com|undeveloped\.com|domainmarket\.com|dan\.com\/buy|above\.com\/domain/i;

/** 排除明显壳页：HTTP 200 + 正文够长 + 不是纯跳转/停放页 */
export function looksReal(body, resp) {
    if (resp?.status !== 200) return false;
    const s = String(body || '');
    if (s.length < MIN_BODY) return false;
    if (SHELL_RE.test(s.slice(0, 4000))) return false;
    if (PARKED_RE.test(s)) return false;
    // 纯跳转壳：很短、只有一段 location 脚本、没有任何链接/容器
    if (s.length < 1200 && /(?:window|document|top)\.location|\blocation\.href|\blocation\.replace/.test(s)
        && !/vod\/|module-item|<div|<a\s/i.test(s)) return false;
    return true;
}

/**
 * MACCMS 分类页校验：能解析出 >=2 个有效分类链接才算真站点。
 * 照搬 DYXS2.home() 里被实测证明有效的 parseHome（解决虎斑 301 壳页）。
 */
export function cmsClassValidate(body, resp) {
    if (!looksReal(body, resp)) return false;
    const $ = load(String(body));
    const seen = new Set();
    let n = 0;
    $('a[href]').each((_, a) => {
        const href = a.attribs?.href || '';
        const m = href.match(/\/vod\/(?:show|type)\/id\/(\d+)/);
        if (!m || seen.has(m[1])) return;
        const t = $(a).text().trim();
        if (!t || t.length > 10 || /^(全部|更多|筛选|展开)/.test(t)) return;
        seen.add(m[1]);
        n++;
    });
    return n >= 2;
}

/** wogg / 老皮肤：/vodshow/N-----------.html 或 module-item 列表容器 */
export function cmsShowValidate(body, resp) {
    if (!looksReal(body, resp)) return false;
    return /vodshow\/\d+-+\.html|library-box-first|module-item|vod\/search/i.test(String(body));
}

/** 全局实例表：id -> api */
const SMART = new Map();

export function getSmart(id) {
    return SMART.get(id) || null;
}

export function createSmartUrl(cfg) {
    const {
        id,
        label = id,
        dbPath,
        getUrls,
        probePaths = ['/'],
        validate = looksReal,
        headers,
        proxy = false,
        timeout = DEFAULT_TIMEOUT,
        ttl = DEFAULT_TTL,
        badTtl = DEFAULT_BAD_TTL,
        rounds = DEFAULT_ROUNDS,
        verbose = true,
    } = cfg;
    if (!id || !getUrls || !dbPath) throw new Error('smart-url: 缺少 id / getUrls / dbPath');
    if (SMART.has(id)) return SMART.get(id);   // 幂等：任何地方都能安全地「取或建」

    const reqHeaders = {
        'User-Agent': DEFAULT_UA,
        // 站点会按 Accept 做内容协商：axios 默认的 application/json,text/plain,* /*
        // 会被多多（pan.yydsys.de）判成 API 请求，返回「随机图片接口」占位页，
        // 没有分类也没有列表 —— 测速因此一直降级、home/category 全空。
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Cache-Control': 'no-cache',
        ...(headers || {}),
    };

    let mem = null;          // {at, until, base, latency, list}
    let urlsKey = '';        // 当前域名列表签名，变了自动失效
    const bad = new Map();   // url -> 解封时间戳
    let probing = false;     // 后台续测中，防并发

    /**
     * 测速时顺手把「校验通过」的页面正文留下。
     *
     * 测速本来就要 GET 分类页（慢站一次 5~12s），而 spider 的 home 紧接着又抓同一个
     * URL 解析分类 —— 等于对同一个页面白等两遍（蜡笔首次进源 33s 里 12s 就是这一下）。
     * 这里按 `域名+路径` 存最近正文，home 侧优先复用，测速完即可直接出分类。
     */
    const bodies = new Map();   // `${url}${path}` -> {at, body}
    const BODY_TTL = 120 * 1000;
    const BODY_MAX = 12;

    const saveBody = (url, path, body) => {
        if (typeof body !== 'string' || !body) return;
        const key = String(url).replace(/\/+$/, '') + path;
        bodies.set(key, {at: Date.now(), body});
        if (bodies.size > BODY_MAX) {
            const oldest = [...bodies.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (oldest) bodies.delete(oldest[0]);
        }
    };

    /** 取测速阶段留下的页面正文（2 分钟内有效），没有则 null */
    const cachedBody = (url, path) => {
        const key = String(url || '').replace(/\/+$/, '') + path;
        const hit = bodies.get(key);
        if (!hit) return null;
        if (Date.now() - hit.at > BODY_TTL) { bodies.delete(key); return null; }
        return hit.body;
    };

    const aliveOf = (urls) => {
        const now = Date.now();
        for (const [u, until] of bad) if (until <= now) bad.delete(u);
        const alive = bad.size ? urls.filter(u => !bad.has(u)) : urls;
        return alive.length ? alive : urls;   // 全被拉黑就放行全部，别把自己锁死
    };

    const dropDb = (server) => {
        try { server.db.delete(dbPath); } catch (_) { /* 忽略 */ }
        try { server.db.delete(`${dbPath}/bad`); } catch (_) { /* 忽略 */ }
    };
    const saveDb = async (server, record) => {
        try { await server.db.push(dbPath, record, true); } catch (_) { /* DB 不可用不影响请求 */ }
    };

    /**
     * 拉黑状态落库。
     *
     * 原来 bad 只在进程内存里，重启后已知的死域名会重新参与测速（4 域名 × 1 路径 = 4 个请求
     * 白白打到一个已经死掉的站上）。这里把 url → 解封时间 存一份，下次启动直接跳过。
     */
    let badLoaded = false;
    const loadBad = async (server) => {
        if (badLoaded || !server?.db) return;
        badLoaded = true;
        try {
            const saved = await server.db.getObjectDefault(`${dbPath}/bad`, null);
            const now = Date.now();
            for (const [u, until] of Object.entries(saved || {})) {
                if (Number(until) > now) bad.set(u, Number(until));
            }
        } catch (_) { /* 读不到就当没有 */ }
    };
    const saveBad = async (server) => {
        if (!server?.db) return;
        try {
            const obj = {};
            const now = Date.now();
            for (const [u, until] of bad) if (until > now) obj[u] = until;
            await server.db.push(`${dbPath}/bad`, obj, true);
        } catch (_) { /* 忽略 */ }
    };

    const getUrlsChecked = async (server) => {
        const urls = await getUrls(server);
        return Array.isArray(urls) ? urls.filter(Boolean).map(String) : [];
    };

    /**
     * 域名实时排名表（fetchPage 用）。
     *
     * 这是对「合成测速」的替代：排名来自**真实请求**的 EWMA 延迟和连续失败数，
     * 比探测 /vod/show/id/1.html 的 RTT 更贴近用户真正在等的那个页面
     * （TLS 复用、CDN 命中率、页面大小都不一样）。
     */
    const rank = new Map();   // origin -> {ms, fail, failAt, okAt, n}
    const RANK_DECAY = 10 * 60 * 1000;   // 失败计数 10 分钟无新增就清零，避免一次抖动永久沉底
    const normBase = (u) => String(u || '').replace(/\/+$/, '');

    function noteRank(base, ms, ok) {
        const key = normBase(base);
        if (!key) return;
        const r = rank.get(key) || {ms: 0, fail: 0, failAt: 0, okAt: 0, n: 0};
        if (ok) {
            r.ms = r.ms ? Math.round(r.ms * 0.6 + ms * 0.4) : ms;
            r.fail = 0;
            r.okAt = Date.now();
            r.n += 1;
        } else {
            r.fail += 1;
            r.failAt = Date.now();
        }
        rank.set(key, r);
    }

    /** 按「连续失败数 → EWMA 延迟 → 配置顺序」排序；没测过的域名用已知延迟中位数参与竞争 */
    function orderUrls(urls, prefer) {
        const alive = aliveOf(urls);
        const list = alive.length ? alive.slice() : urls.slice();
        const pref = prefer ? normBase(prefer) : '';
        // 调用方已经用 pick() 选好了 base 就优先它，避免两条链路来回跳
        if (pref && list.map(normBase).includes(pref) && !(rank.get(pref)?.fail > 0)) {
            const i = list.map(normBase).indexOf(pref);
            const [hit] = list.splice(i, 1);
            list.unshift(hit);
        }
        const known = list.map(u => rank.get(normBase(u))).filter(r => r && r.okAt).map(r => r.ms).sort((a, b) => a - b);
        const def = known.length ? known[Math.floor(known.length / 2)] : 1000;
        const now = Date.now();
        return list
            .map((u, i) => {
                const r = rank.get(normBase(u));
                const fail = r && r.fail && now - (r.failAt || 0) < RANK_DECAY ? r.fail : 0;
                const ms = r && r.okAt ? r.ms : def;
                return {u, i, fail, ms};
            })
            .sort((a, b) => (a.fail - b.fail) || (a.ms - b.ms) || (a.i - b.i))
            .map(x => x.u);
    }

    /** 发一次真实请求并记账；signal 被 abort 掉的那次不记失败（否则健康域名会被误伤） */
    async function doGet(base, path, headers, timeout, validate, signal) {
        const url = normBase(base) + path;
        const t = Date.now();
        try {
            const resp = await req.get(url, {
                headers: (() => {
                    const h = {...reqHeaders, ...(headers || {})};
                    // '@origin' 占位：对冲会把同一个 path 发到不同域名，
                    // 写死某个域名的 Referer 到了另一个域名就成了跨站引用，容易被判爬虫
                    if (h.Referer === '@origin') h.Referer = normBase(base) + '/';
                    return h;
                })(),
                timeout,
                signal,
                ...(proxy ? {proxy} : {}),
                validateStatus: () => true,
                transformResponse: [(x) => x],
            });
            const ms = Date.now() - t;
            const body = typeof resp?.data === 'string' ? resp.data : String(resp?.data ?? '');
            if (resp?.status !== 200) throw new Error('HTTP ' + (resp?.status || 0));
            if (validate && !validate(body, resp)) throw new Error('内容无效');
            noteRank(base, ms, true);
            return {base: normBase(base), body, ms, status: resp.status, url};
        } catch (e) {
            if (!(signal && signal.aborted)) noteRank(base, Date.now() - t, false);
            throw e;
        }
    }

    /**
     * 带对冲的页面请求（hedged request）。
     *
     * 为什么不「先测速再请求」：测速本身要 域名数 × 路径数 × 轮数 个请求
     * （木偶 16 个、全挂时 7s），而它想省的只是 100~300ms —— 一个为了省 200ms
     * 花掉 7000ms 的设计。这里把「选域名」和「取内容」合成一次决策：
     *   ① 按实时排名发第一发（排名来自真实流量，见 noteRank）
     *   ② 阈值内没回来 → 同一个 path 立刻发第二域名，谁先成功用谁，另一个 abort
     *   ③ 第一发直接报错 → 不等阈值，立即对冲
     * 稳态零额外开销，尾部有界（阈值 + 次快域名的一次请求）。
     *
     * @param {string} target 相对 path（'/index.php/...'）或完整 URL
     * @param {{server:object, headers?:object, timeout?:number, hedgeAfter?:number,
     *          validate?:Function, hedge?:boolean}} opts
     */
    async function fetchPage(target, opts = {}) {
        const {
            server,
            headers,
            timeout = 12000,
            hedgeAfter = 900,
            validate = null,
            hedge = true,
        } = opts;

        let path = String(target || '/');
        let fixedBase = '';
        if (/^https?:\/\//i.test(path)) {
            try {
                const u = new URL(path);
                fixedBase = u.origin;
                path = (u.pathname || '/') + (u.search || '');
            } catch (_) { /* 非法 URL 当 path 处理 */ }
        }
        if (!path.startsWith('/')) path = '/' + path;

        // 站外绝对地址（图床 / 第三方接口）不参与择优，按原样请求
        await loadBad(server);
        let urls = [];
        try { urls = await getUrlsChecked(server); } catch (_) { urls = []; }
        if (fixedBase && !urls.map(normBase).includes(normBase(fixedBase))) {
            return doGet(fixedBase, path, headers, timeout, validate);
        }
        if (!urls.length) {
            if (fixedBase) return doGet(fixedBase, path, headers, timeout, validate);
            throw new Error('没有可用域名');
        }

        const ordered = orderUrls(urls, fixedBase);
        const first = ordered[0];
        if (!hedge || ordered.length < 2) return doGet(first, path, headers, timeout, validate);

        const second = ordered[1];
        const abortA = new AbortController();
        const abortB = new AbortController();
        const startedAt = Date.now();
        let timer = null;
        let fired = false;
        let firstFailed = false;

        const firstP = doGet(first, path, headers, timeout, validate, abortA.signal)
            .then((r) => { if (timer) clearTimeout(timer); return r; });
        firstP.catch(() => { firstFailed = true; });

        const hedgeP = new Promise((resolve, reject) => {
            const fire = () => {
                if (fired) return;
                fired = true;
                // 第一发「到点还没回来」且不是报错：给它记一个延迟下界（≈阈值）。
                // 否则慢域名永远学不到教训，每次都被配置顺序排在第一、每次都白对冲一次。
                if (!firstFailed) noteRank(first, Date.now() - startedAt, true);
                doGet(second, path, headers, timeout, validate, abortB.signal).then(resolve, reject);
            };
            timer = setTimeout(fire, Math.max(0, Number(hedgeAfter) || 0));
            firstP.catch(fire);
        });

        try {
            const win = await Promise.any([firstP, hedgeP]);
            if (normBase(win.base) === normBase(first)) abortB.abort();
            else abortA.abort();
            if (verbose && normBase(win.base) !== normBase(first)) {
                console.log(`[域名对冲] ${label}: ${normBase(first)} 超时/失败 → ${normBase(win.base)} (${win.ms}ms)`);
            }
            return win;
        } catch (e) {
            if (timer) clearTimeout(timer);
            // 前两个域名都挂了，但列表里可能还有第三个是活的。
            // 实测场景：小班 4 个域名里前两个 RST、后两个 302 到一个能用的节点 ——
            // 只对冲前两个就等于「排名靠前的死了，整个源跟着死」。
            // 剩下的**并发**打出去（不是串行），谁先成功用谁，总耗时仍然只是一个 timeout。
            const rest = ordered.slice(2);
            if (rest.length) {
                const abortRest = new AbortController();
                try {
                    const win = await Promise.any(
                        rest.map(u => doGet(u, path, headers, timeout, validate, abortRest.signal))
                    );
                    abortRest.abort();
                    if (verbose) {
                        console.log(`[域名兜底] ${label}: 前两个域名均失败 → ${normBase(win.base)} (${win.ms}ms)`);
                    }
                    return win;
                } catch (_) {
                    abortRest.abort();
                }
            }
            throw (e?.errors?.[0] || e);
        }
    }

    /** 探测单域名单路径，返回 {ok(严格通过), soft(仅像真页面), ms, error} */
    async function probePath(url, path) {
        const t = Date.now();
        const target = url.replace(/\/+$/, '') + path;
        try {
            const resp = await req.get(target, {
                headers: reqHeaders,
                timeout,
                ...(proxy ? {proxy} : {}),
                // 与真实请求同一条链路（含代理环境），测出来的延迟才有参考价值
                validateStatus: () => true,
                transformResponse: [(x) => x],
            });
            const ms = Date.now() - t;
            const body = typeof resp?.data === 'string' ? resp.data : '';
            if (resp?.status !== 200) return {ok: false, soft: false, ms, error: `HTTP ${resp?.status || 0}`};
            if (validate(body, resp)) {
                saveBody(url, path, body);   // 留给 home 复用，别让同一个页面下两遍
                return {ok: true, soft: true, ms};
            }
            if (looksReal(body, resp)) return {ok: false, soft: true, ms, error: '内容不像本站（软通过）'};
            return {
                ok: false, soft: false, ms,
                error: body.length < MIN_BODY ? '正文过短/疑似跳转壳' : '内容校验未通过',
            };
        } catch (e) {
            return {ok: false, soft: false, ms: Date.now() - t, error: e?.code || e?.message || '连接失败'};
        }
    }

    /**
     * 探测单个域名：**所有 probePaths 并发**，第一个严格通过即用。
     *
     * 旧实现是 `for (const p of probePaths) await probePath(...)` 串行，
     * 主路径校验不过（站点改版/壳页）时还要再等一个完整请求，
     * 对 4~5s 一个页面的站就是翻倍。并发后总耗时 = 最慢那个路径，不再叠加。
     */
    /**
     * 探测单个域名：**先只探主路径**，主路径硬失败才补探备用路径。
     *
     * 旧实现是 `Promise.all(probePaths.map(...))` 把两条路径同时打出去，
     * 第一条通过后第二条也不会被取消 —— 每次测速都白跑一倍请求
     * （木偶 4 域名 = 8 个请求，其中 4 个纯浪费）。
     * 站点绝大多数情况下主路径就能通过，所以默认只探一条。
     *
     * 「软通过」（能连上但内容校验不过）不再补探：那说明站是活的、只是模板变了，
     * 换条路径一样校验不过，补探纯属浪费。
     */
    async function probeOne(url) {
        const first = await probePath(url, probePaths[0] || '/');
        if (first.ok) return {url, ...first};
        if (probePaths.length < 2 || first.soft) return {url, ...first};
        const second = await probePath(url, probePaths[1]);
        if (second.ok || second.soft) return {url, ...second};
        const score = (x) => (x.soft ? 0 : 1) * 1e7 + x.ms;
        return {url, ...(score(first) <= score(second) ? first : second)};
    }

    /** 首个严格通过后的收尾宽限：够收下同时起跑的其它域名，又不等慢站拖尾 */
    const GRACE_MS = 700;

    /**
     * 跑 rounds 轮，每个域名取最好成绩。
     *
     * 两个提速点：
     *  1) **各轮并发**（原来 `for` 串行等两轮）。总耗时从 2×RTT 降到 1×RTT，
     *     同时保留「多采样提高成功率」的作用（脆弱站会随机 ECONNRESET）。
     *  2) **首个通过即早退**：等到第一个 ok 后只再等 GRACE_MS 收尾，
     *     不再被最慢的域名拖住（花卷有个域名 12s 才超时）。
     * 原来还有「冠军再复核一次」，现在本身就有多轮采样，去掉省一次完整请求。
     */
    async function runRounds(urls) {
        const best = new Map();
        const merge = (r) => {
            const prev = best.get(r.url);
            const score = (x) => (x.ok ? 0 : x.soft ? 1 : 2) * 1e7 + x.ms;
            if (!prev || score(r) < score(prev)) best.set(r.url, r);
        };

        let settled = false;
        let timer = null;
        let finish;
        const done = new Promise((r) => { finish = r; });
        const stop = () => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            finish();
        };

        const tasks = [];
        for (let i = 0; i < Math.max(1, rounds); i++) {
            for (const u of urls) {
                tasks.push(probeOne(u).then(r => {
                    merge(r);
                    if (r.ok && !timer) timer = setTimeout(stop, GRACE_MS);
                }).catch(() => { /* 单域名异常不影响其它 */ }));
            }
        }
        Promise.allSettled(tasks).then(stop);
        await done;

        return urls.map(u => best.get(u)).filter(Boolean);
    }

    /** 严格校验全失败时降级用「软通过」的最快域名，保证不比旧 HEAD 方案更差 */
    function choose(list, urls) {
        const ok = list.filter(x => x.ok).sort((a, b) => a.ms - b.ms);
        const soft = list.filter(x => !x.ok && x.soft).sort((a, b) => a.ms - b.ms);
        const degraded = !ok.length && soft.length > 0;
        const picked = ok[0] || (degraded ? soft[0] : null);
        const finalList = list.map(x => {
            // 降级项仍标 ok（前端才能显示延迟），但保留说明便于排查
            if (degraded && x.soft) return {...x, ok: true, error: '内容校验未通过（降级使用）', soft: true};
            return x;
        });
        /**
         * 全都没通过校验时（站点改版 / 皮肤变化导致 validate 全挂），**绝不能盲选 urls[0]**。
         * urls[0] 往往是最早配置、早已失联的那条（花卷 hjzhencai.top），
         * 选中它会让 home 连发 6 次重试白等 70s+。
         * 这里改为选「确实能连上且最快」的；连这个都没有才退回 urls[0]。
         */
        const DEAD_RE = /ECONNREFUSED|ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|连接失败|timeout/i;
        /**
         * 400 / 403 / 5xx 说明这个域名**是坏的**，不能算「可达」。
         * 之前只过滤网络类错误，导致返回 HTTP 400 的域名被当成「连得上且最快」选成 base
         * （花卷 www.hjzhencai.top 实测 88ms 的 400，就是这么被选中的），
         * 之后 home 全空。404 不过滤：探针路径写错也会 404，不代表域名坏。
         */
        const BROKEN_RE = /HTTP (?:40[03]|5\d\d)/i;
        const reachable = list
            .filter(x => x && x.ms >= 0 && !DEAD_RE.test(String(x.error || '')) && !BROKEN_RE.test(String(x.error || '')))
            .sort((a, b) => a.ms - b.ms);
        const base = picked?.url || reachable[0]?.url || urls[0];
        return {base, latency: picked?.ms ?? reachable[0]?.ms ?? -1, list: finalList, degraded};
    }

    /** 真跑一轮测速并落库（同步测速 / 后台续测共用） */
    async function measure(server, urls) {
        const list = await runRounds(aliveOf(urls));
        const r = choose(list, urls);
        const record = {url: r.base, latency: r.latency, at: Date.now(), list: r.list};
        mem = {at: record.at, until: record.at + ttl, base: r.base, latency: r.latency, list: r.list};
        urlsKey = urls.join(',');
        await saveDb(server, record);
        if (verbose) {
            console.log(`[域名择优] ${label}: ${r.base} (${r.latency}ms${r.degraded ? ' 降级' : ''}) | `
                + r.list.map(x => `${x.url.replace(/^https?:\/\//, '')}=${x.ok ? x.ms + 'ms' : '×'}`).join(' '));
        }
        return r.base;
    }

    /** 记忆过期不阻塞当前请求：后台续测，测完自动换线路 */
    function scheduleRefresh(server, urls) {
        if (probing) return;
        probing = true;
        measure(server, urls)
            .catch(e => console.warn(`[域名择优] ${label} 后台测速失败:`, e?.message))
            .finally(() => { probing = false; });
    }

    /**
     * 选当前最快的域名。
     * 顺序：手动固定(DB latency=0) → 内存 → DB(TTL 内) → 过期「先用旧的 + 后台续测」→ 首次/强制才同步实测。
     */
    async function pick(server, force = false) {
        await loadBad(server);   // 重启后先恢复上次的拉黑名单，别再拿死域名去测
        const urls = await getUrlsChecked(server);
        if (!urls.length) return undefined;
        if (urls.length === 1) return urls[0];
        const key = urls.join(',');
        if (key !== urlsKey) { urlsKey = key; mem = null; }   // 域名列表被改过，旧记忆作废
        const now = Date.now();

        const alive = aliveOf(urls);
        let saved = null;
        try { saved = await server.db.getObjectDefault(dbPath, null); } catch (_) { saved = null; }
        // 手动固定优先于内存缓存（否则 /domain-speed/prefer 固定后要等 TTL 才生效）
        if (!force && Number(saved?.latency) === 0 && alive.includes(saved.url)) {
            mem = {at: now, until: Infinity, base: saved.url, latency: -1, list: Array.isArray(saved.list) ? saved.list : []};
            return saved.url;
        }
        if (!force) {
            // 记忆里的域名可能已被拉黑（故障切换过），不能直接拿来用
            if (mem && now < (mem.until || mem.at + ttl) && alive.includes(mem.base)) return mem.base;
            if (saved?.url && alive.includes(saved.url)) {
                const list = Array.isArray(saved.list) ? saved.list : [];
                mem = {at: saved.at || now, until: (saved.at || now) + ttl, base: saved.url, latency: Number(saved.latency) || -1, list};
                if (!saved.at || now - saved.at < ttl) return saved.url;
                // 过期了：本次继续用旧线路，别给请求平白加几秒
                scheduleRefresh(server, urls);
                return saved.url;
            }
            // 记忆里的域名被拉黑（刚故障切换过）：直接用历史测速里次快的可用域名顶上，
            // 别退回 measure() 让这次请求白等一整轮测速
            if (saved?.url && !alive.includes(saved.url)) {
                const list = Array.isArray(saved.list) ? saved.list : [];
                const alt = list
                    .filter(x => x && x.ok && alive.includes(x.url))
                    .sort((a, b) => (Number(a.ms) || 1e9) - (Number(b.ms) || 1e9))[0];
                if (alt) {
                    mem = {at: now, until: now + ttl, base: alt.url, latency: Number(alt.ms) || -1, list};
                    scheduleRefresh(server, urls);   // 后台补一轮，拿到最新最优
                    return alt.url;
                }
            }
        }
        // 完全没有记忆（首次安装 / 刚改过域名）：**不要同步跑一整轮测速**。
        // 木偶 4 域名全挂时实测要 7029ms，用户首屏就在这 7 秒里看白屏，
        // 而这 7 秒只是为了选一个「可能快 200ms」的域名。
        // 这里直接返回第一个域名让请求先发出去，选优交给 fetchPage 的实时对冲
        // （它用真实请求测，比合成探测更准，也不多发请求）；同时后台补一轮排名。
        if (!force) {
            scheduleRefresh(server, urls);
            // 已经被拉黑的域名别再当第一发，否则每次都要白等一个对冲阈值
            return alive[0] || urls[0];
        }
        return measure(server, urls);
    }

    /** 配置端「查看当前线路」：不强制测速；完全没有记忆时才跑一轮 */
    async function state(server) {
        const urls = await getUrlsChecked(server);
        if (mem && urlsKey === urls.join(',') && Date.now() - mem.at < ttl * 4) {
            return {base: mem.base, latency: mem.latency, at: mem.at, list: mem.list || [], urls};
        }
        let saved = null;
        try { saved = await server.db.getObjectDefault(dbPath, null); } catch (_) { saved = null; }
        if (saved?.url) {
            return {base: saved.url, latency: saved.latency, at: saved.at, list: saved.list || [], urls};
        }
        const r = choose(await runRounds(aliveOf(urls)), urls);
        return {base: r.base, latency: r.latency, at: Date.now(), list: r.list, urls};
    }

    /** 配置端「重新测速」：忽略缓存、清拉黑、立即重测并落库 */
    async function probe(server) {
        mem = null;
        urlsKey = '';
        bad.clear();
        const urls = await getUrlsChecked(server);
        const list = await runRounds(urls);
        const r = choose(list, urls);
        const record = {url: r.base, latency: r.latency, at: Date.now(), list: r.list};
        mem = {at: record.at, until: record.at + ttl, base: r.base, latency: r.latency, list: r.list};
        urlsKey = urls.join(',');
        await saveDb(server, record);
        return {base: r.base, latency: r.latency, at: record.at, list: r.list, urls};
    }

    /** 手动固定某个域名（latency=0 的记录在 pick 里永不过期） */
    async function pin(server, url) {
        await saveDb(server, {url, latency: 0, at: Date.now(), list: []});
        mem = {at: Date.now(), until: Infinity, base: url, latency: -1, list: []};
        urlsKey = (await getUrlsChecked(server)).join(',');
    }

    /** 内容验证通过（如 home 解析出分类）：10 分钟内优先复用，压过测速结果 */
    async function pinVerified(server, url, minutes = 10) {
        const at = Date.now();
        mem = {at, until: at + minutes * 60 * 1000, base: url, latency: -1, list: []};
        urlsKey = (await getUrlsChecked(server)).join(',');
        await saveDb(server, {url, latency: -1, at, list: []});
    }

    /** 清掉择优记忆（恢复自动 / 排查问题） */
    async function forget(server) {
        mem = null;
        urlsKey = '';
        bad.clear();
        dropDb(server);
    }

    /** 域名列表被保存/重置后调用：旧记忆必须作废 */
    async function urlsChanged(server) {
        await forget(server);
    }

    /** GET 实测失败时拉黑当前域名，下次请求自动换 */
    async function markBad(server, url, minutes = 10) {
        bad.set(url, Date.now() + minutes * 60 * 1000);
        mem = null;
        // 刻意不删主记录：pick() 会按 aliveOf() 过滤掉被拉黑的记忆。
        // 否则死站每次 home 都拉黑 → 删记忆 → 下一请求又全量测速，白等十几秒。
        await saveBad(server);   // 拉黑名单落库，重启后不用重新试死域名
        if (verbose) console.log(`[域名拉黑] ${label}: ${url} (${minutes} 分钟内不再使用)`);
    }

    /** 连不上时换一个：拉黑旧的、测其余域名、选最快的，返回新域名（或 null） */
    async function failover(server, oldUrl) {
        const urls = await getUrlsChecked(server);
        if (urls.length < 2) return null;
        if (oldUrl) await markBad(server, oldUrl, badTtl / 60000);
        const alive = aliveOf(urls).filter(u => u !== oldUrl);
        if (!alive.length) return null;
        const rows = await Promise.all(alive.map(u => probeOne(u)));
        const ok = rows.filter(x => x.ok).sort((a, b) => a.ms - b.ms);
        const soft = rows.filter(x => !x.ok && x.soft).sort((a, b) => a.ms - b.ms);
        const next = ok[0]?.url || soft[0]?.url || alive[0];
        if (!next || next === oldUrl) return null;
        const record = {url: next, latency: ok[0]?.ms ?? soft[0]?.ms ?? -1, at: Date.now(), list: rows};
        mem = {at: record.at, until: record.at + ttl, base: next, latency: record.latency, list: rows};
        urlsKey = urls.join(',');
        await saveDb(server, record);
        console.log(`[域名切换] ${label}: ${oldUrl || '(空)'} → ${next}`);
        return next;
    }

    const api = {
        id, label, dbPath,
        pick, probe, state, forget, pin, pinVerified, markBad, failover, urlsChanged, aliveOf,
        /** 带域名对冲的页面请求：spider 的 request() 统一走这个，别再自己重试同一域名 */
        fetchPage,
        /** 当前实时排名（排查用）：[{url, ms, fail, n}] */
        rankState: (urls) => orderUrls(Array.isArray(urls) ? urls : []).map(u => {
            const r = rank.get(normBase(u)) || {};
            return {url: u, ms: r.ms ?? null, fail: r.fail ?? 0, n: r.n ?? 0};
        }),
        /** 测速阶段缓存的页面正文（见 bodies），spider 的 home 可直接用来解析分类 */
        cachedBody,
    };
    SMART.set(id, api);
    return api;
}
