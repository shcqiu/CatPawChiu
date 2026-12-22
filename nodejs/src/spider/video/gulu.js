/**
 * 咕噜（gulu）— 从「豆儿」包同名实现移植。
 *
 * 这是一套带握手的自研协议：
 *  1) 握手：客户端生成 ECDH P-256 密钥对，把公钥+版本+设备信息 protobuf 化后
 *     deflate + AES-256-CBC（随机 key/iv）随请求头发给服务端；
 *     服务端回包同样解密，取 ECDH 共享密钥派生两级 HMAC 作为后续会话密钥。
 *  2) 业务：命令号 3 下的 61(search)/62(detail)/66(list) 子命令，
 *     请求体 deflateRaw + AES-256-GCM，外层再包一层 protobuf。
 *  3) 播放：非 m3u8 直链直接回；m3u8 走 /proxy 路由重写播放列表和分片地址，
 *     这样带 Referer/UA 的限制不会丢，也能避开跨域。
 *
 * 全部用 Node 原生 crypto/zlib/stream 实现，不引第三方 runtime。
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import {Readable} from 'node:stream';
import req from '../../util/req.js';
import {assertSafeUrl} from '../../util/safe-url.js';

/* ------------------------------ 常量 ------------------------------ */

const ENDPOINT = 'http://103.45.132.22:19987/app/bn/v2';
const UA = 'Dalvik/2.1.0 (Linux; U; Android 11; Pixel 4)';
const CLASS_LIST = [
    ['8', '电影'],
    ['9', '电视剧'],
    ['10', '综艺'],
    ['11', '动漫'],
    ['12', '短剧'],
    ['6', '纪录片'],
].map(([id, name]) => ({type_id: id, type_name: name}));

/** 第三方解析接口：按线路 ID 前缀选 */
const PARSE_APIS = [
    ['CO4K_', 'https://co4k.1ljx.com:32010/api/?key=6db7285d-c228-4cee-918e-67a01ef7c3f8&url='],
    ['rose_', 'https://co4k.1ljx.com:32010/api/?key=6db7285d-c228-4cee-918e-67a01ef7c3f8&url='],
    ['NBY-', 'https://api.nbyjson.top:7788/api/?key=8LJohkjTZHC2F9ct48&url='],
    ['qsvip-', 'https://jf.hxx2023.cc/api?key=Uw5rZokFSAywqcLN&url='],
    ['qingshan-', 'https://jf.hxx2023.cc/api?key=Uw5rZokFSAywqcLN&url='],
    ['JP-', 'http://111.170.58.215:4470/api.php?id='],
    ['xfy-', 'http://172.247.189.48:7788/dsxt/api.php?user=xt&key=969632c8da19b3ef8c56e5b51011d5e0&j=19227eae77225a30&url='],
];

const SOURCE_NAMES = {
    dyttm3u8: '电影天堂',
    bfzym3u8: '暴风资源',
    lzm3u8: '量子资源',
    ffm3u8: '非凡资源',
    qq: '腾讯视频',
    qiyi: '爱奇艺',
    youku: '优酷',
    newxfyun: '咕噜4K',
    xfyun: '咕噜4K二线',
    CO4K: '咕哝4K超清',
    jplink: '金牌极速',
    rose: '玫瑰4K',
    NBY: '蚂蚁资源',
    qsvip: '旋风VIP',
    qingshan: '青山资源',
};

/** 握手成功后探活请求里上报的客户端信息（protobuf 字节） */
const DEVICE_INFO = (() => {
    const buf = (fields) =>
        Buffer.concat(
            fields.map(([no, value]) => {
                if (typeof value === 'number' || typeof value === 'bigint') {
                    return Buffer.concat([encodeVarint(no * 8), encodeVarint(value)]);
                }
                const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
                return Buffer.concat([encodeVarint(no * 8 + 2), encodeVarint(bytes.length), bytes]);
            })
        );
    return buf([
        [1, 'v2'],
        [2, 'android'],
        [3, 'gulu'],
        [4, buf([
            [1, '咕噜咕噜'],
            [2, '2.3.0'],
            [3, 'com.asjdhjhd.mgd.p5'],
            [4, 'ac5255c0b1c436df1790e011b772bc1f'],
            [5, '20127'],
        ])],
    ]);
})();

/* ------------------------------ protobuf 极简编解码 ------------------------------ */

function encodeVarint(input) {
    let value = BigInt(input);
    if (value < 0n) throw new Error('咕噜字段不能为负数');
    const out = [];
    do {
        out.push(Number(value & 127n) | (value > 127n ? 128 : 0));
        value >>= 7n;
    } while (value);
    return Buffer.from(out);
}

/** fields: [[fieldNo, value|Buffer|string], ...] */
function encodeMessage(fields) {
    return Buffer.concat(
        fields.map(([no, value]) => {
            if (typeof value === 'number' || typeof value === 'bigint') {
                return Buffer.concat([encodeVarint(no * 8), encodeVarint(value)]);
            }
            const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
            return Buffer.concat([encodeVarint(no * 8 + 2), encodeVarint(bytes.length), bytes]);
        })
    );
}

/** 解码为 [[字段号, wireType, 值], ...] —— 咕噜需要同时判断 wireType */
function decodeMessage(input) {
    const buf = Buffer.from(input || []);
    let pos = 0;

    const readVarint = () => {
        let value = 0n;
        for (let shift = 0n; shift < 70n && pos < buf.length; shift += 7n) {
            const byte = buf[pos++];
            value |= BigInt(byte & 127) << shift;
            if (!(byte & 128)) return value;
        }
        throw new Error('咕噜 Protobuf varint 截断');
    };

    const fields = [];
    while (pos < buf.length) {
        const tag = Number(readVarint());
        const fieldNo = Math.floor(tag / 8);
        const wire = tag % 8;
        if (!fieldNo) throw new Error('咕噜 Protobuf 字段无效');
        if (wire === 0) {
            const v = readVarint();
            fields.push([fieldNo, wire, v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v]);
        } else {
            const len = wire === 2 ? Number(readVarint()) : wire === 1 ? 8 : wire === 5 ? 4 : -1;
            if (len < 0 || !Number.isSafeInteger(len) || pos + len > buf.length) {
                throw new Error('咕噜 Protobuf 长度无效');
            }
            fields.push([fieldNo, wire, buf.subarray(pos, pos + len)]);
            pos += len;
        }
    }
    return fields;
}

/** 默认取 wireType=2 的字符串字段 */
const fieldBytes = (msg, no, wire = 2) => msg.find(([n, w]) => n === no && w === wire)?.[2];
const fieldText = (msg, no) => fieldBytes(msg, no)?.toString('utf8') || '';
const fieldNum = (msg, no, wire = 0) => Number(msg.find(([n, w]) => n === no && w === wire)?.[2] || 0);
const allBytes = (msg, no) => msg.filter(([n, w]) => n === no && w === 2).map(([, , v]) => v);

const cleanName = (v) => String(v || '').replace(/[$#]/g, '_').trim();
const toPage = (v) => Math.max(1, Number.parseInt(v, 10) || 1);
const isHttp = (v) => /^https?:\/\//i.test(String(v || ''));
const isMedia = (v) => /\.(?:m3u8|mp4|mkv|flv|mpd)(?:[?#]|$)/i.test(String(v || ''));

/* ------------------------------ 会话 ------------------------------ */

class GuluSession {
    constructor(endpoint = ENDPOINT) {
        this.endpoint = endpoint;
        this.session = null;
        this.pending = null;
    }

    /** 统一 POST 入口：上游固定带这两个头 */
    async post(body, extraHeaders = {}) {
        try {
            const res = await req.post(this.endpoint, body, {
                headers: {
                    'User-Agent': UA,
                    'X-Player-Page-Protection': '1',
                    ...extraHeaders,
                },
                responseType: 'arraybuffer',
                timeout: 15000,
            });
            return Buffer.from(res.data);
        } catch (err) {
            throw new Error(`咕噜接口请求失败 (${err.response?.status || err.code || 'network'})`);
        }
    }

    /** ECDH 握手，成功后缓存会话 3 小时 */
    async ensureSession() {
        if (this.session?.expires > Date.now()) return this.session;
        if (this.pending) return this.pending;

        const task = (async () => {
            const ecdh = crypto.createECDH('prime256v1');
            const pubKey = ecdh.generateKeys();
            const handshakeKey = crypto.randomBytes(16).toString('hex');
            const iv = crypto.randomBytes(16);

            // 报文：字段1=客户端 ECDH 公钥，字段2=协议版本，字段3=能力集
            const hello = encodeMessage([
                [1, pubKey],
                [2, '1.0.0'],
                [3, encodeMessage([[1, 1], [2, 1], [3, 1]])],
            ]);
            const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(handshakeKey), iv);
            const encrypted = Buffer.concat([cipher.update(zlib.deflateSync(hello, {level: 5})), cipher.final()]);
            const payload = Buffer.from(Buffer.concat([iv, encrypted]).toString('base64'));

            const reply = await this.post(payload, {
                'Content-Type': 'text/plain',
                'X-Handshake-Key': handshakeKey,
            });
            const decoded = Buffer.from(reply.toString('utf8').trim(), 'base64');
            if (decoded.length < 32) throw new Error('咕噜握手响应不完整');

            const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(handshakeKey), decoded.subarray(0, 16));
            const plain = zlib.inflateSync(
                Buffer.concat([decipher.update(decoded.subarray(16)), decipher.final()])
            );
            const msg = decodeMessage(plain);
            const sessionId = fieldText(msg, 1);
            const serverPub = fieldBytes(msg, 2);
            if (!sessionId || serverPub?.length !== 65) throw new Error('咕噜握手未返回有效会话');

            // 两级 HMAC：先用 sessionId 杂凑 ECDH 共享密钥，再用结果派生请求密钥
            const shared = ecdh.computeSecret(serverPub);
            const seed = crypto.createHmac('sha256', sessionId).update(shared).digest();
            const key = crypto.createHmac('sha256', seed).update(Buffer.from('v2-session\u0001')).digest();
            const session = {
                id: sessionId,
                key,
                device: crypto.randomBytes(16).toString('hex'),
                expires: Date.now() + 3 * 36e5,
            };

            // 握手成功后服务端要求立即回一次探活请求：body 为空，握手信息放在字段 6
            await this.request(session, 1, 0, DEVICE_INFO);
            this.session = session;
            return session;
        })();

        this.pending = task;
        try {
            return await task;
        } finally {
            if (this.pending === task) this.pending = null;
        }
    }

    /** 加密请求 + 解密响应：字段2=命令号，字段3=子命令，字段6=业务 protobuf 体 */
    async request(session, command, subcommand, body = Buffer.alloc(0)) {
        const ts = Date.now();
        const inner = encodeMessage([
            [1, ts],
            [2, command],
            [3, subcommand],
            [4, session.device],
            [5, ''],
            [6, body],
            [7, ts],
        ]);
        const nonce = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', session.key, nonce);
        const encrypted = Buffer.concat([cipher.update(zlib.deflateRawSync(inner)), cipher.final()]);
        const sealed = Buffer.concat([nonce, encrypted, cipher.getAuthTag()]);
        const outer = encodeMessage([[1, ts], [2, sealed]]);

        const response = await this.post(outer, {
            'Content-Type': 'application/x-protobuf',
            'X-Session-Id': session.id,
        });
        const payload = fieldBytes(decodeMessage(response), 2);
        if (!payload || payload.length < 28) throw new Error('咕噜会话响应无效');

        const decipher = crypto.createDecipheriv('aes-256-gcm', session.key, payload.subarray(0, 12));
        decipher.setAuthTag(payload.subarray(-16));
        const plain = zlib.inflateRawSync(
            Buffer.concat([decipher.update(payload.subarray(12, -16)), decipher.final()])
        );
        const msg = decodeMessage(plain);
        const code = fieldNum(msg, 2);
        if (code !== 0 && code !== 200) throw new Error(`咕噜上游返回 ${code}`);
        return fieldBytes(msg, 4) || Buffer.alloc(0);
    }

    /** 会话过期就重建，最多重试一次 */
    async call(command, subcommand, body = Buffer.alloc(0)) {
        for (let attempt = 0; attempt < 2; attempt++) {
            const session = await this.ensureSession();
            try {
                return await this.request(session, command, subcommand, body);
            } catch (err) {
                if (this.session === session) this.session = null;
                if (attempt) throw new Error(`咕噜请求失败：${err.message}`);
            }
        }
        return Buffer.alloc(0);
    }
}

const session = new GuluSession();

/* ------------------------------ 数据映射 ------------------------------ */

function mapVod(raw) {
    const m = decodeMessage(raw);
    const id = fieldNum(m, 1);
    const name = fieldText(m, 3);
    if (!id || !name) return null;
    return {
        vod_id: String(id),
        vod_name: name,
        vod_pic: fieldText(m, 6) || fieldText(m, 7),
        vod_remarks: fieldText(m, 11) || fieldText(m, 9) || fieldText(m, 20),
        vod_year: String(fieldNum(m, 2) || ''),
        vod_area: fieldText(m, 16),
        type_name: allBytes(m, 17)
            .map((b) => b.toString())
            .slice(0, 2)
            .join('、'),
    };
}

function mapList(buffer) {
    const msg = decodeMessage(buffer);
    for (const field of [66, 1]) {
        const list = allBytes(msg, field).map(mapVod).filter(Boolean);
        if (list.length) return list;
    }
    return [];
}

function mapPage(page, list) {
    return {
        page,
        pagecount: list.length >= 10 ? page + 1 : page,
        limit: 20,
        list,
    };
}

function mapDetail(buffer, id) {
    const m = decodeMessage(buffer);
    const lines = [];
    // 2026-12-22：站点下发的多数线路点了 loading failed。实测只有：
    //   - 咕噜4K（source=newxfyun，url 前缀 xfy-，走自有解析，稳定）
    //   - http 直链（如腾讯视频）
    // 能真正出播放地址；其余（zijianm3u8/tocyyds/pylg/vod_1080/zy1080_01/PAN1，
    // 以及 qsvip-/NBY- 等外部解析 API 当前已失效）点了必失败。这里只下发可播线路。
    const canPlay = (u) => isHttp(u) || u.startsWith('xfy-');

    for (const group of allBytes(m, 75)) {
        const g = decodeMessage(group);
        const source = fieldText(g, 1);
        const episodes = [];
        for (const raw of allBytes(g, 2)) {
            const e = decodeMessage(raw);
            const url = fieldText(e, 3);
            if (!url || !canPlay(url)) continue;
            let title = fieldText(e, 4);
            if (!title || /^\d+$/.test(title)) title = `第${title || fieldNum(e, 1) || episodes.length + 1}集`;
            const token = Buffer.from(JSON.stringify({url, source})).toString('base64url');
            episodes.push(`${cleanName(title)}$${token}`);
        }
        if (episodes.length) lines.push({name: cleanName(SOURCE_NAMES[source] || source || '线路'), episodes});
    }

    const text = (no) => allBytes(m, no).map((b) => b.toString());
    return {
        vod_id: String(id),
        vod_name: fieldText(m, 5),
        vod_pic: fieldText(m, 13),
        vod_content: (fieldText(m, 21) || fieldText(m, 6)).replace(/<[^>]+>/g, ''),
        vod_remarks: fieldText(m, 22),
        vod_year: fieldText(m, 30),
        vod_actor: text(17).join('、'),
        vod_director: text(18).join('、'),
        type_name: text(11).slice(0, 3).join('、'),
        vod_play_from: lines.map((l) => l.name).join('$$$'),
        vod_play_url: lines.map((l) => l.episodes.join('#')).join('$$$'),
    };
}

/* ------------------------------ HLS 代理 ------------------------------ */

/** 从 fastify 请求对象还原服务根地址，供 /proxy 地址用 */
function baseUrl(request) {
    const host =
        String(request.headers?.['x-forwarded-host'] || '').split(',')[0].trim() ||
        String(request.headers?.host || '').split(',')[0].trim();
    const proto =
        String(request.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() ||
        String(request.protocol || '').trim() ||
        (request.socket?.encrypted ? 'https' : 'http');
    const prefix = String(request.server?.prefix || '').replace(/\/$/, '');
    if (host) return `${proto}://${host}${prefix}`;
    const address = request.server?.address?.();
    if (address && typeof address === 'object') return `http://127.0.0.1:${address.port}${prefix}`;
    return `http://127.0.0.1:3000${prefix}`;
}

function proxyUrl(base, sessionId, target, kind) {
    const end = kind === 'hls' ? 'index.m3u8' : 'segment.bin';
    return `${base}/proxy/${sessionId}/${kind}/${end}?url=${Buffer.from(target).toString('base64url')}`;
}

/** 重写 m3u8：把 URI 全部改成本地代理，避免上游鉴权头丢失 */
function rewriteHls(text, base, sessionId, mapUri) {
    if (!String(text).trimStart().startsWith('#EXTM3U')) throw new Error('咕噜未返回 HLS 播放列表');
    let nextVariant = false;
    const resolve = (uri, kind) => {
        if (uri.startsWith('data:')) return uri;
        const absolute = new URL(uri, base).href;
        if (!isHttp(absolute)) throw new Error('咕噜媒体协议不支持');
        return mapUri(absolute, kind);
    };

    return String(text)
        .split(/\r?\n/)
        .map((line) => {
            const trimmed = line.trim();
            if (!trimmed) return line;
            if (!trimmed.startsWith('#')) {
                const out = resolve(trimmed, nextVariant ? 'hls' : 'media');
                nextVariant = false;
                return out;
            }
            if (trimmed.startsWith('#EXT-X-STREAM-INF:')) nextVariant = true;
            const kind = /^#EXT-X-(?:SESSION-)?KEY:/.test(trimmed)
                ? 'key'
                : /^#EXT-X-MAP:/.test(trimmed)
                  ? 'map'
                  : /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|RENDITION-REPORT):/.test(trimmed)
                    ? 'hls'
                    : 'media';
            return line.replace(/URI="([^"]+)"/g, (_, uri) => `URI="${resolve(uri, kind)}"`);
        })
        .join('\n');
}

function sniffMediaType(chunk, kind) {
    if (kind === 'key') return 'application/octet-stream';
    const head = chunk.subarray(0, 512);
    const trimmed = head.toString('utf8').trimStart();
    const looksLikeError =
        head.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
        head.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
        /^(?:GIF8|RIFF....WEBP)/s.test(head.toString('latin1')) ||
        /^<(?:!doctype|html|\?xml|svg)/i.test(trimmed);
    if (looksLikeError) throw new Error('咕噜媒体返回图片或网页');
    if (head[0] === 71 && head[188] === 71) return 'video/mp2t';
    if (/^(?:ftyp|styp|moof|moov|sidx)$/.test(head.subarray(4, 8).toString())) return 'video/mp4';
    return 'application/octet-stream';
}

/** fastify GET /proxy/:session/:kind/:end */
async function handleProxy(request, reply, store) {
    const {session: sessionId, kind} = request.params;
    const entry = store.get(sessionId);
    const target = Buffer.from(String(request.query.url || ''), 'base64url').toString();

    if (!entry || entry.expires < Date.now()) {
        return reply.code(410).send('播放地址已过期，请重新播放');
    }
    if (!isHttp(target) || !['hls', 'media', 'key', 'map'].includes(kind)) {
        return reply.code(400).send('无效媒体地址');
    }
    try {
        await assertSafeUrl(target, {allowPrivate: false, allowLoopback: false});
    } catch (e) {
        return reply.code(400).send('媒体地址不被允许');
    }

    entry.expires = Date.now() + 6 * 36e5;
    const headers = {...entry.header};
    if (kind !== 'hls' && request.headers.range) headers.Range = request.headers.range;

    try {
        if (kind === 'hls') {
            const res = await req.get(target, {
                headers,
                timeout: 15000,
                responseType: 'text',
                maxContentLength: 4 * 1024 * 1024,
            });
            const finalUrl = res.request?.res?.responseUrl || target;
            const body = rewriteHls(res.data, finalUrl, sessionId, (uri, k) =>
                proxyUrl(entry.base, sessionId, uri, k)
            );
            return reply
                .type('application/vnd.apple.mpegurl')
                .header('Cache-Control', 'no-store')
                .send(body);
        }

        const res = await req.get(target, {headers, timeout: 15000, responseType: 'stream'});
        const stream = res.data;
        const iterator = stream[Symbol.asyncIterator]();
        try {
            const chunks = [];
            let size = 0;
            while (size < 512) {
                const item = await iterator.next();
                if (item.done) break;
                chunks.push(item.value);
                size += item.value.length;
            }
            const first = Buffer.concat(chunks);
            if (!first.length) throw new Error('空媒体响应');
            reply.code(res.status).type(sniffMediaType(first, kind));
            for (const name of ['content-range', 'accept-ranges']) {
                if (res.headers[name]) reply.header(name, res.headers[name]);
            }
            return reply.send(
                Readable.from(
                    (async function* () {
                        try {
                            yield first;
                            for (let item = await iterator.next(); !item.done; item = await iterator.next()) {
                                yield item.value;
                            }
                        } catch (_) {
                            throw new Error('咕噜媒体传输中断');
                        } finally {
                            stream.destroy();
                        }
                    })()
                )
            );
        } catch (err) {
            stream.destroy();
            throw err;
        }
    } catch (_) {
        return reply.code(502).send('咕噜媒体获取失败');
    }
}

/* ------------------------------ 路由 ------------------------------ */

function registerRoutes(app) {
    const streams = new Map();

    app.post('/init', async () => {
        await session.ensureSession();
        return {};
    });

    async function list(request) {
        const body = request.body || {};
        const page = toPage(body.page);
        const typeId = Number(body.id || 9);
        const raw = await session.call(3, 66, encodeMessage([[1, typeId], [2, page]]));
        return mapPage(page, mapList(raw));
    }

    app.post('/home', async () => ({
        class: CLASS_LIST,
        filters: {},
        list: (await list({body: {id: 9}})).list,
    }));

    app.post('/category', list);

    app.post('/search', async (request) => {
        const body = request.body || {};
        const page = toPage(body.page);
        const keyword = String(body.wd || '').trim();
        if (!keyword) return mapPage(page, []);
        const raw = await session.call(
            3,
            61,
            encodeMessage([[1, keyword], [2, page], [5, encodeMessage([[1, 1], [2, 0], [3, 'vod_hits_week']])]])
        );
        return mapPage(page, mapList(raw));
    });

    app.post('/detail', async (request) => {
        const id = String(request.body?.id || '');
        if (!/^\d+$/.test(id)) return {list: []};
        const raw = await session.call(
            3,
            62,
            encodeMessage([[1, BigInt(id)], [4, 'APP_PLATFORM_ANDROID_TV'], [5, 0]])
        );
        return {list: raw.length ? [mapDetail(raw, id)] : []};
    });

    app.post('/play', async (request) => {
        const id = String(request.body?.id || '');
        let target = id;
        if (!isHttp(target)) {
            try {
                target = JSON.parse(Buffer.from(id, 'base64url').toString()).url || id;
            } catch (_) {
                /* 保持原值，下面按解析前缀处理 */
            }
        }

        let url = target;
        const header = {'User-Agent': 'Mozilla/5.0'};
        if (!isHttp(target)) {
            const parseApi = PARSE_APIS.find(([prefix]) => target.startsWith(prefix))?.[1];
            if (!parseApi) {
                return {parse: 0, url: '', msg: '当前线路暂无可用解析，请选择咕噜4K或其他线路'};
            }
            try {
                const res = await req.get(parseApi + encodeURIComponent(target), {
                    headers: {'User-Agent': 'okhttp/4.1.0', Referer: 'https://glgl.tv/'},
                    timeout: 15000,
                });
                const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
                if (!isHttp(data?.url)) throw new Error('无播放地址');
                url = data.url;
                Object.assign(header, data.header || data.headers || {});
            } catch (_) {
                return {parse: 0, url: '', msg: '当前线路解析失败，请选择其他线路'};
            }
        }

        // 非 m3u8 直链
        if (!/\.m3u8(?:[?#]|$)/i.test(url)) {
            return {parse: isMedia(url) || url !== target ? 0 : 1, url, header};
        }

        // m3u8 建代理会话
        for (const [key, entry] of streams) if (entry.expires < Date.now()) streams.delete(key);
        if (streams.size >= 64) streams.delete(streams.keys().next().value);
        const sessionId = crypto.randomBytes(12).toString('hex');
        streams.set(sessionId, {base: baseUrl(request), header, expires: Date.now() + 6 * 36e5});
        return {parse: 0, url: proxyUrl(baseUrl(request), sessionId, url, 'hls')};
    });

    // 代理路由挂在站源自己的 api 上，由 router 的动态注册带出去
    app.get('/proxy/:session/:kind/:end', (request, reply) => handleProxy(request, reply, streams));
}

export default {
    meta: {key: 'gulu', name: '「直」咕噜', type: 3},
    api: registerRoutes,
};
