// 抖音直播
// 列表 / 详情 / 播放都直连 live.douyin.com：/init 先取 ttwid 当 Cookie，
// 分类走 webcast/web/partition/detail/room/v2/，详情走 webcast/room/web/enter/，
// 搜索走 www.douyin.com/aweme/v1/web/live/search/（风控 verify_check 时降级到分区搜索），
// /play 从 hls_pull_url_map / flv_pull_url / live_core_sdk_data 里出 flv/m3u8 直链。
//
// 注意：本文件给「猫源」静态站源用，导出的是 {meta, api}。
// 直链会过期，客户端每次播放都应该重新 /play。

import axios from 'axios';
import crypto from 'node:crypto';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';
import {signDouyinWebcast} from '../../util/douyin-signature.js';

const KEY = 'douyinlive';
const NAME = '抖音';
const BASE = 'https://live.douyin.com';
const UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const PAGE_SIZE = 15;
const SEARCH_PAGE_SIZE = 20;
const TTWID_TTL = 25 * 60 * 1000;
const ROOM_TTL = 30 * 1000;
const ROOM_CACHE_MAX = 300;

// 码率名：上游 quality 标识 → 显示名
const QUALITY_NAMES = {FULL_HD1: '蓝光', HD1: '超清', ORIGION: '原画', SD1: '标清', SD2: '高清'};

// 播放头：抖音直链校验 UA 与 Referer
const PLAY_HEADERS = {
    'User-Agent': UA,
    Referer: BASE + '/',
    Accept: '*/*',
};

// /home 固定九个分区（上游没有分区列表接口）
const HOME_CLASSES = [
    {type_id: '1010045$1', type_name: '王者'},
    {type_id: '101$4', type_name: '聊天'},
    {type_id: '102$4', type_name: '音乐'},
    {type_id: '103$4', type_name: '游戏'},
    {type_id: '104$4', type_name: '二次元'},
    {type_id: '105$4', type_name: '舞蹈'},
    {type_id: '106$4', type_name: '文化'},
    {type_id: '107$4', type_name: '生活'},
    {type_id: '108$4', type_name: '运动'},
];

let ttwid = '';
let LIVE_DANMAKU = true;
let ttwidExpire = 0;
let ttwidPending = null;

const roomCache = new Map();
const roomPending = new Map();

// ---------------- 通用小工具 ----------------

function firstDefined(...values) {
    return values.find((value) => value !== null && value !== undefined && value !== '');
}

function safeInt(value, fallback = 0) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function pageOf(value) {
    const n = Number.parseInt(value, 10);
    return Number.isFinite(n) && n > 0 ? n : 1;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function emptyPage(page, limit = PAGE_SIZE) {
    return {list: [], page, pagecount: page, limit, total: 0};
}

function pageResult(list, page, limit, hasMore) {
    const hasNext = hasMore === null || hasMore === undefined
        ? list.length >= limit
        : hasMore === true || Number(hasMore) === 1;
    return {list, page, pagecount: hasNext ? page + 1 : page, limit, total: list.length};
}

// ---------------- ttwid（匿名 cookie） ----------------

async function getTtwid(force = false) {
    if (!force && ttwid && Date.now() < ttwidExpire) return ttwid;
    if (ttwidPending) return ttwidPending;
    ttwidPending = (async () => {
        try {
            const res = await axios.get(BASE, {
                headers: {'User-Agent': UA, Accept: 'text/html,application/xhtml+xml'},
                timeout: TIMEOUT_NORMAL,
                validateStatus: () => true,
            });
            const raw = res.headers?.['set-cookie'];
            const cookies = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
            const hit = cookies
                .find((item) => typeof item === 'string' && /(?:^|;)\s*ttwid=/i.test(item))
                ?.match(/(?:^|;)\s*(ttwid=[^;]+)/i);
            ttwid = hit ? hit[1] : '';
            ttwidExpire = Date.now() + (ttwid ? TTWID_TTL : 60 * 1000);
        } catch (e) {
            console.error('[抖音直播] 获取 cookie 失败:', e?.message || e);
            ttwid = '';
            ttwidExpire = Date.now() + 5 * 1000;
        } finally {
            ttwidPending = null;
        }
        return ttwid;
    })();
    return ttwidPending;
}

async function douyinHeaders() {
    const cookie = await getTtwid();
    const headers = {
        'User-Agent': UA,
        Referer: BASE,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
    };
    if (cookie) headers.Cookie = cookie;
    return headers;
}

function randWebRid() {
    return Date.now().toString(36) + Math.random().toString(36).substring(2, 15);
}

// ---------------- 房间 id / 缓存 ----------------

function parseRoomId(id) {
    const text = String(id || '').trim();
    if (/^[1-9]\d{0,31}$/.test(text)) return {id: text, webRid: text, roomId: ''};
    const matched = text.match(/^([a-z0-9_-]{0,128})@@([1-9]\d{0,31})$/i);
    return matched ? {id: text, webRid: matched[1], roomId: matched[2]} : null;
}

function encodeVodId(id, meta = {}) {
    return JSON.stringify({id: String(id || '').trim(), meta: {...meta}});
}

function decodeVodId(value) {
    const text = String(value || '').trim();
    if (!text) return {id: '', meta: {}};
    if (!text.startsWith('{')) return {id: text, meta: {}};
    try {
        const obj = JSON.parse(text);
        return {
            id: String(obj?.id || '').trim(),
            meta: obj?.meta && typeof obj.meta === 'object' ? obj.meta : {},
        };
    } catch {
        return {id: text, meta: {}};
    }
}

function getRoomCache(key) {
    const hit = roomCache.get(key);
    if (!hit) return null;
    if (hit.expires <= Date.now()) {
        roomCache.delete(key);
        return null;
    }
    // 命中后挪到队尾，近似 LRU
    roomCache.delete(key);
    roomCache.set(key, hit);
    return hit.room;
}

function setRoomCache(key, room) {
    roomCache.set(key, {room, expires: Date.now() + ROOM_TTL});
    while (roomCache.size > ROOM_CACHE_MAX) roomCache.delete(roomCache.keys().next().value);
}

// ---------------- 流地址 ----------------

function isStreamUrl(value) {
    try {
        const url = new URL(String(value || '').trim());
        return (
            /^https?:$/.test(url.protocol) &&
            !url.username &&
            !url.password &&
            (/\.(?:m3u8|flv|mp4)$/i.test(url.pathname) || /\/(?:live|stream|thirdgame)\//i.test(url.pathname))
        );
    } catch {
        return false;
    }
}

function isOffline(room) {
    return Number(room?.status) > 0 && Number(room.status) !== 2;
}

/** 房间对象 → {hls: {码率: 地址}, flv: {码率: 地址}} */
function extractStreams(room) {
    const streamUrl = room?.stream_url || {};
    const out = {
        hls: {...(streamUrl.hls_pull_url_map || {})},
        flv: {...(streamUrl.flv_pull_url || {})},
    };
    if (isStreamUrl(streamUrl.hls_pull_url) && !Object.keys(out.hls).length) out.hls.ORIGION = streamUrl.hls_pull_url;

    let sdkData = streamUrl.live_core_sdk_data?.pull_data?.stream_data;
    if (typeof sdkData === 'string') {
        try {
            sdkData = JSON.parse(sdkData);
        } catch {
            sdkData = null;
        }
    }
    for (const [quality, item] of Object.entries(sdkData?.data || {})) {
        for (const kind of ['hls', 'flv']) {
            if (isStreamUrl(item?.main?.[kind]) && !out[kind][quality]) out[kind][quality] = item.main[kind];
        }
    }

    return Object.fromEntries(
        Object.entries(out).map(([kind, map]) => [
            kind,
            Object.fromEntries(
                Object.entries(map)
                    .map(([quality, value]) => [
                        quality,
                        typeof value === 'string'
                            ? value
                            : firstDefined(value?.url, value?.main, value?.origin, value?.[kind]),
                    ])
                    .filter(([, url]) => isStreamUrl(url))
            ),
        ])
    );
}

/** 详情里的播放串：douyin://base64url({id, format, quality}) */
function buildPlayInfo(id, room) {
    const froms = [];
    const urls = [];
    if (!isOffline(room)) {
        for (const [format, qualities] of Object.entries(extractStreams(room))) {
            const episodes = Object.keys(qualities).map((quality) => {
                const token = 'douyin://' + Buffer.from(JSON.stringify({id, format, quality})).toString('base64url');
                return `${String(QUALITY_NAMES[quality] || quality).replace(/[$#]/g, '')}$${token}`;
            });
            if (!episodes.length) continue;
            froms.push(format.toUpperCase());
            urls.push(episodes.join('#'));
        }
    }
    return {vod_play_from: froms.join('$$$'), vod_play_url: urls.join('$$$')};
}

// ---------------- 房间 / 列表 ----------------

async function fetchRoom(id, fresh = false) {
    const parsed = parseRoomId(id);
    if (!parsed) return null;
    if (!fresh) {
        const cached = getRoomCache(parsed.id);
        if (cached) return cached;
    }
    const pending = roomPending.get(parsed.id);
    if (pending) return pending;

    const task = (async () => {
        const params = new URLSearchParams({
            aid: '6383',
            app_name: 'douyin_web',
            live_id: '1',
            device_platform: 'web',
            enter_from: 'web_live',
            browser_language: 'zh-CN',
            browser_platform: 'Win32',
            browser_name: 'Chrome',
            browser_version: '120.0.0.0',
            is_need_double_stream: 'false',
        });
        if (parsed.webRid) params.set('web_rid', parsed.webRid);
        if (parsed.roomId) params.set('room_id_str', parsed.roomId);

        const {data} = await axios.get(`${BASE}/webcast/room/web/enter/?${params}`, {
            headers: await douyinHeaders(),
            timeout: TIMEOUT_NORMAL,
        });
        const room = data?.data?.data?.[0];
        if (Number(data?.status_code) !== 0 || !room || typeof room !== 'object') return null;
        setRoomCache(parsed.id, room);
        return room;
    })();

    roomPending.set(parsed.id, task);
    try {
        return await task;
    } finally {
        if (roomPending.get(parsed.id) === task) roomPending.delete(parsed.id);
    }
}

function mapRoomCard(item) {
    const room = item?.room;
    if (!room?.id_str) return null;
    const id = `${item?.web_rid || room?.owner?.web_rid || room?.id_str || randWebRid()}@@${room.id_str}`;
    const pic = room.cover?.url_list?.[0] || '';
    const remarks = `${room.owner?.nickname || ''} (🔥${room.stats?.user_count_str || room.user_count || 0})`.trim();
    setRoomCache(id, room);
    return {
        vod_id: encodeVodId(id, {vod_pic: pic, vod_remarks: remarks}),
        vod_name: room.title || room.owner?.nickname || '抖音直播',
        vod_pic: pic,
        vod_remarks: remarks,
    };
}

// ---------------- 搜索结果 ----------------

function pickRawData(node) {
    if (!node || typeof node !== 'object') return null;
    const candidates = [
        node?.lives?.rawdata,
        node?.lives?.raw_data,
        node?.live?.rawdata,
        node?.live_info?.rawdata,
        node?.aweme_info?.live_info?.rawdata,
        node?.data?.rawdata,
        node?.rawdata,
        node?.lives,
        node?.live,
        node?.live_info,
        node?.aweme_info?.live_info,
        node?.aweme_info,
        node?.data,
        node,
    ];
    for (const candidate of candidates) {
        if (!candidate) continue;
        if (typeof candidate === 'string') {
            try {
                const parsed = JSON.parse(candidate);
                if (parsed && typeof parsed === 'object') return parsed;
            } catch {
                // 不是 JSON 就换下一个候选
            }
            continue;
        }
        if (typeof candidate === 'object') return candidate;
    }
    return null;
}

function mapSearchItem(item, hint = {}) {
    if (!item || typeof item !== 'object') return null;
    const roomId = firstDefined(
        item?.id_str,
        item?.room_id_str,
        item?.room?.id_str,
        item?.room?.id,
        item?.room_id,
        item?.roomId
    );
    if (!roomId) return null;
    const webRid = firstDefined(item?.owner?.web_rid, item?.web_rid, item?.room?.owner?.web_rid) || '';
    const nickname =
        firstDefined(item?.owner?.nickname, item?.nickname, item?.room?.owner?.nickname, hint?.nickname) ||
        '抖音直播';
    const title = firstDefined(item?.title, item?.room?.title, hint?.title, nickname);
    const pic =
        firstDefined(
            item?.owner?.avatar_large?.url_list?.[0],
            item?.room?.cover?.url_list?.[0],
            item?.cover?.url_list?.[0],
            item?.cover_url
        ) || '';
    const online = firstDefined(
        item?.room?.stats?.user_count_str,
        item?.user_count_str,
        item?.room?.user_count_str,
        item?.user_count
    );
    const remarks = [
        firstDefined(
            item?.video_feed_tag,
            item?.room?.partition_road_map?.[0]?.title,
            item?.partition?.title,
            hint?.tag
        ),
        online,
    ]
        .filter(Boolean)
        .join(' ');
    const id = `${webRid}@@${roomId}`;
    setRoomCache(id, item.room || item);
    return {
        vod_id: encodeVodId(id, {vod_pic: pic, vod_remarks: remarks}),
        vod_name: nickname,
        vod_pic: pic,
        vod_remarks: remarks,
        vod_content: title,
    };
}

function mapSearchList(data) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(data) ? data : []) {
        const mapped = mapSearchItem(pickRawData(item), {
            nickname: item?.nickname,
            title: item?.title || item?.desc,
            tag: item?.search_keyword,
        });
        if (!mapped) continue;
        const id = decodeVodId(mapped.vod_id).id;
        if (seen.has(id)) continue;
        seen.add(id);
        out.push(mapped);
    }
    return out;
}

// ---------------- 直播弹幕票据 ----------------

// 客户端只认「订阅票据」：平台 + 房间号 + wss 地址 + 握手头，协议细节在客户端实现
function buildTicket(platform, roomId, payload = {}) {
    const id = String(roomId ?? '').trim();
    if (!/^[1-9]\d{0,31}$/.test(id)) throw new Error('直播弹幕房间编号缺失');
    const url = new URL(payload.url);
    if (url.protocol !== 'wss:' || url.username || url.password) throw new Error('直播弹幕订阅地址无效');
    return {version: 1, platform, roomId: id, ...payload, url: payload.url, headers: {...(payload.headers || {})}};
}

// 抖音弹幕要签名的 webcast 推送地址：ttwid 访客 Cookie + UA + X-Bogus 签名
function buildLiveDanmaku(room, headers) {
    const roomId = String(room?.id_str || room?.id || '');
    const cookie = String(headers?.Cookie || '');
    const userAgent = String(headers?.['User-Agent'] || '');
    if (!roomId) throw new Error('抖音弹幕房间编号缺失');
    if (!/(?:^|;\s*)ttwid=/.test(cookie)) throw new Error('抖音弹幕所需的访客 Cookie 获取失败');

    const userUniqueId = (
        (BigInt('0x' + crypto.randomBytes(8).toString('hex')) % 1000000000000000000n) + 7000000000000000000n
    ).toString();
    const now = String(Date.now());
    const params = new URLSearchParams({
        app_name: 'douyin_web',
        version_code: '180800',
        webcast_sdk_version: '1.0.14-beta.0',
        update_version_code: '1.0.14-beta.0',
        compress: 'gzip',
        device_platform: 'web',
        cookie_enabled: 'true',
        screen_width: '1536',
        screen_height: '864',
        browser_language: 'zh-CN',
        browser_platform: 'Win32',
        browser_name: 'Mozilla',
        browser_version: userAgent.replace(/^Mozilla\//, ''),
        browser_online: 'true',
        tz_name: 'Asia/Shanghai',
        host: 'https://live.douyin.com',
        aid: '6383',
        live_id: '1',
        did_rule: '3',
        endpoint: 'live_pc',
        support_wrds: '1',
        user_unique_id: userUniqueId,
        im_path: '/webcast/im/fetch/',
        identity: 'audience',
        need_persist_msg_count: '15',
        insert_task_id: '',
        live_reason: '',
        room_id: roomId,
        heartbeatDuration: '0',
        internal_ext: `internal_src:dim|wss_push_room_id:${roomId}|wss_push_did:${userUniqueId}|first_req_ms:${now}|fetch_time:${now}|seq:1|wss_info:0-${now}-0-0`,
    });
    const url = new URL('wss://webcast100-ws-web-lq.douyin.com/webcast/im/push/v2/');
    url.search = params.toString();
    url.searchParams.set('signature', signDouyinWebcast(url.href, userAgent));

    return buildTicket('douyin', roomId, {
        url: url.href,
        userUniqueId,
        headers: {
            'User-Agent': userAgent,
            Cookie: cookie,
            Referer: 'https://live.douyin.com/',
            Origin: 'https://live.douyin.com',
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
    await getTtwid();
    return {};
}

async function home() {
    return {class: HOME_CLASSES.map((item) => ({...item})), filters: {}, list: []};
}

async function category(req) {
    const body = req?.body || {};
    const page = pageOf(body.page ?? body.pg);
    const rawId = String(body.id ?? body.tid ?? '');
    if (!/^\d{1,20}\$\d{1,4}$/.test(rawId)) return emptyPage(page);

    const [partition, partitionType] = rawId.split('$');
    const params = new URLSearchParams({
        aid: 6383,
        app_name: 'douyin_web',
        live_id: 1,
        device_platform: 'web',
        language: 'zh-CN',
        browser_language: 'zh-CN',
        browser_platform: 'Win32',
        browser_name: 'Chrome',
        browser_version: '120.0.0.0',
        partition,
        partition_type: partitionType,
        count: PAGE_SIZE,
        offset: PAGE_SIZE * (page - 1),
        web_rid: randWebRid(),
        cookie_enabled: true,
        screen_width: 1920,
        screen_height: 1080,
    });
    const urls = [
        `${BASE}/webcast/web/partition/detail/room/v2/?${params}`,
        `https://webcast.amemv.com/webcast/web/partition/detail/room/v2/?${params}`,
    ];
    const headers = await douyinHeaders();
    for (let i = 0; i < urls.length; i += 1) {
        try {
            const {data} = await axios.get(urls[i], {
                headers,
                timeout: TIMEOUT_NORMAL,
                validateStatus: (status) => status < 500,
            });
            if (!data || data.status_code !== 0 || !Array.isArray(data?.data?.data)) continue;
            const list = data.data.data.map(mapRoomCard).filter(Boolean);
            return pageResult(list, page, PAGE_SIZE, data.data.has_more ?? data.has_more);
        } catch (e) {
            console.error(`[抖音直播] 策略 ${i + 1} 失败:`, e?.message || e);
            if (i === urls.length - 1) return emptyPage(page);
            await sleep(500);
        }
    }
    return emptyPage(page);
}

async function detail(req) {
    const raw = req?.body?.id;
    const targets = (Array.isArray(raw) ? raw : [raw])
        .map(decodeVodId)
        .filter((item) => parseRoomId(item.id));

    const list = new Array(targets.length);
    let cursor = 0;
    await Promise.all(
        Array.from({length: Math.min(4, targets.length)}, async () => {
            for (;;) {
                const index = cursor;
                cursor += 1;
                if (index >= targets.length) return;
                const {id, meta} = targets[index];
                try {
                    const room = await fetchRoom(id);
                    if (!room) continue;
                    list[index] = {
                        vod_id: id,
                        vod_name: room.title || room.owner?.nickname || '抖音直播',
                        vod_pic: meta?.vod_pic || room.cover?.url_list?.[0] || '',
                        vod_actor: room.owner?.nickname || '',
                        vod_content: room.title || '',
                        vod_remarks: isOffline(room)
                            ? '未开播'
                            : room.owner?.nickname || meta?.vod_remarks || '直播中',
                        ...buildPlayInfo(id, room),
                    };
                } catch (e) {
                    console.error('[抖音直播] 详情获取失败:', e?.message || e);
                }
            }
        })
    );
    return {list: list.filter(Boolean)};
}

async function search(req) {
    const body = req?.body || {};
    const page = pageOf(body.page ?? body.pg);
    const keyword = String(body.wd || '').trim();
    if (!keyword) return emptyPage(page, SEARCH_PAGE_SIZE);

    const offset = SEARCH_PAGE_SIZE * (page - 1);
    try {
        const headers = await douyinHeaders();
        headers.Referer = `https://www.douyin.com/search/${encodeURIComponent(keyword)}?source=switch_tab&type=live`;

        const liveQuery = {
            device_platform: 'webapp',
            aid: '6383',
            channel: 'channel_pc_web',
            search_channel: 'aweme_live',
            search_source: 'switch_tab',
            query_correct_type: 1,
            need_filter_settings: 1,
            list_type: 'single',
            keyword,
            offset,
            count: SEARCH_PAGE_SIZE,
            os_version: 10,
        };
        const generalQuery = {
            device_platform: 'webapp',
            aid: '6383',
            channel: 'channel_pc_web',
            search_channel: 'aweme_live',
            keyword,
            offset,
            count: SEARCH_PAGE_SIZE,
            os_version: 10,
        };
        const strategies = [
            {
                name: 'live/search',
                url: `https://www.douyin.com/aweme/v1/web/live/search/?${new URLSearchParams(liveQuery).toString()}`,
            },
            {
                name: 'general/search/stream',
                url: `https://www.douyin.com/aweme/v1/web/general/search/stream/?${new URLSearchParams(generalQuery).toString()}`,
            },
        ];

        for (const strategy of strategies) {
            try {
                const {data} = await axios.get(strategy.url, {
                    headers,
                    timeout: TIMEOUT_NORMAL,
                    validateStatus: (status) => status < 500,
                });
                const list = mapSearchList(data?.data);
                if (list.length) return pageResult(list, page, SEARCH_PAGE_SIZE, data?.has_more ?? data?.data?.has_more);
                if (data?.search_nil_info?.search_nil_type === 'verify_check') {
                    console.warn(`[抖音直播] 搜索策略 ${strategy.name} 触发风控 verify_check，准备降级分区搜索`);
                    break;
                }
            } catch (e) {
                console.error(`[抖音直播] 搜索策略 ${strategy.name} 失败:`, e?.message || e);
            }
        }

        console.log(`[抖音直播] 尝试降级分区搜索，关键词: ${keyword}`);
        const partitionUrl = `${BASE}/webcast/web/partition/search/?keyword=${encodeURIComponent(keyword)}&aid=6383`;
        const {data} = await axios.get(partitionUrl, {
            headers,
            timeout: TIMEOUT_NORMAL,
            validateStatus: (status) => status < 500,
        });
        const partitions = Array.isArray(data?.data?.SearchResult) ? data.data.SearchResult : [];
        if (!partitions.length) return emptyPage(page, SEARCH_PAGE_SIZE);

        const list = [];
        const seen = new Set();
        let more = false;
        for (const item of partitions.slice(0, 3)) {
            const partitionId = item?.partition?.id_str;
            const partitionType = item?.partition?.type;
            if (!partitionId || partitionType === undefined || partitionType === null) continue;
            try {
                const result = await category({body: {id: `${partitionId}$${partitionType}`, page}});
                more = more || Number(result?.pagecount) > page;
                for (const room of Array.isArray(result?.list) ? result.list : []) {
                    if (!room?.vod_id || seen.has(room.vod_id)) continue;
                    seen.add(room.vod_id);
                    const groupName = String(item?.partition?.title || '').trim();
                    list.push({
                        ...room,
                        vod_remarks: [groupName, room.vod_remarks].filter(Boolean).join(' | ') || keyword,
                    });
                    if (list.length >= SEARCH_PAGE_SIZE) break;
                }
                if (list.length >= SEARCH_PAGE_SIZE) break;
            } catch (e) {
                console.warn('[抖音直播] 分区降级搜索失败:', e?.message || e);
            }
        }
        return pageResult(list, page, SEARCH_PAGE_SIZE, more);
    } catch (e) {
        console.error('[抖音直播] 搜索失败:', e?.message || e);
        return emptyPage(page, SEARCH_PAGE_SIZE);
    }
}

async function play(req) {
    const token = String(req?.body?.id || '').trim();
    let url = token;
    let format = '';
    let room = null;

    if (token.startsWith('douyin://')) {
        try {
            const payload = JSON.parse(Buffer.from(token.slice(9), 'base64url').toString());
            if (
                !parseRoomId(payload?.id) ||
                !['hls', 'flv'].includes(payload?.format) ||
                typeof payload.quality !== 'string'
            ) {
                throw new Error('播放参数无效');
            }
            room = await fetchRoom(payload.id, true);
            if (!room || isOffline(room)) return {parse: 0, url: '', header: {}, message: '抖音房间未开播或暂不可用'};
            format = payload.format;
            url = extractStreams(room)[format]?.[payload.quality] || '';
        } catch {
            return {parse: 0, url: '', header: {}, message: '抖音流地址获取失败，请重新打开房间'};
        }
    }

    if (!isStreamUrl(url)) return {parse: 0, url: '', header: {}, message: '抖音播放地址无效或已过期，请重新打开房间'};
    if (!format) {
        const pathname = new URL(url).pathname;
        format = /\.m3u8$/i.test(pathname) ? 'hls' : /\.flv$/i.test(pathname) ? 'flv' : 'mp4';
    }
    const result = {parse: 0, jx: 0, url, format, header: PLAY_HEADERS, headers: PLAY_HEADERS};
    if (!room || !LIVE_DANMAKU) return result;
    // 附带实时弹幕订阅票据（失败不影响播放）
    return withLiveDanmaku(result, async () => buildLiveDanmaku(room, await douyinHeaders()));
}

/** 配置覆盖：DB /jsConfig/douyinlive 里的 liveDanmaku */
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
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};