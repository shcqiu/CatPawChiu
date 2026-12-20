/**
 * 追剧（zhuiju）— AppV7「秒播」通道，参考「牛二」运行包重写。
 *
 * 旧实现走 js.z1i.cn 下发的 23.224.111.70:7788，当前上游已经空回复；
 * 牛二里的 appv7zhuijudaren 走的是另一套动态配置：
 *
 *   1. api.txt（AES-128-CBC）解出主站 http://103.36.222.35:9595
 *   2. /wexfnwshinidie/appv7/crypto.php?action=config&key=AppV7Zjdr
 *      拿到当前 host / version / pk_id / build_time / sign_md5
 *   3. 业务请求先用同服务的 action=encrypt 加密，再 POST 到 {host}/v7/logs
 *   4. 详情里的 vod_url_with_player 带每条线路的 parse_api，播放时用它换真实地址
 *
 * 实测（2026-12-17）：导航 / 分类 / 搜索 / 详情 / 各线路解析均可用。
 * 密钥与主站地址是公开客户端配置，仍保留 DB / 环境变量覆盖口：
 *   /zhuiju.crypto、/zhuiju.host、ZHUJU_CRYPTO、ZHUJU_API
 */
import crypto from 'node:crypto';
import req from '../../util/req.js';
import {TIMEOUT_SHORT, TIMEOUT_NORMAL, TIMEOUT_LONG} from '../../util/timeouts.js';

const KEY = 'zhuiju';
const NAME = '追剧';
const CONFIG_KEY = 'AppV7Zjdr';
const PLAY_PREFIX = 'zhuiju:';

// api.txt 的 AES 参数来自牛二客户端；解出来是主站根地址。
const API_INDEX_URLS = [
    'http://upload.baicanuc.cn/ossfiles/1768320816/api.txt',
    'http://ossduo.baicanuc.cn/ossfiles/1768320816/api.txt',
    'http://ossone.baicanuc.cn/ossfiles/1768320816/api.txt',
];
const API_KEY = Buffer.from('nifanbianyikeyia', 'utf8');
const API_IV = Buffer.from('keyijiangjiudian', 'utf8');
const DEFAULT_CRYPTO_BASE = 'http://103.36.222.35:9595/wexfnwshinidie';

const FILTER_NAMES = {class: '类型', area: '地区', lang: '语言', year: '年份'};
const MEDIA_RE = /\.(m3u8|mp4|flv|mkv|mov|m4s|mpd)(?:[?#]|$)/i;

const clean = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const num = (v, d = 1) => {
    const n = Math.trunc(Number(v));
    return Number.isSafeInteger(n) && n > 0 ? n : d;
};
const splitList = (v) => String(v ?? '').split(',')
    .map((x) => clean(x))
    .filter((x) => x && !/^全部/.test(x));
const unique = (arr) => [...new Set(arr)];
const safeJson = (text) => {
    try {
        const v = typeof text === 'string' ? JSON.parse(text) : text;
        return v && typeof v === 'object' ? v : null;
    } catch (_) {
        return null;
    }
};

let cryptoBaseCache = {url: '', at: 0};
let configCache = {cfg: null, at: 0};
let lastError = '';

/** 配置库 / 环境变量覆盖优先；否则从 api.txt 动态解出主站。 */
async function cryptoBaseOf(server, force = false) {
    if (!force && cryptoBaseCache.url && Date.now() - cryptoBaseCache.at < 60 * 60 * 1000) {
        return cryptoBaseCache.url;
    }
    try {
        const cfgDb = await server?.db?.getObjectDefault?.('/zhuiju', {}) || {};
        const override = clean(process.env.ZHUJU_CRYPTO || cfgDb.crypto || cfgDb.cryptoUrl);
        if (override) {
            cryptoBaseCache = {url: override.replace(/\/+$/, ''), at: Date.now()};
            return cryptoBaseCache.url;
        }
    } catch (_) { /* 配置读不到就走默认发现流程 */ }

    let last;
    for (const url of API_INDEX_URLS) {
        try {
            const r = await req.get(url, {
                responseType: 'text',
                transformResponse: [(x) => x],
                timeout: TIMEOUT_SHORT,
                validateStatus: () => true,
            });
            if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
            const raw = clean(typeof r.data === 'string' ? r.data : JSON.stringify(r.data));
            if (!raw) throw new Error('api.txt 为空');
            const buf = Buffer.from(raw, 'base64');
            if (!buf.length || buf.length % 16) throw new Error('api.txt 密文无效');
            const d = crypto.createDecipheriv('aes-128-cbc', API_KEY, API_IV);
            const host = Buffer.concat([d.update(buf), d.final()]).toString('utf8').trim().replace(/\/+$/, '');
            if (!/^https?:\/\//i.test(host)) throw new Error('api.txt 解出的地址无效');
            cryptoBaseCache = {url: `${host}/wexfnwshinidie`, at: Date.now()};
            return cryptoBaseCache.url;
        } catch (e) {
            last = e;
        }
    }
    if (cryptoBaseCache.url) return cryptoBaseCache.url;
    lastError = `主站发现失败: ${last?.message || last}`;
    cryptoBaseCache = {url: DEFAULT_CRYPTO_BASE, at: Date.now()};
    return DEFAULT_CRYPTO_BASE;
}

function cryptoUrlFor(base, action) {
    const u = clean(base).replace(/\/+$/, '');
    const endpoint = /\/appv7\/crypto\.php$/i.test(u) ? u : `${u}/appv7/crypto.php`;
    return `${endpoint}${endpoint.includes('?') ? '&' : '?'}action=${encodeURIComponent(action)}`;
}

function normalizeConfig(data, server) {
    if (!data || typeof data !== 'object') return null;
    let host = clean(data.host);
    try {
        const db = server?.db?.getObjectDefault?.('/zhuiju', {}) || {};
        host = clean(process.env.ZHUJU_API || process.env.ZHUJU_HOST || db.host || db.api || host);
    } catch (_) { /* 忽略配置读取失败 */ }
    if (!host) return null;
    if (!/^https?:\/\//i.test(host)) host = `http://${host}`;
    host = host.replace(/\/+$/, '');
    const pkId = clean(data.pk_id || data.packageName);
    const buildTime = clean(data.build_time || data.build);
    return {
        key: clean(data.key) || CONFIG_KEY,
        name: clean(data.name) || NAME,
        host,
        logsUrl: `${host}/v7/logs`,
        version: clean(data.version),
        versionNumber: clean(data.version_number || data.versionNumber),
        pkId,
        buildTime,
        signMd5: clean(data.sign_md5 || data.signMd5),
        apkLength: num(data.apk_length || data.apkLength, 0),
        platform: clean(data.platform) || 'android',
        platformVersion: clean(data.platform_version || data.platformVersion) || 'TP1A.220624.014',
        userAgent: clean(data.user_agent || data.userAgent) || 'Dart/3.11 (dart:io)',
        headers: {
            'User-Agent': clean(data.user_agent || data.userAgent) || 'Dart/3.11 (dart:io)',
            'Content-Type': 'text/plain',
            version: clean(data.version),
            'version-number': clean(data.version_number || data.versionNumber),
            'pk-id': pkId,
            'build-time': buildTime,
            platform: clean(data.platform) || 'android',
            'platform-version': clean(data.platform_version || data.platformVersion) || 'TP1A.220624.014',
            'accept-encoding': 'gzip',
        },
        apkPath: `/data/app/~~mLGfF_Nezy4R4TqUevJVlg==/${pkId}-NlNuzFF6p4657CBJv-ue4Q==/base.apk`,
    };
}

/** 运行时配置；失败时允许强制刷新一次，避免上游换 host 后一直用旧值。 */
async function appConfig(server, force = false) {
    if (!force && configCache.cfg && Date.now() - configCache.at < 30 * 60 * 1000) {
        return configCache.cfg;
    }
    const base = await cryptoBaseOf(server, force);
    const url = `${cryptoUrlFor(base, 'config')}&key=${encodeURIComponent(CONFIG_KEY)}`;
    const r = await req.get(url, {
        responseType: 'text',
        transformResponse: [(x) => x],
        timeout: TIMEOUT_NORMAL,
        validateStatus: () => true,
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`追剧配置请求失败: HTTP ${r.status}`);
    const json = safeJson(r.data);
    if (json?.error) throw new Error(String(json.error));
    const cfg = normalizeConfig(json?.data || json, server);
    if (!cfg?.host) throw new Error('追剧配置为空');
    configCache = {cfg, at: Date.now()};
    lastError = '';
    return cfg;
}

/** 远程 crypto 服务：encrypt / decrypt / parse_decrypt。 */
async function cryptoAction(action, raw, base, key) {
    const r = await req.post(cryptoUrlFor(base, action), {
        key: key || CONFIG_KEY,
        raw: raw == null ? '' : String(raw),
    }, {
        headers: {'Content-Type': 'application/json', Accept: 'application/json'},
        responseType: 'text',
        transformResponse: [(x) => x],
        timeout: TIMEOUT_LONG,
        validateStatus: () => true,
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`crypto ${action} 失败: HTTP ${r.status}`);
    const json = safeJson(r.data);
    if (json?.error) throw new Error(String(json.error));
    return json || {};
}

/** 统一业务请求：远程加密 → POST /v7/logs → 必要时远程解密。 */
async function apiCall(method, data = {}, server = null, timeout = TIMEOUT_NORMAL) {
    let last;
    for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
            const cfg = await appConfig(server, attempt > 0);
            const base = await cryptoBaseOf(server, attempt > 0);
            const raw = JSON.stringify({method, data: {...data, token: ''}, csrf: Date.now()});
            const enc = await cryptoAction('encrypt', raw, base, cfg.key);
            const body = clean(enc.body);
            if (!body) throw new Error(`${cfg.key} encrypt empty`);

            const host = new URL(cfg.logsUrl).host;
            const headers = {
                ...cfg.headers,
                host,
                'Content-Length': String(Buffer.byteLength(body)),
            };
            const r = await req.post(cfg.logsUrl, body, {
                headers,
                responseType: 'text',
                transformResponse: [(x) => x],
                timeout,
                validateStatus: () => true,
            });
            if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
            const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data || '');
            let json = safeJson(text);
            if (!json || json.code == null) {
                const dec = await cryptoAction('decrypt', text, base, cfg.key);
                json = safeJson(dec?.data) || safeJson(dec?.text);
            }
            if (!json) throw new Error(`${method} 响应无法解析`);
            if (json.code != null && ![1, 200].includes(Number(json.code))) {
                throw new Error(`${method} 接口异常: ${clean(json.msg) || json.code}`);
            }
            lastError = '';
            return json;
        } catch (e) {
            last = e;
            lastError = clean(e?.message || e);
        }
    }
    throw last || new Error(`${method} 请求失败`);
}

function cardOf(v) {
    const id = clean(v?.vod_id);
    if (!id) return null;
    return {
        vod_id: id,
        vod_name: clean(v?.vod_name),
        vod_pic: clean(v?.vod_pic),
        vod_remarks: clean(v?.vod_remarks || v?.vod_state),
    };
}

function pageOf(json, page) {
    const list = (Array.isArray(json?.data) ? json.data : []).map(cardOf).filter(Boolean);
    const n = num(json?.limit, 21);
    const pagecount = num(json?.pagecount, Math.max(1, Math.ceil(list.length / n)));
    return {
        page: num(json?.page || page),
        pagecount,
        limit: n,
        total: num(json?.total, pagecount * n),
        list,
    };
}

function parseHeaders(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) return {...raw};
    const out = {};
    for (const line of String(raw || '').split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i <= 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (!k || /^(host|content-length|connection|range|cookie|authorization)$/i.test(k)) continue;
        out[k] = v;
    }
    return out;
}

function encodePlayId(info) {
    return PLAY_PREFIX + Buffer.from(JSON.stringify(info)).toString('base64url');
}

function decodePlayId(id) {
    const s = clean(id);
    if (!s.startsWith(PLAY_PREFIX) || s.length > 65536) return null;
    try {
        const obj = JSON.parse(Buffer.from(s.slice(PLAY_PREFIX.length), 'base64url').toString('utf8'));
        return obj && typeof obj === 'object' && clean(obj.url) ? obj : null;
    } catch (_) {
        return null;
    }
}

function detailOf(v) {
    const card = cardOf(v);
    if (!card) return null;
    const d = {
        ...card,
        vod_year: clean(v.vod_year),
        vod_area: clean(v.vod_area),
        vod_lang: clean(v.vod_lang),
        vod_content: clean(v.vod_content),
        vod_actor: clean(v.vod_actor),
        vod_director: clean(v.vod_director),
        type_name: clean(v.type_name),
    };
    const froms = [];
    const urls = [];
    const usedNames = new Map();
    for (const line of (Array.isArray(v.vod_url_with_player) ? v.vod_url_with_player : [])) {
        const meta = {
            code: clean(line?.code),
            parseApi: clean(line?.parse_api),
            extraParseApi: clean(line?.extra_parse_api),
            headers: parseHeaders(line?.headers),
            ua: clean(line?.headers) && /user-agent\s*:/i.test(String(line.headers))
                ? parseHeaders(line.headers)['User-Agent'] || parseHeaders(line.headers)['user-agent'] || ''
                : '',
        };
        const eps = [];
        for (const raw of String(line?.url || '').split('#')) {
            const at = raw.indexOf('$');
            if (at < 1) continue;
            const label = clean(raw.slice(0, at)).replace(/[$#]/g, '_') || `第${eps.length + 1}集`;
            const token = clean(raw.slice(at + 1));
            if (!token) continue;
            eps.push(`${label}$${encodePlayId({...meta, url: token})}`);
        }
        if (!eps.length) continue;
        let name = clean(line?.name || line?.code || '线路').replace(/[$#]/g, '_') || '线路';
        const seen = (usedNames.get(name) || 0) + 1;
        usedNames.set(name, seen);
        if (seen > 1) name = `${name}(${seen})`;
        froms.push(name);
        urls.push(eps.join('#'));
    }
    d.vod_play_from = froms.join('$$$');
    d.vod_play_url = urls.join('$$$');
    return d;
}

function parsePlayResponse(raw) {
    if (!raw) return null;
    const text = typeof raw === 'string' ? raw : JSON.stringify(raw);
    const json = safeJson(text);
    if (json && typeof json === 'object') {
        const url = clean(json.url || json.data?.url || (typeof json.data === 'string' ? json.data : ''));
        if (url) {
            return {
                url,
                headers: json.headers || json.header || {},
                ua: clean(json.UA || json.ua),
            };
        }
    }
    const s = clean(text);
    if (/^https?:\/\//i.test(s)) return {url: s, headers: {}, ua: ''};
    try {
        const decoded = Buffer.from(s, 'base64').toString('utf8');
        const j2 = safeJson(decoded);
        const url = clean(j2?.url || j2?.data?.url);
        if (url) return {url, headers: j2?.headers || j2?.header || {}, ua: clean(j2?.UA || j2?.ua)};
    } catch (_) { /* 不是 base64 JSON */ }
    return null;
}

function outputHeaders(meta, parsed) {
    const out = {...(meta?.headers || {})};
    const extra = parsed?.headers && typeof parsed.headers === 'object' ? parsed.headers : {};
    for (const [k, v] of Object.entries(extra)) {
        if (!k || typeof v !== 'string' || /^(host|content-length|connection|transfer-encoding)$/i.test(k)) continue;
        out[k] = v;
    }
    const ua = clean(parsed?.ua || meta?.ua);
    if (ua && !Object.keys(out).some((k) => /^user-agent$/i.test(k))) out['User-Agent'] = ua;
    return out;
}

async function home(inReq) {
    try {
        const nav = await apiCall('nav', {}, inReq?.server);
        const classes = [];
        const filters = {};
        for (const n of (Array.isArray(nav?.data) ? nav.data : [])) {
            const tid = clean(n?.type_id);
            const name = clean(n?.type_name);
            if (!tid || !name) continue;
            classes.push({type_id: tid, type_name: name});
            const rows = [];
            const ext = n?.type_extend && typeof n.type_extend === 'object' ? n.type_extend : {};
            for (const key of ['class', 'area', 'lang', 'year']) {
                const values = unique(splitList(ext[key]));
                if (!values.length) continue;
                rows.push({
                    key,
                    name: FILTER_NAMES[key] || key,
                    init: '',
                    value: [{n: '全部', v: ''}, ...values.map((v) => ({n: v, v}))],
                });
            }
            rows.push({
                key: 'order',
                name: '排序',
                init: '最新',
                value: ['最新', '最热', '评分'].map((v) => ({n: v, v})),
            });
            filters[tid] = rows;
        }
        return {class: classes, filters};
    } catch (e) {
        return {class: [], filters: {}, msg: clean(e?.message || e)};
    }
}

async function category(inReq) {
    const body = inReq?.body || {};
    const f = body.filters && typeof body.filters === 'object' ? body.filters : {};
    const page = num(body.page ?? body.pg);
    const json = await apiCall('video_list', {
        pg: page,
        tid: clean(f.cateId ?? body.id ?? body.tid),
        class: clean(f.class),
        area: clean(f.area),
        lang: clean(f.lang),
        year: clean(f.year),
        order: clean(f.order || f.sort || body.order) || '最新',
    }, inReq?.server);
    return pageOf(json, page);
}

async function search(inReq) {
    const body = inReq?.body || {};
    const wd = clean(body.wd || body.key || body.keyword);
    const page = num(body.page ?? body.pg);
    if (!wd) return {page, pagecount: page, limit: 21, total: 0, list: []};
    const json = await apiCall('search', {pg: page, text: wd}, inReq?.server);
    return pageOf(json, page);
}

async function detail(inReq) {
    const raw = inReq?.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const cfg = await appConfig(inReq?.server);
    const list = [];
    for (const item of ids) {
        const id = clean(item);
        if (!/^\d+$/.test(id)) continue;
        const json = await apiCall('video_detail', {
            id: Number(id),
            sign_md5: cfg.signMd5,
            apk_path: cfg.apkPath,
            apk_length: cfg.apkLength,
        }, inReq?.server, TIMEOUT_LONG);
        const v = json?.data?.vod_info;
        if (!v) continue;
        const d = detailOf(v);
        if (d) list.push(d);
    }
    return {list};
}

async function play(inReq) {
    const id = clean(inReq?.body?.id);
    let meta = decodePlayId(id);
    if (!meta && /^https?:\/\//i.test(id)) meta = {url: id, headers: {}, parseApi: '', extraParseApi: ''};
    if (!meta?.url) return {parse: 0, url: '', header: {}};

    if (MEDIA_RE.test(meta.url)) {
        return {parse: 0, url: meta.url, header: outputHeaders(meta, null)};
    }

    const apis = unique([
        meta.parseApi,
        ...String(meta.extraParseApi || '').split(/\r?\n/).map((x) => clean(x)),
    ].filter(Boolean)).slice(0, 3);
    let lastMsg = '';
    for (const api of apis) {
        try {
            const target = api.includes('{url}')
                ? api.replaceAll('{url}', encodeURIComponent(meta.url))
                : api + encodeURIComponent(meta.url);
            const r = await req.get(target, {
                headers: {'User-Agent': 'Mozilla/5.0', ...(meta.headers || {})},
                responseType: 'text',
                transformResponse: [(x) => x],
                timeout: TIMEOUT_SHORT,
                validateStatus: () => true,
            });
            if (r.status < 200 || r.status >= 300) throw new Error(`HTTP ${r.status}`);
            const parsed = parsePlayResponse(r.data);
            if (!parsed?.url) throw new Error('解析结果为空');
            return {parse: 0, url: parsed.url, header: outputHeaders(meta, parsed)};
        } catch (e) {
            lastMsg = clean(e?.message || e);
        }
    }
    return {parse: 0, url: '', header: {}, msg: lastMsg || '追剧解析失败'};
}

async function diag(inReq) {
    try {
        const base = await cryptoBaseOf(inReq?.server);
        const cfg = await appConfig(inReq?.server);
        const nav = await apiCall('nav', {}, inReq?.server, TIMEOUT_SHORT);
        return {
            ok: Array.isArray(nav?.data) && nav.data.length > 0,
            cryptoBase: base,
            configHost: cfg.host,
            configKey: cfg.key,
            classes: Array.isArray(nav?.data) ? nav.data.length : 0,
            lastError,
        };
    } catch (e) {
        return {ok: false, lastError: clean(e?.message || e)};
    }
}

export default {
    meta: {key: KEY, name: NAME, type: 3},
    api: async (fastify) => {
        const register = (method, path, handler) => fastify[method](path, handler);
        for (const method of ['post', 'get']) {
            register(method, '/init', async () => ({}));
            register(method, '/home', home);
            register(method, '/category', category);
            register(method, '/detail', detail);
            register(method, '/play', play);
            register(method, '/search', search);
            register(method, '/diag', diag);
            register(method, '/test', async (inReq) => {
                const started = Date.now();
                const data = await diag(inReq);
                return {...data, ms: Date.now() - started};
            });
        }
    },
};
