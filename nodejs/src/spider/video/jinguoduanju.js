/**
 * 禁果短剧（jinguoduanju）— 从「聚合影视库」页面实现移植为本项目 spider 契约。
 *
 * 全链路（2026-12-09 实测可用，无签名 / 无 AES）：
 *   POST /api/v1/auth/device          {deviceId:"h5:xxx", platform:"h5"} → token
 *   GET  /api/v1/landing                                                  首页推荐
 *   GET  /api/v1/dramas?page&pageSize&sort&navigationId&length            列表
 *   GET  /api/v1/dramas/{id}                                              详情 + episodes
 *   GET  /api/v1/episodes/{episodeId}/play                                m3u8 直链
 *
 * token 与设备 id 落 DB（/jinguoduanju/session），重启后复用，避免频繁注册触发风控。
 */
import axios from 'axios';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const BASE = 'https://jinguoduanju.app';
const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const UA_PLAY = 'Mozilla/5.0 (iPhone)';

const CATS = [
    {t: 'heat', name: '热度', sort: 'heat'},
    {t: 'latest', name: '最新', sort: 'latest'},
    {t: 'landing', name: '首页推荐'},
    {t: 'nav_all', name: '全部', navigationId: 2},
    {t: 'nav_original', name: '原创精品', navigationId: 7},
    {t: 'nav_single', name: '单体作品', navigationId: 3},
    {t: 'nav_anime', name: '动漫改编', navigationId: 6},
    {t: 'nav_movie', name: '影视改编', navigationId: 5},
    {t: 'len_multi', name: '多集', length: 'multi'},
    {t: 'len_single', name: '单集', length: 'single'},
    {t: 'tag_mogai', name: '魔改', tag: '魔改'},
    {t: 'tag_dushi', name: '都市', tag: '都市'},
    {t: 'tag_zhichang', name: '职场', tag: '职场'},
    {t: 'tag_qihuan', name: '奇幻', tag: '奇幻'},
    {t: 'tag_guzhuang', name: '古装', tag: '古装'},
    {t: 'tag_dongman', name: '动漫', tag: '动漫'},
];
const CAT_MAP = Object.fromEntries(CATS.map((c) => [c.t, c]));

const text = (v) => String(v ?? '').trim();
const num = (v, d = 1) => Math.max(1, Number.parseInt(v, 10) || d);
const abs = (u) => {
    const s = text(u);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    return s.startsWith('/') ? BASE + s : BASE + '/' + s;
};

/** 全局单例：token 在内存里缓存，DB 里持久化；并发注册合并为一个请求 */
let sessionCache = null;
let sessionPromise = null;
const SESSION_TTL = 12 * 60 * 60 * 1000;   // 12h

async function getSession(server) {
    if (sessionCache?.token && Date.now() - sessionCache.at < SESSION_TTL) return sessionCache;
    if (sessionPromise) return sessionPromise;
    sessionPromise = (async () => {
        try {
            const saved = await server?.db?.getObjectDefault?.('/jinguoduanju/session', null);
            if (saved?.token && saved?.deviceId && Date.now() - (saved.at || 0) < SESSION_TTL) {
                sessionCache = {...saved};
                return sessionCache;
            }
        } catch (_) { /* DB 不可用不影响 */ }
        const deviceId = 'h5:' + (Math.random().toString(36).slice(2, 10));
        const resp = await axios.post(BASE + '/api/v1/auth/device',
            {deviceId, platform: 'h5'},
            {headers: {'Content-Type': 'application/json', 'User-Agent': UA, Origin: BASE, Referer: BASE + '/', Accept: 'application/json'}, timeout: TIMEOUT_NORMAL, validateStatus: () => true});
        const token = text(resp.data?.token);
        if (!token) throw new Error('禁果注册失败' + (resp.status !== 200 ? ` HTTP ${resp.status}` : ''));
        sessionCache = {token, deviceId, at: Date.now()};
        try { await server?.db?.push?.('/jinguoduanju/session', sessionCache, true); } catch (_) {}
        return sessionCache;
    })().finally(() => { sessionPromise = null; });
    return sessionPromise;
}

async function api(server, path, query = {}) {
    const s = await getSession(server);
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query || {})) {
        if (v == null || v === '') continue;
        qs.set(k, String(v));
    }
    const url = BASE + '/api/v1' + path + (qs.toString() ? '?' + qs.toString() : '');
    const resp = await axios.get(url, {
        headers: {'User-Agent': UA, Origin: BASE, Referer: BASE + '/', Accept: 'application/json', Authorization: 'Bearer ' + s.token},
        timeout: TIMEOUT_NORMAL,
        validateStatus: () => true,
    });
    if (resp.status < 200 || resp.status >= 300) throw new Error(`HTTP ${resp.status} @ ${path}`);
    return resp.data;
}

const mapItem = (it) => {
    if (!it) return null;
    const id = text(it.id);
    if (!id) return null;
    const ep = it.episodeCount || it.freeEpisodeCount || '';
    return {
        vod_id: 'jg_' + id,
        vod_name: text(it.title) || id,
        vod_pic: abs(it.coverUrl || it.cover),
        vod_remarks: ep ? `更新至${ep}集` : '',
        type_name: '短剧',
        _jgId: id,
    };
};

async function fetchList(server, page, opt = {}) {
    if (opt.landing) {
        const data = await api(server, '/landing', {});
        const all = Array.isArray(data?.dramas) ? data.dramas : [];
        const size = 20;
        return all.slice((page - 1) * size, page * size).map(mapItem).filter(Boolean);
    }
    const q = {page, pageSize: 20};
    if (opt.sort) q.sort = opt.sort;
    if (opt.navigationId != null) q.navigationId = opt.navigationId;
    if (opt.length) q.length = opt.length;
    const data = await api(server, '/dramas', q);
    let arr = Array.isArray(data) ? data : (data?.items || data?.list || []);
    if (opt.tag) {
        arr = arr.filter((d) => {
            const tags = Array.isArray(d?.tags) ? d.tags : text(d?.tags).split(/[,|\s]+/);
            return tags.some((t) => text(t).includes(opt.tag));
        });
    }
    // 上游忽略 pageSize 时一次返回上千条，这里本地按 20 条/页裁剪，避免首页撑爆
    const size = 20;
    return arr.slice((page - 1) * size, page * size).map(mapItem).filter(Boolean);
}

async function home(inReq) {
    const classes = CATS.map((c) => ({type_id: c.t, type_name: c.name}));
    const values = classes.map((c) => ({n: c.type_name, v: c.type_id}));
    try {
        const list = await fetchList(inReq.server, 1, {sort: 'heat'});
        return {class: classes, filters: {all: [{key: 'class', name: '', init: 'heat', value: values}]}, list};
    } catch (e) {
        console.error('jinguoduanju home failed:', e.message);
        return {class: classes, filters: {all: [{key: 'class', name: '', init: 'heat', value: values}]}, list: []};
    }
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = num(body.page);
    const id = text(body.filters?.class || body.id || 'heat');
    const meta = CAT_MAP[id] || CAT_MAP.heat;
    try {
        const list = await fetchList(inReq.server, page, meta);
        return {page, pagecount: list.length >= 20 ? page + 1 : page, limit: 20, total: 0, list};
    } catch (e) {
        console.error('jinguoduanju category failed:', id, e.message);
        return {page, pagecount: page, limit: 20, total: 0, list: []};
    }
}

/** id 直传 jg_<dramaId>；分集在 detail 里展开，play 直接收 episodeId */
async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const id = text(item).replace(/^jg_/, '');
        if (!id) continue;
        try {
            const data = await api(inReq.server, '/dramas/' + encodeURIComponent(id), {});
            const d = data?.drama || data || {};
            const eps = Array.isArray(data?.episodes) ? data.episodes : [];
            const playUrl = eps.map((e) => {
                const epId = text(e.id);
                if (!epId) return '';
                const label = text(e.title) || `第${text(e.number || 1)}集`;
                return `${label.replace(/[$#]/g, ' ')}$${epId}`;
            }).filter(Boolean).join('#');
            list.push({
                vod_id: 'jg_' + id,
                vod_name: text(d.title) || id,
                vod_pic: abs(d.coverUrl || d.cover),
                vod_content: text(data?.description),
                vod_remarks: d.episodeCount ? `更新至${d.episodeCount}集` : '',
                type_name: '短剧',
                vod_play_from: playUrl ? '禁果' : '',
                vod_play_url: playUrl,
            });
        } catch (e) {
            console.error('jinguoduanju detail failed:', id, e.message);
        }
    }
    return {list};
}

async function play(inReq) {
    const epId = text(inReq.body?.id).replace(/^jg_/, '');
    if (!epId) return {parse: 0, url: '', header: {}};
    try {
        const data = await api(inReq.server, '/episodes/' + encodeURIComponent(epId) + '/play', {});
        const url = text(data?.videoUrl || data?.url);
        return url
            ? {parse: 0, url, header: {'User-Agent': UA_PLAY, Referer: BASE + '/', Origin: BASE}}
            : {parse: 0, url: '', header: {}};
    } catch (e) {
        console.error('jinguoduanju play failed:', epId, e.message);
        return {parse: 0, url: '', header: {}};
    }
}

async function search(inReq) {
    const kw = text(inReq.body?.wd || inReq.body?.keyword).toLowerCase();
    const page = num(inReq.body?.page);
    if (!kw) return {page, pagecount: 1, limit: 20, total: 0, list: []};
    try {
        // 站内没有独立 search 接口：并发拉几个列表按标题本地过滤
        const groups = await Promise.all([
            fetchList(inReq.server, 1, {sort: 'heat'}).catch(() => []),
            fetchList(inReq.server, 1, {sort: 'latest'}).catch(() => []),
            fetchList(inReq.server, 1, {landing: true}).catch(() => []),
        ]);
        const seen = new Set();
        const list = [];
        for (const g of groups) for (const v of g) {
            if (seen.has(v.vod_id)) continue;
            seen.add(v.vod_id);
            if ((v.vod_name || '').toLowerCase().includes(kw)) list.push(v);
        }
        return {page, pagecount: 1, limit: list.length || 20, total: list.length, list};
    } catch (e) {
        console.error('jinguoduanju search failed:', e.message);
        return {page, pagecount: 1, limit: 20, total: 0, list: []};
    }
}

export default {
    meta: {key: 'jinguoduanju', name: '禁果短剧', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
