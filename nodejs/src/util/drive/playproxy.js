/**
 * 我的网盘 · 本地播放代理
 *
 * 两类加速：
 *  1) HLS（夸克/UC 官方转码 m3u8）：重写播放列表，分片走本地代理。
 *     播放器一次只顺序拉 2s 小分片，单连接 RTT 高、CDN 限速时很慢；
 *     这里在后台并发预取后续若干分片并做内存缓存，播放器请求时直接命中。
 *  2) 直链（百度等）：走 chunkStream 分段并发代理（与分享源同一套加速）。
 *
 * 会话按 token 存内存，TTL 6 小时，超限按最久未访问淘汰。
 */
import axios from 'axios';
import CryptoJS from 'crypto-js';
import chunkStream from '../chunk.js';
import smartChunkStream from '../smart-chunk.js';
import {chunkOption} from '../play-mode.js';

const client = axios.create({timeout: 30000, validateStatus: () => true, proxy: false});

const MAX_TOKENS = 48;
const TOKEN_TTL = 6 * 60 * 60 * 1000;
const PLAYLIST_TTL = 15000;
const MAX_SEG_BYTES = 48 * 1024 * 1024;
const PREFETCH_AHEAD = 6;
const PREFETCH_CONCURRENCY = 6;

/** token -> entry */
const entries = new Map();

const md5 = (s) => CryptoJS.enc.Hex.stringify(CryptoJS.MD5(String(s))).toString();
const newToken = () => md5(`${Date.now()}:${Math.random()}:${process.hrtime.bigint()}`).slice(0, 24);

/** 稳定的分片缓存键（同一文件多次播放/拖动可复用已下分片） */
export const entryKey = (pan, id) => md5(`${pan}:${id}`);

export const isHlsUrl = (url) => /\.m3u8(\?|#|$)/i.test(String(url || ''));

const resourceKind = (url) => {
    const p = String(url || '').split('?')[0].split('#')[0].toLowerCase();
    if (p.endsWith('.m3u8')) return 'playlist';
    if (p.endsWith('.ts')) return 'ts';
    if (p.endsWith('.m4s') || p.endsWith('.mp4') || p.endsWith('.m4v')) return 'mp4';
    return 'bin';
};

const isSegmentKind = (kind) => kind === 'ts' || kind === 'mp4' || kind === 'bin';

function prune() {
    const now = Date.now();
    for (const [k, e] of entries) {
        if (now - e.at > TOKEN_TTL) entries.delete(k);
    }
    if (entries.size <= MAX_TOKENS) return;
    const oldest = [...entries.entries()].sort((a, b) => a[1].at - b[1].at);
    for (let i = 0; i < oldest.length - MAX_TOKENS; i++) entries.delete(oldest[i][0]);
}

/**
 * 注册一个播放会话。
 * @param {Object} o {pan, url, headers, refresh}
 * @returns {Object} entry（含 token / kind）
 */
export function registerEntry(o) {
    prune();
    const entry = {
        token: newToken(),
        cacheKey: String(o.key || newToken()),
        pan: String(o.pan || ''),
        url: String(o.url || ''),
        headers: o.headers || {},
        refresh: typeof o.refresh === 'function' ? o.refresh : null,
        kind: isHlsUrl(o.url) ? 'hls' : 'stream',
        at: Date.now(),
        // HLS 状态
        playlist: null,
        resources: [],
        resMap: new Map(),
        segs: new Map(),
        segBytes: 0,
        inflight: new Map(),
        prefetchQueue: [],
        prefetching: 0,
        cursor: -1,
    };
    entries.set(entry.token, entry);
    return entry;
}

export const getEntry = (token) => entries.get(String(token || '')) || null;

/** 重新取一次上游地址（m3u8 的 auth_key 或直链过期时） */
async function refreshEntry(entry) {
    if (!entry.refresh) return false;
    const next = await entry.refresh();
    const url = typeof next === 'string' ? next : next?.url;
    if (next && typeof next === 'object' && next.headers) entry.headers = next.headers;
    if (!url || url === entry.url) return false;
    entry.url = url;
    entry.playlist = null;
    entry.resources = [];
    entry.resMap.clear();
    entry.segs.clear();
    entry.segBytes = 0;
    entry.inflight.clear();
    entry.prefetchQueue = [];
    entry.cursor = -1;
    return true;
}

function registerResource(entry, absUrl, hint) {
    let idx = entry.resMap.get(absUrl);
    if (idx === undefined) {
        idx = entry.resources.length;
        entry.resources.push({url: absUrl, kind: hint || resourceKind(absUrl)});
        entry.resMap.set(absUrl, idx);
    }
    return idx;
}

/** 把上游 m3u8 改写成走本地代理的播放列表 */
export function rewritePlaylist(entry, text, baseUrl, proxyBase) {
    let base;
    try {
        base = new URL(baseUrl);
    } catch (e) {
        base = null;
    }
    const out = [];
    for (const raw of String(text || '').split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) {
            out.push(raw);
            continue;
        }
        if (line.startsWith('#')) {
            // EXT-X-KEY / EXT-X-MAP 等标签里的 URI 也改成走代理
            out.push(line.replace(/URI="([^"]+)"/g, (m, u) => {
                if (!base) return m;
                try {
                    const abs = new URL(u, base).toString();
                    const idx = registerResource(entry, abs, 'aux');
                    return `URI="${proxyBase}/r/${idx}"`;
                } catch (e) {
                    return m;
                }
            }));
            continue;
        }
        if (!base) {
            out.push(line);
            continue;
        }
        try {
            const abs = new URL(line, base).toString();
            const idx = registerResource(entry, abs, undefined);
            out.push(`${proxyBase}/r/${idx}`);
        } catch (e) {
            out.push(line);
        }
    }
    return out.join('\n');
}

async function fetchPlaylistText(entry, url) {
    try {
        const r = await client.get(url, {
            headers: entry.headers,
            timeout: 30000,
            responseType: 'text',
            transformResponse: [(d) => d],
        });
        if (r.status >= 200 && r.status < 300 && typeof r.data === 'string' && r.data.includes('#EXTM3U')) {
            return r.data;
        }
        console.warn('[mycloud] 播放列表获取失败:', r.status, String(r.data || '').slice(0, 80));
    } catch (e) {
        console.warn('[mycloud] 播放列表请求异常:', e?.message || e);
    }
    return '';
}

function trimCache(entry, keepIdx) {
    if (entry.segBytes <= MAX_SEG_BYTES && entry.segs.size <= 48) return;
    const keys = [...entry.segs.keys()].sort((a, b) => a - b);
    for (const k of keys) {
        if (entry.segBytes <= MAX_SEG_BYTES * 0.75 && entry.segs.size <= 36) break;
        if (k === keepIdx) continue;
        const it = entry.segs.get(k);
        entry.segBytes -= it.buf.length;
        entry.segs.delete(k);
    }
}

/** 取一个分片（内存缓存 / 合并并发请求 / 失败重试一次） */
function fetchSegment(entry, idx) {
    const cached = entry.segs.get(idx);
    if (cached) {
        entry.at = Date.now();
        return Promise.resolve(cached);
    }
    const running = entry.inflight.get(idx);
    if (running) return running;
    let res = entry.resources[idx];
    if (!res) return Promise.reject(new Error('分片不存在'));
    const task = (async () => {
        let lastErr = null;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                const r = await client.get(res.url, {
                    headers: entry.headers,
                    responseType: 'arraybuffer',
                    timeout: 60000,
                    maxRedirects: 5,
                });
                if (r.status >= 200 && r.status < 300 && r.data) {
                    const buf = Buffer.from(r.data);
                    const it = {buf, ct: String(r.headers?.['content-type'] || 'video/MP2T'), at: Date.now()};
                    entry.segs.set(idx, it);
                    entry.segBytes += buf.length;
                    trimCache(entry, idx);
                    return it;
                }
                lastErr = new Error(`HTTP ${r.status}`);
                if ([401, 403, 412].includes(r.status) && attempt === 0) {
                    // 直链/播放列表过期：换一次链再把列表重新解析
                    if (await refreshEntry(entry)) {
                        const next = await fetchPlaylistText(entry, entry.url);
                        if (next) {
                            entry.playlist = {text: next, at: Date.now()};
                            // 资源索引重新生成，本片改按新索引找
                            const proxyBase = entry.proxyBase || '';
                            rewritePlaylist(entry, next, entry.url, proxyBase);
                            res = entry.resources[idx] || res;
                        }
                    }
                }
            } catch (e) {
                lastErr = e;
            }
        }
        throw lastErr || new Error('分片获取失败');
    })();
    entry.inflight.set(idx, task);
    task.then(() => entry.inflight.delete(idx)).catch(() => entry.inflight.delete(idx));
    return task;
}

function pumpPrefetch(entry) {
    while (entry.prefetching < PREFETCH_CONCURRENCY && entry.prefetchQueue.length) {
        const idx = entry.prefetchQueue.shift();
        const res = entry.resources[idx];
        if (!res || !isSegmentKind(res.kind) || entry.segs.has(idx) || entry.inflight.has(idx)) continue;
        entry.prefetching++;
        fetchSegment(entry, idx)
            .catch(() => {})
            .finally(() => {
                entry.prefetching--;
                pumpPrefetch(entry);
            });
    }
}

function schedulePrefetch(entry, fromIdx, count = PREFETCH_AHEAD) {
    for (let i = fromIdx; i < fromIdx + count; i++) {
        const res = entry.resources[i];
        if (!res) break;
        if (!isSegmentKind(res.kind)) continue;
        if (entry.segs.has(i) || entry.inflight.has(i)) continue;
        if (!entry.prefetchQueue.includes(i)) entry.prefetchQueue.push(i);
    }
    pumpPrefetch(entry);
}

const proxyBaseOf = (req, token) => `${req.server.address().url}${req.server.prefix || ''}/proxy/${token}`;

/** GET /proxy/:token/index.m3u8 —— 返回重写后的播放列表 */
export async function handlePlaylist(req, reply) {
    const entry = getEntry(req.params.token);
    if (!entry) return reply.code(404).send('播放会话已过期，请重新选集');
    if (entry.kind !== 'hls') return reply.code(404).send('不是 HLS 播放会话');
    entry.at = Date.now();
    const proxyBase = proxyBaseOf(req, entry.token);
    entry.proxyBase = proxyBase;
    if (!entry.playlist || Date.now() - entry.playlist.at > PLAYLIST_TTL) {
        let text = await fetchPlaylistText(entry, entry.url);
        if (!text) {
            try {
                if (await refreshEntry(entry)) text = await fetchPlaylistText(entry, entry.url);
            } catch (e) {
                console.warn('[mycloud] 刷新播放地址失败:', e?.message || e);
            }
        }
        if (!text) return reply.code(502).send('播放列表获取失败，请重新选集');
        entry.playlist = {text, at: Date.now()};
    }
    const out = rewritePlaylist(entry, entry.playlist.text, entry.url, proxyBase);
    reply.header('Content-Type', 'application/vnd.apple.mpegurl');
    reply.header('Cache-Control', 'no-cache');
    // 起播预热：先把开头几个分片并发拉起来，缩短首帧等待
    schedulePrefetch(entry, 0);
    return reply.send(out);
}

/** GET /proxy/:token/r/:idx —— 分片 / 嵌套播放列表 / 密钥 */
export async function handleResource(req, reply) {
    const entry = getEntry(req.params.token);
    if (!entry) return reply.code(404).send('播放会话已过期，请重新选集');
    entry.at = Date.now();
    const idx = Number(req.params.idx);
    const res = entry.resources[idx];
    if (!res) return reply.code(404).send('资源不存在');
    const proxyBase = proxyBaseOf(req, entry.token);
    entry.proxyBase = proxyBase;

    if (res.kind === 'playlist') {
        const text = await fetchPlaylistText(entry, res.url);
        if (!text) return reply.code(502).send('播放列表获取失败');
        reply.header('Content-Type', 'application/vnd.apple.mpegurl');
        reply.header('Cache-Control', 'no-cache');
        return reply.send(rewritePlaylist(entry, text, res.url, proxyBase));
    }

    let item;
    try {
        item = await fetchSegment(entry, idx);
    } catch (e) {
        console.warn('[mycloud] 分片获取失败:', idx, e?.message || e);
        return reply.code(502).send('分片获取失败');
    }
    if (isSegmentKind(res.kind)) {
        // 播放器跳到别的位置时清掉旧预取队列，按新位置往后预取
        if (entry.cursor < 0 || Math.abs(idx - entry.cursor) > 2) entry.prefetchQueue = [];
        entry.cursor = idx;
        schedulePrefetch(entry, idx + 1);
    }
    const buf = item.buf;
    reply.header('Content-Type', item.ct || 'video/MP2T');
    reply.header('Accept-Ranges', 'bytes');
    reply.header('Cache-Control', 'public, max-age=3600');
    const range = String(req.headers?.range || '');
    if (range) {
        const m = /bytes=(\d*)-(\d*)/.exec(range);
        let start = m && m[1] !== '' ? Number(m[1]) : 0;
        let end = m && m[2] !== '' ? Number(m[2]) : buf.length - 1;
        if (!m) {
            start = 0;
            end = buf.length - 1;
        }
        if (start >= buf.length || start > end) {
            reply.header('Content-Range', `bytes */${buf.length}`);
            return reply.code(416).send();
        }
        end = Math.min(end, buf.length - 1);
        const slice = buf.subarray(start, end + 1);
        reply.code(206);
        reply.header('Content-Range', `bytes ${start}-${end}/${buf.length}`);
        reply.header('Content-Length', String(slice.length));
        return reply.send(slice);
    }
    reply.header('Content-Length', String(buf.length));
    return reply.send(buf);
}

/** GET /proxy/:token/stream —— 直链走 chunkStream 分段并发代理 */
export async function handleStream(req, reply) {
    const entry = getEntry(req.params.token);
    if (!entry) return reply.code(404).send('播放会话已过期，请重新选集');
    entry.at = Date.now();
    const extra = {timeout: 60000};
    if (entry.refresh) {
        extra.refreshUrl = async () => {
            const next = await entry.refresh();
            const url = typeof next === 'string' ? next : next?.url;
            if (next && typeof next === 'object' && next.headers) entry.headers = next.headers;
            return url || '';
        };
    }
    const opt = chunkOption(entry.pan, extra);
    // 百度走牛二同款 smart 代理：首片边下边推、跨请求缓存、预取去重；
    // 预检不支持 Range 时返回 null，回退老 chunkStream（会直接 302 到上游）
    if (entry.pan === 'baidu') {
        try {
            const smarted = await smartChunkStream(req, reply, entry.url, entry.cacheKey, entry.headers, {
                ...opt,
                noRedirect: true,
            });
            if (smarted) return smarted;
        } catch (e) {
            console.warn('[mycloud] smart 代理不可用，回退分段代理:', e?.message || e);
        }
    }
    return chunkStream(req, reply, entry.url, entry.cacheKey, entry.headers, opt);
}
