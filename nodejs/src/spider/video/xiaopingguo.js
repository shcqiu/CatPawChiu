/**
 * 苹果（xiaopingguo）— 从「豆儿」包同名实现移植。
 *
 * 协议与 AppV7 完全不同，是一套自研 App 壳：
 *  1) 域名发现：读 5 个腾讯云 COS 上的 app_xpg_android.txt（JSON {enabled,domain}）拿到当前 API 主机
 *  2) 取公钥：POST /api/v5/find/app/zone（protobuf），RSA 加密时间戳+随机串，响应里拼出 SPKI 公钥
 *  3) 业务请求：/api/ex/v3/* 走 JSON、/api/proto/v5/* 走 protobuf
 *     每个请求头带 publicParams（时间戳 + 随机串 + RSA 签名 + AES 校验位）
 *  4) 响应：AES-128/256-ECB 双层解密（JSON 接口），protobuf 里 code!=200 视为失败
 *
 * 全部用 Node 原生 crypto 实现，不引 protobuf runtime / 第三方签名库。
 */
import crypto from 'node:crypto';
import req from '../../util/req.js';

/* ------------------------------ 常量（与上游一致） ------------------------------ */

const APP_NAME = '小苹果影视';
const PKG = 'com.hhkxxl.xcydzkj';
const APP_VERSION_NAME = '1.0.0.8';
const APP_VERSION_CODE = '1008';
/** 域名发现发布入口（任一可用即可） */
const BOOT_URLS = [
    'https://xpgandroid01-1372779881.cos.ap-guangzhou.myqcloud.com/app_xpg_android.txt',
    'https://xpgandroid02-1372779881.cos.ap-hongkong.myqcloud.com/app_xpg_android.txt',
    'https://xpgandroid03-1372779881.cos.ap-beijing.myqcloud.com/app_xpg_android.txt',
    'https://xpgandroid04-1372779881.cos.ap-shanghai.myqcloud.com/app_xpg_android.txt',
    'https://xpgandroid05-1372779881-1372779881.cos.ap-chengdu.myqcloud.com/app_xpg_android.txt',
];
/** 取公钥时用的 RSA 公钥（PEM 去头尾的 base64） */
const ZONE_PUBKEY =
    'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCr8SzZhjYy+rsya1K09t8d2K50pWFoBkgUqMpKOiW+3IEVKd4eTdvg9RSOjQ82kypL6R9BnsmrS1V8s4PVDwjQbUtYhTPPC9Hz16qY7rpD6m0d2vr09/UpWQ5uOy9PR0QTrsioveZ+DIe9jc3C+zBCu/kZSY/R8stwJoiitki3gwIDAQAB';
/** JSON 接口解密用（第二层） */
const JSON_AES_KEY = 'OC1A06E197EF10CF3F6058CA7A803B5E';
/** 生成公共参数签名的种子 */
const SIGN_SEED = '3074B8EEC7FB7633C8E922DA21F22167######11A46E0A4C09009FBBEEA1ABAB26D03B98C8DB13';
const SIGN_AES_KEY = '11GK2we32144LO&hilUITB)FMd1khdaF';
/** 拼公钥时要跳过的字段号 */
const ZONE_SKIP_FIELD = 2;
const USER_AGENT = 'okhttp/3.12.11';
const PAGE_SIZE = 20;
const HOST_TTL = 600 * 1e3; // 主机缓存 10 分钟
const KEY_TTL = 1800 * 1e3; // 公钥缓存 30 分钟
const HOME_TTL = 300 * 1e3;
const LIST_TTL = 60 * 1e3;
const CACHE_MAX = 64;
const MAX_BODY = 4 * 1024 * 1024;
/** 首页筛选字段映射 */
const FILTER_FIELDS = [
    {key: 'class', property: 'movieClass', param: 'vodClass', name: '类型'},
    {key: 'area', property: 'area', param: 'vodArea', name: '地区'},
    {key: 'lang', property: 'lang', param: 'vodLang', name: '语言'},
    {key: 'year', property: 'year', param: 'vodYear', name: '年份'},
    {key: 'extend_sort', property: 'extendSort', param: 'vodOrderBy', name: '排序'},
];

/**
 * 签名用密钥：把种子拼成串后 AES-ECB 加密再 base64，取首尾 16 位大写。
 * 上游每次进程启动算一次，这里同样只算一次。
 */
const SIGN_KEY = (() => {
    const raw = Buffer.from(
        aesEcbEncrypt(`${SIGN_SEED}~~~~~~${PKG}>>>+++${APP_VERSION_CODE}`, SIGN_AES_KEY)
    ).toString('base64');
    return (raw.slice(0, 16) + raw.slice(-16)).toUpperCase();
})();

/* ------------------------------ 基础工具 ------------------------------ */

/** AES-ECB 加密 → base64（密钥长度决定 AES-128/192/256） */
function aesEcbEncrypt(text, key) {
    const cipher = crypto.createCipheriv(`aes-${Buffer.byteLength(key) * 8}-ecb`, Buffer.from(key), null);
    return Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]).toString('base64');
}

/** AES-ECB 解密 base64 → utf8 */
function aesEcbDecrypt(text, key) {
    const decipher = crypto.createDecipheriv(`aes-${Buffer.byteLength(key) * 8}-ecb`, Buffer.from(key), null);
    return Buffer.concat([decipher.update(Buffer.from(text, 'base64')), decipher.final()]).toString('utf8');
}

/** 生成 n 位随机串（末位固定 "="），用于 nonce */
function randomToken(len) {
    const pool = '1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
    let out = '';
    while (out.length < len - 1) {
        const ch = pool[crypto.randomInt(pool.length)];
        if (!out.includes(ch)) out += ch;
    }
    return `${out}=`;
}

/** RSA 公钥加密（PKCS1）→ base64 */
function rsaEncrypt(text, publicKeyB64) {
    const key = crypto.createPublicKey({key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki'});
    return crypto
        .publicEncrypt({key, padding: crypto.constants.RSA_PKCS1_PADDING}, Buffer.from(String(text)))
        .toString('base64');
}

/* ------------------------------ protobuf 极简编解码 ------------------------------ */

function encodeVarint(value) {
    let v = BigInt(value);
    if (v < 0n) throw new Error('苹果 Protobuf 整数不能为负数');
    const out = [];
    while (v >= 128n) {
        out.push(Number(v & 127n) | 128);
        v >>= 7n;
    }
    out.push(Number(v));
    return Buffer.from(out);
}

/** fields: [[fieldNo, value|Buffer|string], ...] */
function encodeMessage(fields) {
    return Buffer.concat(
        fields.map(([no, value]) => {
            if (typeof value === 'number' || typeof value === 'bigint') {
                return Buffer.concat([encodeVarint(no * 8), encodeVarint(value)]);
            }
            const buf = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
            return Buffer.concat([encodeVarint(no * 8 + 2), encodeVarint(buf.length), buf]);
        })
    );
}

/** 解码 → Map<fieldNo, value[]> */
function decodeMessage(input) {
    const buf = Buffer.from(input || []);
    const fields = new Map();
    let pos = 0;

    const readVarint = () => {
        let value = 0n;
        for (let i = 0; i < 10 && pos < buf.length; i++) {
            const byte = buf[pos++];
            if (i === 9 && byte > 1) break;
            value |= BigInt(byte & 127) << BigInt(i * 7);
            if (!(byte & 128)) return value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
        }
        throw new Error('苹果 Protobuf varint 截断或溢出');
    };

    while (pos < buf.length) {
        const tag = Number(readVarint());
        const fieldNo = Math.floor(tag / 8);
        const wire = tag % 8;
        if (!Number.isSafeInteger(tag) || fieldNo < 1 || fieldNo > 536870911) {
            throw new Error('苹果 Protobuf 字段无效');
        }
        let value;
        if (wire === 0) {
            value = readVarint();
        } else {
            const len = wire === 2 ? Number(readVarint()) : wire === 1 ? 8 : wire === 5 ? 4 : -1;
            if (len < 0) throw new Error('苹果 Protobuf wire type 无效');
            if (!Number.isSafeInteger(len) || pos + len > buf.length) throw new Error('苹果 Protobuf 字段截断');
            value = buf.subarray(pos, pos + len);
            pos += len;
        }
        if (!fields.has(fieldNo)) fields.set(fieldNo, []);
        fields.get(fieldNo).push(value);
    }
    return fields;
}

const fieldRaw = (msg, no) => msg.get(no)?.[0];
const fieldStr = (msg, no) => (Buffer.isBuffer(fieldRaw(msg, no)) ? fieldRaw(msg, no).toString('utf8') : '');
const fieldInt = (msg, no) => {
    const v = fieldRaw(msg, no);
    return typeof v === 'number' || typeof v === 'bigint' ? v : 0;
};

/* ------------------------------ 通用清洗 ------------------------------ */

const clean = (v) => String(v ?? '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").trim();
/** 只保留正整数 ID */
const asId = (v) => (/^[1-9]\d*$/.test(String(v ?? '').trim()) ? String(v).trim() : '');
const pageOf = (body) => Math.max(1, Number.parseInt(body?.page ?? body?.pg, 10) || 1);
/** 参数编码后去掉开头的 "v=" */
const encodeParam = (v) => new URLSearchParams([['v', String(v)]]).toString().slice(2);

function apiError(code) {
    const err = new Error(`苹果接口返回 ${code}`);
    err.code = code;
    return err;
}

/** 解 protobuf 外层信封：字段1=状态码，字段3=业务数据 */
function unwrapProto(buffer) {
    const msg = decodeMessage(buffer);
    const code = Number(fieldInt(msg, 1));
    if (code !== 200) throw apiError(code);
    const data = fieldRaw(msg, 3);
    if (data !== undefined && !Buffer.isBuffer(data)) throw new Error('苹果接口数据格式无效');
    return data || Buffer.alloc(0);
}

/** 解 JSON 接口：明文直接 JSON，否则 AES 双层解密 */
function unwrapJson(payload) {
    if (Number(payload?.code) !== 200) throw apiError(Number(payload?.code) || '无效状态');
    if (typeof payload.data !== 'string') return payload.data;
    try {
        return JSON.parse(payload.data);
    } catch (_) {
        /* 落到解密分支 */
    }
    try {
        return JSON.parse(aesEcbDecrypt(aesEcbDecrypt(payload.data, SIGN_KEY), JSON_AES_KEY));
    } catch (_) {
        throw new Error('苹果接口数据解密或 JSON 格式无效');
    }
}

/** protobuf 接口的请求体：字段1/2=签名分片，3=随机串，4=时间戳，5=nonce */
function buildProtoBody(params) {
    const query = Object.entries(params)
        .filter(([, v]) => v != null && String(v) !== '')
        .map(([k, v]) => `${k}=${String(v).replace(/[&\r\n\0]/g, ' ')}`)
        .join('&');
    const ts = Date.now();
    const nonce = randomToken(8);
    const sig = nonce + aesEcbEncrypt(query + ts, SIGN_KEY);
    return encodeMessage([
        [1, sig.slice(0, 20)],
        [2, sig.slice(20)],
        [3, randomToken(20)],
        [4, ts],
        [5, nonce],
    ]);
}

/* ------------------------------ 会话（主机 + 公钥） ------------------------------ */

function createSession() {
    const uuid = crypto.randomBytes(8).toString('hex').toUpperCase();
    const state = {
        host: '',
        hostExpires: 0,
        hostPending: null,
        publicKey: '',
        keyHost: '',
        keyExpires: 0,
        keyPending: null,
        revision: 0,
    };

    const sessionChanged = () =>
        Object.assign(new Error('苹果初始化状态已变化'), {code: 'XPG_SESSION_CHANGED'});

    /** 公共参数：设备指纹 + 包信息 */
    const publicParams = () => ({
        country: 'CN',
        vName: APP_VERSION_NAME,
        vApp: APP_VERSION_CODE,
        pkg: PKG,
        uuid,
        udid: uuid,
        androidID: uuid,
        appName: encodeParam(APP_NAME),
        plat: 'android',
        vOs: '11',
        _vOsCode: 30,
        cpu: 'arm64-v8a',
        tenantId: '*',
        chid: '10000',
        young: 0,
        v: 1,
        device: 0,
    });

    /** 让主机/公钥缓存失效；hard=false 时只清公钥，保留主机 */
    function invalidate(host, rev, hard = false) {
        if (rev !== state.revision || (host && host !== state.host)) return;
        state.revision++;
        state.publicKey = '';
        state.keyHost = '';
        state.keyExpires = 0;
        state.keyPending = null;
        if (!hard) {
            state.host = '';
            state.hostExpires = 0;
            state.hostPending = null;
        }
    }

    /** 从 COS 发布入口发现当前 API 主机 */
    async function resolveHost() {
        if (state.host && Date.now() < state.hostExpires) return state.host;
        if (state.hostPending) return state.hostPending;
        const rev = state.revision;
        const task = (async () => {
            for (const url of BOOT_URLS) {
                try {
                    const {data} = await req.get(url, {
                        headers: {'User-Agent': USER_AGENT},
                        timeout: 5000,
                        maxContentLength: 65536,
                    });
                    const info = typeof data === 'string' ? JSON.parse(data) : data;
                    if (info?.enabled === false) continue;
                    const parsed = new URL(String(info?.domain || '').trim());
                    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) continue;
                    if (state.revision !== rev) throw sessionChanged();
                    if (state.host !== parsed.origin) {
                        state.revision++;
                        state.publicKey = '';
                        state.keyExpires = 0;
                    }
                    state.host = parsed.origin;
                    state.hostExpires = Date.now() + HOST_TTL;
                    return state.host;
                } catch (err) {
                    if (err.code === 'XPG_SESSION_CHANGED') throw err;
                }
            }
            throw new Error('苹果域名发现失败，所有发布入口均不可用');
        })().finally(() => {
            if (state.hostPending === task) state.hostPending = null;
        });
        state.hostPending = task;
        return task;
    }

    /** 向当前主机换取响应加密用的 RSA 公钥 */
    async function resolvePublicKey(host) {
        if (state.publicKey && state.keyHost === host && Date.now() < state.keyExpires) return state.publicKey;
        if (state.keyPending?.host === host) return state.keyPending.promise;
        const rev = state.revision;
        const task = (async () => {
            const ts = Date.now();
            const nonce = randomToken(16);
            const body = encodeMessage([
                [1, ts],
                [2, rsaEncrypt(`${ts}${nonce}`, ZONE_PUBKEY)],
                [3, randomToken(16)],
                [4, nonce],
                [5, randomToken(16)],
            ]);
            const {data} = await req.post(`${host}/api/v5/find/app/zone`, body, {
                headers: {
                    'User-Agent': USER_AGENT,
                    'Content-Type': 'application/x-protobuf',
                    publicParams: JSON.stringify(publicParams()),
                },
                responseType: 'arraybuffer',
                timeout: 12000,
                maxContentLength: MAX_BODY,
            });
            const msg = decodeMessage(unwrapProto(data));
            const pub = [1, 2, 3, 4, 5]
                .filter((n) => n !== ZONE_SKIP_FIELD)
                .map((n) => fieldStr(msg, n))
                .join('');
            try {
                crypto.createPublicKey({key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki'});
            } catch (_) {
                throw new Error('苹果公钥响应无效');
            }
            if (state.host !== host || state.revision !== rev) throw sessionChanged();
            state.publicKey = pub;
            state.keyHost = host;
            state.keyExpires = Date.now() + KEY_TTL;
            return pub;
        })().finally(() => {
            if (state.keyPending?.promise === task) state.keyPending = null;
        });
        state.keyPending = {host, promise: task};
        return task;
    }

    /** 业务请求头 */
    function buildHeaders(publicKey, asJson = false) {
        const ts = Date.now();
        const nonce = randomToken(16);
        const proof = aesEcbEncrypt(`${ts}${nonce}`, JSON_AES_KEY);
        return {
            'User-Agent': USER_AGENT,
            'Content-Type': asJson ? 'application/json' : 'application/x-protobuf',
            Accept: asJson ? 'application/json' : 'application/x-protobuf',
            publicParams: JSON.stringify({
                ...publicParams(),
                timestamp: ts,
                random_str: nonce,
                sig: rsaEncrypt(`${ts}${nonce}${APP_VERSION_CODE}`, publicKey),
                sig2: proof.slice(0, 8),
                sig3: proof.slice(8),
            }),
        };
    }

    /** 带一次重试的请求编排：主机或公钥变了就重来 */
    async function withRetry(run) {
        for (let attempt = 0; attempt < 2; attempt++) {
            let host;
            let rev = state.revision;
            try {
                host = await resolveHost();
                rev = state.revision;
                const pub = await resolvePublicKey(host);
                if (state.host !== host || state.revision !== rev) throw sessionChanged();
                return await run(host, pub, rev);
            } catch (err) {
                const status = err.response?.status || err.code;
                const authFailed = status === 401 || status === 403;
                const changed = status === 'XPG_SESSION_CHANGED';
                const retriable =
                    changed ||
                    authFailed ||
                    Number(status) >= 500 ||
                    ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'ENOTFOUND', 'ERR_NETWORK'].includes(status);
                if (!attempt && retriable) {
                    if (!changed) invalidate(host, rev, authFailed);
                    continue;
                }
                throw String(err.message).startsWith('苹果')
                    ? err
                    : new Error(`苹果接口请求失败（${status || 'protocol'}）`);
            }
        }
        return undefined;
    }

    /** asJson=true 走 JSON 接口，否则走 protobuf */
    function call(path, params, asJson = false) {
        return withRetry(async (host, pub, rev) => {
            const config = {headers: buildHeaders(pub, asJson), timeout: 12000, maxContentLength: MAX_BODY};
            const res = asJson
                ? await req.get(host + path, config)
                : await req.post(host + path, buildProtoBody(params), {...config, responseType: 'arraybuffer'});
            if (state.host !== host || state.revision !== rev) throw sessionChanged();
            return asJson ? unwrapJson(res.data) : unwrapProto(res.data);
        });
    }

    return {
        init: () => withRetry(async () => ({})),
        getJson: (path) => call(path, null, true),
        postProto: (path, params) => call(path, params),
        revision: () => state.revision,
    };
}

/* ------------------------------ 数据映射 ------------------------------ */

/** 封面：字段2 是嵌套消息，2/1 两个位置都试一遍 */
function pickCover(msg) {
    const nested = fieldRaw(msg, 2);
    if (!Buffer.isBuffer(nested)) return '';
    const inner = decodeMessage(nested);
    return fieldStr(inner, 2) || fieldStr(inner, 1);
}

/** 列表项（protobuf，字段号与上游一致） */
function mapListVod(raw) {
    const m = decodeMessage(raw);
    return {
        vod_id: asId(fieldInt(m, 3)),
        vod_name: clean(fieldStr(m, 5)),
        vod_pic: pickCover(m),
        vod_remarks: clean(fieldStr(m, 13)),
        vod_area: clean(fieldStr(m, 1)),
        vod_year: String(fieldInt(m, 14) || ''),
        vod_actor: clean(fieldStr(m, 12)),
        vod_director: clean(fieldStr(m, 7)),
        vod_class: clean(fieldStr(m, 15)),
        vod_content: clean(fieldStr(m, 4)),
    };
}

/** 列表响应 → 统一分页结构 */
function mapListPage(buffer, page) {
    const msg = decodeMessage(buffer);
    const list = (msg.get(1) || []).map(mapListVod).filter((v) => v.vod_id && v.vod_name);
    const total = Number(fieldInt(msg, 16));
    return {
        page,
        pagecount: total > 0 ? Math.ceil(total / PAGE_SIZE) : list.length >= PAGE_SIZE ? page + 1 : page,
        limit: PAGE_SIZE,
        total: total > 0 ? total : (page - 1) * PAGE_SIZE + list.length,
        list,
    };
}

/** 首页区块里的 vodList 项（JSON） */
function mapHomeVod(v) {
    return {
        vod_id: asId(v?.id),
        vod_name: clean(v?.name),
        vod_pic: clean(v?.coverImage?.thumbnailPath || v?.coverImage?.path),
        vod_remarks: clean(v?.remark),
        vod_area: clean(v?.area),
        vod_year: String(v?.year || ''),
        vod_actor: clean(v?.actor),
        vod_director: clean(v?.director),
        vod_content: clean(v?.intro || v?.brief),
    };
}

/** typeExtend 响应 → 筛选组 */
function mapFilters(payload) {
    return FILTER_FIELDS.filter(
        (f) => typeof payload?.[f.property] === 'string' && payload[f.property].trim()
    ).map((f) => ({
        key: f.key,
        name: f.name,
        init: '',
        value: [
            {n: '全部', v: ''},
            ...[...new Set(payload[f.property].split(',').map(clean).filter(Boolean))].map((v) => ({n: v, v})),
        ],
    }));
}

/** 详情：字段29 是线路/剧集数组 */
function mapDetail(buffer) {
    const m = decodeMessage(buffer);
    const out = {
        vod_id: asId(fieldInt(m, 4)),
        vod_name: clean(fieldStr(m, 9)),
        vod_pic: pickCover(m),
        type_name: clean(fieldStr(m, 13)),
        vod_area: clean(fieldStr(m, 1)),
        vod_year: String(fieldInt(m, 18) || ''),
        vod_actor: clean(fieldStr(m, 25)),
        vod_director: clean(fieldStr(m, 12)),
        vod_remarks: clean(fieldStr(m, 26)),
        vod_content: clean(fieldStr(m, 6) || fieldStr(m, 7)),
    };

    const lines = new Map();
    const usedNames = new Set();
    for (const raw of m.get(29) || []) {
        const ep = decodeMessage(raw);
        const path = fieldStr(ep, 4);
        if (!path) continue;
        const lineKey = fieldStr(ep, 9);
        const fallback = clean(fieldStr(ep, 10)) || lineKey || APP_NAME;
        const groupKey = lineKey || fallback;
        if (!lines.has(groupKey)) {
            const base = fallback.replace(/[$#]/g, '_');
            let name = base;
            let seq = 2;
            while (usedNames.has(name)) name = `${base} (${seq++})`;
            usedNames.add(name);
            lines.set(groupKey, {name, episodes: [], paths: new Set()});
        }
        const line = lines.get(groupKey);
        if (line.paths.has(path)) continue;
        line.paths.add(path);

        const episode = Number(fieldInt(ep, 13));
        const season = Number(fieldInt(ep, 12));
        let title = clean(fieldStr(ep, 2) || fieldStr(ep, 3));
        if (/^\d+$/.test(title)) title = `第${title.padStart(2, '0')}集`;
        if (!title) title = `第${String(episode || line.episodes.length + 1).padStart(2, '0')}集`;
        const id = Buffer.from(JSON.stringify({vodPlayFrom: lineKey, playUrl: path})).toString('base64url');
        line.episodes.push({title: title.replace(/[$#]/g, '_'), id, season, episode});
    }

    for (const line of lines.values()) {
        line.episodes.sort((a, b) => a.season - b.season || (a.episode && b.episode ? a.episode - b.episode : 0));
    }
    const groups = [...lines.values()];
    out.vod_play_from = groups.map((g) => g.name).join('$$$');
    out.vod_play_url = groups
        .map((g) =>
            g.episodes
                .map((e) => `${e.title}$${e.id}`)
                .join('#')
        )
        .join('$$$');
    return out;
}

/** 播放：拿线路地址换可用直链 */
async function resolvePlay(session, body) {
    let payload;
    try {
        const id = String(body?.id || '');
        if (!id || id.length > 32768 || !/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('bad id');
        payload = JSON.parse(Buffer.from(id, 'base64url').toString('utf8'));
        if (typeof payload?.playUrl !== 'string' || !payload.playUrl || typeof payload?.vodPlayFrom !== 'string') {
            throw new Error('bad payload');
        }
    } catch (_) {
        return {parse: 0, url: '', msg: '无效播放 ID'};
    }

    const raw = await session.postProto('/api/proto/v5/videoUsableUrl', {
        vodPlayFrom: encodeParam(payload.vodPlayFrom),
        playUrl: encodeParam(payload.playUrl),
    });
    const msg = decodeMessage(raw);
    const url = fieldStr(msg, 1);
    try {
        if (!['http:', 'https:'].includes(new URL(url).protocol)) throw new Error('bad url');
    } catch (_) {
        return {parse: 0, url: '', msg: '当前线路未返回播放地址'};
    }

    const header = {'User-Agent': USER_AGENT};
    for (const rawHeader of msg.get(6) || []) {
        const h = decodeMessage(rawHeader);
        const name = fieldStr(h, 1);
        if (!name) continue;
        if (name.toLowerCase() === 'user-agent') delete header['User-Agent'];
        header[name] = fieldStr(h, 2);
    }
    return {parse: 0, jx: 0, url, header};
}

/* ------------------------------ 缓存 ------------------------------ */

function createCache() {
    const done = new Map();
    const pending = new Map();

    function read(key) {
        const hit = done.get(key);
        if (!hit || hit.revision !== session.revision() || Date.now() >= hit.expires) {
            done.delete(key);
            return undefined;
        }
        done.delete(key);
        done.set(key, hit); // LRU：命中后挪到队尾
        return hit;
    }

    async function memo(key, ttl, producer) {
        await session.init();
        const hit = read(key);
        if (hit) return hit.value;
        const rev = session.revision();
        const inflight = pending.get(key);
        if (inflight?.revision === rev) return inflight.promise;
        const slot = {revision: rev};
        const promise = producer()
            .then((value) => {
                if (session.revision() === rev && pending.get(key) === slot) {
                    done.delete(key);
                    done.set(key, {revision: rev, value, expires: Date.now() + ttl});
                    while (done.size > CACHE_MAX) done.delete(done.keys().next().value);
                }
                return value;
            })
            .finally(() => {
                if (pending.get(key) === slot) pending.delete(key);
            });
        slot.promise = promise;
        pending.set(key, slot);
        return promise;
    }

    return {read, memo};
}

const session = createSession();
const cache = createCache();

/** 分类筛选（typeExtend） */
function filtersOf(typeId) {
    return cache.memo(`filters:${typeId}`, HOME_TTL, async () =>
        mapFilters(await session.getJson(`/api/ex/v3/drama/typeExtend?cate=${typeId}`))
    );
}

let homeCache = null;
let homeExpires = 0;
let homeRevision = -1;
let homePending = null;

/** 首页：tag/list 里 mode=1 是分类，mode=2 是推荐区块 */
async function loadHome() {
    await session.init();
    if (homeCache && Date.now() < homeExpires && homeRevision === session.revision()) return homeCache;
    if (homePending) return homePending;

    const task = (async () => {
        const tags = await session.getJson('/api/ex/v3/security/tag/list');
        if (!Array.isArray(tags)) throw new Error('苹果首页分类数据格式无效');
        const classes = [
            ...new Map(
                tags
                    .filter((t) => Number(t?.state) === 1 && Number(t?.mode) === 1 && asId(t?.typeId) && clean(t?.name))
                    .map((t) => [String(t.typeId), {type_id: String(t.typeId), type_name: clean(t.name)}])
            ).values(),
        ];
        const blocks = tags
            .filter((t) => Number(t?.state) === 1 && Number(t?.mode) === 2)
            .flatMap((t) => (Array.isArray(t.sections) ? t.sections : []).flatMap((s) => (Array.isArray(s?.vodList) ? s.vodList : [])))
            .map(mapHomeVod)
            .filter((v) => v.vod_id && v.vod_name);
        const list = [...new Map(blocks.map((v) => [v.vod_id, v])).values()].slice(0, PAGE_SIZE);
        homeCache = {class: classes, list};
        homeExpires = Date.now() + HOME_TTL;
        homeRevision = session.revision();
        return homeCache;
    })().finally(() => {
        if (homePending === task) homePending = null;
    });

    homePending = task;
    return task;
}

/* ------------------------------ 路由 ------------------------------ */

function registerRoutes(app) {
    app.post('/init', () => session.init());

    app.post('/home', async (request) => {
        const home = await loadHome();
        const filters = {};
        // deferFilters：先只回分类，筛选项由前端按需再拉，首页能快 2~3 秒
        if (request.body?.deferFilters === true) {
            const waiting = [];
            for (const c of home.class) {
                const hit = cache.read(`filters:${c.type_id}`);
                if (hit) {
                    if (hit.value.length) filters[c.type_id] = hit.value;
                } else {
                    filters[c.type_id] = [{key: 'class', name: '类型', init: '', value: [{n: '全部', v: ''}]}];
                    waiting.push(c.type_id);
                }
            }
            return {...home, filters, filters_pending: waiting};
        }
        await Promise.all(
            home.class.map(async (c) => {
                try {
                    const f = await filtersOf(c.type_id);
                    if (f.length) filters[c.type_id] = f;
                } catch (_) {
                    /* 单个分类筛选项失败不影响首页 */
                }
            })
        );
        return {...home, filters};
    });

    app.post('/homeVod', async () => ({list: (await loadHome()).list}));

    app.post('/filters', async (request) => {
        const typeId = asId(request.body?.id ?? request.body?.tid);
        if (!typeId || !(await loadHome()).class.some((c) => c.type_id === typeId)) return {filters: []};
        return {filters: await filtersOf(typeId)};
    });

    app.post('/category', async (request) => {
        const body = request.body || {};
        const page = pageOf(body);
        const typeId = asId(body.id ?? body.tid);
        if (!typeId) return {page, pagecount: page, limit: PAGE_SIZE, total: 0, list: []};
        const picked = body.filters || body.extend || {};
        const params = {pagesize: String(PAGE_SIZE), typeId1: typeId, page: String(page)};
        for (const f of FILTER_FIELDS) if (picked[f.key]) params[f.param] = String(picked[f.key]);
        return cache.memo(`category:${JSON.stringify(params)}`, LIST_TTL, async () =>
            mapListPage(await session.postProto('/api/proto/v5/drama/category', params), page)
        );
    });

    app.post('/search', async (request) => {
        const body = request.body || {};
        const page = pageOf(body);
        const keyword = clean(body.wd ?? body.keyword);
        if (!keyword) return {page, pagecount: page, limit: PAGE_SIZE, total: 0, list: []};
        const raw = await session.postProto('/api/proto/v5/drama/search', {
            searchKeys: keyword,
            page: String(page),
            pagesize: String(PAGE_SIZE),
        });
        return mapListPage(raw, page);
    });

    app.post('/detail', async (request) => {
        const raw = Array.isArray(request.body?.id) ? request.body.id : [request.body?.id];
        const ids = [...new Set(raw.map(asId).filter(Boolean))];
        const list = await Promise.all(
            ids.map(async (id) => mapDetail(await session.postProto('/api/proto/v5/drama/getDetail', {id})))
        );
        return {list: list.filter((v) => v.vod_id && v.vod_name)};
    });

    app.post('/play', (request) => resolvePlay(session, request.body));
}

export default {
    meta: {key: 'xiaopingguo', name: '「直」苹果', type: 3},
    api: registerRoutes,
};
