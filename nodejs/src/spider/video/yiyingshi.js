/**
 * 伊影（yiyingshi）— 从「牛二」包 ah0 工厂移植，按其 bundle 内实现重写为本项目 spider 契约。
 *
 * 协议要点（bundle offset ~5007758 `function ah0` + 周边辅助函数）：
 *  - 站点 https://aleig4ah.yiys05.com/vod-app，HTTPS 证书已过期；
 *    请求统一走项目 req（we），其 response 拦截器遇 CERT_HAS_EXPIRED 会自动用
 *    rejectUnauthorized:false 的 relaxedHttpsAgent 重试一次，故无需在此手写 httpsAgent。
 *  - init：appID = 16 位随机 hex（小写），POST /index/getGenerateKey（头 X-Auth-Flow:1），
 *    返回的 data 用内置 RSA 公钥做 publicDecrypt（PKCS1，按 256 字节分块）解出 token，
 *    拼成 "&token=<token>"。
 *  - 签名：X-HASH-Data = sha256( yQ(params) + token )
 *    yQ = 按「对象插入顺序」拼 `k=v&k=v`（值不 encode），顺序必须与请求体一致。
 *  - 请求体：URLSearchParams(params).toString()，Content-Type: application/x-www-form-urlencoded。
 *  - home 为 GET，category/detail/play/search 为 POST。
 */
import crypto from 'node:crypto';
import {we, R0, Pe, u0, v0, Jn, Dn, ea, A0, x0} from './niuer-kit.js';

const SITE = 'https://aleig4ah.yiys05.com/vod-app';
const PUB_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAw4qpeOgv+MeXi57MVPqZ
F7SRmHR3FUelCTfrvI6vZ8kgTPpe1gMyP/8ZTvedTYjTDMqZBmn8o8Ym98yTx3zH
askPpmDR80e+rcRciPoYZcWNpwpFkrHp1l6Pjs9xHLXzf3U+N3a8QneY+jSMvgMb
r00DC4XfvamfrkPMXQ+x9t3gNcP5YtuRhGFREBKP2q20gP783MCOBFwyxhZTIAsF
iXrLkgZ97uaUAtqW6wtKR4HWpeaN+RLLxhBdnVjuMc9jaBl6sHMdSvTJgAajBTAd
6LLA9cDmbGTxH7RGp//iZU86kFhxGl5yssZvBcx/K95ADeTmLKCsabexZVZ0Fu3d
DQIDAQAB
-----END PUBLIC KEY-----`;
const UA = 'Android/OkHttp';
const PLAY_UA = 'Mozilla/5.0 (Linux; Android 14; V2204) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/116.0.0.0 Mobile Safari/537.36';

let appId = '';
let token = '';

/* ---------- 基础工具 ---------- */
const ts = () => String(Math.floor(Date.now() / 1000));
const randHex = (n) => crypto.randomBytes(n).toString('hex').slice(0, n);
const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
const arr = (e) => (Array.isArray(e) ? e : []);
const stripTags = (e) => String(e || '').replace(/<[^>]*>/g, '').trim();
function decode(e) { try { return decodeURIComponent(e); } catch { return e; } }
function nh0(e, t = 1) { const n = Number.parseInt(e, 10); return Number.isFinite(n) && n > 0 ? n : t; }
/** 按插入顺序拼 k=v&k=v（值不 encode），用于签名原文 */
const objStr = (e) => Object.entries(e).map(([k, v]) => `${k}=${v ?? ''}`).join('&');
/** 过滤 null/'' 并把值转字符串，保留插入顺序 */
function compact(e) {
    const t = {};
    for (const [k, v] of Object.entries(e)) if (v != null && v !== '') t[k] = String(v);
    return t;
}

/* ---------- 鉴权 / 请求 ---------- */
function authHeaders(hash) {
    return {'User-Agent': UA, 'APP-ID': appId, 'X-HASH-Data': hash, Authorization: ''};
}
function flowHeaders() {
    return {'User-Agent': UA, 'APP-ID': appId, 'X-Auth-Flow': '1', Authorization: ''};
}
function playHeader() { return {'User-Agent': PLAY_UA}; }
const sign = (params) => sha256(`${objStr(params)}${token}`);

/** RSA 公钥解密：按 modulusLength/8 分块，PKCS1_PADDING */
function rsaDecrypt(b64) {
    const key = crypto.createPublicKey(PUB_KEY);
    const buf = Buffer.from(String(b64 || ''), 'base64');
    const size = Math.ceil((key.asymmetricKeyDetails?.modulusLength || 2048) / 8);
    const chunks = [];
    for (let i = 0; i < buf.length; i += size) {
        chunks.push(crypto.publicDecrypt({key, padding: crypto.constants.RSA_PKCS1_PADDING}, buf.subarray(i, i + size)));
    }
    return Buffer.concat(chunks).toString('utf8');
}

async function get(path, headers) {
    const r = await we.get(`${SITE}${path}`, {headers, timeout: 15000, validateStatus: (s) => s < 500});
    if (r.status >= 400) throw new Error(`伊影请求失败 ${r.status}`);
    return r.data;
}
async function post(path, params, headers) {
    const body = new URLSearchParams(params).toString();
    const r = await we.post(`${SITE}${path}`, body, {
        headers: {...headers, 'Content-Type': 'application/x-www-form-urlencoded'},
        timeout: 15000,
        validateStatus: (s) => s < 500,
    });
    if (r.status >= 400) throw new Error(`伊影请求失败 ${r.status}`);
    return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
}

async function init() {
    appId = randHex(16).toLowerCase();
    const n = await post('/index/getGenerateKey', {appID: appId, timestamp: ts()}, flowHeaders());
    token = `&token=${rsaDecrypt(n?.data || '')}`;
}
async function ensure() { if (!token) await init(); }

/* ---------- 响应映射 ---------- */
function pushFilter(group, key, name, val) {
    const vals = String(val || '').split(',').map((x) => x.trim()).filter((x) => x && x !== '全部');
    if (vals.length) group.push({key, name, value: vals.map((x) => ({n: x, v: x}))});
}
function parseHome(n) {
    const classes = [], filters = {};
    for (const o of arr(n?.data)) {
        const cid = String(o?.typeId || ''), cname = String(o?.typeName || '');
        if (!cid || !cname) continue;
        classes.push({type_id: cid, type_name: cname});
        const ext = o?.type_extend_obj || {}, group = [];
        pushFilter(group, 'class', '全部剧情', ext.class);
        pushFilter(group, 'area', '全部地区', ext.area);
        pushFilter(group, 'lang', '全部语言', ext.lang);
        pushFilter(group, 'year', '全部时间', ext.year);
        if (group.length) filters[cid] = group;
    }
    return {classes, filters};
}
function mapItem(e) {
    const name = String(e?.name || '').trim();
    return name ? x0({id: e?.id, name, pic: e?.vodPic, remarks: e?.vodRemarks || ''}) : null;
}
async function detailOne(id) {
    const params = {tid: '', timestamp: ts(), vodId: id};
    const c = (await post('/vod/info', params, authHeaders(sign(params))))?.data || {};
    const sources = [];
    for (const s of arr(c.vodSources)) {
        const eps = [], code = String(s?.sourceCode || '');
        for (const u of arr(s?.vodPlayList?.urls)) {
            const nm = String(u?.name || '').trim(), url = String(u?.url || '');
            if (!nm || !url) continue;
            eps.push(Jn(nm, `${code}|||${encodeURIComponent(url)}`));
        }
        if (eps.length) sources.push(Dn(String(s?.sourceName || code), eps));
    }
    return A0({
        id, name: c.vodName || '', pic: c.vodPic || '', year: c.vodYear || '',
        area: c.vodArea || '', tag: c.vodClass || '', content: stripTags(c.vodContent || ''),
        actor: c.vodActor || '', ...ea(sources),
    });
}

export default {
    meta: {key: 'yiyingshi', name: '伊影', type: 3},
    api: async (q) => {
        q.post('/home', async () => {
            await ensure();
            const t = ts();
            const n = await get(`/type/list?timestamp=${t}`, authHeaders(sha256(`timestamp=${t}${token}`)));
            const {classes, filters} = parseHome(n);
            return R0(classes, filters, []);
        });
        q.post('/category', async (ctx) => {
            await ensure();
            const b = ctx.body || {}, ext = b.extend || b.filters || {};
            const page = nh0(b.page || b.pg || 1);
            const params = compact({
                area: ext.area, by: 'time', class: ext.class, lang: ext.lang,
                limit: '90', page: String(page),
                tid: ext.cateId != null ? String(ext.cateId) : String(b.id || b.tid || ''),
                timestamp: ts(), year: ext.year,
            });
            const d = await post('/vod/list', params, authHeaders(sign(params)));
            const list = arr(d?.data?.data).map(mapItem).filter(Boolean);
            return Pe({page, pagecount: 9999, limit: 90, total: 999999, list});
        });
        q.post('/detail', async (ctx) => {
            await ensure();
            const ids = Array.isArray(ctx.body?.id) ? ctx.body.id : [ctx.body?.id];
            const out = [];
            for (const id of ids.filter(Boolean)) out.push(await detailOne(String(id)));
            return u0(out);
        });
        q.post('/play', async (ctx) => {
            await ensure();
            const [code = '', urlEncode = ''] = String(ctx.body?.id || '').split('|||', 2);
            if (urlEncode.includes('http')) return v0({parse: 0, url: decode(urlEncode), header: playHeader()});
            const params = {sourceCode: code, timestamp: ts(), urlEncode};
            const d = (await post('/vod/playUrl', params, authHeaders(sign(params))))?.data?.url || '';
            if (!d) throw new Error('伊影播放地址为空');
            return v0({
                parse: 0, url: d, header: playHeader(),
                format: String(d).toLowerCase().includes('.m3u8') ? 'application/vnd.apple.mpegurl' : void 0,
            });
        });
        q.post('/search', async (ctx) => {
            await ensure();
            const b = ctx.body || {}, wd = String(b.wd || b.key || '').trim();
            if (!wd) return Pe({list: []});
            const page = nh0(b.page || b.pg || 1);
            const params = {key: wd, limit: '20', page: String(page), timestamp: ts()};
            const d = await post('/vod/segSearch', params, authHeaders(sign(params)));
            return Pe({page, pagecount: 1, limit: 20, total: 0, list: arr(d?.data?.data).map(mapItem).filter(Boolean)});
        });
    },
};
