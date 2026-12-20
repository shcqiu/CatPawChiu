import _axios from 'axios';
import https from 'https';
import http from 'http';

// keepAlive 复用 TCP/TLS：网盘分段代理每部片子要发几十上百个 Range 请求，
// 每次重新握手会明显拖慢起播和拖动。
const AGENT_OPTS = {
    keepAlive: true,
    keepAliveMsecs: 1000,
    maxSockets: 96,
    maxFreeSockets: 32,
};

/** 默认：正常校验证书（历史实现是全局 rejectUnauthorized:false，等于对所有站点放弃 TLS 校验） */
const strictHttpsAgent = new https.Agent({...AGENT_OPTS, rejectUnauthorized: true});
/** 兜底：只对「证书确实有问题」的站点降级，且先在内存里记住，避免每次请求都白失败一轮 */
const relaxedHttpsAgent = new https.Agent({...AGENT_OPTS, rejectUnauthorized: false});

/** 按需白名单：环境变量 CATPAW_TLS_RELAX_HOSTS=host1,host2 可预置（时间戳 0 = 永久） */
const relaxedHosts = new Map(
    String(process.env.CATPAW_TLS_RELAX_HOSTS || '')
        .split(',')
        .map((x) => x.trim().toLowerCase())
        .filter(Boolean)
        .map((h) => [h, 0])
);

const TLS_CERT_CODES = new Set([
    'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN',
    'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
    'CERT_HAS_EXPIRED',
    'CERT_NOT_YET_VALID',
    'CERT_UNTRUSTED',
    'CERT_SIGNATURE_FAILURE',
    'ERR_TLS_CERT_ALTNAME_INVALID',
]);

function hostOf(config) {
    try {
        return new URL(String(config?.url || ''), String(config?.baseURL || 'http://localhost')).hostname.toLowerCase();
    } catch (_) {
        return '';
    }
}

function isCertError(error) {
    const code = String(error?.code || error?.cause?.code || '');
    if (TLS_CERT_CODES.has(code)) return true;
    const msg = String(error?.message || '');
    return /certificate|self[- ]signed|altnames?|CERT_/i.test(msg);
}

/** 该主机是否已经进入宽松名单（供排查/测试） */
export function isRelaxedHost(host) {
    const at = relaxedHosts.get(String(host || '').toLowerCase());
    if (at === undefined) return false;
    if (at === 0) return true; // 环境变量显式预置的主机不受 TTL 限制
    if (Date.now() - at > RELAXED_HOST_TTL) {
        relaxedHosts.delete(String(host || '').toLowerCase());
        return false;
    }
    return true;
}

/** 手动加入宽松名单（永久，等同环境变量预置） */
export function allowRelaxedHost(host) {
    const h = String(host || '').toLowerCase();
    if (h) relaxedHosts.set(h, 0);
}

const req = _axios.create({
    httpsAgent: strictHttpsAgent,
    httpAgent: new http.Agent(AGENT_OPTS),
    // 统一忽略环境代理：Arcane/Windows 上的 HTTPS_PROXY 经常指向已失效的本地端口，
    // 导致站源出现 400/418/无效 JSON；需要代理的站源仍可在请求里显式传 proxy。
    proxy: false,
});

// 证书降级只在一段时间内有效，过期后重新走严格校验，避免一次证书异常永久放宽该主机
const RELAXED_HOST_TTL = 10 * 60 * 1000;
const isRelaxed = isRelaxedHost;

// 已在白名单里的主机直接走宽松 agent
req.interceptors.request.use((config) => {
    if (config?.httpsAgent) return config;
    const host = hostOf(config);
    if (host && isRelaxed(host)) config.httpsAgent = relaxedHttpsAgent;
    return config;
});

/**
 * 证书报错时才降级重试一次：
 * 既不放宽所有站点的 TLS 校验，也不会因为某个站用了自签/过期证书就直接挂掉。
 */
req.interceptors.response.use(null, async (error) => {
    const config = error?.config;
    if (!config || config.__tlsFallback || !isCertError(error)) throw error;
    if (config.data && typeof config.data?.pipe === 'function') throw error; // 流式请求不重试
    const host = hostOf(config);
    if (host) relaxedHosts.set(host, Date.now());
    return req.request({...config, __tlsFallback: true, httpsAgent: relaxedHttpsAgent});
});

export {strictHttpsAgent, relaxedHttpsAgent};
export default req;
