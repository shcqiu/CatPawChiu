/**
 * 百度无限速：服务端 16 路并行大 Range + 客户端单连接顺序输出
 *
 * 牛二抓包显示：播放器本地 16 条连接，对应百度 HTTPS 16 条长连接。
 * 当前客户端不会主动开 16 条 Range，所以改由服务端开 16 条上游长连接，
 * 每条约 1/16 文件大小，边下边写临时文件，再按播放位置顺序读出来。
 *
 * 和 1MB 小分片代理的区别：
 * - 只有 16 个上游请求，不是成百上千个小 Range
 * - 每个请求持续传输几十 MB，吞吐接近牛二
 * - 客户端看到的还是普通 206 视频流
 */
import req from './req.js';
import fs from 'fs';
import {join} from 'path';
import {PassThrough} from 'stream';
import {once} from 'node:events';

const CACHE_ROOT = join(process.env.NODE_PATH || '.', 'vod_parallel_baidu');
const SESSION_TTL_MS = 10 * 60 * 1000;
const READ_SIZE = 1024 * 1024;
const sessions = new Map();

const debug = globalThis.__catpawBaiduParallelDebug
  || (globalThis.__catpawBaiduParallelDebug = {sessions: 0, parts: 0, bytes: 0, recent: [], errors: []});
if (!debug.errors) debug.errors = [];

function recordParallelError(idx, stage, e, extra = {}) {
  debug.errors.unshift({
    at: new Date().toISOString(),
    idx,
    stage,
    error: String(e?.message || e).slice(0, 200),
    status: e?.response?.status || e?.statusCode || 0,
    ...extra,
  });
  if (debug.errors.length > 30) debug.errors.length = 30;
}

const ready = (async () => {
  await fs.promises.rm(CACHE_ROOT, {recursive: true, force: true}).catch(() => {});
})();

function sleep(ms) {
  return new Promise((r) => setTimeout(r, Math.max(0, ms)));
}

function safeName(s) {
  return String(s || '').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120) || 'session';
}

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
      console.error('[baidu-parallel] 预检异常:', e?.message || e);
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
        console.error('[baidu-parallel] 预检换链失败:', e?.message || e);
      }
    }
    resp.data?.destroy?.();
    if (resp.status !== 206) return null;
    const cr = String(resp.headers['content-range'] || '');
    const fromRange = cr.includes('/') ? Number(cr.split('/')[1]) : NaN;
    const total = Number.isFinite(fromRange) ? fromRange : Number(resp.headers['content-length']);
    if (!Number.isFinite(total) || total <= 0) return null;
    // 重要：resp.headers 是「响应头」，只能用于回给客户端；真正下载必须继续带原始请求头
    // （百度 dlink 依赖 DLNA User-Agent）。之前 16 路 Range 误用响应头，导致预检成功但下载零字节。
    return {
      url: current,
      headers: stripHopHeaders(resp.headers),
      requestHeaders: stripHopHeaders(headers),
      contentLength: total,
    };
  }
  return null;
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
    console.error('[baidu-parallel] 换链失败:', e?.message || e);
  }
  return false;
}

async function closeWriter(task) {
  if (!task.writer) return;
  const w = task.writer;
  task.writer = null;
  try {
    w.end();
    await once(w, 'finish');
  } catch (e) {
    try { w.destroy(); } catch {}
  }
}

async function downloadPart(session, idx) {
  const task = session.parts[idx];
  const expected = task.end - task.start + 1;
  let retries = 0;
  while (!session.stopped && task.downloaded < expected) {
    const from = task.start + task.downloaded;
    const rangeHeader = `bytes=${from}-${task.end}`;
    let resp;
    try {
      resp = await req.get(session.url, {
        responseType: 'stream',
        timeout: session.timeout,
        proxy: false,
        headers: {...session.headers, Range: rangeHeader},
        validateStatus: (s) => s === 200 || s === 206,
      });
      const cr = String(resp.headers['content-range'] || '');
      if (from > 0 && !cr) {
        resp.data?.destroy?.();
        throw new Error(`分片 ${idx} 续传响应缺少 content-range`);
      }
      task.resp = resp;
      task.writer = fs.createWriteStream(task.file, {flags: task.downloaded > 0 ? 'a' : 'w'});
      for await (const chunk of resp.data) {
        if (session.stopped) {
          resp.data.destroy();
          break;
        }
        if (!task.writer.write(chunk)) await once(task.writer, 'drain');
        task.downloaded += chunk.length;
        debug.bytes += chunk.length;
        if (task.downloaded >= expected) break;
      }
      await closeWriter(task);
      task.resp = null;
      if (task.downloaded >= expected) {
        task.done = true;
        session.lastAccess = Date.now();
        return;
      }
      throw new Error(`分片 ${idx} 未下完: ${task.downloaded}/${expected}`);
    } catch (e) {
      await closeWriter(task);
      task.resp = null;
      const status = e?.response?.status || e?.statusCode;
      if ([401, 403, 412].includes(status) && await refreshSessionUrl(session)) {
        continue;
      }
      retries++;
      task.error = e;
      recordParallelError(idx, 'download', e, {from: task.start + task.downloaded, to: task.end, retries});
      if (retries > 3 || session.stopped) {
        console.error(`[baidu-parallel] 分片 ${idx} 放弃:`, e?.message || e);
        return;
      }
      await sleep(100 * retries);
    }
  }
}

function cleanupSessions() {
  const now = Date.now();
  for (const s of [...sessions.values()]) {
    if (now - s.lastAccess <= SESSION_TTL_MS || s.activeReaders) continue;
    s.stopped = true;
    for (const t of s.parts) {
      t.resp?.data?.destroy?.();
      t.writer?.destroy?.();
    }
    sessions.delete(s.key);
    fs.promises.rm(s.cacheDir, {recursive: true, force: true}).catch(() => {});
  }
}

async function ensureSession(key, meta, option) {
  cleanupSessions();
  const sk = safeName(key);
  let session = sessions.get(sk);
  if (session) {
    session.url = meta.url;
    session.headers = stripHopHeaders(meta.requestHeaders || meta.headers);
    session.timeout = option.timeout;
    session.refreshUrl = option.refreshUrl;
    session.lastAccess = Date.now();
    return session;
  }

  const total = meta.contentLength;
  const wanted = Math.max(1, Number(option.parts) || 16);
  const parts = Math.min(wanted, Math.max(1, Math.ceil(total / (4 * 1024 * 1024))));
  const partSize = Math.ceil(total / parts);
  const cacheDir = join(CACHE_ROOT, sk);
  session = {
    key: sk,
    url: meta.url,
    headers: stripHopHeaders(meta.requestHeaders || meta.headers),
    refreshUrl: option.refreshUrl,
    timeout: option.timeout,
    total,
    parts: [],
    partSize,
    cacheDir,
    activeReaders: 0,
    stopped: false,
    lastAccess: Date.now(),
    ready: fs.promises.mkdir(cacheDir, {recursive: true}),
  };
  sessions.set(sk, session);
  await session.ready;

  for (let i = 0; i < parts; i++) {
    const start = i * partSize;
    const end = Math.min(total - 1, (i + 1) * partSize - 1);
    const task = {
      idx: i,
      start,
      end,
      file: join(cacheDir, `${String(i).padStart(3, '0')}.part`),
      downloaded: 0,
      done: false,
      error: null,
      writer: null,
      resp: null,
    };
    session.parts.push(task);
    downloadPart(session, i).catch((e) => {
      task.error = e;
      console.error(`[baidu-parallel] 分片 ${i} 异常:`, e?.message || e);
    });
  }

  debug.sessions++;
  debug.parts += parts;
  debug.recent.unshift({at: new Date().toISOString(), key: sk, total, parts, partSize});
  if (debug.recent.length > 20) debug.recent.length = 20;
  return session;
}

async function waitForData(task, offset, isAborted) {
  while (!isAborted()) {
    if (task.downloaded > offset) return true;
    if (task.done || task.error) return false;
    await sleep(10);
  }
  return false;
}

export default async function parallelRange(inReq, outResp, url, headers, option = {}) {
  await ready;
  const timeout = Math.max(10000, Number(option.timeout) || 30000);
  const key = `baidu:${String(inReq.params?.shareId || '')}:${String(inReq.params?.fileId || '')}`;
  const meta = await probe(url, headers, timeout, option.refreshUrl);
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

  const session = await ensureSession(key, meta, {timeout, parts: option.parts || 16, refreshUrl: option.refreshUrl});

  // 起播保护：先等第一段真正下到数据，再发响应头。
  // 这样上游 Range 全失败时还能回退老 chunkStream，避免播放器一直挂在空流上。
  const firstTask = session.parts[0];
  const deadline = Date.now() + 5000;
  while (firstTask.downloaded <= 0 && !firstTask.error && Date.now() < deadline) {
    await sleep(50);
  }
  if (firstTask.downloaded <= 0) {
    const why = firstTask.error?.message || '上游 5 秒未返回数据';
    recordParallelError(0, 'startup', firstTask.error || new Error(why));
    throw new Error(`百度并行下载未启动: ${why}`);
  }

  session.activeReaders++;
  session.lastAccess = Date.now();

  const start = range.start;
  const end = Math.min(range.end, total - 1);
  const outHeaders = stripHopHeaders(meta.headers);
  outHeaders['accept-ranges'] = 'bytes';
  outHeaders['content-length'] = String(end - start + 1);
  if (range.partial) outHeaders['content-range'] = `bytes ${start}-${end}/${total}`;
  outResp.code(range.partial ? 206 : 200);
  outResp.headers(outHeaders);

  const stream = new PassThrough();
  let aborted = false;
  stream.on('close', () => {
    aborted = true;
    session.activeReaders = Math.max(0, session.activeReaders - 1);
    session.lastAccess = Date.now();
  });
  const isAborted = () => aborted || stream.destroyed;

  (async () => {
    let pos = start;
    while (pos <= end && !isAborted()) {
      const idx = Math.min(session.parts.length - 1, Math.floor(pos / session.partSize));
      const task = session.parts[idx];
      const offset = pos - task.start;
      const ok = await waitForData(task, offset, isAborted);
      if (isAborted()) return;
      if (!ok) {
        if (task.error) {
          const err = new Error(`百度并行分片 ${idx} 下载失败: ${task.error?.message || task.error}`);
          console.error('[baidu-parallel] 输出中断:', err.message);
          stream.destroy(err);
        } else {
          stream.end();
        }
        return;
      }
      const available = task.downloaded - offset;
      if (available <= 0) continue;
      const len = Math.max(0, Math.min(READ_SIZE, available, task.end - pos + 1, end - pos + 1));
      if (!len) continue;
      const buf = Buffer.alloc(len);
      const fd = await fs.promises.open(task.file, 'r');
      let bytesRead = 0;
      try {
        const r = await fd.read(buf, 0, len, offset);
        bytesRead = r.bytesRead;
      } finally {
        await fd.close().catch(() => {});
      }
      if (!bytesRead) {
        await sleep(5);
        continue;
      }
      if (!stream.write(buf.subarray(0, bytesRead))) await once(stream, 'drain');
      pos += bytesRead;
      session.lastAccess = Date.now();
    }
    stream.end();
  })().catch((e) => {
    console.error('[baidu-parallel] 输出异常:', e?.message || e);
    stream.destroy(e);
  });

  return stream;
}
