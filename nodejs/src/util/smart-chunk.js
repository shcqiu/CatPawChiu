/**
 * 牛二式 smart 分段代理（先只给百度无限线路用）
 *
 * 和老 chunk.js 的区别：
 * - 分片缓存按 URLKEY 跨请求复用，不再每次播放重新下载已经下过的分片
 * - 下载任务 inflight 去重，多个请求同时要同一片只发一次 Range
 * - 按 poolSize*2 预取后续分片
 * - 首片边下边推给播放器，不等整片下载完
 * - 队列严格限制并发，避免一次性把上游打爆
 */
import req from './req.js';
import CryptoJS from 'crypto-js';
import {join} from 'path';
import fs from 'fs';
import {PassThrough} from 'stream';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';

const CACHE_ROOT = join(process.env.NODE_PATH || '.', 'vod_cache_smart_baidu');
const MAX_CACHE_BYTES = 100 * 1024 * 1024;
const SESSION_TTL_MS = 10 * 60 * 1000;
const HEAD_CACHE_MAX = 256;
const PREFETCH_FACTOR = 2;

const headCache = new Map();
const headInflight = new Map();
const sessions = new Map();

const cacheReady = (async () => {
  await fs.promises.rm(CACHE_ROOT, {recursive: true, force: true}).catch(() => {});
})();

function md5(s) {
  return CryptoJS.MD5(String(s || '')).toString();
}

function safeName(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120) || randomUUID();
}

function cloneHeaders(headers) {
  return {...(headers || {})};
}

function stripHopHeaders(headers) {
  const out = cloneHeaders(headers);
  for (const k of Object.keys(out)) {
    if (/^(content-range|content-length|transfer-encoding|connection)$/i.test(k)) delete out[k];
  }
  return out;
}

/** 回给客户端的响应头只放行白名单，避免把上游 set-cookie 等敏感头透传出去 */
const RESPONSE_HEADER_WHITELIST = /^(content-type|content-disposition|content-encoding|cache-control|etag|last-modified|expires|accept-ranges|content-range|content-length|vary)$/i;
export function pickResponseHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    if (RESPONSE_HEADER_WHITELIST.test(k)) out[k] = v;
  }
  return out;
}

export function parseRange(rangeHeader, total) {
  if (!rangeHeader) return {start: 0, end: Math.max(0, total - 1), partial: false, unsatisfiable: false};
  const h = String(rangeHeader).trim();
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
  let currentUrl = url;
  for (let attempt = 0; attempt < 2; attempt++) {
    let resp;
    try {
      resp = await req.get(currentUrl, {
        responseType: 'stream',
        timeout,
        proxy: false,
        headers: {...cloneHeaders(headers), Range: 'bytes=0-0'},
        validateStatus: () => true,
      });
    } catch (e) {
      console.error('[smart-baidu] 预检异常:', e?.message || e);
      return null;
    }
    if ([401, 403, 412].includes(resp.status) && refreshUrl && attempt === 0) {
      try {
        const next = await refreshUrl();
        if (next && next !== currentUrl) {
          currentUrl = next;
          continue;
        }
      } catch (e) {
        console.error('[smart-baidu] 预检刷新链接失败:', e?.message || e);
      }
    }
    resp.data?.destroy?.();
    if (resp.status !== 206) return null;
    const cr = String(resp.headers['content-range'] || '');
    const totalFromRange = cr.includes('/') ? Number(cr.split('/')[1]) : NaN;
    const total = Number.isFinite(totalFromRange) ? totalFromRange : Number(resp.headers['content-length']);
    if (!Number.isFinite(total) || total <= 0) return null;
    // resp.headers 是响应头，只用于回给客户端；真正下载必须继续带原始请求头（DLNA UA）
    const h = pickResponseHeaders(resp.headers);
    const requestHeaders = stripHopHeaders(headers);
    return {url: currentUrl, headers: h, requestHeaders, contentLength: total, realContentLength: total, sourceOffset: 0};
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

function pump(session) {
  while (session.active < session.poolSize && session.queue.length) {
    const item = session.queue.shift();
    session.active++;
    Promise.resolve()
      .then(item.task)
      .then(item.resolve, item.reject)
      .finally(() => {
        session.active--;
        pump(session);
      });
  }
}

function enqueue(session, task, high = false) {
  return new Promise((resolve, reject) => {
    const item = {task, resolve, reject};
    if (high) session.queue.unshift(item);
    else session.queue.push(item);
    pump(session);
  });
}

async function fileExists(file) {
  try {
    await fs.promises.access(file);
    return true;
  } catch {
    return false;
  }
}

async function getChunkFile(session, idx) {
  const c = session.chunks.get(idx);
  if (!c) return null;
  if (!(await fileExists(c.file))) {
    session.cacheBytes = Math.max(0, session.cacheBytes - Number(c.size || 0));
    session.chunks.delete(idx);
    return null;
  }
  c.lastAccess = Date.now();
  session.lastAccess = Date.now();
  return c.file;
}

function registerChunk(session, idx, file, size) {
  const old = session.chunks.get(idx);
  if (old) session.cacheBytes = Math.max(0, session.cacheBytes - Number(old.size || 0));
  session.cacheBytes += size;
  session.chunks.set(idx, {file, size, lastAccess: Date.now()});
  session.lastAccess = Date.now();
  evictCache(session);
}

async function evictCache(session) {
  if (session.cacheBytes <= MAX_CACHE_BYTES) return;
  const items = [...session.chunks.entries()].sort((a, b) => a[1].lastAccess - b[1].lastAccess);
  for (const [idx, c] of items) {
    if (session.cacheBytes <= MAX_CACHE_BYTES * 0.8) break;
    if (session.inflight.has(idx)) continue;
    session.chunks.delete(idx);
    session.cacheBytes = Math.max(0, session.cacheBytes - Number(c.size || 0));
    await fs.promises.rm(c.file, {force: true}).catch(() => {});
  }
}

async function closeSession(session) {
  sessions.delete(session.key);
  session.queue.length = 0;
  session.chunks.clear();
  session.inflight.clear();
  await fs.promises.rm(session.cacheDir, {recursive: true, force: true}).catch(() => {});
}

function cleanupSessions() {
  const now = Date.now();
  for (const s of [...sessions.values()]) {
    if (now - s.lastAccess <= SESSION_TTL_MS || s.active > 0 || s.queue.length || s.inflight.size) continue;
    closeSession(s).catch(() => {});
  }
}

async function ensureSession(key, meta, option) {
  const sk = safeName(key);
  let session = sessions.get(sk);
  if (session) {
    session.url = meta.url;
    session.headers = stripHopHeaders(meta.requestHeaders || meta.headers);
    session.contentLength = meta.contentLength;
    session.realContentLength = meta.realContentLength;
    session.sourceOffset = meta.sourceOffset;
    session.chunkSize = option.chunkSize;
    session.poolSize = option.poolSize;
    session.timeout = option.timeout;
    session.retries = option.retries;
    session.retryDelay = option.retryDelay;
    session.refreshUrl = option.refreshUrl;
    session.lastAccess = Date.now();
    return session;
  }
  const cacheDir = join(CACHE_ROOT, sk);
  session = {
    key: sk,
    url: meta.url,
    headers: stripHopHeaders(meta.requestHeaders || meta.headers),
    contentLength: meta.contentLength,
    realContentLength: meta.realContentLength,
    sourceOffset: meta.sourceOffset,
    chunkSize: option.chunkSize,
    poolSize: option.poolSize,
    timeout: option.timeout,
    retries: option.retries,
    retryDelay: option.retryDelay,
    refreshUrl: option.refreshUrl,
    cacheDir,
    active: 0,
    queue: [],
    chunks: new Map(),
    inflight: new Map(),
    cacheBytes: 0,
    lastAccess: Date.now(),
    ready: fs.promises.mkdir(cacheDir, {recursive: true}),
  };
  sessions.set(sk, session);
  await session.ready;
  return session;
}

async function pipeToFile(stream, file, timeout) {
  await fs.promises.rm(file, {force: true}).catch(() => {});
  const writer = fs.createWriteStream(file);
  const timer = setTimeout(() => {
    stream.destroy(new Error('smart chunk read timeout'));
    writer.destroy(new Error('smart chunk write timeout'));
  }, timeout);
  try {
    const p = once(writer, 'finish');
    stream.pipe(writer);
    await p;
    return true;
  } catch (e) {
    await fs.promises.rm(file, {force: true}).catch(() => {});
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshSessionUrl(session) {
  if (typeof session.refreshUrl !== 'function') return false;
  try {
    const next = await session.refreshUrl();
    if (next && next !== session.url) {
      session.url = next;
      return true;
    }
  } catch (e) {
    console.error('[smart-baidu] 刷新直链失败:', e?.message || e);
  }
  return false;
}

async function downloadChunk(session, idx) {
  const cached = await getChunkFile(session, idx);
  if (cached) return cached;

  const chunkStart = idx * session.chunkSize;
  const chunkEnd = Math.min(session.contentLength - 1, chunkStart + session.chunkSize - 1);
  const realStart = chunkStart + session.sourceOffset;
  const realEnd = Math.min(session.realContentLength - 1, chunkEnd + session.sourceOffset);
  const expected = chunkEnd - chunkStart + 1;
  const finalFile = join(session.cacheDir, `${idx}.p`);

  const attempts = Math.max(1, Number(session.retries || 0) + 1);
  const MAX_REFRESHES = 2;
  let refreshes = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let resp;
    try {
      resp = await req.get(session.url, {
        responseType: 'stream',
        timeout: session.timeout,
        proxy: false,
        headers: {...cloneHeaders(session.headers), Range: `bytes=${realStart}-${realEnd}`},
        validateStatus: (s) => s === 200 || s === 206,
      });
      const tmp = join(session.cacheDir, `${idx}.${randomUUID()}.dl`);
      const ok = await pipeToFile(resp.data, tmp, session.timeout);
      if (!ok) throw new Error(`分片 ${idx} 下载不完整`);
      const st = await fs.promises.stat(tmp);
      if (st.size !== expected) {
        await fs.promises.rm(tmp, {force: true}).catch(() => {});
        throw new Error(`分片 ${idx} 大小异常: ${st.size}/${expected}`);
      }
      await fs.promises.rename(tmp, finalFile);
      registerChunk(session, idx, finalFile, expected);
      return finalFile;
    } catch (e) {
      const status = e?.response?.status || e?.statusCode;
      if ([401, 403, 412].includes(status) && refreshes < MAX_REFRESHES && await refreshSessionUrl(session)) {
        refreshes++;
        attempt = 0;
        continue;
      }
      if (attempt >= attempts) throw e;
      await new Promise((r) => setTimeout(r, Math.max(0, Number(session.retryDelay || 0))));
    }
  }
  throw new Error(`分片 ${idx} 下载失败`);
}

function ensureChunk(session, idx) {
  const cachedFile = session.inflight.get(idx);
  if (cachedFile) return cachedFile;
  const task = getChunkFile(session, idx).then((file) => {
    if (file) return file;
    return enqueue(session, () => downloadChunk(session, idx));
  }).finally(() => {
    session.inflight.delete(idx);
  });
  session.inflight.set(idx, task);
  return task;
}

function prefetch(session, fromIdx, toIdx) {
  for (let i = fromIdx; i <= toIdx; i++) {
    ensureChunk(session, i).catch(() => {});
  }
}

async function streamFirstChunk(session, idx, byteStart, byteEnd, stream, isAborted) {
  const chunkStart = idx * session.chunkSize;
  const chunkEnd = Math.min(session.contentLength - 1, chunkStart + session.chunkSize - 1);
  const partStart = Math.max(byteStart, chunkStart);
  const partEnd = Math.min(byteEnd, chunkEnd);
  const realStart = partStart + session.sourceOffset;
  const realEnd = partEnd + session.sourceOffset;
  const fullChunk = partStart === chunkStart && partEnd === chunkEnd;
  const tmp = fullChunk ? join(session.cacheDir, `${idx}.${randomUUID()}.live`) : '';
  let writer = null;

  const attempts = Math.max(1, Number(session.retries || 0) + 1);
  const MAX_REFRESHES = 2;
  let refreshes = 0;
  const wantLen = realEnd - realStart + 1;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let resp;
    let written = 0;
    try {
      resp = await req.get(session.url, {
        responseType: 'stream',
        timeout: session.timeout,
        proxy: false,
        headers: {...cloneHeaders(session.headers), Range: `bytes=${realStart}-${realEnd}`},
        validateStatus: (s) => s === 200 || s === 206,
      });
      // 206 的起始偏移必须与请求一致；200 表示上游忽略了 Range，需要从整文件里跳过前缀再截断，
      // 否则会把整文件写进按 Range 声明了 content-length 的客户端流，造成协议错位
      if (resp.status === 206) {
        const cr = String(resp.headers?.['content-range'] || '');
        const m = /^bytes\s+(\d+)-/.exec(cr);
        if (m && Number(m[1]) !== realStart) {
          resp.data?.destroy?.();
          throw new Error(`分片 ${idx} 偏移不符: ${cr}`);
        }
      } else if (resp.status !== 200) {
        resp.data?.destroy?.();
        throw new Error(`分片 ${idx} 状态异常: ${resp.status}`);
      }
      let skip = resp.status === 200 ? realStart : 0;
      if (fullChunk) {
        writer = fs.createWriteStream(tmp);
      }
      for await (const raw of resp.data) {
        if (isAborted()) break;
        let buf = raw;
        if (skip > 0) {
          if (buf.length <= skip) {
            skip -= buf.length;
            continue;
          }
          buf = buf.subarray(skip);
          skip = 0;
        }
        if (written + buf.length > wantLen) buf = buf.subarray(0, wantLen - written);
        if (buf.length) {
          written += buf.length;
          if (writer && !writer.write(buf)) await once(writer, 'drain');
          if (!stream.write(buf)) await once(stream, 'drain');
        }
        if (written >= wantLen) {
          resp.data?.destroy?.();
          break;
        }
      }
      if (writer) {
        writer.end();
        await once(writer, 'finish');
        const st = await fs.promises.stat(tmp);
        const expected = chunkEnd - chunkStart + 1;
        if (!isAborted() && st.size === expected) {
          const finalFile = join(session.cacheDir, `${idx}.p`);
          await fs.promises.rename(tmp, finalFile);
          registerChunk(session, idx, finalFile, expected);
        } else {
          await fs.promises.rm(tmp, {force: true}).catch(() => {});
        }
        writer = null;
      }
      session.lastAccess = Date.now();
      return written;
    } catch (e) {
      if (writer) {
        writer.destroy();
        writer = null;
      }
      await fs.promises.rm(tmp, {force: true}).catch(() => {});
      const status = e?.response?.status || e?.statusCode;
      if ([401, 403, 412].includes(status) && refreshes < MAX_REFRESHES && await refreshSessionUrl(session)) {
        refreshes++;
        attempt = 0;
        continue;
      }
      if (written > 0 || isAborted() || attempt >= attempts) throw e;
      await new Promise((r) => setTimeout(r, Math.max(0, Number(session.retryDelay || 0))));
    }
  }
  return 0;
}

/**
 * 入口：和 chunkStream 同签名，额外支持 option.refreshUrl。
 */
export default async function smartChunkStream(inReq, outResp, url, urlKey, headers, option = {}) {
  await cacheReady;
  cleanupSessions();

  const timeout = Math.max(5000, Number(option.timeout) || 10000);
  const chunkSize = Math.max(64 * 1024, Number(option.chunkSize) || 1024 * 1024);
  const poolSize = Math.min(64, Math.max(1, Number(option.poolSize) || 16));
  const retries = Math.max(0, Number(option.retries ?? 0));
  const retryDelay = Math.max(0, Number(option.retryDelay ?? 0));
  const refreshUrl = typeof option.refreshUrl === 'function' ? option.refreshUrl : null;

  const key = urlKey || md5(url);
  const headKey = `${key}|${md5(url)}`;
  const meta = await ensureHead(headKey, url, headers, timeout, refreshUrl);
  if (!meta) {
    // 调用方明确要求不直跳时返回 null，让上层回退老 chunkStream（Web 转码地址可能不支持 Range）
    if (option.noRedirect) return null;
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

  const session = await ensureSession(key, meta, {chunkSize, poolSize, timeout, retries, retryDelay, refreshUrl});
  const start = range.start;
  const end = Math.min(range.end, total - 1);
  const outHeaders = stripHopHeaders(meta.headers);
  outHeaders['content-length'] = String(end - start + 1);
  outHeaders['accept-ranges'] = 'bytes';
  if (range.partial) outHeaders['content-range'] = `bytes ${start}-${end}/${total}`;
  outResp.code(range.partial ? 206 : 200);
  outResp.headers(outHeaders);

  const stream = new PassThrough();
  let aborted = false;
  const abortPromise = new Promise((resolve) => {
    stream.once('close', () => {
      aborted = true;
      resolve();
    });
  });
  const isAborted = () => aborted || stream.destroyed;

  (async () => {
    let pos = start;
    const firstIdx = Math.floor(start / chunkSize);
    const firstChunkEnd = Math.min(total - 1, (firstIdx + 1) * chunkSize - 1);
    const firstFile = await getChunkFile(session, firstIdx);

    if (!firstFile && !isAborted()) {
      try {
        await streamFirstChunk(session, firstIdx, start, Math.min(end, firstChunkEnd), stream, isAborted);
      } catch (e) {
        console.error('[smart-baidu] 首片直推失败:', e?.message || e);
        stream.destroy(e);
        return;
      }
      pos = Math.min(end, firstChunkEnd) + 1;
    }

    const lastIdx = Math.floor(end / chunkSize);
    let idx = Math.floor(pos / chunkSize);
    prefetch(session, idx, Math.min(lastIdx, idx + poolSize * PREFETCH_FACTOR - 1));

    while (pos <= end && !isAborted()) {
      const chunkIdx = Math.floor(pos / chunkSize);
      let file;
      try {
        file = await Promise.race([ensureChunk(session, chunkIdx), abortPromise.then(() => null)]);
      } catch (e) {
        console.error('[smart-baidu] 分片读取失败:', e?.message || e);
        stream.destroy(e);
        return;
      }
      if (!file || isAborted()) return;

      const chunkStart = chunkIdx * chunkSize;
      const chunkEnd = Math.min(total - 1, chunkStart + chunkSize - 1);
      const from = Math.max(start, chunkStart) - chunkStart;
      const to = Math.min(end, chunkEnd) - chunkStart;
      const buf = Buffer.alloc(to - from + 1);
      const fd = await fs.promises.open(file, 'r');
      try {
        await fd.read(buf, 0, buf.length, from);
      } finally {
        await fd.close().catch(() => {});
      }
      if (!stream.write(buf)) await once(stream, 'drain');
      pos = chunkStart + to + 1;
      session.lastAccess = Date.now();
      idx = Math.floor(pos / chunkSize);
      prefetch(session, idx, Math.min(lastIdx, idx + poolSize * PREFETCH_FACTOR - 1));
    }
    stream.end();
  })().catch((e) => {
    console.error('[smart-baidu] 推流异常:', e?.message || e);
    stream.destroy(e);
  });

  return stream;
}
