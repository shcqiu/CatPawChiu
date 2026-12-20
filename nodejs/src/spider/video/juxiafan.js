/**
 * 下饭 / 秒播（juxiafan）— 从「牛二」包逆向移植，与「苹果」源同属一个后端但协议不同。
 *
 * 与 xiaopingguo.js（苹果）的关键差异：
 *  - 苹果走域名发现 + RSA publicParams + AES-ECB 双层；本源无域名发现、无 RSA 公钥、无 appKey。
 *  - 本源用 ECDH(prime256v1) 动态协商：client_pub 换 session_id + server_pub，
 *    再由 HKDF-SHA256 从共享密钥派生 signKey / bodyKey。
 *  - 业务请求头带 HMAC-SHA256 签名（X-Sign 等 9 个字段），body 另带 sha256 校验。
 *  - 响应 code∈{0,1}，业务数据为 AES-256-GCM 加密的 payload（12B IV + 16B tag）。
 *  - 接口前缀 /api/v1/*：security/init、category/videos、video/detail、vod/ticket、search。
 *
 * 全部用 Node 原生 crypto 实现，不引第三方签名库；HTTP 复用项目 util/req.js（axios）。
 */
import crypto from 'node:crypto';
import req from '../../util/req.js';

/* ------------------------------ 常量（与牛二 bundle 一致） ------------------------------ */

const HOSTS = ['http://43.248.128.122:578'];
const VERSION = '1.0.23'; // X4e
const VERSION_CODE = '23'; // Lur
const VERIFY_SIGN =
    '9D3F7BAD0E160DD63437A1D3267AE87C426700E376D505809E1055BBA42C15E9'; // Mur
const SIGNKEY_INFO = 'bwv/apisec/ecdh-signkey/v1'; // $ur
const BODYKEY_INFO = 'bwv/apisec/ecdh-bodykey/v1'; // Uur
const UA = 'okhttp/4.12.0'; // oy0
const PAGE_SIZE = 24; // nP
const SESSION_TTL = 600 * 1e3; // Fur 秒
const SESSION_EARLY = 60 * 1e3;
const LIST_TTL = 60 * 1e3;
const CACHE_MAX = 64;
const MAX_BODY = 8 * 1024 * 1024;
const TIMEOUT = 15000;

/** 分类固定表（ey0） */
const CLASSES = [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '连续剧'},
    {type_id: '3', type_name: '综艺'},
    {type_id: '4', type_name: '动漫'},
    {type_id: '22', type_name: '漫剧'},
    {type_id: '20', type_name: '短剧'},
    {type_id: '21', type_name: '少儿'},
    {type_id: '23', type_name: '纪录片'},
];

/** 筛选项（Wur）："标签:值" 逗号分隔，第一段 "全部:" 表示不限 */
const FILTER_DEFS = [
    {
        key: 'area',
        name: '地区',
        value: '全部:,大陆:大陆,香港:香港,台湾:台湾,美国:美国,日本:日本,韩国:韩国,英国:英国,法国:法国,德国:德国,泰国:泰国,印度:印度',
    },
    {
        key: 'year',
        name: '年份',
        value: '全部:,2026:2026,2025:2025,2024:2024,2023:2023,2022:2022,2021:2021,2020:2020,2019:2019,2018:2018',
    },
    {
        key: 'sort',
        name: '排序',
        value: '最新:time,最热:hits,评分:score,本周:hits_week,本月:hits_month,好评:up',
    },
];

const FILTERS = FILTER_DEFS.map((f) => ({
    key: f.key,
    name: f.name,
    value: f.value.split(',').map((pair) => {
        const idx = pair.indexOf(':');
        return {n: idx < 0 ? pair : pair.slice(0, idx), v: idx < 0 ? '' : pair.slice(idx + 1)};
    }),
}));

/* ------------------------------ 基础工具 ------------------------------ */

const clean = (v) => String(v ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();
const asId = (v) => (/^[1-9]\d*$/.test(String(v ?? '').trim()) ? String(v).trim() : '');
const pageOf = (body) => Math.max(1, Number.parseInt(body?.page ?? body?.pg, 10) || 1);
const posInt = (v) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

/** 应用返回格式封装（对齐 bundle 的 Pe/R0/u0/v0/ea） */
const pageResult = ({page = 1, pagecount = 1, limit, total, list = []} = {}) => {
    const out = {page: clamp(page, 1), pagecount: clamp(pagecount, 1), list};
    if (limit !== undefined) out.limit = clamp(limit, 0);
    if (total !== undefined) out.total = clamp(total, 0);
    return out;
};
const clamp = (v, fallback) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.max(0, Math.min(2147483647, Math.floor(n))) : fallback;
};

/** HKDF-SHA256（bundle ry0）：salt=sessionId，ikm=sharedSecret，info=路径 */
function hkdf(ikm, salt, info, len = 32) {
    const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
    const blocks = [];
    let t = Buffer.alloc(0);
    for (let i = 1; Buffer.concat(blocks).length < len; i++) {
        t = crypto.createHmac('sha256', prk)
            .update(Buffer.concat([t, Buffer.from(info), Buffer.from([i])]))
            .digest();
        blocks.push(t);
    }
    return Buffer.concat(blocks).subarray(0, len);
}

const sha256hex = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const hmacSha256hex = (key, text) => crypto.createHmac('sha256', key).update(text, 'utf8').digest('hex');

/** AES-256-GCM 解密 data.payload（12B IV + 16B tag） */
function decryptPayload(bodyKey, payload) {
    const raw = Buffer.from(String(payload), 'base64');
    if (raw.length < 28) throw new Error('下饭密文过短');
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(raw.length - 16);
    const ct = raw.subarray(12, raw.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', bodyKey, iv);
    decipher.setAuthTag(tag);
    return JSON.parse(Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8'));
}

/** 票据：第一段 base64 → JSON.data */
function decodeTicket(ticket) {
    const seg = String(ticket || '').split('.')[0];
    if (!seg) return null;
    try {
        return JSON.parse(Buffer.from(seg, 'base64').toString('utf8'))?.data || null;
    } catch (_) {
        return null;
    }
}

/** 解析接口返回直链时，协议要求 https: 相对补全 */
function normalizeUrl(u) {
    let s = String(u || '').trim();
    if (!s) return '';
    s = s.split('..').join('.');
    if (!/^https?:\/\//i.test(s)) s = `https:${s}`;
    return s;
}

function isMediaUrl(u) {
    return /^https?:\/\//i.test(u) && /\.(m3u8|mp4|flv|mkv|ts|m4v|mov)(\?|#|$)/i.test(u);
}

/** 会话错误码（bundle ly0）→ 需要协商新会话 */
function isSessionError(err) {
    const code = Number(err?.code);
    if ([4600, 4601, 4604, 4609, 401].includes(code)) return true;
    return /签名错误|会话|会话已|登录|token|重新/i.test(String(err?.message || ''));
}

function apiError(msg, code) {
    const err = new Error(msg);
    if (code !== undefined) err.code = code;
    return err;
}

/* ------------------------------ 会话 + 签名请求 ------------------------------ */

function createSession() {
    const deviceId = crypto.randomBytes(8).toString('hex');
    const state = {
        hostIndex: 0,
        auth: {deviceId, risk: '1'},
        session: null,
        sourceMeta: new Map(),
    };

    const baseHeaders = () => ({
        'X-Device-Risk': state.auth.risk || '1',
        'X-Version-Code': VERSION_CODE,
        'app-os': 'android',
        'app-api-verify-sign': VERIFY_SIGN,
        'User-Agent': UA,
        'Accept-Encoding': 'gzip',
    });

    /** 原始 HTTP（axios 自动处理 gzip） */
    async function http(method, url, body, headers) {
        const cfg = {
            headers,
            responseType: 'text',
            timeout: TIMEOUT,
            maxContentLength: MAX_BODY,
            validateStatus: () => true,
        };
        let res;
        if (body != null) res = await req.post(url, body, cfg);
        else res = await req.get(url, cfg);
        if (res.status !== 200) throw new Error(`下饭 HTTP ${res.status}`);
        let data = res.data;
        if (typeof data !== 'string') data = JSON.stringify(data ?? '');
        try {
            return JSON.parse(data);
        } catch (_) {
            throw new Error(`下饭非 JSON 响应: ${String(data).slice(0, 120)}`);
        }
    }

    /** 生成业务签名头（bundle Gur） */
    function signHeaders(session, method, targetPath, bodyStr) {
        const bodySha = sha256hex(Buffer.from(bodyStr || '', 'utf8'));
        const timestamp = String(session.serverTime + Math.floor((Date.now() - session.syncAt) / 1e3));
        const nonce = crypto.randomBytes(16).toString('hex');
        const pathNoQuery = targetPath.split('?')[0];
        const qstr = targetPath.includes('?') ? targetPath.slice(targetPath.indexOf('?') + 1) : '';
        const canonical = qstr
            .split('&')
            .filter(Boolean)
            .map((kv) => {
                const i = kv.indexOf('=');
                return i < 0 ? [kv, ''] : [kv.slice(0, i), kv.slice(i + 1)];
            })
            .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
            .map(([k, v]) => `${k}=${v}`)
            .join('&');
        const signStr = [
            method.toUpperCase(),
            pathNoQuery,
            canonical,
            bodySha,
            timestamp,
            nonce,
            deviceId,
            session.sessionId,
            VERSION,
        ].join('\n');
        return {
            ...baseHeaders(),
            'X-Session-Id': session.sessionId,
            'X-Timestamp': timestamp,
            'X-Nonce': nonce,
            'X-Sign': hmacSha256hex(session.signKey, signStr),
            'X-Body-Sha256': bodySha,
            'X-App-Version': VERSION,
            'X-Device-Id': deviceId,
        };
    }

    const host = () => HOSTS[state.hostIndex % HOSTS.length];

    /** 业务请求：GET 参数排序编码，POST JSON；含一次会话重试 */
    async function api(method, path, params, opts = {}) {
        let bodyStr = '';
        let targetPath = path;
        let body = null;
        const headers = {...baseHeaders()};
        if (method === 'GET') {
            const qs = Object.entries(params || {})
                .filter(([, v]) => v != null && v !== '')
                .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
                .sort()
                .join('&');
            if (qs) targetPath = `${path}?${qs}`;
        } else {
            bodyStr = JSON.stringify(params || {});
            body = bodyStr;
        }

        let sess = null;
        if (!opts.noSession) {
            sess = await ensureSession();
            Object.assign(headers, signHeaders(sess, method, targetPath, bodyStr));
        }
        if (body != null) {
            headers['Content-Type'] = 'application/json; charset=utf-8';
            headers['Content-Length'] = Buffer.byteLength(bodyStr);
        }

        try {
            const url = host() + targetPath;
            const json = await http(method, url, body, headers);
            if (opts.noSession) {
                if (Number(json?.code) !== 1 && Number(json?.code) !== 0) {
                    throw apiError(`下饭接口 ${json?.code}: ${json?.msg || ''}`, Number(json?.code));
                }
                return json?.data;
            }
            let data = json?.data;
            if (data?.enc === 1 && data?.payload) data = decryptPayload(sess.bodyKey, data.payload);
            const code = Number(json?.code ?? -1);
            if (code !== 1 && code !== 0) throw apiError(`下饭接口 ${code}: ${json?.msg || ''}`, code);
            return data;
        } catch (err) {
            if (opts.noSession || opts.retry === false || !isSessionError(err)) throw err;
            // 强制刷新会话后重试一次
            state.session = null;
            return api(method, path, params, {...opts, retry: false});
        }
    }

    /** 取有效会话（含并发去重） */
    async function ensureSession(force = false) {
        const s = state.session;
        if (!force && s && Date.now() < s.expiresAt - SESSION_EARLY) return s;
        if (state.pending) return state.pending;
        const task = (async () => {
            const body = {
                platform: 'android',
                version: VERSION,
                device_id: state.auth.deviceId,
                client_pub: (() => {
                    const ecdh = crypto.createECDH('prime256v1');
                    ecdh.generateKeys();
                    state._ecdh = ecdh;
                    return ecdh.getPublicKey().toString('base64');
                })(),
                device_brand: 'Xiaomi',
                device_manufacturer: 'Xiaomi',
                device_model: 'BVL-AN16',
                sig_src: 'native',
                so_version: 1,
            };
            const data = await api('POST', '/api/v1/security/init', body, {noSession: true});
            if (!data?.session_id || !data?.server_pub) throw new Error('下饭安全协商失败');
            const secret = state._ecdh.computeSecret(Buffer.from(data.server_pub, 'base64'));
            const sid = Buffer.from(data.session_id, 'utf8');
            const session = {
                sessionId: data.session_id,
                signKey: hkdf(secret, sid, Buffer.from(SIGNKEY_INFO, 'utf8')),
                bodyKey: hkdf(secret, sid, Buffer.from(BODYKEY_INFO, 'utf8')),
                serverTime: Number(data.server_time) || Math.floor(Date.now() / 1e3),
                syncAt: Date.now(),
                expiresAt: Date.now() + (Number(data.expires_in) || 600) * 1e3,
            };
            state.session = session;
            return session;
        })().finally(() => {
            state.pending = null;
        });
        state.pending = task;
        return task;
    }

    return {state, api, ensureSession};
}

const session = createSession();

/* ------------------------------ 数据映射 ------------------------------ */

/** 列表项（bundle J4e/x0） */
function mapVideo(v) {
    const id = asId(v?.vod_id ?? v?.id);
    const name = clean(v?.vod_name ?? v?.title);
    if (!id || !name) return null;
    return {
        vod_id: id,
        vod_name: name,
        vod_pic: clean(v?.vod_pic ?? v?.coverUrl),
        vod_remarks: clean(v?.vod_remarks ?? v?.updateInfo ?? v?.vod_sub ?? v?.vod_score),
        type_name: clean(v?.type_name),
    };
}
const mapVideos = (list) => (Array.isArray(list) ? list : []).map(mapVideo).filter(Boolean);

/** 详情页行信息归一化（bundle Kur） */
function lineMeta(token, fromTicket) {
    const saved = session.state.sourceMeta.get(token) || {};
    const pick = (keys, fallback) => {
        for (const k of keys) {
            const v = fromTicket?.[k];
            if (v != null && v !== '') return v;
        }
        return saved[fallback] ?? '';
    };
    return {
        name: String(pick(['name'], 'name') || ''),
        code: String(pick(['code'], 'code') || ''),
        parseApi: String(pick(['parse_api', 'parseApi'], 'parseApi') || ''),
        parseSecret: Number(pick(['parse_secret', 'parseSecret'], 'parseSecret')) || 0,
        extraParseApi: String(pick(['extra_parse_api', 'extraParseApi'], 'extraParseApi') || ''),
        userAgent: String(pick(['user_agent', 'userAgent'], 'userAgent') || ''),
        headers: String(pick(['headers'], 'headers') || ''),
        linkFeatures: String(pick(['link_features', 'linkFeatures'], 'linkFeatures') || ''),
        unLinkFeatures: String(pick(['un_link_features', 'unLinkFeatures'], 'unLinkFeatures') || ''),
        parseAfterConfigEnable: String(pick(['parse_after_config_enable', 'parseAfterConfigEnable'], 'parseAfterConfigEnable')) === '1',
        parseAfterConfigFeatures: String(pick(['parse_after_config_features', 'parseAfterConfigFeatures'], 'parseAfterConfigFeatures') || ''),
        parseAfterConfigUserAgent: String(pick(['parse_after_config_user_agent', 'parseAfterConfigUserAgent'], 'parseAfterConfigUserAgent') || ''),
        parseAfterConfigHeaders: String(pick(['parse_after_config_headers', 'parseAfterConfigHeaders'], 'parseAfterConfigHeaders') || ''),
    };
}

/** 详情页（bundle zur/A0/ea） */
function mapDetail(raw) {
    const info = raw?.vod_info || {};
    if (!info.vod_id && !info.vod_name) return null;
    const lines = [];
    for (const line of Array.isArray(info.vod_url_with_player) ? info.vod_url_with_player : []) {
        const meta = lineMeta('', {
            name: line.name,
            code: line.code,
            parse_api: line.parse_api,
            parse_secret: line.parse_secret,
            extra_parse_api: line.extra_parse_api,
            user_agent: line.user_agent,
            headers: line.headers,
            link_features: line.link_features,
            un_link_features: line.un_link_features,
            parse_after_config_enable: line.parse_after_config_enable,
            parse_after_config_features: line.parse_after_config_features,
            parse_after_config_user_agent: line.parse_after_config_user_agent,
            parse_after_config_headers: line.parse_after_config_headers,
        });
        const eps = [];
        for (const piece of String(line.url || '').split('#')) {
            const item = piece.trim();
            if (!item) continue;
            const i = item.indexOf('$');
            const title = clean(i < 0 ? '' : item.slice(0, i)) || `第${eps.length + 1}集`;
            const token = i < 0 ? item : item.slice(i + 1);
            if (!token) continue;
            eps.push(`${title.replace(/[$#]/g, '_')}$${token}`);
            // 记住线路信息，供 play 用 token 还原
            if (session.state.sourceMeta.size > 20000) session.state.sourceMeta.clear();
            session.state.sourceMeta.set(token, {
                name: meta.name,
                code: meta.code,
                parseApi: meta.parseApi,
                parseSecret: meta.parseSecret,
                extraParseApi: meta.extraParseApi,
                userAgent: meta.userAgent,
                headers: meta.headers,
                linkFeatures: meta.linkFeatures,
                unLinkFeatures: meta.unLinkFeatures,
                parseAfterConfigEnable: meta.parseAfterConfigEnable,
                parseAfterConfigFeatures: meta.parseAfterConfigFeatures,
                parseAfterConfigUserAgent: meta.parseAfterConfigUserAgent,
                parseAfterConfigHeaders: meta.parseAfterConfigHeaders,
            });
        }
        if (!eps.length) continue;
        const name = clean(meta.name || meta.code || `线路${lines.length + 1}`) || `线路${lines.length + 1}`;
        lines.push({name: name.replace(/[$#]/g, ' '), urls: eps.join('#')});
    }
    const valid = lines.filter((l) => l.name && l.urls);
    const out = {
        vod_id: asId(info.vod_id),
        vod_name: clean(info.vod_name),
        vod_pic: clean(info.vod_pic || info.vod_pic_thumb),
        vod_remarks: clean(info.vod_remarks),
        vod_year: clean(info.vod_year),
        vod_area: clean(info.vod_area),
        vod_lang: clean(info.vod_lang),
        vod_actor: clean(info.vod_actor),
        vod_director: clean(info.vod_director),
        vod_content: clean(info.vod_content || info.vod_blurb),
    };
    if (valid.length) {
        out.vod_play_from = valid.map((l) => l.name).join('$$$');
        out.vod_play_url = valid.map((l) => l.urls).join('$$$');
    }
    return out;
}

/** 构造播放请求头（bundle ty0/Xur） */
function buildPlayHeader(meta, url) {
    const header = {};
    for (const line of String(meta.headers || '').split('\n')) {
        const s = line.trim();
        const i = s.indexOf(':');
        if (i > 0) header[s.slice(0, i).trim()] = s.slice(i + 1).trim();
    }
    header['User-Agent'] = clean(meta.userAgent) || UA;
    if (meta.parseAfterConfigEnable && featureMatch(meta.parseAfterConfigFeatures, url)) {
        const extra = {};
        for (const line of String(meta.parseAfterConfigHeaders || '').split('\n')) {
            const s = line.trim();
            const i = s.indexOf(':');
            if (i > 0) extra[s.slice(0, i).trim()] = s.slice(i + 1).trim();
        }
        if (clean(meta.parseAfterConfigUserAgent)) extra['User-Agent'] = clean(meta.parseAfterConfigUserAgent);
        Object.assign(header, extra);
    }
    return header;
}

const featureMatch = (features, url) =>
    String(features || '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
        .some((s) => String(url || '').toLowerCase().includes(s));

/** 是否需要走解析接口（bundle Zur） */
function needParse(meta, url) {
    if (clean(meta.parseApi)) return true;
    const u = String(url || '').toLowerCase();
    if (featureMatch(meta.linkFeatures, u)) return false;
    return featureMatch(meta.unLinkFeatures, u);
}

/** 调用解析接口（bundle elr/cy0） */
async function fetchViaParse(apiUrl, header) {
    let target = apiUrl;
    for (let hop = 0; hop < 3; hop++) {
        let res;
        try {
            res = await req.get(target, {headers: {Accept: '*/*', ...header}, timeout: 8000, responseType: 'text', validateStatus: () => true});
        } catch (_) {
            return null;
        }
        const loc = res.headers?.location;
        if ([301, 302, 303, 307, 308].includes(res.status) && loc) {
            try {
                target = new URL(loc, target).toString();
                continue;
            } catch (_) {
                return null;
            }
        }
        try {
            const j = JSON.parse(String(res.data || '').replace(/^\uFEFF/, ''));
            return {
                code: j.code === undefined || j.code === null ? '' : String(j.code),
                url: j.url ? String(j.url) : '',
                encryption: j.encryption === undefined || j.encryption === null ? 0 : Number(j.encryption),
            };
        } catch (_) {
            return null;
        }
    }
    return null;
}

/** 播放（bundle play） */
async function resolvePlay(body) {
    const id = clean(body?.id);
    if (!id) throw new Error('秒看播放参数为空');
    await session.ensureSession();
    const token = id.split('||')[0];
    const ticketData = await session.api('POST', '/api/v1/vod/ticket', {token});
    const decoded = decodeTicket(ticketData?.ticket);
    const url = clean(decoded?.url);
    const meta = lineMeta(token, decoded);
    const header = buildPlayHeader(meta, url);

    if (needParse(meta, url)) {
        if (Number(meta.parseSecret) === 1) throw new Error('该线路需要解析密钥（服务端置 parse_secret=1）');
        const candidates = [];
        const add = (apiUrl) => {
            let u = clean(apiUrl);
            if (!u) return;
            if (!/^https?:\/\//i.test(u)) u = u.startsWith('/') ? HOSTS[0] + u : '';
            if (u && !candidates.includes(u)) candidates.push(u);
        };
        add(meta.parseApi);
        for (const line of String(meta.extraParseApi || '').split('\n')) add(line);
        let lastErr;
        for (const candidate of candidates) {
            try {
                const r = await fetchViaParse(candidate, header);
                if (!r) throw new Error('解析接口响应为空');
                if (Number(r.encryption) === 1) throw new Error('解析结果被加密');
                const realUrl = normalizeUrl(r.url);
                if (!realUrl) throw new Error('解析结果为空');
                return {parse: 0, url: realUrl, header: buildPlayHeader(meta, realUrl), format: formatOf(realUrl)};
            } catch (err) {
                lastErr = err;
            }
        }
        if (isMediaUrl(url)) return {parse: 0, url, header, format: formatOf(url)};
        if (candidates.length) return {parse: 1, url: candidates[0] + url, header};
        throw lastErr || new Error('秒看解析接口为空');
    }
    return {parse: 0, url, header, format: formatOf(url)};
}

const formatOf = (url) => {
    const u = String(url || '').toLowerCase();
    if (u.includes('.m3u8')) return 'application/vnd.apple.mpegurl';
    if (u.includes('.mp4')) return 'video/mp4';
};

/* ------------------------------ 缓存 + 业务加载 ------------------------------ */

const cache = new Map();
const pending = new Map();
async function memo(key, ttl, producer) {
    const hit = cache.get(key);
    if (hit && Date.now() < hit.expires) return hit.value;
    if (pending.has(key)) return pending.get(key);
    const task = producer().then((value) => {
        cache.set(key, {value, expires: Date.now() + ttl});
        while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
        return value;
    }).finally(() => pending.delete(key));
    pending.set(key, task);
    return task;
}

/** 简单类型筛选值（供 search/category 使用） */
function pickFilter(picked, key) {
    const v = picked?.[key];
    if (v == null || v === '') return '';
    if (typeof v === 'object') return clean(v.v ?? v[key] ?? '');
    return clean(v);
}

/* ------------------------------ 路由 ------------------------------ */

function registerRoutes(app) {
    app.post('/init', async () => {
        await session.ensureSession();
        return {};
    });

    app.post('/home', async () => {
        const filters = Object.fromEntries(CLASSES.map((c) => [c.type_id, FILTERS]));
        return {class: CLASSES.slice(), filters};
    });

    app.post('/homeVod', async () => {
        return {list: (await categoryList({id: '1', page: 1})).list.slice(0, PAGE_SIZE)};
    });

    app.post('/filters', async (request) => {
        const id = asId(request.body?.id ?? request.body?.tid);
        return {filters: CLASSES.some((c) => c.type_id === id) ? FILTERS : []};
    });

    app.post('/category', async (request) => categoryList(request.body || {}));

    app.post('/search', async (request) => {
        const body = request.body || {};
        const page = pageOf(body);
        const wd = clean(body.wd ?? body.keyword ?? body.key);
        if (!wd) return pageResult({page, pagecount: page, limit: PAGE_SIZE, total: 0, list: []});
        return memo(`search:${wd}:${page}`, LIST_TTL, async () => {
            await session.ensureSession();
            const data = await session.api('GET', '/api/v1/search', {
                wd,
                page: String(page),
                page_size: String(PAGE_SIZE),
            });
            const pagination = data?.pagination || {};
            return pageResult({
                page,
                pagecount: posInt(pagination.total_pages ?? pagination.totalPages) || page,
                limit: PAGE_SIZE,
                total: posInt(pagination.total),
                list: mapVideos(data?.hits),
            });
        });
    });

    app.post('/detail', async (request) => {
        const raw = Array.isArray(request.body?.id) ? request.body.id : [request.body?.id];
        const ids = [...new Set(raw.map(asId).filter(Boolean))];
        if (!ids.length) return {list: []};
        await session.ensureSession();
        const list = await Promise.all(
            ids.map(async (id) => {
                try {
                    const data = await session.api('GET', '/api/v1/video/detail', {id});
                    return mapDetail(data);
                } catch (_) {
                    return null;
                }
            })
        );
        return {list: list.filter((v) => v && v.vod_id && v.vod_name)};
    });

    app.post('/play', (request) => resolvePlay(request.body || {}));
}

/** 分类列表（category + 筛选） */
async function categoryList(body) {
    const page = pageOf(body);
    const id = asId(body.id ?? body.tid) || '1';
    const picked = body.filters || body.extend || {};
    const params = {
        type_id: id,
        year: pickFilter(picked, 'year'),
        area: pickFilter(picked, 'area'),
        lang: pickFilter(picked, 'lang'),
        class: pickFilter(picked, 'class') || pickFilter(picked, 'sub'),
        sort: pickFilter(picked, 'sort') || 'time',
        page: String(page),
        page_size: String(PAGE_SIZE),
    };
    return memo(`category:${JSON.stringify(params)}`, LIST_TTL, async () => {
        await session.ensureSession();
        const data = await session.api('GET', '/api/v1/category/videos', params);
        const pagination = data?.pagination || {};
        const list = mapVideos(data?.videos);
        return pageResult({
            page,
            pagecount: posInt(pagination.total_pages ?? pagination.totalPages) || (list.length >= PAGE_SIZE ? page + 1 : page),
            limit: PAGE_SIZE,
            total: posInt(pagination.total),
            list,
        });
    });
}

export default {
    meta: {key: 'juxiafan', name: '下饭', type: 3},
    api: registerRoutes,
};
