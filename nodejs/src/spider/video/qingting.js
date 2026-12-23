/**
 * 蜻蜓FM（有声小说 / 评书 / 新闻 / 儿童故事）
 *
 * 移植自 TVBox Python 插件「蜻蜓FM · 修复完整版」，按本项目 spider 契约重写。
 * 接口（已实测 2026-12-23 全通，proxy:false 绕开系统代理）：
 *   GET webapi.qtfm.cn/api/mobile/homepage/new             首页榜单
 *   GET m.qingting.fm/categories/<cid>/                     分类 SSR（__initStores.CatStore）
 *   GET webapi.qtfm.cn/api/mobile/radio/filter + channels   广播直播
 *   GET webapi.qtfm.cn/api/mobile/channels/<cid>            专辑信息
 *   GET webapi.qtfm.cn/api/mobile/player/channels/<cid>/pages/<n>  节目分页
 *   GET m.qingting.fm/vchannels/<cid>/programs/<pid>        播放页 SSR 提取 audioUrl
 *   GET search.qtfm.cn/v3/search?include=channel|program&k=&page=  搜索
 */
import axios from 'axios';

const NAME = '蜻蜓FM';
const HOST = 'https://m.qingting.fm';
const WEBAPI = 'https://webapi.qtfm.cn';
const SEARCH_API = 'https://search.qtfm.cn';
const UA = 'Mozilla/5.0 (Linux; Android 12) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const HEADERS = {'User-Agent': UA, Referer: HOST + '/'};

const http = axios.create({
    timeout: 10000,
    proxy: false,
    headers: HEADERS,
    validateStatus: () => true,
    transformResponse: [(x) => x],
});

const CATEGORIES = [
    {key: '521', name: '小说'},
    {key: '1599', name: '儿童故事'},
    {key: '3613', name: '文化'},
    {key: '529', name: '情感故事'},
    {key: '537', name: '教育'},
    {key: '531', name: '历史'},
    {key: '3251', name: '脱口秀'},
    {key: '3496', name: '评书'},
    {key: '5', name: '广播直播'},
];

const txt = (v) => String(v == null ? '' : v).trim();
const num = (v, d = 1) => {
    const n = Number.parseInt(String(v || d), 10);
    return Number.isFinite(n) && n >= 1 ? n : d;
};
const toJson = (s) => {
    if (s && typeof s === 'object') return s;
    try { return JSON.parse(String(s || '')) || {}; } catch (_e) { return {}; }
};
const channelIdOf = (scheme) => {
    const s = String(scheme || '');
    return (s.match(/vchannels\/(\d+)/) || s.match(/channel_id=(\d+)/) || [])[1] || '';
};

async function getJson(url, timeout = 10000) {
    const r = await http.get(url, {timeout});
    return toJson(r.data);
}
async function getText(url, timeout = 10000) {
    const r = await http.get(url, {timeout});
    return String(r.data || '');
}

/** 从 HTML 里按花括号配平截取 __initStores 的 JSON 对象 */
function parseStores(html) {
    const idx = String(html).indexOf('__initStores');
    if (idx < 0) return {};
    const start = String(html).indexOf('{', idx);
    if (start < 0) return {};
    let depth = 0;
    let end = start;
    for (let i = start; i < html.length; i += 1) {
        const c = html[i];
        if (c === '{') depth += 1;
        else if (c === '}') {
            depth -= 1;
            if (depth === 0) { end = i + 1; break; }
        }
    }
    return toJson(html.slice(start, end));
}

function rankToVod(items) {
    const out = [];
    const seen = new Set();
    for (const it of (Array.isArray(items) ? items : [])) {
        const cid = channelIdOf(it?.urlScheme);
        if (!cid || seen.has(cid)) continue;
        seen.add(cid);
        const title = txt(it?.title);
        if (!title) continue;
        out.push({
            vod_id: cid,
            vod_name: title,
            vod_pic: txt(it?.imgUrl),
            vod_remarks: txt(it?.playCount),
        });
    }
    return out;
}

async function home() {
    const classes = CATEGORIES.map((c) => ({type_id: c.key, type_name: c.name}));
    let list = [];
    for (const path of ['/api/mobile/homepage/new', '/api/mobile/rank/hotSaleWeekly']) {
        try {
            list = rankToVod((await getJson(WEBAPI + path)).rankinglist);
            if (list.length) break;
        } catch (_e) { /* 换下一个榜单 */ }
    }
    return {class: classes, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    const tid = txt(body.id || '521');
    const page = num(body.page);
    const list = [];
    try {
        if (tid === '5') {
            const filt = await getJson(WEBAPI + '/api/mobile/radio/filter');
            const region = (Array.isArray(filt?.regionsRes) ? filt.regionsRes : [])[0];
            const regionId = region?.id || 407;
            const rd = await getJson(`${WEBAPI}/api/mobile/radio/channels/${regionId}`);
            let channels = rd?.data || rd?.channels || [];
            if (channels && !Array.isArray(channels)) channels = channels.data || [];
            for (const ch of (Array.isArray(channels) ? channels : []).slice(0, 30)) {
                const cid = String(ch?.id || ch?.channelId || '');
                if (!cid) continue;
                list.push({vod_id: cid, vod_name: txt(ch?.title || ch?.name), vod_pic: txt(ch?.imgUrl), vod_remarks: '直播'});
            }
        } else {
            const stores = parseStores(await getText(`${HOST}/categories/${encodeURIComponent(tid)}/`));
            const recs = stores?.CatStore?.recommend || [];
            const all = [];
            for (const rec of (Array.isArray(recs) ? recs : [])) {
                const d = rec?.data;
                if (Array.isArray(d)) all.push(...d);
                else if (d && typeof d === 'object' && Array.isArray(d.data)) all.push(...d.data);
            }
            const seen = new Set();
            for (const ch of all) {
                const link = ch?.link;
                let cid = link && typeof link === 'object' ? String(link.content || '') : '';
                if (!cid) cid = channelIdOf(ch?.urlScheme);
                if (!cid || seen.has(cid)) continue;
                seen.add(cid);
                const title = txt(ch?.title);
                if (!title) continue;
                list.push({
                    vod_id: cid,
                    vod_name: title,
                    vod_pic: txt(ch?.imgUrl).replace(/!\d+$/, ''),
                    vod_remarks: txt(ch?.playCnt || ch?.playCount),
                });
            }
            const size = 30;
            const start = (page - 1) * size;
            const sliced = list.slice(start, start + size);
            return {page, pagecount: list.length > start + size ? 999 : page, limit: size, total: 0, list: sliced};
        }
    } catch (e) {
        console.warn(`${NAME} 分类失败 ${tid}:`, e?.message || e);
    }
    return {page, pagecount: list.length >= 30 ? 999 : page, limit: 30, total: 0, list};
}

async function detailOne(channelId) {
    const cid = txt(channelId);
    if (!cid) return null;
    const [info, first] = await Promise.all([
        getJson(`${WEBAPI}/api/mobile/channels/${encodeURIComponent(cid)}`, 12000).catch(() => ({})),
        getJson(`${WEBAPI}/api/mobile/player/channels/${encodeURIComponent(cid)}/pages/1`, 12000).catch(() => ({})),
    ]);
    const ch = info?.channel || info || {};
    const title = txt(ch?.title);
    const programs = Array.isArray(first?.programs) ? first.programs : [];
    const total = Number(first?.total) || 0;
    const playParts = [];
    for (const prog of programs) {
        const pid = String(prog?.programId || prog?.program_id || '');
        if (!pid) continue;
        playParts.push(`${(txt(prog?.title) || '节目').replace(/[$#]/g, ' ')}$${cid}_${pid}`);
    }
    // 节目多于一页时补拉后续页（最多 20 页，避免超长专辑把详情拖慢）
    if (total > 30) {
        const pages = Math.min(Math.ceil(total / 30), 20);
        for (let p = 2; p <= pages; p += 1) {
            try {
                const pd = await getJson(`${WEBAPI}/api/mobile/player/channels/${encodeURIComponent(cid)}/pages/${p}`, 10000);
                for (const prog of (Array.isArray(pd?.programs) ? pd.programs : [])) {
                    const pid = String(prog?.programId || prog?.program_id || '');
                    if (!pid) continue;
                    playParts.push(`${(txt(prog?.title) || '节目').replace(/[$#]/g, ' ')}$${cid}_${pid}`);
                }
            } catch (_e) { break; }
        }
    }
    return {
        vod_id: cid,
        vod_name: title || cid,
        vod_pic: txt(ch?.cover || ch?.img),
        vod_remarks: txt(ch?.playcount || ch?.playCount),
        vod_year: txt(ch?.update_time || '').slice(0, 4),
        vod_content: txt(ch?.description || ch?.desc),
        ...(playParts.length ? {vod_play_from: NAME, vod_play_url: playParts.join('#')} : {}),
    };
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const id of ids) {
        try {
            const one = await detailOne(id);
            if (one) list.push(one);
        } catch (e) {
            console.warn(`${NAME} 详情失败 ${id}:`, e?.message || e);
        }
    }
    return {list};
}

async function play(inReq) {
    const header = {'User-Agent': UA, Referer: HOST + '/'};
    const empty = {parse: 0, url: '', header};
    const id = txt(inReq.body?.id);
    const parts = id.split('_');
    if (parts.length < 2) return empty;
    const [cid, pid] = parts;
    if (!/^\d+$/.test(cid) || !/^\d+$/.test(pid)) return empty;
    try {
        const html = await getText(`${HOST}/vchannels/${cid}/programs/${pid}`, 12000);
        const m = html.match(/"audioUrl":"(.*?)"/);
        if (!m) return empty;
        let url = m[1].replace(/\\\//g, '/');
        try { url = decodeURIComponent(url); } catch (_e) { /* 原样 */ }
        if (!/^https?:\/\//i.test(url)) return empty;
        return {parse: 0, url, header};
    } catch (e) {
        console.warn(`${NAME} 取播放地址失败 ${id}:`, e?.message || e);
        return empty;
    }
}

async function search(inReq) {
    const body = inReq.body || {};
    const wd = txt(body.wd || body.keyword);
    const page = num(body.page);
    if (!wd) return {page, pagecount: 1, limit: 20, total: 0, list: []};
    let list = [];
    for (const inc of ['channel', 'program']) {
        try {
            const url = `${SEARCH_API}/v3/search?include=${inc}&k=${encodeURIComponent(wd)}&page=${page}&pagesize=20`;
            const j = await getJson(url, 10000);
            const docs = j?.data?.data?.docs || [];
            const seen = new Set();
            for (const doc of docs) {
                const parent = String(doc?.parent_id || '');
                const cid = parent || String(doc?.id || '');
                if (!cid || seen.has(cid)) continue;
                seen.add(cid);
                const name = parent
                    ? txt(doc?.description || doc?.title).replace('来自专辑《', '').replace('》', '')
                    : txt(doc?.title);
                if (!name) continue;
                list.push({vod_id: cid, vod_name: name, vod_pic: txt(doc?.cover), vod_remarks: txt(doc?.playcount)});
            }
            if (list.length) break;
        } catch (_e) { /* 换 include */ }
    }
    return {page, pagecount: page + (list.length >= 20 ? 1 : 0), limit: 20, total: 0, list};
}

export default {
    meta: {key: 'qingting', name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
