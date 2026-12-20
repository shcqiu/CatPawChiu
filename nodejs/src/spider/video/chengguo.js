/**
 * 橙果短剧（chengguo）— 从「聚合影视库」页面实现移植为本项目 spider 契约。
 *
 *   POST https://api2.chengguodj.com/api/v1/...   JSON body
 *   响应 data 为 AES-128-CBC(base64) 加密串，用 shortdrama-aes.js 解密
 *   /api/v1/home · /api/v1/dramas · /api/v1/dramas/{id}
 *   /api/v1/dramas/{id}/episodes/{ep} → media.source_url
 *
 * 上游域名对「新建 TLS 连接」很敏感（部分网络/时段会直接 ECONNRESET），
 * 但连接建立后很稳定。因此这里用共享的 keep-alive Agent 复用连接，
 * 并对网络类错误做短退避重试；请求成功后后续接口基本不会再握手。
 */
import https from 'node:https';
import axios from 'axios';
import {TIMEOUT_FAST} from '../../util/timeouts.js';
import {decryptData} from '../../util/shortdrama-aes.js';

const API = 'https://api2.chengguodj.com';
const SITE = 'https://chengguodj.com';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15';

// 复用 TLS 连接：新建连接失败率远高于复用；另外该域名的 IPv6 线路握手失败率更高，
// 固定走 IPv4（实测 IPv4 新建连接成功率 8/10，默认双栈只有 4/10）
const httpsAgent = new https.Agent({keepAlive: true, family: 4, maxSockets: 4, maxFreeSockets: 2, keepAliveMsecs: 30000});
const RETRY_DELAYS = [250, 600, 1200];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isRetryable(err) {
    const code = String(err?.code || '');
    const msg = String(err?.message || '');
    if (/^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|ECONNABORTED|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ERR_TLS|ERR_SSL)/i.test(code)) return true;
    if (/socket hang up|disconnected before secure|TLS handshake|timeout|network/i.test(msg)) return true;
    if (/^HTTP 5\d\d$/.test(msg)) return true;
    return false;
}

const CATS = [
    {t: 'hot', name: '热门'},
    {t: 'featured', name: '精选'},
    {t: 'freshest', name: '最新'},
    {t: 'browse', name: '全部'},
];
const CAT_MAP = Object.fromEntries(CATS.map((c) => [c.t, c]));
// 首页缓存：成功结果缓存 30s，空结果只缓存 3s；请求失败不写缓存，避免一次抖动让页面长时间空白
let homeCache = null;
const HOME_CACHE_TTL = 30 * 1000;
const HOME_EMPTY_CACHE_TTL = 3 * 1000;

const text = (v) => String(v ?? '').trim();
const num = (v, d = 1) => Math.max(1, Number.parseInt(v, 10) || d);

async function api(path, body = {}) {
    let lastErr;
    for (let attempt = 0; attempt <= RETRY_DELAYS.length; attempt++) {
        try {
            const resp = await axios.post(API + path, body, {
                httpsAgent,
                family: 4,
                headers: {Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json', 'User-Agent': UA, Referer: SITE + '/', Origin: SITE},
                timeout: TIMEOUT_FAST,
                proxy: false,
                validateStatus: () => true,
            });
            if (resp.status < 200 || resp.status >= 300) throw new Error(`HTTP ${resp.status}`);
            const raw = resp.data || {};
            const d = {...raw};
            if (typeof raw.data === 'string') d.data = decryptData(raw.data);
            return d;
        } catch (e) {
            lastErr = e;
            if (attempt >= RETRY_DELAYS.length || !isRetryable(e)) break;
            await sleep(RETRY_DELAYS[attempt]);
        }
    }
    throw lastErr;
}

function unwrap(d) {
    let x = d?.data != null ? d.data : d;
    if (x?.success === true && x?.data != null) return x.data;
    if (x && x.data != null && typeof x.data === 'object' && !Array.isArray(x.data) && (x.data.list || x.data.hot || x.data.items)) return x.data;
    return x || {};
}

const abs = (u) => {
    const s = text(u);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    return s.startsWith('/') ? SITE + s : SITE + '/' + s;
};

const mapItem = (it) => {
    if (!it) return null;
    const id = text(it.id ?? it.slug);
    if (!id) return null;
    const ep = it.published_episode_count || it.total_episode_count || it.latest_episode_number || '';
    let remark = '';
    if (it.serial_status === 'completed' || it.serial_status === 'finished') remark = ep ? `全${ep}集` : '已完结';
    else if (ep) remark = `更新至${ep}集`;
    return {
        vod_id: 'cg_' + id,
        vod_name: text(it.title || it.name) || id,
        vod_pic: abs(typeof it.cover === 'string' ? it.cover : (it.cover?.url || it.cover?.fallback_url || '')),
        vod_remarks: remark,
        type_name: '短剧',
        _cgId: id,
    };
};

async function fetchHome() {
    return unwrap(await api('/api/v1/home', {}));
}

function listFromHome(d, catKey) {
    const sec = d?.[catKey] || {};
    const arr = sec.items || sec.list || [];
    return (Array.isArray(arr) ? arr : []).map(mapItem).filter(Boolean);
}

async function fetchList(page, cat) {
    if (cat.t !== 'browse') {
        return listFromHome(await fetchHome(), cat.t);
    }
    const d = unwrap(await api('/api/v1/dramas', {page, page_size: 24}));
    let arr = d?.list || d?.items || [];
    if (!arr.length && d?.page?.list) arr = d.page.list;
    if (!arr.length && d?.dramas) arr = Array.isArray(d.dramas) ? d.dramas : (d.dramas.list || d.dramas.items || []);
    return (Array.isArray(arr) ? arr : []).map(mapItem).filter(Boolean);
}

async function home(inReq) {
    const classes = CATS.map((c) => ({type_id: c.t, type_name: c.name}));
    const values = classes.map((c) => ({n: c.type_name, v: c.type_id}));
    const result = {class: classes, filters: {all: [{key: 'class', name: '', init: 'hot', value: values}]}, list: []};
    const cacheTtl = homeCache?.list?.length ? HOME_CACHE_TTL : HOME_EMPTY_CACHE_TTL;
    if (homeCache && Date.now() - homeCache.at < cacheTtl) {
        return {...result, list: homeCache.list};
    }
    try {
        result.list = listFromHome(await fetchHome(), 'hot');
        homeCache = {list: result.list, at: Date.now()};
    } catch (e) {
        // 失败不写缓存：下一次请求立即重试，避免一次网络抖动让首页空白半分钟
        console.error('chengguo home failed:', e.message);
    }
    return result;
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = num(body.page);
    const id = text(body.filters?.class || body.id || 'browse');
    const cat = CAT_MAP[id] || CAT_MAP.browse;
    try {
        const list = await fetchList(page, cat);
        return {page, pagecount: list.length >= 24 ? page + 1 : page, limit: 24, total: 0, list};
    } catch (e) {
        console.error('chengguo category failed:', id, e.message);
        return {page, pagecount: page, limit: 24, total: 0, list: []};
    }
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const id = text(item).replace(/^cg_/, '');
        if (!id) continue;
        try {
            const d = unwrap(await api('/api/v1/dramas/' + encodeURIComponent(id), {}));
            const info = d?.drama || d || {};
            let total = num(info.published_episode_count || info.total_episode_count || info.latest_episode_number || 1);
            total = Math.min(total, 500);   // 防止异常值撑爆
            const eps = Array.from({length: total}, (_, i) => `第${i + 1}集$${id}|||${i + 1}`).join('#');
            list.push({
                vod_id: 'cg_' + id,
                vod_name: text(info.title || info.name) || id,
                vod_pic: abs(typeof info.cover === 'string' ? info.cover : (info.cover?.url || '')),
                vod_content: text(info.description || info.intro),
                vod_remarks: info.serial_status === 'completed' ? `全${total}集` : `更新至${total}集`,
                type_name: '短剧',
                vod_play_from: eps ? '橙果' : '',
                vod_play_url: eps,
            });
        } catch (e) {
            console.error('chengguo detail failed:', id, e.message);
        }
    }
    return {list};
}

async function play(inReq) {
    const raw = text(inReq.body?.id).replace(/^cg_/, '');
    const [id, ep] = raw.split('|||');
    if (!id) return {parse: 0, url: '', header: {}};
    try {
        const d = unwrap(await api(`/api/v1/dramas/${encodeURIComponent(id)}/episodes/${encodeURIComponent(num(ep))}`, {}));
        const media = d?.media || d || {};
        const url = text(media.source_url || media.h265_url || media.url);
        return url ? {parse: 0, url, header: {'User-Agent': UA, Referer: SITE + '/', Origin: SITE}} : {parse: 0, url: '', header: {}};
    } catch (e) {
        console.error('chengguo play failed:', raw, e.message);
        return {parse: 0, url: '', header: {}};
    }
}

async function search(inReq) {
    const kw = text(inReq.body?.wd || inReq.body?.keyword).toLowerCase();
    const page = num(inReq.body?.page);
    if (!kw) return {page, pagecount: 1, limit: 24, total: 0, list: []};
    try {
        // 首页一次请求拿 hot/featured/freshest，再取一页「全部」补充，过滤命中关键词
        const [homeData, browseList] = await Promise.all([
            fetchHome().catch(() => ({})),
            fetchList(1, CAT_MAP.browse).catch(() => []),
        ]);
        const groups = ['hot', 'featured', 'freshest'].map((k) => listFromHome(homeData, k));
        groups.push(browseList);
        const seen = new Set();
        const list = [];
        for (const g of groups) for (const v of g) {
            if (seen.has(v.vod_id)) continue;
            seen.add(v.vod_id);
            if ((v.vod_name || '').toLowerCase().includes(kw)) list.push(v);
        }
        return {page, pagecount: 1, limit: list.length || 24, total: list.length, list};
    } catch (e) {
        console.error('chengguo search failed:', e.message);
        return {page, pagecount: 1, limit: 24, total: 0, list: []};
    }
}

/** 配置中心测试按钮：上游域名在部分网络会被 TLS 重置，探活超时要短 */
async function test() {
    const t0 = Date.now();
    try {
        const d = unwrap(await api('/api/v1/home', {}));
        const ok = Boolean(d && Object.keys(d).length);
        return {ok, ms: Date.now() - t0, url: API, ...(ok ? {} : {message: '首页接口为空'})};
    } catch (e) {
        return {ok: false, ms: Date.now() - t0, url: API, message: String(e?.message || e)};
    }
}

export default {
    meta: {key: 'chengguo', name: '橙果短剧', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.post('/test', test);
        fastify.get('/test', test);
    },
};
