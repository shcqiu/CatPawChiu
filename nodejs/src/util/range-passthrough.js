/**
 * 百度无限速直接 Range 透传代理（对齐牛二抓包行为）
 *
 * 牛二抓包结论：
 * - 播放器同时开 16 条本地连接
 * - 每条本地连接对应一条独立的百度 HTTPS Range 长连接
 * - 每条连接持续推 10~28MB，不做 1MB 小分片落盘
 *
 * 所以这里不再做分片缓存，而是：
 * - 每个客户端 Range 请求 = 一个上游 Range 长连接
 * - 直接 pipe，不落盘、不等待整片
 * - 头信息只探测一次并缓存，避免每个 Range 多一次预检
 */
import req from './req.js';
import {PassThrough} from 'stream';
import {once} from 'node:events';

const headCache = new Map();
const headInflight = new Map();
const HEAD_CACHE_MAX = 256;

const rangeState = globalThis.__catpawBaiduRangeDebug
  || (globalThis.__catpawBaiduRangeDebug = {requests: 0, bytes: 0, recent: []});

function stripHopHeaders(headers) {
  const out = {...(headers || {})};
  for (const k of Object.keys(out)) {
    if (/^(content-range|content-length|transfer-encoding|connection)$/i.test(k)) delete out[k];
  }
  return out;
}

function parseRange(header, total) {
  if (!header) return {start: 0, end: Math.max(0, total - 1), partial: false, unsatisfiable: false};
  const h = String(header).trim();
  const suffix = /^bytes=-(\d+)$/.exec(h);
  if (suffix) {
    const n = Number(suffix[1]);
    if (!Number.isFinite(n) || n <= 0 || total <= 0) {
      return {start: 0, end: 0, partial: true, unsatisfiable: true};
    }
    return {start: Math.max(0, total - n), end: total - 1, partial: true, unsatisfiable: false};
  }
  const m = /^bytes=(\d+)-(\d*)$/.exec(h);
  if (!m) return {start: 0, end: Math.max(0, total - 1), partial: false, unsatisfiable: false};
  const start = Number(m[1]);
  const end = m[2] ? Number(m[2]) : total - 1;
  if (!Number.isFinite(start) || start >= total || (m[2] && (!Number.isFinite(end) || end < start))) {
    return {start: 0, end: 0, partial: true, unsatisfiable: true};
  }
  return {start: Math.max(0, start), end: Math.min(total - 1, end), partial: true, unsatisfiable: false};
}

function headSet(key, value) {
  headCache.delete(key);
  headCache.set(key, value);
  while (headCache.size > HEAD_CACHE_MAX) {
    headCache.delete(headCache.keys().next().value);
  }
}

async function probe(url, headers, timeout, refreshUrl) {
  let current = url;
  for (let attempt = 0; attempt < 2; attempt++) {
    let resp;
    try {
      resp = await req.get(current, {
        responseType: 'stream',
        timeout,
        proxy: false,
        headers: {...(headers || {}), Range: 'bytes=0-0'},
        validateStatus: () => true,
      });
    } catch (e) {
      console.error('[baidu-range] 预检异常:', e?.message || e);
      return null;
    }
    if ([401, 403, 412].includes(resp.status) && refreshUrl && attempt === 0) {
      try {
        const next = await refreshUrl();
        if (next && next !== current) {
          current = next;
          continue;
        }
      } catch (e) {
        console.error('[baidu-range] 预检刷新失败:', e?.message || e);
      }
    }
    resp.data?.destroy?.();
    if (resp.status !== 206) return null;
    const cr = String(resp.headers['content-range'] || '');
    const fromRange = cr.includes('/') ? Number(cr.split('/')[1]) : NaN;
    const total = Number.isFinite(fromRange) ? fromRange : Number(resp.headers['content-length']);
    if (!Number.isFinite(total) || total <= 0) return null;
    return {url: current, headers: stripHopHeaders(resp.headers), contentLength: total};
  }
  return null;
}

function ensureHead(key, url, headers, timeout, refreshUrl) {
  const cached = headCache.get(key);
  if (cached) return cached;
  let task = headInflight.get(key);
  if (!task) {
    task = probe(url, headers, timeout, refreshUrl).then((meta) => {
      if (meta) headSet(key, meta);
      return meta;
    }).finally(() => headInflight.delete(key));
    headInflight.set(key, task);
  }
  return task;
}

async function refreshUrl(session) {
  if (typeof session.refreshUrl !== 'function') return false;
  try {
    const next = await session.refreshUrl();
    if (next && next !== session.url) {
      session.url = next;
      return true;
    }
  } catch (e) {
    console.error('[baidu-range] 换链失败:', e?.message || e);
  }
  return false;
}

function recordRange(start, end, bytes, status, error) {
  rangeState.requests++;
  rangeState.bytes += bytes;
  rangeState.recent.unshift({
    at: new Date().toISOString(),
    start,
    end,
    bytes,
    status: status || 0,
    ...(error ? {error: String(error).slice(0, 160)} : {}),
  });
  if (rangeState.recent.length > 20) rangeState.recent.length = 20;
}

export default async function rangePassthrough(inReq, outResp, url, headers, option = {}) {
  const key = `baidu:${String(inReq.params?.shareId || '')}:${String(inReq.params?.fileId || '')}:${String(url || '')}`;
  const timeout = Math.max(10000, Number(option.timeout) || 30000);
  const meta = await ensureHead(key, url, headers, timeout, option.refreshUrl);
  if (!meta) {
    outResp.redirect(url);
    return;
  }

  const total = meta.contentLength;
  const range = parseRange(inReq.headers.range, total);
  if (range.unsatisfiable) {
    outResp.code(416);
    outResp.header('content-range', `bytes */${total}`);
    outResp.header('accept-ranges', 'bytes');
    return;
  }

  const outHeaders = stripHopHeaders(meta.headers);
  outHeaders['accept-ranges'] = 'bytes';
  outHeaders['content-length'] = String(range.end - range.start + 1);
  if (range.partial) outHeaders['content-range'] = `bytes ${range.start}-${range.end}/${total}`;
  outResp.code(range.partial ? 206 : 200);
  outResp.headers(outHeaders);

  const stream = new PassThrough();
  let aborted = false;
  stream.on('close', () => {
    aborted = true;
  });

  const session = {url: meta.url, headers: {...(headers || {})}, refreshUrl: option.refreshUrl};
  const upstreamHeaders = {...session.headers};
  if (range.partial) upstreamHeaders.Range = `bytes=${range.start}-${range.end}`;

  (async () => {
    let bytes = 0;
    let status = 0;
    let lastError = '';
    for (let attempt = 0; attempt < 2 && !aborted; attempt++) {
      let resp;
      try {
        resp = await req.get(session.url, {
          responseType: 'stream',
          timeout,
          proxy: false,
          headers: upstreamHeaders,
          validateStatus: (s) => s === 200 || s === 206,
        });
        status = resp.status;
        for await (const chunk of resp.data) {
          if (aborted || stream.destroyed) {
            resp.data.destroy();
            break;
          }
          bytes += chunk.length;
          if (!stream.write(chunk)) await once(stream, 'drain');
        }
        stream.end();
        recordRange(range.start, range.end, bytes, status);
        return;
      } catch (e) {
        lastError = e?.message || String(e);
        const code = e?.response?.status || e?.statusCode;
        if (bytes === 0 && [401, 403, 412].includes(code) && await refreshUrl(session)) {
          upstreamHeaders.Range = range.partial ? `bytes=${range.start}-${range.end}` : undefined;
          if (!upstreamHeaders.Range) delete upstreamHeaders.Range;
          continue;
        }
        recordRange(range.start, range.end, bytes, status, lastError);
        console.error('[baidu-range] 透传失败:', lastError);
        stream.destroy(e);
        return;
      }
    }
  })().catch((e) => {
    recordRange(range.start, range.end, bytes || 0, status, e?.message || String(e));
    console.error('[baidu-range] 推流异常:', e?.message || e);
    stream.destroy(e);
  });

  return stream;
}
