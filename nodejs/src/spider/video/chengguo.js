/**
 * 橙果短剧（chengguo）— 参考 v1.0.1 Python 源，改走原站 SSR 页面内嵌数据（Nuxt payload）。
 *
 *   原 API2（api2.chengguodj.com/api/v1/* + AES 响应）已不可用，
 *   现按原站 SSR 页面：/browse、/{channel}、/tag/{tag}、/search/{kw}、/drama/{slug}、/play/{slug}/{ep}
 *   分类按原站 5 频道 + 15 题材标签，不缺不改名不合并。
 *   封面是 AES-128-CBC 加密图（key/iv 为页面明文常量），vod_pic 走本源 /poster 路由拉图解密后回字节。
 *
 * 站点对新建 TLS 连接敏感，沿用 keep-alive Agent + IPv4 + 网络错误短退避重试。
 */
import crypto from 'node:crypto';
import https from 'node:https';
import axios from 'axios';
import {TIMEOUT_FAST} from '../../util/timeouts.js';

const SITE = 'https://chengguodj.com';
const UA = 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
const HEADERS = {'User-Agent': UA, 'Referer': SITE + '/'};
const COVER_KEY = Buffer.from('f5d965df75336270', 'utf8');
const COVER_IV = Buffer.from('97b60394abc2fbe1', 'utf8');

const httpsAgent = new https.Agent({keepAlive: true, family: 4, maxSockets: 4, maxFreeSockets: 2, keepAliveMsecs: 30000});
const RETRY_DELAYS = [250, 600, 1200];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const picCache = new Map();

// 橙果站对国内直连/系统代理会 RST，只有 Karing 本地混合端口的某些出口可达。
// 首次请求探测可用出口（按经验优先级：3066 最稳），缓存后复用；失联自动轮换重探。
const PROXY_CANDIDATES = [3066, 3057, 3065, 3067].map((port) => ({host: '127.0.0.1', port, protocol: 'http'}));
let activeProxy; // undefined=未探测；false=直连；object=axios proxy 配置
let proxyCheckedAt = 0;
const PROXY_TTL = 10 * 60 * 1000; // 出口变化后最多 10 分钟重新探测一次

/** 探测一个出口能否拿到 /browse 的有效 SSR 数据 */
async function probeProxy(proxy, timeout = 6000) {
    try {
        const resp = await axios.get(SITE + '/browse', {
            httpsAgent, family: 4,
            headers: {...HEADERS, Accept: 'text/html,application/xhtml+xml'},
            timeout, proxy, validateStatus: () => true,
            responseType: 'text', transformResponse: [(d) => d],
        });
        return resp.status === 200 && String(resp.data || '').includes('__NUXT_DATA__');
    } catch { return false; }
}

/** 选出可用出口：直连优先（部署环境可能直连可达），否则依次试 Karing 端口 */
async function ensureProxy(force = false) {
    if (!force && activeProxy !== undefined && Date.now() - proxyCheckedAt < PROXY_TTL) return;
    const candidates = [false, ...PROXY_CANDIDATES];
    for (const p of candidates) {
        if (await probeProxy(p === false ? false : p)) {
            activeProxy = p;
            proxyCheckedAt = Date.now();
            return;
        }
    }
    activeProxy = false; // 都没通就先用直连，让本次请求抛出真实错误
    proxyCheckedAt = Date.now();
}
const proxyOpt = () => (activeProxy && typeof activeProxy === 'object') ? activeProxy : false;

// 原站频道 + 分类页题材标签（filter_options.tags）
const CLASSES = [
    {type_id: 'yuanchuang', type_name: '橙果原创'},
    {type_id: 'aiduanju', type_name: 'AI短剧'},
    {type_id: 'zhenren', type_name: '真人短剧'},
    {type_id: 'mogai', type_name: 'AI魔改'},
    {type_id: 'manju', type_name: 'AI漫剧'},
    {type_id: 'tag:tag', type_name: '甜宠恋爱'},
    {type_id: 'tag:xuanhuan', type_name: '古装玄幻'},
    {type_id: 'tag:tag-d2d363', type_name: '乱伦精选'},
    {type_id: 'tag:nixi', type_name: '屌丝逆袭'},
    {type_id: 'tag:chuanyue', type_name: '穿越重生'},
    {type_id: 'tag:tag-06118f', type_name: '虐恋情深'},
    {type_id: 'tag:fuchou', type_name: '复仇翻盘'},
    {type_id: 'tag:tianchong', type_name: '霸总激情'},
    {type_id: 'tag:xuanyi', type_name: '惊悚悬疑'},
    {type_id: 'tag:zhanshen', type_name: '末世生存'},
    {type_id: 'tag:tag-88650e', type_name: '战神归来'},
    {type_id: 'tag:tag-474939', type_name: '网红明星'},
    {type_id: 'tag:dushi', type_name: '都市邻里'},
    {type_id: 'tag:tag-c83717', type_name: '校园恋爱'},
    {type_id: 'tag:tag-120544', type_name: '天菜男同'},
];

const CHANNELS = new Set(['yuanchuang', 'aiduanju', 'zhenren', 'mogai', 'manju']);
const text = (v) => String(v ?? '').trim();
const num = (v, d = 1) => Math.max(1, Number.parseInt(v, 10) || d);
const safe = (v) => text(v).replace(/[$#]/g, ' ').trim();

function isRetryable(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ECONNABORTED|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_TLS|ERR_SSL)/i.test(code)) return true;
    if (/socket hang up|disconnected before secure|TLS handshake|timeout|network/i.test(msg)) return true;
    if (/^HTTP 5\d\d$/.test(msg)) return true;
    return false;
}

/** 抓 SSR 页面文本，网络类错误短退避重试；出口失效时强制重探 */
async function getHtml(path, timeout = 12000) {
    let lastErr;
    for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
        try {
            await ensureProxy(attempt > 0); // 首次用缓存，重试时强制重探出口
            const resp = await axios.get(SITE + path, {
                httpsAgent, family: 4,
                headers: {...HEADERS, Accept: 'text/html,application/xhtml+xml'},
                timeout, proxy: proxyOpt(), validateStatus: () => true,
                responseType: 'text', transformResponse: [(d) => d],
            });
            if (resp.status !== 200) throw new Error(`HTTP ${resp.status}`);
            return String(resp.data || '');
        } catch (e) {
            lastErr = e;
            if (attempt >= RETRY_DELAYS.length || !isRetryable(e)) break;
            await sleep(RETRY_DELAYS[attempt]);
        }
    }
    throw lastErr;
}

/** 解析 Nuxt SSR 内嵌数据（devalue 索引引用），返回 data 字典列表 */
function parsePayload(html) {
    // Nuxt 的 script 标签属性顺序/数量不固定（常见 type、data-ssr），不要假设 id 后紧跟 '>'
    const m = String(html || '').match(/<script[^>]*\bid=["']__NUXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
    if (!m) return [];
    let data;
    try { data = JSON.parse(m[1]); } catch { return []; }
    if (!Array.isArray(data)) return [];
    const resolve = (i, seen = new Set()) => {
        if (!Number.isInteger(i) || i < 0 || i >= data.length || seen.has(i)) return null;
        const next = new Set(seen);
        next.add(i);
        const v = data[i];
        if (Array.isArray(v)) {
            if (v.length && typeof v[0] === 'string' && ['ShallowReactive', 'Reactive', 'Set', 'Map'].includes(v[0])) {
                return v.length > 1 ? resolve(v[1], next) : null;
            }
            return v.map((x) => (typeof x === 'number' ? resolve(x, next) : x));
        }
        if (v && typeof v === 'object') {
            const out = {};
            for (const [k, x] of Object.entries(v)) out[k] = (typeof x === 'number' ? resolve(x, next) : x);
            return out;
        }
        return v;
    };
    try {
        const root = resolve(1) || {};
        const out = [];
        for (const v of Object.values(root.data || {})) {
            if (v && typeof v === 'object' && !Array.isArray(v) && v.data && typeof v.data === 'object') out.push(v.data);
        }
        return out;
    } catch { return []; }
}

/** 判断图片字节是否合法（加密串解密后校验 magic） */
function imageType(buf) {
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf.length >= 8 && buf[0] === 0x89 && buf.toString('ascii', 1, 4) === 'PNG') return 'image/png';
    if (buf.length >= 4 && buf.toString('ascii', 0, 4) === 'RIFF') return 'image/webp';
    return '';
}

/** AES-128-CBC 解密封面；padding 不合法或 magic 不对就保留原文 */
function decryptCover(raw) {
    if (!raw.length || raw.length % 16 !== 0) return raw;
    try {
        const decipher = crypto.createDecipheriv('aes-128-cbc', COVER_KEY, COVER_IV);
        let dec = Buffer.concat([decipher.update(raw), decipher.final()]);
        const pad = dec[dec.length - 1];
        if (pad >= 1 && pad <= 16 && dec.subarray(dec.length - pad).every((b) => b === pad)) {
            dec = dec.subarray(0, dec.length - pad);
        }
        return imageType(dec) ? dec : raw;
    } catch { return raw; }
}

/** 封面地址：明文直链直回；加密图走本源 /poster 代理解密 */
function picUrl(inReq, cover, encrypted) {
    let url = '';
    let enc = encrypted;
    if (cover && typeof cover === 'object') {
        url = text(cover.url || cover.fallback_url);
        if (enc === undefined) enc = cover.encrypted;
    } else {
        url = text(cover);
    }
    if (url.startsWith('//')) url = 'https:' + url;
    else if (url.startsWith('/')) url = SITE + url;
    if (!/^https?:\/\//i.test(url)) return '';
    if (!enc) return url;
    try {
        const srv = inReq?.server;
        const base = srv?.address?.().url || '';
        const prefix = srv?.prefix || '';
        if (base && prefix) return `${base}${prefix}/poster?u=${Buffer.from(url).toString('base64url')}`;
    } catch { /* ignore */ }
    return '';
}

function mapItem(it, inReq) {
    const slug = text(it?.slug || it?.id);
    const title = text(it?.title || it?.name);
    if (!slug || !title) return null;
    const total = it.total_episodes || it.total_episode_count || it.latest_episode_number || '';
    const status = it.serial_status || it.status || '';
    let remarks = total ? `共${total}集` : '';
    if (status === 'completed') remarks = `${remarks} 已完结`.trim();
    else if (status === 'ongoing') remarks = `${remarks} 连载中`.trim();
    return {
        vod_id: slug,
        vod_name: title,
        vod_pic: picUrl(inReq, it.cover, it.cover_encrypted),
        vod_remarks: remarks,
    };
}

const mapItems = (arr, inReq) => (Array.isArray(arr) ? arr : [])
    .map((it) => mapItem(it, inReq)).filter(Boolean)
    .filter((it, i, all) => all.findIndex((x) => x.vod_id === it.vod_id) === i);

/** 列表页：payload 里找 items + pagination */
async function listPage(path, page, inReq) {
    const html = await getHtml(path);
    for (const d of parsePayload(html)) {
        if (Array.isArray(d.items)) {
            const pag = d.pagination || {};
            const pagecount = Math.max(1, num(pag.total_pages || pag.pages || page, page));
            return {page, pagecount, limit: 24, total: num(pag.total || pag.total_items || 0, 0), list: mapItems(d.items, inReq)};
        }
    }
    return {page, pagecount: page, limit: 24, total: 0, list: []};
}

async function home(inReq) {
    const result = {class: CLASSES, filters: {all: []}, list: []};
    try {
        result.list = (await listPage('/browse', 1, inReq)).list;
    } catch (e) {
        console.error('chengguo home failed:', e.message);
    }
    return result;
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = num(body.page || body.pg);
    const tid = text(body.id || body.filters?.class || 'yuanchuang');
    let base;
    if (tid.startsWith('tag:')) base = `/tag/${encodeURIComponent(tid.slice(4))}`;
    else if (CHANNELS.has(tid)) base = `/${encodeURIComponent(tid)}`;
    else base = '/browse';
    const url = page === 1 ? base : `${base}/page-${page}`;
    try {
        return await listPage(url, page, inReq);
    } catch (e) {
        console.error('chengguo category failed:', tid, e.message);
        return {page, pagecount: page, limit: 24, total: 0, list: []};
    }
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const out = [];
    for (const item of ids) {
        const slug = text(item).replace(/^cg_/, '').split('/')[0];
        if (!slug) continue;
        try {
            const html = await getHtml(`/drama/${encodeURIComponent(slug)}`);
            for (const d of parsePayload(html)) {
                if (!Array.isArray(d.episodes) || !d.slug) continue;
                const eps = [];
                for (const ep of d.episodes) {
                    const n = ep?.number;
                    if (n === undefined || n === null) continue;
                    let name = text(ep.title);
                    if (!name || /^\d+$/.test(name)) name = `第${n}集`;
                    eps.push(`${safe(name)}$${slug}/${n}`);
                }
                const tags = (Array.isArray(d.tags) ? d.tags : [])
                    .filter((t) => t && typeof t === 'object').map((t) => text(t.name)).filter(Boolean).join(' ');
                const channel = text(d.channel?.name);
                out.push({
                    vod_id: slug,
                    vod_name: text(d.title) || slug,
                    vod_pic: picUrl(inReq, d.cover, d.cover_encrypted),
                    vod_remarks: `共${d.total_episode_count || eps.length}集`,
                    vod_year: text(d.published_at).slice(0, 4),
                    vod_area: '',
                    vod_content: text(d.intro),
                    vod_actor: '',
                    vod_director: '',
                    type_name: channel,
                    vod_tag: tags,
                    vod_play_from: '橙果短剧',
                    vod_play_url: eps.join('#'),
                });
                break;
            }
        } catch (e) {
            console.error('chengguo detail failed:', slug, e.message);
        }
    }
    return {list: out};
}

async function play(inReq) {
    const ep = text(inReq.body?.id).replace(/^\/+|\/+$/g, '');
    if (!ep) return {parse: 0, url: '', header: HEADERS};
    const playPage = `${SITE}/play/${encodeURI(ep)}`;
    try {
        const html = await getHtml(`/play/${encodeURI(ep)}`, TIMEOUT_FAST);
        const decoded = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/');
        const m = decoded.match(/https?:\/\/[^\s"'<>\\]+\.(?:m3u8|mp4)(?:\?[^\s"'<>\\]*)?/i);
        if (m) return {parse: 0, url: m[0], header: {...HEADERS}};
    } catch (e) {
        console.error('chengguo play failed:', ep, e.message);
    }
    // 页面里没直接给直链：交回播放页给客户端/解析器处理
    return {parse: 1, url: playPage, header: {...HEADERS}};
}

async function search(inReq) {
    const kw = text(inReq.body?.wd || inReq.body?.keyword);
    const page = num(inReq.body?.page || inReq.body?.pg);
    if (!kw) return {page, pagecount: 1, limit: 24, total: 0, list: []};
    const path = `/search/${encodeURIComponent(kw)}${page > 1 ? `/page-${page}` : ''}`;
    try {
        const html = await getHtml(path);
        for (const d of parsePayload(html)) {
            if (Array.isArray(d.dramas)) {
                const pag = d.pagination || {};
                const pagecount = pag.dramas_has_more ? page + 1 : page;
                const list = mapItems(d.dramas, inReq);
                return {page, pagecount, limit: list.length || 24, total: list.length, list};
            }
        }
    } catch (e) {
        console.error('chengguo search failed:', e.message);
    }
    return {page, pagecount: 1, limit: 24, total: 0, list: []};
}

/** 海报代理：拉原图，必要时 AES 解密，回图片字节 */
async function poster(inReq, reply) {
    let url;
    try { url = Buffer.from(String(inReq.query?.u || ''), 'base64url').toString('utf8'); } catch { return reply.code(400).send(''); }
    if (!/^https?:\/\//i.test(url)) return reply.code(400).send('');
    const hit = picCache.get(url);
    if (hit) {
        return reply.header('Content-Type', hit.type).header('Cache-Control', 'public, max-age=86400').send(hit.body);
    }
    try {
        await ensureProxy();
        const r = await axios.get(url, {
            httpsAgent, family: 4, headers: HEADERS, timeout: TIMEOUT_FAST,
            responseType: 'arraybuffer', validateStatus: () => true, proxy: proxyOpt(),
        });
        if (r.status !== 200) return reply.code(502).send('');
        let buf = Buffer.from(r.data || []);
        if (!imageType(buf)) buf = decryptCover(buf);
        const type = imageType(buf);
        if (!type) return reply.code(502).send('');
        if (picCache.size >= 60) picCache.clear();
        picCache.set(url, {type, body: buf});
        return reply.header('Content-Type', type).header('Cache-Control', 'public, max-age=86400').send(buf);
    } catch {
        return reply.code(502).send('');
    }
}

/** 配置中心测试按钮：探活/browse，超时要短 */
async function test() {
    const t0 = Date.now();
    try {
        const html = await getHtml('/browse', TIMEOUT_FAST);
        const list = parsePayload(html).some((d) => Array.isArray(d.items));
        return {ok: Boolean(html && list), ms: Date.now() - t0, url: SITE + '/browse', ...(list ? {} : {message: '页面无有效数据'})};
    } catch (e) {
        return {ok: false, ms: Date.now() - t0, url: SITE + '/browse', message: String(e?.message || e)};
    }
}

/** 以下导出仅为测试与诊断用，不影响站源契约 */
export {parsePayload, decryptCover, imageType, picUrl, mapItem, CLASSES};

export default {
    meta: {key: 'chengguo', name: '橙果短剧', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.get('/poster', poster);
        fastify.post('/test', test);
        fastify.get('/test', test);
    },
};
