/**
 * 易听书网（有声小说 / 评书 / 相声）
 *
 * 移植自 TVBox Python 插件「易听书网.py」，按本项目 spider 契约重写。
 * 实测 2026-12-24 全通（proxy:false 绕开系统代理）：
 *   GET /                                 首页推荐（.stui-vodlist li）
 *   GET /yi/<tid>-<pg>.html               分类列表
 *   GET /tingshu/<id>.html                详情 + 章节（.stui-content__playlist）
 *   GET /play/<id>-<c>-<n>.html           播放页（var now='...m4a' 音频直链）
 *   GET /search.php?searchword=<wd>&page= 搜索（站点有验证码 WAF，触发时降级为分类列表本地过滤）
 */
import axios from 'axios';

const NAME = '易听书网';
const SITE = 'https://www.yitingshu.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {
    'User-Agent': UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    Referer: SITE + '/',
};

const http = axios.create({
    timeout: 12000,
    proxy: false,
    headers: HEADERS,
    validateStatus: () => true,
    transformResponse: [(x) => x],
});

const CATEGORIES = [
    ['1', '言情'], ['2', '武侠'], ['3', '悬疑'], ['4', '历史'],
    ['5', '军事'], ['6', '评书'], ['7', '相声小品'], ['9', '商业财经'],
].map(([id, name]) => ({type_id: id, type_name: name}));

const AUDIO_RE = /\.(?:mp3|m4a|aac|ogg|m3u8)(?:[?#]|$)/i;
const txt = (v) => String(v == null ? '' : v).trim();
const num = (v, d = 1) => {
    const n = Number.parseInt(String(v || d), 10);
    return Number.isFinite(n) && n >= 1 ? n : d;
};
const absUrl = (u) => {
    const s = txt(u);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith('//')) return 'https:' + s;
    return SITE + (s.startsWith('/') ? '' : '/') + s;
};
const stripTags = (v) => txt(String(v || '').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' '));
const playName = (n) => String(n || '').replace(/\$/g, '￥').replace(/#/g, '﹟');

async function getText(path) {
    const url = /^https?:\/\//i.test(path) ? path : SITE + (path.startsWith('/') ? '' : '/') + path;
    try {
        const r = await http.get(url, {timeout: 12000});
        return String(r.data || '');
    } catch (e) {
        console.warn(`${NAME} 请求失败 ${url}:`, e?.message || e);
        return '';
    }
}

function extractAudios(html) {
    const out = [];
    const seen = new Set();
    const liRe = /<li[^>]*>([\s\S]*?)<\/li>/g;
    let li;
    while ((li = liRe.exec(html))) {
        const block = li[1];
        const hrefM = block.match(/href=["']([^"']*\/tingshu\/(\d+)\.html[^"']*)["']/);
        if (!hrefM) continue;
        const id = hrefM[2];
        if (seen.has(id)) continue;
        seen.add(id);
        const picM = block.match(/(?:data-original|src)=["']([^"']+)["']/);
        const titleM = block.match(/<h4[^>]*>[\s\S]*?<a[^>]*>([\s\S]*?)<\/a>/);
        const title = titleM
            ? stripTags(titleM[1])
            : (block.match(/class="stui-vodlist__thumb"[^>]*title=["']([^"']+)["']/)?.[1] || '');
        const authorM = block.match(/<p[^>]*class="text-muted"[^>]*>([\s\S]*?)<\/p>/);
        const remarkM = block.match(/class="pic-text[^>]*">([\s\S]*?)<\/span>/);
        out.push({
            vod_id: id,
            vod_name: title || `音频${id}`,
            vod_pic: absUrl(picM ? picM[1] : ''),
            vod_remarks: stripTags(remarkM ? remarkM[1] : '') || stripTags(authorM ? authorM[1] : ''),
        });
    }
    return out;
}

function extractPagecount(html) {
    const links = [...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g)];
    for (const [, href, text] of links) {
        const label = stripTags(text);
        if (/尾页|末页/.test(label)) {
            const m = href.match(/page[/=](\d+)/);
            if (m) return num(m[1], 1);
        }
    }
    for (const [, href] of links) {
        const m = href.match(/\/yi\/\d+-(\d+)\.html/);
        if (m) return num(m[1], 1);
    }
    return 1;
}

function isWaf(html) {
    return /系统安全验证|请输入正确的验证码|vdimgck\.php/.test(html);
}

async function home() {
    const list = extractAudios(await getText('/')).slice(0, 30);
    return {class: CATEGORIES, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    const tid = txt(body.id || '1');
    const page = num(body.page);
    const html = await getText(`/yi/${encodeURIComponent(tid)}-${page}.html`);
    const list = extractAudios(html);
    const pagecount = extractPagecount(html);
    return {
        page,
        pagecount: pagecount > 1 ? pagecount : page + 1,
        limit: 24,
        total: pagecount * 24,
        list,
    };
}

async function search(inReq) {
    const body = inReq.body || {};
    const wd = txt(body.wd);
    const page = num(body.page);
    if (!wd) return {page, pagecount: 1, limit: 24, total: 0, list: []};
    const html = await getText(`/search.php?searchword=${encodeURIComponent(wd)}&page=${page}`);
    if (html && !isWaf(html)) {
        const list = extractAudios(html);
        const pagecount = extractPagecount(html);
        return {
            page,
            pagecount: pagecount > 1 ? pagecount : page + (list.length >= 20 ? 1 : 0),
            limit: 24,
            total: pagecount * 24,
            list,
        };
    }
    // 站点 search.php 有图形验证码 WAF：降级并发拉热门分类本地关键词过滤
    const pages = await Promise.all(CATEGORIES.slice(0, 8).map((c) => getText(`/yi/${c.type_id}-1.html`)));
    const all = [];
    const seen = new Set();
    for (const p of pages) {
        for (const item of extractAudios(p)) {
            if (seen.has(item.vod_id)) continue;
            seen.add(item.vod_id);
            if (item.vod_name.includes(wd)) all.push(item);
        }
    }
    return {page: 1, pagecount: 1, limit: 24, total: all.length, list: all.slice(0, 60)};
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const id = txt(Array.isArray(item) ? item[0] : item).match(/(\d+)/)?.[1] || txt(item);
        if (!id) continue;
        try {
            const html = await getText(`/tingshu/${encodeURIComponent(id)}.html`);
            if (!html) continue;
            const title = stripTags(html.match(/<h1[^>]*class=["']title["'][^>]*>([\s\S]*?)<\/h1>/)?.[1] || '')
                || stripTags(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] || '');
            const pic = absUrl(html.match(/<div class="stui-content__thumb"[\s\S]*?<img[^>]*(?:data-original|src)=["']([^"']+)["']/)?.[1] || '');
            const author = html.match(/<p[^>]*class="data"[^>]*>([\s\S]*?)<\/p>/)?.[1] || '';
            const intro = stripTags(html.match(/<div id="desc"[^>]*>([\s\S]*?)<\/div>/)?.[1] || '')
                || stripTags(html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/i)?.[1] || '');
            const pl = html.match(/<ul class="stui-content__playlist[^"']*">([\s\S]*?)<\/ul>/);
            const parts = [];
            if (pl) {
                for (const m of pl[1].matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/g)) {
                    parts.push(`${playName(stripTags(m[2]) || `第${parts.length + 1}集`)}$${absUrl(m[1])}`);
                }
            }
            list.push({
                vod_id: id,
                vod_name: title || `音频${id}`,
                vod_pic: pic,
                vod_content: intro ? `${stripTags(author) ? '作者/主播：' + stripTags(author) + '\n' : ''}${intro}` : '',
                vod_play_from: '音频集',
                vod_play_url: parts.length ? parts.join('#') : `第1集$${SITE}/tingshu/${id}.html`,
            });
        } catch (e) {
            console.warn(`${NAME} 详情失败 ${id}:`, e?.message || e);
        }
    }
    return {list};
}

async function play(inReq) {
    const header = {'User-Agent': UA, Referer: SITE + '/'};
    const id = txt(Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id);
    if (!id || id === '#') return {parse: 0, url: '', header};
    if (AUDIO_RE.test(id) && /^https?:\/\//i.test(id)) return {parse: 0, url: id, header};

    const target = /^https?:\/\//i.test(id) ? id : absUrl(id);
    const html = await getText(target);
    if (!html) return {parse: 0, url: '', header};
    let audioUrl = '';
    for (const re of [
        /var\s+(?:now|url|src|mp3|link)\s*=\s*["']([^"']+)["']/,
        /<source[^>]+src=["']([^"']+)["']/,
        /<audio[^>]+src=["']([^"']+)["']/,
        /(https?:\/\/[^\s"'<>]+\.(?:mp3|m4a|aac|ogg|m3u8)[^\s"'<>]*)/i,
    ]) {
        const m = html.match(re);
        if (m && AUDIO_RE.test(m[1])) {
            audioUrl = absUrl(m[1]);
            break;
        }
    }
    return {parse: 0, url: /^https?:\/\//i.test(audioUrl) ? audioUrl : '', header};
}

export default {
    meta: {key: 'yitingshu', name: NAME, type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
