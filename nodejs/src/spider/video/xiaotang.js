/**
 * 小唐短剧（都市 / 逆袭 / 甜宠 / 悬疑等常规短剧）
 *
 * 移植自 TVBox Python 插件「小唐短剧 v4」，按本项目 spider 契约重写。
 * 接口（实测 2026-12-23 全通，proxy:false 绕开系统代理）：
 *   GET /api/tags?page=1&limit=300                        题材分类
 *   GET /api/articles?page=&limit=24&sort=new              最新列表
 *   GET /api/tags/{slug}/articles?page=&limit=24           按题材分类
 *   GET /api/rankings/latest-bundle?period_type=week       本周热播榜
 *   GET /api/articles/{slug}                               详情（extra_data.links 选集）
 *   GET /cdn/video/xxx.m3u8  --302--> /m3c/xxx.m3u8?sign=  播放（需跟 302 拿带签名绝对地址）
 * 注：站点 /api/articles?search= 参数服务端未生效，搜索采用多页本地关键词过滤。
 */
import axios from 'axios';

const NAME = '小唐短剧';
const HOST = 'https://bikamanhuaapp.com';
const IMG = HOST + '/cdn/image';
const TID_NEW = 'new';
const TID_RANK_WEEK = 'rank_week';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const PLAY_UA = 'Mozilla/5.0 (Linux; Android 15; 2407FRK8EC Build/AP3A.240617.008; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/128.0.6613.127 Mobile Safari/537.36';
const HEADERS = {'User-Agent': UA, Referer: HOST + '/'};
const PLAY_HEADERS = {'User-Agent': PLAY_UA, Referer: HOST + '/', Accept: '*/*'};

const http = axios.create({
    timeout: 12000,
    proxy: false,
    headers: HEADERS,
    validateStatus: () => true,
    transformResponse: [(x) => x],
    maxRedirects: 0,
});
const playHttp = axios.create({
    timeout: 12000,
    proxy: false,
    headers: PLAY_HEADERS,
    validateStatus: () => true,
    transformResponse: [(x) => x],
    maxRedirects: 0,
});

const txt = (v) => String(v == null ? '' : v).trim();
const num = (v, d = 1) => {
    const n = Number.parseInt(String(v || d), 10);
    return Number.isFinite(n) && n >= 1 ? n : d;
};
const toJson = (s) => {
    if (s && typeof s === 'object') return s;
    try { return JSON.parse(String(s || '')) || {}; } catch (_e) { return {}; }
};
const picOf = (cover) => (txt(cover) ? IMG + txt(cover) : '');

async function getJson(url, timeout = 12000) {
    const r = await http.get(url, {timeout});
    return toJson(r.data);
}

function mapList(x) {
    const slug = txt(x?.slug);
    if (!slug) return null;
    const ed = x?.extra_data || {};
    let tags = '';
    try { tags = (Array.isArray(x?.tags) ? x.tags : []).map((t) => txt(t?.name)).filter(Boolean).join('/'); } catch (_e) { /* 忽略 */ }
    let remark = `${txt(ed?.cat_name) || '短剧'}·${txt(ed?.episode_count) || '?'}集·${txt(ed?.update_status) || ''}`;
    if (tags) remark += `·${tags}`;
    return {
        vod_id: slug,
        vod_name: txt(x?.title) || '未知标题',
        vod_pic: picOf(x?.cover_image),
        vod_remarks: remark,
    };
}

async function parseList(url) {
    const j = await getJson(url);
    const data = Array.isArray(j?.data) ? j.data : [];
    const list = data.map(mapList).filter(Boolean);
    const tp = Number(j?.pagination?.totalPages) || 0;
    return {list, pagecount: tp > 0 ? tp : 9999};
}

async function loadCategories() {
    try {
        const j = await getJson(`${HOST}/api/tags?page=1&limit=300`);
        const data = Array.isArray(j?.data) ? j.data : [];
        return data.filter((t) => txt(t?.slug)).map((t) => ({type_id: txt(t.slug), type_name: txt(t.name) || txt(t.slug)}));
    } catch (_e) {
        return [];
    }
}

async function home() {
    const [cats, latest] = await Promise.allSettled([
        loadCategories(),
        parseList(`${HOST}/api/articles?page=1&limit=24&sort=new`),
    ]);
    const classes = [
        {type_id: TID_NEW, type_name: '🔥 最新更新'},
        {type_id: TID_RANK_WEEK, type_name: '📊 本周热播榜'},
    ].concat(cats.status === 'fulfilled' ? cats.value : []);
    return {
        class: classes,
        list: latest.status === 'fulfilled' ? (latest.value.list || []) : [],
    };
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = num(body.page);
    const tid = txt(body.id || TID_NEW);
    try {
        if (tid === TID_RANK_WEEK) {
            const j = await getJson(`${HOST}/api/rankings/latest-bundle?period_type=week`);
            const tabs = Array.isArray(j?.tabs) ? j.tabs : [];
            const overall = tabs.find((t) => t?.kind === 'overall') || tabs[0];
            const items = Array.isArray(overall?.items) ? overall.items : [];
            const list = items.map((it) => {
                const slug = txt(it?.article_slug);
                if (!slug) return null;
                return {
                    vod_id: slug,
                    vod_name: txt(it?.article_title) || '未知标题',
                    vod_pic: picOf(it?.article_cover),
                    vod_remarks: `周榜第${txt(it?.rank) || '?'}名·${Number(it?.period_views) || 0}次播放`,
                };
            }).filter(Boolean);
            return {page, pagecount: 1, limit: Math.max(list.length, 24), total: list.length, list};
        }
        const url = tid === TID_NEW
            ? `${HOST}/api/articles?page=${page}&limit=24&sort=new`
            : `${HOST}/api/tags/${encodeURIComponent(tid)}/articles?page=${page}&limit=24`;
        const r = await parseList(url);
        return {page, pagecount: r.pagecount, limit: 24, total: 0, list: r.list};
    } catch (e) {
        console.warn(`${NAME} 分类失败 ${tid}:`, e?.message || e);
        return {page, pagecount: 1, limit: 0, total: 0, list: []};
    }
}

const epNum = (name) => {
    const m = String(name || '').match(/\d+/);
    return m ? Number.parseInt(m[0], 10) : 999999;
};

async function detailOne(slug) {
    const s = txt(slug);
    if (!s) return null;
    const d = await getJson(`${HOST}/api/articles/${encodeURIComponent(s)}`);
    const ed = d?.extra_data || {};
    const links = Array.isArray(ed?.links) ? ed.links.slice() : [];
    links.sort((a, b) => epNum(a?.name) - epNum(b?.name));
    const eps = [];
    for (let i = 0; i < links.length; i += 1) {
        const purl = txt(links[i]?.m3u8_url);
        if (!purl) continue;
        const name = (txt(links[i]?.name) || `第${i + 1}集`).replace(/[$#]/g, ' ');
        const u = /^https?:\/\//i.test(purl) ? purl : HOST + purl;
        eps.push(`${name}$${u}`);
    }
    return {
        vod_id: s,
        vod_name: txt(d?.title) || '未知标题',
        vod_pic: picOf(d?.cover_image),
        type_name: txt(ed?.cat_name) || '短剧',
        vod_year: txt(ed?.year || ed?.issue_date),
        vod_area: txt(ed?.area),
        vod_remarks: txt(ed?.update_status),
        vod_actor: txt(ed?.actor),
        vod_director: txt(ed?.director),
        vod_content: txt(d?.content || d?.excerpt) || '暂无简介',
        vod_play_from: NAME,
        vod_play_url: eps.join('#'),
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
    const id = txt(inReq.body?.id);
    const url = /^https?:\/\//i.test(id) ? id : (id ? HOST + id : '');
    if (!url) return {parse: 0, url: '', header: PLAY_HEADERS};
    // 跟随 302 拿带签名的绝对 m3u8（去掉签名会 404）
    try {
        const r = await playHttp.get(url);
        const loc = txt(r.headers?.location);
        if (r.status >= 300 && r.status < 400 && loc) {
            return {parse: 0, url: new URL(loc, url).href, header: PLAY_HEADERS, format: 'application/x-mpegURL'};
        }
        if (r.status === 200) {
            return {parse: 0, url, header: PLAY_HEADERS, format: 'application/x-mpegURL'};
        }
    } catch (_e) { /* 兜底原链 */ }
    return {parse: 0, url, header: PLAY_HEADERS, format: 'application/x-mpegURL'};
}

async function search(inReq) {
    const body = inReq.body || {};
    const wd = txt(body.wd || body.keyword).toLowerCase();
    const page = num(body.page);
    if (!wd) return {page, pagecount: 1, limit: 24, total: 0, list: []};
    // 服务端 search 参数未生效，拉前 8 页最新列表本地过滤（并发）
    const pages = [1, 2, 3, 4, 5, 6, 7, 8].map((p) => parseList(`${HOST}/api/articles?page=${p}&limit=24&sort=new`).catch(() => ({list: []})));
    const results = await Promise.all(pages);
    const list = [];
    const seen = new Set();
    for (const r of results) {
        for (const v of (r.list || [])) {
            if (seen.has(v.vod_id)) continue;
            if (v.vod_name.toLowerCase().includes(wd)) {
                seen.add(v.vod_id);
                list.push(v);
            }
        }
    }
    return {page, pagecount: 1, limit: 24, total: list.length, list: list.slice(0, 48)};
}

export default {
    meta: {key: 'xiaotang', name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
