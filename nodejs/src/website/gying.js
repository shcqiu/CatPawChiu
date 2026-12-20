/**
 * 观影（gying）账号登录 + 会话
 *
 * 站点形态（实测 2026-12-01）：
 *   1. 任何页面先过「浏览器安全验证」——PoW 挑战：GET /res/pow 拿 {N,x,t}，
 *      算 y = x^(2^t) mod N，POST /res/pow（body `y=<hex>&id=<challenge_id>`）后才放行；
 *      挑战页里的 window.powChallengeId 要用 X-Pow-Id 头回传，浏览器端还强制计算耗时 ≥1s。
 *   2. 放行后仍显示「未登录，访问受限」，必须 POST /user/login 表单登录（账号 + 密码）。
 *   3. 登录态靠 cookie（PHPSESSID + browser_pow + browser_verified），整份缓存到 /gying/ck。
 *
 * 本文件既是配置面板的后端（/website/gying → /gying/*），也给 spider 提供会话与请求能力。
 */
import req from '../util/req.js';
import {TIMEOUT_LONG} from '../util/timeouts.js';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const DB = '/gying';

/**
 * 站点全部镜像（2026-12-02 实测只有这 4 个，且都走 www.）
 *   肖申克的救赎 / 阿甘正传 / 盗梦空间 / 星际穿越
 * 写 punycode 而不是中文：axios 拿中文 host 会 ECONNRESET。
 */
export const DEFAULT_URLS = [
    'https://www.xn--74qz10cqsltibh40akss.com',
    'https://www.xn--dpqv20e8ug6r8a.com',
    'https://www.xn--10vr61a3xc5x3b.com',
    'https://www.xn--kivn76b41nnhi.com',
    // 上游源多出来的第 5 个镜像（教父.com），2026-12-03 实测 200
    'https://www.xn--wcv59z.com',
];

/** 挑战页特征 / 未登录特征 */
const POW_PAGE_RE = /浏览器安全验证|powSolve-|pow\.worker-/;
const LOGIN_WALL_RE = /未登录|_BT\.PC\.HTML\(['"]?(login|nologin)/;
const POW_EXPIRED_RE = /"code"\s*:\s*419|浏览器验证已过期/;

const txt = (resp) => (typeof resp?.data === 'string' ? resp.data : JSON.stringify(resp?.data ?? ''));

/** 域名规范化：补协议、去尾斜杠、IDN 转 punycode */
export function normalizeUrl(input) {
    let s = String(input || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try {
        const u = new URL(s);
        return u.origin;
    } catch (e) {
        return '';
    }
}

// ---------------- DB ----------------

export const getAccount = async (server) => {
    const obj = await server.db.getObjectDefault(DB, {});
    return {
        username: String(obj?.username || ''),
        password: String(obj?.password || ''),
    };
};

export const setAccount = async (server, { username, password } = {}) => {
    if (username !== undefined) await server.db.push(`${DB}/username`, String(username || '').trim());
    if (password !== undefined) await server.db.push(`${DB}/password`, String(password || ''));
};

export const getUrls = async (server) => {
    const raw = await server.db.getObjectDefault(`${DB}/urls`, []);
    const list = [...new Set((Array.isArray(raw) ? raw : []).map(normalizeUrl).filter(Boolean))];
    // 默认域名是中文写法，必须过一遍 normalizeUrl 转成 punycode，
    // 否则 axios 拿中文 host 会直接 ECONNRESET（表现为 PoW/登录瞬间失败）。
    return list.length ? list : DEFAULT_URLS.map(normalizeUrl).filter(Boolean);
};

export const setUrls = async (server, urls) => {
    const list = [...new Set((Array.isArray(urls) ? urls : []).map(normalizeUrl).filter(Boolean))];
    await server.db.push(`${DB}/urls`, list);
    baseCache.clear();
    badUrls.clear();
    try { server.db.delete(`${DB}/base`); } catch (e) { /* 旧记忆作废 */ }
    return list;
};

export const getCk = async (server) => {
    const obj = await server.db.getObjectDefault(`${DB}/ck`, {});
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
};

export const setCk = async (server, cookies) => {
    await server.db.push(`${DB}/ck`, cookies || {});
};

/** 登录验证结果（配置页展示用） */
export const getState = async (server) => {
    const obj = await server.db.getObjectDefault(DB, {});
    return {
        username: String(obj?.username || ''),
        password: String(obj?.password || ''),
        nickname: String(obj?.nickname || ''),
        lastCheck: Number(obj?.lastCheck || 0),
        lastError: String(obj?.lastError || ''),
    };
};

export const setState = async (server, patch = {}) => {
    for (const [k, v] of Object.entries(patch)) {
        await server.db.push(`${DB}/${k}`, v);
    }
};

// ---------------- 域名择优 ----------------

/**
 * 四个镜像同源不同 CDN，实测延迟差 1~2 倍（最慢 2s、最快 0.7s），
 * 且站点会返回 200 的「安全验证」壳页 —— 所以不能用 HEAD / Promise.any，
 * 必须 GET 首页 + 校验内容 + 比延迟。
 */
const SITE_MARK_RE = /浏览器安全验证|powSolve-|_BT\.(?:PC|HTML|imghost|prefix)|_obj\s*=/;
const PROBE_HEADERS = {
    'User-Agent': UA,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Cache-Control': 'no-cache',
};

const BASE_TTL = 30 * 60 * 1000;   // 择优结果有效期，过期自动重测
const BAD_TTL = 10 * 60 * 1000;    // 连不通的域名拉黑时长

const baseCache = new Map();       // urls.join(',') -> {at, base, latency, list}
const badUrls = new Map();         // urls.join(',') -> Map<url, until>
const probing = new Set();         // 后台续测中，避免并发重复跑

/** 单域名探活：返回 {url, ok, ms, error}；只剩站点壳页也算可用（PoW 页是正常的） */
async function probeOne(url, timeout = 7000) {
    const t = Date.now();
    try {
        const resp = await req.get(url + '/', {
            headers: PROBE_HEADERS,
            timeout,
            // 与真实请求走同一条链路（含代理环境），测出来的延迟才有参考价值
            validateStatus: () => true,
            transformResponse: [(x) => x],
        });
        const ms = Date.now() - t;
        const body = typeof resp?.data === 'string' ? resp.data : '';
        if (resp?.status !== 200) return { url, ok: false, ms, error: `HTTP ${resp?.status || 0}` };
        if (!SITE_MARK_RE.test(body)) return { url, ok: false, ms, error: '不像观影站点' };
        return { url, ok: true, ms };
    } catch (e) {
        return { url, ok: false, ms: Date.now() - t, error: e?.code || e?.message || '连接失败' };
    }
}

/** 并发测所有域名，跑两轮取各自最好成绩。
 *
 * 原来两轮是 `await` 串行等完再跑第二轮，加上冠军复核一共 3 个串行批次；
 * 4 个镜像里只要有一个慢（7s 超时），首次进源就要等 20s+。
 * 现在两轮**同时起跑**：总耗时 = 最慢那一个域名，仍保留双采样抗抖动。
 * 冠军复核已去掉（本身就有两次采样），配置端列表也仍然完整。 */
export async function probeUrls(server) {
    const urls = await getUrls(server);
    const best = new Map();
    const merge = (r) => {
        const prev = best.get(r.url);
        if (!prev || (r.ok && (!prev.ok || r.ms < prev.ms))) best.set(r.url, r);
    };
    if (urls.length === 1) {
        const one = await probeOne(urls[0]);
        return { urls, list: [one], best: one.ok ? one : null };
    }
    await Promise.all([
        Promise.all(urls.map(u => probeOne(u).then(merge))),
        Promise.all(urls.map(u => probeOne(u).then(merge))),
    ]);
    const list = urls.map(u => best.get(u)).filter(Boolean);
    const ok = list.filter(x => x.ok).sort((a, b) => a.ms - b.ms);
    return { urls, list, best: ok[0] || null };
}

const aliveOf = (urls, cacheKey) => {
    const bad = badUrls.get(cacheKey);
    const now = Date.now();
    if (bad) for (const [u, until] of bad) if (until <= now) bad.delete(u);
    const alive = bad && bad.size ? urls.filter(u => !bad.has(u)) : urls;
    return alive.length ? alive : urls; // 全被拉黑就放行全部，别把自己锁死
};

const markBad = (cacheKey, url) => {
    if (!badUrls.has(cacheKey)) badUrls.set(cacheKey, new Map());
    badUrls.get(cacheKey).set(url, Date.now() + BAD_TTL);
    baseCache.delete(cacheKey);
};

const saveBase = async (server, record) => {
    try {
        await server.db.push(`${DB}/base`, record, true);
    } catch (e) { /* DB 不可用不影响本次 */ }
};

/** 真跑一轮测速并落库（同步/后台共用） */
async function measure(server, urls, cacheKey) {
    const alive = aliveOf(urls, cacheKey);
    const real = alive.length === urls.length
        ? await probeUrls(server)
        : await (async () => {
            const rows = await Promise.all(alive.map(u => probeOne(u)));
            const ok = rows.filter(x => x.ok).sort((a, b) => a.ms - b.ms);
            return { urls: alive, list: rows, best: ok[0] || null };
        })();
    const chosen = real.best?.url || alive[0] || urls[0];
    const record = {
        url: chosen,
        latency: real.best?.ms ?? -1,
        at: Date.now(),
        list: real.list,
    };
    baseCache.set(cacheKey, { at: record.at, base: chosen, latency: record.latency, list: real.list });
    await saveBase(server, record);
    console.log(`[gying] 域名择优 → ${chosen} (${record.latency}ms) | ${real.list.map(x => `${x.url.replace(/^https?:\/\//, '')}=${x.ok ? x.ms + 'ms' : '×'}`).join(' ')}`);
    return chosen;
}

/** 记忆过期后不阻塞当前请求：后台续测，测完自动换线路 */
function scheduleRefresh(server, urls, cacheKey) {
    if (probing.has(cacheKey)) return;
    probing.add(cacheKey);
    measure(server, urls, cacheKey)
        .catch(e => console.warn('[gying] 后台测速失败:', e?.message))
        .finally(() => probing.delete(cacheKey));
}

/**
 * 选一个当前最快的域名。
 * 顺序：内存 → DB（手动固定 latency=0 或仍在 TTL 内）→ 过期则「先用旧的 + 后台续测」→ 首次/强制才同步实测。
 */
export async function pickBase(server, force = false) {
    const urls = await getUrls(server);
    const cacheKey = urls.join(',');
    const now = Date.now();
    if (urls.length === 1) return urls[0];

    if (!force) {
        let saved = null;
        try {
            saved = await server.db.getObjectDefault(`${DB}/base`, null);
        } catch (e) { saved = null; }
        // 手动固定（latency===0）优先于内存缓存，否则 /domain-speed/prefer 固定后要等 30 分钟 TTL 才生效
        if (Number(saved?.latency) === 0 && urls.includes(saved.url)) {
            baseCache.set(cacheKey, { at: now, base: saved.url, latency: -1, list: Array.isArray(saved.list) ? saved.list : [] });
            return saved.url;
        }
        const mem = baseCache.get(cacheKey);
        if (mem && now - mem.at < BASE_TTL && urls.includes(mem.base)) return mem.base;
        if (saved?.url && urls.includes(saved.url)) {
            if (!saved.at || now - saved.at < BASE_TTL) {
                baseCache.set(cacheKey, {
                    at: saved.at || now,
                    base: saved.url,
                    latency: Number(saved.latency) || -1,
                    list: Array.isArray(saved.list) ? saved.list : [],
                });
                return saved.url;
            }
            // 过期了：本次继续用旧线路，避免给用户请求平白加 3 秒
            baseCache.set(cacheKey, {
                at: saved.at,
                base: saved.url,
                latency: Number(saved.latency) || -1,
                list: Array.isArray(saved.list) ? saved.list : [],
            });
            scheduleRefresh(server, urls, cacheKey);
            return saved.url;
        }
    }

    return measure(server, urls, cacheKey);
}

/** 清掉择优记忆（手动固定后想恢复自动，或排查问题时用） */
export function forgetBase(server) {
    baseCache.clear();
    badUrls.clear();
    if (server) {
        try { server.db.delete(`${DB}/base`); } catch (e) { /* 忽略 */ }
    }
}

/**
 * 当前域名连不通时换一个：拉黑它、挑次快的、把会话的 base 换过去。
 * cookie jar 是跨域名共用的（同一套后端），所以换域名后无需重新登录；
 * PoW 状态要重置，因为 browser_verified 与首次访问的域名绑定。
 */
export async function failover(server, session) {
    if (!server || !session) return false;
    const urls = await getUrls(server);
    if (urls.length < 2) return false;
    const cacheKey = urls.join(',');
    const old = session.base;
    if (old) markBad(cacheKey, old);
    const alive = aliveOf(urls, cacheKey);
    const rows = await Promise.all(alive.filter(u => u !== old).map(u => probeOne(u)));
    const ok = rows.filter(x => x.ok).sort((a, b) => a.ms - b.ms);
    const next = ok[0]?.url || alive.find(u => u !== old);
    if (!next || next === old) return false;
    session.base = next;
    session.baseUrl = next;
    session.verified = false;
    session.homeBody = '';
    baseCache.set(cacheKey, { at: Date.now(), base: next, latency: ok[0]?.ms ?? -1, list: rows });
    await saveBase(server, { url: next, latency: ok[0]?.ms ?? -1, at: Date.now(), list: rows });
    console.log(`[gying] 域名故障切换 ${old || '(空)'} → ${next}`);
    return true;
}

// ---------------- 会话 ----------------

/**
 * 会话对象：cookies 用普通对象保存，登录/PoW 状态都在内存里，
 * 进程重启后靠 /gying/ck 里缓存的 cookie 复用（避免每次起播都重新登录）。
 */
export function createSession(base, { username = '', password = '', cookies = {} } = {}) {
    // browser_pow / browser_verified 是 5 分钟就过期的 PoW 票据，跨进程复用没有意义；
    // 带着过期的 pow cookie 反而会让站点不下发新挑战页（我们以为验证过了，内容页却永远「访问受限」）。
    // 长期有效的是 app_auth / PHPSESSID，只保留它们。
    const jar = {};
    for (const [k, v] of Object.entries(cookies || {})) {
        if (k === 'browser_pow' || k === 'browser_verified') continue;
        if (v === 'deleted') continue;
        jar[k] = v;
    }
    return {
        base,
        cookies: jar,
        baseUrl: base,
        username,
        password,
        verified: false,
        loggedIn: false,
        nickname: '',
        homeBody: '',
        powPromise: null,
        loginPromise: null,
    };
}

const cookieHeader = (session) => Object.entries(session.cookies || {})
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');

const absorbCookies = (session, resp) => {
    const sc = resp?.headers?.['set-cookie'];
    if (!Array.isArray(sc)) return;
    session.cookies = session.cookies || {};
    for (const line of sc) {
        const kv = String(line).split(';')[0];
        const i = kv.indexOf('=');
        if (i > 0) session.cookies[kv.slice(0, i).trim()] = kv.slice(i + 1).trim();
    }
};

/**
 * 统一请求：自动带 cookie / 收集 set-cookie。
 * 只有 2xx 与 403（站点用 403 返回 JSON 提示）才算有效响应，其余返回空串。
 */
export async function request(session, method, path, body, extraHeaders, depth = 0) {
    const headers = {
        'User-Agent': UA,
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Referer: session.base + '/',
        ...(extraHeaders || {}),
    };
    const ck = cookieHeader(session);
    if (ck) headers.Cookie = ck;
    let resp;
    let netError = null;
    try {
        if (method === 'POST') {
            if (!headers['Content-Type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
            resp = await req.post(session.base + path, body ?? '', {
                headers,
                timeout: TIMEOUT_LONG,
                validateStatus: () => true,
                transformResponse: [(x) => x],
            });
        } else {
            resp = await req.get(session.base + path, {
                headers,
                timeout: TIMEOUT_LONG,
                validateStatus: () => true,
                transformResponse: [(x) => x],
            });
        }
    } catch (e) {
        netError = e;
    }
    // 连不上（域名挂了 / DNS 污染）就换一个镜像重试，别让整次起播失败
    if (netError && depth === 0 && session.server) {
        try {
            if (await failover(session.server, session)) {
                return request(session, method, path, body, extraHeaders, depth + 1);
            }
        } catch (e) { /* 换不动就按失败处理 */ }
    }
    if (!resp) return '';
    absorbCookies(session, resp);
    const status = resp?.status || 0;
    if (status !== 200 && status !== 403) return '';
    return txt(resp);
}

/**
 * 解一次 PoW：挑战页 → /res/pow → BigInt 平方 → 提交
 * 顺便把首页 HTML 留在 session.homeBody 里，登录态判断就不用再多请求一次首页。
 */
export const ensurePow = (session) => {
    if (session.verified) return Promise.resolve(true);
    if (session.powPromise) return session.powPromise;
    session.powPromise = (async () => {
        try {
            const home = await request(session, 'GET', '/');
            if (!home) return false;
            session.homeBody = home;
            if (!POW_PAGE_RE.test(home)) {
                session.verified = true;
                return true;
            }
            const pageId = (home.match(/window\.powChallengeId="([^"]+)"/) || [])[1] || '';
            const raw = await request(session, 'GET', '/res/pow', null, {
                Accept: 'application/json',
                'X-Pow-Id': pageId,
            });
            let pow;
            try {
                pow = JSON.parse(raw);
            } catch (e) {
                return false;
            }
            if (!pow?.N || !pow?.x || !pow?.t) return false;
            const ops = Number(pow.t);
            // 正常是 10 万次左右（本机 ~1.4s）；异常大就直接放弃，别把请求拖死
            if (!Number.isFinite(ops) || ops <= 0 || ops > 5e6) return false;
            const t0 = Date.now();
            const N = BigInt('0x' + pow.N);
            let y = BigInt('0x' + pow.x);
            for (let i = 0; i < ops; i++) y = (y * y) % N;
            // 浏览器端强制「计算耗时 ≥1s」，太快提交会被判机器（上游保守用 3s，这里折中 1.5s）
            const cost = Date.now() - t0;
            const minMs = Number(process.env.GY_POW_MIN_MS || 1500);
            if (cost < minMs) await new Promise(r => setTimeout(r, minMs - cost));
            const id = pow.challenge_id || pageId || '';
            const sub = await request(session, 'POST', '/res/pow', `y=${y.toString(16)}&id=${encodeURIComponent(id)}`);
            if (/"success"\s*:\s*true/.test(sub)) {
                session.verified = true;
                const after = await request(session, 'GET', '/');
                if (after) session.homeBody = after;
                return true;
            }
            return false;
        } catch (e) {
            console.error('[gying] PoW 异常:', e?.message);
            return false;
        } finally {
            session.powPromise = null;
        }
    })();
    return session.powPromise;
};

/** 用最近一次首页 HTML 判断是否真的还登录着（没有就去取一次） */
const cookieAlive = async (session) => {
    if (!Object.keys(session.cookies || {}).length) return false;
    const home = session.homeBody || await request(session, 'GET', '/');
    if (home) session.homeBody = home;
    if (!home) return false;
    if (POW_PAGE_RE.test(home)) return false;
    return !LOGIN_WALL_RE.test(home);
};

/**
 * 账号密码登录。
 * 关键：站点的 PoW（browser_pow / browser_verified）5 分钟就过期，
 * 但 app_auth / PHPSESSID 是长期有效的 —— 所以**永远不要清空 cookie**，
 * 只把 PoW 状态重置后带着原 cookie 重算一次，再看是否已经登录。
 * （之前是「清空 cookie → 复用 verified=true → 跳过 PoW」，结果登录必然失败、
 *   还会连锁触发 fetchText 反复重试，一次分类要 30 秒。）
 */
export const ensureLogin = (session) => {
    if (session.loggedIn) return Promise.resolve(true);
    if (session.loginPromise) return session.loginPromise;
    session.loginPromise = (async () => {
        const doLogin = async () => {
            if (!session.username || !session.password) {
                session.lastError = '未配置账号密码';
                return false;
            }
            await request(session, 'GET', '/user/login/');
            const body = 'code=&siteid=1&dosubmit=1&cookietime=10506240'
                + `&username=${encodeURIComponent(session.username)}`
                + `&password=${encodeURIComponent(session.password)}`;
            const raw = await request(session, 'POST', '/user/login', body, {
                Referer: session.base + '/user/login/',
            });
            let data = {};
            try {
                data = JSON.parse(raw);
            } catch (e) {
                data = {};
            }
            if (Number(data?.code) === 200) {
                session.loggedIn = true;
                session.homeBody = '';
                return true;
            }
            session.lastError = data?.captcha
                ? '站点要求输入验证码，请稍后在浏览器登录一次'
                : (data?.msg || '登录失败，请检查账号密码');
            return false;
        };

        try {
            // 1. 先带着已有 cookie 补一次 PoW（可能本来就登录着，只是 pow 过期）
            let ok = await ensurePow(session);
            if (ok && await cookieAlive(session)) {
                session.loggedIn = true;
                return true;
            }
            // 2. 还不行就登录；PoW 过期会让登录接口返回失败，所以失败后再补一次
            for (let attempt = 0; attempt < 2; attempt++) {
                if (!session.verified) {
                    ok = await ensurePow(session);
                    if (!ok) continue;
                }
                if (await doLogin()) return true;
                if (!/验证码/.test(session.lastError || '')) {
                    // 可能是 PoW 中途过期：重置后重试一轮
                    session.verified = false;
                    session.homeBody = '';
                    continue;
                }
                break;
            }
            return false;
        } catch (e) {
            session.lastError = e?.message || '登录异常';
            return false;
        } finally {
            session.loginPromise = null;
        }
    })();
    return session.loginPromise;
};

/**
 * 带登录态的 GET：挑战过期（419）时重新解 PoW 再来一次；
 * 遇到未登录（跳登录页）时重新登录再来一次。
 */
/** 丢掉 PoW 票据，强制站点重新下发挑战页（站点把「pow 失效」也当成未登录） */
const dropPowCookies = (session) => {
    if (session.cookies) {
        delete session.cookies.browser_pow;
        delete session.cookies.browser_verified;
    }
    session.verified = false;
    session.homeBody = '';
};

export async function fetchText(session, path, { retry = 2 } = {}) {
    await ensurePow(session);
    await ensureLogin(session);
    for (let attempt = 0; ; attempt++) {
        const body = await request(session, 'GET', path);
        const challenge = POW_EXPIRED_RE.test(body) || POW_PAGE_RE.test(body);
        const wall = !challenge && LOGIN_WALL_RE.test(body);
        if (!challenge && !wall) return body;
        if (attempt >= retry) return body;
        if (challenge) {
            session.verified = false;
            session.homeBody = '';
            await ensurePow(session);
            continue;
        }
        // 撞到「未登录」：先补登录；还不行就把 pow 票据丢掉重算一次
        session.loggedIn = false;
        session.homeBody = '';
        await ensureLogin(session);
        if (attempt >= 1) {
            dropPowCookies(session);
            await ensurePow(session);
            await ensureLogin(session);
        }
    }
}

/** 按当前配置建一个可用会话（域名择优 + 复用 /gying/ck 的 cookie） */
export async function openSession(server) {
    const [base, account, ck] = await Promise.all([pickBase(server), getAccount(server), getCk(server)]);
    const session = createSession(base, {
        username: account.username,
        password: account.password,
        cookies: ck,
    });
    // 域名挂了要能自动换，request() 里需要 server 句柄
    session.server = server;
    return session;
}

/** 登录成功后把 cookie 落库，下次起播直接复用（只存长期有效的，pow 票据不落库） */
export const persistSession = async (server, session) => {
    if (!session.loggedIn) return;
    const jar = {};
    for (const [k, v] of Object.entries(session.cookies || {})) {
        if (k === 'browser_pow' || k === 'browser_verified') continue;
        if (v === 'deleted') continue;
        jar[k] = v;
    }
    if (Object.keys(jar).length) await setCk(server, jar);
};

/** 从 /user/login_devices 页面解析昵称（站点把用户信息塞在 _obj.header 里） */
const readNickname = async (session) => {
    const page = await request(session, 'GET', '/user/login_devices');
    if (!page || LOGIN_WALL_RE.test(page)) return '';
    const m = page.match(/_obj\s*\.\s*header\s*=\s*(\{[\s\S]*?\})\s*;/);
    if (!m) return '';
    try {
        const header = JSON.parse(m[1]);
        return String(header?.u?.n || header?.u?.username || '');
    } catch (e) {
        return '';
    }
};

/**
 * 配置页「保存并验证」：先落库，再用新账号跑一次真实登录。
 * 返回 {valid, nickname, message}
 */
export async function verifyAccount(server, username, password) {
    const uname = String(username || '').trim();
    if (!uname || !password) return { valid: false, message: '请填写账号和密码' };
    await setAccount(server, { username: uname, password: String(password) });
    const base = await pickBase(server, true);
    const session = createSession(base, { username: uname, password: String(password) });
    session.server = server;
    const ok = await ensureLogin(session);
    if (!ok) {
        const message = session.lastError || '登录失败，请检查账号密码';
        await setState(server, { lastCheck: Date.now(), lastError: message });
        return { valid: false, message };
    }
    const nickname = await readNickname(session);
    await setCk(server, session.cookies);
    await setState(server, { nickname, lastCheck: Date.now(), lastError: '' });
    return { valid: true, nickname, message: nickname ? `登录成功：${nickname}` : '登录成功' };
}

export default async function gying(fastify) {
    fastify.get('/account', async (req, res) => {
        res.send({ code: 0, data: await getState(req.server) });
    });

    fastify.put('/account', async (req, res) => {
        await setAccount(req.server, {
            username: req.body?.username,
            password: req.body?.password,
        });
        res.send({ code: 0 });
    });

    fastify.post('/account/check', async (req, res) => {
        const { username, password } = req.body || {};
        const r = await verifyAccount(req.server, username, password);
        res.send({ code: r.valid ? 0 : -1, data: r, message: r.message });
    });

    // 当前使用的镜像 + 各镜像实测延迟（配置端「域名设置」里展示）
    fastify.get('/base', async (req, res) => {
        const urls = await getUrls(req.server);
        const cacheKey = urls.join(',');
        const mem = baseCache.get(cacheKey);
        if (mem && Date.now() - mem.at < BASE_TTL * 4) {
            return res.send({ code: 0, data: { base: mem.base, latency: mem.latency, at: mem.at, list: mem.list || [], urls } });
        }
        let saved = null;
        try { saved = await req.server.db.getObjectDefault(`${DB}/base`, null); } catch (e) { saved = null; }
        if (saved?.url) {
            return res.send({ code: 0, data: { base: saved.url, latency: saved.latency, at: saved.at, list: saved.list || [], urls } });
        }
        const probe = await probeUrls(req.server);
        res.send({ code: 0, data: { base: probe.best?.url || urls[0], latency: probe.best?.ms ?? -1, at: Date.now(), list: probe.list, urls } });
    });

    // 立即重新测速并切换（不看缓存）
    fastify.post('/base/probe', async (req, res) => {
        baseCache.clear();
        badUrls.clear();
        const base = await pickBase(req.server, true);
        const mem = baseCache.get((await getUrls(req.server)).join(',')) || {};
        res.send({ code: 0, data: { base, latency: mem.latency ?? -1, at: mem.at || Date.now(), list: mem.list || [] } });
    });

    fastify.get('/urls', async (req, res) => {
        res.send({ code: 0, data: await getUrls(req.server) });
    });

    fastify.put('/urls', async (req, res) => {
        await setUrls(req.server, req.body);
        res.send({ code: 0 });
    });

    fastify.delete('/urls', async (req, res) => {
        await req.server.db.push(`${DB}/urls`, []);
        forgetBase(req.server);
        res.send({ code: 0 });
    });
}
