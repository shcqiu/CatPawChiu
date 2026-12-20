/**
 * 上游源网盘资源站（聚影）
 * 注：盘链、123臻藏阁、鸭社已于 2026-12-19 移除。
 *
 * 协议（对齐上游包 index.js 实证）：
 *   jying        JSON REST  /api/app/movies/?q=&page=&page_size=             + 账号(JWT)
 *
 * 播放列表一律交给 util/pan.js 的 detail()/play()，不重复造轮子。
 */
import req from '../../util/req.js';
import { detail as panDetail, play as panPlay, proxy as panProxy } from '../../util/pan.js';
import { getConfig } from '../../website/pan-sites.js';
import {TIMEOUT_LONG} from '../../util/timeouts.js';
import { btFetch, mergeCookie } from '../../util/btwaf.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const PAN_LINK_RE = /https?:\/\/(?:drive\.uc\.cn|pan\.quark\.cn|www\.alipan\.com|www\.aliyundrive\.com|www\.alipan\.cn|115\.com|115cdn\.com|pan\.baidu\.com|yun\.baidu\.com|www\.123pan\.com|www\.123684\.com|www\.123865\.com|cloud\.189\.cn|pan\.xunlei\.com|mypikpak\.com|www\.guangya\.net\/(?:down|link))[^\s"'<>\\）)】\]]+/gi;

const encodeId = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const decodeId = (s) => {
    try {
        const o = JSON.parse(Buffer.from(String(s || ''), 'base64url').toString('utf8'));
        return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
    } catch (_) { return null; }
};

const headersOf = (cfg) => ({
    'User-Agent': UA,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    ...(cfg.base ? { Referer: cfg.base + '/' } : {}),
    ...(cfg.cookie ? { Cookie: cfg.cookie } : {}),
    ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
});

/** 宝塔 WAF 放行 Cookie（按站源 key 缓存，与用户配置的 Cookie 合并使用） */
const wafCookie = new Map();

async function getText(url, cfg) {
    const key = String(cfg?.key || '');
    try {
        const cookie = mergeCookie(cfg?.cookie || '', wafCookie.get(key) || '');
        const r = await btFetch(url, {
            cookie, referer: cfg.base + '/', ua: UA, timeout: TIMEOUT_LONG,
            headers: cfg.token ? {Authorization: `Bearer ${cfg.token}`} : {},
        });
        if (r.cookie && r.cookie !== cookie) wafCookie.set(key, r.cookie);
        if (r.status !== 200) {
            markAuthExpired(cfg, r.status, r.data);
            return '';
        }
        return String(r.data || '');
    } catch (_) { return ''; }
}

/** 发 JSON POST，返回解析后的对象；用于聚影 access 接口 */
async function postJson(url, body, cfg) {
    try {
        const r = await req.post(url, JSON.stringify(body), {
            headers: {...headersOf(cfg), 'Content-Type': 'application/json'},
            timeout: TIMEOUT_LONG, proxy: false,
            validateStatus: () => true, transformResponse: [(x) => x],
        });
        if (r.status !== 200 && r.status !== 201) {
            markAuthExpired(cfg, r.status, r.data);
            return asJson(r.data);
        }
        return asJson(r.data);
    } catch (_) { return null; }
}

/**
 * 登录态过期的可见化。
 *
 * Cookie/Token 型接口在会话过期后返回 401 + {"success":false,"message":"请先登录"}，
 * 而原来的 `status !== 200 → return ''` 把它吞成了「这个源没有内容」：
 * 用户只看到空列表，配置端还挂着上次检测出来的「登录有效」，根本无从判断。
 * 这里顺手把状态写回 DB，配置端「账号/Cookie」那一栏就会显示登录已过期。
 *
 * 5 分钟内只写一次：详情页一次要发好几个请求，不能每个都落盘。
 */
const authMarkAt = new Map();
function markAuthExpired(cfg, status, body) {
    const server = cfg?.__server;
    const key = String(cfg?.key || '');
    if (!server?.db || !key) return;
    const text = typeof body === 'string' ? body : '';
    const authLike = status === 401 || status === 403
        || /ADMIN_AUTH_REQUIRED|请先登录|未登录|请登录|AUTH_REQUIRED/.test(text.slice(0, 400));
    if (!authLike) return;
    const now = Date.now();
    if (now - (authMarkAt.get(key) || 0) < 5 * 60 * 1000) return;
    authMarkAt.set(key, now);
    const message = '登录已过期，请重新登录后粘贴新的 Cookie';
    console.log(`[${cfg.name || key}] ${message}（HTTP ${status}）`);
    Promise.resolve(server.db.push(`/pan-sites/${key}/state`, {valid: false, checkedAt: now, message}))
        .catch(() => { /* DB 不可用不影响本次请求 */ });
}

const asJson = (text) => {
    if (text && typeof text === 'object') return text;
    try { return JSON.parse(text); } catch (_) { return null; }
};

/** 从任意对象里找网盘链接（兼容字段名差异） */
function linksFromItem(item) {
    const out = [];
    const scan = (v) => {
        if (typeof v === 'string') {
            for (const m of v.match(PAN_LINK_RE) || []) out.push(m);
        } else if (Array.isArray(v)) {
            v.forEach(scan);
        } else if (v && typeof v === 'object') {
            Object.values(v).forEach(scan);
        }
    };
    scan(item);
    return [...new Set(out)];
}

const nameOf = (item) => String(item?.title?.rendered || item?.title || item?.name || item?.vod_name || item?.subject || '未命名')
    .replace(/<[^>]+>/g, '').replace(/&#\d+;/g, '').trim();

const picOf = (item) => String(item?.poster_url || item?.cover || item?.vod_pic || item?.pic || '');

const idOf = (item) => String(item?.id ?? item?.vod_id ?? item?.ID ?? '');

function toVod(key, item, links) {
    return {
        vod_id: encodeId({ k: key, i: idOf(item), n: nameOf(item), p: picOf(item), u: links || linksFromItem(item) }),
        vod_name: nameOf(item),
        vod_pic: picOf(item),
        vod_remarks: Array.isArray(links) && links.length ? `${links.length} 条网盘` : '',
    };
}

const empty = (page = 1) => ({ page, pagecount: 1, total: 0, limit: 20, list: [] });

// ---------------- 聚影：JSON REST ----------------

async function jsonList(key, cfg, { tid = '', page = 1, wd = '' }) {
    const size = 20;
    const q = new URLSearchParams({ page: String(page), page_size: String(size) });
    if (tid) q.set('category', tid);
    if (wd) q.set('q', wd);
    const text = await getText(`${cfg.base}/api/app/movies/?${q}`, cfg);
    const data = asJson(text);
    const rows = data?.data?.videos || data?.data?.list || data?.data?.results
        || data?.videos || data?.list || data?.results || [];
    if (!Array.isArray(rows) || !rows.length) return { rows: [], total: 0, pagecount: 1 };
    const total = Number(data?.data?.total ?? data?.total ?? rows.length) || rows.length;
    return { rows, total, pagecount: Math.max(1, Math.ceil(total / size)) };
}

// 站点分类接口偶发 404 / 返回空数组（实测 2026-12：jying home.categories 为空）。
// 用一组该站确实支持的标准分类兜底，保证用户进站能看到分类而不是孤零零一个「全部」。
const JYING_CLASSES = [
    { type_id: 'movie', type_name: '电影' },
    { type_id: 'tv', type_name: '电视剧' },
    { type_id: 'variety', type_name: '综艺' },
    { type_id: 'anime', type_name: '动漫' },
    { type_id: 'doc', type_name: '纪录片' },
];

async function jsonHome(key, cfg) {
    let classes = [];
    const text = await getText(cfg.base + '/api/app/home-initial-data/', cfg);
    const data = asJson(text);
    const cats = data?.data?.categories || data?.data?.list || data?.categories || [];
    if (Array.isArray(cats) && cats.length) {
        classes = cats.map(c => ({ type_id: String(c.id ?? c.type_id ?? c.key ?? ''), type_name: String(c.name ?? c.type_name ?? c.title ?? '') }))
            .filter(c => c.type_id && c.type_name);
    }
    // 分类接口没给有效分类：用标准分类兜底（jying 按 category slug 过滤）
    if (!classes.length) classes = key === 'jying' ? JYING_CLASSES.slice() : [];
    if (!classes.length) classes = [{ type_id: '', type_name: '全部' }];
    const { rows } = await jsonList(key, cfg, { page: 1 });
    return { class: classes, list: rows.slice(0, 20).map(r => toVod(key, r)) };
}

// ---------------- 统一工厂 ----------------

/** 解出 JWT 的过期时间（毫秒）；解析失败返回 0 */
function jwtExp(token) {
    try {
        const p = String(token || '').split('.')[1];
        if (!p) return 0;
        const o = JSON.parse(Buffer.from(p.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
        return Number(o?.exp || 0) * 1000;
    } catch (_) { return 0; }
}

const jyTokens = new Map();

/**
 * 聚影 v2 接口需要 `Authorization: Bearer <token>`。
 * 账号密码存在时按需自动登录并把 token 写回 DB，避免用户每次都要去配置端点一次检测。
 */
async function ensureJyingToken(cfg) {
    if (!cfg) return '';
    const now = Date.now();
    let token = String(cfg.token || '');
    let exp = jwtExp(token);
    if (token && exp && exp > now + 60_000) return token;
    const cached = jyTokens.get('jying');
    if (cached && (!cached.exp || cached.exp > now + 60_000)) {
        cfg.token = cached.token;
        return cached.token;
    }
    if (cfg.username && cfg.password) {
        const r = await postJson(`${cfg.base}/api/app/login/`, {username: cfg.username, password: cfg.password}, {...cfg, token: ''});
        const next = r?.token || r?.access || r?.data?.token || '';
        if (next) {
            token = String(next);
            exp = jwtExp(token);
            cfg.token = token;
            jyTokens.set('jying', {token, exp});
            if (cfg.__server?.db) {
                Promise.resolve(cfg.__server.db.push('/pan-sites/jying/token', token)).catch(() => {});
            }
            return token;
        }
    }
    return token || '';
}

function createPanSite(key, def) {
    const cfgOf = async (server) => {
        let cfg = await getConfig(server, key);
        // getText 里要能把「登录过期」写回状态，但它的签名只有 (url, cfg)，
        // 逐个改调用点动静太大，这里挂一个内部字段带过去
        if (cfg) cfg.__server = server;
        if (cfg && key === 'jying') await ensureJyingToken(cfg);
        return cfg;
    };

    return {
        meta: { key, name: `${def.name} [网盘]`, type: 3, searchable: 1, quickSearch: 0, filterable: 1 },
        api: async (fastify) => {
            fastify.post('/init', async () => ({}));

            fastify.post('/home', async (inReq) => {
                const cfg = await cfgOf(inReq.server);
                if (!cfg) return { class: [] };
                return await jsonHome(key, cfg);
            });

            fastify.post('/category', async (inReq) => {
                const cfg = await cfgOf(inReq.server);
                if (!cfg) return empty();
                const tid = String(inReq.body?.id || '');
                const page = Math.max(1, Number(inReq.body?.page) || 1);
                const r = await jsonList(key, cfg, { tid, page });
                return {
                    page,
                    pagecount: r.pagecount || 1,
                    total: r.total || r.rows.length,
                    limit: 20,
                    list: r.rows.map(item => toVod(key, item)),
                };
            });

            fastify.post('/search', async (inReq) => {
                const cfg = await cfgOf(inReq.server);
                const wd = String(inReq.body?.wd || inReq.body?.keyword || '').trim();
                const page = Math.max(1, Number(inReq.body?.page) || 1);
                if (!cfg || !wd) return empty(page);
                const r = await jsonList(key, cfg, { page, wd });
                return {
                    page, pagecount: r.pagecount || 1, total: r.total || r.rows.length, limit: 20,
                    list: r.rows.map(item => toVod(key, item)),
                };
            });

            fastify.post('/detail', async (inReq) => {
                const cfg = await cfgOf(inReq.server);
                const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id;
                const pack = decodeId(raw);
                if (!pack || !cfg) return { list: [] };
                let links = Array.isArray(pack.u) ? pack.u : [];
                let metaInfo = null;
                let note = '';

                // 聚影：v2 接口。详情用 /api/app/movie/{id}/detail/，资源用 /api/app/movie/{id}/resources/（需 Bearer token），
                // 每条资源再用 access_endpoint + access_ticket 换真实分享链接。
                if (key === 'jying' && !links.length && pack.i) {
                    const token = await ensureJyingToken(cfg);
                    const detail = asJson(await getText(`${cfg.base}/api/app/movie/${encodeURIComponent(pack.i)}/detail/`, cfg))?.data || {};
                    metaInfo = {
                        name: detail.title || pack.n,
                        pic: detail.cover || detail.cover_url || pack.p,
                        content: String(detail.description || '').replace(/<[^>]+>/g, '').trim(),
                        year: detail.year, area: detail.region, typeName: detail.category_name,
                        actor: detail.actors, director: detail.director,
                    };
                    if (!token) {
                        note = '聚影接口需要登录：请在「站源 → 编辑」里填写账号密码后重新检测。';
                    } else {
                        const rj = asJson(await getText(`${cfg.base}/api/app/movie/${encodeURIComponent(pack.i)}/resources/`, cfg));
                        const resources = Array.isArray(rj?.resources) ? rj.resources : [];
                        for (const res of resources.slice(0, 20)) {
                            let u = res.share_link_with_code || res.share_link || res.raw_share_link || '';
                            let code = res.access_code || res.extraction_code || '';
                            if (!u && res.access_endpoint && res.access_ticket) {
                                const ac = await postJson(cfg.base + res.access_endpoint, {access_ticket: res.access_ticket}, cfg);
                                u = ac?.target || ac?.url || ac?.data?.target || ac?.data?.url || '';
                                code = ac?.access_code || ac?.data?.access_code || code;
                            }
                            if (!u) continue;
                            if (code && !/[?&](?:pwd|password|code)=/i.test(u)) {
                                u += (u.includes('?') ? '&' : '?') + 'pwd=' + encodeURIComponent(code);
                            }
                            if (!links.includes(u)) links.push(u);
                        }
                        if (!links.length && !resources.length && !rj) {
                            note = '聚影资源接口返回异常（可能登录态已失效），请在「站源 → 编辑」里重新填写账号密码并检测。';
                        }
                    }
                }

                const name = metaInfo?.name || pack.n || '网盘资源';
                const pic = metaInfo?.pic || pack.p || '';
                if (!links.length) {
                    return {
                        list: [{
                            vod_id: raw,
                            vod_name: name,
                            vod_pic: pic,
                            vod_content: note || '未提取到网盘分享链接：站点正文可能是加密壳或需要更新的登录 Cookie，请在「站源 → 编辑」里重新验证/粘贴 Cookie。',
                            vod_play_from: '',
                            vod_play_url: '',
                        }],
                    };
                }
                if (!cfg.agg) links = links.slice(0, 1);
                try {
                    const parsed = await panDetail(links, inReq);
                    if (parsed?.froms && parsed?.urls) {
                        const extra = {};
                        if (metaInfo?.year) extra.vod_year = String(metaInfo.year);
                        if (metaInfo?.area) extra.vod_area = metaInfo.area;
                        if (metaInfo?.typeName) extra.type_name = metaInfo.typeName;
                        if (metaInfo?.actor) extra.vod_actor = metaInfo.actor;
                        if (metaInfo?.director) extra.vod_director = metaInfo.director;
                        return {
                            list: [{
                                vod_id: raw,
                                vod_name: name,
                                vod_pic: pic,
                                vod_content: metaInfo?.content || `共 ${links.length} 条网盘分享${cfg.agg ? '' : '（聚合解析关闭，仅显示第一条）'}`,
                                ...extra,
                                vod_play_from: parsed.froms,
                                vod_play_url: parsed.urls,
                            }],
                        };
                    }
                } catch (e) {
                    console.warn(`[pan-sites/${key}] detail:`, e?.message);
                }
                return { list: [] };
            });

            fastify.post('/play', async (inReq, outResp) => panPlay(inReq, outResp));
            // 优夕/夸克等直链失效或转码播放时，客户端会走这里的中转地址
            fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        },
    };
}

const DEFS = {
    jying: { name: '聚影', mode: 'account' },
};

const sites = Object.entries(DEFS).map(([key, def]) => createPanSite(key, def));
export default sites;
