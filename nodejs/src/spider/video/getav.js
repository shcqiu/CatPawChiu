/**
 * GetAV（getav.co）—— SSR（Next.js RSC）站点解析。
 *
 * 站点特征：
 *  - 首页/分类/搜索/详情/演员/题材/片商/系列/番号/导演都是服务端渲染的 HTML。
 *  - Cloudflare 五秒盾：必须带完整浏览器头才能拿到 200；curl 默认头 403。
 *  - 每页 RSC 数据 self.__next_f 里有 "initialData":{"movies":[...],"total":..,"totalPages":..}，
 *    每部影片带 id/title/localImg/date/durationFormatted/views/stars/genres/subtitleLanguages 等完整字段，
 *    比 HTML 卡片（多数是懒加载占位无 img） richer 且可靠 → 列表统一从 RSC 提取。
 *  - 详情页 RSC 里 videoSources 数组给出 8 条清晰度直链（static.worldstatic.com/.../index.txt?t=&e=），
 *    标准 AES-128 HLS、CDN 可直连且 URL 自带长期签名（e≈2028），play 直接下发直链交客户端解。
 *
 * 2026-12-19 建立；同日补全分类/筛选/索引维度/元数据。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import {spawn, spawnSync} from 'child_process';
import {load} from 'cheerio';
import req from '../../util/req.js';
import {TIMEOUT_LONG} from '../../util/timeouts.js';

const ORIGIN = 'https://getav.co';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip, deflate',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Upgrade-Insecure-Requests': '1',
};
const PLAY_HEADER = {'User-Agent': UA, 'Referer': ORIGIN + '/'};

// 主分类。id 用路径片段；筛选参数 sort/source/type 见 FILTERS。
const CLASSES = [
    {type_id: 'latest', type_name: '最新'},
    {type_id: 'hot', type_name: '热门'},
    {type_id: 'censored', type_name: '有码'},
    {type_id: 'uncensored', type_name: '无码'},
    {type_id: 'aicode', type_name: 'AI去码'},
    {type_id: 'subtitle', type_name: '字幕'},
    {type_id: '4k', type_name: '4K'},
    {type_id: 'videos', type_name: '全部影片'},
];
// 索引维度：作为二级分类，进入后是该维度的影片合集（如 /zh/genres/1 = 巨乳题材影片）
const INDEX_CLASSES = [
    {type_id: 'stars', type_name: '演员'},
    {type_id: 'genres', type_name: '题材'},
    {type_id: 'studios', type_name: '片商'},
    {type_id: 'series', type_name: '系列'},
    {type_id: 'codes', type_name: '番号'},
    {type_id: 'directors', type_name: '导演'},
];
const ALL_CLASSES = [
    ...CLASSES,
    ...INDEX_CLASSES.map((c) => ({type_id: `idx_${c.type_id}`, type_name: c.type_name})),
];

const FILTERS = {
    latest: [
        {key: 'sort', name: '排序', value: [
            {n: '上传日期', v: 'uploadDate'}, {n: '最多播放', v: 'views'}, {n: '最新收录', v: 'createdAt'},
        ]},
    ],
    hot: [
        {key: 'sort', name: '排序', value: [
            {n: '默认', v: ''}, {n: '最多播放', v: 'views'}, {n: '上传日期', v: 'uploadDate'},
        ]},
    ],
    censored: [
        {key: 'source', name: '来源', value: [
            {n: '全部', v: ''}, {n: 'UC', v: 'uc'}, {n: '原始', v: 'raw'},
        ]},
        {key: 'sort', name: '排序', value: [
            {n: '最新', v: 'latest'}, {n: '最多播放', v: 'views'}, {n: '上传日期', v: 'uploadDate'},
        ]},
    ],
    uncensored: [
        {key: 'sort', name: '排序', value: [
            {n: '默认', v: ''}, {n: '最多播放', v: 'views'}, {n: '上传日期', v: 'uploadDate'},
        ]},
    ],
    aicode: [
        {key: 'sort', name: '排序', value: [
            {n: '最新', v: 'latest'}, {n: '最多播放', v: 'views'}, {n: '上传日期', v: 'uploadDate'},
        ]},
    ],
    subtitle: [
        {key: 'type', name: '字幕', value: [
            {n: '全部', v: ''}, {n: '精炼', v: 'refined'}, {n: '原盘', v: 'raw'},
        ]},
        {key: 'sort', name: '排序', value: [
            {n: '默认', v: ''}, {n: '最多播放', v: 'views'}, {n: '上传日期', v: 'uploadDate'},
        ]},
    ],
    '4k': [
        {key: 'sort', name: '排序', value: [
            {n: '默认', v: ''}, {n: '最多播放', v: 'views'}, {n: '上传日期', v: 'uploadDate'},
        ]},
    ],
    videos: [
        {key: 'sort', name: '排序', value: [
            {n: '上传日期', v: 'uploadDate'}, {n: '最多播放', v: 'views'}, {n: '最新收录', v: 'createdAt'},
        ]},
    ],
};
// 索引维度统一为二级入口（卡片列表 → 详情作品选集），筛选条不再放长列表
for (const c of INDEX_CLASSES) {
    FILTERS[`idx_${c.type_id}`] = [];
}

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const toPage = (v) => Math.max(1, Number.parseInt(v, 10) || 1);

/**
 * RSC 数据解码：把 self.__next_f.push([1,"..."]) 各块按 JS 字符串字面量正确还原后拼接。
 * 旧写法全局替换 \" → " 会把标题里的转义引号（如 \\\"）破坏导致 JSON.parse 失败（系列索引曾整页 0 条）。
 */
function unescapeRsc(html) {
    const s = String(html || '');
    if (s.indexOf('self.__next_f.push') >= 0) {
        const out = [];
        const re = /self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g;
        let m;
        while ((m = re.exec(s))) {
            try { out.push(JSON.parse(m[1])); } catch { /* 跳过损坏块 */ }
        }
        const joined = out.join('');
        if (joined) return joined;
    }
    return s.replace(/\\\//g, '/').replace(/\\u0026/g, '&').replace(/\\"/g, '"');
}

/** 从 RSC 反转义文本里按 marker 抽取完整 JSON 对象/数组（括号配对） */
function extractJson(html, marker, open = '{', close = '}') {
    const unesc = unescapeRsc(html);
    const at = unesc.indexOf(marker);
    if (at < 0) return null;
    const rel = marker.lastIndexOf(open);
    const start = at + (rel >= 0 ? rel : 0);
    if (unesc[start] !== open) return null;
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = start; i < unesc.length; i++) {
        const c = unesc[i];
        if (inStr) {
            if (esc) { esc = false; continue; }
            if (c === '\\') { esc = true; continue; }
            if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') { inStr = true; continue; }
        if (c === open) depth++;
        else if (c === close) { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return null;
    try { return JSON.parse(unesc.slice(start, end)); } catch { return null; }
}
function extractJsonObject(html, marker) {
    return extractJson(html, marker, '{', '}');
}

/**
 * 封面统一转成 jpg 大图（HTML 卡片里的 .avif 缩略图客户端解不了）。
 * RSC 的 localImg 本身已是 jpg，此函数只作为 HTML img 的兜底。
 */
function picUrl(src) {
    let s = String(src || '').trim();
    if (!s) return '';
    s = s.replace(/\/images\/cover\/thumb\/(.+?)_thumb\.(?:avif|webp|jpe?g)(?:\?.*)?$/i, '/images/cover/$1.jpg');
    s = s.replace(/\.avif(?:\?.*)?$/i, '.jpg');
    return s;
}
const absUrl = (u) => {
    const s = String(u || '').trim();
    if (!s) return '';
    return /^https?:\/\//i.test(s) ? s : new URL(s, ORIGIN).href;
};
const slugOf = (href) => {
    const s = String(href || '').trim().replace(/^idx_/, '');
    return s.match(/\/zh\/videos\/([^/?#]+)/)?.[1]
        || (/^[a-z0-9-]+$/i.test(s) ? s : '')
        || '';
};

async function fetchHtml(path) {
    const res = await req.get(ORIGIN + path, {
        headers: HEADERS,
        timeout: TIMEOUT_LONG,
        validateStatus: () => true,
        responseType: 'text',
        proxy: false,
    });
    if (res.status === 403) throw new Error('GetAV：被 Cloudflare 拦截（HTTP 403），请稍后重试');
    if (res.status !== 200) throw new Error(`GetAV：页面请求失败（HTTP ${res.status}）`);
    return String(res.data || '');
}

/** RSC 数据里每张卡片都有 {"id":"CJOD-553","title":"...","localImg":"/images/cover/...jpg"} */
function rscImageMap(html) {
    const unesc = unescapeRsc(html);
    const map = new Map();
    const re = /"id":"([A-Za-z0-9-]+)","title":"[^"]*","(?:img":[^,]*,")?localImg":"([^"]+)"/g;
    let m;
    while ((m = re.exec(unesc))) {
        const id = m[1].toLowerCase();
        if (m[2]) map.set(id, absUrl(m[2]));
    }
    return map;
}

/** durationFormatted "05:37:36.000" → "05:37:36"；也给 view 数加万 */
function fmtMovie(m) {
    const id = String(m.id || '').toLowerCase();
    const stars = (Array.isArray(m.stars) ? m.stars : []).map((x) => clean(typeof x === 'string' ? x : x?.name)).filter(Boolean);
    const genres = (Array.isArray(m.genres) ? m.genres : []).map((x) => clean(typeof x === 'string' ? x : x?.name)).filter(Boolean);
    const subs = (Array.isArray(m.subtitleLanguages) ? m.subtitleLanguages : []).map((x) => clean(typeof x === 'string' ? x : x?.name)).filter(Boolean);
    const dur = clean(m.durationFormatted).replace(/\.\d+$/, '');
    const views = Number(m.views) || 0;
    const remarkParts = [
        dur,
        subs.length ? (subs.includes('zh') || subs.some((s) => /zh|cn|chi|中/i.test(s)) ? '中字' : subs.join('/')) : '',
        views >= 10000 ? `${(views / 10000).toFixed(1)}万次` : (views ? `${views}次` : ''),
    ].filter(Boolean);
    return {
        vod_id: id,
        vod_name: clean(m.title) || id.toUpperCase(),
        vod_pic: absUrl(m.localImg || m.img),
        vod_remarks: remarkParts.join(' · ') || id.toUpperCase(),
        vod_actor: stars.slice(0, 4).join('、'),
        type_name: genres.slice(0, 3).join('、'),
        vod_year: clean(m.date).slice(0, 4),
        vod_tag: genres.slice(0, 3).join('、'),
    };
}

/** HTML 卡片兜底（RSC 没数据才用） */
function parseListHtml(html) {
    const $ = load(html);
    const imgMap = rscImageMap(html);
    const seen = new Set();
    const list = [];
    $('a[href^="/zh/videos/"]').each((_, el) => {
        const slug = slugOf($(el).attr('href'));
        if (!slug || seen.has(slug)) return;
        seen.add(slug);
        const img = $(el).find('img').first();
        let name = clean(img.attr('alt'));
        if (!name) name = clean($(el).find('h3').attr('title')) || clean($(el).text()) || slug.toUpperCase();
        const pic = imgMap.get(slug.toLowerCase()) || picUrl(img.attr('src'));
        const badge = clean($(el).find('[aria-label]').first().attr('aria-label'));
        list.push({vod_id: slug, vod_name: name, vod_pic: pic, vod_remarks: badge || slug.toUpperCase()});
    });
    return list;
}

/** 列表页：优先 RSC initialData（含完整元数据 + 真分页），兜底 HTML 卡片 */
function mapPage(html, page) {
    const data = extractJsonObject(html, '"initialData":{');
    if (data && Array.isArray(data.movies) && data.movies.length) {
        const list = data.movies.map(fmtMovie);
        const limit = Number(data.limit) || list.length || 40;
        const total = Number(data.total) || list.length;
        const pagecount = Number(data.totalPages) || Math.max(page, Math.ceil(total / limit));
        return {page: Number(data.page) || page, pagecount, limit, total, list};
    }
    const list = parseListHtml(html);
    let max = page;
    for (const m of html.matchAll(/[?&]page=(\d+)/g)) max = Math.max(max, Number.parseInt(m[1], 10) || 1);
    if (max <= page && list.length >= 40) max = page + 1;
    return {page, pagecount: max, limit: list.length, total: list.length, list};
}

/** 详情页 RSC 电影对象（取 durationFormatted 附近的完整对象） */
function parseDetailMovie(html) {
    const unesc = unescapeRsc(html);
    const at = unesc.indexOf('"durationFormatted":');
    if (at < 0) return {};
    const start = unesc.lastIndexOf('{', at);
    if (start < 0) return {};
    let depth = 0, end = -1, inStr = false, esc = false;
    for (let i = start; i < unesc.length; i++) {
        const c = unesc[i];
        if (inStr) {
            if (esc) { esc = false; continue; }
            if (c === '\\') { esc = true; continue; }
            if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') { inStr = true; continue; }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
    }
    if (end < 0) return {};
    try { return JSON.parse(unesc.slice(start, end)); } catch { return {}; }
}

/** JSON-LD 元数据（兜底） */
function parseLd(html) {
    const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    if (!m) return {};
    try { return JSON.parse(m[1]); } catch { return {}; }
}

/** RSC 数据取 videoSources */
function parseSources(html) {
    const unesc = unescapeRsc(html);
    const at = unesc.indexOf('"videoSources":');
    if (at < 0) return [];
    const seg = unesc.slice(at, at + 50000);
    const out = [];
    const re = /"type":"([^"]+)","url":"(https:\/\/static\.worldstatic\.com\/[^"]+)"/g;
    let m;
    while ((m = re.exec(seg))) out.push({type: m[1], url: m[2]});
    return out;
}

const TYPE_LABEL = {
    'raw_1080p': '原版1080P', 'raw_720p': '原版720P', 'raw_480p': '原版480P', 'raw_240p': '原版240P',
    'uc-u_1080p': '中字1080P', 'uc-u_720p': '中字720P', 'uc-u_480p': '中字480P', 'uc-u_240p': '中字240P',
};
function sourceLabel(type) {
    return TYPE_LABEL[type] || String(type || '线路').replace(/[_-]/g, ' ').toUpperCase();
}
function durationText(iso) {
    const m = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return '';
    const h = Number(m[1] || 0), mi = Number(m[2] || 0), s = Number(m[3] || 0);
    return [h ? `${h}小时` : '', mi ? `${mi}分` : '', s ? `${s}秒` : ''].filter(Boolean).join('');
}

// 选集点播时的清晰度直链缓存（30min）与默认挑选顺序：1080P 优先，同清晰度优先中字
const sourcesCache = new Map();
async function videoSourcesOf(slug) {
    const hit = sourcesCache.get(slug);
    if (hit && hit.at > Date.now() - 1800000) return hit.sources;
    const html = await fetchHtml(`/zh/videos/${encodeURIComponent(slug)}`);
    const sources = parseSources(html);
    if (sources.length) sourcesCache.set(slug, {at: Date.now(), sources});
    return sources;
}
const BEST_SOURCE_ORDER = ['uc-u_1080p', 'raw_1080p', 'uc-u_720p', 'raw_720p', 'uc-u_480p', 'raw_480p', 'uc-u_240p', 'raw_240p'];
function pickBestSource(sources) {
    for (const type of BEST_SOURCE_ORDER) {
        const hit = sources.find((s) => s.type === type && /^https:\/\/static\.worldstatic\.com\/.+\.txt/i.test(s.url));
        if (hit) return hit;
    }
    return sources.find((s) => /^https:\/\/static\.worldstatic\.com\/.+\.txt/i.test(s.url)) || sources[0];
}

/* ---------- 演员头像代理：站内 AVIF → JPEG ---------- */
// 演员 `avatar` 多数在 c0.jdbstatic.com（Cloudflare 403），站内 `localAvatar` 是 AVIF（客户端解不了）。
// 这里通过本机 /pic 拉站内 AVIF 转 JPEG 下发，磁盘缓存到临时目录（同一头像只转一次）。
const IMG_HEADERS = {
    'User-Agent': UA,
    'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
    'Referer': ORIGIN + '/',
};
const AVATAR_DIR = path.join(os.tmpdir(), 'catpaw-getav-avatars');
const avatarMem = new Map();
const avatarPending = new Map();
const avatarQueue = [];
let avatarActive = 0;
let ffmpegBin;

function findFfmpeg() {
    if (ffmpegBin !== undefined) return ffmpegBin;
    const cands = [process.env.FFMPEG_PATH, 'ffmpeg'];
    if (process.platform === 'win32') {
        cands.push(
            'D:/Program Files/N_m3u8DL-RE/ffmpeg/bin/ffmpeg.exe',
            'D:/Program Files/Yaoplayer/ffmpeg.exe',
            'C:/ffmpeg/bin/ffmpeg.exe',
        );
    }
    ffmpegBin = null;
    for (const c of cands) {
        if (!c) continue;
        try {
            const r = spawnSync(c, ['-hide_banner', '-version'], {timeout: 4000, stdio: 'ignore', windowsHide: true});
            if (r.status === 0) { ffmpegBin = c; break; }
        } catch { /* 尝试下一个 */ }
    }
    return ffmpegBin;
}

function avifToJpeg(buf) {
    const bin = findFfmpeg();
    if (!bin) return Promise.reject(new Error('未找到 ffmpeg'));
    return new Promise((resolve, reject) => {
        const ff = spawn(bin, [
            '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
            '-vf', 'scale=240:-2', '-q:v', '4',
            '-f', 'image2pipe', '-vcodec', 'mjpeg', 'pipe:1',
        ], {windowsHide: true});
        const chunks = [];
        let err = '';
        let done = false;
        const finish = (fn, val) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            fn(val);
        };
        const timer = setTimeout(() => {
            try { ff.kill('SIGKILL'); } catch { /* 忽略 */ }
            finish(reject, new Error('ffmpeg 超时'));
        }, 8000);
        ff.stdout.on('data', (c) => chunks.push(c));
        ff.stderr.on('data', (c) => { if (err.length < 400) err += c; });
        ff.on('error', (e) => finish(reject, e));
        ff.on('close', (code) => {
            const out = Buffer.concat(chunks);
            if (code === 0 && out.length > 100 && out[0] === 0xFF && out[1] === 0xD8) finish(resolve, out);
            else finish(reject, new Error('ffmpeg 转换失败 code=' + code + ' ' + err.slice(0, 120)));
        });
        ff.stdin.on('error', () => { /* 忽略 EPIPE */ });
        ff.stdin.end(buf);
    });
}

function isAllowedImgUrl(url) {
    try {
        const u = new URL(url);
        if (u.protocol !== 'https:') return false;
        if (!/^(?:getav\.co|www\.getav\.co|static\.worldstatic\.com)$/i.test(u.hostname)) return false;
        return /^\/images\/[a-z0-9_/-]+\.(?:avif|webp|jpe?g)$/i.test(u.pathname);
    } catch {
        return false;
    }
}

/** 客户端与服务同机（app.log 打 127.0.0.1:9988），优先本机回环地址 */
function localBase(server) {
    try {
        const addr = server?.server?.address?.() || server?.address?.();
        if (addr?.port) return `http://127.0.0.1:${addr.port}`;
        return '';
    } catch {
        return '';
    }
}

/** 站内 AVIF 图片改为本机 /pic 转换代理，其它 jpg 原样返回 */
function proxyPicUrl(server, url) {
    const u = String(url || '');
    if (!u || !/\.avif(?:\?|$)/i.test(u) || !isAllowedImgUrl(u)) return u;
    const base = localBase(server);
    if (!base) return u;
    const prefix = String(server?.prefix || '');
    return `${base}${prefix}/pic?url=${encodeURIComponent(u)}`;
}

async function fetchAvatarJpeg(url) {
    const res = await req.get(url, {
        headers: IMG_HEADERS,
        responseType: 'arraybuffer',
        timeout: TIMEOUT_LONG,
        validateStatus: () => true,
        proxy: false,
    });
    if (res.status !== 200) throw new Error('HTTP ' + res.status);
    let buf = Buffer.from(res.data || []);
    if (!(buf.length > 2 && buf[0] === 0xFF && buf[1] === 0xD8)) {
        const head = buf.slice(0, 32).toString('latin1');
        if (!/avif|ftyp|webp/i.test(head) && !/image/i.test(String(res.headers['content-type'] || ''))) {
            throw new Error('不是图片');
        }
        buf = await avifToJpeg(buf);
    }
    return buf;
}

function pumpAvatars() {
    while (avatarActive < 6 && avatarQueue.length) {
        const job = avatarQueue.shift();
        avatarActive++;
        (async () => {
            try {
                const cacheKey = crypto.createHash('sha1').update(job.url).digest('hex');
                const file = path.join(AVATAR_DIR, cacheKey + '.jpg');
                let out = null;
                try {
                    const cached = await fs.promises.readFile(file);
                    if (cached.length > 100 && cached[0] === 0xFF && cached[1] === 0xD8) out = cached;
                } catch { /* 未缓存 */ }
                if (!out) {
                    out = await fetchAvatarJpeg(job.url);
                    fs.promises.mkdir(AVATAR_DIR, {recursive: true})
                        .then(() => fs.promises.writeFile(file, out))
                        .catch(() => {});
                }
                if (avatarMem.size > 800) avatarMem.delete(avatarMem.keys().next().value);
                avatarMem.set(job.url, out);
                job.resolve(out);
            } catch (e) {
                job.reject(e);
            } finally {
                avatarPending.delete(job.url);
                avatarActive--;
                pumpAvatars();
            }
        })();
    }
}

function getAvatarJpeg(url) {
    const hit = avatarMem.get(url);
    if (hit) return Promise.resolve(hit);
    if (avatarPending.has(url)) return avatarPending.get(url);
    const p = new Promise((resolve, reject) => {
        avatarQueue.push({url, resolve, reject});
        pumpAvatars();
    });
    avatarPending.set(url, p);
    return p;
}

/* ---------- 索引维度二级入口：卡片列表 ---------- */
const INDEX_KINDS = {
    stars: {label: '演员', marker: '"initialStars":['},
    genres: {label: '题材', marker: '"initialGenres":['},
    studios: {label: '片商', marker: '"initialStudios":['},
    series: {label: '系列', marker: '"initialSeries":['},
    directors: {label: '导演', marker: '"initialDirectors":['},
    codes: {label: '番号', marker: '"codes":['},
};
const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
/** 并发受限的批量执行 */
async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;
    const worker = async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } };
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
    return out;
}
/** 选集集名去掉分隔符 $ # */
const epName = (s) => clean(s).replace(/[$#]/g, ' ').trim();

function indexItems(kind, html) {
    const meta = INDEX_KINDS[kind];
    if (!meta) return [];
    const arr = extractJson(html, meta.marker, '[', ']');
    return Array.isArray(arr) ? arr : [];
}

function indexCard(kind, it) {
    const id = clean(it?.id);
    if (!id) return null;
    const name = clean(it.name || it.originalName || id) || id;
    const count = Number(it.movieCount) || 0;
    let pic = '';
    if (kind === 'stars') {
        // 站内 localAvatar 稳定可拉（AVIF，下发时走本机 /pic 转 JPEG）；外部 avatar 图床多数 403。
        // 静态 CDN（static.worldstatic.com）比源站快一个数量级，和站点 <img> 用的同一个。
        const local = clean(it.localAvatar || '');
        if (local) pic = /^https?:\/\//i.test(local) ? local : 'https://static.worldstatic.com' + local;
        else pic = absUrl(it.avatar || '');
    } else if (kind === 'studios' || kind === 'series' || kind === 'directors') {
        const mv = Array.isArray(it.recentMovies) && it.recentMovies[0] ? it.recentMovies[0] : null;
        pic = mv ? absUrl(mv.localImg || mv.img || '') : '';
    }
    return {
        vod_id: 'index:' + b64({k: kind, i: id, n: name, p: pic}),
        vod_name: name,
        vod_pic: pic,
        vod_remarks: count ? `${count} 部` : '',
        vod_tag: INDEX_KINDS[kind].label,
    };
}

// 题材/番号索引条目自身没有封面图：取该维度第一部作品的封面（缓存 6h）。
// 抓取排队（最多 12 并发、同键去重）；分类页最多等 2.5s，没赶上的继续后台抓完供下次直接用。
const idxCoverCache = new Map();
const idxCoverPending = new Map();
const idxCoverQueue = [];
let idxCoverActive = 0;
const withTimeout = (promise, ms) => Promise.race([promise, new Promise((r) => setTimeout(r, ms))]);
async function fetchIndexCover(kind, id) {
    const path = `/zh/${kind}/${encodeURIComponent(kind === 'codes' ? id.toLowerCase() : id)}?page=1`;
    const html = await fetchHtml(path);
    const data = extractJsonObject(html, '"initialData":{');
    const m = Array.isArray(data?.movies) && data.movies[0] ? data.movies[0] : null;
    return m ? absUrl(m.localImg || m.img || '') : '';
}
function pumpIndexCovers() {
    while (idxCoverActive < 12 && idxCoverQueue.length) {
        const job = idxCoverQueue.shift();
        idxCoverActive++;
        fetchIndexCover(job.kind, job.id).then((pic) => {
            if (pic) idxCoverCache.set(job.key, {at: Date.now(), pic});
            idxCoverPending.delete(job.key);
            job.resolve(pic);
        }, () => {
            idxCoverPending.delete(job.key);
            job.resolve('');
        }).finally(() => { idxCoverActive--; pumpIndexCovers(); });
    }
}
function indexCover(kind, id) {
    const key = kind + '|' + id;
    const hit = idxCoverCache.get(key);
    if (hit && hit.at > Date.now() - 21600000) return Promise.resolve(hit.pic);
    if (idxCoverPending.has(key)) return idxCoverPending.get(key);
    const p = new Promise((resolve) => {
        idxCoverQueue.push({kind, id, key, resolve});
        pumpIndexCovers();
    });
    idxCoverPending.set(key, p);
    return p;
}

// 题材索引（433 项一页返回、站点无分页）：缓存解析后的条目，本地每页 24 条
let genresIndexCache = null;
async function loadGenresIndex() {
    if (genresIndexCache && genresIndexCache.at > Date.now() - 600000) return genresIndexCache.items;
    const html = await fetchHtml('/zh/genres');
    const items = indexItems('genres', html);
    genresIndexCache = {at: Date.now(), items};
    return items;
}

function qs(params) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== '' && v != null) p.set(k, String(v));
    const s = p.toString();
    return s ? '?' + s : '';
}

// home 缓存：索引维度筛选值并发抓一次后缓存 10min（进程内）
let homeCache = null;
function registerRoutes(app) {
    app.post('/init', async () => ({ cached: !!homeCache }));

    app.post('/home', async () => {
        if (homeCache && homeCache.at > Date.now() - 600000) return homeCache.data;
        // 索引维度都是二级入口（卡片列表），首页不再预热长筛选值
        const filters = JSON.parse(JSON.stringify(FILTERS));
        const html = await fetchHtml('/zh');
        const data = {class: ALL_CLASSES, filters, list: mapPage(html, 1).list};
        homeCache = {at: Date.now(), data};
        return data;
    });

    app.post('/category', async (request) => {
        const body = request.body || {};
        const page = toPage(body.page);
        const rawId = String(body.id || body.tid || 'latest');
        const f = body.filters && typeof body.filters === 'object' ? body.filters : {};
        const sort = clean(f.sort), source = clean(f.source), type = clean(f.type);

        // 索引维度：idx_stars / idx_genres ... → 卡片列表（演员头像 / 题材 / 片商 / 系列 / 番号 / 导演）
        if (rawId.startsWith('idx_')) {
            const kind = rawId.slice(4);
            if (!INDEX_KINDS[kind]) return {page, pagecount: 1, limit: 0, total: 0, list: []};
            const size = 24;

            // 题材：站点一页返回全部 433 项，本地按 24 条分页；卡片封面取该题材首部作品封面
            if (kind === 'genres') {
                const items = await loadGenresIndex();
                const total = items.length;
                const slice = items.slice((page - 1) * size, page * size);
                const pairs = slice.map((it) => ({it, card: indexCard('genres', it)})).filter((x) => x.card);
                await withTimeout(Promise.all(pairs.map(async (x) => {
                    const pic = await indexCover('genres', clean(x.it.id));
                    if (pic) x.card.vod_pic = pic;
                })), 2500);
                return {page, pagecount: Math.max(1, Math.ceil(total / size)), limit: size, total, list: pairs.map((x) => x.card)};
            }

            const html = await fetchHtml(`/zh/${kind}${qs({page})}`);
            const items = indexItems(kind, html);
            const pg = extractJsonObject(html, '"initialPagination":{') || {};
            const pairs = items.map((it) => {
                const card = indexCard(kind, it);
                // 演员头像是站内 AVIF：卡片封面走本机 /pic 转 JPEG（vod_id 里仍保存原始 URL 供详情复用）
                if (card && kind === 'stars') card.vod_pic = proxyPicUrl(request.server, card.vod_pic);
                return {it, card};
            }).filter((x) => x.card);
            // 番号卡片无图，封面取该番号首部作品封面
            if (kind === 'codes') {
                await withTimeout(Promise.all(pairs.map(async (x) => {
                    const pic = await indexCover('codes', clean(x.it.id));
                    if (pic) x.card.vod_pic = pic;
                })), 2500);
            }
            const list = pairs.map((x) => x.card);
            const total = Number(pg.total) || list.length;
            const limit = Number(pg.limit) || list.length || size;
            let pagecount = Number(pg.totalPages) || 0;
            if (!pagecount) {
                for (const m of html.matchAll(/[?&]page=(\d+)/g)) pagecount = Math.max(pagecount, Number(m[1]) || 1);
            }
            pagecount = Math.max(pagecount, page, list.length ? 1 : 0, 1);
            return {page: Number(pg.page) || page, pagecount, limit, total, list};
        }

        // 主分类路径映射
        let path;
        switch (rawId) {
            case 'aicode': path = `/zh/censored${qs({source: 'uc', sort: sort || 'latest', page})}`; break;
            case 'subtitle': path = `/zh/subtitle${qs({type, sort, page})}`; break;
            case 'censored': path = `/zh/censored${qs({source, sort, page})}`; break;
            case 'hot': path = `/zh/hot${qs({sort, page})}`; break;
            case 'uncensored': path = `/zh/uncensored${qs({sort, page})}`; break;
            case '4k': path = `/zh/4k${qs({sort, page})}`; break;
            case 'videos': path = `/zh/videos${qs({sort, page})}`; break;
            default: path = `/zh/latest${qs({sort: sort || 'uploadDate', page})}`;
        }
        const html = await fetchHtml(path);
        return mapPage(html, page);
    });

    // 二级入口分类无筛选条；保留接口返回空值
    app.post('/filter-options', async (request) => {
        return {value: []};
    });

    // 站内图片代理：AVIF 头像转 JPEG 后返回（带内存 + 临时目录缓存）
    app.get('/pic', async (request, reply) => {
        const url = String(request.query?.url || '');
        if (!isAllowedImgUrl(url)) {
            reply.code(403);
            return reply.send('');
        }
        try {
            const buf = await getAvatarJpeg(url);
            reply.header('Content-Type', 'image/jpeg');
            reply.header('Cache-Control', 'public, max-age=604800');
            return reply.send(buf);
        } catch (e) {
            reply.code(502);
            return reply.send('');
        }
    });

    app.post('/search', async (request) => {
        const wd = clean(request.body?.wd);
        const page = toPage(request.body?.page);
        if (!wd) return {page, pagecount: 1, limit: 0, total: 0, list: []};
        const html = await fetchHtml(`/zh/search${qs({q: wd, page})}`);
        return mapPage(html, page);
    });

    app.post('/detail', async (request) => {
        const rawId = clean(request.body?.id);

        // 二级入口卡片：index:{b64({k,i,n,p})} → 该演员/题材/片商/系列/番号/导演的作品做成选集
        // 每集播放 payload 放 {gv: 影片 slug}，点播时 /play 再按需取该片的清晰度直链
        if (rawId.startsWith('index:')) {
            let payload = null;
            try { payload = JSON.parse(Buffer.from(rawId.slice(6), 'base64url').toString('utf8')); } catch { /* 空 */ }
            const kind = clean(payload?.k);
            const itemId = clean(payload?.i);
            if (!kind || !INDEX_KINDS[kind] || !itemId) return {list: []};
            const name = clean(payload?.n) || itemId;
            const pathId = kind === 'codes' ? itemId.toLowerCase() : itemId;
            const html = await fetchHtml(`/zh/${kind}/${encodeURIComponent(pathId)}?page=1`);
            const data = mapPage(html, 1);
            const works = Array.isArray(data.list) ? data.list : [];
            const eps = works.map((w) => {
                const slug = clean(w.vod_id);
                if (!slug) return '';
                return `${epName(w.vod_name || slug.toUpperCase())}$${b64({gv: slug})}`;
            }).filter(Boolean);
            const total = Number(data.total) || works.length;
            return {
                list: [{
                    vod_id: rawId,
                    vod_name: name + ' 的作品',
                    vod_pic: proxyPicUrl(request.server, clean(payload?.p)) || works[0]?.vod_pic || '',
                    vod_content: `共 ${total} 部作品（本页 ${works.length} 部）`,
                    vod_remarks: `${works.length} 部`,
                    vod_tag: INDEX_KINDS[kind].label,
                    vod_play_from: '作品',
                    vod_play_url: eps.join('#'),
                }],
            };
        }

        const slug = slugOf(request.body?.id);
        if (!slug) return {list: []};
        const html = await fetchHtml(`/zh/videos/${encodeURIComponent(slug)}`);
        const movie = parseDetailMovie(html);
        const ld = parseLd(html);
        const sources = parseSources(html);

        const title = clean(movie.title) || clean(ld.name) || (html.match(/<title>(.*?) \| GetAV<\/title>/) || [])[1] || slug.toUpperCase();
        const pics = absUrl(movie.localImg || ld.thumbnailUrl);
        const desc = clean(movie.plot || movie.description || ld.description);
        const stars = (Array.isArray(movie.stars) ? movie.stars : Array.isArray(ld.actor) ? ld.actor : [])
            .map((x) => clean(typeof x === 'string' ? x : x?.name)).filter(Boolean);
        const genres = (Array.isArray(movie.genres) ? movie.genres : Array.isArray(ld.genre) ? ld.genre : [])
            .map((x) => clean(typeof x === 'string' ? x : x?.name)).filter(Boolean);
        const subs = (Array.isArray(movie.subtitleLanguages) ? movie.subtitleLanguages : [])
            .map((x) => clean(typeof x === 'string' ? x : x?.name)).filter(Boolean);
        const dur = clean(movie.durationFormatted).replace(/\.\d+$/, '') || durationText(ld.duration);
        const views = Number(movie.views) || 0;
        const remarks = [dur, subs.length ? subs.join('/') : '', views >= 10000 ? `${(views / 10000).toFixed(1)}万次` : ''].filter(Boolean).join(' · ') || slug.toUpperCase();

        // 每个清晰度一条线路，play id 直接放 index.txt 绝对 URL（base64url 避免特殊字符）
        const lines = sources.map((s) => ({
            name: sourceLabel(s.type),
            episodes: [`正片$${Buffer.from(JSON.stringify({url: s.url, type: s.type})).toString('base64url')}`],
        }));

        return {
            list: [{
                vod_id: slug,
                vod_name: title,
                vod_pic: pics,
                vod_content: desc,
                vod_remarks: remarks,
                vod_actor: stars.join('、'),
                vod_director: clean(movie.director?.name || ld.director?.name),
                vod_year: clean(movie.date || ld.uploadDate).slice(0, 4),
                type_name: genres.slice(0, 3).join('、'),
                vod_tag: [...genres.slice(0, 3), ...subs.map((s) => s + '字幕')].join('、'),
                vod_play_from: lines.map((l) => l.name).join('$$$'),
                vod_play_url: lines.map((l) => l.episodes.join('#')).join('$$$'),
            }],
        };
    });

    app.post('/play', async (request) => {
        const id = clean(request.body?.id);
        let payload = {};
        try { payload = JSON.parse(Buffer.from(id, 'base64url').toString('utf8')); } catch { /* 保持空 */ }

        // 选集作品：payload.gv 是影片 slug，点播时按需抓该片详情取清晰度直链
        if (payload.gv) {
            const slug = clean(payload.gv);
            if (!/^[a-z0-9-]+$/i.test(slug)) return {parse: 0, url: '', msg: 'GetAV：播放地址无效，请重新进入详情'};
            let sources = [];
            try {
                sources = await videoSourcesOf(slug);
            } catch (e) {
                return {parse: 0, url: '', msg: 'GetAV：获取播放地址失败（' + (e?.message || '网络错误') + '）'};
            }
            if (!sources.length) return {parse: 0, url: '', msg: 'GetAV：该影片暂无可播放线路'};
            const pick = pickBestSource(sources);
            return {parse: 0, url: pick.url, header: PLAY_HEADER};
        }

        const url = String(payload.url || '');
        if (!/^https:\/\/static\.worldstatic\.com\/.+\.txt(?:[?#]|$)/i.test(url)) {
            return {parse: 0, url: '', msg: 'GetAV：播放地址无效，请重新进入详情'};
        }
        // index.txt 是标准 AES-128 HLS，CDN 放行直连且 URL 自带长期签名，交客户端自己解。
        return {parse: 0, url, header: PLAY_HEADER};
    });
}

export default {
    meta: {key: 'getav', name: 'GetAV', type: 3},
    api: registerRoutes,
};
