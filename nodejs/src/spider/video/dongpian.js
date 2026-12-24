/**
 * 懂片帝（dongpian7.com / dongpian10.com）—— 猫源站源
 *
 * 两个域名是同一套前端与后端的镜像，接口与数据完全一致。
 * 站点是 React SPA，页面本身只是空壳，真正的列表/详情/播放走匿名 JSON API：
 *   GET  /v1/runtime/bootstrap                  频道与筛选配置（可匿名）
 *   GET  /v1/feed/home                          首页推荐
 *   GET  /v1/browse/catalog?...                 分类/搜索（q=关键词，kind=频道）
 *   GET  /v1/catalog/<variantId>                详情 + 分集 token
 *   GET  /v1/playback/resolve/<episodeToken>    分集线路
 *   POST /v1/playback/resolve-line              resolve:// 票据换真实 m3u8/mp4
 *
 * 所有 /v1/ 请求都要带 HMAC-SHA256 签名：
 *   signature = hex(HMAC-SHA256(SECRET, METHOD + "\n" + path + search + "\n" + ts + "\n" + nonce))
 * 密钥来自前端 bundle（movie-card-runtime），host 头必须是实际请求的域名。
 *
 * 上游对新建 TLS 连接偶发 ECONNRESET（curl/node 均会遇到，浏览器因为连接复用稳定），
 * 所以这里固定 IPv4 + keepAlive，并做短退避重试；失败会在两个域名之间轮换。
 */
import crypto from 'node:crypto';
import https from 'node:https';
import axios from 'axios';
import {TIMEOUT_NORMAL, TIMEOUT_LONG} from '../../util/timeouts.js';

const KEY = 'dongpian';
const NAME = '懂片帝';
const SECRET = '8b9a908a05eac640e1ee06f52acaa741bfe4ba9e004eeffdbeb635e532e06666';
const HOSTS = ['dongpian7.com', 'dongpian10.com'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const RETRY_DELAYS = [200, 500, 1000];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const httpsAgent = new https.Agent({
    keepAlive: true,
    family: 4,
    maxSockets: 6,
    maxFreeSockets: 3,
    keepAliveMsecs: 30000,
});

const CLASSES = [
    {type_id: 'latest', type_name: '最新推荐'},
    {type_id: 'series', type_name: '电视剧'},
    {type_id: 'movie', type_name: '电影'},
    {type_id: 'anime', type_name: '动漫'},
    {type_id: 'variety', type_name: '综艺'},
    {type_id: 'short_drama', type_name: '短剧'},
];
const KIND_NAME = Object.fromEntries(CLASSES.map((c) => [c.type_id, c.type_name]));

/** /dongpian.host 或 /dongpian.hosts 可覆盖默认域名（配置库里写裸域名即可） */
async function hostsOf(server) {
    try {
        const o = await server?.db?.getObjectDefault?.('/dongpian', {}) || {};
        const custom = Array.isArray(o.hosts) && o.hosts.length ? o.hosts : (o.host ? [o.host] : []);
        const cleaned = custom.map((h) => String(h).trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')).filter(Boolean);
        if (cleaned.length) return cleaned;
    } catch (e) { /* 配置读不到就用默认域名 */ }
    return HOSTS;
}

function signedHeaders(host, path, method) {
    const ts = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const signature = crypto.createHmac('sha256', SECRET)
        .update(`${method}\n${path}\n${ts}\n${nonce}`)
        .digest('hex');
    return {
        Accept: 'application/json',
        'User-Agent': UA,
        Referer: `https://${host}/`,
        'X-AI-Movie-Site-Host': host,
        'x-ai-movie-timestamp': ts,
        'x-ai-movie-nonce': nonce,
        'x-ai-movie-signature': signature,
        'x-ai-movie-client-name': 'movie-search-frontend',
        'x-ai-movie-client-version': '1.0.0',
        'x-ai-movie-build-version': 'dongpiandi-v2026.12.14.3-episode-fullscreen-fb7a7813c5dd-web',
        'x-ai-movie-protocol-version': '2026-07-05.library-v2.playback-v1',
    };
}

function retryable(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ECONNABORTED|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_TLS|ERR_SSL)/i.test(code)) return true;
    if (/socket hang up|TLS handshake|timeout|network/i.test(msg)) return true;
    if (/^HTTP 5\d\d$/.test(msg)) return true;
    return false;
}

/**
 * 带签名请求上游。先按域名、再按短退避重试；任一域名成功即返回。
 */
async function api(path, {method = 'GET', body, timeout = TIMEOUT_NORMAL} = {}, server) {
    const hosts = await hostsOf(server);
    let lastErr;
    for (const host of hosts) {
        for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
            try {
                const cfg = {
                    method,
                    url: `https://${host}${path}`,
                    headers: signedHeaders(host, path, method),
                    httpsAgent,
                    family: 4,
                    timeout,
                    proxy: false,
                    validateStatus: () => true,
                    transformResponse: [(x) => x],
                };
                if (body !== undefined) {
                    cfg.data = body;
                    cfg.headers['Content-Type'] = 'application/json';
                }
                const resp = await axios.request(cfg);
                if (resp.status < 200 || resp.status >= 300) {
                    throw new Error(`HTTP ${resp.status}`);
                }
                const raw = resp.data;
                if (typeof raw === 'string') {
                    try { return JSON.parse(raw); } catch (_) { return null; }
                }
                return raw || null;
            } catch (e) {
                lastErr = e;
                // 401/403 说明签名或域名不通，换下一个域名；网络抖动才重试
                if (!retryable(e) || attempt >= RETRY_DELAYS.length) break;
                await sleep(RETRY_DELAYS[attempt]);
            }
        }
    }
    if (lastErr) console.warn(`[dongpian] ${method} ${path} 失败: ${lastErr?.message || lastErr}`);
    return null;
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const num = (v, d = 1) => Math.max(1, Number.parseInt(v, 10) || d);

/** 频道筛选：直接复用站点 /v1/runtime/bootstrap 下发的 catalog_ui 配置 */
let uiCache = null;
const UI_TTL = 60 * 60 * 1000;
async function catalogUi(server) {
    if (uiCache && Date.now() - uiCache.at < UI_TTL) return uiCache.data;
    const data = await api('/v1/runtime/bootstrap', {}, server);
    const value = data?.catalog_ui || {};
    uiCache = {data: value, at: Date.now()};
    return value;
}

function filtersOf(ui) {
    const out = {};
    for (const cat of (Array.isArray(ui?.catalogs) ? ui.catalogs : [])) {
        const kind = String(cat?.kind || '');
        if (!kind) continue;
        const rows = [];
        for (const row of (Array.isArray(cat.rows) ? cat.rows : [])) {
            const options = (Array.isArray(row.options) ? row.options : [])
                .filter((o) => o?.enabled !== false)
                .map((o) => {
                    const params = o.params && typeof o.params === 'object' ? o.params : {};
                    const v = Object.values(params)[0] ?? o.key ?? o.label;
                    return {n: clean(o.label ?? o.key ?? v), v: clean(v)};
                })
                .filter((x) => x.n && x.v);
            if (options.length) rows.push({key: String(row.key || ''), name: clean(row.label || row.key || ''), value: options});
        }
        out[kind] = rows;
    }
    return out;
}

function cardOf(c, kind) {
    if (!c?.id) return null;
    const episodes = Number(c.episode_count || c.available_episode_count || 0);
    const remarks = clean(c.remarks || c.recent_update?.label || c.availability?.label
        || (episodes ? `全${episodes}集` : '') || (c.year ? String(c.year) : ''));
    return {
        vod_id: String(c.id),
        vod_name: clean(c.title || c.normalized_title || c.id),
        vod_pic: String(c.poster_url || c.carousel_url || ''),
        vod_remarks: remarks,
        vod_year: c.year ? String(c.year) : '',
        type_name: KIND_NAME[String(kind || c.content_kind || '')] || '',
    };
}

function listFromBrowse(data, kind) {
    const cards = Array.isArray(data?.cards) ? data.cards : [];
    return cards.map((c) => cardOf(c, kind)).filter(Boolean);
}

async function init() {
    return {};
}

async function home(inReq) {
    try {
        const ui = await catalogUi(inReq?.server);
        const filters = filtersOf(ui);
        const data = await api('/v1/feed/home?scope=public&mode=preview&sections=3&cards=10', {}, inReq?.server);
        const list = [];
        const seen = new Set();
        for (const sec of (Array.isArray(data?.sections) ? data.sections : [])) {
            for (const c of (Array.isArray(sec?.cards) ? sec.cards : [])) {
                const item = cardOf(c, c?.content_kind);
                if (item && !seen.has(item.vod_id)) { seen.add(item.vod_id); list.push(item); }
            }
        }
        return {class: CLASSES, filters, list};
    } catch (e) {
        return {class: CLASSES, filters: {}, list: []};
    }
}

async function category(inReq) {
    const body = inReq?.body || {};
    const page = num(body.page);
    const kind = String(body.id || 'series');
    const f = body.filters && typeof body.filters === 'object' ? body.filters : {};

    if (kind === 'latest') {
        const data = await api('/v1/feed/home?scope=public&mode=preview&sections=3&cards=10', {}, inReq?.server);
        const seen = new Set();
        const list = [];
        for (const sec of (Array.isArray(data?.sections) ? data.sections : [])) {
            for (const c of (Array.isArray(sec?.cards) ? sec.cards : [])) {
                const item = cardOf(c, c?.content_kind);
                if (item && !seen.has(item.vod_id)) { seen.add(item.vod_id); list.push(item); }
            }
        }
        return {page: 1, pagecount: 1, limit: list.length, total: list.length, list};
    }

    const q = new URLSearchParams({
        sort: clean(f.sort) || 'trending',
        window: clean(f.window) || 'week',
        page: String(page),
        limit: '20',
    });
    if (kind !== 'latest') q.set('kind', kind);
    for (const key of ['genre', 'area', 'language', 'year', 'sort', 'window', 'provider', 'tag']) {
        const v = clean(f[key]);
        if (!v) continue;
        if (key === 'sort' || key === 'window') q.set(key, v);
        else q.set(key, v);
    }
    const data = await api('/v1/browse/catalog?' + q.toString(), {}, inReq?.server);
    const list = listFromBrowse(data, kind);
    const pg = data?.pagination || {};
    const hasMore = pg.has_more === true;
    const pages = Number(pg.page) || page;
    return {
        page,
        pagecount: hasMore ? Math.max(page + 1, pages + 1) : Math.max(page, pages),
        limit: Number(pg.limit) || 20,
        total: Number(pg.total_count || pg.total) || list.length,
        list,
    };
}

async function search(inReq) {
    const wd = clean(inReq?.body?.wd || inReq?.body?.keyword);
    const page = num(inReq?.body?.page);
    if (!wd) return {page, pagecount: page, limit: 20, total: 0, list: []};
    const q = new URLSearchParams({
        page: String(page),
        limit: '20',
        query_mode: 'fast_v3',
        search_fields: 'all',
        q: wd,
    });
    const data = await api('/v1/browse/catalog?' + q.toString(), {}, inReq?.server);
    const list = listFromBrowse(data, '');
    const pg = data?.pagination || {};
    const hasMore = pg.has_more === true;
    return {
        page,
        pagecount: hasMore ? page + 1 : page,
        limit: Number(pg.limit) || 20,
        total: Number(pg.total_count || pg.total) || list.length,
        list,
    };
}

/** 播放 ID：把分集 token + 选中的线路一起编码，客户端切“版本”时不会串线路 */
const PLAY_PREFIX = 'dongpian:';
const MAX_PLAY_LINES = 5;
const linesCache = new Map();

function decodeToken(s) {
    const raw = clean(s);
    try { return decodeURIComponent(raw); } catch (_) { return raw; }
}

function encodePlayId(info) {
    return PLAY_PREFIX + Buffer.from(JSON.stringify(info)).toString('base64url');
}

function decodePlayId(s) {
    const raw = clean(s);
    if (!raw.startsWith(PLAY_PREFIX) || raw.length > 16384) return null;
    try {
        const obj = JSON.parse(Buffer.from(raw.slice(PLAY_PREFIX.length), 'base64url').toString('utf8'));
        return obj && typeof obj === 'object' && clean(obj.token) ? obj : null;
    } catch (_) {
        return null;
    }
}

function episodeLabel(e, i) {
    return clean(e?.title || e?.display_name || (e?.number || e?.episode_number
        ? `第${e.number || e.episode_number}集` : `第${i + 1}集`));
}

/** 首次 resolve 拿到线路清单后缓存，避免每个详情都重复请求 */
async function lineOptionsOf(token, server) {
    const key = clean(token);
    const hit = linesCache.get(key);
    if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.lines;
    const data = await api('/v1/playback/resolve/' + encodeURIComponent(key), {
        timeout: TIMEOUT_LONG,
    }, server);
    const lines = Array.isArray(data?.line_options) ? data.line_options : [];
    if (linesCache.size > 500) linesCache.clear();
    linesCache.set(key, {lines, at: Date.now()});
    return lines;
}

/** 只挑直出 m3u8 线路：稳定、不用再换票；按权重取前 N 条 */
function selectPlayLines(lines) {
    const seen = new Set();
    const out = [];
    for (const line of (Array.isArray(lines) ? lines : [])
        .filter((l) => l?.resolved !== false && l?.resolve_mode !== 'parse')
        .sort((a, b) => lineScore(b) - lineScore(a))) {
        const url = clean(line?.url);
        if (lineScore(line) <= 0 || seen.has(url)) continue;
        seen.add(url);
        out.push(line);
        if (out.length >= MAX_PLAY_LINES) break;
    }
    return out;
}

/** 轻量探测线路首段是否可达（Range 少量字节），用于过滤超时/死链线路 */
async function probeLine(line, host) {
    const url = clean(line?.url);
    if (!/^https?:\/\//i.test(url)) return false;
    try {
        const r = await axios.get(url, {
            headers: {'User-Agent': UA, Referer: `https://${host}/`, Range: 'bytes=0-1023'},
            httpsAgent, family: 4, timeout: 3000, proxy: false,
            responseType: 'arraybuffer', validateStatus: () => true,
        });
        return (r.status >= 200 && r.status < 400) && Buffer.from(r.data || []).length > 0;
    } catch (_) { return false; }
}

/** 详情阶段并发探测候选线路，优先下发可播线路；全失败时保留原样 */
async function filterPlayableLines(lines, host) {
    if (lines.length <= 1) return lines;
    const ok = await Promise.all(lines.map((l) => probeLine(l, host)));
    const kept = lines.filter((_, i) => ok[i]);
    return kept.length ? kept : lines;
}

async function detail(inReq) {
    const raw = inReq?.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const id = clean(item);
        if (!id) continue;
        const d = await api('/v1/catalog/' + encodeURIComponent(id), {}, inReq?.server);
        if (!d) continue;
        const vod = {
            vod_id: id,
            vod_name: clean(d.title || d.normalized_title || id),
            vod_pic: String(d.poster_url || d.carousel_url || ''),
            vod_content: clean(d.description || d.overview || ''),
            vod_year: d.year ? String(d.year) : '',
            vod_area: clean(d.area || ''),
            vod_actor: (Array.isArray(d.actors) ? d.actors : []).join(','),
            vod_director: (Array.isArray(d.directors) ? d.directors : []).join(','),
            vod_remarks: clean(d.remarks || d.episode_progress_text || ''),
        };
        const episodes = (Array.isArray(d.episodes) ? d.episodes : [])
            .filter((e) => e && (e.token || e.id));
        if (episodes.length) {
            const firstToken = clean(episodes[0].token || episodes[0].id);
            let lines = [];
            try { lines = await lineOptionsOf(firstToken, inReq?.server); } catch (_) { /* 线路拿不到就退回单线路 */ }
            const host = (await hostsOf(inReq?.server))[0] || HOSTS[0];
            const selected = await filterPlayableLines(selectPlayLines(lines), host);

            if (selected.length > 1) {
                // 客户端不合并重名源，所以每条线路用「懂片帝-线路名」区分
                const usedNames = new Map();
                vod.vod_play_from = selected.map((line, idx) => {
                    let label = clean(line?.label || line?.provider_name || line?.provider_id)
                        .replace(/[$#]/g, '_') || `线路${idx + 1}`;
                    const seen = (usedNames.get(label) || 0) + 1;
                    usedNames.set(label, seen);
                    if (seen > 1) label = `${label}(${seen})`;
                    return label;
                }).join('$$$');
                vod.vod_play_url = selected.map((line) => episodes.map((e, i) => {
                    const playId = encodePlayId({
                        token: clean(e.token || e.id),
                        lineId: clean(line?.id),
                        provider: clean(line?.provider_id),
                        from: clean(line?.play_from),
                        label: clean(line?.label || line?.provider_name),
                    });
                    return `${episodeLabel(e, i)}$${playId}`;
                }).join('#')).join('$$$');
            } else {
                vod.vod_play_from = NAME;
                vod.vod_play_url = episodes.map((e, i) =>
                    `${episodeLabel(e, i)}$${encodeURIComponent(clean(e.token || e.id))}`).join('#');
            }
        }
        list.push(vod);
    }
    return {list};
}

/** 线路打分：m3u8 优先，排除图片/预览伪地址 */
function lineScore(line) {
    const url = clean(line?.url);
    if (!/^https?:\/\//i.test(url)) return -1;
    if (/\.(?:jpg|jpeg|png|webp|gif)(?:\?|$)/i.test(url)) return -1;
    const weight = Number(line?.preference_weight) || 0;
    return weight + (/m3u8/i.test(url) ? 1000 : 0) + (/mp4/i.test(url) ? 400 : 0);
}

function playResult(line, host) {
    const header = {'User-Agent': UA, Referer: `https://${host}/`};
    return {parse: 0, url: clean(line.url), header};
}

async function play(inReq) {
    const rawId = clean(inReq?.body?.id);
    if (!rawId) return {parse: 0, url: '', header: {}};
    const wanted = decodePlayId(rawId);
    const token = wanted ? clean(wanted.token) : decodeToken(rawId);
    if (!token) return {parse: 0, url: '', header: {}};

    let host = (await hostsOf(inReq?.server))[0] || HOSTS[0];
    const data = await api('/v1/playback/resolve/' + encodeURIComponent(token), {
        timeout: TIMEOUT_LONG,
    }, inReq?.server);
    const lines = Array.isArray(data?.line_options) ? data.line_options : [];

    // 用户选中的线路优先；它失效时再自动挑一条可用的直出线路
    if (wanted) {
        const line = lines.find((l) => clean(l?.id) && clean(l?.id) === clean(wanted.lineId))
            || lines.find((l) => clean(l?.provider_id) && clean(l?.provider_id) === clean(wanted.provider));
        if (line) {
            if (line.resolved !== false && line.resolve_mode !== 'parse' && lineScore(line) > 0) {
                return playResult(line, host);
            }
            const ticket = clean(line?.resolve_ticket || String(line?.url || '').replace(/^resolve:\/\//, ''));
            if (ticket) {
                try {
                    const r = await api('/v1/playback/resolve-line?view=compact', {
                        method: 'POST',
                        body: {ticket},
                        timeout: TIMEOUT_LONG,
                    }, inReq?.server);
                    const real = r?.line;
                    if (real && lineScore(real) > 0) return playResult(real, host);
                } catch (_) { /* 换票失败，走下面的兜底 */ }
            }
        }
    }

    // 1) 直接线路（resolve_mode=direct / resolved=true）优先，不再消耗解析票据
    const direct = lines.filter((l) => l?.resolved !== false && l?.resolve_mode !== 'parse')
        .sort((a, b) => lineScore(b) - lineScore(a));
    const hit = direct.find((l) => lineScore(l) > 0);
    if (hit) return playResult(hit, host);

    // 2) 解析型线路：用 resolve:// 后面的票据换真实地址
    const parsed = lines.filter((l) => l?.resolve_required || String(l?.url || '').startsWith('resolve://'))
        .sort((a, b) => (Number(b?.preference_weight) || 0) - (Number(a?.preference_weight) || 0));
    for (const line of parsed.slice(0, 3)) {
        const ticket = clean(line?.resolve_ticket || String(line?.url || '').replace(/^resolve:\/\//, ''));
        if (!ticket) continue;
        try {
            const r = await api('/v1/playback/resolve-line?view=compact', {
                method: 'POST',
                body: {ticket},
                timeout: TIMEOUT_LONG,
            }, inReq?.server);
            const real = r?.line;
            if (real && lineScore(real) > 0) return playResult(real, host);
        } catch (_) { /* 下一条 */ }
    }

    // 3) 兜底：有些条目直接把 m3u8 放在 resolved 字段里
    const fallback = lines.slice().sort((a, b) => lineScore(b) - lineScore(a)).find((l) => lineScore(l) > 0);
    return fallback ? playResult(fallback, host) : {parse: 0, url: '', header: {}};
}

export default {
    meta: {key: KEY, name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
