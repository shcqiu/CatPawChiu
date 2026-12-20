/**
 * Pomo [网盘] —— 从上游包同名 key 移植（2026-12-07）
 *
 * 站点本身只有网盘分享链接，没有在线播放；播放交给 util/pan.js 解析。
 *   /home      固定七个分类（华语热门 / 家庭影院 / 动画大电影 / 冷门佳片 / TOP250 / 蓝光原盘 / 剧集）
 *   /category  GET {host}/{type_id}，第 N 页 {host}/{type_id}/page/{N}
 *   /detail    GET {host}/{id}，标题取 <title> 前段，正文里的网盘链接用正则提取
 *   /search    GET {host}/?keyword=xxx
 *
 * 列表 HTML 结构（2026-12 实测 pomo.mom）：
 *   <a href="https://pomo.mom/4339" class="block h-full flex flex-col"> … <h3 …>片名</h3> … <img src="…"> … </a>
 * 缩略图里混着 grey.gif / logo.png / lazyload 这类占位图，取第一张非占位图当封面。
 */
import req from '../../util/req.js';
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos} from '../../util/pan.js';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const HOSTS = ['https://pomo.mom'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CLASSES = [
    {type_id: 'huayurm', type_name: '华语热门'},
    {type_id: 'jiating', type_name: '家庭影院'},
    {type_id: 'donghuadadiany', type_name: '动画大电影'},
    {type_id: 'lengmenjiapian', type_name: '冷门佳片'},
    {type_id: 'paihangbang', type_name: 'TOP250'},
    {type_id: 'sort/12', type_name: '蓝光原盘'},
    {type_id: 'dianshiju', type_name: '剧集'},
];

/** 占位图 / 懒加载图，不能当封面 */
const BAD_PIC = /(grey\.gif|logo\.png|logoUrl|lazyload|blank\.gif|1x1\.|load\.gif|placeholder|banner)/i;

/** 直接从页面里抠网盘分享链接（站点没有结构化数据，全是裸链接） */
const PAN_PATTERNS = [
    /https?:\/\/pan\.quark\.cn\/s\/[a-zA-Z0-9]+(?:\?pwd=[a-zA-Z0-9]+)?/g,
    /https?:\/\/pan\.baidu\.com\/s\/[a-zA-Z0-9_-]+(?:\?pwd=[a-zA-Z0-9]+)?/g,
    /https?:\/\/drive\.uc\.cn\/s\/[a-zA-Z0-9]+(?:\?[^"'\s<]*)?/g,
    /https?:\/\/(?:www\.)?(?:123pan|123684|123865|123912|123952|123592)\.(?:com|cn)\/s\/[a-zA-Z0-9_-]+(?:\?[^"'\s<]*)?/g,
    /https?:\/\/[a-zA-Z0-9.]*123pan\.(?:com|cn)\/(?:s|ps|123pan)\/[a-zA-Z0-9_-]+(?:\?[^"'\s<]*)?/g,
    /https?:\/\/(?:www\.)?(?:aliyundrive|alipan)\.com\/s\/[a-zA-Z0-9]+/g,
    /https?:\/\/cloud\.189\.cn\/t\/[a-zA-Z0-9]+/g,
    /https?:\/\/caiyun\.139\.com\/[^"'\s<]+/g,
    /https?:\/\/(?:pan|www\.pan)\.xunlei\.com\/s\/[a-zA-Z0-9_-]+(?:\?[^"'\s<]*)?/g,
];

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 相对地址补全（站点封面常见 //cdn.xxx/… 与 /upload/…） */
const absUrl = (base, src) => {
    const s = clean(src);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith('//')) return 'https:' + s;
    return base + (s.startsWith('/') ? '' : '/') + s;
};

const headers = () => ({
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
});

/** 单域名，失败直接返回 null；主机名写死，不做测速（站点没有备用域） */
async function fetchText(url) {
    try {
        const resp = await req.get(url, {
            headers: headers(),
            timeout: TIMEOUT_NORMAL,
            validateStatus: () => true,
        });
        if (resp.status >= 400) return null;
        return typeof resp.data === 'string' ? resp.data : '';
    } catch (e) {
        return null;
    }
}

const HOST = HOSTS[0];

/** 列表页 → 条目数组 */
function parseList(html) {
    const out = [];
    const re = /<a href="https?:\/\/[^"]*?\/(\d+)" class="block h-full flex flex-col"[^>]*>[\s\S]*?<\/a>/g;
    let m;
    while ((m = re.exec(html)) !== null) {
        const block = m[0];
        const id = m[1];
        const name = clean((block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/) || [])[1] || '').replace(/<[^>]+>/g, '');
        let pic = '';
        for (const img of block.match(/<img[^>]*>/g) || []) {
            const src = (img.match(/src="([^"]+)"/) || [])[1] || '';
            if (src && !BAD_PIC.test(src)) {
                pic = src;
                break;
            }
        }
        if (!name || !id) continue;
        out.push({
            vod_id: id,
            vod_name: name,
            vod_pic: absUrl(HOST, pic),
            vod_remarks: '',
        });
    }
    return out;
}

/** 尾页页码：/type/page/N 里取最大 N */
function pageCount(html, typeId, current) {
    let max = Number(current) || 1;
    const re = new RegExp('/' + String(typeId).replace(/[/\\]/g, '\\$&') + '/page/(\\d+)', 'g');
    let m;
    while ((m = re.exec(html)) !== null) max = Math.max(max, parseInt(m[1], 10));
    return max;
}

/** 正文里的网盘链接，去重后返回 */
function panLinks(html) {
    const set = new Set();
    for (const re of PAN_PATTERNS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(html)) !== null) set.add(m[0].split('#')[0]);
    }
    return [...set];
}

/** 网盘名：给 vod_remarks 用 */
const panLabel = (url) =>
    /quark\.cn/.test(url) ? '夸克'
        : /xunlei/.test(url) ? '迅雷'
            : /baidu/.test(url) ? '百度'
                : /aliyundrive|alipan/.test(url) ? '阿里'
                    : /123pan/.test(url) ? '123网盘'
                        : /189\.cn/.test(url) ? '天翼'
                            : /139\.com/.test(url) ? '移动'
                                : /uc\.cn/.test(url) ? 'UC' : '网盘';

async function init() {
    return {};
}

async function home() {
    const filters = {};
    for (const c of CLASSES) filters[c.type_id] = [];
    return {class: CLASSES, filters};
}

async function category(inReq) {
    const typeId = String(inReq.body?.id || '').trim();
    let page = parseInt(inReq.body?.page, 10);
    if (!page || page < 1) page = 1;
    const url = `${HOST}/${typeId}` + (page > 1 ? `/page/${page}` : '');
    const html = await fetchText(url);
    if (!html) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const list = parseList(html);
    const pages = pageCount(html, typeId, page);
    const limit = list.length || 20;
    return {page, pagecount: pages, limit, total: limit * pages, list};
}

async function detail(inReq) {
    const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
    const list = [];
    let host = '';
    for (const raw of ids) {
        const id = String(raw ?? '').trim();
        if (!id) continue;
        // 上游可能直接把一条网盘链接丢进 detail
        if (/^https?:\/\//i.test(id)) {
            const r = await panDetail([id], inReq);
            if (r) {
                list.push({
                    vod_id: id,
                    vod_name: '网盘资源',
                    vod_play_from: r.froms,
                    vod_play_url: r.urls,
                    ...(Array.isArray(r.links) && r.links.length > 0 ? {vod_links: r.links} : {}),
                });
            }
            continue;
        }
        host = host || HOST;
        const html = await fetchText(`${host}/${id}`);
        if (!html) continue;
        let name = clean((html.match(/<title>([^<]*)<\/title>/) || [])[1] || '');
        name = name.split(' - ')[0].trim().replace(/^《|》$/g, '');
        if (!name) continue;
        const vod = {vod_id: id, vod_name: name};
        let pic = '';
        for (const img of html.match(/<img[^>]*>/g) || []) {
            const src = (img.match(/src="([^"]+)"/) || [])[1] || '';
            if (src && !BAD_PIC.test(src)) {
                pic = src;
                break;
            }
        }
        if (pic) vod.vod_pic = absUrl(host, pic);
        const links = panLinks(html);
        if (links.length === 0) {
            list.push(vod);
            continue;
        }
        const r = await panDetail(links, inReq);
        if (r) {
            vod.vod_play_from = r.froms;
            vod.vod_play_url = r.urls;
            vod.vod_links = Array.isArray(r.links) && r.links.length > 0
                ? r.links
                : links.map((url) => ({name: panLabel(url), url}));
            const fromCount = String(r.froms).split('$$$').filter(Boolean).length;
            vod.vod_remarks = fromCount > 1 ? `共${fromCount}个盘` : '';
        }
        list.push(vod);
    }
    return {list};
}

async function search(inReq) {
    const wd = clean(inReq.body?.wd);
    let page = parseInt(inReq.body?.page, 10);
    if (!page || page < 1) page = 1;
    if (!wd) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const html = await fetchText(`${HOST}/?keyword=${encodeURIComponent(wd)}`);
    if (!html) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const list = parseList(html);
    const limit = list.length || 20;
    return {page, pagecount: page, limit, total: limit * page, list};
}

export default {
    meta: {key: 'pomo', name: 'Pomo', type: 3},
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', panPlay);
        fastify.post('/search', search);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
