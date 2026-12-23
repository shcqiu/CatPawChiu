/**
 * 喜马拉雅（有声书 / 评书 / 音乐 / 相声 / 播客）
 *
 * 移植自 TVBox Python 插件「喜马拉雅 TVBox 影视仓爬虫源」，按本项目 spider 契约重写。
 * 接口（实测 2026-12-23 全通，proxy:false 绕开系统代理）：
 *   GET m.ximalaya.com/m-revision/page/category/queryCategoryAlbumsByPage
 *       ?sort=&pageSize=50&page=&categoryCode=&secondCategoryCode=   分类/子分类/排序
 *   GET mobile.ximalaya.com/mobile/others/ca/album/track/<albumId>/true/<page>/200?albumId=<albumId>
 *       专辑 tracks（含 playPathAacv164 直链）+ maxPageId 翻页
 *   GET www.ximalaya.com/revision/search?core=album&kw=&page=&rows=30&condition=relation  官方免登录搜索
 */
import axios from 'axios';

const NAME = '喜马拉雅';
const HOST = 'https://m.ximalaya.com';
const DETAIL_HOST = 'http://mobile.ximalaya.com';
const IMG = 'http://imagev2.xmcdn.com/';
const UA = 'Mozilla/5.0 (Linux; Android 10; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.120 Mobile Safari/537.36';
const HEADERS = {'User-Agent': UA, Accept: 'application/json, text/plain, */*'};

const http = axios.create({
    timeout: 12000,
    proxy: false,
    headers: HEADERS,
    validateStatus: () => true,
    transformResponse: [(x) => x],
});

const CATEGORIES = [
    {type_id: 'youshengshu', type_name: '有声书'},
    {type_id: 'ertong', type_name: '儿童'},
    {type_id: 'yinyue', type_name: '音乐'},
    {type_id: 'xiangsheng', type_name: '相声'},
    {type_id: 'yule', type_name: '娱乐'},
    {type_id: 'guangbojv', type_name: '广播剧'},
    {type_id: 'lishi', type_name: '历史'},
    {type_id: 'waiyu', type_name: '外语'},
    {type_id: 'qinggan', type_name: '情感'},
    {type_id: 'keji', type_name: '科技'},
    {type_id: 'caijing', type_name: '财经'},
    {type_id: 'jiaoyu', type_name: '教育'},
    {type_id: 'jiankang', type_name: '健康'},
    {type_id: 'qiche', type_name: '汽车'},
    {type_id: 'lvxing', type_name: '旅行'},
    {type_id: 'youxi', type_name: '游戏'},
    {type_id: 'erciyuan', type_name: '二次元'},
    {type_id: 'toutiao', type_name: '头条'},
    {type_id: 'dianying', type_name: '电影'},
    {type_id: 'dianshiju', type_name: '电视剧'},
    {type_id: '3d', type_name: '3D沉浸'},
    {type_id: 'xiuxian', type_name: '播客'},
    {type_id: 'xiangsheng2', type_name: '相声评书'},
    {type_id: 'tuokouxiu', type_name: '脱口秀'},
];

const SORT = [
    {n: '综合排序', v: '0'},
    {n: '最新上架', v: '1'},
    {n: '最多播放', v: '2'},
    {n: '最多订阅', v: '3'},
    {n: '评分最高', v: '4'},
];
const SUB = {
    youshengshu: [['小说', 'xiaoshuo'], ['文学', 'wenxue'], ['社科', 'sheke'], ['经管', 'jingguan'], ['历史', 'lishi2'], ['悬疑', 'xuanyi'], ['科幻', 'kehuan'], ['言情', 'yanqing'], ['武侠', 'wuxia'], ['都市', 'dushi']],
    ertong: [['故事', 'gushi'], ['儿歌', 'erge'], ['科普', 'kepu'], ['动画', 'donghua'], ['国学', 'guoxue'], ['英语', 'yingyu'], ['绘本', 'huiben']],
    yinyue: [['流行', 'liuxing'], ['古典', 'gudian'], ['民谣', 'minyao'], ['摇滚', 'yaogun'], ['电子', 'dianzi'], ['纯音乐', 'chunyinyue']],
    xiangsheng: [['单口相声', 'dankou'], ['对口相声', 'duikou'], ['群口相声', 'qunkou'], ['相声剧', 'xiangshengju']],
    yule: [['明星', 'mingxing'], ['八卦', 'bagua'], ['综艺', 'zongyi'], ['影视', 'yingshi']],
    guangbojv: [['现代', 'xiandai'], ['古风', 'gufeng'], ['言情', 'yanqing2'], ['悬疑', 'xuanyi2'], ['科幻', 'kehuan2']],
    lishi: [['中国史', 'zhongguo'], ['世界史', 'shijie'], ['战争', 'zhanzheng'], ['人物', 'renwu'], ['考古', 'kaogu']],
    waiyu: [['英语', 'english'], ['日语', 'japanese'], ['韩语', 'korean'], ['法语', 'french'], ['德语', 'german'], ['西班牙语', 'spanish']],
    qinggan: [['恋爱', 'lianai'], ['婚姻', 'hunyin'], ['家庭', 'jiating'], ['心理', 'xinli'], ['治愈', 'zhiyu']],
    keji: [['互联网', 'hulianwang'], ['人工智能', 'rengongzhineng'], ['编程', 'biancheng'], ['数码', 'shuma'], ['天文', 'tianwen']],
    caijing: [['股票', 'gupiao'], ['基金', 'jijin'], ['理财', 'licai'], ['创业', 'chuangye'], ['管理', 'guanli']],
    jiaoyu: [['K12', 'k12'], ['考研', 'kaoyan'], ['公考', 'gongkao'], ['外语', 'waiyu2'], ['职场', 'zhichang']],
    jiankang: [['养生', 'yangsheng'], ['中医', 'zhongyi'], ['健身', 'jianshen'], ['饮食', 'yinshi'], ['心理', 'xinli2']],
};

const txt = (v) => String(v == null ? '' : v).trim();
const num = (v, d = 1) => {
    const n = Number.parseInt(String(v || d), 10);
    return Number.isFinite(n) && n >= 1 ? n : d;
};
const toJson = (s) => {
    if (s && typeof s === 'object') return s;
    try { return JSON.parse(String(s || '')) || {}; } catch (_e) { return {}; }
};
const detailUrl = (albumId) => `${DETAIL_HOST}/mobile/others/ca/album/track/${albumId}/true/0/200?albumId=${albumId}`;
const albumIdOf = (id) => (String(id || '').match(/albumId=(\d+)/) || String(id || '').match(/(\d{6,})/) || [])[1] || '';

async function getJson(url, timeout = 12000) {
    const r = await http.get(url, {timeout});
    return toJson(r.data);
}

function buildFilters(filter) {
    const f = {};
    for (const key of Object.keys(SUB)) {
        f[key] = [
            {key: 'class', name: '子分类', value: [{n: '全部', v: ''}].concat(SUB[key].map(([n, v]) => ({n, v})))},
            {key: 'sort', name: '排序', value: SORT.slice()},
        ];
    }
    if (filter) return f;
    return f;
}

function mapAlbum(it) {
    const info = it?.albumInfo || {};
    const id = it?.id || info?.id;
    if (!id) return null;
    const vip = Number(info?.albumVipPayType) || 0;
    const remark = vip === 0 ? '免费' : (vip === 1 ? 'VIP' : (vip === 2 ? '付费' : ''));
    return {
        vod_id: detailUrl(id),
        vod_name: txt(info?.title) || '未知标题',
        vod_pic: IMG + txt(info?.cover),
        vod_remarks: remark,
    };
}

async function categoryPage(cat, page, sort, sub, timeout = 12000) {
    let url = `${HOST}/m-revision/page/category/queryCategoryAlbumsByPage?sort=${encodeURIComponent(sort || '0')}&pageSize=50&page=${page}&categoryCode=${encodeURIComponent(cat || 'youshengshu')}`;
    if (sub) url += `&secondCategoryCode=${encodeURIComponent(sub)}`;
    const j = await getJson(url, timeout);
    const d = j?.data || {};
    const list = (Array.isArray(d?.albumBriefDetailInfos) ? d.albumBriefDetailInfos : []).map(mapAlbum).filter(Boolean);
    const total = Number(d?.totalCount) || 0;
    const pc = total > 0 ? Math.max(1, Math.ceil(total / 50)) : page + (list.length >= 50 ? 1 : 0);
    return {page, pagecount: Math.max(pc, page), limit: 50, total, list};
}

function pickFilter(src) {
    const s = src && typeof src === 'object' && !Array.isArray(src) ? src : {};
    return {sort: s.sort, sub: s.class || s.category || s.secondCategoryCode};
}

async function home() {
    const [f, list] = await Promise.allSettled([
        Promise.resolve(buildFilters(true)),
        categoryPage('youshengshu', 1, '0', ''),
    ]);
    return {
        class: CATEGORIES.map((c) => ({type_id: c.type_id, type_name: c.type_name})),
        filters: f.status === 'fulfilled' ? f.value : {},
        list: list.status === 'fulfilled' ? (list.value.list || []) : [],
    };
}

async function category(inReq) {
    const body = inReq.body || {};
    const f = pickFilter(body.filters || body.ext);
    try {
        return await categoryPage(txt(body.id) || 'youshengshu', num(body.page), f.sort, f.sub);
    } catch (e) {
        console.warn(`${NAME} 分类失败:`, e?.message || e);
        return {page: num(body.page), pagecount: 1, limit: 0, total: 0, list: []};
    }
}

async function detailOne(id) {
    const albumId = albumIdOf(id);
    if (!albumId) return null;
    const first = await getJson(detailUrl(albumId), 12000);
    const tracks = first?.tracks || {};
    const data = Array.isArray(tracks?.list) ? tracks.list : [];
    const maxPage = Number(tracks?.maxPageId) || 1;
    const eps = [];
    const pushTracks = (arr) => {
        for (const t of (Array.isArray(arr) ? arr : [])) {
            const u = txt(t?.playPathAacv164);
            if (!u) continue;
            eps.push(`${(txt(t?.title) || '未知').replace(/[$#]/g, ' ')}$${u}`);
        }
    };
    pushTracks(data);
    // 详情页翻页：页码从 0 开始，page 0 已拉，续拉 1..maxPage-1（免费试听集有 playPathAacv164）
    for (let p = 1; p < Math.min(maxPage, 40); p += 1) {
        try {
            const pageUrl = detailUrl(albumId).replace('/0/', `/${p}/`);
            const pj = await getJson(pageUrl, 10000);
            pushTracks(pj?.tracks?.list);
        } catch (_e) { break; }
    }
    if (!eps.length) return null;
    const album = first?.album || {};
    return {
        vod_id: detailUrl(albumId),
        vod_name: txt(album?.title) || '未知标题',
        vod_pic: txt(album?.coverLarge || album?.cover),
        vod_content: txt(album?.intro).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
        vod_remarks: `共${eps.length}集`,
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
    const header = {'User-Agent': UA};
    const id = txt(inReq.body?.id);
    return /^https?:\/\//i.test(id)
        ? {parse: 0, url: id, header}
        : {parse: 0, url: '', header};
}

async function search(inReq) {
    const body = inReq.body || {};
    const wd = txt(body.wd || body.keyword);
    const page = num(body.page);
    if (!wd) return {page, pagecount: 1, limit: 0, total: 0, list: []};
    const url = `https://www.ximalaya.com/revision/search?core=album&kw=${encodeURIComponent(wd)}&page=${page}&rows=30&condition=relation`;
    try {
        const j = await getJson(url, 12000);
        const resp = j?.data?.result?.response || {};
        const docs = Array.isArray(resp.docs) ? resp.docs : [];
        const list = [];
        const seen = new Set();
        for (const d of docs) {
            const id = d?.id;
            if (!id || seen.has(id)) continue;
            seen.add(id);
            const cover = txt(d?.cover_path).replace(/^\/\//, 'https://');
            const remark = d?.is_paid ? 'VIP' : '免费';
            list.push({
                vod_id: detailUrl(id),
                vod_name: txt(d?.title) || '未知标题',
                vod_pic: cover,
                vod_remarks: remark,
            });
        }
        const total = Number(resp.total) || list.length;
        return {page, pagecount: Math.max(1, Math.ceil(total / 30)), limit: 30, total, list};
    } catch (e) {
        console.warn(`${NAME} 搜索失败:`, e?.message || e);
        return {page, pagecount: 1, limit: 0, total: 0, list: []};
    }
}

export default {
    meta: {key: 'ximalaya', name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
