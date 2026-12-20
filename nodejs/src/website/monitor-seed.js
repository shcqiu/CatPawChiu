/**
 * 站源域名「种子」同步：从公共监控服务拉取各站最新可用域名，
 * 合并进默认候选池，交给现有 smart-url 做 EWMA 择优。
 *
 * 设计约束（很重要）：
 *   1. 只补默认候选池 —— 用户在配置中心手填的域名（/xxx/urls）永远优先，绝不被覆盖；
 *   2. 监控服务挂了 / 站点标记 failed / 数据异常 → 静默退回原来的 defaultUrls；
 *   3. 不写 DB、不改站源抓取逻辑，删除本模块即可完全回退；
 *   4. 合并规则对齐上游页面：best_url 优先，再放 has_keyword!==false 的镜像，最后原默认域名，去重。
 *
 * 数据格式：{ timestamp, summary, sites: { 中文站名: { best_url, status, urls:[{url,latency,has_keyword,is_best}] } } }
 */
import req from '../util/req.js';

const ENDPOINTS = [
  'https://site.920410.xyz/assets/data/monitor_data.json',
  'https://site.920410.xyz/api/data',
  'https://pan-site-monitor.vercel.app/assets/data/monitor_data.json',
];

/** 监控里的中文站名 → 本项目 DOMAIN_SOURCES 的 id */
const NAME_TO_ID = {
  '玩偶': 'wogg', '木偶': 'muou',
  '多多': 'duoduo', '欧哥': 'ouge', '花卷': 'huajuan', '虎斑': 'huban', '小斑': 'xiaoban',
};
const ID_TO_NAME = Object.fromEntries(Object.entries(NAME_TO_ID).map(([k, v]) => [v, k]));

const TTL = 60 * 60 * 1000;      // 1 小时（对齐上游页面）
const FETCH_TIMEOUT = 8000;

let cached = null;   // {at, data}
let fetching = null;
let timer = null;

function normUrl(u) {
  let s = String(u ?? '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
  return s.replace(/\/+$/, '');
}

function validData(d) {
  return !!(d && typeof d === 'object' && d.sites && typeof d.sites === 'object');
}

/** 强制刷新一次（忽略缓存）；并发调用合并为同一个请求 */
export async function refresh(force = false) {
  if (!force && cached && Date.now() - cached.at < TTL && cached.data) return cached.data;
  if (fetching) return fetching;
  fetching = (async () => {
    let lastErr = null;
    for (const url of ENDPOINTS) {
      try {
        const r = await req.get(url, {
          timeout: FETCH_TIMEOUT,
          headers: {'User-Agent': 'Mozilla/5.0', 'Accept': 'application/json'},
          validateStatus: () => true,
        });
        if (r.status >= 200 && r.status < 300 && validData(r.data)) {
          cached = {at: Date.now(), data: r.data, source: url};
          return r.data;
        }
        lastErr = new Error(`HTTP ${r.status} @ ${url}`);
      } catch (e) {
        lastErr = e;
      }
    }
    // 全失败：有旧数据就继续用（哪怕过期），否则维持「无种子」
    cached = cached ? {...cached, lastErr: String(lastErr?.message || lastErr || '')} : {at: 0, data: null, lastErr: String(lastErr?.message || lastErr || '')};
    return cached.data;
  })().finally(() => { fetching = null; });
  return fetching;
}

/**
 * 取某源的种子域名（同步读内存缓存，不产生网络请求）。
 * 返回 null 表示没有可用种子 —— 调用方应原样使用 defaultUrls。
 */
export function seedsOf(id) {
  const data = cached?.data;
  if (!validData(data)) return null;
  const name = ID_TO_NAME[String(id || '')];
  if (!name) return null;
  const info = data.sites[name];
  if (!info || info.status === 'failed') return null;   // 监控判定全挂：不动，交给 smart-url 自己的黑名单
  const best = normUrl(info.best_url);
  const mirrors = Array.isArray(info.urls) ? info.urls : [];
  const out = [];
  const seen = new Set();
  const add = (u) => {
    const s = normUrl(u);
    if (s && !seen.has(s)) { seen.add(s); out.push(s); }
  };
  add(best);
  for (const m of mirrors) {
    if (m && m.has_keyword === false) continue;
    add(typeof m === 'string' ? m : m?.url);
  }
  return out.length ? out : null;
}

/** 合并种子进默认候选池（best → 镜像 → 原默认，去重）。无种子时原样返回 */
export function withSeeds(id, defaultUrls) {
  const seeds = seedsOf(id);
  if (!seeds) return defaultUrls;
  const out = [];
  const seen = new Set();
  for (const u of [...seeds, ...(Array.isArray(defaultUrls) ? defaultUrls : [])]) {
    const s = normUrl(u);
    if (s && !seen.has(s)) { seen.add(s); out.push(s); }
  }
  return out.length ? out : defaultUrls;
}

/** 供体检/调试查看当前快照，不吐任何敏感信息 */
export function state() {
  return {
    at: cached?.at || 0,
    timestamp: cached?.data?.timestamp || '',
    source: cached?.source || '',
    lastErr: cached?.lastErr || '',
    summary: cached?.data?.summary || null,
    sites: Object.fromEntries(Object.entries(NAME_TO_ID).map(([name, id]) => {
      const info = cached?.data?.sites?.[name] || {};
      return [id, {name, status: info.status || 'unknown', best: normUrl(info.best_url), mirrors: (info.urls || []).length}];
    })),
  };
}

/**
 * 启动后台同步：延迟首拉（不阻塞服务启动），之后每小时一次。
 * 失败不影响任何站源；传入 server 仅用于日志（不写 DB）。
 */
export function start(server) {
  if (timer) return;
  const log = (msg) => { try { server?.log?.info?.(`[monitor-seed] ${msg}`); } catch (_) {} };
  const run = async (force) => {
    try {
      await refresh(force);
      const s = state();
      log(`snapshot ${s.timestamp || 'no-data'} source=${s.source || '-'} ${JSON.stringify(s.summary || {})}`);
    } catch (e) {
      log(`fetch failed: ${e?.message || e}`);
    }
  };
  setTimeout(() => run(true), 5000).unref?.();
  timer = setInterval(() => run(false), TTL);
  timer.unref?.();
}

export function stop() {
  if (timer) { clearInterval(timer); timer = null; }
}

export default async function monitorSeed(fastify) {
  fastify.get('/state', async (req, res) => {
    res.send({code: 0, data: state()});
  });
  fastify.post('/refresh', async (req, res) => {
    await refresh(true);
    res.send({code: 0, data: state()});
  });
}
