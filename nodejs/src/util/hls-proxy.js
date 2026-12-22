/**
 * 通用 HLS 服务端代理 + 出口优选 + 后台预取缓存
 *
 * 背景：部分成人向影视站（mizhi / 91网址 / 11奶 等）的 m3u8 与分片分散在多个 CDN，
 * 直连出口慢或被拒（实测 91网址分片直连 >12s，Karing 3066 仅 1.9s），
 * 客户端播放器对多 CDN + 根相对路径 + 非标准端口 + AES key 兼容差。
 *
 * 本模块把 mizhi.js 已验证的方案抽成共享实现：
 *   - 页面/清单/分片统一走出口优选（默认 3066 → 3067 → 3065 → 直连，记住成功出口）
 *   - /hls 展开 master 并把分片与 #EXT-X-KEY URI 改写成 /hls-media
 *   - /hls-media 命中预取缓存秒回，未命中拉完整片再缓存（Range 本地切片）
 *   - 后台滚动预取，抹平上游抖动
 *
 * 依赖 Karing 开着（3066）；关闭时自动降级直连。
 */
import req from './req.js';
import {assertSafeUrl} from './safe-url.js';

const PROXY_PORTS = [3066, 3067, 3065];
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

function proxyCfg(port) {
  return port ? {host: '127.0.0.1', port, protocol: 'http'} : false;
}

export function urlOrigin(u) {
  try {
    const x = new URL(String(u));
    return `${x.protocol}//${x.host}/`;
  } catch { return ''; }
}

export function reqOrigin(inReq) {
  const h = inReq?.headers || {};
  const proto = String(h['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  const host = String(h.host || '127.0.0.1:9988').split(',')[0].trim();
  return `${proto}://${host}`;
}

/**
 * 生成带「出口自动测速择优 + 慢请求对冲」的 GET 器。
 *
 * 旧实现固定从 3066 起、只有失败才换出口，从不比较哪个出口更快。
 * 实测 11奶 分片（单块 1~1.25MB）经 3066 需 2.8~3.2s、经 3067 仅 2.3~2.8s，
 * 直连 4.4~16s —— 固定 3066 就会持续慢一档。
 *
 * 现在按真实请求的 EWMA 延迟 + 连续失败数给每个出口（3066/3067/3065/直连）动态排序：
 *   - 每个成功/失败请求都记账，下一次自动用最快出口
 *   - 分片请求超过 hedgeAfter 仍未回来时，并发次快出口，谁先成功用谁（输的 abort）
 *   - 后台预取请求关闭对冲，避免多片并发时互相放大带宽竞争
 */
export function createExitFetcher(options = {}) {
  const ports = options.ports || PROXY_PORTS;
  const allowDirect = options.allowDirect !== false;
  const ua = options.ua || UA;
  const hedgeAfter = options.hedgeAfter ?? 3000;
  const candidatesAll = [...new Set([
    ...ports,
    ...(allowDirect ? [null] : []),
  ])];
  const FAIL_DECAY = 10 * 60 * 1000;
  const stats = new Map(candidatesAll.map((p, i) => [p, {
    ms: 1000 + i * 60, fail: 0, failAt: 0, okAt: 0, at: 0,
  }]));
  let probing = false;
  let probedAt = 0;

  function ordered() {
    const now = Date.now();
    return candidatesAll.slice().sort((a, b) => {
      const sa = stats.get(a), sb = stats.get(b);
      const fa = sa.fail && now - sa.failAt < FAIL_DECAY ? sa.fail : 0;
      const fb = sb.fail && now - sb.failAt < FAIL_DECAY ? sb.fail : 0;
      return (fa - fb) || (sa.ms - sb.ms) || (candidatesAll.indexOf(a) - candidatesAll.indexOf(b));
    });
  }

  function note(port, ms, ok) {
    const s = stats.get(port);
    if (!s) return;
    if (ok) {
      s.ms = s.okAt ? Math.round(s.ms * 0.6 + ms * 0.4) : ms;
      s.fail = 0;
      s.okAt = Date.now();
    } else {
      s.fail += 1;
      s.failAt = Date.now();
    }
  }

  async function once(port, url, headers, opts, signal) {
    const t = Date.now();
    const r = await req.get(url, {
      headers,
      proxy: proxyCfg(port),
      timeout: opts.timeout || 15000,
      signal,
      responseType: opts.responseType || 'text',
      validateStatus: (s) => s >= 200 && s < 400,
      transformResponse: opts.responseType === 'arraybuffer' ? undefined : [(x) => x],
    });
    const ms = Date.now() - t;
    if (!signal?.aborted) note(port, ms, true);
    return opts.binary
      ? {
          data: Buffer.from(r.data),
          ct: r.headers?.['content-type'] || 'application/octet-stream',
          cr: r.headers?.['content-range'] || '',
          cl: r.headers?.['content-length'] || '',
          status: r.status,
        }
      : r;
  }

  async function get(url, opts = {}) {
    const headers = {
      'User-Agent': ua,
      Accept: opts.accept || '*/*',
      ...(opts.headers || {}),
    };
    // Range 并行时固定同一出口，避免同一分片的几段各走各的出口
    if (opts.port !== undefined) {
      return once(opts.port, url, headers, opts);
    }
    const order = ordered();
    // 只对分片（binary）启用慢出口对冲；页面请求由 smart-url 负责对冲，避免重复打流量
    const hedge = opts.hedge !== false && Boolean(opts.binary) && order.length > 1;
    const abortA = hedge ? new AbortController() : null;
    const started = Date.now();
    let timer = null;
    let fired = false;
    let abortB = null;
    const firstP = once(order[0], url, headers, opts, abortA?.signal)
      .then((r) => { if (timer) clearTimeout(timer); return r; });
    const tasks = [firstP];

    if (hedge) {
      const hedgeP = new Promise((resolve, reject) => {
        const fire = () => {
          if (fired) return;
          fired = true;
          // 第一发还没回来：给它的延迟记一个下界，让更快的出口排到前面
          note(order[0], Date.now() - started, true);
          abortB = new AbortController();
          once(order[1], url, headers, opts, abortB.signal).then(resolve, reject);
        };
        timer = setTimeout(fire, hedgeAfter);
        firstP.catch(() => { if (timer) clearTimeout(timer); fire(); });
      });
      tasks.push(hedgeP);
    }

    try {
      const win = await Promise.any(tasks);
      if (abortA && fired) abortA.abort();
      if (abortB && !fired) abortB.abort();
      return win;
    } catch (e) {
      if (timer) clearTimeout(timer);
      // 前两个出口都失败：剩下的串行补试（通常已无可用出口）
      let lastErr = e?.errors?.[0] || e;
      for (const port of order.slice(hedge ? 2 : 1)) {
        try { return await once(port, url, headers, opts); }
        catch (err) { lastErr = err; }
      }
      throw lastErr;
    }
  }

  /** 后台并发探测各出口，抹平首次冷启动选错出口的问题 */
  async function probeExits(url, headers = {}, timeout = 3500) {
    if (probing || Date.now() - probedAt < 5 * 60 * 1000) return;
    probing = true;
    probedAt = Date.now();
    try {
      await Promise.all(candidatesAll.map(async (port) => {
        const t = Date.now();
        try {
          await req.get(url, {
            headers: {'User-Agent': ua, Accept: '*/*', ...headers},
            proxy: proxyCfg(port),
            timeout,
            responseType: 'arraybuffer',
            validateStatus: (s) => s >= 200 && s < 400,
            transformResponse: undefined,
          });
          note(port, Date.now() - t, true);
        } catch { /* 失败出口自然沉底 */ }
      }));
    } finally { probing = false; }
  }

  return {
    get,
    probeExits,
    orderedPorts: ordered,
    state: () => Object.fromEntries(ordered().map((p) => [p ?? 'direct', {...stats.get(p)}])),
    ports: candidatesAll,
    allowDirect,
  };
}

/** 为某个站源注册 HLS 代理路由，返回代理 URL 构造函数 */
export function createHlsProxy(fastify, options = {}) {
  const key = options.key;
  const type = options.type || 3;
  const fetcher = createExitFetcher(options);
  const headers = options.headers || {};
  const CACHE_MAX = options.cacheMax || 80;
  const CACHE_TTL = options.cacheTtl || 5 * 60 * 1000;
  const SEG_CACHE = new Map();   // url -> {buf, ct, at}
  const PLAYLISTS = new Map();   // sid -> {urls, ref, at}
  const INFLIGHT = new Map();    // url -> Promise
  let sidSeq = 0;

  function cachePut(url, data) {
    const now = Date.now();
    for (const [k, v] of SEG_CACHE) {
      if (now - v.at > CACHE_TTL) SEG_CACHE.delete(k);
    }
    SEG_CACHE.delete(url);
    SEG_CACHE.set(url, {buf: data.data || data.buf, ct: data.ct, at: now});
    while (SEG_CACHE.size > CACHE_MAX) SEG_CACHE.delete(SEG_CACHE.keys().next().value);
  }

  function mediaUrl(origin, target, ref, sid) {
    return `${origin}/spider/${key}/${type}/hls-media?url=${encodeURIComponent(target)}&ref=${encodeURIComponent(ref)}&sid=${encodeURIComponent(sid)}`;
  }

  /**
   * 拉分片。后台预取不加对冲（避免多片并发时互相放大带宽竞争），
   * 客户端实时请求缓存未命中时才启用慢出口对冲兜底。
   */
  async function fetchSegment(url, ref, hedge = false) {
    return fetcher.get(url, {
      headers: {...headers, ...(ref ? {Referer: ref} : {})},
      responseType: 'arraybuffer',
      binary: true,
      timeout: 9000,
      hedge,
    });
  }

  function prefetch(url, ref) {
    if (SEG_CACHE.has(url) || INFLIGHT.has(url)) return;
    const p = fetchSegment(url, ref, false)
      .then((d) => cachePut(url, d))
      .catch(() => {})
      .finally(() => INFLIGHT.delete(url));
    INFLIGHT.set(url, p);
  }

  function prefetchWindow(sid, from, count = 3) {
    const pl = PLAYLISTS.get(sid);
    if (!pl) return;
    if (Date.now() - pl.at > CACHE_TTL) { PLAYLISTS.delete(sid); return; }
    for (const u of pl.urls.slice(from, from + count)) prefetch(u, pl.ref);
  }

  async function hlsHandler(inReq, reply) {
    const raw = String(inReq?.query?.url || '').trim();
    if (!raw) return reply.code(400).send('missing url');
    let m3u8Url = raw;
    try { await assertSafeUrl(m3u8Url, {allowPrivate: true, allowLoopback: false}); }
    catch { return reply.code(400).send('blocked url'); }
    const ref = String(inReq?.query?.ref || '').trim() || urlOrigin(m3u8Url);
    const origin = reqOrigin(inReq);
    const sid = `h${++sidSeq}`;

    try {
      let text = String((await fetcher.get(m3u8Url, {
        headers: {...headers, ...(ref ? {Referer: ref} : {})},
        timeout: 15000,
      })).data || '');
      if (!text.includes('#EXTM3U')) return reply.code(502).send('invalid playlist');
      // master playlist：展开第一条子流，避免客户端再处理根相对路径
      if (/#EXT-X-STREAM-INF/i.test(text)) {
        const lines = text.replace(/\r\n/g, '\n').split('\n');
        let sub = '';
        for (let i = 0; i < lines.length; i++) {
          if (/^#EXT-X-STREAM-INF/i.test(lines[i])) {
            for (let j = i + 1; j < lines.length; j++) {
              const t = lines[j].trim();
              if (t && !t.startsWith('#')) { sub = new URL(t, m3u8Url).toString(); break; }
            }
            if (sub) break;
          }
        }
        if (!sub) return reply.code(502).send('no variant stream');
        text = String((await fetcher.get(sub, {
          headers: {...headers, ...(ref ? {Referer: ref} : {})},
          timeout: 15000,
        })).data || '');
        m3u8Url = sub;
      }
      const out = [];
      const segUrls = [];
      const keyUrls = [];
      for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
        const t = line.trim();
        if (!t) continue;
        if (t.startsWith('#')) {
          out.push(line.replace(/URI="([^"]+)"/i, (_all, uri) => {
            let abs;
            try { abs = new URL(uri, m3u8Url).toString(); } catch { return _all; }
            keyUrls.push(abs);
            return `URI="${mediaUrl(origin, abs, ref, sid)}"`;
          }));
        } else {
          let abs;
          try { abs = new URL(t, m3u8Url).toString(); } catch { continue; }
          segUrls.push(abs);
          out.push(mediaUrl(origin, abs, ref, sid));
        }
      }
      if (out[0] !== '#EXTM3U') out.unshift('#EXTM3U');
      PLAYLISTS.set(sid, {urls: [...keyUrls, ...segUrls], ref, at: Date.now()});
      while (PLAYLISTS.size > 20) PLAYLISTS.delete(PLAYLISTS.keys().next().value);
      // 后台预取首批分片；出口速度由真实分片请求的 EWMA 排名 + 慢请求对冲动态学习
      setImmediate(() => prefetchWindow(sid, 0, 3));
      return reply
        .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
        .header('Access-Control-Allow-Origin', '*')
        .header('Cache-Control', 'public, max-age=15')
        .send(out.join('\n'));
    } catch (e) {
      console.warn(`[${key}.hls] failed:`, e?.message || e);
      return reply.code(502).send('upstream failed');
    }
  }

  async function hlsMediaHandler(inReq, reply) {
    const raw = String(inReq?.query?.url || '').trim();
    const ref = String(inReq?.query?.ref || '').trim();
    const sid = String(inReq?.query?.sid || '').trim();
    if (!raw) return reply.code(400).send('missing url');
    try { await assertSafeUrl(raw, {allowPrivate: true, allowLoopback: false}); }
    catch { return reply.code(400).send('blocked url'); }
    const range = inReq?.headers?.range;
    const sendBuf = (buf, ct, cached) => {
      reply
        .header('Content-Type', ct)
        .header('Access-Control-Allow-Origin', '*')
        .header('Accept-Ranges', 'bytes')
        .header('X-Hls-Cache', cached ? 'hit' : 'miss');
      if (range) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(range);
        if (m) {
          const start = m[1] ? Number(m[1]) : 0;
          const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
          if (start <= end && start < buf.length) {
            const slice = buf.subarray(start, end + 1);
            reply.code(206).header('Content-Range', `bytes ${start}-${end}/${buf.length}`);
            return reply.send(slice);
          }
        }
      }
      return reply.send(buf);
    };
    try {
      const hit = SEG_CACHE.get(raw);
      if (hit && Date.now() - hit.at < CACHE_TTL) {
        const pl = PLAYLISTS.get(sid);
        if (pl) {
          const idx = pl.urls.indexOf(raw);
          if (idx >= 0) setImmediate(() => prefetchWindow(sid, idx + 1, 3));
        }
        return sendBuf(hit.buf, hit.ct, true);
      }
      const data = await fetchSegment(raw, ref, true);
      cachePut(raw, data);
      const pl = PLAYLISTS.get(sid);
      if (pl) {
        const idx = pl.urls.indexOf(raw);
        if (idx >= 0) setImmediate(() => prefetchWindow(sid, idx + 1, 3));
      }
      return sendBuf(data.data, data.ct, false);
    } catch (e) {
      console.warn(`[${key}.hls-media] failed:`, e?.message || e);
      return reply.code(502).send('upstream failed');
    }
  }

  fastify.get('/hls', hlsHandler);
  fastify.get('/hls-media', hlsMediaHandler);

  return {
    fetcher,
    proxyUrl(inReq, m3u8Url) {
      return `${reqOrigin(inReq)}/spider/${key}/${type}/hls?url=${encodeURIComponent(m3u8Url)}`;
    },
  };
}
