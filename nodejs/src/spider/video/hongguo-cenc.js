/**
 * 红果 CENC（cenc-aes-ctr）MP4 Range 流式解密与 moov 还原。
 *
 * 逻辑按《红果短剧-v15.py》的 derive_content_key / _rewrite_moov / _sample_table /
 * _StreamSession 翻译为 Node 原生 crypto + 内存分片缓存：
 *  - 边下边解（1MB 分片），完整支持 HTTP Range / 206 / HEAD；
 *  - 不落盘缓存视频（纯内存 LRU，进程退出即释放）；
 *  - CDN URL 过期（401/403）时自动回调刷新取流模型，换 main_url / backup_url；
 *  - CDN 请求只带 User-Agent 与 Range（部分边缘节点带 Referer 会 403）。
 */
import crypto from 'node:crypto';
import {Readable} from 'node:stream';

export const MEDIA_UA = 'com.phoenix.read/74232';
const CHUNK_SIZE = 1 << 20;
const HEAD_PROBE = 1 << 18;
const SESSION_TTL = 15 * 60 * 1000;
const MAX_SESSIONS = 24;
const MAX_CACHED_CHUNKS = 48;

const PLAYABLE_VIDEO_CODECS = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp09', 'mp4v']);
const AUDIO_SAMPLE_CODECS = new Set(['mp4a', 'ac-3', 'ec-3', 'opus', 'alac', 'samr', 'dtsc', 'flac']);
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'mvex']);

/** v15 derive_content_key：spade_a base64 → 16 字节 CENC 内容密钥。 */
export function deriveContentKey(spadeB64) {
    const b64 = String(spadeB64 || '').replace(/-/g, '+').replace(/_/g, '/');
    const raw = Buffer.from(b64, 'base64');
    if (raw.length < 3) throw new Error('spade_a 太短');
    let v8 = raw.length - (raw[0] ^ raw[1] ^ raw[2]) + 47;
    if (v8 <= 0 || 1 + v8 > raw.length) v8 = raw.length - 1;
    if (v8 < 33) throw new Error('spade_a 长度异常');
    const value = Buffer.from(raw.subarray(1, 1 + v8));
    let va = 85, vb = 246;
    for (let index = 0; index < v8; index++) {
        const previous = (index & 1) ? va : vb;
        if (index & 1) va = value[index];
        else vb = value[index];
        let pop = 0, x = index;
        while (x) { pop += x & 1; x >>>= 1; }
        value[index] = (-21 - pop + (previous ^ value[index])) & 0xff;
    }
    const hexAscii = value.subarray(1, 33).toString('ascii');
    if (!/^[0-9a-fA-F]{32}$/.test(hexAscii)) throw new Error('spade_a 密钥材料无效');
    return Buffer.from(hexAscii, 'hex');
}

/** v15 _decrypt_spade_url：非 http 开头的加密 main_url 用 model.key_seed 解出明文 URL。 */
export function decryptSpadeUrl(value, keySeedB64) {
    const raw = Buffer.from(String(value || ''), 'base64');
    if (raw.length < 20 || raw[0] !== 0xa8 || raw[2] !== 0x01 || raw[3] !== 0x00) {
        throw new Error('spade URL 头无效');
    }
    const cipherLen = raw.length - 4 - ((raw.length - 4) % 16);
    const cipherData = raw.subarray(4, 4 + cipherLen);
    const constants = Buffer.from(
        '4dd4c2e6b83162090e52b3c7a6733ba4' +
        '1cb2462b829ab58a196b39db57177524' +
        'f49baf7f08e8d68d26a72e37c1a95a2f' +
        '1f05a51892aef2949732b62a38aadd58', 'hex');
    const keySeed = Buffer.from(String(keySeedB64 || ''), 'base64');
    const first = crypto.createHash('sha512').update(keySeed).digest();
    const second = crypto.createHash('sha512').update(Buffer.concat([first, constants])).digest();
    const d = crypto.createDecipheriv('aes-128-cbc', second.subarray(0, 16), second.subarray(16, 32));
    let plain = Buffer.concat([d.update(cipherData), d.final()]);
    if (plain.length) {
        const pad = plain[plain.length - 1];
        if (pad >= 1 && pad <= 16 && pad <= plain.length) plain = plain.subarray(0, plain.length - pad);
    }
    return plain.toString('utf8').replace(/\0+$/, '');
}

function readBoxes(buf, start, end) {
    const out = [];
    let p = start;
    while (p + 8 <= end) {
        let size = buf.readUInt32BE(p);
        let hdr = 8;
        const type = buf.toString('latin1', p + 4, p + 8);
        if (size === 1 && p + 16 <= end) {
            size = Number(buf.readBigUInt64BE(p));
            hdr = 16;
        } else if (size === 0) {
            size = end - p;
        }
        if (size < hdr || p + size > end) break;
        out.push({type, offset: p, size, hdr, bodyStart: p + hdr, bodyEnd: p + size});
        p += size;
    }
    return out;
}

function child(boxes, type) {
    return boxes.find((b) => b.type === type) || null;
}

function findPath(buf, node, path) {
    let cur = node;
    for (const name of path) {
        cur = child(readBoxes(buf, cur.bodyStart, cur.bodyEnd), name);
        if (!cur) return null;
    }
    return cur;
}

function originalFormatNear(buf, entryStart, entryEnd, fallback) {
    const end = Math.min(entryEnd, entryStart + 800, buf.length);
    const blob = buf.subarray(entryStart, end);
    let idx = 0;
    while (true) {
        const pos = blob.indexOf('frma', idx);
        if (pos < 0 || pos + 8 > blob.length) return fallback;
        const fmt = blob.subarray(pos + 4, pos + 8);
        if (fmt.length === 4 && !fmt.equals(Buffer.from([0, 0, 0, 0])) &&
            fmt.toString('latin1') !== 'encv' && fmt.toString('latin1') !== 'enca') {
            let printable = true;
            for (const c of fmt) if (c < 32 || c >= 127) printable = false;
            if (printable) return fmt;
        }
        idx = pos + 4;
    }
}

/** 收集 moov 内视频轨 fourcc（encv 沿 frma 还原），用于拒绝 VVC/bytevc2。 */
export function moovVideoCodecs(buf, moov) {
    const codecs = new Set();
    const stack = [moov];
    while (stack.length) {
        const node = stack.pop();
        for (const c of readBoxes(buf, node.bodyStart, node.bodyEnd)) {
            if (CONTAINERS.has(c.type)) {
                stack.push(c);
            } else if (c.type === 'stsd') {
                const count = buf.readUInt32BE(c.bodyStart + 4);
                let entry = c.bodyStart + 8;
                for (let i = 0; i < count && entry + 8 <= c.bodyEnd; i++) {
                    const entrySize = buf.readUInt32BE(entry);
                    if (entrySize < 8 || entry + entrySize > c.bodyEnd) break;
                    let fourcc = buf.subarray(entry + 4, entry + 8).toString('latin1');
                    if (fourcc === 'encv' || fourcc === 'enca') {
                        fourcc = originalFormatNear(buf, entry, entry + entrySize, '').toString('latin1');
                    }
                    if (fourcc && !AUDIO_SAMPLE_CODECS.has(fourcc)) codecs.add(fourcc);
                    entry += entrySize;
                }
            }
        }
    }
    return codecs;
}

/** 把 encv/enca 还原为 frma 原编码，并将 sinf 改名 free 清零，使播放器按普通 MP4 解码。 */
export function rewriteMoovInPlace(buf, moovStart, moovEnd) {
    for (const tag of ['encv', 'enca']) {
        let p = moovStart + 4;
        while ((p = buf.indexOf(tag, p)) >= 0 && p < moovEnd) {
            if (p >= 4) {
                const entryStart = p - 4;
                const entrySize = buf.readUInt32BE(entryStart);
                const entryEnd = Math.min(moovEnd, entryStart + (entrySize >= 8 ? entrySize : 800));
                const fmt = originalFormatNear(buf, p - 4, entryEnd, null);
                if (fmt) buf.write(fmt.toString('latin1'), p, 'latin1');
            }
            p += 4;
        }
    }
    let p = moovStart + 4;
    while ((p = buf.indexOf('sinf', p)) >= 0 && p < moovEnd) {
        if (p >= moovStart + 4) {
            const size = buf.readUInt32BE(p - 4);
            const end = p - 4 + size;
            if (size >= 8 && size < 50000 && end <= moovEnd) {
                buf.write('free', p, 'latin1');
                buf.fill(0, p + 4, end);
                p = end;
                continue;
            }
        }
        p += 4;
    }
}

function parseTrackSamples(buf, trak, moovOffset) {
    const stbl = findPath(buf, trak, ['mdia', 'minf', 'stbl']);
    if (!stbl) return null;
    const kids = readBoxes(buf, stbl.bodyStart, stbl.bodyEnd);
    const stsz = child(kids, 'stsz'), stco = child(kids, 'stco'), co64 = child(kids, 'co64');
    const stsc = child(kids, 'stsc'), saiz = child(kids, 'saiz'), saio = child(kids, 'saio');
    if (!stsz || !stsc || !saiz || !saio || (!stco && !co64)) return null;

    const defaultSize = buf.readUInt32BE(stsz.bodyStart + 4);
    const sampleCount = buf.readUInt32BE(stsz.bodyStart + 8);
    if (!sampleCount || sampleCount > 5_000_000) return null;
    const sizes = defaultSize
        ? new Array(sampleCount).fill(defaultSize)
        : Array.from({length: sampleCount}, (_, i) => buf.readUInt32BE(stsz.bodyStart + 12 + i * 4));

    const chunkTable = stco || co64;
    const cw = stco ? 4 : 8;
    const chunkCount = buf.readUInt32BE(chunkTable.bodyStart + 4);
    const offsets = Array.from({length: chunkCount}, (_, i) => cw === 4
        ? buf.readUInt32BE(chunkTable.bodyStart + 8 + i * 4)
        : Number(buf.readBigUInt64BE(chunkTable.bodyStart + 8 + i * 8)));

    const stscCount = buf.readUInt32BE(stsc.bodyStart + 4);
    const entries = Array.from({length: stscCount}, (_, i) => [
        buf.readUInt32BE(stsc.bodyStart + 8 + i * 12),
        buf.readUInt32BE(stsc.bodyStart + 12 + i * 12),
    ]);
    const chunkSamples = new Array(chunkCount).fill(0);
    entries.forEach(([fc, spc], i) => {
        const end = i + 1 < entries.length ? entries[i + 1][0] - 1 : chunkCount;
        for (let c = Math.max(0, fc - 1); c < Math.min(end, chunkCount); c++) chunkSamples[c] = spc;
    });

    const saizFlags = buf.readUIntBE(saiz.bodyStart + 1, 3);
    const saizCur = saiz.bodyStart + (saizFlags & 1 ? 12 : 4);
    if (saizCur + 5 > saiz.bodyEnd) return null;
    const defaultAux = buf[saizCur];
    const auxCount = buf.readUInt32BE(saizCur + 1);
    const auxSizes = defaultAux
        ? new Array(auxCount).fill(defaultAux)
        : Array.from({length: auxCount}, (_, i) => buf[saizCur + 5 + i]);

    const saioFlags = buf.readUIntBE(saio.bodyStart + 1, 3);
    const saioCur = saio.bodyStart + (saioFlags & 1 ? 12 : 4);
    const wide = buf[saio.bodyStart] === 1;
    const saioEntryCount = buf.readUInt32BE(saioCur);
    if (saioEntryCount < 1) return null;
    const auxOffset = wide
        ? Number(buf.readBigUInt64BE(saioCur + 4))
        : buf.readUInt32BE(saioCur + 4);

    return {sizes, offsets, chunkSamples, auxSizes, auxOffset, sampleCount, moovOffset};
}

function addCounter(iv16, blocks) {
    const out = Buffer.from(iv16);
    let carry = BigInt(blocks) & 0xffffffffffffffffn;
    for (let i = 15; i >= 0 && carry > 0n; i--) {
        const sum = BigInt(out[i]) + (carry & 0xffn);
        out[i] = Number(sum & 0xffn);
        carry = (carry >> 8n) + (sum >> 8n);
    }
    return out;
}

/** 对覆盖 [absStart, absEnd) 的字节段按样本边界做 AES-128-CTR 解密（就地写回）。 */
export function decryptRegion(buf, absStart, samples, key) {
    if (!key) return buf;
    const absEnd = absStart + buf.length;
    let lo = 0, hi = samples.length - 1, startIdx = samples.length;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (samples[mid].end > absStart) { startIdx = mid; hi = mid - 1; }
        else lo = mid + 1;
    }
    for (let i = startIdx; i < samples.length; i++) {
        const s = samples[i];
        if (s.start >= absEnd) break;
        const c = Math.max(absStart, s.start);
        const u = Math.min(absEnd, s.end);
        if (c >= u) continue;
        const inSample = c - s.start;
        const skip = inSample % 16;
        const ivCounter = addCounter(s.iv, Math.floor(inSample / 16));
        const d = crypto.createDecipheriv('aes-128-ctr', key, ivCounter);
        d.setAutoPadding(false);
        if (skip) d.update(Buffer.alloc(skip));
        const dec = Buffer.concat([d.update(buf.subarray(c - absStart, u - absStart)), d.final()]);
        dec.copy(buf, c - absStart);
    }
    return buf;
}

async function fetchRangeFromUrls(session, start, end, signal) {
    let lastErr = null;
    for (let round = 0; round < 2; round++) {
        const urls = session.urls;
        const tried = new Set();
        for (let k = 0; k < urls.length + 1; k++) {
            const u = urls[(session.urlIndex + k) % urls.length];
            if (!u || tried.has(u)) continue;
            tried.add(u);
            try {
                const axios = session.axios;
                const r = await axios.get(u, {
                    timeout: 25000,
                    responseType: 'arraybuffer',
                    proxy: false,
                    signal,
                    headers: {'User-Agent': MEDIA_UA, Range: `bytes=${start}-${end}`},
                    validateStatus: () => true,
                    maxContentLength: 32 * 1024 * 1024,
                });
                const data = Buffer.from(r.data || []);
                const cr = String(r.headers?.['content-range'] || '');
                const m = cr.match(/^bytes\s+(\d+)-(\d+)\/(\d+)$/i);
                if (r.status === 206 && m) {
                    const s = Number(m[1]), e = Number(m[2]), total = Number(m[3]);
                    if (s === start && data.length === e - s + 1 && total > 0) {
                        session.total = total;
                        session.urlIndex = (session.urlIndex + k) % urls.length;
                        return {data, total};
                    }
                }
                if (r.status === 200 && start === 0) {
                    return {data: data.subarray(0, end + 1), total: data.length};
                }
                if (r.status === 401 || r.status === 403 || r.status === 416) {
                    lastErr = new Error(`CDN HTTP ${r.status}`);
                    break; // 换下一个 URL；全部 403 时触发模型刷新
                }
                lastErr = new Error(`CDN Range 异常 HTTP ${r.status}`);
            } catch (err) {
                if (signal?.aborted) throw err;
                lastErr = err;
            }
        }
        if (signal?.aborted) throw lastErr || new Error('aborted');
        if (typeof session.refreshModel === 'function') {
            try {
                await session.refreshModel(session);
            } catch (err) {
                lastErr = err;
            }
        }
    }
    throw lastErr || new Error('CDN 取流失败');
}

async function prepareSession(session) {
    if (session.preparing) return session.preparing;
    session.preparing = (async () => {
        const first = await fetchRangeFromUrls(session, 0, HEAD_PROBE - 1);
        let prefix = first.data;
        if (prefix.length < 16 || prefix.toString('latin1', 4, 8) !== 'ftyp') {
            throw new Error('红果媒体不是 MP4');
        }
        const tops = readBoxes(prefix, 0, prefix.length);
        let moov = tops.find((b) => b.type === 'moov');
        if (!moov) {
            // moov 不在前 256KB：单独按顶层盒头扫描找到 moov 偏移
            let p = 0;
            while (p + 8 <= first.total && p + 8 <= prefix.length) {
                let size = prefix.readUInt32BE(p), hdr = 8;
                const type = prefix.toString('latin1', p + 4, p + 8);
                if (size === 1 && p + 16 <= prefix.length) { size = Number(prefix.readBigUInt64BE(p)); hdr = 16; }
                if (size < hdr) break;
                if (type === 'moov') { moov = {type, offset: p, size, hdr, bodyStart: p + hdr, bodyEnd: p + size}; break; }
                p += size;
            }
        }
        if (!moov || moov.size <= 8 || moov.size > 32 * 1024 * 1024) {
            throw new Error('未找到有效 moov 顶层盒');
        }
        const moovEnd = moov.offset + moov.size;
        if (moovEnd > first.total) throw new Error('moov 越界');
        if (moovEnd > prefix.length) {
            const more = await fetchRangeFromUrls(session, prefix.length, moovEnd - 1);
            prefix = Buffer.concat([prefix, more.data.subarray(0, moovEnd - prefix.length)]);
        }
        prefix = prefix.subarray(0, moovEnd);
        // 非 faststart（moov 在 mdat 之后）不破坏绝对偏移，直接拒绝流式样本表，走整段回退
        const mdat = tops.find((b) => b.type === 'mdat');
        if (mdat && mdat.offset < moov.offset) {
            throw new Error('MP4 非 faststart（moov 在 mdat 后）');
        }
        const codecs = moovVideoCodecs(prefix, moov);
        for (const c of codecs) {
            if (!PLAYABLE_VIDEO_CODECS.has(c)) throw new Error(`不可播放编码 ${c}`);
        }
        const samples = [];
        let needExternalAux = false;
        for (const trak of readBoxes(prefix, moov.bodyStart, moov.bodyEnd).filter((b) => b.type === 'trak')) {
            const parsed = parseTrackSamples(prefix, trak, moov.offset);
            if (!parsed) continue;
            const {sizes, offsets, chunkSamples, auxSizes, auxOffset, sampleCount} = parsed;
            const auxLen = auxSizes.reduce((acc, n) => acc + Math.max(n, 8), 0);
            let aux = null;
            if (auxOffset >= moov.offset && auxOffset + auxLen <= moovEnd) {
                aux = prefix.subarray(auxOffset, auxOffset + auxLen);
            } else {
                aux = (await fetchRangeFromUrls(session, auxOffset, auxOffset + auxLen - 1)).data;
                needExternalAux = true;
            }
            let si = 0, ai = 0;
            for (let ci = 0; ci < offsets.length; ci++) {
                let cur = offsets[ci];
                for (let k = 0; k < chunkSamples[ci]; k++) {
                    if (si >= sampleCount || si >= sizes.length) break;
                    if (si >= auxSizes.length) throw new Error('CENC 辅助信息数量不足');
                    const size = sizes[si];
                    const es = Math.max(auxSizes[si], 8);
                    const iv = Buffer.alloc(16);
                    aux.copy(iv, 0, ai, ai + Math.min(es, 8));
                    samples.push({start: cur, end: cur + size, iv});
                    cur += size; si++; ai += es;
                }
            }
        }
        if (session.key && !samples.length) throw new Error('moov 中没有可解密的 CENC 样本');
        samples.sort((a, b) => a.start - b.start);
        rewriteMoovInPlace(prefix, moov.offset, moovEnd);
        session.header = prefix;
        session.samples = samples;
        session.total = first.total;
        session._needExternalAux = needExternalAux;
        return session;
    })().catch((e) => {
        session.preparing = null;
        throw e;
    });
    return session.preparing;
}

function parseRangeHeader(header, total) {
    if (!header) return null;
    const m = String(header).match(/^\s*bytes=(\d*)-(\d*)\s*$/i);
    if (!m || (!m[1] && !m[2])) return 'invalid';
    let start, end;
    if (m[1]) {
        start = Number(m[1]);
        end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
    } else {
        const suffix = Number(m[2]);
        if (!suffix) return 'invalid';
        start = Math.max(0, total - suffix);
        end = total - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= total || start > end) return 'invalid';
    return [start, end];
}

export function createCencProxyManager(axios) {
    const sessions = new Map(); // key `${vid}|${q}` -> session

    async function getSession(vid, quality, modelBundle, loadFreshModel) {
        const key = `${vid}|${quality}`;
        const now = Date.now();
        for (const [k, s] of sessions) {
            if (now - s.lastUsed > SESSION_TTL) sessions.delete(k);
        }
        let s = sessions.get(key);
        if (s && s.keyHex === (modelBundle.keyHex || '') && now - s.builtAt < SESSION_TTL) {
            s.lastUsed = now;
            s.urls = modelBundle.urls;
            return s;
        }
        const item = modelBundle.item;
        const contentKey = modelBundle.keyHex ? Buffer.from(modelBundle.keyHex, 'hex') : null;
        const spade = item.spade_a || item.encrypt_info?.spade_a || '';
        const session = {
            vid,
            quality,
            axios,
            item,
            key: contentKey,
            keyHex: modelBundle.keyHex || '',
            hasSpade: Boolean(spade),
            urls: modelBundle.urls,
            urlIndex: 0,
            total: 0,
            header: Buffer.alloc(0),
            samples: [],
            chunks: new Map(),
            lastUsed: now,
            builtAt: now,
            preparing: null,
            refreshModel: async (sess) => {
                const fresh = await loadFreshModel(sess.vid, sess.quality);
                sess.item = fresh.item;
                sess.urls = fresh.urls;
                sess.urlIndex = 0;
                // 内容密钥不变；若模型换成未加密流则同步 key
                if (sess.hasSpade) sess.key = Buffer.from(fresh.keyHex, 'hex');
            },
        };
        await prepareSession(session);
        sessions.set(key, session);
        while (sessions.size > MAX_SESSIONS) {
            const oldestKey = [...sessions.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]?.[0];
            if (!oldestKey) break;
            sessions.delete(oldestKey);
        }
        return session;
    }

    async function getChunk(session, idx) {
        const cached = session.chunks.get(idx);
        if (cached) {
            session.chunks.delete(idx);
            session.chunks.set(idx, cached); // LRU 触达
            return cached;
        }
        const s = idx * CHUNK_SIZE;
        const e = Math.min(s + CHUNK_SIZE, session.total);
        if (s >= e) return Buffer.alloc(0);
        const out = Buffer.alloc(e - s);
        const hLen = session.header.length;
        if (s < hLen) session.header.copy(out, 0, s, Math.min(e, hLen));
        const ds = Math.max(s, hLen);
        if (ds < e) {
            const part = await fetchRangeFromUrls(session, ds, e - 1);
            const expected = e - ds;
            const seg = part.data.length === expected ? part.data : part.data.subarray(0, expected);
            decryptRegion(seg, ds, session.samples, session.key);
            seg.copy(out, ds - s);
        }
        session.chunks.set(idx, out);
        while (session.chunks.size > MAX_CACHED_CHUNKS) {
            session.chunks.delete(session.chunks.keys().next().value);
        }
        return out;
    }

    /** Fastify GET / HEAD 处理器：把会话输出为带 Range 的 MP4 流。 */
    async function handle(req, reply) {
        const q = req.query || {};
        const vid = String(q.vid || '');
        const quality = String(q.q || '1080');
        const loader = req.cencLoader; // 由路由闭包注入
        if (!/^\d+$/.test(vid) || !/^\d{3,4}$/.test(quality)) {
            return reply.code(400).send('无效的红果播放参数');
        }
        try {
            const bundle = await loader(vid, quality, false);
            const session = await getSession(vid, quality, bundle, async (sv, sq) => loader(sv, sq, true));
            session.lastUsed = Date.now();
            const parsed = parseRangeHeader(req.headers.range, session.total);
            if (parsed === 'invalid') {
                return reply.code(416).header('Content-Range', `bytes */${session.total}`).send();
            }
            const [start, end] = parsed || [0, session.total - 1];
            const partial = Boolean(parsed);
            reply.code(partial ? 206 : 200);
            reply.type('video/mp4');
            reply.header('Accept-Ranges', 'bytes');
            reply.header('Cache-Control', 'no-store');
            reply.header('Access-Control-Allow-Origin', '*');
            reply.header('Content-Length', String(end - start + 1));
            if (partial) reply.header('Content-Range', `bytes ${start}-${end}/${session.total}`);
            if (req.method === 'HEAD') return reply.send();

            const firstIdx = Math.floor(start / CHUNK_SIZE);
            let prefetched = getChunk(session, firstIdx).catch((e) => e);
            async function* stream() {
                for (let idx = firstIdx; idx * CHUNK_SIZE <= end; idx++) {
                    const chunkOrErr = await prefetched;
                    if (chunkOrErr instanceof Error) throw chunkOrErr;
                    if (idx + 1 <= Math.floor(end / CHUNK_SIZE)) {
                        prefetched = getChunk(session, idx + 1).catch((e) => e);
                    }
                    const off = idx * CHUNK_SIZE;
                    yield chunkOrErr.subarray(Math.max(0, start - off), Math.min(chunkOrErr.length, end - off + 1));
                }
            }
            return reply.send(Readable.from(stream()));
        } catch (err) {
            req.log?.warn?.(`[hongguo] CENC 流失败 vid=${vid} q=${quality}: ${err?.message || err}`);
            if (reply.sent) return reply;
            return reply.code(502).send(String(err?.message || '红果播放流获取失败'));
        }
    }

    return {getSession, handle};
}
