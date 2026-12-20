/**
 * 多多影视（dduotv01.top）—— Vue SPA + /api.php/web/* JSON API
 *
 * 与现有 `duoduo`（DYXS2/苹果CMS 域名池）不是同一协议，所以单独建源，不塞进旧域名池。
 *
 * 站点接口：
 *   GET /api.php/web/index/home
 *   GET /api.php/web/filter/vod?type_id=&page=&sort=
 *   GET /api.php/web/search/index?wd=&page=&limit=
 *   GET /api.php/web/vod/get_detail?vod_id=
 *   POST /api.php/web/decode/url   (protobuf in / protobuf out)
 *
 * 播放地址是编码串。站点前端的判定是：decode_status 为 "1" 或 "2" 都走 WASM
 * 生成 protobuf 请求再解码，只有 "0" 才直连。这里内嵌同一份 wasm，在 /play
 * 阶段完成解码，客户端拿到的仍是标准 {parse,url,header}。
 */
import httpReq from '../../util/req.js';
import {TIMEOUT_LONG, TIMEOUT_NORMAL} from '../../util/timeouts.js';
import {WASM_BASE64} from './dduotv-wasm.js';
import {randomFillSync as nodeRandomFillSync, webcrypto as nodeWebCrypto} from 'node:crypto';
import {createRequire} from 'node:module';

// esbuild 输出 CommonJS，import.meta.url 会被清空；这里只需要一个能加载内置模块的 require。
const nodeRequire = createRequire(process.cwd() + '/');

const BASE = ((typeof process !== 'undefined' && process.env?.DDUOTV_BASE)
    || 'https://dduotv01.top').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const X_CLIENT = '8f3d2a1c7b6e5d4c9a0b1f2e3d4c5b6a';
const WEB_SIGN = 'ddtvf65f3a83d6d9ad6f';
const LIMIT = 15;

const PATHS = {
    home: '/api.php/web/index/home',
    filter: '/api.php/web/filter/vod',
    search: '/api.php/web/search/index',
    detail: '/api.php/web/vod/get_detail',
    decode: '/api.php/web/decode/url',
};

const JSON_HEADERS = {
    Accept: 'application/json',
    'X-Client': X_CLIENT,
    'web-sign': WEB_SIGN,
    'User-Agent': UA,
    Referer: BASE + '/',
};

const PB_HEADERS = {
    Accept: 'application/x-protobuf',
    'Content-Type': 'application/x-protobuf',
    'X-Client': X_CLIENT,
    'web-sign': WEB_SIGN,
    'User-Agent': UA,
    Referer: BASE + '/',
};

const text = (v) => {
    if (Array.isArray(v)) return v.map(text).filter(Boolean).join(',');
    if (v === undefined || v === null) return '';
    return String(v).replace(/\s+/g, ' ').trim();
};

const card = (v) => ({
    vod_id: String(v?.vod_id ?? ''),
    vod_name: text(v?.vod_name),
    vod_pic: text(v?.vod_pic || v?.vod_pic_thumb),
    vod_remarks: text(v?.vod_remarks),
});

async function api(path, params = {}) {
    const res = await httpReq.get(BASE + path, {
        params,
        headers: JSON_HEADERS,
        timeout: TIMEOUT_NORMAL,
        proxy: false,
        validateStatus: () => true,
    });
    let data = res.data;
    if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch (_) { data = null; }
    }
    if (res.status < 200 || res.status >= 300) {
        throw new Error(`${path} HTTP ${res.status}`);
    }
    if (!data || Number(data.code) !== 200) {
        throw new Error(data?.msg || `${path} 接口返回异常`);
    }
    return data;
}

/* ------------------------------------------------------------------ */
/* WASM 解码器                                                          */
/* ------------------------------------------------------------------ */

let decoderPromise = null;

function readUtf8(memory, ptr, len) {
    if (!ptr || !len) return '';
    return Buffer.from(memory.buffer, ptr, len).toString('utf8');
}

async function initDecoder() {
    const bytes = Buffer.from(WASM_BASE64, 'base64');
    const mod = new WebAssembly.Module(bytes);
    let instance = null;

    // 站点 wasm-bindgen 产物会按名字引入一组 JS glue。临时脚本已在真实详情样本上
    // 跑通全部线路，这里沿用同一套 import 映射，只把 crypto 换成 Node 内置实现。
    const imports = {};
    for (const item of WebAssembly.Module.imports(mod)) {
        const n = item.name;
        if (n.includes('randomFillSync')) imports[n] = (o, b) => (o?.randomFillSync || nodeRandomFillSync)(b);
        else if (n.includes('getRandomValues')) imports[n] = (o, b) => {
            if (o && typeof o.getRandomValues === 'function') return o.getRandomValues(b);
            return nodeWebCrypto.getRandomValues(b);
        };
        else if (n.includes('__wbg_crypto')) imports[n] = () => globalThis.crypto || nodeWebCrypto;
        else if (n.includes('__wbg_process')) imports[n] = () => process;
        else if (n.includes('__wbg_versions')) imports[n] = (o) => o?.versions || process.versions;
        else if (n.includes('__wbg_node')) imports[n] = (o) => o?.node || {};
        else if (n.includes('__wbg_require')) imports[n] = () => () => nodeRequire;
        else if (n.includes('static_accessor_GLOBAL_THIS')) imports[n] = () => globalThis;
        else if (n.includes('static_accessor_GLOBAL')) imports[n] = () => global;
        else if (n.includes('static_accessor_WINDOW') || n.includes('static_accessor_SELF')) imports[n] = () => null;
        else if (n.includes('__wbg_new_no_args')) imports[n] = (p, l) => new Function(readUtf8(instance.exports.memory, p, l));
        else if (n.includes('__wbg_now')) imports[n] = () => Date.now();
        else if (n.includes('__wbg_length')) imports[n] = (o) => o?.length || 0;
        else if (n.includes('__wbg_new_with_length')) imports[n] = (x) => new Uint8Array(x >>> 0);
        else if (n.includes('__wbg_subarray')) imports[n] = (o, a, b) => o.subarray(a >>> 0, b >>> 0);
        else if (n.includes('__wbg_call')) imports[n] = (o, t, ...rest) => o.call(t, ...rest);
        else if (n.includes('__wbg_prototypesetcall')) imports[n] = () => undefined;
        else if (n.includes('__wbindgen_throw')) imports[n] = (p, l) => { throw new Error(readUtf8(instance.exports.memory, p, l)); };
        else if (n.includes('is_function')) imports[n] = (v) => typeof v === 'function';
        else if (n.includes('is_object')) imports[n] = (v) => typeof v === 'object' && v !== null;
        else if (n.includes('is_string')) imports[n] = (v) => typeof v === 'string';
        else if (n.includes('is_undefined')) imports[n] = (v) => v === undefined;
        else if (n.includes('__wbindgen_cast')) imports[n] = (p, l) => readUtf8(instance.exports.memory, p, l);
        else if (n.includes('init_externref_table')) imports[n] = () => undefined;
        else imports[n] = () => undefined;
    }

    instance = new WebAssembly.Instance(mod, {'./web_app_wasm_bg.js': imports});
    const ex = instance.exports;
    if (ex.__wbindgen_init_externref_table) ex.__wbindgen_init_externref_table();
    if (ex.__wbindgen_start) ex.__wbindgen_start();

    const allocBytes = (b) => {
        const p = ex.__wbindgen_malloc(b.length, 1);
        new Uint8Array(ex.memory.buffer, p, b.length).set(b);
        return [p, b.length];
    };
    const alloc = (s) => allocBytes(Buffer.from(String(s ?? ''), 'utf8'));

    return {
        createRequest(encoded, from) {
            const [p1, l1] = alloc(encoded);
            const [p2, l2] = alloc(from);
            const r = ex.create_decode_request(p1, l1, p2, l2);
            const ptr = Array.isArray(r) ? r[0] : r;
            const len = Array.isArray(r) ? r[1] : 0;
            return Buffer.from(ex.memory.buffer, ptr, len);
        },
        parseResponse(body) {
            const [p, l] = allocBytes(body);
            const parsed = ex.parse_decode_response(p, l);
            const h = Array.isArray(parsed) ? parsed[0] : parsed;
            const dataPtr = ex.decoderesult_data(h);
            const msgPtr = ex.decoderesult_msg(h);
            return {
                code: Number(ex.decoderesult_code(h)),
                data: readUtf8(ex.memory, dataPtr[0], dataPtr[1]),
                msg: readUtf8(ex.memory, msgPtr[0], msgPtr[1]),
            };
        },
    };
}

function getDecoder() {
    if (!decoderPromise) {
        decoderPromise = initDecoder().catch((e) => {
            decoderPromise = null;
            throw e;
        });
    }
    return decoderPromise;
}

async function decodeUrl(encoded, from) {
    const decoder = await getDecoder();
    const body = decoder.createRequest(encoded, from);
    const res = await httpReq.post(BASE + PATHS.decode, body, {
        headers: PB_HEADERS,
        responseType: 'arraybuffer',
        timeout: TIMEOUT_LONG,
        proxy: false,
        validateStatus: () => true,
    });
    if (res.status < 200 || res.status >= 300) {
        throw new Error(`解码接口 HTTP ${res.status}`);
    }
    const raw = Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data || []);
    const out = decoder.parseResponse(raw);
    if (out.code !== 1 || !out.data) {
        throw new Error(out.msg || '播放地址解码失败');
    }
    return out.data;
}

/* ------------------------------------------------------------------ */
/* 站源动作                                                            */
/* ------------------------------------------------------------------ */

const SORT_RANK = {
    qsvip: 0,
    NBY: 1,
    zijianm3u8: 2,
    BBA: 3,
};

function lineInfo(vodplayer, from) {
    const p = (Array.isArray(vodplayer) ? vodplayer : [])
        .find((x) => String(x?.from || '') === String(from));
    return {
        show: text(p?.show) || String(from),
        status: text(p?.decode_status) || '1',
        sort: Number(p?.sort) || 0,
    };
}

// 站点分类 id → 中文名。上游 filter/vod 不认 type_id，只认 class=中文名，
// 所以 home() 时把映射存下来，category() 用 id 换出中文分类名再请求。
let CLASS_BY_ID = {};
let CLASS_FETCH = null;

// 客户端可能不先调 home 就直接调 category；这时现取一次分类表补齐映射。
// 并发请求共享同一个 promise，避免每个分类都打一次 home。
async function categoryNamesFallback() {
    if (Object.keys(CLASS_BY_ID).length) return CLASS_BY_ID;
    if (!CLASS_FETCH) {
        CLASS_FETCH = api(PATHS.home).then((data) => {
            const d = data?.data || {};
            for (const c of (Array.isArray(d.categories) ? d.categories : [])) {
                if (c && c.type_id !== undefined && c.type_id !== null) {
                    CLASS_BY_ID[String(c.type_id)] = text(c.type_name) || String(c.type_id);
                }
            }
            return CLASS_BY_ID;
        }).catch(() => ({})).finally(() => { CLASS_FETCH = null; });
    }
    return CLASS_FETCH;
}

async function home() {
    let data = null;
    try {
        data = await api(PATHS.home);
    } catch (_) {
        return {class: [], filters: {}, list: []};
    }
    const d = data.data || {};
    const classes = (Array.isArray(d.categories) ? d.categories : [])
        .filter((c) => c && c.type_id !== undefined && c.type_id !== null)
        .map((c) => ({type_id: String(c.type_id), type_name: text(c.type_name) || String(c.type_id)}));
    // 刷新映射（新装/站点改分类都能跟上）
    CLASS_BY_ID = {};
    for (const c of classes) CLASS_BY_ID[c.type_id] = c.type_name;
    const list = (Array.isArray(d.recommend) ? d.recommend : []).map(card).filter((v) => v.vod_id);
    return {class: classes, filters: {}, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = Math.max(1, Number(body.page) || 1);
    const params = {
        page,
        sort: text(body.filters?.sort) || 'hits',
    };
    // 上游 filter/vod 只认 class=中文分类名，不认 type_id/type/tid（传了也被忽略，
    // 导致「电影/剧集/动漫」拉到同一批）。把客户端传来的分类 id 换成中文名。
    if (body.id !== undefined && body.id !== null && String(body.id) !== '') {
        const id = String(body.id);
        const mapped = CLASS_BY_ID[id] || (await categoryNamesFallback())[id];
        if (mapped) params.class = mapped;
        else params.class = id; // 映射缺失时按原值传，至少不比现在差
    }
    for (const k of ['type_name', 'class', 'area', 'year']) {
        const v = text(body.filters?.[k]);
        if (v) params[k] = v;
    }
    const res = await api(PATHS.filter, params);
    const list = (Array.isArray(res.data) ? res.data : []).map(card).filter((v) => v.vod_id);
    const total = Number(res.total) || list.length;
    const pageCount = Number(res.pageCount) || Math.max(1, Math.ceil(total / (Number(res.limit) || LIMIT)));
    return {
        page: Number(res.page) || page,
        pagecount: Math.max(1, pageCount),
        limit: Number(res.limit) || LIMIT,
        total,
        list,
    };
}

async function search(inReq) {
    const wd = text(inReq.body?.wd || inReq.body?.keyword);
    const page = Math.max(1, Number(inReq.body?.page) || 1);
    if (!wd) return {page, pagecount: 1, limit: LIMIT, total: 0, list: []};
    const res = await api(PATHS.search, {wd, page, limit: LIMIT});
    const list = (Array.isArray(res.data) ? res.data : []).map(card).filter((v) => v.vod_id);
    const total = Number(res.total) || list.length;
    const pageCount = Number(res.pageCount) || Math.max(1, Math.ceil(total / (Number(res.limit) || LIMIT)));
    return {
        page: Number(res.page) || page,
        pagecount: Math.max(1, pageCount),
        limit: Number(res.limit) || LIMIT,
        total,
        list,
    };
}

async function detail(inReq) {
    const raw = inReq.body?.id ?? inReq.body?.ids;
    const id = String(Array.isArray(raw) ? raw[0] : raw || '').trim();
    if (!id) return {list: []};
    const res = await api(PATHS.detail, {vod_id: id});
    const v = (Array.isArray(res.data) ? res.data : [])[0];
    if (!v) return {list: []};

    const froms = String(v.vod_play_from || '').split('$$$').map((x) => x.trim()).filter(Boolean);
    const groups = String(v.vod_play_url || '').split('$$$');
    const rows = [];
    froms.forEach((from, i) => {
        const info = lineInfo(res.vodplayer, from);
        const eps = String(groups[i] || '').split('#').filter(Boolean).map((ep, n) => {
            const cut = ep.indexOf('$');
            const name = cut > 0 ? ep.slice(0, cut) : `第${n + 1}集`;
            const url = cut > 0 ? ep.slice(cut + 1) : ep;
            if (!url) return '';
            const payload = Buffer.from(JSON.stringify({u: url, f: from, s: info.status})).toString('base64');
            return `${text(name) || `第${n + 1}集`}$${payload}`;
        }).filter(Boolean);
        if (eps.length) rows.push({from, show: info.show, status: info.status, sort: info.sort, eps});
    });

    // 前几条实测可解线路优先；其余保留原顺序，用户仍可手动切换。
    rows.sort((a, b) => (SORT_RANK[a.from] ?? 50) - (SORT_RANK[b.from] ?? 50) || b.sort - a.sort);

    const vod = {
        vod_id: String(v.vod_id ?? id),
        vod_name: text(v.vod_name),
        vod_pic: text(v.vod_pic),
        vod_remarks: text(v.vod_remarks),
        vod_year: text(v.vod_year),
        vod_area: text(v.vod_area),
        vod_actor: text(v.vod_actor),
        vod_director: text(v.vod_director),
        vod_content: text(String(v.vod_content || '').replace(/<[^>]+>/g, ' ')),
        vod_play_from: rows.map((r) => r.show).join('$$$'),
        vod_play_url: rows.map((r) => r.eps.join('#')).join('$$$'),
    };
    return {list: [vod]};
}

async function play(inReq) {
    const raw = String(inReq.body?.id || '').trim();
    if (!raw) return {parse: 0, url: '', header: {}};

    let encoded = raw;
    let from = String(inReq.body?.flag || 'dduotv');
    let status = '1';
    try {
        const obj = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
        if (obj?.u) {
            encoded = String(obj.u);
            from = String(obj.f || from);
            status = String(obj.s ?? status);
        }
    } catch (_) { /* 兼容直接传播放串 */ }

    if (status === '0' || /^https?:\/\//i.test(encoded)) {
        return {parse: 0, url: encoded, header: {'User-Agent': UA}};
    }
    const url = await decodeUrl(encoded, from);
    return {parse: 0, url, header: {'User-Agent': UA}};
}

async function test() {
    try {
        const res = await api(PATHS.home);
        return {ok: Number(res.code) === 200};
    } catch (e) {
        return {ok: false, err: String(e?.message || e)};
    }
}

export default {
    meta: {key: 'dduotv', name: '多多影视', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/search', search);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/test', test);
        fastify.get('/test', test);
    },
};
