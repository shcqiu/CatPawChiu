/**
 * 悦悦（yueyue）— 从「牛二」包 wexYueYue 移植，按其 bundle 实现重写为本项目 spider 契约。
 *
 * 协议：
 *   POST https://u.yyxdmn.com/api/<path>，body 为 application/x-www-form-urlencoded。
 *   响应体是 AES-256-CBC(base64) 密文，key/iv 为固定常量，解密后为 JSON（code 10000 成功）。
 *   每次请求带 sign = md5(SIGN_SALT + deviceId + cur_time).toUpperCase()，cur_time 为毫秒时间戳；
 *   首次请求前先调 /new_public/init_v2 取 token / app_id / channel_code。
 *   m3u8 播放地址需 ck 签名，本文件自带 /proxy/yueyue/* 代理路由完成鉴权与分片转发。
 */
import crypto from 'node:crypto';
import dns from 'node:dns';
import {we, md5, R0, Pe, u0, v0, Jn, Dn, ea, x0, A0} from './niuer-kit.js';

const HOST = 'https://u.yyxdmn.com/api';
const API_HOST = 'u.yyxdmn.com';

/**
 * 部分网络（含 karing TUN / 本地 DNS 污染）把 u.yyxdmn.com 解析到不可达的
 * 198.20.0.109，导致 init_v2/list_v2 全部 15s 超时。这里用 DoH 取权威 A 记录
 * （u.yyxdmn.com.wsglb0.com → 138.113.x / 14.0.41.x），以自定义 lookup 固定到真实 IP。
 */
const dohCache = {ips: [], at: 0};
async function dohIps() {
    if (dohCache.ips.length && Date.now() - dohCache.at < 60 * 1000) return dohCache.ips;
    try {
        const r = await we.get('https://223.5.5.5/resolve', {
            params: {name: API_HOST, type: 'A'},
            headers: {Accept: 'application/dns-json'},
            timeout: 5000, proxy: false,
        });
        const d = typeof r.data === 'string' ? JSON.parse(r.data) : (r.data || {});
        const ips = (Array.isArray(d.Answer) ? d.Answer : [])
            .filter((a) => Number(a.type) === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(String(a.data || '')))
            .map((a) => a.data);
        if (ips.length) { dohCache.ips = ips; dohCache.at = Date.now(); return ips; }
    } catch (_) { /* DoH 失败时沿用系统解析 */ }
    return dohCache.ips || [];
}
function lookupFor(ip) {
    return (hostname, options, cb) => {
        if (typeof options === 'function') { cb = options; options = {}; }
        options = options || {};
        if (String(hostname).toLowerCase() !== API_HOST || !ip) {
            return dns.lookup(hostname, options, cb);
        }
        if (options.all) return cb(null, [{address: ip, family: 4}]);
        return cb(null, ip, 4);
    };
}
const AES_KEY = 'aZ9$kU5%qI7=yC2=zH2#gM0@pX7^wF3a';
const AES_IV = 'hY2&tN3]kF7,dL7=';
const SIGN_SALT = 'zD9[bM4~sF4~uY2)';
const WS_SECRET_SALT = 'IysJHCZ2Z7HBEoPPKC8nXIibjGHkKNrc';
const DEVICE = '776e28febb0946ea';
const CHANNEL = 'bpsp_sp02';
const APP_ID = 'xiaocao';
const LINE = '悦悦';
const LIMIT = 20;
const PLAY_UA = 'Mozi';

const st = {token: '', appId: APP_ID, channelCode: CHANNEL, badci: '', initPromise: null};

const first = (...xs) => {
    for (const x of xs) {
        const s = String(x ?? '').trim();
        if (s) return s;
    }
    return '';
};
const str = (v) => v == null ? '' : String(v);
const posInt = (v, d = 1) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : d;
};
const b64u = (s) => Buffer.from(str(s), 'utf8').toString('base64url');
const unB64u = (s) => {
    try { return Buffer.from(String(s || ''), 'base64url').toString('utf8'); } catch { return ''; }
};
/** 牛二 mhe("10")：构造 Badci 随机串 */
function genBadci() {
    const now = Date.now(), nsec = (now % 1000) * 1000;
    const o = Math.floor(Math.random() * 2047483647) + 1e8;
    const c = Math.floor(Math.random() * 8000) + 7000;
    const sec = Math.floor(now / 1000), l = nsec + c;
    return md5(`10-${o}-${sec}-${nsec}-${sec}-${l}-${sec}-${l + c}`);
}

function headers(t) {
    return {
        'User-Agent': 'okhttp/4.9.0',
        'sys_platform': '2',
        'device_id': DEVICE,
        'sysrelease': '14',
        'sign': md5(`${SIGN_SALT}${DEVICE}${t}`).toUpperCase(),
        'cur_time': t,
        'channel_code': st.channelCode,
        'mobmodel': 'Pixel 7',
        'version': '45000',
        'token': st.token,
        'log-header': 'I am the log request header.',
        'mob_mfr': 'Google',
        'package_name': 'com.hjmore.oeqvv',
        'app_id': st.appId,
        'Content-Type': 'application/x-www-form-urlencoded',
    };
}

function decrypt(body) {
    try {
        const d = crypto.createDecipheriv('aes-256-cbc', Buffer.from(AES_KEY, 'utf8'), Buffer.from(AES_IV, 'utf8'));
        return Buffer.concat([d.update(Buffer.from(String(body || ''), 'base64')), d.final()]).toString('utf8');
    } catch {
        return '';
    }
}

async function api(path, params = null, skipInit = false) {
    if (!skipInit && !st.badci) await init();
    const ips = await dohIps();
    const t = String(Date.now());
    const body = params == null ? '' : new URLSearchParams(params).toString();
    // DoH 返回的多个真实 IP 里个别会 ECONNRESET/超时，逐个尝试，任一成功即返回
    const tries = ips.length ? ips.map((ip) => lookupFor(ip)) : [undefined];
    let lastErr;
    for (const lookup of tries) {
        try {
            const r = await we.post(HOST + path, body, {
                headers: headers(t),
                timeout: 6000,
                responseType: 'text',
                transformResponse: [x => x],
                validateStatus: s => s >= 200 && s < 500,
                ...(lookup ? {lookup} : {}),
            });
            if (r.status >= 400) { lastErr = new Error(`悦悦请求失败 ${r.status}`); continue; }
            const plain = decrypt(String(r.data ?? ''));
            if (!plain) { lastErr = new Error('悦悦配置解密失败'); continue; }
            let data;
            try { data = JSON.parse(plain); } catch { data = {}; }
            if (data.code && data.code !== 10000) {
                lastErr = new Error(data.message || `悦悦请求异常 ${data.code}`);
                continue;
            }
            return data;
        } catch (e) {
            lastErr = e;
            // 网络超时/重置时换下一个 IP；业务错误（解密失败等）也允许换 IP 重试
        }
    }
    throw lastErr || new Error('悦悦请求失败');
}

async function init() {
    if (st.token && st.badci) return;
    if (!st.initPromise) {
        st.initPromise = (async () => {
            try {
                const d = await api('/new_public/init_v2', {}, true);
                const n = d?.result || {}, u = n.user_info || {}, c = n.public_conf || {};
                st.token = first(u.token, u.vod_token, c.vod_token, c.token, n.vod_token, n.token, d.vod_token, d.token, st.token);
                st.appId = String(u.app_id || st.appId);
                st.channelCode = String(u.channel_code || st.channelCode);
                st.badci = genBadci();
            } catch {
                st.badci = st.badci || genBadci();
            }
        })().finally(() => { st.initPromise = null; });
    }
    return st.initPromise;
}

const R = (d) => Array.isArray(d?.result) ? d.result : [];
const clean = (s) => String(s ?? '').replace(/<[^>]*>/g, '').trim();

const FILTERS = {
    class: {key: 'class', name: '类型'}, type: {key: 'class', name: '类型'}, 类型: {key: 'class', name: '类型'},
    area: {key: 'area', name: '地区'}, 地区: {key: 'area', name: '地区'},
    year: {key: 'year', name: '年份'}, 年份: {key: 'year', name: '年份'},
    sort: {key: 'sort', name: '排序'}, 排序: {key: 'sort', name: '排序'},
};
function mapFilter(g) {
    const f = FILTERS[str(g?.name)];
    if (!f) return null;
    const vals = (Array.isArray(g?.data) ? g.data : [])
        .map(v => str(v).trim())
        .filter(v => v && v !== '全部' && v !== '排序');
    return vals.length ? {key: f.key, name: f.name, value: vals.map(v => ({n: v, v}))} : null;
}
const mapList = (items) => R({result: items})
    .map(it => x0({id: it?.id, name: it?.vod_name, pic: it?.vod_pic, remarks: it?.remarks || ''}))
    .filter(it => it.vod_id && it.vod_name);

async function detailOne(id) {
    const d = await api('/new_video/result_v2', {sig: '', nc_token: '', code: '', phone: '', session_id: '', vod_id: String(id)});
    const o = d?.result;
    if (!o) throw new Error('悦悦详情获取失败');
    const eps = (Array.isArray(o.vod_collection) ? o.vod_collection : []).map(l => {
        const name = str(l?.title).trim(), cid = str(l?.id).trim();
        return name && cid ? Jn(name, `${cid}|||${str(l?.vod_token)}|||${str(l?.cur_time)}|||${id}`) : null;
    }).filter(Boolean);
    return A0({
        id: String(id), name: o.vod_name || '', pic: o.vod_pic || '',
        year: o.vod_year || '', area: o.vod_area || '', tag: o.vod_tag || '',
        content: clean(o.vod_blurb || ''), actor: o.vod_actor || '', director: o.vod_director || '',
        sources: [Dn(LINE, eps)],
    });
}

const pickUrl = (o) => first(o?.out_vod_url, o?.vod_url, o?.tc_vod_url, o?.url, o?.play_url, o?.proxy);
function needVerify(o) {
    if (!o || typeof o !== 'object') return false;
    return (Number(o.vid) === 1 && str(o.check_page_url).trim()) ||
        /\/2023\/03\/301159\/xl01\/index2\.m3u8/i.test(str(o.vod_url));
}
const playHeader = () => ({'User-Agent': PLAY_UA, 'Accept': '*/*', 'Badci': st.badci || genBadci()});

async function collection(parts) {
    const d = await api('/new_video/collection_v2', {
        sig: '', nc_token: '', code: '', phone: '', session_id: '',
        vod_id: parts[3], collection_id: parts[0], vod_token: parts[1], cur_time: parts[2],
    });
    return d?.result || {};
}
/** 滑块校验时，重取详情里对应集的 token/cur_time 再试一次 */
async function refreshCollection(parts) {
    try {
        const d = await api('/new_video/result_v2', {sig: '', nc_token: '', code: '', phone: '', session_id: '', vod_id: parts[3]});
        const col = (Array.isArray(d?.result?.vod_collection) ? d.result.vod_collection : [])
            .find(x => str(x?.id || x?.collection_id) === str(parts[0]));
        return col ? [str(col.id || col.collection_id || parts[0]), str(col.vod_token || ''),
            str(col.cur_time || Math.floor(Date.now() / 1000)), str(parts[3])] : null;
    } catch { return null; }
}

function ctxBase(ctx) {
    const h = ctx?.headers || {};
    let proto = h['x-forwarded-proto'] || 'http';
    proto = String(Array.isArray(proto) ? proto[0] : proto).split(',')[0].trim() || 'http';
    const host = String(h.host || '127.0.0.1');
    const raw = String(ctx?.url || '/');
    if (/^https?:\/\//i.test(raw)) {
        const u = new URL(raw);
        return u.origin + u.pathname.replace(/\/play$/, '').replace(/\/$/, '');
    }
    const p = raw.split('?')[0] || '/';
    return `${proto}://${host}${p.startsWith('/') ? p : '/' + p}`.replace(/\/play$/, '').replace(/\/$/, '');
}

/* ---------- m3u8 鉴权代理（照牛二 nXt/iXt/Lm0/aXt/oXt 重写） ---------- */
function decodeCk(ck) {
    let n = str(ck).trim();
    try {
        const o = unB64u(n);
        if (o && o.includes('=') && /^[\x09\x0a\x0d\x20-\x7e]+$/.test(o)) n = o;
    } catch { /* ignore */ }
    if (n.startsWith('?')) n = n.slice(1);
    const kept = n.split('&').filter(x => {
        const i = x.indexOf('=');
        return i > 0 && !/^ws(?:secret|time)$/i.test(x.slice(0, i));
    });
    return kept.length ? kept.join('&') : null;
}
function wsUrl(domain, path, ck) {
    let host = str(domain), p = str(path).split('?')[0];
    if (!p.startsWith('/')) p = '/' + p;
    if (!/^https?:\/\//i.test(host)) host = 'http://' + host;
    host = host.replace(/\/+$/, '');
    const o = Math.floor(Date.now() / 1000).toString(16).toLowerCase();
    const secret = md5(`${WS_SECRET_SALT}${p}${o}`);
    const q = decodeCk(ck) || `Time=${o}`;
    return `${host}${p}?${q}&wsSecret=${secret}&wsTime=${o}`;
}
function candidates(domain, path, ck) {
    const u = wsUrl(domain, path, ck);
    return u.startsWith('http://') ? [u, 'https://' + u.slice(7)] : [u];
}
function contentTypeOf(path) {
    const p = str(path).toLowerCase().split('?')[0];
    return p.endsWith('.aac') ? 'audio/aac' : (p.endsWith('.mp4') || p.endsWith('.m4s')) ? 'video/mp4' : 'video/mp2t';
}
async function getM3u8(domain, path, ck) {
    const paths = [path];
    if (String(path).includes('index3.m3u8')) paths.push(String(path).replace('index3.m3u8', 'index.m3u8'));
    let last;
    for (const p of paths) for (const u of candidates(domain, p, ck)) {
        try {
            const r = await we.get(u, {headers: playHeader(), timeout: 15000, responseType: 'text',
                transformResponse: [x => x], validateStatus: s => s >= 200 && s < 500});
            const text = String(r.data || '');
            if (r.status < 400 && text.includes('#EXTM3U')) return {path: p, text};
            last = new Error(`悦悦播放列表无效 ${r.status}`);
        } catch (e) { last = e; }
    }
    throw last || new Error('悦悦播放列表为空');
}

export default {
    meta: {key: 'yueyue', name: '悦悦', type: 3},
    api: async (q) => {
        q.post('/home', async () => {
            const d = await api('/new_type/list_v2');
            const cls = [], filters = {};
            for (const c of R(d)) {
                const id = str(c?.id).trim(), name = str(c?.name).trim();
                if (!id || !name) continue;
                cls.push({type_id: id, type_name: name});
                const fs = (Array.isArray(c?.msg) ? c.msg : []).map(mapFilter).filter(Boolean);
                if (fs.length) filters[id] = fs;
            }
            return R0(cls, filters, []);
        });
        q.post('/category', async (ctx) => {
            const b = ctx.body || {}, f = b.extend || b.filters || {};
            const page = posInt(b.page || b.pg || 1);
            const d = await api('/new_search/screen_v2', {
                area: str(f.area), sort: str(f.sort), type: str(f.class || f.type),
                year: str(f.year), pn: String(page),
                type_id: f.cateId == null ? str(b.id || b.tid || '') : str(f.cateId),
            });
            return Pe({page, pagecount: page + 1, limit: LIMIT, total: 0, list: mapList(d?.result)});
        });
        q.post('/detail', async (ctx) => {
            const ids = Array.isArray(ctx.body?.id) ? ctx.body.id : [ctx.body?.id];
            return u0(await Promise.all(ids.filter(Boolean).map(detailOne)));
        });
        q.post('/play', async (ctx) => {
            const parts = str(ctx.body?.id || '').split('|||');
            if (parts.length < 4) throw new Error('悦悦播放参数错误');
            let info = await collection(parts);
            if (!pickUrl(info) || needVerify(info)) {
                const fresh = await refreshCollection(parts);
                if (fresh) info = await collection(fresh);
            }
            if (needVerify(info)) throw new Error('悦悦触发滑块校验，当前设备ID需要验证');
            const url = pickUrl(info);
            if (!url) throw new Error('悦悦播放地址为空');
            const h = playHeader();
            if (!url.includes('.m3u8') || url.includes('proxy?do=')) return v0({parse: 0, url, header: h});
            const ck = first(info.ck, info.cookie, info.token, st.token);
            if (!ck) throw new Error('悦悦播放签名参数为空');
            const u = new URL(url), base = ctxBase(ctx);
            const proxy = `${base}/proxy/yueyue/m3u8?domain=${b64u(u.origin)}&path=${b64u(u.pathname)}` +
                `&ck=${encodeURIComponent(ck)}&type=wexfnw.m3u8`;
            return v0({parse: 0, url: proxy, header: h});
        });
        q.post('/search', async (ctx) => {
            const wd = str(ctx.body?.wd || ctx.body?.key || '').trim();
            if (!wd) return Pe({list: []});
            const page = posInt(ctx.body?.page || ctx.body?.pg || 1);
            const d = await api('/new_search/result_v2', {kw: wd, pn: String(page)});
            return Pe({page, pagecount: page + 1, limit: LIMIT, total: 0, list: mapList(d?.result)});
        });

        // m3u8 鉴权代理：播放列表重写 + 分片透传，使播放器无需自行处理 ck 签名
        q.get('/proxy/yueyue/m3u8', async (ctx, reply) => {
            const s = ctx.query || {}, type = str(s.type || ctx.params?.sessionId || '');
            const domain = unB64u(s.domain), path = unB64u(s.path), ck = decodeCk(s.ck);
            if (!domain || !path || !ck) {
                return reply.code(400).type('text/plain; charset=utf-8').send('悦悦代理参数错误');
            }
            if (!type.includes('m3u8')) return reply.code(400).send('悦悦代理类型错误');
            try {
                const {path: used, text} = await getM3u8(domain, path, ck);
                // ctxBase 基于当前请求 URL；这里是 /proxy/yueyue/m3u8 路由，
                // 必须剥掉代理后缀拿到 spider 根（否则分片地址会拼成 .../m3u8/proxy/yueyue/0 而 404）。
                const base = ctxBase(ctx).replace(/\/proxy\/yueyue\/m3u8\/?$/, '');
                const dir = used.includes('/') ? used.slice(0, used.lastIndexOf('/') + 1) : '/';
                let i = 0;
                const out = text.split(/\r?\n/).map(line => {
                    const L = line.trim();
                    if (!L || L.startsWith('#')) return line;
                    let abs, host, p, kind;
                    try {
                        const v = new URL(L, `${domain}${dir}`);
                        host = v.origin; p = v.pathname;
                        kind = /\.m3u8/i.test(p) ? 'wexfnw.m3u8' : 'ts';
                    } catch {
                        p = `${dir}${L.split('?')[0]}`; host = domain;
                        kind = /\.m3u8/i.test(p) ? 'wexfnw.m3u8' : 'ts';
                    }
                    return `${base}/proxy/yueyue/${i++}?domain=${b64u(host)}&path=${b64u(p)}` +
                        `&ck=${encodeURIComponent(ck)}&type=${kind}`;
                });
                return reply.type('application/vnd.apple.mpegurl; charset=utf-8').send(out.join('\n'));
            } catch (e) {
                return reply.code(502).type('text/plain; charset=utf-8').send(`悦悦播放列表代理失败: ${e.message}`);
            }
        });
        q.get('/proxy/yueyue/:n', async (ctx, reply) => {
            const s = ctx.query || {};
            const domain = unB64u(s.domain), path = unB64u(s.path), ck = decodeCk(s.ck);
            if (!domain || !path || !ck) return reply.code(400).type('text/plain; charset=utf-8').send('悦悦代理参数错误');
            const h = playHeader();
            const range = ctx.headers?.range || ctx.headers?.Range;
            if (range) h.range = String(range);
            let last;
            for (const u of candidates(domain, path, ck)) {
                try {
                    const r = await we.get(u, {headers: h, timeout: 15000, responseType: 'stream', validateStatus: () => true});
                    if (r.status < 200 || r.status >= 300 || !r.data) {
                        r.data?.destroy?.();
                        last = new Error(`HTTP ${r.status}`);
                        continue;
                    }
                    reply.code(r.status);
                    for (const k of ['accept-ranges', 'content-length', 'content-range', 'etag', 'last-modified']) {
                        if (r.headers?.[k] !== undefined) reply.header(k, r.headers[k]);
                    }
                    const ct = String(r.headers?.['content-type'] || '');
                    reply.type(!ct || ct.toLowerCase().startsWith('application/octet-stream')
                        ? contentTypeOf(path) : ct);
                    return r.data;
                } catch (e) { last = e; }
            }
            return reply.code(502).type('text/plain; charset=utf-8').send(`悦悦分片代理失败: ${last?.message || ''}`);
        });
    },
};
