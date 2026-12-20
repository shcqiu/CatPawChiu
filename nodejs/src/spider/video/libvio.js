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

/** 分类页筛选表（首页抓一次缓存） */
function parseFilters(html) {
    const at = html.indexOf('id="screenbox"');
    if (at < 0) return null;
    const scope = html.slice(at, at + 8000);
    const keys = { '按剧情': 'class', '按地区': 'area', '按年份': 'year' };
    const out = [];
    for (const u of scope.matchAll(/<ul[^>]*>([\s\S]*?)<\/ul>/g)) {
        const block = u[1];
        const label = (block.match(/<span>(.*?)<\/span>/) || [])[1];
        const name = label ? label.replace(/[：:]$/, '').trim() : '';
        const key = keys[name];
        if (!key) continue;
        const values = [];
        for (const a of block.matchAll(/<a(?![^>]*class="hide")[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
            const href = a[1], text = a[2].replace(/<[^>]+>/g, '').trim();
            const parts = href.replace('.html', '').split('/show/').pop().split('-');
            if (parts.length < 12) continue;
            const value = key === 'class' ? decodeURIComponent(parts[3] || '')
                : key === 'area' ? decodeURIComponent(parts[1] || '')
                    : key === 'year' ? decodeURIComponent(parts[11] || '') : '';
            if (value) values.push({ n: text, v: value });
        }
        if (values.length) out.push({ key, name: name.replace(/^按/, ''), value: values });
    }
    return out.length ? out : null;
}

async function loadFilters() {
    if (state.filters) return state.filters;
    const acc = {};
    for (const c of CLASSES) {
        try {
            const html = await fetchHtml(`${state.base}/type/${c.type_id}.html`);
            const f = html ? parseFilters(html) : null;
            if (f) acc[c.type_id] = f;
        } catch (e) { /* 单类失败不影响其它 */ }
    }
    state.filters = Object.keys(acc).length ? acc : {};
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
    const cls = filters.class || '';
    const year = filters.year || '';
    let url;
    if (!area && !cls && !year) {
        url = page <= 1 ? `${state.base}/type/${typeId}.html` : `${state.base}/type/${typeId}-${page}.html`;
    } else {
        const parts = [String(typeId), area, '', cls, '', '', '', '', '', '', '', year];
        let path = parts.map((p) => (p ? encodeURIComponent(p) : '')).join('-');
        if (page > 1) path += `-${page}`;
        url = `${state.base}/show/${path}.html`;
    }
    const html = await fetchHtml(url);
    if (!html) return { page, pagecount: page, limit: 0, total: 0, list: [] };
    const list = parseList(html);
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
        vod_pic: d.pic,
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
        vod.vod_play_from = '提示';
        vod.vod_play_url = '未找到播放线路$无';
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
    if (!m) throw new Error('LIBVIO 播放参数获取失败');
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
    if (id.startsWith(LIBVIO_PREFIX)) return playOnline(id);
    return panPlay(inReq);
}

async function search(inReq) {
    const wd = inReq.body?.wd || '';
    if (!wd) return { list: [] };
    const html = await fetchHtml(`${state.base}/search/-------------.html?wd=${encodeURIComponent(wd)}`);
    return { list: html ? parseList(html) : [] };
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
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
