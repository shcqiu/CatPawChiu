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

/** 生成带出口优选与缓存记忆的 GET 器 */
export function createExitFetcher(options = {}) {
  const ports = options.ports || PROXY_PORTS;
  const allowDirect = options.allowDirect !== false;
  const ua = options.ua || UA;
  let exitState = {port: ports[0] ?? null, at: Date.now(), fails: 0};

  async function get(url, opts = {}) {
    const headers = {
      'User-Agent': ua,
      Accept: opts.accept || '*/*',
      ...(opts.headers || {}),
    };
    const candidates = [...new Set([
      exitState.port,
      ...ports,
      ...(allowDirect ? [null] : []),
    ])].filter((p) => p !== undefined);
    let lastErr;
    for (const port of candidates) {
      try {
        const r = await req.get(url, {
          headers,
          proxy: proxyCfg(port),
          timeout: opts.timeout || 15000,
          responseType: opts.responseType || 'text',
          validateStatus: (s) => s >= 200 && s < 400,
          transformResponse: opts.responseType === 'arraybuffer' ? undefined : [(x) => x],
        });
        if (opts.binary) {
          return {data: Buffer.from(r.data), ct: r.headers?.['content-type'] || 'application/octet-stream'};
        }
        return r;
      } catch (e) {
        lastErr = e;
        if (exitState.port === port) {
          exitState.fails += 1;
          if (exitState.fails >= 2) {
            exitState = {port: allowDirect ? null : (ports[0] ?? null), at: 0, fails: 0};
          }
        }
      }
    }
    throw lastErr;
  }

  return {get, state: () => ({...exitState}), ports, allowDirect};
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

  async function fetchSegment(url, ref) {
    return fetcher.get(url, {
      headers: {...headers, ...(ref ? {Referer: ref} : {})},
      responseType: 'arraybuffer',
      binary: true,
      timeout: 9000,
    });
  }

  function prefetch(url, ref) {
    if (SEG_CACHE.has(url) || INFLIGHT.has(url)) return;
    const p = fetchSegment(url, ref)
      .then((d) => cachePut(url, d))
      .catch(() => {})
      .finally(() => INFLIGHT.delete(url));
    INFLIGHT.set(url, p);
  }

  function prefetchWindow(sid, from, count = 6) {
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
      setImmediate(() => prefetchWindow(sid, 0, 6));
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
          if (idx >= 0) setImmediate(() => prefetchWindow(sid, idx + 1, 6));
        }
        return sendBuf(hit.buf, hit.ct, true);
      }
      const data = await fetchSegment(raw, ref);
      cachePut(raw, data);
      const pl = PLAYLISTS.get(sid);
      if (pl) {
        const idx = pl.urls.indexOf(raw);
        if (idx >= 0) setImmediate(() => prefetchWindow(sid, idx + 1, 6));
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
