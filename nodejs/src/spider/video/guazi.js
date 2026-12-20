import req from '../../util/req.js';
import crypto from 'node:crypto';
import CryptoJS from 'crypto-js';
import NodeRSA from 'node-rsa';
// 瓜子 3.0.6.5 / GZ0369。自动注册匿名设备，不使用手机或个人账号的会话。
const HOSTS = [
    'https://api.p76mu6jj.com',
    'https://api.rzk2tkr9.com',
    'https://sdapi.cvnfdfgq.com',
    'https://sdapi.xp835x6v.com',
    'https://sdapi.jgmewb4n.com',
    'https://api.nstpsw.com',
    'https://api.anctjd.com',
    'https://apinew.uozvr.com',
    'https://api.w32z7vtd.com',
    'https://api.6a7nnf7.com',
    'https://api.umygrx3.com',
    'https://api.rmedphk.com',
];
let hostIdx = 0;
let HOST = HOSTS[0];
const UA = 'okhttp/3.12.0';
const AES_KEY = 'mvXBSW7ekreItNsT';
const AES_IV = '2U3IrJL8szAKp0Fj';
const RSA_PRIVATE_KEY =
    'MIICdgIBADANBgkqhkiG9w0BAQEFAASCAmAwggJcAgEAAoGAe6hKrWLi1zQmjTT1' +
    'ozbE4QdFeJGNxubxld6GrFGximxfMsMB6BpJhpcTouAqywAFppiKetUBBbXwYsYU' +
    '1wNr648XVmPmCMCy4rY8vdliFnbMUj086DU6Z+/oXBdWU3/b1G0DN3E9wULRSwcK' +
    'ZT3wj/cCI1vsCm3gj2R5SqkA9Y0CAwEAAQKBgAJH+4CxV0/zBVcLiBCHvSANm0l7' +
    'HetybTh/j2p0Y1sTXro4ALwAaCTUeqdBjWiLSo9lNwDHFyq8zX90+gNxa7c5EqcW' +
    'V9FmlVXr8VhfBzcZo1nXeNdXFT7tQ2yah/odtdcx+vRMSGJd1t/5k5bDd9wAvYdI' +
    'DblMAg+wiKKZ5KcdAkEA1cCakEN4NexkF5tHPRrR6XOY/XHfkqXxEhMqmNbB9U34' +
    'saTJnLWIHC8IXys6Qmzz30TtzCjuOqKRRy+FMM4TdwJBAJQZFPjsGC+RqcG5UvVM' +
    'iMPhnwe/bXEehShK86yJK/g/UiKrO87h3aEu5gcJqBygTq3BBBoH2md3pr/W+hUM' +
    'WBsCQQChfhTIrdDinKi6lRxrdBnn0Ohjg2cwuqK5zzU9p/N+S9x7Ck8wUI53DKm8' +
    'jUJE8WAG7WLj/oCOWEh+ic6NIwTdAkEAj0X8nhx6AXsgCYRql1klbqtVmL8+95KZ' +
    'K7PnLWG/IfjQUy3pPGoSaZ7fdquG8bq8oyf5+dzjE/oTXcByS+6XRQJAP/5ciy1b' +
    'L3NhUhsaOVy55MHXnPjdcTX0FaLi+ybXZIfIQ2P4rb19mVq1feMbCXhz+L1rG8oa' +
    't5lYKfpe8k83ZA==';

const RSA_FALLBACK_KEY =
    "MIICdAIBADANBgkqhkiG9w0BAQEFAASCAl4wggJaAgEAAoGAY84O/lDZ2vP2Dm4h" +
    "eWNLATwTxqJzWan5P55ZFpD4gKZ8YlmsAGb4fsW6Atr5bon8SYi/FsYtfmPd0kwr" +
    "DMHGjxO5O9BXQKJOU6Q4iy4k4FES377ECyRC9j6fzOtEgzwoYklSCiKKFAswQ76Q" +
    "MX7ov9/mNrn2mLBpDoXNOpR4S2UCAwEAAQJ/U9G6xdshG8HH5FaZxlidpWvPMAM+" +
    "3Q7jRYq3Rzx5d5Ja5D5rNetExzNIBR3iXfOE7jzqPzYw/vTgVr2hahVTq8OttPK6" +
    "NDj8QoihtsCkYDjCT62b8m6AW44mbYPPu0r0PjQ2GsaNfvKtK4jcQN5BWEvc8KiF" +
    "Lr7J5eI/+eSDwQJBAMRyIRu0/IafvUXy5nwQ8R6unJMRTTS/xG0JL1/yj4pJFekl" +
    "xQNCB0KnYRkOtpIwBRGRGdS7wEWGtDP4H0i6KFECQQCCD8Vre/uJACvHLrmrs1XC" +
    "TjH6+XB93L9xultDl+jauvCA+LPfZE2s8Ya2I6rgNX/OFblyX/JL9dQpLDG/2MDV" +
    "AkEAmEo57HbURbFUVAPINmoT4stOypxhFAGOT1ENjv5F1NhvyfzjzHDFnCCSH5DO" +
    "bGoZo9KvCcI7fiq9TISQDBt04QJASlLO41RPcoPJgKJ/8dGioU3kG+KtWQ9ry4bO" +
    "HntR0qTfSSRWTcNY7Ap9i9ooDMYlydP6TJTttmC9o+WgbFxmHQJBALEk16V9C3bh" +
    "ni3Nh5XFZOJedKwfRWCILlE9kO9hJrfutJF2JUVP5rTu7m2CF53BmRCsIw6WVRai" +
    "Q4mctyMXOTs=";
const RESPONSE_AES_KEY = '8jhM5h6dezq4QifP';
const RESPONSE_AES_IV = 'tho3aAHJyZCWAfTG';
const HLS_KEY = Buffer.from('saIZXc4yMvq0Iz56', 'utf8');
const MAX_PLAYLIST_BYTES = 4 * 1024 * 1024;

// API Paths
const PATH_INDEX_LIST = '/App/IndexList/indexList';
const PATH_PLAY_INFO = '/App/IndexPlay/playInfo';
const PATH_VURL_SHOW = '/App/Resource/Vurl/show';
const PATH_VURL_DETAIL = '/App/Resource/VurlDetail/showOne';
const PATH_FIND_MORE = '/App/Index/findMoreVod';
const PATH_LOGIN = '/App/Authentication/Authenticator/login';
const PATH_REFRESH = '/App/Authentication/Authenticator/refresh';
const PATH_USER_INFO = '/App/UserInfo/getUserInfo';
const PATH_CONFIG = '/App/Resource/Config/showMap';
// 网页线：APP 线 vd.wmvbo.com 对服务端出口返回 403，网页线 CDN77 域名可代理
const WEB_API = 'https://haiwaiapi.1fc8ab0.com/Pc';
const PATH_WEB_PLAYLIST = '/Resource/GetOnePlayList';
const WEB_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Referer': 'https://gz360.tv/',
    'Origin': 'https://gz360.tv',
    'Content-Type': 'application/json',
};
// 本机代理出口端口（Karing 等），按顺序探测；数组为空表示只允许直连
const PROXY_PORTS = [3066, 3057, 3065, 3067];

const STATIC_KEYS = 'Qmxi5ciWXbQzkr7o+SUNiUuQxQEf8/AVyUWY4T/BGhcXBIUz4nOyHBGf9A4KbM0iKF3yp9M7WAY0rrs5PzdTAOB45plcS2zZ0wUibcXuGJ29VVGRWKGwE9zu2vLwhfgjTaaDpXo4rby+7GxXTktzJmxvneOUdYeHi+PZsThlvPI=';
// 新认证单独存放，保留原有 /guazi/auth 会话。
const DB_KEY = '/guazi/authenticator';
const TOKEN_TTL = 1800;

const CLASSES = [
    ['1', '电影'], ['2', '电视剧'], ['4', '动漫'], ['3', '综艺'], ['64', '短剧'],
];

function baseHeaders(host) {
    const h = {
        'Cache-Control': 'no-cache',
        'Version': '2611020',
        'PackageName': 'com.kf66ad5d22.i7afec1e3f.e79b5f0c0720261215',
        'Ver': '3.0.6.5',
        'Api-Ver': '3.0.6.5',
        'Code': 'GZ0369',
        'lang': 'zh_cn',
        'Referer': host,
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': UA,
    };
    if (authState.device_id) h.deviceId = authState.device_id;
    return h;
}

// 认证状态：token 动态获取，device_id/device_key 首次生成后落 db 复用
let authState = {
    token: '',
    token_id: '',
    token_refreshed_at: 0,
    device_id: '',
    device_key: '',
    old_key: '',
};
let authPromise = null;
let authLoaded = false;
let playbackCache = null;
let playbackPending = null;
const mediaSessions = new Map();

// ======================== Crypto ========================

function md5(text) {
    // 对应 Java MessageDigest MD5 -> 小写 hex
    return CryptoJS.MD5(text).toString();
}

function aesEncrypt(text) {
    const key = CryptoJS.enc.Utf8.parse(AES_KEY);
    const iv = CryptoJS.enc.Utf8.parse(AES_IV);
    const encrypted = CryptoJS.AES.encrypt(CryptoJS.enc.Utf8.parse(text), key, {
        iv: iv,
        mode: CryptoJS.mode.CBC,
        padding: CryptoJS.pad.Pkcs7,
    });
    return encrypted.ciphertext.toString(CryptoJS.enc.Hex).toUpperCase();
}

function aesDecrypt(text, keyStr, ivStr) {
    let hex = String(text || '').trim();
    if (!/^[0-9a-f]+$/i.test(hex)) throw new Error('瓜子：响应密文格式无效');
    if (hex.length % 2) hex = '0' + hex;
    const key = Buffer.from(String(keyStr || '').padEnd(16, '0').slice(0, 16), 'utf8');
    const iv = Buffer.from(String(ivStr || '').padEnd(16, '0').slice(0, 16), 'utf8');
    const decipher = crypto.createDecipheriv('aes-128-cbc', key, iv);
    return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8');
}

// 继续使用纯 JS RSA，兼容禁止原生 PKCS1 私钥解密的 Node 运行时。
let rsaKeyCache = null;
function rsaDecrypt(base64Data) {
    if (!base64Data) return null;
    let lastError;
    if (!rsaKeyCache) rsaKeyCache = [RSA_PRIVATE_KEY, RSA_FALLBACK_KEY].map(key => {
        const pem = '-----BEGIN PRIVATE KEY-----\n' + key.match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----';
        return new NodeRSA(pem, 'pkcs8-private-pem', { encryptionScheme: 'pkcs1', environment: 'browser' });
    });
    for (const key of rsaKeyCache) {
        try { return key.decrypt(Buffer.from(base64Data, 'base64'), 'utf8').trim(); }
        catch (error) { lastError = error; }
    }
    console.error('[瓜子] RSA解密失败:', lastError?.message || '响应密钥无效');
    return null;
}

function apiJson(text) {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object') throw new Error('瓜子：响应数据格式无效');
    return value;
}

function decodeApiData(data) {
    if (data == null) throw new Error('瓜子：接口数据为空');
    if (typeof data !== 'object' || !Object.hasOwn(data, 'response_key')) return data;
    if (data.keys) {
        try {
            const pair = JSON.parse(rsaDecrypt(data.keys) || 'null');
            if (pair?.key && pair?.iv) return apiJson(aesDecrypt(data.response_key, pair.key, pair.iv));
        } catch { /* 原版在动态响应解密失败时继续尝试备用 AES。 */ }
    }
    try { return apiJson(aesDecrypt(data.response_key, RESPONSE_AES_KEY, RESPONSE_AES_IV)); }
    catch { throw new Error('瓜子：响应解密失败'); }
}

function generateSignature(token, requestKey, timestamp) {
    const signStr = 'token_id=,token=' + (token || '') + ',phone_type=1,request_key='
        + requestKey + ',app_id=1,time=' + timestamp + ',keys=' + STATIC_KEYS
        + '*&zvdvdvddbfikkkumtmdwqppp?|4Y!s!2br';
    return md5(signStr).toUpperCase();
}

// ======================== Network ========================

function appendParam(pairs, key, value) {
    pairs.push(key + '=' + encodeURIComponent(value));
}

// ★ 多域名轮询：请求失败时自动切换下一个 host 重试
async function apiRequest(dataMap, path) {
    const jsonData = JSON.stringify(dataMap);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const token = authState.token || '';

    const requestKey = aesEncrypt(jsonData);
    if (!requestKey) return null;

    const signature = generateSignature(token, requestKey, timestamp);

    const pairs = [];
    appendParam(pairs, 'token', token);
    appendParam(pairs, 'token_id', '');
    appendParam(pairs, 'phone_type', '1');
    appendParam(pairs, 'time', timestamp);
    appendParam(pairs, 'phone_model', 'xiaomi-22021211rc');
    appendParam(pairs, 'keys', STATIC_KEYS);
    appendParam(pairs, 'request_key', requestKey);
    appendParam(pairs, 'signature', signature);
    appendParam(pairs, 'app_id', '1');
    appendParam(pairs, 'ad_version', '1');
    const postBody = pairs.join('&');

    // ★ 轮询所有域名，第一个成功即返回
    let lastError = null;
    const startIdx = hostIdx;
    for (let attempt = 0; attempt < HOSTS.length; attempt++) {
        const index = (startIdx + attempt) % HOSTS.length;
        const tryHost = HOSTS[index];
        try {
            const resp = await req.post(tryHost + path, postBody, { headers: baseHeaders(tryHost), timeout: 12000,
                maxContentLength: 8 * 1024 * 1024 });
            let body = resp.data;
            if (typeof body === 'string') {
                try {
                    body = JSON.parse(body);
                } catch (e) {
                    lastError = new Error(`JSON parse failed on ${tryHost}`);
                    continue;
                }
            }
            if (body && Number.isFinite(Number(body.code)) && Number(body.code) !== 200) {
                const error = new Error(`瓜子：${String(body.msg || '接口拒绝请求').slice(0, 160)}（${body.code}）`);
                error.apiCode = Number(body.code);
                throw error;
            }
            if (!body || !body.data) {
                lastError = new Error(`empty response from ${tryHost}`);
                continue;
            }

            const decoded = decodeApiData(body.data);

            try {
                // 成功！切换到这个 host 作为下次默认
                if (tryHost !== HOST) {
                    hostIdx = index;
                    HOST = tryHost;
                    void 0 /* 已关闭搜索/播放调试日志: console.log(`[瓜子] 域名切换到 ${HOST}`) */;
                }
                return decoded;
            } catch (e) {
                lastError = new Error(`final parse failed on ${tryHost}`);
                continue;
            }
        } catch (e) {
            if (e.apiCode !== undefined) throw e;
            // Axios 错误对象带有 token 和签名，不能向路由或日志传播整个对象。
            lastError = new Error(`瓜子：接口请求失败（${e.code || e.response?.status || '数据异常'}）`);
        }
    }
    throw lastError || new Error('瓜子：接口没有返回有效数据');
}

// ======================== 匿名设备认证 ========================

function genDeviceKey() {
    return crypto.randomBytes(20).toString('hex').toUpperCase();
}

function applyAuthResult(result) {
    if (!result || typeof result.token !== 'string' || !result.token) return false;
    if (authState.token !== result.token) playbackCache = null;
    authState.token = result.token;
    authState.token_id = String(result.app_user_id || result.token_id || authState.token_id || '');
    authState.token_refreshed_at = Math.floor(Date.now() / 1000);
    return true;
}

async function persistAuth(server) {
    if (server?.db) await server.db.push(DB_KEY, { ...authState, host: HOST });
}

async function restoreAuth(server) {
    if (authLoaded) return;
    const saved = server?.db ? await server.db.getObjectDefault(DB_KEY, {}) : {};
    const valid = /^\d{15}$/.test(saved?.device_id || '')
        && /^[0-9a-f]{40}$/i.test(saved?.device_key || '')
        && /^[A-Za-z0-9+/]{24}$/.test(saved?.old_key || '');
    if (valid) {
        authState = {
            device_id: saved.device_id,
            device_key: saved.device_key,
            old_key: saved.old_key,
            token: saved.token || '',
            token_id: saved.token_id || '',
            token_refreshed_at: Number(saved.token_refreshed_at) || 0,
        };
        const index = HOSTS.indexOf(saved.host);
        if (index >= 0 && index < 5) { hostIdx = index; HOST = HOSTS[index]; }
    } else {
        authState.device_id = Array.from({ length: 15 }, () => crypto.randomInt(10)).join('');
        authState.device_key = genDeviceKey();
        authState.old_key = crypto.randomBytes(18).toString('base64');
        // 先保存设备标识，登录重试时沿用同一设备。
        await persistAuth(server);
    }
    authLoaded = true;
}

async function authenticateDevice(server) {
    const result = await apiRequest({ new_key: authState.device_key, old_key: authState.old_key }, PATH_LOGIN);
    if (!applyAuthResult(result)) throw new Error('瓜子：设备认证未返回凭据');
    await persistAuth(server);
}

async function ensureAuth(server, force = false) {
    if (authPromise) return authPromise;
    authPromise = (async () => {
        await restoreAuth(server);
        const now = Math.floor(Date.now() / 1000);
        const age = now - authState.token_refreshed_at;
        if (!force && authState.token && age >= 0 && age < TOKEN_TTL) return true;
        if (authState.token) {
            try {
                const result = await apiRequest({}, PATH_REFRESH);
                if (!applyAuthResult(result)) throw new Error('瓜子：刷新未返回凭据');
                await persistAuth(server);
                return true;
            } catch (error) {
                if (![301, 401, 403].includes(error.apiCode)) throw error;
                authState.token = '';
                authState.token_refreshed_at = 0;
            }
        }
        await authenticateDevice(server);
        return true;
    })();
    try { return await authPromise; } finally { authPromise = null; }
}

async function authorizedRequest(inReq, params, path) {
    await ensureAuth(inReq?.server);
    try { return await apiRequest(params, path); }
    catch (error) {
        if (![301, 401].includes(error.apiCode)) throw error;
        await ensureAuth(inReq?.server, true);
        // 详情接口的内层凭据同样需要更新。
        const retry = { ...params };
        if ('token' in retry) retry.token = authState.token;
        if ('token_id' in retry) retry.token_id = authState.token_id;
        return apiRequest(retry, path);
    }
}

// ======================== Helpers ========================

function parseVodList(data) {
    const result = [];
    const list = data && data.list ? data.list : null;
    if (!Array.isArray(list)) return result;
    for (const item of list) {
        if (!item) continue;
        const vodContinu = parseInt(item.vod_continu ?? 0, 10) || 0;
        result.push({
            vod_id: (item.vod_id ?? '') + '/' + vodContinu,
            vod_name: item.vod_name ?? '',
            vod_pic: item.vod_pic ?? '',
            vod_remarks: vodContinu === 0 ? '电影' : '更新至' + vodContinu + '集',
        });
    }
    return result;
}

function v(n, val) {
    return { n: n, v: val };
}

function buildYearFilter() {
    const vals = [v('全部', '0')];
    for (let y = 2026; y >= 2004; y--) vals.push(v(String(y), String(y)));
    return { key: 'year', name: '年份', value: vals };
}

function buildAreaFilter() {
    const vals = [
        v('全部', '0'), v('大陆', '大陆'), v('香港', '香港'), v('台湾', '台湾'),
        v('美国', '美国'), v('韩国', '韩国'), v('日本', '日本'), v('英国', '英国'),
        v('法国', '法国'), v('泰国', '泰国'), v('印度', '印度'), v('其他', '其他'),
    ];
    return { key: 'area', name: '地区', value: vals };
}

function buildSortFilter() {
    const vals = [v('最新', 'd_id'), v('最热', 'd_hits'), v('推荐', 'd_score')];
    return { key: 'sort', name: '排序', value: vals };
}

// ======================== Spider Handlers ========================

async function init(inReq, _outResp) {
    // 进程启动时触发一次动态注册，确保 token 就绪
    await ensureAuth(inReq?.server);
    return {};
}

async function home(inReq, _outResp) {
    if (!await ensureAuth(inReq?.server)) return { class: [], filters: {}, list: [] };
    const classes = [];
    for (const cls of CLASSES) {
        classes.push({ type_id: cls[0], type_name: cls[1] });
    }

    const filters = {};
    for (const typeId of ['1', '2', '4', '3', '64']) {
        filters[typeId] = [buildYearFilter(), buildAreaFilter(), buildSortFilter()];
    }

    const params = {
        area: '0',
        year: '0',
        pageSize: '100',
        sort: 'd_id',
        page: '1',
    };
    const data = await authorizedRequest(inReq, params, PATH_INDEX_LIST);
    const list = parseVodList(data);

    return {
        class: classes,
        filters: filters,
        list: list,
    };
}

async function category(inReq, _outResp) {
    if (!await ensureAuth(inReq?.server)) return { page: 1, pagecount: 0, list: [] };
    const tid = inReq.body.id;
    const page = Math.max(1, parseInt(inReq.body.page || 1, 10) || 1);
    const extend = inReq.body.filters || {};

    const area = extend.area != null ? extend.area : '0';
    const year = extend.year != null ? extend.year : '0';
    const sort = extend.sort != null ? extend.sort : 'd_id';

    const params = {
        area: area,
        year: year,
        pageSize: '20',
        sort: sort,
        page: String(page),
        tid: tid,
    };
    const data = await authorizedRequest(inReq, params, PATH_INDEX_LIST);
    const list = parseVodList(data);

    return {
        page: page,
        pagecount: 999,
        limit: 20,
        total: 9999,
        list: list,
    };
}

async function detail(inReq, _outResp) {
    if (!await ensureAuth(inReq?.server)) return { list: [] };
    const rawId = Array.isArray(inReq.body.id) ? inReq.body.id[0] : inReq.body.id;
    const idStr = String(rawId);
    const vodId = idStr.split('/')[0];

    const infoParams = {
        token_id: authState.token_id || '',
        vod_id: vodId,
        mobile_time: String(Math.floor(Date.now() / 1000)),
        token: authState.token || '',
    };
    const infoData = await authorizedRequest(inReq, infoParams, PATH_PLAY_INFO);
    const vodInfo = infoData && infoData.vodInfo ? infoData.vodInfo : null;
    if (!vodInfo) return { list: [] };

    const vurlParams = {
        vurl_cloud_id: '2',
        vod_d_id: vodId,
    };
    const vurlData = await authorizedRequest(inReq, vurlParams, PATH_VURL_SHOW);
    const playList = vurlData && Array.isArray(vurlData.list) ? vurlData.list : [];

    const resolutions = new Map();
    for (let ei = 0; ei < playList.length; ei++) {
        const item = playList[ei];
        if (!item) continue;
        const play = item.play;
        if (!play) continue;
        const title = String(item.title || item.sort || ei + 1);
        const epName = /^\d+$/.test(title) ? '第' + title.padStart(2, '0') + '集' : title.replace(/[$#]/g, ' ');
        for (const [resolution, resource] of Object.entries(play)) {
            const param = resource?.param;
            if (typeof param !== 'string' || !param) continue;
            if (!resolutions.has(resolution)) resolutions.set(resolution, []);
            resolutions.get(resolution).push(epName + '$' + param + '||' + resolution);
        }
    }

    const vod = {
        vod_id: idStr,
        vod_name: vodInfo.vod_name || '',
        vod_pic: vodInfo.vod_pic || '',
        vod_year: vodInfo.vod_year || '',
        vod_area: vodInfo.vod_area || '',
        vod_actor: vodInfo.vod_actor || '',
        vod_content: vodInfo.vod_use_content || '',
    };
    const lines = [...resolutions.entries()];
    if (!lines.length) throw new Error('瓜子：详情没有可播放分集');
    vod.vod_play_from = lines.map(([resolution]) => /^\d+$/.test(resolution) ? resolution + 'P' : resolution.replace(/[$#]/g, ' ')).join('$$$');
    vod.vod_play_url = lines.map(([, episodes]) => episodes.join('#')).join('$$$');

    return { list: [vod] };
}

// ======================== 宣传视频检测 ========================
// 瓜子服务端在凭证失效时返回固定广告片 app.wanglaoshi.中国/hls/index.m3u8
function isPromoVideo(url) {
    const u = String(url || '').trim();
    if (!u) return false;
    try {
        const r = new URL(u);
        return /^app\.wanglaoshi\.(?:xn--fiqs8s|中国)$/i.test(r.hostname)
            && /\/hls\/index\.m3u8$/i.test(r.pathname);
    } catch { return false; }
}

function assertMediaUrl(address) {
    let url;
    try { url = new URL(address); } catch { throw new Error('瓜子：解析未返回有效播放地址'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('瓜子：播放地址不是 HTTP 地址');
    if (isPromoVideo(address)) {
        const error = new Error('瓜子：服务端返回宣传视频，请刷新凭据后重试');
        error.mediaStatus = 403;
        error.promo = true;
        throw error;
    }
    return url;
}

async function playbackSettings(inReq, force = false) {
    await ensureAuth(inReq?.server);
    const identity = authState.device_key;
    if (!force && playbackCache?.token === authState.token && playbackCache.identity === identity && playbackCache.expires > Date.now()) return playbackCache;
    if (playbackPending?.token === authState.token && playbackPending.identity === identity) return playbackPending.promise;
    const pending = { token: authState.token, identity };
    pending.promise = (async () => {
        const data = await authorizedRequest(inReq, {}, PATH_USER_INFO);
        if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('瓜子：未返回播放参数');
        const playRef = String(data.playRef ?? data.play_ref ?? '').trim();
        if (/[\r\n]/.test(playRef)) throw new Error('瓜子：播放请求头无效');
        const headers = { 'User-Agent': 'Lavf/57.83.100' };
        if (playRef.length > 4096) throw new Error('瓜子：播放请求头过长');
        if (playRef) headers.Referer = playRef;
        const playKey = String(data.playKey ?? data.play_key ?? '');
        if (playKey.length > 4096 || /[\r\n]/.test(playKey)) throw new Error('瓜子：播放后缀无效');
        const value = { token: authState.token, identity, playKey, headers, expires: Date.now() + 300000, hosts: null };
        if (authState.device_key === identity) playbackCache = value;
        return value;
    })();
    playbackPending = pending;
    try { return await pending.promise; }
    finally { if (playbackPending === pending) playbackPending = null; }
}

function httpUrl(value, base) {
    let url;
    try { url = base ? new URL(value, base) : new URL(value); } catch { throw new Error('瓜子：媒体地址无效'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('瓜子：媒体地址不是有效 HTTP 地址');
    return url;
}

function withPlayKey(value, playKey) {
    const url = httpUrl(value);
    if (!url.pathname.endsWith('index.m3u8') || !playKey) return url.href;
    const fragment = url.hash;
    let address = fragment ? url.href.slice(0, -fragment.length) : url.href;
    const present = new Set(url.searchParams.keys());
    for (const item of String(playKey).replace(/^[?&]/, '').split('&')) {
        if (!item) continue;
        const key = new URLSearchParams(item).keys().next().value;
        if (!present.has(key)) { address += (address.includes('?') ? '&' : '?') + item; present.add(key); }
    }
    return address + fragment;
}

async function guojiangHosts(inReq, settings) {
    if (settings.hosts) return settings.hosts;
    let data;
    try { data = await authorizedRequest(inReq, { deviceId: '', ip: '', code: 'GZ0369' }, PATH_CONFIG); }
    catch { return []; }
    const values = Array.isArray(data?.guojiang_play_hosts) ? data.guojiang_play_hosts : [];
    settings.hosts = [...new Set(values.map(value => {
        try { const u = httpUrl(String(value).trim()); return u.pathname === '/' && !u.search && !u.hash ? u.origin : ''; }
        catch { return ''; }
    }).filter(Boolean))].slice(0, 7);
    return settings.hosts;
}

function decodePlaylist(bytes, encrypted) {
    let text = Buffer.from(bytes).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (text.startsWith('#EXTM3U')) return text;
    if (encrypted) {
        try {
            const decipher = crypto.createDecipheriv('aes-128-ecb', HLS_KEY, null);
            text = Buffer.concat([decipher.update(Buffer.from(bytes)), decipher.final()]).toString('utf8').replace(/^\uFEFF/, '').trimStart();
            if (text.startsWith('#EXTM3U')) return text;
        } catch { /* 只接受完整且通过填充校验的加密清单。 */ }
    }
    throw new Error('瓜子：媒体地址未返回有效视频清单');
}

// 网页线：按 vod_id 取网页播放列表，用 vurl_id 精确匹配到同一集的可代理 URL
async function webPlayUrl(vodId, vurlId) {
    try {
        const resp = await req.post(WEB_API + PATH_WEB_PLAYLIST,
            { vod_id: String(vodId), page: 1, pageSize: 0 },
            { headers: WEB_HEADERS, timeout: 12000, validateStatus: () => true });
        const list = resp?.data?.data?.urls;
        if (!Array.isArray(list) || !list.length) return '';
        // 优先按 vurl_id 精确匹配
        const exact = list.find(item => String(item?.vurl_id) === String(vurlId));
        const chosen = exact || list[0];
        return httpUrl(String(chosen?.url || '')).href;
    } catch { return ''; }
}

// 已探测到的可用出口端口，进程内复用：避免每个分片都先等直连超时
let preferredPort = 0;

// 带出口探测的 GET。策略：
// 1) 指定了 ports（会话已探测）→ 直接用，跳过直连；
// 2) 有缓存出口 → 优先走缓存；
// 3) 否则先直连（短超时快速失败），再依次试本机代理出口。
// 返回 { response, via }；通过 allowed 判断 HTTP 状态是否可用。
async function fetchWithProxy(url, options, allowed, ports) {
    const common = { headers: { 'User-Agent': 'Lavf/57.83.100', 'Accept-Encoding': 'identity' },
        timeout: 15000, responseType: 'arraybuffer', validateStatus: () => true, signal: options.signal };
    let lastStatus = 0;
    const viaProxy = async (port) => {
        try {
            const response = await req.get(url, Object.assign({}, common, options, {
                proxy: { host: '127.0.0.1', port, protocol: 'http' } }));
            if (allowed.includes(response.status)) return { response, via: 'proxy:' + port };
            lastStatus = response.status;
        } catch { /* 换下一个出口 */ }
        return null;
    };

    // 1) 会话已指定出口：只走这些出口，绝不直连（否则每个分片都卡超时）
    if (ports && ports.length) {
        for (const port of ports) {
            const hit = await viaProxy(port);
            if (hit) { preferredPort = port; return hit; }
        }
        const error = new Error(`瓜子：媒体出口不可用（HTTP ${lastStatus || '超时'}）`);
        error.mediaStatus = lastStatus || 0;
        throw error;
    }

    // 2) 进程内缓存出口优先
    if (preferredPort) {
        const hit = await viaProxy(preferredPort);
        if (hit) return hit;
        preferredPort = 0; // 缓存失效，重新探测
    }

    // 3) 直连（短超时，快速失败）
    const direct = Object.assign({}, common, options, { timeout: 5000 });
    try {
        const response = await req.get(url, direct);
        if (allowed.includes(response.status)) return { response, via: 'direct' };
        lastStatus = response.status;
    } catch { /* 直连失败，尝试代理出口 */ }

    // 4) 依次尝试本机代理出口
    for (const port of PROXY_PORTS) {
        const hit = await viaProxy(port);
        if (hit) { preferredPort = port; return hit; }
    }
    const error = new Error(`瓜子：所有出口均无法访问媒体（HTTP ${lastStatus || '超时'}）`);
    error.mediaStatus = lastStatus || 0;
    throw error;
}

async function readPlaylist(url, settings, encrypted, signal, ports) {
    const address = withPlayKey(url, settings.playKey);
    const { response, via } = await fetchWithProxy(address,
        { headers: { ...settings.headers, 'Accept-Encoding': 'identity' },
            maxContentLength: MAX_PLAYLIST_BYTES, signal }, [200, 206], ports);
    const bytes = Buffer.from(response.data);
    if (bytes.length > MAX_PLAYLIST_BYTES) throw new Error('瓜子：视频清单过大');
    const finalUrl = response.request?.res?.responseUrl || address;
    return { url: httpUrl(finalUrl).href, text: decodePlaylist(bytes, encrypted), via };
}

async function rootPlaylist(inReq, url, settings, encrypted, guojiang) {
    const candidates = [url];
    if (guojiang) for (const origin of await guojiangHosts(inReq, settings)) {
        const original = httpUrl(url);
        const target = origin + original.pathname + original.search;
        if (!candidates.includes(target)) candidates.push(target);
    }
    if (candidates.length === 1) return readPlaylist(url, settings, encrypted);
    const controllers = candidates.slice(0, 4).map(() => new AbortController());
    let originalError;
    try {
        return await Promise.any(candidates.slice(0, 4).map(async (target, i) => {
            try { return await readPlaylist(target, settings, encrypted, controllers[i].signal); }
            catch (error) { if (i === 0) originalError = error; throw error; }
        }));
    } catch { throw originalError || new Error('瓜子：所有播放入口均不可用'); }
    finally { for (const controller of controllers) controller.abort(); }
}

function proxyBase(inReq) {
    // 优先按当前请求的 Host/协议回推，局域网 IP 与回环地址都能正确命中本机代理
    const host = String(inReq.headers?.['x-forwarded-host'] || '').split(',')[0].trim()
        || String(inReq.headers?.host || '').split(',')[0].trim();
    const proto = String(inReq.headers?.['x-forwarded-proto'] || '').split(',')[0].trim()
        || String(inReq.protocol || '').trim()
        || (inReq.socket?.encrypted ? 'https' : 'http');
    let origin;
    if (host) {
        origin = `${proto}://${host}`;
    } else {
        const address = inReq.server?.address?.() || {};
        origin = address.url || `http://127.0.0.1:${address.port || 9988}`;
    }
    return httpUrl(origin).href.replace(/\/$/, '') + String(inReq.server?.prefix || '/spider/guazi/3') + '/proxy/';
}

function addResource(session, value, kind) {
    const url = kind === 'playlist' ? withPlayKey(value, session.settings.playKey) : httpUrl(value).href;
    const key = kind + ':' + url;
    if (session.ids.has(key)) return session.ids.get(key);
    if (session.resources.length >= 8192) throw new Error('瓜子：视频清单资源过多');
    const id = session.resources.length;
    if (kind === 'playlist' && session.resources.filter(value => value.kind === 'playlist').length >= 32) throw new Error('瓜子：清单分支过多');
    session.resources.push({ id, url, kind, depth: 0, children: new Set() });
    session.ids.set(key, id);
    return id;
}

function resourceUrl(session, value, kind, parent) {
    const id = addResource(session, value, kind);
    if (kind === 'playlist' && parent) {
        const visit = [id], seen = new Set();
        while (visit.length) {
            const current = visit.pop();
            if (current === parent.id) throw new Error('瓜子：清单存在循环引用');
            if (!seen.has(current)) { seen.add(current); visit.push(...session.resources[current].children); }
        }
        if (parent.depth >= 4) throw new Error('瓜子：清单嵌套过深');
        parent.children.add(id);
        session.resources[id].depth = Math.max(session.resources[id].depth, parent.depth + 1);
    }
    // 相对路径由播放器按翻译后的本地 HTTP 清单地址解析。
    return '../' + id + (kind === 'playlist' ? '/index.m3u8' : '/media.ts');
}

function rewritePlaylist(session, resource, text) {
    let variant = false;
    const base = resource.finalUrl || resource.url;
    return text.split(/\r?\n/).map(line => {
        const value = line.trim();
        if (!value) return line;
        if (value.startsWith('#')) {
            if (value.startsWith('#EXT-X-STREAM-INF:')) variant = true;
            const kind = /^#EXT-X-(MEDIA|I-FRAME-STREAM-INF):/.test(value) ? 'playlist' : 'binary';
            return line.replace(/URI="([^"\r\n]+)"/g, (_all, uri) => {
                if (uri.startsWith('data:')) return 'URI="' + uri + '"';
                return 'URI="' + resourceUrl(session, httpUrl(uri, base).href, kind, resource) + '"';
            });
        }
        const url = httpUrl(value, base);
        const kind = variant || /\.m3u8$/i.test(url.pathname) ? 'playlist' : 'binary';
        variant = false;
        return resourceUrl(session, url.href, kind, resource);
    }).join('\n');
}

function localPlaylist(inReq, playlist, settings, encrypted) {
    const now = Date.now();
    for (const [key, session] of mediaSessions) if (session.expires <= now) mediaSessions.delete(key);
    while (mediaSessions.size >= 24) mediaSessions.delete(mediaSessions.keys().next().value);
    const session = { token: crypto.randomBytes(24).toString('hex'), base: proxyBase(inReq), settings: { playKey: settings.playKey, headers: { ...settings.headers } },
        encrypted, via: playlist.via || 'direct', expires: now + 1800000, ids: new Map(), resources: [] };
    addResource(session, playlist.url, 'playlist');
    session.resources[0].text = playlist.text;
    rewritePlaylist(session, session.resources[0], playlist.text);
    mediaSessions.set(session.token, session);
    return session.base + session.token + '/0/index.m3u8';
}

// 把已探测到的出口转成 fetchWithProxy 可复用的配置
function viaOption(via) {
    if (via && via.startsWith('proxy:')) {
        const port = Number(via.slice(6));
        if (port > 0) return { ports: [port] };
    }
    return { ports: [] }; // 直连
}

async function mediaProxy(inReq, reply) {
    const session = mediaSessions.get(String(inReq.params?.token || ''));
    const index = String(inReq.params?.id || '');
    if (!session || session.expires <= Date.now() || !/^\d+$/.test(index) || !session.resources[Number(index)]) {
        return reply.code(410).type('text/plain; charset=utf-8').send('瓜子：播放会话过期，请重新播放');
    }
    const resource = session.resources[Number(index)];
    const ports = viaOption(session.via).ports;
    try {
        if (resource.kind === 'playlist') {
            if (!resource.text) {
                // 子清单先复用主清单出口，失败再全量探测（域名可能不同）
                let value;
                try { value = await readPlaylist(resource.url, session.settings, session.encrypted, undefined, ports); }
                catch { value = await readPlaylist(resource.url, session.settings, session.encrypted); }
                resource.text = value.text;
                resource.finalUrl = value.url;
            }
            return reply.type('application/vnd.apple.mpegurl').header('Cache-Control', 'no-store').send(rewritePlaylist(session, resource, resource.text));
        }
        const headers = { ...session.settings.headers, 'Accept-Encoding': 'identity' };
        if (inReq.headers?.range) headers.Range = inReq.headers.range;
        // 分片走流式代理：优先复用已探测出口，失败再全量探测
        const { response } = await fetchWithProxy(resource.url, { headers, responseType: 'stream', timeout: 30000 },
            [200, 206, 416], ports);
        reply.code(response.status);
        for (const name of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (response.headers[name]) reply.header(name, response.headers[name]);
        return reply.send(response.data);
    } catch (error) { return reply.code(502).type('text/plain; charset=utf-8').send(error.mediaStatus ? `瓜子：上游 HTTP ${error.mediaStatus}` : '瓜子：媒体代理失败'); }
}

async function play(inReq, _outResp) {
    const id = String(inReq?.body?.id || '');
    if (!id || id.length > 32 * 1024) throw new Error('瓜子：播放 ID 无效，请刷新详情');
    const reqParams = Object.fromEntries(new URLSearchParams(id.split('||')[0]));
    if (!reqParams.vurl_id || !(reqParams.vod_id || reqParams.vod_d_id)) throw new Error('瓜子：播放参数不完整，请刷新详情');
    reqParams.vod_id = reqParams.vod_id || reqParams.vod_d_id;
    delete reqParams.vod_d_id;
    if (reqParams.type) reqParams.type = reqParams.type.split('||')[0];
    let lastMediaUrl = null;
    let webUrl = '';
    for (let attempt = 0; attempt < 2; attempt++) {
        let settings = await playbackSettings(inReq, attempt > 0);
        const data = await authorizedRequest(inReq, reqParams, PATH_VURL_DETAIL);
        if (String(data?.pay_playable) === '0') throw new Error('瓜子：当前会话无此片源播放权限');
        if (['1', '2'].includes(String(data?.type))) throw new Error('瓜子：当前线路暂不可播放');
        if (settings.token !== authState.token) settings = await playbackSettings(inReq);
        try {
            const url = assertMediaUrl(data?.url || '');
            lastMediaUrl = url;
            if (/\.m3u8$/i.test(url.pathname)) {
                const guojiang = String(data.from_guojiang) === '1';
                const encrypted = guojiang || String(data.m3u8) === '1';
                const mediaSettings = guojiang ? { ...settings, playKey: '', hosts: await guojiangHosts(inReq, settings) } : settings;
                const playlist = await rootPlaylist(inReq, url.href, mediaSettings, encrypted, guojiang);
                return { parse: 0, url: localPlaylist(inReq, playlist, mediaSettings, encrypted), header: settings.headers };
            }
            return { parse: 0, url: url.href, header: settings.headers };
        } catch (error) {
            // APP 线 vd.wmvbo.com 对服务端出口 403：改走网页线 CDN77 域名，服务端代理下发。
            // 宣传片伪装成 403 不能回退，否则会把广告地址当正片下发。
            if (error.mediaStatus === 403 && !error.promo && attempt === 1) {
                webUrl = webUrl || await webPlayUrl(reqParams.vod_id, reqParams.vurl_id);
                if (webUrl && /\.m3u8$/i.test(httpUrl(webUrl).pathname)) {
                    const mediaSettings = { ...settings, playKey: '' };
                    const playlist = await rootPlaylist(inReq, webUrl, mediaSettings, false, false);
                    return { parse: 0, url: localPlaylist(inReq, playlist, mediaSettings, false), header: settings.headers };
                }
                // 网页线也不可用，最后把原始地址交客户端直连（同网可能仍 403）。
                if (lastMediaUrl) return { parse: 0, url: lastMediaUrl.href, header: settings.headers };
            }
            if (attempt || ![401, 403].includes(error.mediaStatus)) throw error;
            await ensureAuth(inReq?.server, true);
        }
    }
}

async function search(inReq, _outResp) {
    if (!await ensureAuth(inReq?.server)) return { list: [], page: 1 };
    const key = inReq.body.wd;
    const pg = inReq.body.page || 1;

    const params = {
        keywords: key,
        order_val: '1',
        page: String(pg),
    };
    const data = await authorizedRequest(inReq, params, PATH_FIND_MORE);
    const list = parseVodList(data);

    const lower = String(key || '').toLowerCase();
    const filtered = list.filter((v) => (v.vod_name || '').toLowerCase().includes(lower));

    return { list: filtered, page: pg };
}

export async function warmup(server) {
    try {
        await ensureAuth(server);
        console.log('[瓜子] warmup 完成');
    } catch (e) {
        console.error('[瓜子] warmup 异常: ' + e.message);
    }
}

export default {
    meta: {
        key: 'guazi',
        name: '瓜子',
        type: 3,
    },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.get('/proxy/:token/:id/:end', mediaProxy);
    },
};
