/**
 * 听友FM（有声小说 / 评书）
 *
 * 2026-12-13 重写：原实现直连 https://www.tingyou.fm/listening-api/*，
 * 该入口的 TLS 已长期无响应（裸域 ECONNRESET、www 握手超时），整源不可用。
 *
 * 现按上游 App 的真实链路改走「引导 + 动态 API 主机」：
 *   1. GET  h5api.dat（两个镜像域名兜底）
 *      -> 尾部 48 字节是 AES-256-CBC 的 key(32) + iv(16)，解密正文得到
 *         signed_payload(base64url) -> { schema:"av-api-bootstrap-v2", api_hosts:[...] }
 *   2. 业务接口全部挂在 api_hosts 里的 `{host}/api/h5/listening/*`：
 *      GET  /filters                              分类树 + 排序
 *      GET  /category?page&category&type&sort&status
 *      POST /search                               {keyword, page}
 *      GET  /album/<id>                           专辑元信息
 *      GET  /chapters/<id>                        章节列表
 *      POST /play                                 {album_id:"字符串", chapter_idx:数字>=1}
 *   3. 请求头必须带 X-Listening-Session（随机 UUID）与 X-Listening-Timezone。
 *
 * 引导失败时退到内置兜底主机（appp.fdhtbz.cn 等），保证不会因为 h5api.dat
 * 临时抽风就整个源不可用。可用 TINGYOU_BASE 环境变量强制指定单一 API 主机。
 */
import crypto from 'node:crypto';
import axios from 'axios';
import {TIMEOUT_FAST} from '../../util/timeouts.js';

const NAME = '听友FM';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ORIGIN = 'https://tingyou.fm';

/** 引导数据（h5api.dat）的两个镜像 */
const BOOT_URLS = [
    'https://toudnbbaa.tou1laopao.cc/api/startup-head/h5api.dat',
    'https://toudnbbaa.toulaopao1.cc/api/startup-head/h5api.dat',
];
/** 引导不可用时的兜底 API 主机 */
const FALLBACK_APIS = [
    'https://appp.fdhtbz.cn/api',
    'https://laopaoaappi.oobyvy.vip/api',
];

const ENV_BASE = (typeof process !== 'undefined' && process.env?.TINGYOU_BASE
    ? String(process.env.TINGYOU_BASE).trim().replace(/\/+$/, '') : '');

const http = axios.create({
    timeout: TIMEOUT_FAST,
    responseType: 'text',
    proxy: false,
    headers: {'User-Agent': UA},
});

const txt = (v) => String(v == null ? '' : v).trim();
const has = (v) => v !== undefined && v !== null && String(v) !== '';
const pageOf = (v, def = 1) => {
    const n = Number.parseInt(String(v || def), 10);
    return Number.isFinite(n) && n >= 1 ? n : def;
};
const toJson = (data) => {
    if (data && typeof data === 'object') return data;
    try {
        return JSON.parse(String(data || '')) || {};
    } catch (_e) {
        return {};
    }
};
const tsYear = (v) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '';
    const y = new Date(n * 1000).getUTCFullYear();
    return Number.isFinite(y) && y > 1900 && y < 2200 ? String(y) : '';
};

/* ------------------------------------------------------------------ */
/* 引导：h5api.dat -> api_hosts                                        */
/* ------------------------------------------------------------------ */

let apiHosts = ENV_BASE ? [ENV_BASE] : [];
let apiExpiresAt = 0;
let activeHost = apiHosts[0] || '';
let booting = null;
const hostFailUntil = new Map();   // 网络失败的 host 冷却 5 分钟，避免每次请求都赌坏主机
const HOST_FAIL_TTL = 5 * 60 * 1000;

/** 尾部 48 字节是 key(32)+iv(16)，正文 AES-256-CBC */
function parseBoot(buf) {
    const t = Buffer.from(buf);
    if (t.length < 64 || (t.length - 48) % 16 !== 0) throw new Error('引导数据格式错误');
    const key = t.subarray(t.length - 48, t.length - 16);
    const iv = t.subarray(t.length - 16);
    const d = crypto.createDecipheriv('aes-256-cbc', key, iv);
    const plain = Buffer.concat([d.update(t.subarray(0, t.length - 48)), d.final()]).toString('utf8');
    const outer = JSON.parse(plain);
    const signed = JSON.parse(Buffer.from(txt(outer?.signed_payload), 'base64url').toString('utf8'));
    if (signed?.schema !== 'av-api-bootstrap-v2') throw new Error('引导数据版本不符');
    const hosts = (Array.isArray(signed.api_hosts) ? signed.api_hosts : [])
        .map((h) => {
            try {
                const u = new URL(String(h));
                if (u.protocol !== 'https:' || u.username || u.password) return '';
                const p = u.pathname.replace(/\/+$/, '');
                return p && p !== '/api' ? '' : `${u.origin}/api`;
            } catch (_e) {
                return '';
            }
        })
        .filter(Boolean);
    return {hosts: [...new Set(hosts)], expiresAt: Number(signed.expires_at || 0) * 1000};
}

/** 拿可用 API 主机列表（带内存缓存，并发合并） */
async function hosts() {
    if (ENV_BASE) return [ENV_BASE];
    if (apiHosts.length && Date.now() < apiExpiresAt) return apiHosts;
    if (booting) return booting;
    booting = (async () => {
        for (const url of BOOT_URLS) {
            try {
                const r = await http.get(url, {
                    responseType: 'arraybuffer',
                    timeout: 8000,
                    headers: {'User-Agent': 'okhttp/4.12.0'},
                });
                const out = parseBoot(r.data);
                if (!out.hosts.length) continue;
                apiHosts = out.hosts;
                // 引导里 expires_at 常给一个很远的未来，这里再压 15 分钟上限，
                // 免得主机挂了之后一直用旧列表
                apiExpiresAt = Math.min(out.expiresAt || 0, Date.now() + 15 * 60 * 1000) || Date.now() + 15 * 60 * 1000;
                if (!apiHosts.includes(activeHost)) activeHost = apiHosts[0];
                return apiHosts;
            } catch (e) {
                console.warn(`${NAME} 引导失败 ${url}: ${e?.message || e}`);
            }
        }
        apiHosts = FALLBACK_APIS.slice();
        apiExpiresAt = Date.now() + 60 * 1000;
        if (!apiHosts.includes(activeHost)) activeHost = apiHosts[0];
        return apiHosts;
    })().finally(() => { booting = null; });
    return booting;
}

/* ------------------------------------------------------------------ */
/* 请求层                                                              */
/* ------------------------------------------------------------------ */

const NETWORK_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ECONNABORTED']);
function isNetworkError(e) {
    const code = String(e?.code || e?.cause?.code || '');
    if (NETWORK_CODES.has(code)) return true;
    return /timeout|socket hang up|ECONNRESET|network|aborted/i.test(String(e?.message || ''));
}

// 会话 id 每个进程固定一个即可：上游只用来做频控/去重，不绑定账号
const sessionId = crypto.randomUUID();

function headersFor() {
    return {
        'User-Agent': UA,
        'Content-Type': 'application/json',
        Origin: ORIGIN,
        Referer: ORIGIN + '/',
        'X-Listening-Session': sessionId,
        'X-Listening-Timezone': 'Asia/Shanghai',
    };
}

/**
 * 依次尝试可用主机。业务错误（4xx/5xx）直接抛出，不切换主机 ——
 * 那是参数/数据问题，换主机也一样，反而把真实原因掩盖掉。
 */
async function request(method, path, {params, data, timeout} = {}) {
    const list = await hosts();
    const now = Date.now();
    const alive = list.filter((h) => (hostFailUntil.get(h) || 0) <= now);
    const order = alive.length ? [activeHost, ...alive.filter((h) => h !== activeHost)].filter((h) => alive.includes(h)) : list;
    let last = null;
    for (const host of order) {
        try {
            const res = await http.request({
                method,
                url: host + path,
                params: params || undefined,
                data: data || undefined,
                headers: headersFor(),
                timeout: timeout || 8000,
            });
            activeHost = host;
            hostFailUntil.delete(host);
            return toJson(res.data);
        } catch (e) {
            last = e;
            if (isNetworkError(e)) {
                hostFailUntil.set(host, Date.now() + HOST_FAIL_TTL);
                console.warn(`${NAME} 主机 ${host} 不可用，切换下一个: ${e?.message || e}`);
                continue;
            }
            throw e;
        }
    }
    throw last || new Error(NAME + ' 接口暂时不可用');
}

/** 业务接口统一前缀：{api}/h5/listening/* */
const API_PREFIX = '/h5/listening';

const apiGet = (path, params, timeout) => request('GET', API_PREFIX + path, {params, timeout});
const apiPost = (path, data, timeout) => request('POST', API_PREFIX + path, {data, timeout});

/* ------------------------------------------------------------------ */
/* 数据映射                                                            */
/* ------------------------------------------------------------------ */

/** filters 接口 -> 首页 class / filters（filters 必须是 {classId: rows} 的对象） */
async function fetchFilters() {
    const j = await apiGet('/filters', {}, 6000);
    const sorts = (Array.isArray(j.sorts) ? j.sorts : [])
        .map((x) => ({n: txt(x?.name), v: txt(x?.key)}))
        .filter((x) => x.n && x.v);
    const statuses = (Array.isArray(j.statuses) ? j.statuses : [])
        .map((x) => ({n: txt(x?.name), v: txt(x?.key)}))
        .filter((x) => x.n && has(x.v));
    const cats = (Array.isArray(j.categories) ? j.categories : [])
        .map((c) => ({
            id: txt(c?.id),
            name: txt(c?.name),
            types: (Array.isArray(c?.types) ? c.types : [])
                .map((t) => ({n: txt(t?.name), v: txt(t?.id)}))
                .filter((x) => x.n && x.v),
        }))
        .filter((c) => c.id && c.name);

    const classes = cats.map((c) => ({type_id: c.id, type_name: c.name}));
    const catValues = [{n: '全部', v: ''}].concat(cats.map((c) => ({n: c.name, v: c.id})));
    const filters = {};
    for (const c of cats) {
        filters[c.id] = [
            {key: 'category', name: '分类', init: '', value: catValues.slice()},
            {key: 'type', name: '类型', init: '', value: [{n: '全部', v: ''}].concat(c.types)},
            {key: 'sort', name: '排序', init: '', value: [{n: '默认', v: ''}].concat(sorts)},
            {key: 'status', name: '状态', init: '', value: [{n: '全部', v: ''}].concat(statuses)},
        ];
    }
    return {classes, filters};
}

/** 列表卡片：上游 status 0=已完结、1=连载中 */
function mapItem(x) {
    const d = x || {};
    const id = txt(d.id);
    const name = txt(d.title);
    if (!id || !name) return null;
    const count = Number(d.count) || 0;
    const remarks = String(d.status) === '0' ? '完结' : (count ? '更新至' + count + '集' : '');
    return {
        vod_id: id,
        vod_name: name,
        vod_pic: txt(d.cover_url),
        vod_remarks: remarks,
        vod_year: tsYear(d.updated_at),
    };
}

/**
 * 筛选条件：客户端回传的 filters 是对象（key -> 值），
 * 个别版本会塞数组或原样透传 ext，这里只取白名单键，避免把数组方法当成筛选值。
 */
function toFilter(src) {
    const s = src && typeof src === 'object' && !Array.isArray(src) ? src : {};
    return {category: s.category, type: s.type, sort: s.sort, status: s.status};
}

async function listPage(typeId, page, wd, filter) {
    const lim = 20;
    const f = toFilter(filter);

    if (wd) {
        const j = await apiPost('/search', {keyword: txt(wd), page}, 9000);
        const arr = Array.isArray(j.results) ? j.results : (Array.isArray(j.items) ? j.items : []);
        const list = arr.map(mapItem).filter(Boolean);
        const total = Number(j.total) || 0;
        // 搜索结果一页 10 条；上游有 total 就按总数算页数，否则只能靠 has_more 往后翻一页
        const pc = total > 0 ? Math.max(1, Math.ceil(total / 10)) : page + (j.has_more ? 1 : 0);
        return {page, pagecount: pc, limit: 10, total: Math.max(total, list.length), list};
    }

    const params = {page};
    // category 先看 filters 里显式选的分类，否则用首页 class 传下来的 type_id。
    // 上游 /category 不带 category 时返回空列表，所以兜底到「有声小说(2)」。
    const cat = has(f.category) ? txt(f.category) : txt(typeId);
    params.category = cat && cat !== '0' ? cat : '2';
    const ty = txt(f.type);
    if (ty && ty !== '0') params.type = ty;
    const so = txt(f.sort);
    if (so && so !== '0') params.sort = so;
    // status=0（已完结）是合法筛选值，不能用 truthy 判断跳过
    if (has(f.status)) params.status = txt(f.status);

    const j = await apiGet('/category', params, 8000);
    const arr = Array.isArray(j.data) ? j.data : (Array.isArray(j.items) ? j.items : []);
    const list = arr.map(mapItem).filter(Boolean);
    const pc = Number(j.pages) > 0 ? Number(j.pages) : page + (list.length >= lim ? 1 : 0);
    return {page, pagecount: Math.max(pc, page), limit: lim, total: Math.max(pc * lim, list.length), list};
}

/** 播放串只带「专辑 id + 集号」，播放时再换地址；base64url 避免 $ / # 分隔符冲突 */
function makeRef(albumId, chapterIdx) {
    return Buffer.from(JSON.stringify({album_id: String(albumId), chapter_idx: Number(chapterIdx)}), 'utf8').toString('base64url');
}

async function detailOne(id) {
    const albumId = txt(id);
    if (!albumId) return null;
    const [a, c] = await Promise.all([
        apiGet('/album/' + encodeURIComponent(albumId), {}, 12000),
        apiGet('/chapters/' + encodeURIComponent(albumId), {}, 12000),
    ]);
    const chapters = Array.isArray(c.chapters) ? c.chapters : [];
    chapters.sort((x, y) => (Number(x && x.index) || 0) - (Number(y && y.index) || 0));
    const eps = [];
    for (const ch of chapters) {
        const idx = Number(ch && ch.index);
        // 章节 index 从 1 开始，play 用同一个值（传 0 上游会返回 404）
        if (!Number.isFinite(idx) || idx <= 0) continue;
        const name = (txt(ch.title) || ('第' + idx + '集')).replace(/[$#]/g, '_');
        eps.push(name + '$' + makeRef(albumId, idx));
    }
    const count = Number(a.count) || chapters.length;
    const remarks = String(a.status) === '0' ? '完结' : (count ? '更新至' + count + '集' : '');
    const content = txt(a.description || a.synopsis).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    return {
        vod_id: albumId,
        vod_name: txt(a.title) || albumId,
        vod_pic: txt(a.cover_url),
        vod_remarks: remarks,
        vod_year: tsYear(a.updated_at),
        vod_content: content,
        vod_actor: txt(a.teller || a.author),
        // 全量章节，不截断；有声书动辄上千集，截断后后面的集数点不了
        ...(eps.length ? {vod_play_from: NAME, vod_play_url: eps.join('#')} : {}),
    };
}

/* ------------------------------------------------------------------ */
/* spider 契约                                                         */
/* ------------------------------------------------------------------ */

async function init() {
    // 预热一次主机列表：失败不影响后续（各接口自己还会再试）
    try {
        await hosts();
    } catch (_e) { /* 忽略 */ }
    return {};
}

async function home() {
    let classes = [{type_id: '2', type_name: '有声小说'}, {type_id: '1', type_name: '评书'}];
    let filters = {};
    let list = [];
    // filters 与首页列表互不依赖：并行请求，避免两个超时叠加
    const [filterResult, listResult] = await Promise.allSettled([
        fetchFilters(),
        listPage('', 1, '', {}),
    ]);
    if (filterResult.status === 'fulfilled') {
        const ff = filterResult.value;
        classes = ff.classes.length ? ff.classes : classes;
        filters = ff.filters;
    }
    if (listResult.status === 'fulfilled') list = listResult.value.list || [];
    return {class: classes, filters, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    try {
        return await listPage(String(body.id ?? ''), pageOf(body.page), '', body.filters || body.ext);
    } catch (e) {
        console.warn(NAME + ' 分类请求失败: ' + ((e && e.message) || String(e)));
        return {page: pageOf(body.page), pagecount: 1, limit: 0, total: 0, list: []};
    }
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const id of ids) {
        try {
            const one = await detailOne(id);
            if (one) list.push(one);
        } catch (e) {
            console.warn(NAME + ' 详情失败 ' + String(id) + ': ' + ((e && e.message) || String(e)));
        }
    }
    return {list};
}

async function play(inReq) {
    const header = {'User-Agent': UA, Referer: ORIGIN + '/'};
    const empty = {parse: 0, url: '', header};
    let meta = null;
    try {
        let s = txt(inReq.body?.id);
        try {
            const d = decodeURIComponent(s);
            if (d && d !== s) s = d;
        } catch (_e) { /* 原样 */ }
        meta = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
    } catch (_e) {
        // 少数客户端会把 http 直链直接当 id 传回来，原样交出去
        const raw = txt(inReq.body?.id);
        return /^https?:\/\//i.test(raw) ? {parse: 0, url: raw, header} : empty;
    }
    const albumId = txt(meta && meta.album_id);
    const idx = Number(meta && meta.chapter_idx);
    if (!albumId || !Number.isFinite(idx) || idx <= 0) return empty;
    try {
        // album_id 必须是字符串、chapter_idx 从 1 开始，否则上游报「参数无效 / 404」
        const j = await apiPost('/play', {album_id: albumId, chapter_idx: idx}, 9000);
        const url = txt(j.play_url);
        if (!/^https?:\/\//i.test(url)) return empty;
        // url 必须是字符串，多画质/多源数组客户端不认
        return {parse: 0, url, header};
    } catch (e) {
        console.warn(NAME + ' 取播放地址失败 ' + albumId + '/' + idx + ': ' + ((e && e.message) || String(e)));
        return empty;
    }
}

async function search(inReq) {
    const body = inReq.body || {};
    const wd = txt(body.wd || body.keyword || '');
    const page = pageOf(body.page);
    if (!wd) return {page, pagecount: 1, limit: 0, total: 0, list: []};
    try {
        return await listPage('', page, wd, body.filters || body.ext);
    } catch (e) {
        console.warn(NAME + ' 搜索失败: ' + ((e && e.message) || String(e)));
        return {page, pagecount: 1, limit: 0, total: 0, list: []};
    }
}

/** 配置中心「测试」按钮走 /test；只拉轻量 filters，不拉列表 */
async function test() {
    const t0 = Date.now();
    const shape = (j) => {
        const cats = Array.isArray(j?.categories) ? j.categories : [];
        return {
            ok: cats.length > 0,
            ms: Date.now() - t0,
            url: activeHost,
            cls: cats.length,
            ...(cats.length ? {} : {message: '接口没有返回分类'}),
        };
    };
    try {
        return shape(await apiGet('/filters', {}, 6000));
    } catch (e) {
        // 探活允许打破主机黑名单：一次偶发失败不该让配置中心连显示十分钟失败
        hostFailUntil.clear();
        apiExpiresAt = 0;
        try {
            return shape(await apiGet('/filters', {}, 6000));
        } catch (e2) {
            return {ok: false, ms: Date.now() - t0, url: activeHost, message: String(e2?.message || e2)};
        }
    }
}

export default {
    meta: {key: 'tingyoufm', name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.post('/test', test);
        fastify.get('/test', test);
    },
};
