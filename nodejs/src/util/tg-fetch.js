/**
 * TG 网页抓取公共层（tgsou.js / tgchannel.js 共用）
 *
 * 之前两个站源各写一份 `axios.get(..., {proxy: false})`，带来四个问题，这里统一解决：
 *   1) 代理写死直连：环境变量 HTTPS_PROXY 失效时确实要直连，但需要走代理的环境就整体不可用。
 *      现在默认仍是直连（与原行为一致），配置项 `proxy` 打开后才走代理：
 *        false / 空 / undefined  直连（默认）
 *        true                    走环境变量里的 HTTP(S)_PROXY
 *        'http://127.0.0.1:7890' 指定代理（也接受 user:pass@host:port）
 *        {host, port, protocol, auth}  原样透传给 axios
 *   2) 搜索逐频道并发抓取、无缓存：同一关键词反复搜索会把 t.me 打爆。
 *      这里按 URL 做 TTL 缓存（默认 60s），并发上限默认 4。
 *   3) 429 / 5xx / 网络抖动没有重试：一次抖动整页就空。
 *      这里对 429、408、5xx 与连接级错误做指数退避，尊重 Retry-After（最多 10s）。
 *   4) 错误信息太粗：抛出的错误带上 HTTP 状态与可读原因，调用方据此区分
 *      「确实没有结果」与「抓取失败」（见 describeTgError）。
 */
import axios from 'axios';

export const TG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';

/** 频道页 / 搜索页缓存：60 秒内同一 URL 直接复用 */
const CACHE_TTL = Number(process.env.TG_CACHE_TTL || 60000);
const CACHE_MAX = 300;
/** 同时发起的抓取上限：20+ 频道一起冲很容易被限流 */
export const TG_CONCURRENCY = Math.max(1, Number(process.env.TG_CONCURRENCY || 4));
/** 429 / 5xx 最多再试几次 */
const MAX_RETRY = Math.max(0, Number(process.env.TG_MAX_RETRY || 2));
const RETRY_BASE_MS = 800;

const cache = new Map();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 把配置里的 proxy 写法翻译成 axios 的 proxy 参数 */
export function tgProxyOption(proxy) {
    if (proxy === undefined || proxy === null || proxy === '' || proxy === false) return false;
    if (proxy === true) return undefined;        // undefined = 用 axios 默认（含环境变量）
    if (typeof proxy === 'object') return proxy;
    const raw = String(proxy).trim();
    if (!raw) return false;
    try {
        const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
        const protocol = u.protocol.replace(':', '').toLowerCase();
        // axios 只认 http / https 代理；socks 交由环境变量或本地 http 转发出面
        if (protocol !== 'http' && protocol !== 'https') {
            console.warn(`[tg] 暂不支持 ${protocol} 代理，改回直连：${raw}`);
            return false;
        }
        const out = {
            protocol,
            host: u.hostname,
            port: Number(u.port || (protocol === 'https' ? 443 : 80)),
        };
        if (u.username) {
            out.auth = {username: decodeURIComponent(u.username), password: decodeURIComponent(u.password)};
        }
        return out;
    } catch (e) {
        console.warn(`[tg] 代理地址无法解析，改回直连：${raw}`);
        return false;
    }
}

/** 错误原因 -> 一句人话，方便直接写进结果里给用户看 */
export function describeTgError(e, status) {
    const code = Number(status) || Number(e?.tgStatus) || Number(e?.response?.status) || 0;
    if (code === 429) return '请求被限流（HTTP 429）';
    if (code === 404) return '页面不存在（HTTP 404）';
    if (code === 403) return '被拒绝访问（HTTP 403）';
    const errCode = String(e?.code || '');
    if (errCode === 'ECONNABORTED' || errCode === 'ETIMEDOUT' || /timeout/i.test(String(e?.message || ''))) {
        return '请求超时';
    }
    if (errCode === 'ENOTFOUND' || errCode === 'EAI_AGAIN') return '域名解析失败（可能需要代理）';
    if (errCode === 'ECONNREFUSED') return '连接被拒绝（可能需要代理）';
    if (errCode === 'ECONNRESET' || errCode === 'EPIPE') return '连接被重置（可能需要代理）';
    if (errCode === 'ERR_CANCELED') return '请求被取消';
    if (code) return `HTTP ${code}`;
    return String(e?.message || e || '未知错误').slice(0, 160);
}

const wrapError = (url, e, status) => {
    const reason = describeTgError(e, status);
    const err = new Error(`TG 抓取失败：${reason}（${url}）`);
    err.tgStatus = Number(status) || Number(e?.response?.status) || 0;
    err.tgReason = reason;
    err.tgUrl = url;
    err.tgKind = err.tgStatus === 429
        ? 'rate_limited'
        : err.tgStatus >= 500
            ? 'server'
            : err.tgStatus
                ? 'http'
                : 'network';
    return err;
};

/* ---------------- 并发闸门 ---------------- */

let active = 0;
const waiting = [];

const acquire = () => new Promise((resolve) => {
    if (active < TG_CONCURRENCY) {
        active += 1;
        resolve();
        return;
    }
    waiting.push(resolve);
});

const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active = Math.max(0, active - 1);
};

/* ---------------- 缓存 ---------------- */

const pruneCache = () => {
    const now = Date.now();
    for (const [k, v] of cache) {
        if (now - v.at > CACHE_TTL) cache.delete(k);
    }
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
};

/** 清缓存（测试 / 配置改动后强制刷新用） */
export const clearTgCache = () => cache.clear();

export const tgCacheSize = () => cache.size;

/**
 * 抓一个 t.me 页面，返回 HTML 文本。
 *
 * @param {string} url
 * @param {{timeout?:number, proxy?:any, cache?:boolean, retries?:number}} [options]
 */
export async function fetchTgHtml(url, options = {}) {
    const {timeout = 15000, proxy = false, cache: useCache = true, retries = MAX_RETRY} = options;
    const key = String(url);

    if (useCache) {
        const hit = cache.get(key);
        if (hit && Date.now() - hit.at < CACHE_TTL) return hit.data;
    }

    let lastError = null;
    let lastStatus = 0;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
        await acquire();
        let data = null;
        try {
            const res = await axios.get(key, {
                timeout,
                headers: {'User-Agent': TG_UA, 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'},
                proxy: tgProxyOption(proxy),
            });
            data = res.data;
            lastError = null;
            lastStatus = 0;
        } catch (e) {
            lastError = e;
            lastStatus = Number(e?.response?.status) || 0;
        } finally {
            release();
        }

        if (!lastError) {
            const body = String(data ?? '');
            if (useCache) {
                cache.set(key, {at: Date.now(), data: body});
                pruneCache();
            }
            return body;
        }

        const retryable = lastStatus === 429 || lastStatus === 408
            || (lastStatus >= 500 && lastStatus <= 599) || lastStatus === 0;
        if (attempt >= retries || !retryable) break;

        const retryAfter = Number(lastError?.response?.headers?.['retry-after']) || 0;
        const waitMs = retryAfter > 0
            ? Math.min(retryAfter, 10) * 1000
            : RETRY_BASE_MS * (2 ** attempt) + Math.floor(Math.random() * 300);
        console.warn(`[tg] ${describeTgError(lastError, lastStatus)}，${waitMs}ms 后重试（${attempt + 1}/${retries}）：${key}`);
        await sleep(waitMs);
    }

    throw wrapError(key, lastError, lastStatus);
}