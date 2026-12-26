/**
 * LIBVIO [在线播放 + 网盘] —— 按牛二猫源 2026-12-19「全端修复-立播」版重写。
 *
 * 本次修复核心：立播已从「网盘资源站」升级为「在线播放站」——
 *   详情页的 div.playlist-panel 里有 /w/ 在线播放列表（数据源 BD5/BD），
 *   播放页 /w/{id}-{sid}-{nid}.html 内嵌 `var player_aaaa={...url:"https://...mp4"...}` 直链。
 *   旧版只找 netdisk-item 网盘链接，导致详情返回「未找到网盘资源」空壳。
 *
 * 站点前置 js-pow 盾（牛二契约）：
 *   1. 首次请求 403 + `x-cdn-challenge: js-pow`，正文带 var TS/SIG/DIFF/MODE/POW/EXPECT/MAX_ITER
 *   2. 解 nonce 使 sha256(SIG+nonce) 十六进制以 DIFF 开头（本地破解，DIFF=0000 约 6.5 万次）
 *      或交给远程 solve 服务 http://103.36.222.35:5656/solve（本地失败时兜底）
 *   3. 带 Cookie `<POW>=<TS>_<MODE>_<nonce>_<SIG>` 重放 → 服务端下发 `__cdn_verified`（30 分钟）
 *   4. 后续请求带 `__cdn_verified` 即可
 *
 * 详情页 id = base64 数字（/detail/{id}.html）；在线播放 id = `libvio:<base64url(/w/路径)>`。
 */
import crypto from 'node:crypto';
import req from '../../util/req.js';
import { detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos } from '../../util/pan.js';
import { TIMEOUT_LONG } from '../../util/timeouts.js';
import { getIPAddress } from '../../util/network.js';
import { getMainServerPort } from '../../danmu/config.js';
import { isLocalPosterHost } from '../../util/poster-asset.js';

const BASES = ['https://www.libvio.pw', 'https://libvio.host'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const SOLVE_API = 'http://103.36.222.35:5656/solve';
const LIBVIO_PREFIX = 'libvio:';

const CLASSES = [
    { type_id: '1', type_name: '电影' },
    { type_id: '2', type_name: '剧集' },
    { type_id: '4', type_name: '番剧' },
    { type_id: '15', type_name: '日韩' },
    { type_id: '16', type_name: '欧美' },
];

// 进程内状态：每个域名独立维护 cookie 罐 + 已验证标记
const state = { base: BASES[0], cookies: new Map(), verified: false, filters: null };

// 详情页没有在线/网盘线路时，按片名从其他站源借可播线路；播放时再转发回来源站。
const FALLBACK_CACHE = new Map();
const FALLBACK_ROUTES = new Map();
const FALLBACK_TTL = 10 * 60 * 1000;
const FALLBACK_SOURCES = ['pianku', 'tiantian_4k'];
const SOURCE_LABEL = { pianku: '片库', tiantian_4k: '天天4K' };

function cookieHeader() {
    return [...state.cookies.entries()].filter(([k, v]) => k && v).map(([k, v]) => `${k}=${v}`).join('; ');
}
function saveCookies(resp) {
    const raw = resp?.headers?.['set-cookie'];
    for (const line of (Array.isArray(raw) ? raw : raw ? [raw] : [])) {
        const pair = String(line).split(';')[0].trim();
        const at = pair.indexOf('=');
        if (at <= 0) continue;
        const k = pair.slice(0, at).trim(), v = pair.slice(at + 1).trim();
        if (v) state.cookies.set(k, v);
        else state.cookies.delete(k);
        if (k === '__cdn_verified') state.verified = true;
    }
}
function baseHeaders(referer) {
    return {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Cache-Control': 'no-cache',
        Pragma: 'no-cache',
        Referer: referer || state.base + '/',
    };
}

/** 从挑战页读取 PoW 参数（兼容 var TS=".." 与 TS=".." 两种写法） */
function readChallenge(html) {
    const g = (k) => {
        const m = String(html || '').match(new RegExp(`(?:var\\s+)?${k}\\s*=\\s*"([^"]*)"`));
        return m ? m[1] : '';
    };
    const ts = g('TS'), sig = g('SIG'), diff = g('DIFF');
    if (!ts || !sig || !diff) return null;
    const expect = parseInt(g('EXPECT'), 10) || 65536;
    return {
        ts, sig, diff,
        mode: g('MODE') || 'auto',
        powName: g('POW') || '__cdn_pow',
        maxIter: parseInt(g('MAX_ITER'), 10) || expect * 32,
    };
}

/** 本地解 nonce：sha256(SIG+nonce) 以 diff 开头 */
function solvePowLocal(ch) {
    for (let nonce = 0; nonce < ch.maxIter; nonce++) {
        if (crypto.createHash('sha256').update(ch.sig + nonce).digest('hex').startsWith(ch.diff)) return nonce;
    }
    return null;
}

/** 远程 solve 服务兜底 */
async function solvePowRemote(ch) {
    try {
        const res = await req.post(SOLVE_API, {
            ts: ch.ts, sig: ch.sig, diff: ch.diff, mode: ch.mode,
            cookie_name: ch.powName, max_iter: ch.maxIter,
        }, {
            headers: { 'User-Agent': UA, Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8' },
            timeout: 20000, validateStatus: () => true,
        });
        if (res.status < 200 || res.status >= 300) return null;
        const data = typeof res.data === 'string' ? JSON.parse(res.data) : (res.data || {});
        return data.cookie_name && data.cookie_value ? { name: data.cookie_name, value: data.cookie_value } : null;
    } catch (e) { return null; }
}

async function applyChallenge(html, targetUrl) {
    const ch = readChallenge(html);
    if (!ch) return false;
    let cookie;
    const nonce = solvePowLocal(ch);
    if (nonce !== null) {
        cookie = { name: ch.powName, value: `${ch.ts}_${ch.mode}_${nonce}_${ch.sig}` };
    } else {
        cookie = await solvePowRemote(ch);
    }
    if (!cookie) return false;
    state.cookies.set(cookie.name, cookie.value);
    return true;
}

/** 过盾抓 HTML；自动切换域名；失败返回空串 */
async function fetchHtml(url, depth = 0) {
    if (depth > 4) return '';
    const headers = baseHeaders(url.startsWith(state.base) ? state.base + '/' : undefined);
    const cookie = cookieHeader();
    if (cookie) headers.Cookie = cookie;
    let resp;
    try {
        resp = await req.get(url, {
            headers, timeout: TIMEOUT_LONG, maxRedirects: 0,
            validateStatus: () => true, transformResponse: [(x) => x],
        });
    } catch (e) { return ''; }
    saveCookies(resp);
    const text = typeof resp.data === 'string' ? resp.data : '';

    // js-pow 挑战页：解 nonce → 重放
    if (String(resp.headers?.['x-cdn-challenge'] || '').includes('js-pow') || /var\s+TS\s*=/.test(text)) {
        if (await applyChallenge(text, url)) return fetchHtml(url, depth + 1);
        return '';
    }
    // 302：PoW 通过后跳首页，跟随（带上刚下发的 __cdn_verified）
    if (resp.status === 301 || resp.status === 302 || resp.status === 303 || resp.status === 307 || resp.status === 308) {
        const loc = resp.headers?.location;
        if (!loc) return '';
        const next = loc.startsWith('/') ? new URL(url).origin + loc : loc;
        return fetchHtml(next, depth + 1);
    }
    if (resp.status >= 400) return '';
    return text;
}

/** 首次探测：依次尝试各域名，选能过盾的 */
async function ensureBase() {
    for (const base of BASES) {
        state.base = base;
        state.cookies.clear();
        state.verified = false;
        const html = await fetchHtml(base + '/');
        if (html && html.includes('stui-vodlist__thumb')) return true;
    }
    return false;
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const b64url = (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
const b64urlDecode = (s) => {
    let t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
    while (t.length % 4) t += '=';
    return Buffer.from(t, 'base64').toString('utf8');
};
const abs = (p) => {
    if (/^https?:\/\//i.test(p)) return p;
    if (p.startsWith('//')) return 'https:' + p;
    return state.base + (p.startsWith('/') ? p : '/' + p);
};

/**
 * 立播封面图床（img.meituan.net / img.vbing.me / mdn.alipay.com 等）在手机/电视盒客户端
 * 常被防盗链、证书或查询串特殊字符（?url=https://...、fileid=A*...）拦截，表现为「不显示封面」。
 * 统一改写成本源 /poster?u= 代理：服务端带 Referer 抓回原图再回字节，客户端只需访问猫源自身。
 */
export function posterBase(inReq) {
    const srv = inReq?.server;
    // 宿主封装的 request.server.address() 有时不可用，先读底层 http.Server 的监听地址
    let addr = null;
    for (const get of [() => srv?.server?.address?.(), () => srv?.address?.()]) {
        try {
            const a = get();
            if (a && typeof a === 'object') { addr = a; break; }
        } catch { /* 未监听时 address() 会抛 */ }
    }
    const listenHost = String(addr?.address || '').toLowerCase();
    const h = String(inReq?.headers?.['x-forwarded-host'] || inReq?.headers?.host || '').split(',')[0].trim();
    const hostPort = h.match(/:(\d+)$/)?.[1] || '';
    const port = addr?.port ? String(addr.port) : hostPort || String(getMainServerPort(srv) || '');
    const hostName = h.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
    // 服务只监听回环（KoreplayPC / Arcane / 手机本机），或拿不到监听地址且 Host 是本机/内网地址：
    // 一律下发 127.0.0.1，否则客户端经系统代理访问局域网 IP 会失败，立播封面整片不显示。
    if (listenHost === '127.0.0.1' || listenHost === '::1'
        || (!listenHost && (!hostName || isLocalPosterHost(hostName)))) {
        return `http://127.0.0.1${port ? ':' + port : ''}`;
    }
    // 服务对外监听（0.0.0.0 / 局域网 IP，例如手机经局域网连电脑）：保留原局域网 IP 兼容手机/电视端
    const proto = String(inReq?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
    if (h && !/^(127\.0\.0\.1|localhost|\[::1\])(:|$)/i.test(h)) return `${proto}://${h}`;
    try {
        return `http://${getIPAddress()}:${getMainServerPort(srv)}`;
    } catch (_) {
        return '';
    }
}
function posterUrl(inReq, pic) {
    const u = abs(String(pic || '').trim());
    if (!/^https?:\/\//i.test(u)) return '';
    const base = posterBase(inReq);
    const prefix = String(inReq?.server?.prefix || '').replace(/\/$/, '');
    if (!base || !prefix) return u;
    return `${base}${prefix}/poster?u=${Buffer.from(u, 'utf8').toString('base64url')}`;
}
const mapPosters = (inReq, items) => (Array.isArray(items) ? items : [])
    .map((it) => (it && it.vod_pic ? {...it, vod_pic: posterUrl(inReq, it.vod_pic)} : it));

async function posterHandler(inReq, reply) {
    const token = String(inReq.query?.u || '');
    let u;
    try { u = Buffer.from(token, 'base64url').toString('utf8'); } catch (_) { return reply.code(404).send(''); }
    if (!/^https?:\/\//i.test(u)) return reply.code(404).send('');
    let host;
    try { host = new URL(u).hostname.toLowerCase(); } catch (_) { return reply.code(404).send(''); }
    // 防 SSRF：禁止内网/回环/元数据地址，其余公网图床放行
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host)
        || /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '::1' || host === '[::1]') {
        return reply.code(404).send('');
    }
    try {
        const r = await req.get(u, {
            headers: {
                'User-Agent': UA,
                Referer: state.base + '/',
                Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            },
            responseType: 'arraybuffer', timeout: 12000, validateStatus: () => true, proxy: false,
        });
        const buf = Buffer.from(r.data || []);
        if (r.status !== 200 || buf.length < 100) return reply.code(404).send('');
        return reply
            .header('Content-Type', String(r.headers?.['content-type'] || 'image/jpeg'))
            .header('Cache-Control', 'public, max-age=604800')
            .send(buf);
    } catch (_) {
        return reply.code(404).send('');
    }
}

function normalizeFallbackTitle(s) {
    return String(s == null ? '' : s)
        .replace(/[\s:：·・\-—_()（）\[\]【】{}]/g, '')
        .replace(/[！!？?，,。.、'"“”‘’]/g, '')
        .toLowerCase();
}

function fallbackTitleMatch(a, b) {
    const x = normalizeFallbackTitle(a);
    const y = normalizeFallbackTitle(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const short = x.length <= y.length ? x : y;
    const long = x.length <= y.length ? y : x;
    if (long.indexOf(short) === -1) return false;
    if (/[\u3400-\u9fff]/.test(short)) return short.length >= 3;
    return short.length >= 6 && short.length / long.length >= 0.5;
}

function localApiBase(server) {
    try {
        const addr = typeof server?.address === 'function' ? server.address() : null;
        const fromUrl = addr?.url ? new URL(addr.url) : null;
        const port = Number(addr?.port) || Number(fromUrl?.port) || 9988;
        return `http://127.0.0.1:${port}`;
    } catch (_) {
        return 'http://127.0.0.1:9988';
    }
}

async function postJson(url, body, timeout) {
    const res = await req.post(url, body, {
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        timeout: timeout || 12000,
        validateStatus: () => true,
    });
    if (res.status < 200 || res.status >= 300) throw new Error('HTTP ' + res.status);
    return typeof res.data === 'string' ? JSON.parse(res.data) : (res.data || {});
}

function fallbackRouteKey(flag, id) {
    return `${flag}\u0000${id}`;
}

function rememberFallbackRoutes(source, lines, urls) {
    lines.forEach((f, i) => {
        String(urls[i] || '').split('#').forEach((ep) => {
            const text = String(ep);
            const cut = text.indexOf('$');
            const pid = cut > 0 ? text.slice(cut + 1) : text;
            if (!pid) return;
            FALLBACK_ROUTES.set(fallbackRouteKey(f, pid), { source, flag: f, id: pid });
        });
    });
    if (FALLBACK_ROUTES.size > 3000) {
        let n = FALLBACK_ROUTES.size - 3000;
        for (const k of FALLBACK_ROUTES.keys()) {
            if (n-- <= 0) break;
            FALLBACK_ROUTES.delete(k);
        }
    }
}

async function playFallback(flag, id, server) {
    const route = FALLBACK_ROUTES.get(fallbackRouteKey(flag, id));
    if (!route) return null;
    const base = localApiBase(server) + `/spider/${route.source}/3`;
    try {
        return await postJson(`${base}/play`, { flag: route.flag, id: route.id }, 30000);
    } catch (e) {
        return { parse: 0, url: [], error: `备用线路播放失败：${e?.message || e}` };
    }
}

async function fallbackPlayLines(name, server) {
    const key = normalizeFallbackTitle(name);
    if (!key) return null;
    const cached = FALLBACK_CACHE.get(key);
    if (cached && Date.now() - cached.at < FALLBACK_TTL) {
        if (cached.value) rememberFallbackRoutes(cached.value.source, cached.value.lines, cached.value.urls);
        return cached.value;
    }

    const queries = [];
    const push = (s) => {
        const q = String(s == null ? '' : s).trim();
        if (q.length >= 2 && !queries.includes(q)) queries.push(q);
    };
    push(name);
    push(String(name || '').split(/[（(]/)[0]);
    push(String(name || '').replace(/\s+[A-Za-z][\s\S]*$/, ''));
    push(String(name || '').split(/[\s:：]/)[0]);

    let value = null;
    for (const source of FALLBACK_SOURCES) {
        const base = localApiBase(server) + `/spider/${source}/3`;
        for (const wd of queries) {
            try {
                const search = await postJson(`${base}/search`, { wd, page: 1 }, 10000);
                const hits = Array.isArray(search?.list) ? search.list : [];
                for (const hit of hits.slice(0, 3)) {
                    if (!fallbackTitleMatch(name, hit?.vod_name)) continue;
                    try {
                        const detailData = await postJson(`${base}/detail`, { id: hit.vod_id }, 18000);
                        const v = (detailData?.list || [])[0];
                        const froms = String(v?.vod_play_from || '').split('$$$').filter(Boolean);
                        const urls = String(v?.vod_play_url || '').split('$$$');
                        const lines = [];
                        const playUrls = [];
                        froms.forEach((f, i) => {
                            if (!f || /磁力|magnet|提示/i.test(f)) return;
                            const u = String(urls[i] || '').trim();
                            if (!u || /未找到播放线路/.test(u)) return;
                            lines.push(f);
                            playUrls.push(u);
                        });
                        if (lines.length) {
                            value = { lines, urls: playUrls, source, label: SOURCE_LABEL[source] || source };
                            rememberFallbackRoutes(source, lines, playUrls);
                            break;
                        }
                    } catch (_) { /* 单条详情失败继续下一条 */ }
                }
            } catch (_) { /* 搜索失败继续下一个查询 */ }
            if (value) break;
        }
        if (value) break;
    }
    FALLBACK_CACHE.set(key, { value, at: Date.now() });
    return value;
}

/** 列表页条目 */
function parseList(html) {
    const out = [];
    const seen = new Set();
    const re = /<a class="stui-vodlist__thumb[^"]*"[^>]*href="([^"]*)"(?:\s+title="([^"]*)")?[^>]*data-original="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        const path = (m[1].match(/\/detail\/(\d+)\.html/) || [])[1] || '';
        if (!path || seen.has(path)) continue;
        seen.add(path);
        let name = m[2] || '';
        if (!name) name = (m[4].match(/title="([^"]*)"/) || [])[1] || '';
        const remarks = (m[4].match(/pic-text[^>]*>([^<]*)</) || [])[1] || '';
        const tag = (m[4].match(/pic-tag-top[^>]*>([^<]*)</) || [])[1] || '';
        out.push({
            vod_id: Buffer.from(path, 'utf8').toString('base64'),
            vod_name: clean(name),
            vod_pic: m[3],
            vod_remarks: clean(remarks + (tag && tag !== '0.0' ? '/' + tag : '')),
        });
    }
    return out;
}

/** 详情页：在线播放面板 + 元信息 + 网盘 */
function parseDetail(html) {
    const title = ((html.match(/<h1 class="title"[^>]*>([^<]*)<\/h1>/) || [])[1]
        || (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '')
        .replace(/\s*[-–—]\s*LIBVIO.*$/i, '').trim();
    const pic = (html.match(/vod-poster__wrap[\s\S]*?(?:data-original|src)="([^"]*)"/) || [])[1] || '';
    const year = (html.match(/meta-item[^>]*>(\d{4})</) || [])[1] || '';
    const intro = ((html.match(/detail-content[^>]*>([\s\S]*?)<\/span>/) || [])[1] || '')
        .replace(/<[^>]+>/g, '').trim();

    let actor = '', director = '', area = '';
    for (const m of html.matchAll(/<span class="meta-item"[^>]*>([^<]*)<\/span>/g)) {
        const t = clean(m[1]);
        if (t.startsWith('主演：')) actor = t.slice(3).trim();
        else if (t.startsWith('导演：')) director = t.slice(3).trim();
        else if (/^(中国大陆|中国香港|中国台湾|美国|日本|韩国|英国|法国|泰国|其他)$/.test(t)) area = t;
    }

    // 在线播放列表：div.playlist-panel（排除网盘面板）里的 ul > a[href^="/w/"]
    const online = [];
    const panelRe = /<div class="playlist-panel[^"]*"[^>]*>([\s\S]*?)(?=<div class="playlist-panel|<div class="[^"]*netdisk|<\/section>)/g;
    let pm;
    while ((pm = panelRe.exec(html)) !== null) {
        const scope = pm[1];
        if (/netdisk/i.test(scope)) continue;
        const head = clean((scope.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || '').replace(/<[^>]+>/g, '');
        const eps = [];
        for (const a of scope.matchAll(/<a[^>]*href="(\/w\/[^"]+\.html)"[^>]*>([\s\S]*?)<\/a>/g)) {
            const path = a[1], name = clean(a[2].replace(/<[^>]+>/g, ''));
            if (!name) continue;
            eps.push(`${name.replace(/[$#]/g, '_')}$${LIBVIO_PREFIX}${b64url(path)}`);
        }
        if (eps.length) online.push({ name: head || 'LIBVIO', url: eps.join('#') });
    }

    // 网盘链接（兜底）：class 可能是 "netdisk-cta js-netdisk-link" 等多类名
    const disks = [];
    for (const m of html.matchAll(/<a[^>]*class="[^"]*(?:netdisk-item|js-netdisk-link)[^"]*"[^>]*href="([^"]+)"[^>]*>/g)) {
        const u = m[1].split('||')[0].trim();
        if (u.includes('pan.')) disks.push(u);
    }
    return { title, pic, year, intro, actor, director, area, online, disks };
}

/**
 * 筛选表（对齐牛二猫源 2026-12-19 立播版 fQt()）。
 *
 * 旧实现从分类页 HTML 动态解析 screenbox，站点有 PoW 盾时经常抓不到 → home.filters 为空、
 * 客户端筛选面板出不来。改成硬编码 4 组（area/year/lang/by），与牛二一致，稳定可靠。
 * 站点 show URL 13 段：/show/{tid}-{area}-{by}-{class}-{lang}-{letter}---{page}---{year}.html
 */
const F = (key, name, pairs) => ({key, name, value: pairs.map(([n, v]) => ({n, v}))});
function buildFilters() {
    const area = F('area', '地区', [
        ['全部', ''], ['中国大陆', '中国大陆'], ['中国香港', '中国香港'], ['中国台湾', '中国台湾'],
        ['美国', '美国'], ['日本', '日本'], ['韩国', '韩国'], ['英国', '英国'], ['法国', '法国'],
        ['泰国', '泰国'], ['其他', '其他'],
    ]);
    const year = F('year', '年份', [
        ['全部', ''], ...Array.from({length: 12}, (_, i) => { const y = String(2026 - i); return [y, y]; }),
    ]);
    const lang = F('lang', '语言', [
        ['全部', ''], ['国语', '国语'], ['英语', '英语'], ['粤语', '粤语'], ['日语', '日语'], ['韩语', '韩语'],
    ]);
    const by = F('by', '排序', [['默认', ''], ['时间', 'time'], ['人气', 'hits'], ['评分', 'score']]);
    const one = [area, year, lang, by];
    return Object.fromEntries(CLASSES.map((c) => [c.type_id, one.map((f) => ({...f, value: [...f.value]}))]));
}

async function loadFilters() {
    if (!state.filters) state.filters = buildFilters();
    return state.filters;
}

async function init() {
    await ensureBase();
    return {};
}

async function home() {
    if (!state.verified) await ensureBase();
    const filters = await loadFilters();
    return { class: CLASSES, filters };
}

async function category(inReq) {
    const typeId = inReq.body?.id;
    let page = parseInt(inReq.body?.page, 10) || 1;
    const filters = inReq.body?.filters || {};
    const area = filters.area || '';
    const by = filters.by || '';
    const cls = filters.class || '';
    const lang = filters.lang || '';
    const letter = filters.letter || '';
    const year = filters.year || '';
    const hasFilter = [area, by, cls, lang, letter, year].some(Boolean);
    let url;
    if (!hasFilter && !filters.__forceShow) {
        // 无筛选时首页走 /type/{tid}.html（站点原生分类页，分页 /type/{tid}-{page}.html）
        url = page <= 1 ? `${state.base}/type/${typeId}.html` : `${state.base}/type/${typeId}-${page}.html`;
    } else {
        // 牛二 show 格式：/show/{tid}-{area}-{by}-{class}-{lang}-{letter}---{page}---{year}.html
        // 段位：0=tid 1=area 2=by 3=class 4=lang 5=letter 8=page 11=year
        const parts = [String(typeId), area, by, cls, lang, letter, '', '', String(page), '', '', year];
        url = `${state.base}/show/${parts.map((p) => (p ? encodeURIComponent(p) : '')).join('-')}.html`;
    }
    const html = await fetchHtml(url);
    if (!html) return { page, pagecount: page, limit: 0, total: 0, list: [] };
    const list = mapPosters(inReq, parseList(html));
    let pages = 1;
    const tail = html.match(/-(\d+)\.html"[^>]*>\s*尾页/);
    if (tail) pages = parseInt(tail[1], 10);
    return { list, page, pagecount: pages, limit: list.length, total: pages * list.length };
}

async function detail(inReq) {
    const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id;
    if (!raw) return { list: [] };
    let path = '';
    try { path = Buffer.from(String(raw), 'base64').toString('utf8'); } catch (e) { return { list: [] }; }
    if (!/^\d+$/.test(path)) return { list: [] };
    const html = await fetchHtml(`${state.base}/detail/${path}.html`);
    if (!html) return { list: [] };
    const d = parseDetail(html);
    const vod = {
        vod_id: raw,
        vod_name: d.title || 'LIBVIO',
        vod_pic: posterUrl(inReq, d.pic),
        vod_year: d.year,
        vod_actor: d.actor,
        vod_director: d.director,
        vod_area: d.area,
        vod_content: d.intro,
    };

    const froms = [], lines = [];
    // 1) 在线播放线路（牛二本次修复重点）
    for (const ep of d.online) { froms.push(ep.name); lines.push(ep.url); }
    // 2) 网盘线路（保留）
    const enabled = getPanInfos().map((p) => p.key);
    const disks = d.disks.filter((x) => {
        const info = getPanInfos().find((p) => p.validator?.(x));
        return info && enabled.includes(info.key);
    });
    if (disks.length) {
        const r = await panDetail(disks, inReq);
        if (r) { froms.push(r.froms); lines.push(r.urls); }
    }

    if (!froms.length) {
        // 立播部分条目既没有在线播放列表也没有网盘分享。旧代码下发「提示 / 未找到播放线路$无」，
        // 客户端会把它当成一条可播线路显示，点了必然失败。这里按片名从片库/天天4K借线路。
        try {
            const fb = await fallbackPlayLines(vod.vod_name, inReq.server);
            if (fb) {
                froms.push(...fb.lines);
                lines.push(...fb.urls);
                vod.vod_remarks = clean((vod.vod_remarks ? vod.vod_remarks + ' · ' : '') + '备用播放线路来自' + (fb.label || fb.source));
            }
        } catch (e) {
            console.warn('[libvio] 备用线路补位失败:', e?.message || e);
        }
    }
    if (!froms.length) {
        // 真的没有可播线路时不下发假线路，避免客户端显示一个永远点不开的「播放接口」
        return { list: [vod] };
    }
    vod.vod_play_from = froms.join('$$$');
    vod.vod_play_url = lines.join('$$$');
    return { list: [vod] };
}

/** 在线播放：libvio:<base64url(/w/路径)> → player_aaaa.url */
async function playOnline(id) {
    const path = b64urlDecode(id.slice(LIBVIO_PREFIX.length));
    if (!/^\/w\/[\w-]+\.html$/.test(path)) throw new Error('LIBVIO 播放参数无效');
    const url = abs(path);
    const html = await fetchHtml(url);
    if (!html) throw new Error('LIBVIO 播放页获取失败');
    const m = html.match(/var\s+player_aaaa\s*=\s*(\{[\s\S]*?\})\s*<\/script>/);
    if (!m) {
        // 站点服务端鉴权门（lv-gate-stage NEED_LOGIN）：未登录时不下发 player_aaaa，
        // 与其抛 500 让客户端 loading failed，不如给明确提示引导切线路。
        if (/data-lv-gate-code="NEED_LOGIN"|请先登录|需登录后观看/.test(html)) {
            return { parse: 0, url: '', msg: '当前线路需登录后观看，请切换其他线路' };
        }
        throw new Error('LIBVIO 播放参数获取失败');
    }
    let data;
    try { data = JSON.parse(m[1]); } catch (e) { throw new Error('LIBVIO 播放参数解析失败'); }
    const target = clean(data.url || '').replace(/\\\//g, '/');
    if (!/^https?:\/\//i.test(target)) throw new Error(`LIBVIO 播放线路不可用：${clean(data.msg || data.message || '')}`);
    return {
        parse: 0, url: target,
        header: { 'User-Agent': UA, Referer: state.base + '/' },
    };
}

async function play(inReq) {
    const id = String(inReq.body?.id || '');
    const flag = String(inReq.body?.flag || '');
    const fb = await playFallback(flag, id, inReq.server);
    if (fb) return fb;
    if (id.startsWith(LIBVIO_PREFIX)) return playOnline(id);
    return panPlay(inReq);
}

async function search(inReq) {
    const wd = inReq.body?.wd || '';
    if (!wd) return { list: [] };
    const html = await fetchHtml(`${state.base}/search/-------------.html?wd=${encodeURIComponent(wd)}`);
    return { list: html ? mapPosters(inReq, parseList(html)) : [] };
}

export default {
    meta: { key: 'libvio', name: 'LIBVIO', type: 3 },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.get('/poster', posterHandler);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
