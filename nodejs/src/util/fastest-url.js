/**
 * @deprecated 2026-12-02 起所有多域名站源改用 util/smart-url.js
 * （GET 内容校验 + 两轮择优 + 冠军复核 + DB 记忆 + 后台续测 + 故障切换）。
 * 本文件只保留给非 smart 源（观影）的 forgetUrl 兜底与历史回退；
 * 新代码不要再调用 fastestUrl()/markDead()。
 *
 * 弃用原因：HEAD 会把 301 跳转壳页 / 域名停放页算成 200 且延迟更低，
 * 曾导致虎斑 xhban.xyz 被选中、分类永远为空、列表永远没条目。
 */
import axios from 'axios';

const DEFAULT_TIMEOUT = 8000;   // 单个域名探测超时
const DEFAULT_TTL = 0;          // 缓存有效期(ms)，0=进程内永久；>0 则到期重测

const cache = new Map();        // key -> {url, latency, at}
const deadUrls = new Map();     // key -> Map<url, 解封时间戳>，GET 实测失败的域名临时拉黑

/**
 * 从多域名中选出延迟最低的可用域名，并记住结果（进程内缓存 + 可选 DB 持久化）。
 * @param {string[]} urls 候选域名
 * @param {object} opts {key, headers, timeout, ttl, server, dbPath, verbose}
 * @returns {Promise<string>} 最快域名；全部失败时返回第一个候选兜底
 */
export async function fastestUrl(urls, opts = {}) {
  if (!Array.isArray(urls) || urls.length === 0) return undefined;
  if (urls.length === 1) return urls[0];

  const {
    key = urls.join(','),
    headers,
    timeout = DEFAULT_TIMEOUT,
    ttl = DEFAULT_TTL,
    server,
    dbPath,
    verbose = true,
  } = opts;

  // 0. 过滤被临时拉黑的域名（GET 实测失败）
  const now = Date.now();
  const dead = deadUrls.get(key);
  if (dead) {
    for (const [u, until] of dead) if (until <= now) dead.delete(u);
  }
  const candidates = dead && dead.size > 0 ? urls.filter(u => !dead.has(u)) : urls;
  const pool = candidates.length > 0 ? candidates : urls; // 全被拉黑则放行全部
  if (pool.length === 1) return pool[0];

  // 1. 读缓存（DB 优先，进程内其次）
  let saved = cache.get(key);
  if (server && dbPath) {
    try {
      const obj = await server.db.getObjectDefault(dbPath, null);
      if (obj && obj.url && pool.includes(obj.url)) saved = obj;
    } catch (_) { /* DB 不可用则忽略 */ }
  }
  if (saved && pool.includes(saved.url) && (!ttl || now - (saved.at || 0) < ttl)) {
    if (verbose) console.log(`[域名记忆] ${key}: ${saved.url} (缓存 ${saved.latency ?? '-'}ms)`);
    return saved.url;
  }

  // 2. 并发测延迟（proxy:false 绕开环境变量里与自定义 agent 冲突的代理）
  const timeStart = Date.now();
  const results = await Promise.all(pool.map(async (url) => {
    const t = Date.now();
    try {
      const resp = await axios.head(url, { headers, timeout, proxy: false });
      if (resp.status >= 200 && resp.status < 400) return { url, latency: Date.now() - t };
    } catch (_) { /* 失败不计入 */ }
    return null;
  }));
  const ok = results.filter(Boolean).sort((a, b) => a.latency - b.latency);

  // 3. 选最快 / 兜底
  const chosen = ok.length > 0 ? ok[0] : { url: urls[0], latency: -1 };
  const record = { url: chosen.url, latency: chosen.latency, at: Date.now() };
  cache.set(key, record);
  if (server && dbPath) {
    try { await server.db.push(dbPath, record, true); } catch (_) { /* 忽略 */ }
  }
  if (verbose) {
    console.log(`[域名择优] ${key}: ${chosen.url} (${chosen.latency}ms, ${ok.length}/${pool.length} 可用, 耗时 ${Date.now() - timeStart}ms)`);
    if (ok.length > 1) console.log(`  候选: ${ok.map(x => `${x.url}=${x.latency}ms`).join(' | ')}`);
  }
  return chosen.url;
}

/**
 * 失效指定 key 的域名记忆（下次调用重新探测）
 */
export function forgetUrl(key, server, dbPath) {
  cache.delete(key);
  deadUrls.delete(key);
  if (server && dbPath) {
    try { server.db.delete(dbPath); } catch (_) { /* 忽略 */ }
  }
}

/**
 * GET 实测某域名失败时拉黑（默认 10 分钟），并清掉记忆，下次请求自动换域名。
 * @param {string} key 与 fastestUrl 一致的 key
 * @param {string} url 失败的域名
 * @param {number} minutes 拉黑时长
 */
export function markDead(key, url, minutes = 10, server, dbPath) {
  if (!deadUrls.has(key)) deadUrls.set(key, new Map());
  deadUrls.get(key).set(url, Date.now() + minutes * 60 * 1000);
  cache.delete(key);
  if (server && dbPath) {
    try { server.db.delete(dbPath); } catch (_) { /* 忽略 */ }
  }
  console.log(`[域名拉黑] ${key}: ${url} (${minutes}分钟内不再使用)`);
}
