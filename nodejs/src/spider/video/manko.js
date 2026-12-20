/**
 * Manko（manko.fun）—— SPA + 独立数据 API（klan6.shop）。
 *
 * 站点特征：
 *  - 页面是 React SPA，HTML 里没有卡片；数据来自 window.ip 指定的 API 域名
 *    （klan6.shop，备 chinaevergreeen.com），路径 swx/*、common/*。
 *  - API 的 data 字段是 LZ-string 变体（91 进制）编码的 JSON，需 xn() 解密。
 *  - 列表 swx/movie/search 支持 category/genre/country/keyword/actor 等筛选，
 *    total 字段给真分页；详情 swx/movie/detail/{id} 给 m3u8 直链与封面。
 *  - API 域名直连可达，但必须 proxy:false（环境代理会把它变成 400）。
 * 2026-12-19 建立。
 */
import req from '../../util/req.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {TIMEOUT_LONG} from '../../util/timeouts.js';
import {mapLimit as safeMapLimit} from '../../util/limit.js';

/* 排查日志：默认关闭（热路径上同步写文件会阻塞推流），需要时设 CATPAW_MANKO_DEBUG=1 */
const DEBUG_ON = String(process.env.CATPAW_MANKO_DEBUG || '') === '1';
const DEBUG_LOG = path.join(os.tmpdir(), 'manko-proxy-debug.log');
function dbg(tag, data) {
    if (!DEBUG_ON) return;
    try {
        if (fs.existsSync(DEBUG_LOG) && fs.statSync(DEBUG_LOG).size > 1024 * 1024) fs.writeFileSync(DEBUG_LOG, '');
        fs.appendFileSync(DEBUG_LOG, `[${new Date().toISOString()}] ${tag} ${JSON.stringify(data || {})}\n`);
    } catch { /* 日志失败不影响播放 */ }
}

const SITE = 'https://manko.fun';
const APIS = ['https://klan6.shop', 'https://chinaevergreeen.com'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Origin': SITE,
    'Referer': SITE + '/',
};
const PLAY_HEADERS = {'User-Agent': UA, 'Referer': SITE + '/', 'Origin': SITE};
// 播放域名会被 Cloudflare 轮换：详情里的 wasabi_url_1 常是被拦的旧域名（loading failed 根因）。
// 站点 embed 页（{origin}/e/{hash}）通过 GET /stream?id={hash} 下发当前可播的真实 m3u8，
// 注意不要带 poster 参数——带它时服务端仍在返回被拦的旧域名。

// 分类：Discover 六项 + 站点自带的 7 个内容分类
const CLASSES = [
    {type_id: 'New', type_name: '最新'},
    {type_id: 'Most Popular', type_name: '热门'},
    {type_id: 'Top Rated', type_name: '评分最高'},
    {type_id: 'Subtitle', type_name: '字幕'},
    {type_id: 'Random', type_name: '随机'},
    {type_id: 'Censored', type_name: '有码'},
    {type_id: 'Uncensored', type_name: '无码'},
    {type_id: 'FC2', type_name: 'FC2'},
    {type_id: 'Leaked', type_name: '泄露'},
    {type_id: 'No Mosaic', type_name: '无码流出'},
];
// 索引维度作为二级分类：题材/片商/演员
const INDEX_CLASSES = [
    {type_id: 'genre', type_name: '题材'},
    {type_id: 'maker', type_name: '片商'},
    {type_id: 'actor', type_name: '演员'},
];
const ALL_CLASSES = [
    ...CLASSES,
    ...INDEX_CLASSES.map((c) => ({type_id: `idx_${c.type_id}`, type_name: c.type_name})),
];

// 主分类筛选：排序（默认按分类语义）、字幕
const FILTERS = {};
for (const c of CLASSES) {
    FILTERS[c.type_id] = [
        {key: 'sort', name: '排序', value: [
            {n: '默认', v: ''}, {n: '最多播放', v: 'most_popular'}, {n: '评分最高', v: 'top_rated'},
        ]},
    ];
}
FILTERS.Subtitle = [
    {key: 'lang', name: '字幕语言', value: [
        {n: '全部', v: ''}, {n: '中文', v: 'ZH'}, {n: '英文', v: 'EN'}, {n: '韩文', v: 'KO'}, {n: '印尼文', v: 'ID'},
    ]},
    {key: 'sort', name: '排序', value: [
        {n: '默认', v: ''}, {n: '最多播放', v: 'most_popular'}, {n: '评分最高', v: 'top_rated'},
    ]},
];
// 索引维度统一为二级入口（卡片列表 → 详情作品选集），筛选条不再放长列表
for (const c of INDEX_CLASSES) {
    FILTERS[`idx_${c.type_id}`] = [];
}
// 演员分类不做 577 项横排筛选，改为地区筛选 + 演员卡片列表
FILTERS.idx_actor = [
    {key: 'cat', name: '地区', value: [
        {n: '有码', v: 'Censored'}, {n: '无码', v: 'Uncensored'}, {n: '欧美', v: 'Western'},
    ]},
];

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const toPage = (v) => Math.max(1, Number.parseInt(v, 10) || 1);
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
/** 复用 util/limit 的并发上限；它返回 {ok,value} 包裹，这里还原成原来的「直接返回值/抛错」语义 */
async function mapLimit(items, limit, fn) {
    const rs = await safeMapLimit(items, limit, fn);
    return rs.map((r) => {
        if (!r.ok) throw r.error;
        return r.value;
    });
}
/** 选集集名去掉分隔符 $ # */
const epName = (s) => clean(s).replace(/[$#]/g, ' ').trim();

/* ---------- LZ-string 变体解密（对齐前端 xn()） ---------- */
const KEY = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,./:;<=>?@[]^_`{|}~"';
function xn(data) {
    const t = String(data || '');
    const out = [];
    let a = 0, i = 0, o = -1;
    for (let s = 0; s < t.length; s++) {
        const l = KEY.indexOf(t[s]);
        if (l < 0) continue;
        if (o < 0) { o = l; continue; }
        a |= (o += 91 * l) << i;
        i += (8191 & o) > 88 ? 13 : 14;
        do { out.push(255 & a); a >>= 8; i -= 8; } while (i > 7);
        o = -1;
    }
    if (o > -1) out.push(255 & (a | (o << i)));
    return Buffer.from(out).toString('utf8');
}

let apiBase = APIS[0];
async function api(path, attempt = 0) {
    const url = apiBase + '/' + path.replace(/^\//, '');
    let res;
    try {
        res = await req.get(url, {headers: HEADERS, timeout: TIMEOUT_LONG, validateStatus: () => true, proxy: false});
    } catch (e) {
        if (attempt + 1 < APIS.length) { apiBase = APIS[attempt + 1]; return api(path, attempt + 1); }
        throw e;
    }
    if (res.status !== 200) {
        if (attempt + 1 < APIS.length) { apiBase = APIS[attempt + 1]; return api(path, attempt + 1); }
        throw new Error(`Manko：API 请求失败（HTTP ${res.status}）`);
    }
    const body = typeof res.data === 'string' ? (() => { try { return JSON.parse(res.data); } catch { return null; } })() : res.data;
    if (!body || body.data == null) throw new Error('Manko：API 返回格式异常');
    if (typeof body.data === 'string') {
        try { body.data = JSON.parse(xn(body.data)); } catch { /* 保留原串 */ }
    }
    return body;
}

/**
 * 从 embed 页解析出当前可播的真实 m3u8。
 * wasabi_url_1 的域名会被 Cloudflare 轮换/拦截，必须通过 /stream?id={hash} 拿最新地址。
 * 返回空串表示解析失败（调用方回退到原始 wasabi_url_1）。
 */
async function resolveEmbed(embedUrl) {
    const url = clean(embedUrl);
    if (!/^https?:\/\//i.test(url)) return null;
    const m = url.match(/^(https?:\/\/[^/]+)\/e\/([^?/]+)/i);
    if (!m) return null;
    const origin = m[1], hash = m[2];
    embedOrigins.add(origin + '/'); // 供无 embed 的老播放串兜底
    // 不做缓存：wasabi 域名被 Cloudflare 频繁轮换，缓存的旧地址会立刻 403。
    // /stream?id= 只有 253 字节，实时请求开销可忽略。
    try {
        const res = await req.get(`${origin}/stream?id=${encodeURIComponent(hash)}`, {
            headers: {'User-Agent': UA, Referer: `${origin}/e/${hash}`, Accept: 'application/json', 'Cache-Control': 'no-cache'},
            timeout: TIMEOUT_LONG, validateStatus: () => true, proxy: false,
        });
        const body = typeof res.data === 'string' ? (() => { try { return JSON.parse(res.data); } catch { return null; } })() : res.data;
        const stream = clean(body?.media?.stream || body?.stream || '');
        if (/^https?:\/\//i.test(stream) && /\.m3u8/i.test(stream)) {
            // referer 必须是 embed 站点 origin，否则 m3u8 会被 Cloudflare 403
            return {url: stream, referer: origin + '/'};
        }
    } catch (e) { /* 回退原链接 */ }
    return null;
}

/* ---------- m3u8 服务端代理 ----------
 * wasabi 的 m3u8 与分片都强制要求 Referer=embed 站点，而客户端播放器请求分片时
 * 不会带自定义 header，直接下发真实 m3u8 会 loading failed。
 * 这里把清单/分片都改写到插件本地代理，由服务端带正确 Referer 转发。
 */
const mediaSessions = new Map();
const MAX_PLAYLIST = 2 * 1024 * 1024;
// wasabi 的分片强制校验 embed 站点 Referer；老播放串不带 embed 时按这些候选逐个试。
// sadie-shop.site 是当前已验证可用的域名，其余在 detail/resolveEmbed 过程中动态补充。
const embedOrigins = new Set(['https://sadie-shop.site/']);
let lastGoodReferer = '';

function proxyBase(inReq) {
    const host = String(inReq.headers?.['x-forwarded-host'] || '').split(',')[0].trim()
        || String(inReq.headers?.host || '').split(',')[0].trim();
    const proto = String(inReq.headers?.['x-forwarded-proto'] || '').split(',')[0].trim()
        || String(inReq.protocol || '').trim()
        || (inReq.socket?.encrypted ? 'https' : 'http');
    let origin = host ? `${proto}://${host}` : `http://127.0.0.1:${inReq.server?.address?.()?.port || 9988}`;
    const prefix = String(inReq.server?.prefix || '/spider/manko/3');
    return origin.replace(/\/$/, '') + prefix + '/proxy/';
}

function absUrl(value, base) {
    try { return new URL(value, base).href; } catch (e) { return ''; }
}

/** 把 m3u8 里的清单/分片 URL 改写成代理相对地址，返回改写后的文本 */
function rewritePlaylist(session, resource, text) {
    const base = resource.url;
    let variant = false;
    return text.split(/\r?\n/).map((line) => {
        const value = line.trim();
        if (!value) return line;
        if (value.startsWith('#')) {
            if (value.startsWith('#EXT-X-STREAM-INF:')) variant = true;
            // 处理 #EXT-X-MAP:URI="..." / #EXT-X-KEY:URI="..."
            return line.replace(/URI="([^"\r\n]+)"/g, (_all, uri) => {
                const u = absUrl(uri, base);
                if (!u || /^data:/i.test(u)) return `URI="${uri}"`;
                const id = addResource(session, u, variant ? 'playlist' : 'binary');
                return `URI="${session.base}${session.token}/${id}/media.ts"`;
            });
        }
        const u = absUrl(value, base);
        if (!u) return line;
        const kind = variant || /\.m3u8(?:\?|$)/i.test(u) ? 'playlist' : 'binary';
        variant = false;
        const id = addResource(session, u, kind);
        // 用绝对代理地址：避免播放器对 `../` 相对路径解析不一致（瓜子源同样给分片带 .ts 后缀）
        return `${session.base}${session.token}/${id}/${kind === 'playlist' ? 'index.m3u8' : 'media.ts'}`;
    }).join('\n');
}

function addResource(session, url, kind) {
    const key = kind + ':' + url;
    if (session.ids.has(key)) return session.ids.get(key);
    const id = session.resources.length;
    session.resources.push({id, url, kind});
    session.ids.set(key, id);
    return id;
}

/** 生成一个代理会话：抓取根清单并改写，返回本地代理 URL */
async function makeProxySession(inReq, streamUrl, referer) {
    // 老播放串可能不带 embed（或 embed 域名已轮换），逐个尝试已知 embed Referer，
    // 拿到 #EXTM3U 的那个同时用于后续子清单与分片。
    const candidates = [];
    const push = (r) => { const v = clean(r); if (v && !candidates.includes(v)) candidates.push(v); };
    if (referer && !/manko\.fun/i.test(referer)) push(referer);
    push(lastGoodReferer);
    for (const r of embedOrigins) push(r);
    push(referer);
    let text = '', used = referer || '';
    for (const r of candidates) {
        try {
            const res = await req.get(streamUrl, {
                headers: {'User-Agent': UA, Referer: r, Accept: '*/*', 'Accept-Encoding': 'identity'},
                timeout: TIMEOUT_LONG, validateStatus: () => true, proxy: false,
                responseType: 'text', transformResponse: [(x) => x], maxContentLength: MAX_PLAYLIST,
            });
            const t = String(res.data || '');
            if (/^#EXTM3U/i.test(t)) { text = t; used = r; break; }
            dbg('referer-miss', {referer: r, status: res.status, len: t.length});
        } catch (e) {
            dbg('referer-error', {referer: r, msg: String(e?.message || e).slice(0, 120)});
        }
    }
    if (!text) throw new Error('Manko：媒体清单获取失败');
    lastGoodReferer = used;
    dbg('referer-ok', {referer: used, len: text.length});

    // 清理过期会话
    const now = Date.now();
    for (const [k, s] of mediaSessions) if (s.expires <= now) mediaSessions.delete(k);
    while (mediaSessions.size >= 32) mediaSessions.delete(mediaSessions.keys().next().value);

    const session = {
        token: crypto.randomBytes(16).toString('hex'),
        base: proxyBase(inReq), referer: used,
        ids: new Map(), resources: [], expires: now + 30 * 60 * 1000,
    };
    const rootId = addResource(session, streamUrl, 'playlist');
    session.resources[rootId].text = rewritePlaylist(session, session.resources[rootId], text);
    mediaSessions.set(session.token, session);
    return session.base + session.token + '/' + rootId + '/index.m3u8';
}

/** 代理 handler：清单返回改写后的文本；分片流式转发 */
async function mediaProxy(inReq, reply) {
    const token = String(inReq.params?.token || '');
    const id = String(inReq.params?.id || '');
    const session = mediaSessions.get(token);
    if (!session || session.expires <= Date.now() || !/^\d+$/.test(id) || !session.resources[Number(id)]) {
        return reply.code(410).type('text/plain; charset=utf-8').send('Manko：播放会话过期，请重新播放');
    }
    const resource = session.resources[Number(id)];
    dbg('proxy-hit', {token: token.slice(0, 8), id, end: inReq.params?.end, kind: resource.kind,
        ua: String(inReq.headers?.['user-agent'] || '').slice(0, 80)});
    try {
        if (resource.kind === 'playlist') {
            if (resource.text == null) {
                const res = await req.get(resource.url, {
                    headers: {'User-Agent': UA, Referer: session.referer, Accept: '*/*', 'Accept-Encoding': 'identity'},
                    timeout: TIMEOUT_LONG, validateStatus: () => true, proxy: false,
                    responseType: 'text', transformResponse: [(x) => x], maxContentLength: MAX_PLAYLIST,
                });
                const text = String(res.data || '');
                if (!/^#EXTM3U/i.test(text)) return reply.code(502).type('text/plain').send('Manko：子清单获取失败');
                resource.text = rewritePlaylist(session, resource, text);
            }
            dbg('playlist-served', {id, len: resource.text.length, status: 200});
            return reply.type('application/vnd.apple.mpegurl')
                .header('Cache-Control', 'no-store')
                .header('Access-Control-Allow-Origin', '*')
                .send(resource.text);
        }
        // 分片：带正确 Referer 请求，流式转发
        const headers = {'User-Agent': UA, Referer: session.referer, Accept: '*/*', 'Accept-Encoding': 'identity'};
        if (inReq.headers?.range) headers.Range = inReq.headers.range;
        const res = await req.get(resource.url, {
            headers, timeout: 30000, validateStatus: () => true, proxy: false,
            responseType: 'stream',
        });
        dbg('segment-upstream', {id, status: res.status, len: res.headers?.['content-length'] || ''});
        reply.code(res.status);
        // 上游把 TS 分片伪装成 text/css 绕 CDN 检测；若原样透传，部分播放器会因 MIME 不是视频直接判 loading failed。
        // 这里统一改成 video/mp2t（实测分片头为 0x47 MPEG-TS），其余长度/Range 头照常透传。
        reply.type('video/mp2t');
        for (const name of ['content-length', 'content-range', 'accept-ranges']) {
            if (res.headers?.[name]) reply.header(name, res.headers[name]);
        }
        reply.header('Access-Control-Allow-Origin', '*');
        return reply.send(res.data);
    } catch (e) {
        dbg('proxy-error', {id, msg: String(e?.message || e).slice(0, 200)});
        return reply.code(502).type('text/plain; charset=utf-8').send('Manko：媒体代理失败');
    }
}

/** 封面统一取 jpg 大图，去掉查询串 */
function picUrl(m) {
    const s = String(m?.thumbnail_image || m?.wide_thumbnail || m?.cover_image || '').trim();
    if (!s) return '';
    return s.replace(/\?.*$/, '');
}
const titleOf = (m) => {
    const arr = Array.isArray(m.title_display_name) ? m.title_display_name : [];
    const zh = arr.find((x) => /^(zh|tw|cn)/i.test(x.language || ''));
    return clean(zh?.title || arr.find((x) => x.title)?.title || m.title);
};
function fmtMovie(m) {
    const tags = Array.isArray(m.tags) ? m.tags : [];
    const subs = Array.isArray(m.subtitle_link) ? m.subtitle_link : [];
    const subsLabel = subs.map((s) => {
        const k = Object.keys(s)[0];
        return ({ZH: '中字', EN: '英字', KO: '韩字', ID: '印尼字'})[k] || k;
    }).filter(Boolean);
    const remarks = [
        clean(m.share_date),
        subsLabel.length ? subsLabel.slice(0, 2).join('/') : '',
        Number(m.imdb_score) > 0 ? `★${m.imdb_score}` : '',
    ].filter(Boolean).join(' · ');
    return {
        vod_id: String(m._id || ''),
        vod_name: titleOf(m) || String(m._id || '').toUpperCase(),
        vod_pic: picUrl(m),
        vod_remarks: remarks || titleOf(m),
        vod_actor: (Array.isArray(m.actors) ? m.actors : []).slice(0, 4).map((x) => clean(x.name || x)).join('、'),
        vod_year: clean(m.startyear || m.share_date).slice(0, 4),
        type_name: tags.slice(0, 3).join('、'),
        vod_tag: tags.slice(0, 3).join('、'),
    };
}

/** 列表页映射：data 为数组，total 为真总数 */
function mapPage(body, page, size) {
    const list = (Array.isArray(body.data) ? body.data : []).map(fmtMovie).filter((m) => m.vod_id);
    const total = Number(body.total) || list.length;
    const limit = size || list.length || 24;
    return {page, pagecount: Math.max(1, Math.ceil(total / limit)), limit, total, list};
}

/* ---------- 索引维度筛选值（题材/片商/演员） ---------- */
const indexCache = new Map();
async function indexValues(kind) {
    const hit = indexCache.get(kind);
    if (hit && hit.at > Date.now() - 1800000) return hit.value;
    let value = [];
    if (kind === 'genre') {
        const b = await api('common/list-genre');
        value = (Array.isArray(b.data) ? b.data : []).map((x) => ({n: clean(x), v: clean(x)}));
    } else if (kind === 'maker') {
        const b = await api('common/country-list');
        value = (Array.isArray(b.data) ? b.data : []).map((x) => ({n: clean(x), v: clean(x)}));
    } else if (kind === 'actor') {
        // 演员列表接口按分类分页：Censored/Uncensored/Western，每类抓前几页凑出常用演员
        const cats = ['Censored', 'Uncensored', 'Western'];
        const seen = new Set();
        value = [];
        for (const cat of cats) {
            for (let pg = 0; pg < 4; pg++) {
                try {
                    const b = await api(`swx/movie/actor/${cat}?offset=${pg * 48}&limit=48`);
                    for (const a of (Array.isArray(b.data) ? b.data : [])) {
                        const name = clean(a.name || a.also_known_as?.zh || a.also_known_as?.jp || a.also_known_as?.en);
                        const id = clean(a.person_id || a._id);
                        if (!name || !id || seen.has(id)) continue;
                        seen.add(id);
                        value.push({n: name, v: id});
                    }
                } catch { /* 单页失败不影响其它 */ }
            }
        }
    }
    value = value.filter((x) => x.n && x.v).slice(0, 1200);
    const result = [{n: '全部', v: ''}, ...value];
    indexCache.set(kind, {at: Date.now(), value: result});
    return result;
}

/* ---------- 题材/片商卡片封面：取该维度当前第一部作品的封面 + 作品数，带缓存 ---------- */
const cardInfoCache = new Map();
async function cardInfo(kind, name) {
    const key = kind + '|' + name;
    const hit = cardInfoCache.get(key);
    if (hit && hit.at > Date.now() - 3600000) return hit;
    const field = kind === 'maker' ? 'country' : 'genre';
    try {
        const b = await api('swx/movie/search' + qs({[field]: name, page: 1, size: 1, can_manko: 'true'}));
        const m = Array.isArray(b.data) ? b.data[0] : null;
        const info = {at: Date.now(), pic: m ? picUrl(m) : '', total: Number(b.total) || 0};
        cardInfoCache.set(key, info);
        return info;
    } catch {
        return {pic: '', total: 0};
    }
}

function qs(params) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) p.set(k, String(v));
    const s = p.toString();
    return s ? '?' + s : '';
}

let homeCache = null;
function registerRoutes(app) {
    app.post('/init', async () => ({cached: !!homeCache}));

    app.post('/home', async () => {
        if (homeCache && homeCache.at > Date.now() - 600000) return homeCache.data;
        // 索引维度都是二级入口（卡片列表），首页不再预热长筛选值
        const filters = JSON.parse(JSON.stringify(FILTERS));
        const body = await api('swx/movie/search' + qs({page: 1, size: 24, can_manko: 'true'}));
        const data = {class: ALL_CLASSES, filters, list: mapPage(body, 1, 24).list};
        homeCache = {at: Date.now(), data};
        return data;
    });

    app.post('/category', async (request) => {
        const b = request.body || {};
        const page = toPage(b.page);
        const rawId = String(b.id || b.tid || 'New');
        const f = b.filters && typeof b.filters === 'object' ? b.filters : {};
        const size = 24;

        if (rawId.startsWith('idx_')) {
            const kind = rawId.slice(4);
            if (!INDEX_CLASSES.some((c) => c.type_id === kind)) return {page, pagecount: 1, limit: 0, total: 0, list: []};

            // 演员：二级入口。分类页显示演员卡片（头像+名字），点卡片进详情看该演员作品
            if (kind === 'actor') {
                const cat = clean(f.cat) || 'Censored';
                const offset = (page - 1) * size;
                const body = await api(`swx/movie/actor/${encodeURIComponent(cat)}?offset=${offset}&limit=${size}`);
                const list = (Array.isArray(body.data) ? body.data : []).map((a) => {
                    const pid = clean(a.person_id || a._id);
                    const name = clean(a.name || a.also_known_as?.jp || a.also_known_as?.en);
                    // vod_id 里带上演员名（base64url），详情页直接用，避免从作品演员反推错人
                    const vid = pid ? `person:${pid}@${Buffer.from(name || pid).toString('base64url')}` : '';
                    return {
                        vod_id: vid,
                        vod_name: name,
                        vod_pic: clean(a.profile_path) || SITE + '/images/metaog.jpg',
                        vod_remarks: clean(a.also_known_as?.tw || a.also_known_as?.jp || a.also_known_as?.en),
                        vod_actor: name,
                        vod_tag: '演员',
                    };
                }).filter((m) => m.vod_id && m.vod_name);
                const total = Number(body.total) || list.length;
                return {page, pagecount: Math.max(1, Math.ceil(total / size)), limit: size, total, list};
            }

            // 题材/片商：同样二级入口。分类页显示题材/片商卡片（首部作品封面 + 名称），点卡片进详情看作品选集
            if (kind === 'genre' || kind === 'maker') {
                const all = (await indexValues(kind)).filter((v) => v.v);
                const total = all.length;
                const slice = all.slice((page - 1) * size, page * size);
                const list = await mapLimit(slice, 10, async (it) => {
                    const info = await cardInfo(kind, it.n);
                    return {
                        vod_id: `${kind}:${Buffer.from(it.n).toString('base64url')}`,
                        vod_name: it.n,
                        vod_pic: info.pic,
                        vod_remarks: info.total ? `${info.total} 部` : '',
                        vod_tag: kind === 'genre' ? '题材' : '片商',
                    };
                });
                return {page, pagecount: Math.max(1, Math.ceil(total / size)), limit: size, total, list};
            }
            return {page, pagecount: 1, limit: 0, total: 0, list: []};
        }

        const params = {page, size, can_manko: 'true'};
        const sort = clean(f.sort);
        if (sort === 'most_popular' || sort === 'top_rated') params[sort] = 'true';
        if (rawId === 'Random') {
            return mapPage(await api('swx/movie/random-list' + qs(params)), page, size);
        }
        if (rawId === 'Subtitle') {
            const lang = clean(f.lang);
            if (lang) params[`subtitle_link.${lang}`] = 'true';
            else params.subtitle_link = 'true';
            return mapPage(await api('swx/movie/search' + qs(params)), page, size);
        }
        if (rawId === 'New') {
            // 默认列表不传 category，覆盖全站；排序按 sort 覆盖
        } else {
            params.category = rawId;
        }
        return mapPage(await api('swx/movie/search' + qs(params)), page, size);
    });

    // 二级入口的筛选条值：演员分类保留地区 3 项；题材/片商卡片页无筛选
    app.post('/filter-options', async (request) => {
        const kind = String(request.body?.kind || '').replace(/^idx_/, '');
        if (kind === 'actor') return {value: JSON.parse(JSON.stringify(FILTERS.idx_actor[0].value))};
        return {value: []};
    });

    app.post('/search', async (request) => {
        const wd = clean(request.body?.wd);
        const page = toPage(request.body?.page);
        if (!wd) return {page, pagecount: 1, limit: 0, total: 0, list: []};
        const body = await api('swx/movie/search' + qs({keyword: wd, page, size: 24, can_manko: 'true'}));
        return mapPage(body, page, 24);
    });

    app.post('/detail', async (request) => {
        const id = clean(request.body?.id);

        // 二级入口卡片：演员 person:{id}@{b64名}、题材 genre:{b64名}、片商 maker:{b64名}
        // → 该维度下的作品做成选集，每集直接带播放 payload
        if (/^(person|genre|maker):/.test(id)) {
            const kind = id.slice(0, id.indexOf(':'));
            const raw = id.slice(kind.length + 1);
            let name = '';
            let params = {};
            let tag = '演员';
            let pid = '';
            if (kind === 'person') {
                const at = raw.indexOf('@');
                pid = clean(at >= 0 ? raw.slice(0, at) : raw);
                if (at >= 0) {
                    try { name = clean(Buffer.from(raw.slice(at + 1), 'base64url').toString('utf8')); } catch { /* 回退 */ }
                }
                if (!pid) return {list: []};
                params = {person_id: pid};
            } else {
                try { name = clean(Buffer.from(raw, 'base64url').toString('utf8')); } catch { name = ''; }
                if (!name) return {list: []};
                params = kind === 'maker' ? {country: name} : {genre: name};
                tag = kind === 'maker' ? '片商' : '题材';
            }
            const body = await api('swx/movie/search' + qs({...params, page: 1, size: 48, can_manko: 'true'}));
            const works = Array.isArray(body.data) ? body.data : [];
            const eps = works.map((w) => {
                // MissAV（c.surrit.com）实测 403 已死，不再作为兜底线路
                const url = clean(w.wasabi_url_1 || w.wasabi_url_2);
                if (!url) return '';
                const embed = clean(w.wasabi_embed_url);
                if (embed) embedOrigins.add(embed.replace(/^(https?:\/\/[^/]+).*$/i, '$1') + '/');
                const nm = epName(titleOf(w) || String(w._id || '').toUpperCase());
                return `${nm}$${b64({url, embed})}`;
            }).filter(Boolean);
            const first = works[0] || {};
            if (!name) {
                // 旧演员链接无名字兜底：优先作品里 person_id 匹配的演员
                const matched = (Array.isArray(first.actors) ? first.actors : [])
                    .find((a) => clean(a.person_id || a.id || a._id) === pid && clean(a.name));
                name = clean(matched?.name) || clean(first.actors?.[0]?.name) || pid;
            }
            return {list: [{
                vod_id: id,
                vod_name: name + ' 的作品',
                vod_pic: picUrl(first),
                vod_content: `共 ${works.length} 部作品（${Number(body.total) || works.length}）`,
                vod_remarks: `${works.length} 部`,
                vod_actor: kind === 'person' ? name : '',
                vod_tag: tag,
                vod_play_from: '作品',
                vod_play_url: eps.join('#'),
            }]};
        }

        if (!/^[a-f0-9]{24}$/i.test(id)) return {list: []};
        const b = await api('swx/movie/detail/' + encodeURIComponent(id));
        const m = b.data && typeof b.data === 'object' ? b.data : {};
        const title = titleOf(m);
        const descArr = Array.isArray(m.discription) ? m.discription : [];
        const descZh = descArr.find((x) => /^(zh|tw|cn)/i.test(x.language || '')) || descArr.find((x) => x.overview);
        const subs = Array.isArray(m.subtitle_link) ? m.subtitle_link : [];
        const subNames = subs.flatMap((s) => Object.entries(s).map(([k, v]) => `${k}:${v}`));

        // 两条 m3u8 直链：wasabi 主线路、missav 备线路；embed 页不作为播放线路
        // 2026-12-19 修复：wasabi_url_1 域名常被 Cloudflare 拦（loading failed），
        // 先从 embed 页的 /stream?id= 接口解析当前可播地址，失败才回退原链接。
        const lines = [];
        const add = (name, url, payload) => {
            if (!/^https?:\/\//i.test(String(url || ''))) return;
            lines.push({name, episodes: [`正片$${b64({url, ...(payload || {})})}`]});
        };
        let wasabiPayload = {};
        if (clean(m.wasabi_url_1) && clean(m.wasabi_embed_url)) {
            // 记下 embed 地址，play 时实时解析（域名轮换频繁，detail 缓存的地址会失效）
            wasabiPayload = {embed: clean(m.wasabi_embed_url)};
            embedOrigins.add(clean(m.wasabi_embed_url).replace(/^(https?:\/\/[^/]+).*$/i, '$1') + '/');
        }
        // 只保留可走服务端代理的 Wasabi 线路：MissAV(c.surrit.com) 实测 403，备用域名同样不可达。
        // 多留一条死线路会让客户端记住并重试它，表现就是 loading failed。
        const wasabiUrl = clean(m.wasabi_url_1) || clean(m.wasabi_url_2);
        add('Wasabi', wasabiUrl, wasabiPayload);

        return {
            list: [{
                vod_id: id,
                vod_name: title || id,
                vod_pic: picUrl(m),
                vod_content: clean(descZh?.overview),
                vod_remarks: [clean(m.share_date), clean(m.video_duration) ? clean(m.video_duration) : '', clean(m.file_size_2)].filter(Boolean).join(' · '),
                vod_actor: (Array.isArray(m.actors) ? m.actors : []).map((x) => clean(x.name || x)).join('、'),
                vod_year: clean(m.startyear || m.share_date).slice(0, 4),
                vod_tag: (Array.isArray(m.tags) ? m.tags : []).slice(0, 5).join('、'),
                vod_sub: subNames.join(','),
                vod_play_from: lines.map((l) => l.name).join('$$$'),
                vod_play_url: lines.map((l) => l.episodes.join('#')).join('$$$'),
            }],
        };
    });

    app.post('/play', async (request) => {
        let payload = {};
        try { payload = JSON.parse(Buffer.from(clean(request.body?.id), 'base64url').toString('utf8')); } catch { /* 空 */ }
        let url = String(payload.url || '');
        dbg('play-call', {url: url.slice(0, 180), embed: clean(payload.embed).slice(0, 100)});
        if (!/^https?:\/\//i.test(url)) return {parse: 0, url: '', msg: 'Manko：播放地址无效，请重新进入详情'};
        // 客户端可能缓存了旧详情里的 MissAV 线路（c.surrit.com 已 403），直接给空结果并提示重进详情，
        // 避免继续把死链交给播放器显示 loading failed。
        if (/c\.surrit\.com/i.test(url)) {
            return {parse: 0, url: '', msg: 'Manko：该线路已失效，请返回详情页重新进入播放'};
        }
        const header = {...PLAY_HEADERS};

        // wasabi 线路：域名被 Cloudflare 频繁轮换，detail 里的地址随时失效。
        // 每次播放都从 embed 的 /stream?id= 现场取最新可播地址，并带 embed 站点 Referer。
        let referer = '';
        if (payload.embed) {
            const resolved = await resolveEmbed(payload.embed);
            if (resolved) { url = resolved.url; referer = resolved.referer; header.Referer = referer; }
            dbg('embed-resolve', {ok: !!resolved, url: url.slice(0, 180), referer});
        }
        // m3u8 走服务端代理：清单与分片都带正确 Referer，客户端无需 header（否则分片 403 → loading failed）
        if (/\.m3u8(?:\?|$)/i.test(url)) {
            try {
                const proxyUrl = await makeProxySession(request, url, referer || PLAY_HEADERS.Referer);
                dbg('proxy-url', {url: proxyUrl});
                // 对齐瓜子源：本地代理地址仍带完整 header + format，避免客户端对空 header / 无格式提示的线路走错分支。
                return {parse: 0, url: proxyUrl, header: {...PLAY_HEADERS}, format: 'application/vnd.apple.mpegurl'};
            } catch (e) {
                // 代理失败才回退直链（带 header，客户端同网可能仍可用）
                dbg('proxy-fail', {msg: String(e?.message || e).slice(0, 200), url: url.slice(0, 180)});
                return {parse: 0, url, header};
            }
        }
        dbg('direct-url', {url: url.slice(0, 180)});
        return {parse: 0, url, header};
    });

    // 清单/分片代理（必须在 play 注册之后）
    app.get('/proxy/:token/:id/:end', mediaProxy);
}

export default {
    meta: {key: 'manko', name: 'Manko', type: 3},
    api: registerRoutes,
};
