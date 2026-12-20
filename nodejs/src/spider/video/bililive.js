// 哔哩哔哩直播
// 列表 / 搜索 / 详情 / 播放都直连 api.live.bilibili.com：
//   /home     room/v1/Area/getList 下发分区（失败回退固定五类）
//   /category room/v3/area/getRoomList
//   /search   x/web-interface/search/type?search_type=live_room（-412/-352 时取 buvid3/buvid4 重试）
//   /detail   room/v1/Room/get_info + xlive/web-room/v2/index/getRoomPlayInfo
//   /play     getRoomPlayInfo 出 hls/fmp4/flv 直链，失败回退 room/v1/Room/playUrl
//
// Cookie 从 DB 的 /bilibili_all 读（也兼容 index.config.js 的 bilibili_all.cookie）。
// 注意：本文件给「猫源」静态站源用，导出的是 {meta, api}。直链会过期。

import axios from 'axios';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const KEY = 'BiliLive';
const NAME = '哔哩';
const API = 'https://api.live.bilibili.com';
const SITE = 'https://live.bilibili.com';
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PAGE_SIZE = 20;
const ROOM_ID_RE = /^[1-9]\d{0,19}$/;

// 上游分区接口挂掉时的兜底
const FALLBACK_AREAS = [
    {type_id: '2', type_name: '网游'},
    {type_id: '3', type_name: '手游'},
    {type_id: '6', type_name: '单机游戏'},
    {type_id: '9', type_name: '虚拟主播'},
    {type_id: '1', type_name: '娱乐'},
];

const AREA_TTL = 6 * 60 * 60 * 1000;
const ROOM_TTL = 30 * 1000;
const PLAYINFO_TTL = 15 * 1000;

const responseCache = new Map();
const pendingCache = new Map();

// 搜索被风控时取到的 buvid3/buvid4，一小时内复用
let buvidCookie = '';
let LIVE_DANMAKU = true;
let buvidExpire = 0;

// ---------------- 通用小工具 ----------------

function safeInt(value, fallback = 0) {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : fallback;
}

function pageOf(body) {
    return Math.max(1, safeInt(body?.page ?? body?.pg, 1));
}

function cleanText(value) {
    return String(value ?? '')
        .replace(/<[^>]*>/g, '')
        .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, name) => ({amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '})[name])
        .trim();
}

function normalizeUrl(value) {
    const text = String(value || '').trim();
    const url = text.startsWith('//') ? `https:${text}` : text;
    try {
        const parsed = new URL(url);
        return /^https?:$/.test(parsed.protocol) && !parsed.username && !parsed.password ? url : '';
    } catch {
        return '';
    }
}

function decodeVodId(value) {
    let text = String(value ?? '').trim();
    let meta = {};
    if (text.startsWith('{')) {
        try {
            const obj = JSON.parse(text);
            text = String(obj?.id ?? '').trim();
            meta = obj?.meta && typeof obj.meta === 'object' && !Array.isArray(obj.meta) ? obj.meta : {};
        } catch {
            return {id: '', meta};
        }
    }
    if (/^https?:\/\//i.test(text)) {
        try {
            const url = new URL(text);
            text =
                url.hostname === 'live.bilibili.com' && !url.username && !url.password
                    ? url.pathname.replace(/^\//, '').replace(/\/$/, '')
                    : '';
        } catch {
            text = '';
        }
    }
    return {id: ROOM_ID_RE.test(text) ? text : '', meta};
}

function emptyPage(page, message = '') {
    return {page, pagecount: page, limit: PAGE_SIZE, total: 0, list: [], ...(message ? {message} : {})};
}

function failResult(message) {
    return {parse: 0, url: '', header: {}, headers: {}, message};
}

/** 直播间状态：返回空字符串表示可播 */
function blockedReason(room) {
    if (room?.is_locked || room?.is_hidden || (room?.encrypted && !room?.pwd_verified)) {
        return '直播间暂不可访问或需要密码';
    }
    if (Number(room?.live_status) !== 1) {
        return Number(room?.live_status) === 2 ? '直播间正在轮播，暂不提供直播流' : '直播间当前未开播';
    }
    return '';
}

async function mapLimit(items, limit, mapper) {
    const results = new Array(items.length);
    let cursor = 0;
    await Promise.all(
        Array.from({length: Math.min(limit, items.length)}, async () => {
            for (;;) {
                const index = cursor;
                cursor += 1;
                if (index >= items.length) return;
                results[index] = await mapper(items[index], index);
            }
        })
    );
    return results;
}

// ---------------- 缓存 ----------------

function cacheGet(key) {
    const hit = responseCache.get(key);
    if (!hit) return null;
    if (hit.expires <= Date.now()) {
        responseCache.delete(key);
        return null;
    }
    responseCache.delete(key);
    responseCache.set(key, hit);
    return hit.value;
}

function cacheSet(key, value, ttl, max) {
    responseCache.set(key, {value, expires: Date.now() + ttl});
    while (responseCache.size > max) responseCache.delete(responseCache.keys().next().value);
}

// ---------------- 请求层 ----------------

/** Cookie 从 DB 的 /bilibili_all 读，兼容 index.config.js 的 bilibili_all.cookie */
async function getCookie(server) {
    try {
        const row = await server?.db?.getObjectDefault('/bilibili_all', {});
        if (typeof row?.cookie === 'string' && row.cookie.trim()) return row.cookie.trim();
    } catch {
        // 库读不到就走配置兜底
    }
    try {
        const cookie = String(server?.config?.bilibili_all?.cookie || '').trim();
        if (cookie) return cookie;
    } catch {
        // 忽略：没有配置就是匿名
    }
    return '';
}

async function biliGet(server, path, params = {}, options = {}) {
    const {ttl = 0, max = 200, validate, invalidMessage = '哔哩哔哩接口响应无效'} = options;
    const cookie = await getCookie(server);
    const buvid = buvidExpire > Date.now() && !/(?:^|;\s*)buvid3=/.test(cookie) ? buvidCookie : '';
    const cookies = [cookie, buvid].filter(Boolean).join('; ');

    const url = new URL(path.startsWith('https://') ? path : `${API}${path}`);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));

    const cacheKey = `${url.href}\n${cookies}`;
    if (ttl > 0) {
        const hit = cacheGet(cacheKey);
        if (hit) return hit;
    }
    const pending = pendingCache.get(cacheKey);
    if (pending) return pending;

    const task = (async () => {
        const res = await axios.get(url.href, {
            timeout: TIMEOUT_NORMAL,
            headers: {
                'User-Agent': UA,
                Referer: `${SITE}/`,
                ...(cookies ? {Cookie: cookies} : {}),
            },
            validateStatus: () => true,
        });
        const data = res.data;
        if (
            res.status !== 200 ||
            !data ||
            ![0, '0'].includes(data.code) ||
            !data.data ||
            typeof data.data !== 'object'
        ) {
            const error = new Error(`哔哩哔哩接口暂不可用（${data?.code ?? res.status}）`);
            error.code = Number(data?.code);
            throw error;
        }
        if (typeof validate === 'function' && !validate(data.data)) {
            const error = new Error(invalidMessage);
            error.code = Number(data?.code);
            throw error;
        }
        if (ttl > 0) cacheSet(cacheKey, data.data, ttl, max);
        return data.data;
    })();

    pendingCache.set(cacheKey, task);
    try {
        return await task;
    } finally {
        if (pendingCache.get(cacheKey) === task) pendingCache.delete(cacheKey);
    }
}

// ---------------- 接口封装 ----------------

const validAreaList = (data) =>
    Array.isArray(data) && data.some((item) => item && ROOM_ID_RE.test(String(item.id)));

const validRoomInfo = (data) =>
    Boolean(decodeVodId(data?.room_id).id) &&
    data?.live_status != null &&
    [0, 1, 2].includes(Number(data.live_status));

const getRoomInfo = (server, roomId, fresh = false) =>
    biliGet(
        server,
        '/room/v1/Room/get_info',
        {room_id: roomId},
        {ttl: fresh ? 0 : ROOM_TTL, max: 200, validate: validRoomInfo, invalidMessage: '直播房间响应无效'}
    );

const getPlayInfo = (server, roomId, qn = 10000, fresh = false) =>
    biliGet(
        server,
        '/xlive/web-room/v2/index/getRoomPlayInfo',
        {room_id: roomId, protocol: '0,1', format: '0,1,2', codec: '0', qn, platform: 'web', ptype: '8'},
        {ttl: fresh ? 0 : PLAYINFO_TTL, max: 100}
    );

// ---------------- 流地址解析 ----------------

function joinStreamUrl(host, baseUrl, extra) {
    const origin = normalizeUrl(host);
    if (!origin || !String(baseUrl || '').startsWith('/')) return '';
    const full = origin.replace(/\/$/, '') + baseUrl;
    const query = String(extra || '').replace(/^[?&]+/, '');
    const sep = /[?&]$/.test(full) ? '' : full.includes('?') ? '&' : '?';
    return normalizeUrl(full + (query ? sep + query : ''));
}

function parseStreams(playInfo) {
    const streams = [];
    const list = playInfo?.playurl_info?.playurl?.stream;
    for (const stream of Array.isArray(list) ? list : []) {
        for (const format of Array.isArray(stream?.format) ? stream.format : []) {
            const kind =
                stream.protocol_name === 'http_hls'
                    ? {ts: 'hls', fmp4: 'fmp4'}[format.format_name]
                    : stream.protocol_name === 'http_stream' && format.format_name === 'flv'
                      ? 'flv'
                      : '';
            if (!kind) continue;
            for (const codec of Array.isArray(format.codec) ? format.codec : []) {
                if (codec?.codec_name !== 'avc' || codec.drm) continue;
                const urls = (Array.isArray(codec.url_info) ? codec.url_info : [])
                    .map((item) => joinStreamUrl(item?.host, codec.base_url, item?.extra))
                    .filter(Boolean);
                if (!urls.length) continue;
                const quality = safeInt(codec.current_qn, 10000);
                const rates = [
                    ...new Set(
                        [...(Array.isArray(codec.accept_qn) ? codec.accept_qn : []), quality]
                            .map((q) => safeInt(q))
                            .filter((q) => q > 0 && q <= 999999)
                    ),
                ].sort((a, b) => b - a);
                streams.push({kind, urls, quality, rates});
            }
        }
    }
    return streams.sort((a, b) => ['hls', 'fmp4', 'flv'].indexOf(a.kind) - ['hls', 'fmp4', 'flv'].indexOf(b.kind));
}

function describeStreams(roomId, playInfo) {
    const desc = playInfo?.playurl_info?.playurl?.g_qn_desc;
    const qualityNames = new Map(
        (Array.isArray(desc) ? desc : []).map((item) => [safeInt(item?.qn), cleanText(item?.desc).replace(/[$#]/g, '')])
    );
    const froms = [];
    const urls = [];
    for (const stream of parseStreams(playInfo)) {
        const label =
            stream.kind === 'flv' ? 'FLV' : stream.kind === 'fmp4' ? 'HLS fMP4' : 'HLS';
        stream.urls.forEach((_, index) => {
            froms.push(`哔哩哔哩 ${label} 线路${index + 1}`);
            urls.push(
                stream.rates
                    .map(
                        (rate) =>
                            `${qualityNames.get(rate) || (rate === 10000 ? '原画' : String(rate))}$${roomId}_${rate}@${stream.kind}@${index}`
                    )
                    .join('#')
            );
        });
    }
    return {vod_play_from: froms.join('$$$'), vod_play_url: urls.join('$$$')};
}

function fallbackPlayUrl(roomId) {
    return {
        vod_play_from: '哔哩哔哩 HLS$$$哔哩哔哩 FLV',
        vod_play_url: `自动$${roomId}_10000@hls@0$$$自动$${roomId}_10000@flv@0`,
    };
}

function mapRoom(item) {
    if (!item || typeof item !== 'object') return null;
    const roomId = decodeVodId(item.roomid ?? item.room_id).id;
    if (!roomId) return null;
    const pic = normalizeUrl(item.user_cover || item.cover || item.keyframe || item.system_cover || item.face);
    const uname = cleanText(item.uname || item.username);
    const liveStatus = item.live_status == null ? 1 : Number(item.live_status);
    return {
        vod_id: JSON.stringify({id: roomId, meta: {uname, vod_pic: pic}}),
        vod_name: cleanText(item.title) || uname || '哔哩哔哩直播',
        vod_pic: pic,
        vod_remarks:
            liveStatus === 1
                ? `${safeInt(item.online).toLocaleString()}人气`
                : liveStatus === 2
                  ? '轮播中'
                  : '未开播',
        vod_actor: uname,
    };
}

// ---------------- 直播弹幕票据 ----------------

// 客户端只认「订阅票据」：平台 + 房间号 + wss 地址 + 握手头，协议细节在客户端实现
function buildTicket(platform, roomId, payload = {}) {
    const id = String(roomId ?? '').trim();
    if (!ROOM_ID_RE.test(id)) throw new Error('哔哩哔哩弹幕房间编号缺失');
    const url = new URL(payload.url);
    if (url.protocol !== 'wss:' || url.username || url.password) throw new Error('直播弹幕订阅地址无效');
    return {version: 1, platform, roomId: id, ...payload, url: payload.url, headers: {...(payload.headers || {})}};
}

/** 风控时补 buvid3/buvid4，一小时复用 */
async function ensureBuvid(server) {
    if (buvidCookie && buvidExpire > Date.now()) return buvidCookie;
    try {
        const finger = await biliGet(server, 'https://api.bilibili.com/x/frontend/finger/spi');
        if (typeof finger?.b_3 === 'string' && /^[\w-]+$/.test(finger.b_3)) {
            const buvid4 =
                typeof finger.b_4 === 'string' && /^[\w-]+$/.test(finger.b_4) ? `; buvid4=${finger.b_4}` : '';
            buvidCookie = `buvid3=${finger.b_3}${buvid4}`;
            buvidExpire = Date.now() + 60 * 60 * 1000;
            return buvidCookie;
        }
    } catch {
        // 取不到就当匿名
    }
    return '';
}

// 哔哩哔哩弹幕走官方 wss：getDanmuInfo 拿 token + 可用节点，失败回退 getConf
async function buildLiveDanmaku(server, roomId) {
    const id = String(roomId || '').trim();
    if (!ROOM_ID_RE.test(id)) throw new Error('哔哩哔哩弹幕房间编号缺失');

    const cookie = await getCookie(server);
    const buvid = /(?:^|;\s*)buvid3=/.test(cookie) ? '' : await ensureBuvid(server);
    const cookies = [cookie, buvid].filter(Boolean).join('; ');

    let data;
    try {
        data = await biliGet(server, '/xlive/web-room/v1/index/getDanmuInfo', {id, type: 0});
    } catch {
        data = await biliGet(server, '/room/v1/Danmu/getConf', {room_id: id, platform: 'pc', player: 'web'});
    }
    const hosts = data?.host_list || data?.host_server_list;
    const host = (Array.isArray(hosts) ? hosts : []).find(
        (item) =>
            /^[a-z0-9.-]+\.bilibili\.com$/i.test(String(item?.host || '')) &&
            safeInt(item.wss_port) > 0 &&
            safeInt(item.wss_port) <= 65535
    );
    if (!host || typeof data?.token !== 'string' || !data.token) throw new Error('哔哩哔哩弹幕订阅信息缺失');

    return buildTicket('bilibili', id, {
        url: `wss://${host.host}:${safeInt(host.wss_port)}/sub`,
        token: data.token,
        uid: safeInt(cookies.match(/(?:^|;\s*)DedeUserID=(\d+)/)?.[1]),
        buvid: cookies.match(/(?:^|;\s*)buvid3=([^;]+)/)?.[1] || '',
        headers: {
            'User-Agent': UA,
            Referer: `${SITE}/${id}`,
            Origin: SITE,
            ...(cookies ? {Cookie: cookies} : {}),
        },
    });
}

// 票据拿不到不影响播放：只带一条说明，客户端据此不显示直播弹幕
async function withLiveDanmaku(result, factory) {
    const extra = {...(result.extra || {})};
    try {
        extra.liveDanmaku = await factory();
        delete extra.liveDanmakuError;
    } catch {
        delete extra.liveDanmaku;
        extra.liveDanmakuError = '直播弹幕暂不可用：订阅信息获取失败，请重新打开直播间';
    }
    return {...result, isLive: true, extra};
}

// ---------------- 6 路由 ----------------

async function init() {
    return {};
}

async function home(req) {
    try {
        const list = await biliGet(req.server, '/room/v1/Area/getList', {}, {
            ttl: AREA_TTL,
            max: 4,
            validate: validAreaList,
            invalidMessage: '直播分区响应无效',
        });
        const areas = (Array.isArray(list) ? list : []).filter((item) => item && ROOM_ID_RE.test(String(item.id)));
        if (!areas.length) throw new Error('直播分区为空');
        return {
            class: areas.map((item) => ({type_id: String(item.id), type_name: cleanText(item.name)})),
            filters: Object.fromEntries(
                areas.map((item) => [
                    String(item.id),
                    [
                        {
                            key: 'area_id',
                            name: '分区',
                            value: [
                                {n: '全部', v: '0'},
                                ...(Array.isArray(item.list) ? item.list : [])
                                    .filter((sub) => sub && ROOM_ID_RE.test(String(sub.id)))
                                    .map((sub) => ({n: cleanText(sub.name), v: String(sub.id)})),
                            ],
                        },
                    ],
                ])
            ),
            list: [],
        };
    } catch {
        return {class: FALLBACK_AREAS.map((item) => ({...item})), filters: {}, list: []};
    }
}

async function category(req) {
    const body = req?.body || {};
    const page = pageOf(body);
    const parentId = String(body.id ?? body.tid ?? '').trim();
    const areaId = String(body.extend?.area_id ?? '0');
    if (!ROOM_ID_RE.test(parentId) || !/^\d{1,10}$/.test(areaId)) return emptyPage(page);
    try {
        const data = await biliGet(req.server, '/room/v3/area/getRoomList', {
            platform: 'web',
            parent_area_id: parentId,
            area_id: areaId,
            sort_type: 'online',
            page,
            page_size: PAGE_SIZE,
        });
        const list = Array.isArray(data.list) ? data.list : [];
        const total = safeInt(data.count, (page - 1) * PAGE_SIZE + list.length);
        return {
            page,
            pagecount: Math.max(page, Math.ceil(total / PAGE_SIZE)),
            limit: PAGE_SIZE,
            total,
            list: list.map(mapRoom).filter(Boolean),
        };
    } catch (e) {
        return emptyPage(page, e?.message || '分类获取失败');
    }
}

async function search(req) {
    const body = req?.body || {};
    const page = pageOf(body);
    const keyword = String(body.wd || '').trim();
    if (!keyword) return emptyPage(page);
    try {
        // 纯房间号：直接查房间（只支持第一页）
        const roomId = decodeVodId(keyword).id;
        if (roomId) {
            if (page > 1) return emptyPage(page);
            const info = await getRoomInfo(req.server, roomId);
            const item = mapRoom(info);
            return {page: 1, pagecount: 1, limit: PAGE_SIZE, total: item ? 1 : 0, list: item ? [item] : []};
        }

        const request = () =>
            biliGet(req.server, 'https://api.bilibili.com/x/web-interface/search/type', {
                search_type: 'live_room',
                keyword,
                page,
            });

        let data;
        try {
            data = await request();
        } catch (e) {
            const cookie = await getCookie(req.server);
            if (![-412, -352].includes(e.code) || /(?:^|;\s*)buvid3=/.test(cookie)) throw e;
            if (!(await ensureBuvid(req.server))) throw e;
            data = await request();
        }

        const list = Array.isArray(data.result) ? data.result : [];
        const limit = Math.max(1, safeInt(data.pagesize, 40));
        const total = safeInt(data.numResults, list.length);
        return {
            page,
            pagecount: Math.max(page, safeInt(data.numPages, Math.ceil(total / limit))),
            limit,
            total,
            list: list.map(mapRoom).filter(Boolean),
        };
    } catch (e) {
        return emptyPage(page, e?.message || '搜索失败');
    }
}

async function detail(req) {
    const raw = req?.body?.id;
    const targets = (Array.isArray(raw) ? raw : [raw]).map(decodeVodId).filter((item) => item.id);

    const list = await mapLimit(targets, 4, async ({id, meta}) => {
        try {
            const info = await getRoomInfo(req.server, id);
            const roomId = decodeVodId(info.room_id).id || id;
            const live = Number(info.live_status) === 1;
            let play = {vod_play_from: '', vod_play_url: ''};
            const blocked = blockedReason(info);
            if (!blocked) {
                try {
                    const playInfo = await getPlayInfo(req.server, roomId, 10000, true);
                    const reason = blockedReason(playInfo);
                    if (!reason) {
                        play = describeStreams(roomId, playInfo);
                        if (!play.vod_play_url) play = fallbackPlayUrl(roomId);
                    }
                } catch {
                    play = fallbackPlayUrl(roomId);
                }
            }
            return {
                vod_id: roomId,
                vod_name: cleanText(info.title) || '哔哩哔哩直播',
                vod_pic: normalizeUrl(info.user_cover || info.keyframe || meta.vod_pic),
                vod_actor: cleanText(info.uname || meta.uname) || `房间ID: ${roomId}`,
                vod_director: '哔哩哔哩直播',
                type_name: cleanText(info.area_name) || '直播',
                vod_content: [cleanText(info.description), blocked || '直播中'].filter(Boolean).join('\n'),
                vod_remarks: blocked || (live ? `${safeInt(info.online).toLocaleString()}人气` : '未开播'),
                ...play,
            };
        } catch {
            return {
                vod_id: id,
                vod_name: '哔哩哔哩直播',
                vod_pic: normalizeUrl(meta.vod_pic),
                vod_remarks: '房间信息获取失败',
                vod_content: '请稍后重试',
                vod_play_from: '',
                vod_play_url: '',
            };
        }
    });
    return {list};
}

async function play(req) {
    const raw = String(req?.body?.id ?? '').trim();
    const matched = (decodeVodId(raw).id || raw).match(
        /^([1-9]\d{0,19})(?:_([1-9]\d{0,5}))?(?:@(hls|flv|fmp4)(?:@(\d{1,2}))?)?$/
    );
    if (!matched) return failResult('哔哩哔哩房间号或播放参数无效');
    const [, roomIdRaw, qn = '10000', kind = 'hls', index = '0'] = matched;
    try {
        let stream = null;
        let roomId = roomIdRaw;
        try {
            const playInfo = await getPlayInfo(req.server, roomIdRaw, qn);
            const reason = blockedReason(playInfo);
            if (reason) return failResult(reason);
            roomId = decodeVodId(playInfo.room_id).id || roomIdRaw;
            stream = parseStreams(playInfo).find((item) => item.kind === kind) || null;
        } catch {
            // 换一种取法：先确认房间状态，再走老的 playUrl 接口
        }
        if (!stream) {
            const info = await getRoomInfo(req.server, roomIdRaw, true);
            const reason = blockedReason(info);
            if (reason) return failResult(reason);
            roomId = decodeVodId(info.room_id).id || roomIdRaw;
            if (kind === 'fmp4') return failResult('该直播间暂不提供 fMP4 线路，请选择 HLS 或 FLV');
            const data = await biliGet(req.server, '/room/v1/Room/playUrl', {
                cid: roomId,
                qn,
                platform: kind === 'flv' ? 'web' : 'h5',
            });
            stream = {
                urls: (Array.isArray(data.durl) ? data.durl : [])
                    .map((item) => normalizeUrl(item?.url))
                    .filter((url) => (url ? (kind === 'flv' ? /\.flv$/i : /\.m3u8$/i).test(new URL(url).pathname) : false)),
                quality: safeInt(data.current_qn, Number(qn)),
            };
        }
        const url = stream.urls[Number(index)] || stream.urls[0];
        if (!url) return failResult('直播流暂不可用，请稍后重试');
        const format = kind === 'flv' ? 'flv' : 'hls';
        const headers = {
            'User-Agent': UA,
            Referer: `${SITE}/${roomId}`,
            Origin: SITE,
        };
        const result = {
            parse: 0,
            jx: 0,
            url,
            header: headers,
            headers,
            format,
            quality: stream.quality,
            type: format === 'flv' ? 'video/x-flv' : 'application/vnd.apple.mpegurl',
        };
        if (!LIVE_DANMAKU) return result;
        // 附带实时弹幕订阅票据（失败不影响播放）
        return withLiveDanmaku(result, () => buildLiveDanmaku(req.server, roomId));
    } catch (e) {
        return failResult(e?.message || '播放地址获取失败');
    }
}

/** 配置覆盖：DB /jsConfig/BiliLive 里的 liveDanmaku */
export function configure(cfg = {}) {
    if (cfg.liveDanmaku === false) LIVE_DANMAKU = false;
}

export default {
    meta: {
        key: KEY,
        name: NAME,
        type: 3,
    },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/search', search);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
    },
};