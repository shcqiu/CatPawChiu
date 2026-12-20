/**
 * 枫叶（wexfengye4k）— 从「牛二」包移植，按其 bundle 内实现重写为本项目 spider 契约。
 *
 * 站点：https://www.maihaolian.com（bundle 内默认 Mhe，init 会在 4 个候选域名里挑能打开首页的）
 * 分类走 JSON 接口 /index.php/ajax/data?mid=1&tid=...&page=...&limit=24；
 * 首页/详情/播放走 HTML 页面；搜索走 /index.php/ajax/suggest（上游已关闭，恒返回空）。
 *
 * 上游 HTML 页有 pddf_t Cookie 挑战：首次请求返回「加载中」页并在内联脚本里写
 * document.cookie="pddf_t=<token>"，带上该 Cookie 重访即可拿到真实页面。bundle 本体
 * 没有处理这一步（所以原包 home 的 list 为空、detail/play 取不到数据），这里补上。
 *
 * 证书：bundle 用 https.Agent({rejectUnauthorized:false})，此处用 req.js 导出的
 * relaxedHttpsAgent 对齐；请求统一 proxy:false（req.js 默认）。
 */
import {we, ot} from './douer-kit.js';
import {R0, Pe, u0, v0, x0, A0, Um0 as hD, bhe as X5} from './niuer-kit.js';
import {relaxedHttpsAgent} from '../../util/req.js';

/* ----------------------------- 常量 ----------------------------- */

const DEFAULT_SITE = 'https://www.maihaolian.com';
const HOSTS = [
    'https://www.maihaolian.com',
    'http://www.maihaolian.com',
    'https://maihaolian.com',
    'http://maihaolian.com',
];
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.0 Mobile/15E148 Safari/604.1';
const CLASSES = [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '电视剧'},
    {type_id: '3', type_name: '综艺'},
    {type_id: '4', type_name: '动漫'},
    {type_id: '5', type_name: '热门短剧'},
    {type_id: 'qq', type_name: '腾讯SVIP'},
    {type_id: 'youku', type_name: '优酷SVIP'},
    {type_id: 'bli', type_name: 'B站SVIP'},
    {type_id: 'duanju', type_name: '红果短剧'},
];
/** bundle 的 Sh0：只有这些线路号会被当成有效播放线路 */
const LINES = new Set(['1', '2', '3', '4', '5', '6']);
/** bundle 的 t0r：from → 播放代理前缀 */
const PLAY_PROXY = {
    JD4K: 'https://fgsrg.hzqingshan.com/player/',
    JD2K: 'https://fgsrg.hzqingshan.com/player/',
    co: 'https://zzrs.mfdyvip.com/player/',
    BBA: 'https://zzrs.mfdyvip.com/player/',
    YYNB: 'https://zzrs.mfdyvip.com/player/',
    youku: 'https://zzrs.mfdyvip.com/player/',
    qq: 'https://zzrs.mfdyvip.com/player/',
    bilibili: 'https://zzrs.mfdyvip.com/player/',
    qiyi: 'https://zzrs.mfdyvip.com/player/',
};

/** 可变站点状态（bundle 的 e 对象），init 会改 siteUrl */
let siteUrl = DEFAULT_SITE;
/** pddf_t 挑战 Cookie（进程内复用即可，max-age=43200） */
let challengeCookie = '';

/* --------------------------- 文本/URL 工具 --------------------------- */

/** bundle 的 Z5：解实体、压空白 */
function Z5(s) {
    return String(s ?? '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

/** bundle 的 Lhe：去标签留空白 */
function Lhe(s) {
    return String(s ?? '').replace(/<[^>]+>/g, ' ');
}

/** bundle 的 Ih0：去尾斜杠（用于域名去重） */
function trimHost(s) {
    return String(s ?? '').trim().replace(/\/+$/, '');
}

/** bundle 的 s0r：响应若被 JSON 字符串包裹，解包一层 */
function unwrapStr(s) {
    const t = String(s ?? '').trim();
    if (!t.startsWith('"') || !t.endsWith('"')) return s;
    try {
        const n = JSON.parse(t);
        return typeof n === 'string' ? n : s;
    } catch {
        return s;
    }
}

/** bundle 的 EQ：相对地址转绝对，并把 hzqingshan 图片走 gimg0 反代 */
function absUrl(e, t) {
    let n = t == null ? '' : String(t).replace(/\\/g, '').replace(/&amp;/g, '&').trim();
    if (!n) return '';
    if (n.startsWith('//')) n = `https:${n}`;
    if (!/^https?:\/\//i.test(n)) n = `${e.siteUrl}${n.startsWith('/') ? n : '/' + n}`;
    if (n.includes('gimg0.baidu.com')) return n;
    const m = n.match(/^https?:\/\/([^/]+)(\/.*)$/i);
    return m && m[1].includes('hzqingshan.com')
        ? `https://gimg0.baidu.com/gimg/app=2001&n=0&g=0n&fmt=jpeg&src=${m[1]}${m[2]}`
        : n;
}

/** bundle 的 Qh：默认请求头 */
function headers() {
    return {'User-Agent': UA, Referer: `${siteUrl}/`, Connection: 'close'};
}

/** bundle 的 mD：从 <strong class="r6">键:</strong>值< 提取详情字段 */
function detailField(html, key) {
    const k = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return Z5(String(html || '').match(new RegExp(`<strong class="r6">${k}:</strong>([^<]*)<`, 'i'))?.[1] || '');
}

/** bundle 的 x0r：从分页链接 /type|label/x/page/N.html 取最大页码 */
function htmlPageCount(html, fallback = 1) {
    let n = fallback;
    for (const m of String(html || '').matchAll(/\/(?:type|label)\/[^/]+\/page\/(\d+)\.html/gi)) {
        n = Math.max(n, hD(m[1], fallback));
    }
    return n;
}

/** bundle 的 i0r：重名线路追加 -2/-3 后缀 */
function uniqLine(map, name) {
    const n = (map.get(name) || 0) + 1;
    map.set(name, n);
    return n === 1 ? name : `${name}-${n}`;
}

/* ----------------------------- 请求层 ----------------------------- */

/**
 * bundle 的 $he + pddf_t 挑战处理。
 * opts.minLength 默认 500（与 bundle 一致）；带 minLength:1 的调用用于 JSON/播放页。
 */
async function httpGet(base, path, opts = {}) {
    const url = /^https?:\/\//i.test(path) ? path : `${trimHost(base)}${path.startsWith('/') ? path : '/' + path}`;
    for (let attempt = 0; attempt < 3; attempt++) {
        const h = {...headers(), ...(opts.headers || {})};
        if (challengeCookie) h.Cookie = challengeCookie;
        let r;
        try {
            r = await we.get(url, {
                timeout: opts.timeout || 15000,
                headers: h,
                httpsAgent: relaxedHttpsAgent,
                responseType: 'text',
                transformResponse: [(x) => x],
                validateStatus: () => true,
            });
        } catch {
            return '';
        }
        let txt = unwrapStr(String(r?.data ?? ''));
        // Cookie 挑战：首次返回「加载中」页，提取 pddf_t 后带 Cookie 重访
        // 实际页面写作 var t="<token>";document.cookie="pddf_t="+t+";..."
        const m = txt.match(/document\.cookie="pddf_t=([^"]+)"/) || txt.match(/var t="([a-f0-9]{32,})"/);
        if (m && /加载中|pfcard/.test(txt)) {
            const nc = `pddf_t=${m[1]}`;
            if (nc !== challengeCookie) {
                challengeCookie = nc;
                continue;
            }
        }
        if (r.status >= 400 || txt.length < (opts.minLength ?? 500)) return '';
        return txt;
    }
    return '';
}

/** bundle 的 J5：取文本，过滤安全验证/403 页 */
async function fetchText(path, opts = {}) {
    const o = await httpGet(siteUrl, path, {headers: headers(), ...opts});
    if (!o || o.includes('系统安全验证') || o.startsWith('403')) return '';
    return o;
}

/** bundle 的 vh0：取 JSON */
async function fetchJson(path, opts = {}) {
    const o = await fetchText(path, opts);
    try {
        return JSON.parse(o);
    } catch {
        return {};
    }
}

/** bundle 的 r0r：在候选域名里挑能打开首页的 */
async function pickHost(current) {
    const seen = new Set();
    for (const h of [current, ...HOSTS].map(trimHost)) {
        if (!h || seen.has(h)) continue;
        seen.add(h);
        if ((await httpGet(h, '/', {minLength: 500}).catch(() => '')).includes('枫叶影院')) return h;
    }
    return current || DEFAULT_SITE;
}

/* ------------------------ 首页 / 分类列表解析 ------------------------ */

/** bundle 的 Bhe：从 HTML 里抓 /detail/(\d+).html 列表 */
function parseHomeList(html, base) {
    const out = [];
    const seen = new Set();
    const text = String(html || '');
    for (const m of text.matchAll(/<a[^>]+href="(\/detail\/(\d+)\.html)"[^>]*>(.*?)<\/a>/gis)) {
        const [, , id, inner] = m;
        if (seen.has(id)) continue;
        let name = Z5(inner.match(/alt="([^"]+)"/i)?.[1] || inner.match(/<span[^>]*>([^<]+)<\/span>/i)?.[1] || Lhe(inner)).replace(/\s+/g, '');
        if (!name || name.length > 100) continue;
        const pic = inner.match(/data-src="([^"]+)"/i)?.[1]
            || inner.match(/src="([^"]+)"/i)?.[1]
            || inner.match(/background-image:\s*url\(([^)]+)\)/i)?.[1]
            || '';
        const remarks = Z5(Lhe(inner)).replace(name, '').replace(/^\|+|\|+$/g, '').slice(0, 20);
        seen.add(id);
        out.push(x0({id, name: name.slice(0, 50), pic: absUrl({siteUrl: base}, pic), remarks}));
    }
    return out;
}

/* ------------------------------ 详情 ------------------------------ */

/** bundle 的 n0r：详情 + 播放列表 */
async function detailOne(id) {
    const n = String(id ?? '').match(/(\d+)/)?.[1] || '';
    if (!n) return null;
    const html = await fetchText(`/detail/${n}.html`);
    if (!html) return null;
    const $ = ot(html);
    const title = Z5($('.slide-info-title').first().text())
        || $('img[alt*="《"]').first().attr('alt')?.match(/《([^》]+)》/)?.[1]
        || '';
    const d = A0({
        id: n,
        name: title,
        pic: absUrl({siteUrl}, $('img[data-src],img[src]').first().attr('data-src') || $('img[data-src],img[src]').first().attr('src')),
        typeName: detailField(html, '类型'),
        actor: detailField(html, '演员'),
        director: detailField(html, '导演'),
        year: detailField(html, '年份'),
        remarks: detailField(html, '连载'),
        content: Z5($('#height_limit').text()).replace(/^简介[:：]?\s*/, '').slice(0, 500),
    });

    // 线路分组：aria-label="N / M" 是线路标题；href="/play/id-line-ep.html" 是分集
    const groups = [...html.matchAll(/aria-label="(\d+)\s*\/\s*\d+"[^>]*>(.*?)<\/a>/gis)];
    const epsByLine = new Map();
    for (const m of html.matchAll(new RegExp(`href="(/play/${n}-(\\d+)-(\\d+)\\.html)"[^>]*>([^<]+)</a>`, 'gi'))) {
        const [, url, line, epNo, epName] = m;
        if (!epsByLine.has(line)) epsByLine.set(line, []);
        epsByLine.get(line).push({nid: Number(epNo), name: Z5(epName), url});
    }

    const froms = [];
    const urls = [];
    const nameMap = new Map();
    for (const g of groups) {
        const line = g[1];
        if (!LINES.has(line) || !epsByLine.has(line)) continue;
        const eps = epsByLine.get(line).sort((a, b) => a.nid - b.nid);
        if (!eps.length) continue;
        const lineName = Z5(Lhe(g[2])).replace(/\s*\(\d+\)$/g, '') || `线路${line}`;
        froms.push(uniqLine(nameMap, lineName));
        urls.push(eps.map((e) => `${e.name || e.nid}$${e.url}`).join('#'));
    }
    d.vod_play_from = froms.join('$$$');
    d.vod_play_url = urls.join('$$$');
    return d;
}

/* ------------------------------ 播放 ------------------------------ */

/** bundle 的 o0r：走播放代理取真实地址 */
async function resolveProxy(proxy, url) {
    const page = await httpGet(proxy, `?url=${encodeURIComponent(url)}`, {
        headers: {...headers(), Referer: `${siteUrl}/`},
        minLength: 1,
    });
    const token = page.match(/data-te="([^"]+)"/)?.[1] || '';
    if (!token) return '';
    try {
        const r = await we.post(`${proxy}mplayer.php`, new URLSearchParams({url, token}).toString(), {
            timeout: 15000,
            headers: {...headers(), Referer: proxy, 'Content-Type': 'application/x-www-form-urlencoded'},
            httpsAgent: relaxedHttpsAgent,
            responseType: 'json',
            validateStatus: () => true,
        });
        return r.data?.code === 200 ? X5(r.data?.url) : '';
    } catch {
        return '';
    }
}

/** bundle 的 kh0：解析 player_aaaa={...} 并取地址 */
async function parsePlayer(html) {
    const empty = () => ({parse: 0, url: '', header: headers()});
    const m = String(html || '').match(/player_aaaa=(\{.*?\})\s*<\/script>/s);
    if (!m) return empty();
    try {
        const o = JSON.parse(m[1]);
        const u = X5(o.url);
        if (/^https?:\/\//i.test(u)) return {parse: 0, url: u, header: headers()};
        const proxy = PLAY_PROXY[X5(o.from)];
        if (u && proxy) {
            const real = await resolveProxy(proxy, u);
            if (real) return {parse: 0, url: real, header: headers()};
        }
    } catch {
        /* 解析失败按空地址处理 */
    }
    return empty();
}

/** bundle 的 a0r：播放页取地址，失败时轮换线路号 */
async function playUrl(rawId) {
    let id = X5(rawId);
    if (/^https?:\/\//i.test(id) && /\.(m3u8|mp4)(?:\?|$)/i.test(id)) {
        return {parse: 0, url: id, header: headers()};
    }
    if (!id.startsWith('/')) id = `/${id}`;
    const html = await fetchText(id, {minLength: 1});
    const parsed = await parsePlayer(html);
    if (parsed.url) return parsed;

    const pm = id.match(/^\/play\/(\d+)-(\d+)-(\d+)\.html$/);
    if (pm) {
        for (const line of [...LINES].sort()) {
            if (line === pm[2]) continue;
            const alt = await fetchText(`/play/${pm[1]}-${line}-${pm[3]}.html`, {minLength: 1}).catch(() => '');
            const r = await parsePlayer(alt);
            if (r.url) return r;
        }
    }
    return {parse: 0, url: html.match(/(https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*)/i)?.[1] || '', header: headers()};
}

/* ------------------------------ 路由 ------------------------------ */

export default {
    meta: {key: 'fengye4k', name: '枫叶', type: 3},
    api: async (q) => {
        q.post('/init', async () => {
            siteUrl = await pickHost(siteUrl);
            return {siteUrl};
        });
        q.post('/home', async () => {
            const list = parseHomeList(await fetchText('/'), siteUrl);
            return R0(CLASSES, {}, list);
        });
        q.post('/category', async (ctx) => {
            const b = ctx.body || {};
            const id = X5(b.id || b.tid || '1');
            const page = hD(b.page || b.pg || 1);
            if (/^\d+$/.test(id)) {
                const data = await fetchJson(`/index.php/ajax/data?mid=1&tid=${encodeURIComponent(id)}&page=${page}&limit=24`);
                if (data?.code === 1 && Array.isArray(data.list)) {
                    const list = data.list
                        .map((v) => x0({id: v?.vod_id, name: v?.vod_name, pic: absUrl({siteUrl}, v?.vod_pic), remarks: v?.vod_remarks}))
                        .filter((v) => v.vod_id && v.vod_name);
                    return Pe({page, pagecount: Math.max(hD(data.pagecount, page), page), limit: 24, total: hD(data.total, 0), list});
                }
            }
            const path = /^\d+$/.test(id) ? `/type/${id}` : `/label/${id}`;
            const html = await fetchText(page === 1 ? `${path}.html` : `${path}/page/${page}.html`);
            const list = parseHomeList(html, siteUrl);
            return Pe({
                page,
                pagecount: Math.max(htmlPageCount(html, page), list.length >= 20 ? page + 1 : page),
                limit: Math.max(list.length, 20),
                total: list.length,
                list,
            });
        });
        q.post('/detail', async (ctx) => {
            const ids = Array.isArray(ctx.body?.id) ? ctx.body.id : [ctx.body?.id];
            const list = [];
            for (const id of ids.filter(Boolean)) {
                const one = await detailOne(id);
                if (one) list.push(one);
            }
            return u0(list);
        });
        q.post('/play', async (ctx) => playUrl(ctx.body?.id));
        q.post('/search', async (ctx) => {
            const b = ctx.body || {};
            const wd = X5(b.wd || b.key).trim();
            const page = hD(b.page || b.pg || 1);
            if (!wd || page > 1) return Pe({page, pagecount: 1, limit: 20, total: 0, list: []});
            const data = await fetchJson(`/index.php/ajax/suggest?mid=1&wd=${encodeURIComponent(wd)}`, {minLength: 1});
            const list = Array.isArray(data?.list)
                ? data.list.map((m) => x0({id: m?.id, name: m?.name, pic: absUrl({siteUrl}, m?.pic), remarks: ''})).filter((m) => m.vod_id && m.vod_name)
                : [];
            return Pe({page, pagecount: 1, limit: 20, total: list.length, list});
        });
    },
};
