/**
 * 悦听吧（有声小说 / 听书）
 *
 * 移植自 TVBox Python 插件「悦听吧.py」，按本项目 spider 契约重写。
 * 实测 2026-12-24 全通（proxy:false 绕开系统代理）：
 *   GET /                                          首页推荐
 *   GET /book/<tid>/<page>                         分类列表（共 N 条分页）
 *   GET /Search?type=1&name=<wd>&pageIndex=<page>  搜索
 *   GET /book/detail/<book_id>/<offset>            详情 + 章节分页（每页 200 集）
 *   GET /api/app/docs-listen/<episode_id>/play-info?v6=true  新版音频直链（直接返回 audioUrl）
 *
 * 站点已改版：旧 Python 版需要 assl/py 变量 + AES-CBC 解密 efi 路径 + 自己拼 token 签名；
 * 新版页面删掉了 assl/py，改为 play-info 接口直接下发带签名的 audioUrl（206 audio/mpeg），
 * 因此这里直接取 play-info，省去本地 AES 解密，也更稳定。
 */
import axios from 'axios';

const NAME = '悦听吧';
const SITE = 'http://www.yuetingba.cn';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {'User-Agent': UA, Referer: SITE + '/'};

const http = axios.create({
    timeout: 15000,
    proxy: false,
    headers: HEADERS,
    validateStatus: () => true,
    transformResponse: [(x) => x],
});

const CATEGORIES = [
    ['1', '玄幻'], ['4', '都市'], ['2', '历史'], ['6', '名著'],
    ['7', '女频'], ['5', '科幻'], ['3', '武侠'], ['a', '评书'], ['8', '社科'],
].map(([id, name]) => ({type_id: id, type_name: name}));

const txt = (v) => String(v == null ? '' : v).trim();
const num = (v, d = 1) => {
    const n = Number.parseInt(String(v || d), 10);
    return Number.isFinite(n) && n >= 1 ? n : d;
};
const absUrl = (u) => {
    const s = txt(u);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith('//')) return 'http:' + s;
    return SITE + (s.startsWith('/') ? '' : '/') + s;
};
const clean = (v) => {
    let s = String(v || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
    return s.replace(/[ \t\r\f\v]+/g, ' ').trim();
};
const playName = (n) => String(n || '').replace(/\$/g, '￥').replace(/#/g, '﹟');
const bookIdOf = (v) => {
    const s = txt(v);
    const m = s.match(/\/book\/detail\/([^/]+)/);
    return m ? m[1] : s;
};

async function getText(path, params) {
    const url = /^https?:\/\//i.test(path) ? path : SITE + (path.startsWith('/') ? '' : '/') + path;
    try {
        const r = await http.get(url, {params, timeout: 15000});
        return String(r.data || '');
    } catch (e) {
        console.warn(`${NAME} 请求失败 ${url}:`, e?.message || e);
        return '';
    }
}

function parseBooks(html) {
    const out = [];
    const seen = new Set();
    const blockRe = /<div[^>]+class="[^"]*section-box-list-item[^"]*"[^>]*>([\s\S]*?)(?=<div[^>]+class="[^"]*section-box-list-item|<\/section>|<div class="pagelist")/g;
    let m;
    while ((m = blockRe.exec(html))) {
        const block = m[1];
        const link = block.match(/href=["']\/book\/detail\/([^/"']+)\/\d+["']/);
        const title = block.match(/box-list-item-text-title[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/);
        if (!link || !title) continue;
        const id = link[1];
        if (seen.has(id)) continue;
        seen.add(id);
        const image = block.match(/<img[^>]+src=["']([^"']+)["']/);
        const speakers = [...block.matchAll(/<span[^>]+title=["']([^"']+)["']/g)].map((x) => clean(x[1]));
        out.push({
            vod_id: id,
            vod_name: clean(title[1]),
            vod_pic: absUrl(image ? image[1] : ''),
            vod_remarks: speakers.slice(0, 2).join(' / '),
        });
    }
    return out;
}

function parseEpisodes(html) {
    const out = [];
    const re = /<div id="item_([0-9a-f-]{36})" class="ting-list-content-item">([\s\S]*?)<\/div>\s*<\/div>/gi;
    let m;
    while ((m = re.exec(html))) {
        const titles = [...m[2].matchAll(/<a[^>]+title="([^"]+)"/g)];
        out.push({name: titles.length ? clean(titles[titles.length - 1][1]) : m[1], id: m[1]});
    }
    return out;
}

function field(html, label) {
    const m = html.match(new RegExp('text-desc-title[^>]*>\\s*' + label + '：?\\s*</span>\\s*<span[^>]*text-desc-content[^>]*>([\\s\\S]*?)</span>'));
    return m ? clean(m[1]) : '';
}

function firstText(html, pattern) {
    const m = html.match(pattern);
    return m ? clean(m[1]) : '';
}

function pageResult(page, list, html) {
    const totalM = html.match(/共\s*(\d+)\s*条/);
    const total = totalM ? Number.parseInt(totalM[1], 10) : list.length;
    const limit = 10;
    return {page, pagecount: Math.max(page, Math.ceil(total / limit)), limit, total, list};
}

async function home() {
    const list = parseBooks(await getText('/')).slice(0, 30);
    return {class: CATEGORIES, filters: {}, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    const tid = txt(body.id || '1');
    const page = num(body.page);
    const html = await getText(`/book/${encodeURIComponent(tid)}/${page}`);
    return pageResult(page, parseBooks(html), html);
}

async function search(inReq) {
    const body = inReq.body || {};
    const wd = txt(body.wd);
    const page = num(body.page);
    if (!wd) return {page, pagecount: 1, limit: 10, total: 0, list: []};
    const html = await getText('/Search', {type: '1', name: wd, pageIndex: page});
    return pageResult(page, parseBooks(html), html);
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const bookId = bookIdOf(Array.isArray(item) ? item[0] : item);
        if (!bookId) continue;
        try {
            const firstHtml = await getText(`/book/detail/${encodeURIComponent(bookId)}/0`);
            if (!firstHtml) continue;
            const title = firstText(firstHtml, /<h1[^>]*>([\s\S]*?)<\/h1>/)
                || firstText(firstHtml, /book-detail-title[^>]*>([\s\S]*?)<\/h2>/);
            if (!title) continue;
            let pic = '';
            const picM = firstHtml.match(/<div class="books-detail-img">[\s\S]*?<img[^>]+src=["']([^"']+)/);
            if (picM) pic = absUrl(picM[1]);
            const author = field(firstHtml, '作\\s*者');
            const categoryName = field(firstHtml, '分\\s*类');
            const speaker = field(firstHtml, '演\\s*播');
            const status = field(firstHtml, '状\\s*态');
            const count = field(firstHtml, '集\\s*数');
            const descM = firstHtml.match(/内容简介：<\/h4>[\s\S]*?text-desc-content[^>]*>\s*<p>([\s\S]*?)<\/p>/);
            const desc = descM ? clean(descM[1]) : '';

            const offsets = [...new Set(
                [...firstHtml.matchAll(new RegExp('/book/detail/' + bookId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/(\\d+)', 'g'))]
                    .map((x) => Number.parseInt(x[1], 10))
            )].filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
            const episodes = parseEpisodes(firstHtml);
            const seen = new Set(episodes.map((e) => e.id));
            for (const offset of offsets) {
                if (offset === 0) continue;
                const pageHtml = await getText(`/book/detail/${encodeURIComponent(bookId)}/${offset}`);
                for (const ep of parseEpisodes(pageHtml)) {
                    if (!seen.has(ep.id)) {
                        episodes.push(ep);
                        seen.add(ep.id);
                    }
                }
            }
            list.push({
                vod_id: bookId,
                vod_name: title,
                vod_pic: pic,
                type_name: categoryName,
                vod_year: '',
                vod_area: '',
                vod_remarks: [status, count ? `${count}集` : ''].filter(Boolean).join(' · '),
                vod_actor: speaker,
                vod_director: author,
                vod_content: desc,
                vod_play_from: NAME,
                vod_play_url: episodes.map((e) => `${playName(e.name)}$${e.id}`).join('#'),
            });
        } catch (e) {
            console.warn(`${NAME} 详情失败 ${bookId}:`, e?.message || e);
        }
    }
    return {list};
}

async function play(inReq) {
    const header = {'User-Agent': UA, Referer: SITE + '/'};
    const id = txt(Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id);
    if (!id) return {parse: 0, url: '', header};
    try {
        const url = `${SITE}/api/app/docs-listen/${encodeURIComponent(id)}/play-info?v6=true`;
        const r = await http.get(url, {timeout: 12000});
        const data = typeof r.data === 'string' ? JSON.parse(r.data) : (r.data || {});
        const audioUrl = txt(data.audioUrl);
        if (/^https?:\/\//i.test(audioUrl)) return {parse: 0, url: audioUrl, header};
    } catch (e) {
        console.warn(`${NAME} 播放解析失败 ${id}:`, e?.message || e);
    }
    return {parse: 0, url: '', header};
}

export default {
    meta: {key: 'yuetingba', name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
