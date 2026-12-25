/**
 * 红果 App 侧上游协议（按《红果短剧-v15.py》2026-12-25 版重写）：
 *  1. 牛二猫签名服务设备注册（prepare → 执行信封 → complete，profile_token 缓存/单飞）
 *     + /sign/v1/hongguo/play → play_tab 取带 spade_a 的正片模型（401/403 清 token 重注册，最多 2 轮）。
 *  2. v5 匿名身份（log.snssdk.com 明文 JSON 注册 + 公共 DNS/DoH 修复 Karing FakeIP ENOTFOUND）
 *     + v5 GET video_detail 拿全量数字 vid（10 分钟缓存，24 小时故障兜底）。
 *  3. 牛二链失败时的 v5 reading / video_model / preload 回退链，以及官网网页兜底。
 */
import crypto from 'node:crypto';
import dns from 'node:dns';
import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import axios from 'axios';
import v5Sign from './hongguo-v5-sign.cjs';
import {decryptSpadeUrl, deriveContentKey, MEDIA_UA} from './hongguo-cenc.js';

export const SITE = 'https://hongguoduanju.com';
export const WEB_UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
export const APP_UA = 'com.phoenix.read/74232 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';

const NM_SIGN_BASE = process.env.HG_NM_SIGN_BASE || 'http://211.101.237.42:8788';
const NM_SIGN_CLIENT = 'java-client';
const NM_SIGN_SECRET = '7683cfa39c6fc5e700b34ffc022eea016a85c6ff641b70cc1c9f1bd09b0b6f92';

// ── DNS：绕过 Karing FakeIP 对 snssdk 域名的污染（198.18.0.0/15 为 FakeIP 段） ──
const ipCache = new Map(); // host -> {ips: string[], at: number}
const resolver = new dns.Resolver();
resolver.setServers(['223.5.5.5', '119.29.29.29']);

function isFakeOrLocalIp(ip) {
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(String(ip || ''))) return true;
    return ip.startsWith('198.18.') || ip.startsWith('198.19.') || ip.startsWith('127.') || ip === '0.0.0.0';
}

async function dohIps(host) {
    const urls = [
        `https://223.5.5.5/resolve?name=${encodeURIComponent(host)}&type=A`,
        `https://doh.pub/resolve?name=${encodeURIComponent(host)}&type=A`,
    ];
    for (const u of urls) {
        try {
            const r = await axios.get(u, {
                timeout: 4000, proxy: false, httpsAgent: new https.Agent({rejectUnauthorized: false}),
                headers: {Accept: 'application/dns-json'}, validateStatus: () => true,
            });
            const j = typeof r.data === 'string' ? JSON.parse(r.data) : (r.data || {});
            const ips = (Array.isArray(j.Answer) ? j.Answer : [])
                .filter((a) => Number(a.type) === 1 && !isFakeOrLocalIp(a.data))
                .map((a) => String(a.data));
            if (ips.length) return ips;
        } catch (_) {}
    }
    return [];
}

export async function ensureResolved(host) {
    const h = String(host || '').toLowerCase();
    if (!h) return [];
    const hit = ipCache.get(h);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.ips;
    const special = h.endsWith('.snssdk.com') || h.endsWith('.fqnovel.com');
    // 非特殊域名直接走系统 DNS
    if (!special) return [];
    let ips = [];
    try {
        const sys = await new Promise((res) => {
            const timer = setTimeout(() => res([]), 2500);
            dns.lookup(h, {family: 4, all: true}, (err, addrs) => {
                clearTimeout(timer);
                res(err ? [] : (addrs || []).map((a) => a.address));
            });
        });
        ips = sys.filter((ip) => !isFakeOrLocalIp(ip));
    } catch (_) {}
    if (!ips.length) {
        try {
            const udp = await new Promise((res, rej) => resolver.resolve4(h, (e, a) => e ? rej(e) : res(a)));
            ips = (udp || []).filter((ip) => !isFakeOrLocalIp(ip));
        } catch (_) {}
    }
    if (!ips.length) ips = await dohIps(h);
    if (ips.length) ipCache.set(h, {ips, at: Date.now()});
    return ipCache.get(h)?.ips || [];
}

function customLookup(hostname, options, cb) {
    if (typeof options === 'function') { cb = options; options = {}; }
    options = options || {};
    const hit = ipCache.get(String(hostname || '').toLowerCase());
    if (hit && hit.ips.length) {
        if (options.all) return process.nextTick(() => cb(null, hit.ips.map((a) => ({address: a, family: 4}))));
        return process.nextTick(() => cb(null, hit.ips[0], 4));
    }
    return dns.lookup(hostname, options, cb);
}

const httpsAgent = new https.Agent({keepAlive: true, maxSockets: 32, lookup: customLookup});
const httpAgent = new http.Agent({keepAlive: true, maxSockets: 32, lookup: customLookup});

export const httpClient = axios.create({
    timeout: 15000,
    proxy: false,
    httpsAgent,
    httpAgent,
    maxContentLength: 64 * 1024 * 1024,
    maxBodyLength: 64 * 1024 * 1024,
    validateStatus: () => true,
});

function timeoutCap(deadlineMs, capMs) {
    const remain = deadlineMs ? deadlineMs - Date.now() : capMs;
    if (remain <= 0) throw new Error('请求超过总时限');
    return Math.max(800, Math.min(capMs, remain));
}

function decompressRaw(buf, contentEncoding) {
    const ce = String(contentEncoding || '').toLowerCase();
    try {
        if (ce.includes('br')) return {bytes: zlib.brotliDecompressSync(buf), usedCe: ''};
        if (ce.includes('gzip') || (buf[0] === 0x1f && buf[1] === 0x8b)) return {bytes: zlib.gunzipSync(buf), usedCe: ''};
        if (ce.includes('deflate')) return {bytes: zlib.inflateSync(buf), usedCe: ''};
    } catch (e) {
        throw new Error(`响应解压失败: ${e.message}`);
    }
    return {bytes: buf, usedCe: ''};
}

// ── 牛二猫签名服务 ──
const profile = {token: '', expiresAtMs: 0};
let registerPromise = null;

async function nmSignerJson(path, payload, deadlineMs) {
    const body = Buffer.from(JSON.stringify(payload), 'utf8');
    const ts = String(Date.now());
    const nonce = crypto.randomBytes(16).toString('hex');
    const canonical = `POST\n${path}\n\n${crypto.createHash('sha256').update(body).digest('hex')}\n${ts}\n${nonce}\n${NM_SIGN_CLIENT}`;
    const sign = crypto.createHmac('sha256', NM_SIGN_SECRET).update(canonical, 'utf8').digest('hex');
    const r = await httpClient.post(NM_SIGN_BASE + path, body, {
        timeout: timeoutCap(deadlineMs, 12000),
        responseType: 'arraybuffer',
        headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Huolong-Client': NM_SIGN_CLIENT,
            'X-Huolong-Time': ts,
            'X-Huolong-Nonce': nonce,
            'X-Huolong-Sign': sign,
        },
    });
    const {bytes} = decompressRaw(Buffer.from(r.data || []), r.headers['content-encoding']);
    if (r.status !== 200) throw new Error(`牛二猫签名服务 HTTP ${r.status}`);
    let j;
    try { j = JSON.parse(bytes.toString('utf8')); } catch { throw new Error('牛二猫签名服务非 JSON'); }
    if (!j || Number(j.code ?? -1) !== 0 || !j.data || typeof j.data !== 'object') {
        throw new Error(`牛二猫签名服务失败 code=${j?.code}`);
    }
    return j.data;
}

async function nmExecuteEnvelope(env, deadlineMs) {
    if (!env || !env.url) throw new Error('牛二猫签名包为空');
    if (env.expires_at_ms && Number(env.expires_at_ms) <= Date.now() + 300) throw new Error('牛二猫签名包已过期');
    const method = String(env.method || 'GET').toUpperCase();
    if (!['GET', 'POST'].includes(method) || !/^https?:\/\//i.test(env.url)) throw new Error('牛二猫签名包无效');
    let host = '';
    try { host = new URL(env.url).hostname; } catch (_) {}
    if (host) await ensureResolved(host);
    const data = method === 'GET' ? undefined
        : env.body_base64 ? Buffer.from(String(env.body_base64), 'base64') : Buffer.from(String(env.body || ''), 'utf8');
    const r = await httpClient.request({
        method,
        url: env.url,
        headers: env.headers && typeof env.headers === 'object' ? {...env.headers} : {},
        data,
        timeout: timeoutCap(deadlineMs, 15000),
        responseType: 'arraybuffer',
        maxRedirects: 5,
    });
    const rawBytes = Buffer.from(r.data || []);
    const {bytes: decoded} = decompressRaw(rawBytes, r.headers['content-encoding']);
    // 与 v15/牛二一致：complete 传解压后的字节且 content_encoding 置空，避免二次解压
    return {status: r.status, raw: rawBytes, decoded, text: decoded.toString('utf8')};
}

async function nmProfileToken(deadlineMs) {
    if (profile.token && (profile.expiresAtMs <= 0 || profile.expiresAtMs > Date.now() + 60000)) {
        return profile.token;
    }
    if (!registerPromise) {
        registerPromise = (async () => {
            const prep = await nmSignerJson('/device/v1/hongguo/prepare', {}, deadlineMs);
            const regToken = String(prep.registration_token || '');
            if (!regToken || !prep.request) throw new Error('牛二猫设备注册准备数据为空');
            const reg = await nmExecuteEnvelope(prep.request, deadlineMs);
            if (reg.status < 200 || reg.status >= 300 || !reg.decoded.length) {
                throw new Error(`牛二猫设备注册 HTTP ${reg.status}`);
            }
            const comp = await nmSignerJson('/device/v1/hongguo/complete', {
                registration_token: regToken,
                status_code: reg.status,
                content_encoding: '',
                response_base64: reg.decoded.toString('base64'),
            }, deadlineMs);
            if (!comp.profile_token) throw new Error('牛二猫设备注册未返回令牌');
            profile.token = String(comp.profile_token);
            profile.expiresAtMs = Number(comp.expires_at_ms || 0);
            return profile.token;
        })().finally(() => { registerPromise = null; });
    }
    return registerPromise;
}

function clearNmProfile() {
    profile.token = '';
    profile.expiresAtMs = 0;
}

/** 安全解析 JSON：把 ≥15 位的裸整数（如 19 位 series_id/keyword）转成字符串，避免 Number 精度丢失。 */
export function parseJsonSafeBig(text) {
    const s = String(text || '');
    let out = '', inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (inStr) {
            out += ch;
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; out += ch; continue; }
        if (ch === '-' || (ch >= '0' && ch <= '9')) {
            let j = i;
            if (s[j] === '-') j++;
            if (j < s.length && s[j] >= '0' && s[j] <= '9') {
                while (j < s.length && s[j] >= '0' && s[j] <= '9') j++;
                let isInt = true;
                if (s[j] === '.') {
                    isInt = false;
                    j++;
                    while (j < s.length && s[j] >= '0' && s[j] <= '9') j++;
                }
                if (s[j] === 'e' || s[j] === 'E') {
                    isInt = false;
                    j++;
                    if (s[j] === '+' || s[j] === '-') j++;
                    while (j < s.length && s[j] >= '0' && s[j] <= '9') j++;
                }
                const token = s.slice(i, j);
                if (isInt && token.replace('-', '').length >= 15) out += `"${token}"`;
                else out += token;
                i = j - 1;
                continue;
            }
        }
        out += ch;
    }
    return JSON.parse(out);
}

function parseObj(v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    if (typeof v === 'string') {
        try { const p = JSON.parse(v); return p && typeof p === 'object' ? p : null; } catch { return null; }
    }
    return null;
}

export function videoListFromModel(model) {
    if (!model || typeof model !== 'object') return null;
    for (const k of ['video_list', 'dynamic_video_list']) {
        if (model[k] != null) return model[k];
    }
    if (model.dynamic_video && typeof model.dynamic_video === 'object') {
        for (const k of ['dynamic_video_list', 'video_list', 'list']) {
            if (model.dynamic_video[k] != null) return model.dynamic_video[k];
        }
    }
    if (model.video_info?.data) {
        const r = videoListFromModel(model.video_info.data);
        if (r) return r;
    }
    if (model.data && typeof model.data === 'object') return videoListFromModel(model.data);
    return null;
}

function extractModelDeep(value, depth = 0) {
    if (depth > 9 || value == null) return null;
    if (typeof value === 'string') {
        const t = value.trim();
        if (!t.startsWith('{')) return null;
        try { return extractModelDeep(JSON.parse(t), depth + 1); } catch { return null; }
    }
    if (Array.isArray(value)) {
        for (const child of value) {
            const m = extractModelDeep(child, depth + 1);
            if (m) return m;
        }
        return null;
    }
    if (typeof value === 'object') {
        if (Array.isArray(value.video_list) || Array.isArray(value.dynamic_video_list) ||
            (value.dynamic_video && typeof value.dynamic_video === 'object') ||
            (value.video_list && typeof value.video_list === 'object')) {
            return value;
        }
        if (value.video_model != null) {
            const m = extractModelDeep(value.video_model, depth + 1);
            if (m) return m;
        }
        for (const child of Object.values(value)) {
            const m = extractModelDeep(child, depth + 1);
            if (m) return m;
        }
    }
    return null;
}

function parsePlayResponse(resp, vid, isTab) {
    if (!resp.text.trim()) return null;
    let j;
    try { j = JSON.parse(resp.text); } catch { return null; }
    if (Number(j.code ?? 0) !== 0) return null;
    const d = j.data;
    if (!d || typeof d !== 'object') return null;
    if (!isTab && d.video_model !== undefined) {
        const m = parseObj(d.video_model);
        if (m && videoListFromModel(m)) return m;
    }
    const bucket = isTab ? d.video_model_data : d[1004];
    const entry = (bucket && typeof bucket === 'object' && !Array.isArray(bucket) ? bucket : d)?.[vid];
    const vm = entry ? parseObj(entry.video_model ?? entry) : null;
    if (vm && videoListFromModel(vm)) return vm;
    const deep = extractModelDeep(d);
    return deep && videoListFromModel(deep) ? deep : null;
}

/** 牛二猫 play → play_tab 取流；401/403 清令牌重注册，最多 2 轮。 */
export async function nmVideoModel(vid, budgetMs = 9000) {
    if (!/^\d+$/.test(String(vid))) throw new Error('牛二猫播放需要数字 vid');
    const deadline = Date.now() + budgetMs;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        let token = '';
        try {
            token = await nmProfileToken(deadline);
        } catch (e) {
            lastError = e;
            continue;
        }
        const payload = {vid: String(vid), content_type: 1, video_platform: 3, profile_token: token};
        let retryProfile = false;
        for (const action of ['play', 'play_tab']) {
            try {
                const env = await nmSignerJson('/sign/v1/hongguo/' + action, payload, deadline);
                const resp = await nmExecuteEnvelope(env, deadline);
                if (resp.status === 401 || resp.status === 403) {
                    clearNmProfile();
                    lastError = new Error('牛二猫设备令牌失效');
                    retryProfile = true;
                    break;
                }
                if (resp.status < 200 || resp.status >= 300 || !resp.decoded.length) {
                    lastError = new Error(`牛二猫 ${action} HTTP ${resp.status} 空响应`);
                    continue;
                }
                const model = parsePlayResponse(resp, String(vid), action === 'play_tab');
                if (model) return model;
                lastError = new Error(`牛二猫 ${action} 播放模型为空`);
            } catch (e) {
                lastError = e;
            }
        }
        if (!retryProfile || attempt) break;
    }
    throw lastError || new Error('牛二猫播放模型失败');
}

// ── v5 匿名身份与详情 ──
const V5_DETAIL_API = 'https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/video_detail/v1/';
const V5_DETAIL_UA = 'com.phoenix.read/73932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)';
let v5Ident = null;
let v5IdentAt = 0;
let v5IdentPromise = null;

function randomNumericId(len = 19) {
    let s = String(crypto.randomInt(1, 9));
    while (s.length < len) s += String(crypto.randomInt(0, 10));
    return s;
}

export async function getV5Identity(force = false) {
    if (!force && v5Ident && Date.now() - v5IdentAt < 6 * 3600 * 1000) return v5Ident;
    if (!v5IdentPromise) {
        v5IdentPromise = (async () => {
            await ensureResolved('log.snssdk.com');
            try {
                const now = Date.now();
                const header = {
                    display_name: '红果免费短剧', aid: 8662, app_version: '7.1.3.32',
                    version_code: 71332, manifest_version_code: 71332, update_version_code: 71332,
                    channel: 'update_64', package: 'com.phoenix.read', app_language: 'zh',
                    os: 'Android', os_version: '16', os_api: 36, device_model: '25053RT47C',
                    device_brand: 'Redmi', device_manufacturer: 'Xiaomi', cpu_abi: 'arm64-v8a',
                    density_dpi: 520, display_density: 'xxhdpi', resolution: '2772x1280',
                    language: 'zh', timezone: 8, access: 'wifi', openudid: crypto.randomBytes(8).toString('hex'),
                    clientudid: crypto.randomUUID(), cdid: crypto.randomUUID(),
                    region: 'CN', tz_name: 'Asia/Shanghai', tz_offset: 28800, sim_region: 'cn',
                    device_platform: 'android', not_request_sender: 0, is_system_app: 0,
                    sdk_flavor: 'china', rom: 'OS2.0', rom_version: 'BP2A.250605.031.A3',
                };
                const body = JSON.stringify({magic_tag: 'ss_app_log', header, _gen_time: now});
                const url = `https://log.snssdk.com/service/2/device_register/?req_id=${crypto.randomUUID()}&_rticket=${now}`;
                const r = await httpClient.post(url, body, {
                    timeout: 12000,
                    headers: {'User-Agent': V5_DETAIL_UA, Accept: 'application/json', 'Content-Type': 'application/json; charset=utf-8'},
                });
                const j = typeof r.data === 'object' && r.data ? r.data : JSON.parse(String(r.data || '{}'));
                const did = String(j.device_id_str || j.device_id || '');
                const iid = String(j.install_id_str || j.install_id || '');
                if (r.status === 200 && /^\d{6,}$/.test(did) && /^\d{6,}$/.test(iid) && did !== '0' && iid !== '0') {
                    v5Ident = {device_id: did, iid, cdid: header.cdid};
                    v5IdentAt = Date.now();
                    return v5Ident;
                }
            } catch (_) {}
            // 兜底：实测随机数字 did/iid 也可通过 video_detail 校验
            v5Ident = {device_id: randomNumericId(19), iid: randomNumericId(19), cdid: crypto.randomUUID()};
            v5IdentAt = Date.now();
            return v5Ident;
        })().finally(() => { v5IdentPromise = null; });
    }
    return v5IdentPromise;
}

const detailCache = new Map(); // sid -> {t, value}
const detailPending = new Map();

async function v5VideoDetailNetwork(sid) {
    const ident = await getV5Identity();
    const values = {
        aid: '8662', app_name: 'novelread', version_code: '73932', version_name: '7.3.9.32',
        update_version_code: '73932', manifest_version_code: '73932', os: 'android', ssmix: 'a',
        channel: 'update_64', device_platform: 'android', device_type: '25053RT47C',
        device_brand: 'Redmi', os_version: '16', os_api: '36', ac: 'wifi', language: 'zh',
        host_abi: 'arm64-v8a', device_id: String(ident.device_id), iid: String(ident.iid),
        video_series_id: String(sid), vs_id_type: '1', source: '7',
    };
    const url = V5_DETAIL_API + '?' + v5Sign.encodeV5Query(values);
    const ts = Math.floor(Date.now() / 1000);
    const who = {
        device_id: values.device_id, os_version: '16', device_type: '25053RT47C',
        channel: 'update_64', version_name: '7.3.9.32',
    };
    const headers = {
        'User-Agent': V5_DETAIL_UA,
        Accept: 'application/json',
        'X-Khronos': String(ts),
        'X-SS-STUB': v5Sign.md5(Buffer.alloc(0)).toString('hex').toUpperCase(),
        'X-Helios': v5Sign.heliosV5(ts),
        'X-Medusa': v5Sign.medusaV5(url, null, ts, who),
    };
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const r = await httpClient.get(url, {headers, timeout: 12000, responseType: 'text', maxRedirects: 0});
            const text = typeof r.data === 'string' ? r.data : String(r.data || '');
            if (r.status !== 200 || !text.trim()) throw new Error(`v5 详情 HTTP ${r.status} 空响应`);
            const j = parseJsonSafeBig(text);
            if (Number(j.code ?? j.Code ?? 0) !== 0) throw new Error(`v5 详情 code=${j.code ?? j.Code}`);
            const vd = j.data?.video_data;
            if (!vd || !Array.isArray(vd.video_list)) throw new Error('v5 详情结构无效');
            const rows = [];
            for (let i = 0; i < vd.video_list.length; i++) {
                const item = vd.video_list[i];
                const vid = String(item?.vid || '').trim();
                if (!/^\d+$/.test(vid)) continue;
                const idx = parseInt(item.vid_index || item.idx || (i + 1), 10) || (i + 1);
                const durRaw = Number(item.duration || item.video_duration || item.play_duration || 0);
                rows.push({vid, idx, duration: Number.isFinite(durRaw) ? Math.round(durRaw) : 0, title: String(item.title || '')});
            }
            rows.sort((a, b) => a.idx - b.idx);
            if (!rows.length) throw new Error('App 详情没有可用分集');
            return {title: String(vd.series_title || ''), list: rows, meta: vd};
        } catch (e) {
            lastErr = e;
            if (attempt === 0) await new Promise((r) => setTimeout(r, 350));
        }
    }
    throw lastErr || new Error('v5 详情失败');
}

/** v5 GET video_detail（全量数字 vid）。10 分钟新鲜缓存，24 小时故障回退，单飞去重。 */
export async function v5VideoDetail(sid) {
    const key = String(sid || '');
    const hit = detailCache.get(key);
    if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.value;
    if (detailPending.has(key)) return detailPending.get(key);
    const p = (async () => {
        try {
            const value = await v5VideoDetailNetwork(key);
            detailCache.set(key, {t: Date.now(), value});
            while (detailCache.size > 32) detailCache.delete(detailCache.keys().next().value);
            return value;
        } catch (err) {
            if (hit && Date.now() - hit.t < 24 * 3600 * 1000) return hit.value;
            throw err;
        } finally {
            detailPending.delete(key);
        }
    })();
    detailPending.set(key, p);
    return p;
}

// ── v5 备用取流链（reading → video_model → preload） ──
function signPlaybackV5(base, values, body, nowMs) {
    const ts = Math.floor(nowMs / 1000);
    for (let offset = 0; offset < 1024; offset++) {
        const qv = {...values, _rticket: String(nowMs + offset)};
        const query = v5Sign.encodeV5Query(qv);
        if (v5Sign.branchV5(query, body, ts) !== 0) continue;
        const url = base + '?' + query;
        const headers = {
            'x-khronos': String(ts),
            'x-helios': v5Sign.heliosV5(ts),
            'x-medusa': v5Sign.medusaV5(url, body, ts, values),
        };
        if (body) {
            headers['Content-Type'] = 'application/json; charset=utf-8';
            headers['x-ss-stub'] = v5Sign.md5(body).toString('hex').toUpperCase();
        }
        return {url, headers};
    }
    throw new Error('无法生成 v5 播放签名');
}

const V5_COMMON_DEVICE = {
    aid: '8662', app_name: 'novelread', os: 'android', ssmix: 'a', channel: 'update_64',
    device_platform: 'android', device_type: '25053RT47C', device_brand: 'Redmi',
    os_version: '16', os_api: '36', ac: 'wifi', language: 'zh', host_abi: 'arm64-v8a',
};

function codecPlayable(item) {
    const codec = String(item?.video_meta?.codec_type || item?.codec_type || '').toLowerCase();
    if (!codec) return true;
    return !['bytevc2', 'bvc2', 'vvc', 'h266', 'hev2'].includes(codec);
}

function collectUrls(item, keySeedB64) {
    const out = [];
    const pushUrl = (u) => {
        const t = String(u || '').trim();
        if (!t || out.includes(t)) return;
        if (/^https?:\/\//i.test(t)) { out.push(t); return; }
        if (keySeedB64) {
            try {
                const dec = decryptSpadeUrl(t, keySeedB64);
                if (/^https?:\/\//i.test(dec) && !out.includes(dec)) out.push(dec);
            } catch (_) {}
        }
    };
    const walk = (v) => {
        if (!v) return;
        if (Array.isArray(v)) { v.forEach(walk); return; }
        if (typeof v === 'object') {
            for (const k of ['url', 'uri', 'src', 'download_url', 'main_url', 'backup_url', 'url_list']) walk(v[k]);
            return;
        }
        pushUrl(v);
    };
    for (const k of ['main_url', 'backup_url', 'backup_url_1', 'play_addr', 'url']) walk(item?.[k]);
    return out;
}

function keySeedOf(model) {
    if (model?.key_seed) return model.key_seed;
    for (const k of ['dynamic_video', 'video_info', 'data']) {
        if (model?.[k] && typeof model[k] === 'object') {
            const ks = keySeedOf(model[k]);
            if (ks) return ks;
        }
    }
    return '';
}

const QTYPE_TO_Q = {'0': '2160', '2': '1440', '1': '1080', '10': '720', '20': '540', '30': '480', '40': '360'};
const Q_NUM = {'2160': 2160, '1440': 1440, '1080': 1080, '720': 720, '576': 576, '540': 540, '480': 480, '360': 360};

function qualityText(v) {
    const m = String(v || '').match(/2160|1440|1080|720|576|540|480|360/);
    return m ? m[0] : '';
}

function qualityRows(value, hintedQ = '') {
    if (!value || typeof value !== 'object') return [];
    if (Array.isArray(value)) return value.flatMap((v) => qualityRows(v, hintedQ));
    if (['main_url', 'backup_url', 'spade_a', 'encrypt_info'].some((k) => k in value)) {
        return [[hintedQ, value]];
    }
    const out = [];
    for (const [k, v] of Object.entries(value)) {
        if (!v || typeof v !== 'object') continue;
        if (k === 'dynamic_video' || k === 'video_info' || k === 'data') out.push(...qualityRows(v, hintedQ));
        else if (['video_list', 'dynamic_video_list', 'list'].includes(k)) out.push(...qualityRows(v, hintedQ));
        else out.push(...qualityRows(v, qualityText(k) || hintedQ));
    }
    return out;
}

export function selectQuality(model, wantedQ, strict = true) {
    const vl = videoListFromModel(model);
    const rows = qualityRows(vl, qualityText(wantedQ));
    const map = new Map();
    for (const [hint, item] of rows) {
        const qt = item.quality_type !== undefined && item.quality_type !== null ? QTYPE_TO_Q[String(item.quality_type)] : '';
        const metaDef = item.video_meta && typeof item.video_meta === 'object' ? item.video_meta.definition : '';
        const def = qt || qualityText(item.definition || metaDef) || qualityText(item.vheight) || hint;
        if (def && codecPlayable(item)) map.set(def, item);
    }
    if (!map.size) throw new Error('播放模型没有可用清晰度');
    const want = qualityText(wantedQ) || '1080';
    if (map.has(want)) return {def: want, item: map.get(want)};
    if (want === '2160' && map.has('1080')) return {def: '1080', item: map.get('1080')};
    if (strict) throw new Error(`播放模型没有 ${want}p 清晰度`);
    // 非严格兜底：在可播编码档位中选分辨率最接近的一档
    const wantNum = Q_NUM[want] || 1080;
    const keys = [...map.keys()].sort((a, b) => Math.abs(Q_NUM[a] - wantNum) - Math.abs(Q_NUM[b] - wantNum));
    return {def: keys[0], item: map.get(keys[0])};
}

function bundleFromModel(model, quality, source, strict = false) {
    const {def, item} = selectQuality(model, quality, strict);
    const keySeed = keySeedOf(model);
    const urls = collectUrls(item, keySeed);
    if (!urls.length) throw new Error('播放模型缺少可用地址');
    const spade = item.spade_a || item.encrypt_info?.spade_a || '';
    const keyHex = spade ? deriveContentKey(spade).toString('hex') : '';
    return {model, item, def, urls, keyHex, source};
}

async function v5RequestModel(vid, kind, ident) {
    const compact = (obj) => Buffer.from(JSON.stringify(obj), 'utf8');
    const biz = (level, extra = {}) => ({
        detail_page_version: 0, device_level: level, disable_digg_stat: false,
        disable_video_relate_book: true, dr_scene: 'player', need_all_video_definition: true,
        need_mp4_align: false, use_os_player: false, use_server_dns: false, video_platform: 1024, ...extra,
    });
    let base, values, body, headersExtra = {};
    if (kind === 'reading') {
        base = 'https://reading.snssdk.com/novel/player/video_model/v1/';
        values = {...V5_COMMON_DEVICE, version_code: '73932', version_name: '7.3.9.32', update_version_code: '73932', manifest_version_code: '73932'};
        body = compact({biz_param: biz(3), mixed_video_id_map: {'1004': [vid]}, video_id: vid});
        headersExtra = {'User-Agent': 'com.phoenix.read/73932 (Linux; U; Android 16; zh_CN_#Hans; 25053RT47C; Build/BP2A; tt-ok/3.12.13.20)', Accept: 'application/json'};
    } else if (kind === 'vm') {
        base = 'https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/';
        values = {...V5_COMMON_DEVICE, version_code: '74532', version_name: '7.4.5.32', update_version_code: '74532', manifest_version_code: '74532'};
        body = zlib.gzipSync(compact({
            biz_param: biz(1), mixed_video_id_map: {'1004': [vid]}, video_id: vid,
        }), {mtime: 0});
        headersExtra = {'User-Agent': 'com.phoenix.read/74532 (Linux; U; Android 16; zh_CN_#Hans; 25053RT47C; Build/BP2A;tt-ok/3.12.13.20)', 'Content-Encoding': 'gzip', Accept: 'application/json'};
    } else {
        base = 'https://reading.snssdk.com/novel/player/multi_video_model/preload/v1';
        values = {...V5_COMMON_DEVICE, version_code: '74532', version_name: '7.4.5.32', update_version_code: '74532', manifest_version_code: '74532'};
        body = zlib.gzipSync(compact({
            biz_param: biz(2, {disable_video_relate_book: false, dr_scene: 'preload'}),
            mixed_video_id_map: {'1004': [vid]}, dr_scene: 'preload',
        }), {mtime: 0});
        headersExtra = {'User-Agent': 'okhttp/4.12.0', 'Content-Encoding': 'gzip', Accept: 'application/json'};
    }
    values.iid = ident.iid;
    values.cdid = ident.cdid || '';
    values.device_id = ident.device_id;
    if (ident.cdid == null) delete values.cdid;
    const {url, headers} = signPlaybackV5(base, values, body, Date.now());
    const r = await httpClient.post(url, body, {
        headers: {...headersExtra, ...headers},
        timeout: 5000,
        responseType: 'text',
        maxRedirects: 0,
    });
    const text = typeof r.data === 'string' ? r.data : String(r.data || '');
    if (r.status !== 200 || !text.trim()) throw new Error(`${kind} HTTP ${r.status} 空响应`);
    const j = JSON.parse(text);
    if (Number(j.code ?? j.Code ?? 0) !== 0 || !j.data || typeof j.data !== 'object') throw new Error(`${kind} 未返回 data`);
    const d = j.data;
    let raw = d.video_model;
    if (raw == null) {
        const rows = d.video_model_data || d['1004'] || d;
        const entry = rows?.[vid] || Object.values(rows || {}).find((v) => v && typeof v === 'object' && v.video_model != null);
        if (entry) raw = entry.video_model ?? entry;
    }
    const model = parseObj(raw);
    if (!model || !videoListFromModel(model)) throw new Error(`${kind} video_model 为空`);
    return model;
}

// ── 模型总入口与网页兜底（v15 _video_model 顺序：牛二 nm → v5 reading/vm/preload） ──
const modelCache = new Map(); // vid -> {t, model, source}
const modelPending = new Map();
const MODEL_TTL = 120 * 1000;

export async function getPlaybackModel(vid, forceRefresh = false) {
    const key = String(vid);
    const hit = modelCache.get(key);
    if (!forceRefresh && hit && Date.now() - hit.t < MODEL_TTL) return hit.model;
    if (modelPending.has(key)) return modelPending.get(key);
    const task = (async () => {
        const errors = [];
        try {
            const model = await nmVideoModel(key, 9000);
            modelCache.set(key, {t: Date.now(), model, source: 'nm'});
            while (modelCache.size > 32) modelCache.delete(modelCache.keys().next().value);
            return model;
        } catch (e) {
            errors.push(`nm: ${e.message}`);
        }
        if (/^\d+$/.test(key)) {
            let ident;
            try { ident = await getV5Identity(); } catch (e) { errors.push(`ident: ${e.message}`); }
            if (ident) {
                for (const kind of ['reading', 'vm', 'preload']) {
                    try {
                        const model = await v5RequestModel(key, kind, ident);
                        // 校验整体有可播编码档位即可（具体档位在选档阶段再校）
                        selectQuality(model, '1080', false);
                        modelCache.set(key, {t: Date.now(), model, source: kind});
                        return model;
                    } catch (e) {
                        errors.push(`${kind}: ${e.message}`);
                    }
                }
            }
        }
        throw new Error(errors.join('；') || '取流失败');
    })().finally(() => modelPending.delete(key));
    modelPending.set(key, task);
    return task;
}

const streamBundleCache = new Map(); // `${vid}|${q}` -> {t, bundle}

export async function getStreamBundle(vid, quality, forceRefresh = false) {
    const ck = `${vid}|${quality}`;
    const cached = streamBundleCache.get(ck);
    if (!forceRefresh && cached && Date.now() - cached.t < MODEL_TTL) return cached.bundle;
    const model = await getPlaybackModel(vid, forceRefresh);
    try {
        const b = bundleFromModel(model, quality, 'app', false);
        streamBundleCache.set(ck, {t: Date.now(), bundle: b});
        return b;
    } catch (err) {
        if (!forceRefresh) {
            // 当前模型可能刚过期：强刷一次再选档
            const fresh = await getPlaybackModel(vid, true);
            const b = bundleFromModel(fresh, quality, 'app-refresh', false);
            streamBundleCache.set(ck, {t: Date.now(), bundle: b});
            return b;
        }
        throw err;
    }
}

// 官网 protected 接口缓存（仅未映射 v1_ 网页令牌或明确 360 网页兜底时使用）
const webPlayCache = new Map();

export async function webProtectedPlayUrl(videoId) {
    const vid = String(videoId || '').trim();
    const hit = webPlayCache.get(vid);
    if (hit && hit.expire - 90 > Date.now() / 1000) return hit.url;
    const r = await httpClient.post(`${SITE}/api/video/protected/fallback-play-info?aid=8662`,
        {item_id: vid, force_refresh: false}, {
            timeout: 8000,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Mobile Safari/537.36',
                Referer: SITE + '/', Origin: SITE, 'Content-Type': 'application/json',
            },
        });
    if (r.status !== 200) return '';
    const j = typeof r.data === 'object' ? r.data : JSON.parse(String(r.data || '{}'));
    const url = String(j?.main_url || j?.backup_url || j?.data?.main_url || j?.data?.backup_url || '');
    if (!/^https?:\/\//i.test(url)) return '';
    let expire = Number(j?.url_expire || 0);
    if (!expire || expire <= Date.now() / 1000) expire = Date.now() / 1000 + 900;
    webPlayCache.set(vid, {url, expire});
    return url;
}

export async function webPublicMp4Url(webVid) {
    const url = `${SITE}/video/public/${encodeURIComponent(webVid)}/360p.mp4`;
    const r = await httpClient.get(url, {
        timeout: 8000, responseType: 'arraybuffer',
        headers: {'User-Agent': MEDIA_UA, Range: 'bytes=0-0'},
        maxContentLength: 2 * 1024 * 1024,
    });
    return (r.status === 200 || r.status === 206) && r.data?.byteLength ? url : '';
}

export {MEDIA_UA};
