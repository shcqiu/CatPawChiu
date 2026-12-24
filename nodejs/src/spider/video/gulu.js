/**
 * 咕噜（gulu）— 参考「咕噜咕噜」T3 Python 蜘蛛源完整移植的 v2 自研协议。
 *
 * 协议要点：
 *  1) 握手：客户端生成 P-256 ECDH 密钥对，把公钥 + 协议版本 + 能力集 protobuf 化后
 *     deflate + AES-256-CBC（随机 handshake_key/iv）随请求头发给服务端；
 *     服务端回包同样解密，取 ECDH 共享 x 坐标派生两级 HMAC 作为后续会话密钥。
 *  2) boot（method=0, scope=1）：下发 players（频道码→解析器）与 parsers（解析接口表），
 *     并从配置子消息采纳服务端最新版版本号， adhered 后同会话 re-boot。
 *  3) 业务（scope=3）：61(search) / 62(detail) / 69(play)，请求体 deflateRaw +
 *     AES-256-GCM，外层再包一层 protobuf，字段1=request_id、字段2=密文。
 *  4) 版本守卫：服务端停用旧版本时返回降级提示，按 config 候选队列回退重试。
 *  5) 播放：优先可播直链，否则按 parser.server 走外部分发接口或协议内 play(69)；
 *     m3u8 经 /proxy 重写播放列表与分片地址，避免 Referer/UA 鉴权头丢失。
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
const HOST = 'http://103.45.132.22:19987';
const UA = 'Dart/3.10 (dart:io)';
const APP_VERSION = '2.3.0';
const BUILD_NUMBER = '20109';
const APP_SIGNATURE = '32E0AB4FF93A29CE0E6F0BFB01F2F1B788E76262731F3F30F509CB822428ED58';
const DEVICE_BUILD = 'pangu-build-component-system-513739-s9vkd-rlxnj-p3rhm';
const VERSION_GUARD_MARKERS = ('__v99_ glgl.tv 111.170.58.215 shu.jpg').split(' ');
const FALLBACK_PARSERS = {
    28: {name: '咕噜咕噜', url: 'http://111.170.58.215:5499/api.php?id=', mode: 'json', result_key: 'url', server: false},
};

const CLASS_LIST = [
    ['1', '电影'],
    ['2', '电视剧'],
    ['3', '综艺'],
    ['4', '动漫'],
    ['5', '短剧'],
    ['60', '直播'],
].map(([id, name]) => ({type_id: id, type_name: name}));

const PLAY_ORDER = [
    '咕噜4K', '菲乐4K', '鲸宝4K', '神话', '臻影4K', '精品2K',
    '鲸宝2K', '短剧2K', '天堂', '☆讯飞☆', '☆奇趣☆', '☆果汁☆',
    '☆酷萌☆', '☆哔哩☆', '咖啡', '量子', '非凡', '暴风', '蚂蚁',
    '小熊', '海外', '花旗',
];

const FILTER_GENRES = ['动作', '喜剧', '爱情', '科幻', '恐怖', '剧情', '战争', '犯罪', '悬疑', '动画', '冒险', '奇幻', '惊悚', '家庭'];
const FILTER_AREAS = ['大陆', '香港', '台湾', '美国', '日本', '韩国', '英国', '法国', '泰国', '印度'];
const FILTER_YEARS = Array.from({length: 14}, (_, i) => String(2026 - i));
const FILTER_LANGS = ['国语', '粤语', '英语', '韩语', '日语', '泰语', '闽南语'];
const FILTER_SORTS = [['月热门', 'vod_hits_month'], ['周热门', 'vod_hits_week'], ['日热门', 'vod_hits_day'], ['最新', 'vod_time'], ['评分', 'vod_score']];
const PROMO_MARKS = ('glgl.tv 下载地址 版本已失效 shu.jpg').split(' ');
const NO_REFERER_HOSTS = ['picovr.com', 'ppvod', 'drive.quark.cn'];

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

/** 字段号 + wire0 varint */
function fieldVarint(no, value) {
    return Buffer.concat([encodeVarint(no * 8), encodeVarint(value)]);
}

/** 字段号 + wire2 bytes/string */
function fieldBytes(no, value) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
    return Buffer.concat([encodeVarint(no * 8 + 2), encodeVarint(bytes.length), bytes]);
}

/** 安全拼接多个 Buffer（不可用 +，会触发字符串化破坏二进制） */
function cat(...parts) {
    return Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
}

/** fields: [[fieldNo, value|Buffer|string], ...] —— number 走 wire0，其余 wire2 */
function encodeMessage(fields) {
    return Buffer.concat(
        fields.map(([no, value]) =>
            (typeof value === 'number' || typeof value === 'bigint')
                ? fieldVarint(no, value)
                : fieldBytes(no, value)
        )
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

function unpackVarints(buf) {
    const out = [];
    const data = Buffer.from(buf || []);
    let pos = 0;
    while (pos < data.length) {
        let value = 0n;
        let shift = 0n;
        for (; shift < 70n && pos < data.length; shift += 7n) {
            const byte = data[pos++];
            value |= BigInt(byte & 127) << shift;
            if (!(byte & 128)) break;
        }
        out.push(value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value);
    }
    return out;
}

const asFields = (msg) => (Buffer.isBuffer(msg) || Array.isArray(msg) ? (Array.isArray(msg) ? msg : decodeMessage(msg)) : []);
const fieldBytesOf = (msg, no, wire = 2) => asFields(msg).find(([n, w]) => n === no && w === wire)?.[2];
const fieldText = (msg, no) => fieldBytesOf(msg, no)?.toString('utf8') || '';
const fieldNum = (msg, no, wire = 0) => Number(asFields(msg).find(([n, w]) => n === no && w === wire)?.[2] || 0);
const allBytes = (msg, no) => asFields(msg).filter(([n, w]) => n === no && w === 2).map(([, , v]) => v);
const textList = (msg, no) => allBytes(msg, no).map((b) => b.toString('utf8'));

const cleanName = (v) => String(v || '').replace(/[$#]/g, '_').trim();
const toPage = (v) => Math.max(1, Number.parseInt(v, 10) || 1);
const isHttp = (v) => /^https?:\/\//i.test(String(v || ''));
const isMedia = (v) => /\.(?:m3u8|mp4|mkv|flv|mpd)(?:[?#]|$)/i.test(String(v || ''));
const isPlayableUrl = (v) => isHttp(v) && /(?:m3u8|mp4|mkv|flv|ts|\/m\.php|\?data=)/i.test(String(v || ''));

function versionKey(version) {
    try {
        return String(version).split('.').map((x) => Number.parseInt(x, 10));
    } catch (_) {
        return [0];
    }
}

function compareVersion(a, b) {
    const x = versionKey(a);
    const y = versionKey(b);
    const len = Math.max(x.length, y.length);
    for (let i = 0; i < len; i++) {
        const d = (x[i] || 0) - (y[i] || 0);
        if (d) return d;
    }
    return 0;
}

function cleanLineName(name) {
    if (!name) return '';
    let c = String(name).replace(/[【\[\(（].*?[】\]）)]/g, '');
    c = c.replace(/\s*(?:HD|VIP|备用|推荐|极速|高清|标清|蓝光|超清|试看|抢先|预告|新版|旧版)\s*$/i, '');
    return c.replace(/\s+/g, ' ').trim();
}

function lineRank(name) {
    const c = cleanLineName(name).toLowerCase();
    for (let i = 0; i < PLAY_ORDER.length; i++) {
        const n = PLAY_ORDER[i].toLowerCase();
        if (c === n || c.startsWith(n) || n.includes(c) || c.includes(n)) return i;
    }
    const up = cleanLineName(name).toUpperCase();
    if (up.includes('4K')) return 1000;
    if (up.includes('2K')) return 2000;
    if (String(name).includes('☆')) return 3000;
    return 4000;
}

function playHeader(url) {
    const h = {'User-Agent': UA};
    if (!(url && NO_REFERER_HOSTS.some((d) => url.includes(d)))) h['Referer'] = HOST + '/';
    return h;
}

/* ------------------------------ 会话与协议客户端 ------------------------------ */

class GuluProtocol {
    constructor(timeout = 20000) {
        this.timeout = timeout;
        this.sessionId = '';
        this.sessionKey = Buffer.alloc(0);
        this.deviceId = crypto.randomBytes(8).toString('hex');
        this.requestId = 0;
        this.players = {};
        this.parsers = {...FALLBACK_PARSERS};
        this.appVersion = APP_VERSION;
        this.versionQueue = [];
        this.versionAdopted = false;
        this.lock = Promise.resolve();
    }

    async post(body, extraHeaders = {}) {
        const res = await req.post(ENDPOINT, body, {
            headers: {
                'User-Agent': UA,
                'Content-Type': 'application/x-protobuf',
                'Accept-Encoding': 'gzip',
                'Host': '103.45.132.22:19987',
                ...extraHeaders,
            },
            responseType: 'arraybuffer',
            timeout: this.timeout,
        });
        let data = Buffer.from(res.data);
        const enc = String(res.headers?.['content-encoding'] || '').toLowerCase();
        if (enc.includes('gzip') || (data.length >= 2 && data[0] === 0x1f && data[1] === 0x8b)) {
            try { data = zlib.gunzipSync(data); } catch (_) { /* 保持原样 */ }
        }
        return data;
    }

    async handshake() {
        const ecdh = crypto.createECDH('prime256v1');
        const publicKey = ecdh.generateKeys();
        const capabilities = cat(fieldVarint(1, 1), fieldVarint(2, 0), fieldVarint(3, 1));
        const hello = cat(fieldBytes(1, publicKey), fieldBytes(2, '1.0.0'), fieldBytes(3, capabilities));
        const handshakeKey = crypto.randomBytes(16).toString('hex');
        const iv = crypto.randomBytes(16);
        const cipher = crypto.createCipheriv('aes-256-cbc', Buffer.from(handshakeKey, 'ascii'), iv);
        const crypted = Buffer.concat([cipher.update(zlib.deflateSync(hello, {level: 4})), cipher.final()]);
        const encrypted = Buffer.from(Buffer.concat([iv, crypted]).toString('base64'));

        const content = await this.post(encrypted, {'x-handshake-key': handshakeKey});
        const raw = Buffer.from(content.toString('utf8').trim(), 'base64');
        if (raw.length < 32) throw new Error('咕噜握手响应不完整');
        const decipher = crypto.createDecipheriv('aes-256-cbc', Buffer.from(handshakeKey, 'ascii'), raw.subarray(0, 16));
        const plain = zlib.inflateSync(Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]));
        const msg = decodeMessage(plain);
        const sessionId = fieldText(msg, 1);
        const serverPub = fieldBytesOf(msg, 2);
        if (!sessionId || !serverPub) throw new Error('咕噜握手未返回有效会话');
        const shared = ecdh.computeSecret(serverPub);
        const prk = crypto.createHmac('sha256', sessionId).update(shared).digest();
        this.sessionKey = crypto.createHmac('sha256', prk).update(Buffer.from('v2-session\u0001')).digest();
        this.sessionId = sessionId;
        this.requestId = 0;
    }

    rawDeflate(data) {
        return zlib.deflateRawSync(data, {level: 9, strategy: zlib.constants.Z_RLE});
    }

    encrypt(data) {
        const nonce = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', this.sessionKey, nonce);
        const crypted = Buffer.concat([cipher.update(this.rawDeflate(data)), cipher.final()]);
        return Buffer.concat([nonce, crypted, cipher.getAuthTag()]);
    }

    decrypt(data) {
        if (data.length < 28) throw new Error('咕噜 GCM 载荷无效');
        const nonce = data.subarray(0, 12);
        const crypted = data.subarray(12, -16);
        const tag = data.subarray(-16);
        const decipher = crypto.createDecipheriv('aes-256-gcm', this.sessionKey, nonce);
        decipher.setAuthTag(tag);
        return zlib.inflateRawSync(Buffer.concat([decipher.update(crypted), decipher.final()]));
    }

    async requestOnce(method, payload = Buffer.alloc(0), scope = 3, extraHeaders = {}) {
        if (!this.sessionId) await this.handshake();
        this.requestId += 1;
        const requestId = this.requestId;
        const core = cat(
            fieldVarint(1, requestId),
            fieldVarint(2, scope),
            fieldVarint(3, method),
            fieldBytes(4, this.deviceId),
            fieldBytes(5, ''),
            fieldBytes(6, payload),
            fieldVarint(7, Date.now()),
        );
        const body = cat(fieldVarint(1, requestId), fieldBytes(2, this.encrypt(core)));
        const content = await this.post(body, {'x-session-id': this.sessionId, ...extraHeaders});
        const encrypted = fieldBytesOf(decodeMessage(content), 2);
        if (encrypted === undefined) {
            const error = fieldText(decodeMessage(content), 3);
            throw new Error(error || '咕噜服务端拒绝请求');
        }
        const plain = this.decrypt(encrypted);
        const msg = decodeMessage(plain);
        const status = fieldText(msg, 3);
        if (status && status !== 'ok' && status !== 'success') throw new Error(status);
        return plain;
    }

    async request(method, payload = Buffer.alloc(0), scope = 3, extraHeaders = {}) {
        try {
            return await this.requestOnce(method, payload, scope, extraHeaders);
        } catch (err) {
            const message = String(err?.message || '');
            if (('版本已停用' in message || '未登记' in message || message.includes('版本已停用') || message.includes('未登记'))
                && this.versionQueue.length) {
                this.appVersion = this.versionQueue.shift();
                this.versionAdopted = true;
                this.sessionId = '';
                this.sessionKey = Buffer.alloc(0);
                await this.handshake();
                await this.boot();
                return this.requestOnce(method, payload, scope, extraHeaders);
            }
            throw err;
        }
    }

    async boot() {
        const nowUs = BigInt(Date.now()) * 1000n;
        const app = cat(
            fieldBytes(1, '咕噜咕噜'),
            fieldBytes(2, this.appVersion),
            fieldBytes(3, 'com.hehefankuai.app'),
            fieldBytes(4, APP_SIGNATURE),
            fieldBytes(5, BUILD_NUMBER),
            fieldVarint(6, nowUs),
            fieldVarint(7, nowUs),
        );
        const device = cat(
            fieldBytes(1, this.deviceId),
            fieldVarint(2, 1),
            fieldBytes(3, '15'),
            fieldBytes(4, 'Redmi K50 Ultra'),
            fieldBytes(5, 'Redmi/diting/diting:15/AQ3A.240912.001/OS2.0.215.0.VOACNXM:user/release-keys'),
            fieldBytes(6, 'Redmi'),
            fieldBytes(7, 'qcom'),
            fieldVarint(8, 0),
            fieldBytes(9, 'unknown'),
            fieldBytes(10, DEVICE_BUILD),
            fieldVarint(11, 0),
            fieldVarint(12, 35),
        );
        const payload = cat(
            fieldBytes(1, 'v2'),
            fieldBytes(2, 'android'),
            fieldBytes(3, 'gulu'),
            fieldBytes(4, app),
            fieldBytes(5, device),
        );
        const response = await this.request(0, payload, 1);
        const config = fieldBytesOf(decodeMessage(response), 4) || Buffer.alloc(0);
        const players = {};
        for (const item of allBytes(config, 4)) {
            const g = decodeMessage(item);
            const code = fieldText(g, 3);
            if (!code) continue;
            const parserIds = allBytes(g, 8).flatMap((packed) => unpackVarints(packed));
            players[code] = {id: fieldNum(g, 1), name: fieldText(g, 4), parser_ids: parserIds};
        }
        const parsers = {...FALLBACK_PARSERS};
        for (const item of allBytes(config, 7)) {
            const g = decodeMessage(item);
            const parserId = fieldNum(g, 1);
            if (!parserId) continue;
            parsers[parserId] = {
                name: fieldText(g, 2),
                url: fieldText(g, 3),
                mode: fieldText(g, 4),
                result_key: fieldText(g, 10) || 'url',
                server: fieldNum(g, 20) !== 0,
            };
        }
        this.players = players;
        this.parsers = parsers;
        this.adoptLatestVersion(config);
    }

    adoptLatestVersion(config) {
        if (this.versionAdopted) return;
        const candidates = [];
        for (const [, wire, sub] of decodeMessage(config)) {
            if (wire !== 2) continue;
            try {
                const g = decodeMessage(sub);
                const ver = fieldText(g, 3);
                const code = fieldNum(g, 4);
                if (code && /^\d+\.\d+\.\d+$/.test(ver || '')) candidates.push(ver);
            } catch (_) { /* 忽略非版本子消息 */ }
        }
        if (!candidates.length) return;
        const queue = [...new Set(candidates)].sort((a, b) => compareVersion(b, a));
        if (this.appVersion && !queue.includes(this.appVersion)) queue.push(this.appVersion);
        const latest = queue[0];
        this.versionQueue = queue.filter((v) => v !== latest);
        if (compareVersion(latest, this.appVersion) > 0) {
            this.appVersion = latest;
            this.versionAdopted = true;
            this.boot().catch(() => {});
        }
    }

    async ensureBoot() {
        if (!this.sessionId) await this.handshake();
        if (!Object.keys(this.players).length) await this.boot();
    }

    async search(keyword, page = 1, limit = 21, categoryId = '', {genre = '', area = '', sort = 'vod_hits_month', year = '', lang = ''} = {}) {
        let filters = cat(fieldBytes(18, String(sort || 'vod_hits_month')), fieldVarint(19, 1));
        const category = String(categoryId || '').trim();
        if (category) filters = cat(filters, fieldBytes(3, category), fieldBytes(4, category));
        if (genre) filters = cat(filters, fieldBytes(8, genre));
        if (area) filters = cat(filters, fieldBytes(6, area));
        if (year) filters = cat(filters, fieldBytes(12, year));
        if (lang) filters = cat(filters, fieldBytes(7, lang));
        const payload = cat(fieldBytes(1, keyword), fieldVarint(2, page), fieldVarint(3, limit), fieldBytes(5, filters));
        const response = await this.request(61, payload);
        const data = fieldBytesOf(decodeMessage(response), 4) || Buffer.alloc(0);
        const videos = allBytes(data, 1).map((raw) => {
            const m = decodeMessage(raw);
            return {
                vod_id: String(fieldNum(m, 1)),
                vod_name: fieldText(m, 3),
                vod_pic: fieldText(m, 6),
                vod_remarks: fieldText(m, 11),
            };
        }).filter((v) => v.vod_id && v.vod_id !== '0');
        const pageInfo = decodeMessage(fieldBytesOf(data, 2) || Buffer.alloc(0));
        return {
            videos,
            page: fieldNum(pageInfo, 1, 0) || page,
            pagecount: fieldNum(pageInfo, 3, 0) || 1,
            limit: fieldNum(pageInfo, 2, 0) || limit,
            total: fieldNum(pageInfo, 4, 0) || videos.length,
        };
    }

    async detail(vodId) {
        const payload = cat(
            fieldVarint(1, BigInt(vodId)),
            fieldBytes(3, this.appVersion),
            fieldBytes(4, '1'),
            fieldVarint(5, 1),
        );
        const response = await this.request(62, payload, 3, {'x-player-page-protection': '1'});
        const data = fieldBytesOf(decodeMessage(response), 4) || Buffer.alloc(0);
        const name = fieldText(data, 5);
        const guardText = [
            fieldText(data, 5), fieldText(data, 13), fieldText(data, 21),
            ...allBytes(data, 75).map((s) => fieldText(decodeMessage(s), 1)),
        ].join(' ').toLowerCase();
        if (VERSION_GUARD_MARKERS.some((m) => guardText.includes(m))) return null;
        if (!name || name.startsWith('最新版本下载地址') || fieldNum(data, 1) === 0) return null;
        const sources = [];
        for (const raw of allBytes(data, 75)) {
            const s = decodeMessage(raw);
            const code = fieldText(s, 1);
            if (!code || code.startsWith('__v99_')) continue;
            const config = this.players[code] || {};
            const episodes = [];
            for (const epRaw of allBytes(s, 2)) {
                const e = decodeMessage(epRaw);
                const episodeId = fieldText(e, 3);
                if (!episodeId) continue;
                episodes.push({
                    index: fieldNum(e, 1) || episodes.length + 1,
                    id: episodeId,
                    name: fieldText(e, 4) || `第${episodes.length + 1}集`,
                });
            }
            if (episodes.length) {
                sources.push({
                    code,
                    name: config.name || code,
                    parser_id: (config.parser_ids || [0])[0],
                    episodes,
                });
            }
        }
        return {
            id: String(fieldNum(data, 1) || vodId),
            actor: textList(data, 17).join(','),
            director: fieldText(data, 18),
            name,
            pic: fieldText(data, 13),
            remarks: fieldText(data, 22),
            content: fieldText(data, 21),
            area: fieldText(data, 28),
            year: fieldText(data, 30),
            sources,
        };
    }

    async play(parserId, playId) {
        const payload = cat(fieldVarint(1, Number(parserId)), fieldBytes(2, playId));
        const response = await this.request(69, payload);
        const data = fieldBytesOf(decodeMessage(response), 4) || Buffer.alloc(0);
        return fieldText(data, 2);
    }
}

const protocol = new GuluProtocol();

/* ------------------------------ 辅助映射 ------------------------------ */

function filtersFor(tid) {
    if (String(tid) === '60') return [];
    const row = (key, pairs) => ({
        key, name: key,
        value: [{n: '全部', v: ''}, ...pairs.map(([n, v]) => ({n, v}))],
    });
    return [
        row('类型', FILTER_GENRES.map((g) => [g, g])),
        row('地区', FILTER_AREAS.map((a) => [a, a])),
        row('年份', FILTER_YEARS.map((y) => [y, y])),
        row('语言', FILTER_LANGS.map((l) => [l, l])),
        row('排序', FILTER_SORTS),
    ];
}

function extendValue(extend, key) {
    if (!extend) return '';
    let obj = extend;
    if (typeof obj === 'string') {
        try { obj = JSON.parse(obj); } catch (_) { return ''; }
    }
    return obj && typeof obj === 'object' ? String(obj[key] || '').trim() : '';
}

function isPromo(name, pic) {
    const blob = `${name || ''} ${pic || ''}`;
    return PROMO_MARKS.some((mk) => blob.includes(mk));
}

function toCards(videos) {
    return videos.filter((v) => v.vod_id && !isPromo(v.vod_name, v.vod_pic)).map((v) => ({
        vod_id: String(v.vod_id),
        vod_name: v.vod_name || '',
        vod_pic: v.vod_pic || '',
        vod_remarks: v.vod_remarks || '',
    }));
}

function mapPage(page, videos) {
    return {
        page,
        pagecount: videos.length >= 10 ? page + 1 : page,
        limit: 21,
        list: toCards(videos),
    };
}

function detailId(ids) {
    const text = String(ids || '').trim();
    if (/^\d+$/.test(text)) return text;
    const m = text.match(/(?:^|[^0-9])(\d{1,12})(?:$|[^0-9])/);
    return m ? m[1] : '';
}

async function doSearch(keyword, page = 1, categoryId = '', extra = {}) {
    await protocol.ensureBoot();
    try {
        return await protocol.search(keyword, page, 21, categoryId, extra);
    } catch (_) {
        protocol.sessionId = '';
        protocol.sessionKey = Buffer.alloc(0);
        await protocol.ensureBoot();
        return protocol.search(keyword, page, 21, categoryId, extra);
    }
}

/* ------------------------------ HLS 代理 ------------------------------ */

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
    return 'http://127.0.0.1:3000${prefix}';
}

function proxyUrl(base, sessionId, target, kind) {
    const end = kind === 'hls' ? 'index.m3u8' : 'segment.bin';
    return `${base}/proxy/${sessionId}/${kind}/${end}?url=${Buffer.from(target).toString('base64url')}`;
}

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
    } catch (_) {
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

    async function list(categoryId, page, extra = {}) {
        const result = await doSearch('', page, categoryId, extra);
        return {...mapPage(page, result.videos), pagecount: result.pagecount, limit: result.limit, total: result.total};
    }

    app.post('/init', async () => {
        await protocol.ensureBoot();
        return {};
    });

    app.post('/home', async () => ({
        class: CLASS_LIST,
        filters: Object.fromEntries(CLASS_LIST.map((c) => [c.type_id, filtersFor(c.type_id)])),
        list: (await doSearch('', 1, '')).videos.filter((v) => v.vod_id && !isPromo(v.vod_name, v.vod_pic)).slice(0, 20)
            .map((v) => ({vod_id: String(v.vod_id), vod_name: v.vod_name || '', vod_pic: v.vod_pic || '', vod_remarks: v.vod_remarks || ''})),
    }));

    app.post('/category', async (request) => {
        const body = request.body || {};
        const pg = toPage(body.page);
        const tid = String(body.id || '').trim();
        return list(tid, pg, {
            genre: extendValue(body.extend, '类型'),
            area: extendValue(body.extend, '地区'),
            year: extendValue(body.extend, '年份'),
            lang: extendValue(body.extend, '语言'),
            sort: extendValue(body.extend, '排序') || 'vod_hits_month',
        });
    });

    app.post('/search', async (request) => {
        const body = request.body || {};
        const pg = toPage(body.page);
        const keyword = String(body.wd || '').trim();
        if (!keyword) return mapPage(pg, []);
        const result = await doSearch(keyword, pg, '');
        return {...mapPage(pg, result.videos), pagecount: result.pagecount, limit: result.limit, total: result.total};
    });

    app.post('/detail', async (request) => {
        const id = detailId(request.body?.id);
        if (!/^\d+$/.test(id)) return {list: []};
        await protocol.ensureBoot();
        let detail;
        try {
            detail = await protocol.detail(id);
        } catch (_) {
            protocol.sessionId = '';
            protocol.sessionKey = Buffer.alloc(0);
            await protocol.ensureBoot();
            detail = await protocol.detail(id);
        }
        if (!detail) return {list: []};
        const playFrom = [];
        const playBlocks = [];
        for (const source of detail.sources) {
            const episodes = source.episodes.map((ep) => {
                const encoded = `${ep.id}@${source.parser_id}@${detail.name}@${ep.index}`;
                return `${cleanName(ep.name || `第${ep.index}集`)}$${encoded}`;
            });
            if (episodes.length) {
                playFrom.push(cleanLineName(source.name));
                playBlocks.push(episodes.join('#'));
            }
        }
        const paired = playFrom.map((name, i) => ({name, block: playBlocks[i]}))
            .sort((a, b) => lineRank(a.name) - lineRank(b.name));
        return {
            list: [{
                vod_id: detail.id,
                vod_name: detail.name,
                vod_pic: detail.pic,
                vod_year: detail.year,
                vod_area: detail.area,
                vod_actor: detail.actor,
                vod_director: detail.director,
                vod_content: detail.content,
                vod_remarks: detail.remarks,
                vod_play_from: paired.map((p) => p.name).join('$$$'),
                vod_play_url: paired.map((p) => p.block).join('$$$'),
            }],
        };
    });

    app.post('/play', async (request) => {
        let id = request.body?.id;
        if (Array.isArray(id)) id = id[0];
        id = String(id || '').trim();
        let rawId = id;
        let parserId = 0;
        try {
            const parts = id.split('@');
            rawId = parts[0];
            parserId = Number.parseInt(parts[1] || '0', 10) || 0;
        } catch (_) { /* 保持原值 */ }

        let url = isPlayableUrl(rawId) ? rawId : '';
        if (!url && parserId) {
            await protocol.ensureBoot();
            const parser = protocol.parsers[parserId] || {};
            if (parser.url && !parser.server) {
                try {
                    const target = parser.url.includes('{url}')
                        ? parser.url.replace('{url}', encodeURIComponent(rawId))
                        : parser.url + encodeURIComponent(rawId);
                    const res = await req.get(target, {
                        headers: {'User-Agent': UA},
                        timeout: 15000,
                    });
                    const data = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
                    const extracted = extractPlayUrl(data, parser.result_key || 'url');
                    if (extracted) url = extracted;
                } catch (_) { /* 继续走协议内解析 */ }
            }
            if (!url) {
                try {
                    url = await protocol.play(parserId, rawId);
                } catch (_) {
                    protocol.sessionId = '';
                    protocol.sessionKey = Buffer.alloc(0);
                    try {
                        await protocol.ensureBoot();
                        url = await protocol.play(parserId, rawId);
                    } catch (_2) { url = ''; }
                }
            }
        }
        const header = playHeader(url || rawId);
        if (!isHttp(url)) {
            return {parse: 0, url: '', header: JSON.stringify(header), msg: '当前线路暂无可用播放地址，请切换其他线路'};
        }
        if (!/\.m3u8(?:[?#]|$)/i.test(url)) {
            return {parse: 0, url, header: JSON.stringify(header)};
        }
        for (const [key, entry] of streams) if (entry.expires < Date.now()) streams.delete(key);
        if (streams.size >= 64) streams.delete(streams.keys().next().value);
        const sessionId = crypto.randomBytes(12).toString('hex');
        const base = baseUrl(request);
        streams.set(sessionId, {base, header, expires: Date.now() + 6 * 36e5});
        return {parse: 0, url: proxyUrl(base, sessionId, url, 'hls'), header: JSON.stringify(header)};
    });

    app.get('/proxy/:session/:kind/:end', (request, reply) => handleProxy(request, reply, streams));
}

function extractPlayUrl(value, preferredKey = 'url') {
    if (typeof value === 'string') return isPlayableUrl(value) ? value : '';
    if (value && typeof value === 'object') {
        for (const key of [preferredKey, 'url', 'play_url', 'playUrl', 'm3u8', 'data']) {
            if (key in value) {
                const found = extractPlayUrl(value[key], preferredKey);
                if (found) return found;
            }
        }
        for (const item of Object.values(value)) {
            const found = extractPlayUrl(item, preferredKey);
            if (found) return found;
        }
    }
    if (Array.isArray(value)) {
        for (const item of value) {
            const found = extractPlayUrl(item, preferredKey);
            if (found) return found;
        }
    }
    return '';
}

export default {
    meta: {key: 'gulu', name: '「直」咕噜', type: 3},
    api: registerRoutes,
};
