/**
 * 牛二包 4K 网盘聚合源移植：
 *   qwmkv    七味4K
 *   pianku   片库4K
 *   jutou    剧透4K
 *
 * 快映4K / 多多4K 已于 2026-12-18 按用户要求移除。
 *
 * 只移植站点协议，网盘详情/播放/代理统一复用本项目 util/pan.js。
 * 站点地址支持 DB 覆盖：/<key>/url，未配置时用牛二当前默认值。
 */
import crypto from 'node:crypto';
import {load} from 'cheerio';
import {we} from './niuer-kit.js';
import {R0, Pe, u0, v0, x0, A0, Jn, Dn, ea, Um0} from './niuer-kit.js';
import {detail as panDetail, play as panPlay, proxy as panProxy} from '../../util/pan.js';
import {sortFolders} from '../../util/folder-sort.js';
import registerSpiderRoutes from './register.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

const clean = (v) => String(v ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const trimHost = (v) => String(v ?? '').trim().replace(/\/+$/, '');
const posInt = (v, d = 1) => Um0(v, d);
const abs = (site, href) => {
    let s = String(href ?? '').trim().replace(/&amp;/g, '&');
    if (!s) return '';
    if (s.startsWith('//')) return 'https:' + s;
    if (/^https?:\/\//i.test(s)) return s;
    return trimHost(site) + (s.startsWith('/') ? s : '/' + s);
};
const picUrl = (site, src) => {
    let s = String(src ?? '').trim().replace(/^['"]|['"]$/g, '');
    if (!s) return '';
    if (s.startsWith('//')) return 'https:' + s;
    if (/^https?:\/\//i.test(s)) return s;
    return trimHost(site) + (s.startsWith('/') ? s : '/' + s);
};
const b64e = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const b64d = (s) => {
    try {
        const raw = String(s || '');
        const txt = Buffer.from(raw, 'base64url').toString('utf8');
        return txt ? JSON.parse(txt) : null;
    } catch {
        try { return JSON.parse(Buffer.from(String(s || ''), 'base64').toString('utf8')); } catch { return null; }
    }
};
const token = (prefix, obj) => prefix + b64e(obj);
const untoken = (prefix, v) => {
    const s = String(v ?? '').trim();
    if (!s.startsWith(prefix)) return null;
    return b64d(s.slice(prefix.length));
};

async function fetchText(url, opt = {}) {
    const r = await we.get(url, {
        timeout: opt.timeout || 20000,
        signal: opt.signal,
        maxRedirects: opt.maxRedirects === undefined ? 5 : opt.maxRedirects,
        responseType: 'text',
        transformResponse: [(x) => x],
        validateStatus: opt.validateStatus || ((s) => s >= 200 && s < 400),
        headers: {
            'User-Agent': opt.mobile ? MOBILE_UA : UA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'Referer': opt.referer || (() => { try { return new URL(url).origin + '/'; } catch { return ''; } })(),
            ...(opt.headers || {}),
        },
        ...(opt.axios || {}),
    });
    if (opt.full) return r;
    let s = String(r.data ?? '').replace(/^\uFEFF/, '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) || /^"\\n/.test(s)) {
        try { const j = JSON.parse(s); if (typeof j === 'string') s = j; } catch { /* ignore */ }
    }
    return s.replace(/<\\\//g, '</');
}
async function fetchJson(url, opt = {}) {
    const s = await fetchText(url, opt);
    try { return JSON.parse(s); } catch { return {}; }
}
async function firstWorking(list, test, label) {
    const tried = [];
    for (const raw of list) {
        const url = trimHost(raw);
        if (!url || tried.includes(url)) continue;
        tried.push(url);
        try { if (await test(url)) return url; } catch (e) { /* next */ }
    }
    console.warn(`[niuer4k] ${label} 所有候选地址均不可用，沿用第一个: ${tried[0] || ''}`);
    return tried[0] || '';
}
const siteCache = new Map();
async function resolveSite(key, fallback, candidates, test, inReq) {
    if (siteCache.has(key)) return siteCache.get(key);
    const list = [];
    try {
        const saved = await inReq?.server?.db?.get?.(`/${key}/url`, '');
        if (Array.isArray(saved)) list.push(...saved); else if (saved) list.push(saved);
    } catch { /* ignore */ }
    list.push(...candidates, fallback);
    const url = trimHost(await firstWorking(list, test, key)) || trimHost(fallback);
    siteCache.set(key, url);
    return url;
}

function isPanLink(raw) {
    const s = String(raw ?? '').toLowerCase();
    return /pan\.quark\.cn|drive\.uc\.cn|fast\.uc\.cn|pan\.baidu\.com|115\.com\/s|123pan\.com|123684\.com|123865\.com|cloud\.189\.cn|yun\.139\.com|caiyun\.139\.com|pan\.xunlei\.com|guangyapan\.com|guangya\.cn/.test(s);
}
function extractUrls(text) {
    const out = [];
    for (const m of String(text ?? '').matchAll(/https?:\/\/[^\s<>"'，。；、)）\]]+/gi)) {
        const u = m[0].replace(/&amp;/g, '&').replace(/[),.;]+$/, '');
        if (isPanLink(u)) out.push(u);
    }
    return [...new Set(out)];
}
function panLinksFrom($, site) {
    const out = [];
    const push = (v) => {
        const s = String(v ?? '').trim();
        if (!s) return;
        if (/^magnet:/i.test(s)) out.push(s);
        else if (isPanLink(s)) out.push(s);
        else for (const u of extractUrls(s)) out.push(u);
    };
    $('[data-clipboard-text]').each((_, el) => push($(el).attr('data-clipboard-text')));
    $('a[href]').each((_, el) => {
        const h = String($(el).attr('href') || '');
        if (/^magnet:/i.test(h) || isPanLink(h)) push(h);
    });
    $('p, span, div').each((_, el) => {
        const t = clean($(el).text());
        if (t.length < 500 && isPanLink(t)) for (const u of extractUrls(t)) out.push(u);
    });
    return [...new Set(out)];
}
async function detailWithPan(meta, links, inReq, extra = {}) {
    const uniq = [...new Set((links || []).filter(Boolean))];
    if (!uniq.length) {
        const out = A0({...meta, content: extra.content || meta.content || '未找到网盘分享链接', ...extra});
        out.vod_play_from = '提示';
        out.vod_play_url = '未找到网盘资源';
        return out;
    }
    const r = await panDetail(uniq, inReq);
    const out = A0({
        ...meta,
        ...extra,
        vod_play_from: String(r?.froms || '').trim() || '网盘',
        vod_play_url: String(r?.urls || '').trim(),
    });
    out.vod_links = Array.isArray(r?.links) && r.links.length ? r.links : uniq;
    return out;
}
function infoField($, label) {
    let hit = '';
    $('.video-info-item, .detail-meta, .detail-info, .vod-info').each((_, row) => {
        if (hit) return;
        const el = $(row);
        const key = clean(el.find('.m-label, span, strong, dt').first().text()).replace(/[:：]$/, '');
        if (key === label) hit = clean(el.find('.m-val, a, dd').first().text() || el.text().replace(key, '').replace(/^[:：]\s*/, ''));
    });
    return hit;
}
function pageCount(html, patterns = []) {
    let n = 1;
    for (const re of patterns) {
        for (const m of String(html || '').matchAll(re)) {
            const v = Number(m[1]);
            if (Number.isFinite(v) && v > n) n = v;
        }
    }
    return n;
}
function makeApi(handlers) {
    return async (fastify) => {
        registerSpiderRoutes(fastify, handlers);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
        if (typeof handlers.poster === 'function') fastify.get('/poster.jpg', handlers.poster);
    };
}

/* -------------------- 通用 AI-MACCMS 网盘模板：快映 / 多多4K -------------------- */

const AI_MAC_PATTERNS = {
    list: [/\/page\/(\d+)/g, /page=(\d+)/gi],
};
function parseAiMacClasses($) {
    const map = new Map();
    const take = (sel) => $(sel).each((_, el) => {
        const href = String($(el).attr('href') || '');
        const m = /\/vod\/(?:type|show)\/id\/(\d+)/.exec(href);
        const name = clean($(el).attr('title') || $(el).text())
            .replace(/片库|查看全部影片/g, '').trim();
        if (m && name && !/首页|全部影片/.test(name) && !map.has(m[1])) map.set(m[1], name);
    });
    take('a[href*="/index.php/vod/type/id/"]');
    take('.library-box-first a[href*="/index.php/vod/show/id/"]');
    return [...map.entries()].map(([type_id, type_name]) => ({type_id, type_name}));
}
function parseAiMacFilters($) {
    const list = [];
    $('.library-box.scroll-box').each((_, box) => {
        const el = $(box);
        if (el.hasClass('library-box-first')) return;
        const title = clean(el.find('.library-item-first').first().text());
        if (!title) return;
        let key = /剧情|类型/.test(title) ? 'class' : /地区/.test(title) ? 'area'
            : /语言/.test(title) ? 'lang' : /时间|年份|年代/.test(title) ? 'year'
              : /字母/.test(title) ? 'letter' : /排序/.test(title) ? 'by' : '';
        if (!key) key = /时间排序|人气排序|评分排序/.test(title) ? 'by' : '';
        if (!key) return;
        const value = [];
        el.find('a.library-item').each((_, a) => {
            const name = clean($(a).text()).replace(/^全部/, '全部');
            const href = String($(a).attr('href') || '');
            const m = new RegExp(`/${key}/([^/.]+)`).exec(href) || href.match(/[?&]${key}=([^&]+)/i);
            if (name && m) value.push({n: name, v: decodeURIComponent(m[1])});
        });
        if (value.length) list.push({key, name: clean(title).replace(/全部/g, ''), value});
    });
    return list;
}
function parseAiMacList($, site) {
    const out = [];
    const seen = new Set();
    const pick = (el) => {
        const row = $(el);
        // 搜索项的 .module-item-pic a 指向 play 页，必须优先取标题/详情链接
        const titleLink = row.find('h3 a, .module-item-title a, .video-name a').first();
        const link = titleLink.length ? titleLink : row.find('a[href*="detail/id/"]').first();
        const href = String(link.attr('href') || row.attr('href') || '');
        if (!/detail\/id\/\d+/.test(href) || seen.has(href)) return;
        seen.add(href);
        const img = row.find('.module-item-pic img, img').first();
        const name = clean(row.find('.module-item-title, .video-name a').first().text() || link.attr('title') || img.attr('alt') || link.text());
        if (!name) return;
        out.push(x0({
            id: href,
            name,
            pic: picUrl(site, img.attr('data-src') || img.attr('data-original') || img.attr('src')),
            remarks: clean(row.find('.module-item-text, .video-tag-icon').first().text()),
        }));
    };
    $('.module-item').each((_, el) => pick(el));
    if (!out.length) $('.module-search-item').each((_, el) => pick(el));
    return out;
}
function aiMacDetailUrl(site, id) {
    const s = String(id ?? '').trim();
    return /^https?:\/\//i.test(s) ? s : abs(site, s);
}

function aiMacSpider({key, name, fallback, candidates = [], classes = []}) {
    const st = {site: ''};
    const ensure = async (inReq) => {
        if (!st.site) st.site = await resolveSite(key, fallback, candidates, async (u) => {
            const html = await fetchText(u + '/', {timeout: 6000});
            return html.includes('/index.php/vod/type/id/') || html.includes('module-item') || html.includes('library-box');
        }, inReq);
        return st.site;
    };
    const home = async (inReq) => {
        const site = await ensure(inReq);
        const $ = load(await fetchText(site + '/', {referer: site + '/'}));
        const parsed = parseAiMacClasses($);
        const list = parseAiMacList($, site);
        return R0(parsed.length ? parsed : classes, parseAiMacFilters($), list);
    };
    const category = async (inReq) => {
        const site = await ensure(inReq);
        const b = inReq.body || {};
        const id = String(b.id || b.tid || classes[0]?.type_id || '1');
        const page = posInt(b.page || b.pg, 1);
        const f = b.filters || b.extend || {};
        const seg = ['area', 'by', 'class', 'lang'].filter((k) => f[k]).map((k) => `/${k}/${encodeURIComponent(f[k])}`).join('');
        const url = `${site}/index.php/vod/show${seg}/id/${encodeURIComponent(id)}/page/${page}${f.year ? '/year/' + encodeURIComponent(f.year) : ''}.html`;
        const html = await fetchText(url, {referer: site + '/'});
        const $ = load(html);
        const list = parseAiMacList($, site);
        const pages = pageCount(html, AI_MAC_PATTERNS.list);
        return Pe({page, pagecount: Math.max(page, pages), limit: 72, total: 72 * Math.max(page, pages), list});
    };
    const detail = async (inReq) => {
        const site = await ensure(inReq);
        const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
        const out = [];
        for (const raw of ids.filter(Boolean)) {
            const url = aiMacDetailUrl(site, raw);
            const $ = load(await fetchText(url, {referer: site + '/'}));
            const name = clean($('.video-info-header > .page-title').first().text() || $('.page-title').first().text()) || String(raw);
            const links = [];
            $('.module-row-text [data-clipboard-text], .module-row-text a[data-clipboard-text]').each((_, el) => links.push($(el).attr('data-clipboard-text')));
            $('.module-row-info p').each((_, el) => links.push(...extractUrls($(el).text())));
            if (!links.length) links.push(...panLinksFrom($, site));
            links.reverse();
            const meta = {
                id: raw,
                name,
                pic: picUrl(site, $('.module-item-pic img').first().attr('data-src') || $('.module-item-pic img').first().attr('src')),
                area: clean($('.video-info-header a.tag-link').last().text()),
                typeName: $('.video-info-header div.tag-link a').map((_, el) => clean($(el).text())).get().join(','),
                director: infoField($, '导演'),
                actor: infoField($, '主演'),
                year: infoField($, '年代') || infoField($, '年份'),
                remarks: infoField($, '备注'),
                content: infoField($, '剧情') || clean($('.video-info-content p').first().text()),
            };
            out.push(await detailWithPan(meta, links, inReq));
        }
        return u0(out);
    };
    const search = async (inReq) => {
        const site = await ensure(inReq);
        const wd = clean(inReq.body?.wd || inReq.body?.key);
        const page = posInt(inReq.body?.page || inReq.body?.pg, 1);
        if (!wd) return Pe({page, pagecount: 1, list: []});
        const q = encodeURIComponent(wd);
        const urls = [
            `${site}/index.php/vod/search/page/${page}/wd/${q}.html`,
            `${site}/index.php/vodsearch/${q}----------${page}---.html`,
            `${site}/index.php/vod/search/wd/${q}.html`,
        ];
        let $ = null;
        for (const u of urls) {
            try {
                const hd = await fetchText(u, {timeout: 12000, referer: site + '/'});
                const doc = load(hd);
                if (doc('.module-search-item').length || doc('.module-item').length) { $ = doc; break; }
            } catch { /* next */ }
        }
        const list = $ ? parseAiMacList($, site) : [];
        return Pe({page, pagecount: list.length < 10 ? page : page + 1, list});
    };
    const play = async (inReq, out) => {
        const id = String(inReq.body?.id || '');
        if (/^https?:\/\//i.test(id)) return v0({parse: 0, url: id, header: {}});
        return panPlay(inReq, out);
    };
    return {
        meta: {key, name, type: 3},
        api: makeApi({
            init: async () => ({siteUrl: await ensure({})}),
            home, category, detail, search, play,
            proxy: async (inReq, out) => panProxy(inReq, out),
        }),
    };
}

/* ------------------------------- 七味4K ---------------------------------- */

const QW = 'qw:';
const QW_PLAY = 'qwplay:';
const QW_SITE = 'https://www.qwmkv.com';
function qwClasses($) {
    const map = new Map();
    $('a[href^="/vt/"]').each((_, el) => {
        const m = /\/vt\/(\d+)/.exec(String($(el).attr('href') || ''));
        const name = clean($(el).text());
        if (m && name && !/首页|解析|留言|网址|更多/.test(name) && !map.has(m[1])) map.set(m[1], name);
    });
    if (!map.size) [['1', '电影'], ['2', '剧集'], ['3', '综艺'], ['4', '动漫'], ['30', '短剧']].forEach(([k, v]) => map.set(k, v));
    return [...map.entries()].map(([type_id, type_name]) => ({type_id, type_name}));
}
// 从「某个分类页」的 HTML 提取该分类的筛选项（牛二 Dzt/TY/Pzt 同款）。
// 注意：七味首页没有 dl.c1~c4，筛选只出现在 /vt/{id}.html 分类页里，
// 所以 qwFilters 必须传分类页的 $，不能传首页的 $。
function qwFilters($) {
    const out = [];
    const add = (sel, key, name) => {
        const box = $(sel).first();
        if (!box.length) return;
        const value = [];
        box.find('a').each((_, a) => {
            const n = clean($(a).text());
            if (!n || n === '全部') return;
            const m = /\/ms\/\d+-([^.]*)\.html/.exec(String($(a).attr('href') || ''));
            if (!m) return;
            const idx = key === 'area' ? 0 : key === 'by' ? 1 : key === 'class' ? 2 : key === 'lang' ? 3 : key === 'year' ? 10 : -1;
            if (idx < 0) return;
            const seg = m[1].split('-');
            if (idx >= seg.length) return; // 越界保护（对齐牛二 Pzt）
            const raw = seg[idx] || '';
            if (!raw) return;
            let v = raw;
            try { v = decodeURIComponent(raw); } catch (e) { /* 保留原值 */ }
            value.push({n, v});
        });
        if (value.length) out.push({key, name: clean(box.find('dt').first().text()).replace(/[:：]/g, '') || name, value});
    };
    add('dl.c1', 'class', '类型');
    add('dl.c2', 'year', '年份');
    add('dl.c3', 'area', '地区');
    add('dl.c4', 'lang', '语言');
    if ($('div.sort').length) out.push({key: 'by', name: '排序', value: [{n: '按时间', v: 'time'}, {n: '按人气', v: 'hits'}, {n: '按评分', v: 'score'}]});
    return out;
}

// 牛二 Ozt：逐个分类抓 /vt/{id}.html 的筛选，返回 {分类id: [筛选组]}
// 首页没有筛选项，必须从分类页抓；并行抓取避免拖慢 home。
async function qwAllFilters(site, classes) {
    const filters = {};
    await Promise.all(classes.map(async (cls) => {
        try {
            const html = await fetchText(`${site}/vt/${encodeURIComponent(cls.type_id)}.html`, {referer: site + '/', timeout: 8000});
            const groups = qwFilters(load(html));
            if (groups.length) filters[cls.type_id] = groups;
        } catch (e) { /* 单个分类失败不影响其它分类 */ }
    }));
    return filters;
}
function qwList($, site) {
    const out = [];
    $('ul.content-list > li').each((_, li) => {
        const row = $(li);
        const a = row.find('.li-img a[href^="/mv/"], .li-bottom h3 a[href^="/mv/"]').first();
        const href = String(a.attr('href') || '');
        const name = clean(a.attr('title') || a.text());
        if (!href || !name) return;
        const img = row.find('.li-img img').first();
        const pic = picUrl(site, img.attr('data-src') || img.attr('src'));
        // 对齐牛二 U60：列表/搜索里的影片条目本身也是 folder，Arcane 才会先进入影片目录页而不是直接播放第一线路。
        out.push(qwFolder({
            id: token(QW, {mode: 'movie', detailUrl: abs(site, href), name, pic}),
            name, pic, remarks: clean(row.find('.bottom2').first().text()),
        }));
    });
    return out;
}
/** 对齐牛二 Yzt：只从 .pages a[href] 提取页码，避免把筛选 URL 里的年份/数字当成总页数。 */
function qwPageCount($) {
    let n = 1;
    $('.pages a[href]').each((_, a) => {
        const m = /-(\d+)(?:-+)?\.html/.exec(String($(a).attr('href') || ''));
        if (!m) return;
        const v = Number.parseInt(m[1], 10);
        if (Number.isFinite(v) && v > n) n = v;
    });
    return n;
}
function qwCategoryUrl(site, id, page, filters = {}) {
    const keys = ['area', 'by', 'class', 'lang', 'year'];
    if (!keys.some((k) => clean(filters[k]))) return `${site}/vt/${encodeURIComponent(id)}${page > 1 ? '-' + page : ''}.html`;
    const seg = Array.from({length: 11}, () => '');
    seg[0] = clean(filters.area);
    seg[1] = clean(filters.by);
    seg[2] = clean(filters.class);
    seg[3] = clean(filters.lang);
    seg[7] = page > 1 ? String(page) : '';
    seg[10] = clean(filters.year);
    return `${site}/ms/${encodeURIComponent(id)}-${seg.map((v) => v ? encodeURIComponent(v).replace(/\+/g, '%20') : '').join('-')}.html`;
}
// -------- 牛二三级目录：按网盘分组（对齐牛二 Hzt/K60/Q60/G60/Nw/IY） --------
// v1.5.21：之前七味把采集线路 + 所有网盘链接一次性平铺在一个详情页，线路一大排。
// v1.5.22：补上牛二 Do() 的 tag:'folder'（→ vod_tag:'folder'），否则 Arcane 会把网盘目录当普通影片渲染。
// v1.5.23：补齐牛二 Tzt/Izt 的 collect/magnet/new139 封面，采集线路不再误用电影海报。
// v1.5.24：列表/搜索的影片条目按牛二 U60/search 改为 folder，避免 Arcane 直接进入采集线路。
// v1.5.25：对齐牛二 Lzt/Kzt 的元信息提取（a 标签逗号拼接、剧情按选择器顺序取首个非空），使分组 token 与牛二一致；
//          对齐牛二 Yzt 的页码提取，修正分类 pagecount 被筛选项数字污染成 2027 的问题。
// 牛二是三级：L1 影片→网盘分组目录(采集线路/百度网盘/夸克网盘…)，L2 目录→线路或分享列表，
// L3 分享→真实播放地址。这里按牛二契约复刻，分组 id 用 QW token 携带 mode/provider。
const QW_COLLECT = 'collect';
const QW_MAGNET = 'magnet';
const QW_PROVIDER_NAMES = {
    quark: '夸克网盘', uc: 'UC网盘', baidu: '百度网盘', pan115: '115网盘',
    pan123: '123网盘', guangya: '光鸭网盘', thunder: '迅雷网盘', new139: '移动云盘',
    [QW_COLLECT]: '采集线路', [QW_MAGNET]: '磁力链接',
};
const QW_PROVIDER_ICONS = {
    quark: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/635815cf4dd3f01e56bcceda1ce95e28.png',
    uc: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/1c030ccc80391b88253d68ca8f7b4067.png',
    baidu: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/fae6f8959a9018f06c80a5a9d7270a85.png',
    pan115: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/9209441aeb798622bdb5fc6d080b49b0.png',
    pan123: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/95f4361b6d06d969a693ad6f88b3a491.png',
    guangya: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/ffd2352cc99bb98cac212837470541c5.png',
    thunder: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/964355c3d0183b5c8dc3674a9070369b.png',
    new139: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/d929fd4b3d41900100279f7540a27347.png',
    [QW_COLLECT]: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/b0688f2dec85cf301e450d2424a2db51.png',
    [QW_MAGNET]: 'https://xiuxiu-pro-new.meitudata.com/ai_quality/4dfb55310dcf3195ba3b569b6d0e4785.png',
};
/** URL → provider（对齐牛二 Hzt） */
function qwProviderOf(raw) {
    const s = String(raw || '').toLowerCase();
    if (s.startsWith('magnet:')) return QW_MAGNET;
    if (s.includes('pan.quark.cn')) return 'quark';
    if (s.includes('drive.uc.cn') || s.includes('fast.uc.cn')) return 'uc';
    if (s.includes('pan.baidu.com')) return 'baidu';
    if (s.includes('115.com') || s.includes('anxia.com')) return 'pan115';
    if (s.includes('123pan.com') || s.includes('123684.com') || s.includes('123865.com')) return 'pan123';
    if (s.includes('guangyapan.com') || s.includes('guangya.cn')) return 'guangya';
    if (s.includes('pan.xunlei.com')) return 'thunder';
    if (s.includes('cloud.189.cn') || s.includes('yun.139.com') || s.includes('caiyun.139.com') || s.includes('share-kd-njs.yun.139.com')) return 'new139';
    return '';
}
/** 对齐牛二 Q60：group/share payload 继承 movie 的元信息字段 */
const QW_INHERIT_KEYS = ['detailUrl', 'name', 'pic', 'year', 'content', 'actor', 'director', 'area', 'type'];
function qwInherit(base, extra) {
    const out = {...(extra || {})};
    for (const k of QW_INHERIT_KEYS) if (base?.[k] !== undefined) out[k] = base[k];
    return out;
}
/** 对齐牛二 G60：payload → vod 基础字段 */
function qwMetaFromPayload(p) {
    return {
        id: p?.detailUrl || p?.url || '',
        name: p?.name || p?.url || '',
        pic: p?.pic || '',
        year: p?.year || '',
        area: p?.area || '',
        typeName: p?.type || '',
        director: p?.director || '',
        actor: p?.actor || '',
        content: p?.content || '',
    };
}
/** 对齐牛二 Do(e={}){return x0({...e,tag:'folder'})}：Arcane 靠 vod_tag=folder 识别可进入目录 */
function qwFolder(e = {}) {
    return x0({...e, tag: 'folder'});
}

function qwCollectLines($, site) {
    const tabs = $('#url .py-tabs li');
    const groups = [];
    $('#url .bd ul.player').each((idx, ul) => {
        const name = clean(tabs.eq(idx).contents().first().text()) || `采集线路${idx + 1}`;
        const arr = [];
        $(ul).find('a[href^="/py/"]').each((_, a) => {
            const n = clean($(a).text());
            const u = abs(site, $(a).attr('href'));
            if (n && u) arr.push(Jn(n, QW_PLAY + b64e({url: u})));
        });
        if (arr.length) groups.push(Dn(`${name}线路(${arr.length})`, arr));
    });
    return groups;
}

/**
 * 从详情页抓所有资源并归类（对齐牛二 Nw → Mzt/$zt/Uzt）。
 * 返回扁平数组：[{providerId, typeName, name, link} | {providerId:'collect', sources:[...]}]
 */
function qwResources($, site) {
    const items = [];
    const collectGroups = qwCollectLines($, site);
    if (collectGroups.length) {
        items.push({providerId: QW_COLLECT, typeName: QW_PROVIDER_NAMES[QW_COLLECT], sources: collectGroups, remark: `${collectGroups.length}条线路`});
    }
    // 归一化去重键：去掉磁力 dn/追踪参数、保留 4 位提取码（对齐牛二 qzt + 项目 shareKey），
    // 否则同一个分享的「主链接」和「网盘下载按钮」会因参数微差重复出现两次。
    const dedupeKey = (s) => {
        let t = String(s || '').trim();
        const dn = t.indexOf('&dn=');
        if (dn > 0) t = t.slice(0, dn);
        t = t.replace(/([?&]pwd=)([A-Za-z0-9]{4})[^&]*/iu, '$1$2');
        t = t.replace(/[?&](?:from|share_source|stamp|ts|sign|timestamp)=[^&]*/gi, '');
        return t.replace(/[?&]+$/, '');
    };
    const seen = new Set();
    const addLink = (raw, fallbackName) => {
        const s = String(raw || '').trim().replace(/&amp;/g, '&');
        if (!s) return;
        const providerId = qwProviderOf(s);
        if (!providerId) return;
        const key = providerId + '|' + dedupeKey(s);
        if (seen.has(key)) return;
        seen.add(key);
        const name = clean(fallbackName) || QW_PROVIDER_NAMES[providerId] || providerId;
        items.push({providerId, typeName: QW_PROVIDER_NAMES[providerId] || providerId, name, link: s});
    };
    // 网盘/磁力链接：名称对齐牛二 RY —— 优先 a[title]，无 title 时取所在
    // li.down-list2 里 p.down-list3 a[title]（很多分享有「网盘下载/磁力下载」按钮，
    // 它自己没 title，真名在兄弟节点上，不能直接用按钮文本当名字）。
    $('.down-link a[data-clipboard-text], .down-link a[href], a[href^="magnet:"], a[data-clipboard-text^="magnet:"]').each((_, el) => {
        const raw = $(el).attr('data-clipboard-text') || $(el).attr('href') || '';
        const own = clean($(el).attr('title'));
        const sibling = clean($(el).parents('li.down-list2').first().find('p.down-list3 a').first().attr('title'));
        const nm = own || sibling || clean($(el).text());
        addLink(raw, nm);
    });
    // 兜底：panLinksFrom 扫文本里散落的链接
    for (const u of panLinksFrom($, site)) addLink(u, '');
    return items;
}
/**
 * L1 影片详情（对齐牛二 Czt/Rzt 的 movie 分支 + IY）：
 * 不再平铺所有线路，而是返回「网盘分组目录」list：
 *   采集线路 / 百度网盘 / 夸克网盘 / UC网盘 / … / 磁力链接
 * 每个目录是一个可点的影片条目，vod_id = QW + base64({mode:'group', provider, ...movie})。
 */
async function qwMovieDetail(id, detailUrl, name, pic, inReq, site) {
    const url = abs(site, detailUrl || id);
    const $ = load(await fetchText(url, {referer: site + '/'}));
    const firstText = (...sels) => {
        for (const sel of sels) {
            const t = clean($(sel).first().text());
            if (t) return t;
        }
        return '';
    };
    const meta = {
        id, detailUrl: url,
        name: clean($('.main-ui-meta h1').first().clone().children().remove().end().text()).replace(/\(\d{4}\)/, '') || name || id,
        pic: pic || picUrl(site, $('.main-left-1 .img img').first().attr('src')),
        year: clean($('.main-ui-meta h1 .year').first().text()).replace(/[()]/g, ''),
        // 对齐牛二 Kzt：按 .sqjj_a → .zkjj_a → .movie-introduce 顺序取第一个非空，避免取到拼接重复文本。
        content: firstText('.sqjj_a', '.zkjj_a', '.movie-introduce').replace(/\[收起部分\]|\[展开全部\]/g, ''),
    };
    $('.main-ui-meta > div').each((_, row) => {
        const k = clean($(row).find('span').first().text());
        const links = $(row).find('a').map((__, a) => clean($(a).text())).get().filter(Boolean).join(',');
        const plain = clean($(row).text().replace(k, ''));
        // 对齐牛二 Lzt：多值字段优先取 a 标签并用逗号拼接，避免 token 被 " / " 文本拉长。
        const v = links || plain;
        if (k.includes('导演')) meta.director = v;
        else if (k.includes('主演')) meta.actor = v;
        else if (k.includes('类型')) meta.type = v;
        else if (k.includes('地区')) meta.area = v;
        else if (k.includes('上映') && !meta.year) meta.year = (/(19|20)\d{2}/.exec(v) || [])[0] || '';
    });
    const resources = qwResources($, site);
    // 按 provider 分组，保持首次出现顺序（对齐牛二 IY 的 Map）
    const byProvider = new Map();
    for (const r of resources) {
        if (!byProvider.has(r.providerId)) byProvider.set(r.providerId, []);
        byProvider.get(r.providerId).push(r);
    }
    const out = [];
    for (const [provider, list] of byProvider) {
        const first = list[0] || {};
        const groupPayload = qwInherit(meta, {mode: 'group', provider});
        // 对齐牛二 IY：采集线路是普通可播影片（x0），网盘/磁力分组才是可进入目录（Do → vod_tag:'folder'）。
        const wrap = provider === QW_COLLECT ? x0 : qwFolder;
        out.push(wrap({
            id: QW + b64e(groupPayload),
            name: first.typeName || QW_PROVIDER_NAMES[provider] || provider,
            pic: QW_PROVIDER_ICONS[provider] || meta.pic,
            remarks: provider === QW_COLLECT ? (first.remark || `${list.length}条线路`) : String(list.length),
        }));
    }
    // 文件夹统一排序：网盘/磁力分组按名称自然排序（仍保留 vod_tag=folder 识别）
    return sortFolders(out); // 返回数组，由 detail/category handler 包成 {list}
}

/**
 * L2 目录详情（对齐牛二 Czt/Rzt 的 group 分支）：
 * - provider=collect：把采集线路展开成一个可播影片（vod_play_from/url）
 * - 其它网盘：返回该盘的分享列表（每个 share 是可点的影片条目）
 */
async function qwGroupDetail(payload, inReq, site) {
    const detailUrl = payload.detailUrl || '';
    const $ = load(await fetchText(abs(site, detailUrl), {referer: site + '/'}));
    const resources = qwResources($, site).filter((r) => r.providerId === payload.provider);
    const provider = payload.provider;
    if (provider === QW_COLLECT) {
        const sources = resources.find((r) => r.providerId === QW_COLLECT)?.sources || [];
        if (!sources.length) return [];
        return [A0({...qwMetaFromPayload(payload), ...ea(sources)})];
    }
    // 网盘/磁力：每个分享一条，vod_id = QW + base64({mode:'share', provider, url, name, ...movie})
    const out = [];
    for (const r of resources) {
        const sharePayload = qwInherit(payload, {mode: 'share', provider, url: r.link, name: r.name});
        out.push(x0({
            id: QW + b64e(sharePayload),
            name: r.name || r.link,
            pic: QW_PROVIDER_ICONS[provider] || payload.pic || '',
            remarks: QW_PROVIDER_NAMES[provider] || provider,
        }));
    }
    return out;
}

/** L3 分享详情（对齐牛二 Czt/Rzt 的 share 分支 + j60）：解析出真实播放地址 */
async function qwShareDetail(payload, inReq, site) {
    const url = String(payload.url || '');
    if (!url) return [];
    if (/^magnet:/i.test(url)) {
        return [A0({
            ...qwMetaFromPayload(payload),
            ...ea([Dn(QW_PROVIDER_NAMES[QW_MAGNET], [Jn(payload.name || '播放', url)])]),
        })];
    }
    const r = await panDetail([url], inReq);
    return [A0({
        ...qwMetaFromPayload(payload),
        vod_play_from: String(r?.froms || '').trim() || (QW_PROVIDER_NAMES[payload.provider] || '网盘'),
        vod_play_url: String(r?.urls || '').trim(),
    })];
}

/** 三级 detail 分发：movie → group → share，统一返回数组 */
async function qwPayloadDetail(payload, inReq, site) {
    if (!payload) return [];
    if (payload.mode === 'movie') {
        return await qwMovieDetail(QW + b64e(payload), payload.detailUrl, payload.name, payload.pic, inReq, site);
    }
    if (payload.mode === 'group') return await qwGroupDetail(payload, inReq, site);
    if (payload.mode === 'share') return await qwShareDetail(payload, inReq, site);
    return [];
}
async function qwPlayUrl(pageUrl, referer) {
    const html = await fetchText(pageUrl, {referer});
    let obj = null;
    const m = /var\s+player_\w+\s*=\s*(\{[\s\S]*?\})\s*<\/script>/i.exec(html);
    if (m) {
        try { obj = JSON.parse(m[1]); } catch { /* ignore */ }
    } else {
        const at = html.indexOf('player_');
        const eq = html.indexOf('=', at);
        const st = html.indexOf('{', eq);
        if (st >= 0) {
            let depth = 0, quote = false, esc = false;
            for (let i = st; i < html.length; i++) {
                const c = html[i];
                if (esc) { esc = false; continue; }
                if (c === '\\') { esc = true; continue; }
                if (c === '"') quote = !quote;
                if (quote) continue;
                if (c === '{') depth++;
                if (c === '}' && --depth === 0) {
                    try { obj = JSON.parse(html.slice(st, i + 1)); } catch { /* ignore */ }
                    break;
                }
            }
        }
    }
    let url = String(obj?.url || '');
    if (!url) {
        const u = /"url"\s*:\s*"((?:\\.|[^"])*)"/.exec(html);
        if (u) { try { url = JSON.parse(`"${u[1]}"`); } catch { url = u[1].replace(/\\"/g, '"'); } }
    }
    return url.replace(/\\_/g, '_');
}

const qwmkv4k = (() => {
    const st = {site: ''};
    const ensure = async (inReq) => {
        if (!st.site) st.site = await resolveSite('qwmkv', QW_SITE, [], async (u) => {
            const html = await fetchText(u + '/', {timeout: 6000});
            return (html.includes('/vt/') && html.includes('/mv/')) || html.includes('七味');
        }, inReq);
        return st.site;
    };
    const home = async (inReq) => {
        const site = await ensure(inReq);
        const $ = load(await fetchText(site + '/', {referer: site + '/'}));
        const cls = qwClasses($);
        // 牛二同款：筛选只在分类页，逐分类抓取后按 type_id 组装（首页为空）。
        // 缓存结果，避免每次 home 都重复抓 5 个页面。
        if (!st.filters || !Object.keys(st.filters).length) {
            try { st.filters = await qwAllFilters(site, cls); } catch (e) { st.filters = {}; }
        }
        return R0(cls, st.filters || {}, qwList($, site));
    };
    const category = async (inReq) => {
        const site = await ensure(inReq);
        const b = inReq.body || {};
        const id = String(b.id || b.tid || '1');
        const page = posInt(b.page || b.pg, 1);
        if (id.startsWith(QW)) {
            const payload = untoken(QW, id);
            const list = await qwPayloadDetail(payload, inReq, site);
            return Pe({page: 1, pagecount: 1, limit: list.length, total: list.length, list});
        }
        if (/^\/?mv\/\d+\.html$/.test(id) || /^https?:\/\/[^/]+\/mv\/\d+\.html$/.test(id)) {
            const list = await qwMovieDetail(token(QW, {mode: 'movie', detailUrl: abs(site, id)}), id, '', '', inReq, site);
            return Pe({page: 1, pagecount: 1, limit: list.length, total: list.length, list});
        }
        const html = await fetchText(qwCategoryUrl(site, id, page, b.filters || b.extend || {}), {referer: site + '/'});
        const $ = load(html);
        return Pe({
            page,
            pagecount: Math.max(page, qwPageCount($)),
            limit: 30,
            total: 0,
            list: qwList($, site),
        });
    };
    const detail = async (inReq) => {
        const site = await ensure(inReq);
        const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
        const out = [];
        for (const raw of ids.filter(Boolean)) {
            const payload = String(raw).startsWith(QW) ? untoken(QW, raw) : {mode: 'movie', detailUrl: abs(site, raw)};
            const items = await qwPayloadDetail(payload, inReq, site);
            if (Array.isArray(items)) out.push(...items);
        }
        return u0(out);
    };
    const search = async (inReq) => {
        const site = await ensure(inReq);
        const wd = clean(inReq.body?.wd || inReq.body?.key);
        const page = posInt(inReq.body?.page || inReq.body?.pg, 1);
        if (!wd) return Pe({page, pagecount: 1, list: []});
        let list = [];
        try {
            const data = await fetchJson(`${site}/index.php/ajax/suggest?mid=1&limit=20&wd=${encodeURIComponent(wd)}`, {referer: site + '/'});
            const rows = Array.isArray(data?.list) ? data.list : Array.isArray(data?.data) ? data.data : [];
            list = rows.map((r) => {
                const id = String(r?.id || '').trim();
                const name = clean(r?.name);
                if (!id || !name) return null;
                const pic = picUrl(site, r?.pic || '');
                // 对齐牛二 search：搜索结果同样是 folder，点进去先看影片目录页。
                return qwFolder({id: token(QW, {mode: 'movie', detailUrl: abs(site, `/mv/${id}.html`), name, pic}), name, pic, remarks: clean(r?.en)});
            }).filter(Boolean);
        } catch { /* suggest 被 Cloudflare 拦截时走下面的搜索页兜底 */ }
        if (!list.length) {
            try {
                const html = await fetchText(`${site}/vs/-------------.html?wd=${encodeURIComponent(wd)}`, {referer: site + '/'});
                list = qwList(load(html), site);
            } catch { list = []; }
        }
        return Pe({page, pagecount: 1, list});
    };
    const play = async (inReq, out) => {
        const id = String(inReq.body?.id || '');
        if (id.startsWith(QW_PLAY)) {
            const p = untoken(QW_PLAY, id);
            const url = await qwPlayUrl(p?.url || '', p?.url || QW_SITE);
            if (!url) return v0({parse: 0, url: '', header: {}});
            return v0({parse: 0, url, header: {Referer: QW_SITE + '/'}, format: /\.m3u8/i.test(url) ? 'm3u8' : undefined});
        }
        // 三级目录的 share token：客户端若直接播放分享条目，解出真实网盘链接交给 panPlay
        if (id.startsWith(QW)) {
            const p = untoken(QW, id);
            if (p?.mode === 'share' && p?.url) {
                if (/^magnet:/i.test(p.url)) return v0({parse: 0, url: p.url, header: {}});
                return panPlay({...inReq, body: {...(inReq.body || {}), id: p.url}}, out);
            }
        }
        if (/^magnet:/i.test(id)) return v0({parse: 0, url: id, header: {}});
        return panPlay(inReq, out);
    };
    return {
        meta: {key: 'qwmkv', name: '七味4K', type: 3},
        api: makeApi({
            init: async () => ({siteUrl: await ensure({})}),
            home, category, detail, search, play,
            proxy: async (inReq, out) => panProxy(inReq, out),
        }),
    };
})();

/* -------------------------------- 片库4K ---------------------------------- */

const PK = 'pk:';
const PK_SITE = 'https://4k01.pianku.online';
const PK_CLASSES = [
    {type_id: '20', type_name: '电影'},
    {type_id: '37', type_name: '剧集'},
    {type_id: '43', type_name: '动漫'},
    {type_id: '45', type_name: '综艺'},
];
function pkList($, site) {
    const out = [];
    const seen = new Set();
    const add = (href, name, pic, remarks) => {
        if (!href || !name || seen.has(href)) return;
        seen.add(href);
        out.push(x0({
            id: token(PK, {mode: 'movie', detailUrl: abs(site, href), name, pic}),
            name, pic, remarks,
        }));
    };
    $('.vod-item').each((_, el) => {
        const row = $(el);
        const a = row.find('a[href^="/voddetail/"]').first();
        const href = String(a.attr('href') || '');
        const img = row.find('.vod-pic img').first();
        add(href, clean(row.find('.vod-info .title').first().text() || a.attr('title') || a.text()),
            picUrl(site, img.attr('data-src') || img.attr('data-original') || img.attr('src')),
            clean(row.find('.remarks').first().text()));
    });
    if (!out.length) $('a[href^="/voddetail/"]').each((_, a) => add(String($(a).attr('href') || ''), clean($(a).attr('title') || $(a).text()), '', ''));
    return out;
}
function pkResourceLinks(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        const s = line.trim();
        if (!s.startsWith('data:')) continue;
        const raw = s.slice(5).trim();
        if (!raw || raw === '[DONE]') continue;
        try {
            const item = JSON.parse(raw)?.item;
            if (item && String(item.kind || '').toLowerCase() === 'pan' && item.link) {
                out.push({platform: clean(item.platform || '网盘'), title: clean(item.title), link: item.link, password: clean(item.password)});
            }
        } catch { /* ignore */ }
    }
    return out;
}
const pkGate = {cookie: '', until: 0};
function pkCookies(res) {
    const raw = res?.headers?.['set-cookie'];
    return (Array.isArray(raw) ? raw : [raw]).filter(Boolean)
        .map((x) => String(x).split(';')[0].trim()).filter(Boolean).join('; ');
}
function mergeCookie(a, b) {
    const map = new Map();
    for (const line of [a, b].filter(Boolean)) {
        for (const part of String(line).split(';')) {
            const s = part.trim();
            const i = s.indexOf('=');
            if (i > 0) map.set(s.slice(0, i), s.slice(i + 1));
        }
    }
    return [...map.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}
function solvePkPow(challenge) {
    const bits = Math.max(12, Math.min(22, Number.parseInt(challenge?.bits, 10) || 14));
    const shift = 32 - bits;
    const prefix = `${String(challenge?.salt || '')}:`;
    const started = Date.now();
    for (let nonce = 0; nonce < 5000000; nonce++) {
        const w = crypto.createHash('sha256').update(prefix + nonce, 'ascii').digest().readUInt32BE(0);
        if ((w >>> shift) === 0) return {nonce, elapsed_ms: Date.now() - started};
    }
    throw new Error('POW_TIMEOUT');
}
async function ensurePkGate(site, referer) {
    if (pkGate.cookie && Date.now() < pkGate.until) return pkGate.cookie;
    const gate = `${site}/openapi/resources/turnstile_gate.php`;
    const baseHeaders = {
        'User-Agent': MOBILE_UA,
        'Referer': referer || site + '/',
        'Accept': 'application/json,text/plain,*/*',
        'Cache-Control': 'no-cache',
    };
    let r = await fetchText(gate, {
        full: true, timeout: 15000, mobile: true, referer, validateStatus: () => true,
        headers: {'Accept': 'application/json,text/plain,*/*', 'Cache-Control': 'no-cache'},
    });
    let cookie = mergeCookie('', pkCookies(r));
    let data = {};
    try { data = JSON.parse(String(r.data || '')); } catch { data = {}; }
    if (data.mode === 'pow' && data.challenge) {
        const sol = solvePkPow(data.challenge);
        const body = JSON.stringify({
            mode: 'pow', id: data.challenge.id, sig: data.challenge.sig,
            nonce: sol.nonce, elapsed_ms: sol.elapsed_ms,
        });
        const r2 = await we.post(gate, body, {
            timeout: 15000,
            responseType: 'text',
            transformResponse: [(x) => x],
            validateStatus: () => true,
            headers: {...baseHeaders, 'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
        });
        cookie = mergeCookie(cookie, pkCookies(r2));
        try { data = JSON.parse(String(r2.data || '')); } catch { data = {}; }
    }
    if (data.verified) {
        pkGate.cookie = cookie;
        pkGate.until = Date.now() + 6 * 3600 * 1000;
        return cookie;
    }
    throw new Error('片库4K人机验证失败');
}
function pkExtractOpenUrl(text, site) {
    const s = String(text || '');
    const m = /location\.href\s*=\s*['"]([^'"]+)['"]/i.exec(s)
        || /window\.open\(\s*['"]([^'"]+)['"]/i.exec(s)
        || /https?:\/\/[^\s"'<>]+/i.exec(s);
    if (!m) return '';
    return abs(site, m[1] || m[0]);
}
async function pkResolveOpen(site, link, cookie, referer) {
    const u = /^https?:\/\//i.test(link) ? link : abs(site, link);
    if (!/\/openapi\/resources\/open\.php\?/i.test(u)) return u;
    try {
        const r = await fetchText(u, {
            full: true, timeout: 15000, mobile: true, referer, maxRedirects: 0,
            validateStatus: (s) => s >= 200 && s < 400,
            headers: {Cookie: cookie, Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'},
        });
        const loc = r.headers?.location || pkExtractOpenUrl(r.data, site);
        return loc ? abs(site, loc) : '';
    } catch {
        return '';
    }
}
async function pkResources(site, detailUrl) {
    const m = /\/voddetail\/(\d+)\.html/i.exec(String(detailUrl || '')) || /(?:^|[?&])vod_id=(\d+)/i.exec(String(detailUrl || ''));
    if (!m) return [];
    try {
        const cookie = await ensurePkGate(site, detailUrl);
        const text = await fetchText(`${site}/openapi/resources/fetch.php?vod_id=${encodeURIComponent(m[1])}`, {
            timeout: 20000,
            mobile: true,
            referer: detailUrl || site + '/',
            headers: {Accept: 'text/event-stream,application/json,text/plain,*/*', Cookie: cookie},
        });
        const rows = pkResourceLinks(text).filter((r) => /夸克|UC|迅雷|百度|115|123|移动|天翼|光鸭/i.test(r.platform));
        const out = [];
        for (const row of rows) {
            const real = await pkResolveOpen(site, row.link, cookie, detailUrl || site + '/');
            if (real && isPanLink(real)) out.push({...row, link: real});
        }
        return out;
    } catch (e) {
        console.warn('[niuer4k][pianku] 资源接口失败:', e?.message || e);
        return [];
    }
}
function htmlResourceLinks($, site) {
    const out = [];
    const add = (href, name) => {
        const s = String(href || '').trim();
        if (!/^https?:\/\//i.test(s)) return;
        out.push({platform: '', title: clean(name), link: s, password: ''});
    };
    $('.resource-sub-tab[data-target]').each((_, tab) => {
        const name = clean($(tab).text()).replace(/\(\d+\)/g, '');
        const target = clean($(tab).attr('data-target'));
        const box = target ? $('#' + target.replace(/([!"#$%&'()*+,./:;<=>?@[\\\]^`{|}~])/g, '\\$1')) : null;
        if (!box?.length) return;
        box.find('.resource-item.resource-pan[href], a.resource-pan[href]').each((__, a) => add($(a).attr('href'), clean($(a).find('.resource-note').first().text()) || $(a).attr('title')));
        if (out.length && name) out[out.length - 1].platform = name;
    });
    if (!out.length) $('.resource-item.resource-pan[href], a.resource-pan[href]').each((_, a) => add($(a).attr('href'), clean($(a).find('.resource-note').first().text()) || $(a).attr('title')));
    return out;
}
async function pkMovieDetail(id, detailUrl, name, pic, inReq, site) {
    const url = abs(site, detailUrl || id);
    const $ = load(await fetchText(url, {referer: site + '/'}));
    const title = clean($('.detail-info h1').first().text() || $('h1').first().text() || $('title').first().text() || name || id)
        .replace(/详情介绍.*$/g, '').replace(/在线观看.*$/g, '').replace(/迅雷下载.*$/g, '');
    const meta = {
        id,
        name: title,
        pic: pic || picUrl(site, $('.detail-poster img').first().attr('data-src') || $('.detail-poster img').first().attr('src') || $('.vod-pic img').first().attr('data-src') || $('.vod-pic img').first().attr('src')),
        typeName: infoField($, '类型'),
        area: infoField($, '地区'),
        year: infoField($, '年份') || (/\b((?:19|20)\d{2})\b/.exec(title) || [])[1] || '',
        remarks: clean($('.detail-title .status, .detail-info .status, .remarks').first().text()),
        director: infoField($, '导演'),
        actor: infoField($, '主演'),
        content: clean($('.detail-desc').first().text()).replace(/^剧情简介\s*/, ''),
    };
    const apiRows = await pkResources(site, url);
    const htmlRows = htmlResourceLinks($, site);
    const rows = apiRows.length ? apiRows : htmlRows;
    // 一部片子常挂 6~10 个网盘线路，全部丢给 panDetail 会拖到 60s+（客户端直接超时显示没数据）。
    // 按网盘去重，每家最多保留 2 条，总共最多 6 条，保证详情在可接受时间内返回。
    const seenUrl = new Set();
    const perPan = new Map();
    const picked = [];
    for (const r of rows) {
        let u = r.link;
        const pwd = clean(r.password);
        if (pwd && !/(?:pwd|password|passcode|提取码|访问码)\s*[=:\uFF1A]?\s*/i.test(u)) {
            u += /[?&]pwd=/i.test(u) ? '' : (u.includes('?') ? '&' : '?') + 'pwd=' + encodeURIComponent(pwd);
        }
        if (!u || seenUrl.has(u)) continue;
        const kind = /quark\.cn/i.test(u) ? 'quark'
            : /drive\.uc\.cn/i.test(u) ? 'uc'
                : /guangyapan\.com/i.test(u) ? 'guangya'
                    : /pan\.baidu\.com/i.test(u) ? 'baidu'
                        : /(?:123pan|123684|123865|123912|123592)\.(?:com|cn)/i.test(u) ? '123'
                            : /(?:alipan|aliyundrive)\.com/i.test(u) ? 'ali'
                                : /cloud\.189\.cn/i.test(u) ? 'tianyi'
                                    : /115(?:cdn)?\.com|anxia\.com/i.test(u) ? '115'
                                        : /yun\.139\.com/i.test(u) ? 'yidong' : 'other';
        const n = perPan.get(kind) || 0;
        if (n >= 2) continue;
        perPan.set(kind, n + 1);
        seenUrl.add(u);
        picked.push(u);
        if (picked.length >= 6) break;
    }
    return detailWithPan(meta, picked, inReq);
}
async function pkPayloadDetail(payload, inReq, site) {
    if (!payload) return null;
    if (payload.mode === 'movie') return pkMovieDetail(token(PK, payload), payload.detailUrl, payload.name, payload.pic, inReq, site);
    if (payload.mode === 'group') return pkMovieDetail(token(PK, payload), payload.detailUrl || payload.url, payload.name, payload.pic, inReq, site);
    if (payload.mode === 'share') {
        const r = await panDetail([payload.url].filter(Boolean), inReq);
        return A0({id: token(PK, payload), name: payload.name || payload.url, vod_play_from: r.froms || '网盘', vod_play_url: r.urls || ''});
    }
    return null;
}

const pianku4k = (() => {
    const st = {site: ''};
    const ensure = async (inReq) => {
        if (!st.site) st.site = await resolveSite('pianku', PK_SITE, ['https://4k02.pianku.online'], async (u) => {
            const html = await fetchText(u + '/', {timeout: 6000});
            return html.includes('/voddetail/') || html.includes('vod-item');
        }, inReq);
        return st.site;
    };
    const home = async (inReq) => {
        const site = await ensure(inReq);
        const $ = load(await fetchText(site + '/', {referer: site + '/'}));
        return R0(PK_CLASSES, {}, pkList($, site).slice(0, 60));
    };
    const category = async (inReq) => {
        const site = await ensure(inReq);
        const b = inReq.body || {};
        const id = String(b.id || b.tid || '20');
        const page = posInt(b.page || b.pg, 1);
        if (id.startsWith(PK)) {
            const item = await pkPayloadDetail(untoken(PK, id), inReq, site);
            const list = item ? [item] : [];
            return Pe({page: 1, pagecount: 1, limit: list.length, total: list.length, list});
        }
        const url = `${site}/vodtype/${encodeURIComponent(id)}${page > 1 ? '-' + page : ''}.html`;
        const html = await fetchText(url, {referer: site + '/'});
        const $ = load(html);
        const list = pkList($, site);
        return Pe({
            page,
            pagecount: Math.max(page, pageCount(html, [new RegExp(`/vodtype/${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+)\\.html`, 'g')])),
            limit: 30,
            total: 0,
            list,
        });
    };
    const detail = async (inReq) => {
        const site = await ensure(inReq);
        const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
        const out = [];
        for (const raw of ids.filter(Boolean)) {
            const payload = String(raw).startsWith(PK) ? untoken(PK, raw) : {mode: 'movie', detailUrl: abs(site, raw)};
            const item = await pkPayloadDetail(payload, inReq, site);
            if (item) out.push(item);
        }
        return u0(out);
    };
    const search = async (inReq) => {
        const site = await ensure(inReq);
        const wd = clean(inReq.body?.wd || inReq.body?.key);
        const page = posInt(inReq.body?.page || inReq.body?.pg, 1);
        if (!wd) return Pe({page, pagecount: 1, limit: 30, list: []});
        const html = await fetchText(`${site}/vodsearch/-------------.html?wd=${encodeURIComponent(wd)}`, {referer: site + '/'});
        const $ = load(html);
        const list = pkList($, site);
        return Pe({page, pagecount: Math.max(page, pageCount(html, [/\/vodsearch\/[^"'<>]*?-(\d+)---\.html/g])), limit: 30, total: 0, list});
    };
    const play = async (inReq, out) => {
        let id = String(inReq.body?.id || '');
        if (id.startsWith(PK)) {
            const p = untoken(PK, id);
            if (p?.url) {
                inReq.body.id = p.url;
                id = p.url;
            }
        }
        if (/^https?:\/\//i.test(id)) return v0({parse: 0, url: id, header: {Referer: st.site ? st.site + '/' : PK_SITE + '/'}});
        return panPlay(inReq, out);
    };
    return {
        meta: {key: 'pianku', name: '片库4K', type: 3},
        api: makeApi({
            init: async () => ({siteUrl: await ensure({})}),
            home, category, detail, search, play,
            proxy: async (inReq, out) => panProxy(inReq, out),
        }),
    };
})();

/* -------------------------------- 剧透4K ---------------------------------- */

const JU_SITE = 'https://1.star2.cn';
// 剧透默认视频封面（用户提供的照片，压缩后内嵌；通过本源的 /poster.jpg 路由下发）
// 不再使用会显示成「唐三NO.1」的第三方占位图。
const JUTOU_POSTER_B64 = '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';
const JUTOU_POSTER = Buffer.from(JUTOU_POSTER_B64, 'base64');
const JUTOU_POSTER_PATH = '/poster.jpg';
function jutouPosterUrl(inReq) {
    try {
        const srv = inReq?.server;
        const base = srv?.address?.().url || '';
        const prefix = srv?.prefix || '';
        if (base && prefix) return `${base}${prefix}${JUTOU_POSTER_PATH}`;
    } catch { /* ignore */ }
    return '';
}
const JU_CLASSES = [
    {type_id: 'ju', type_name: '国剧'},
    {type_id: 'zy', type_name: '综艺'},
    {type_id: 'mv', type_name: '电影'},
    {type_id: 'rh', type_name: '日韩'},
    {type_id: 'ym', type_name: '英美'},
    {type_id: 'wj', type_name: '外剧'},
    {type_id: 'dm', type_name: '动漫'},
];
function jutouList($, site, poster = '') {
    const out = [];
    $('body > div > div > main > div > ul > li').each((_, li) => {
        const row = $(li);
        const a = row.find('div.a > a').first();
        const href = String(a.attr('href') || '');
        const name = clean(a.text());
        if (!href || !name) return;
        out.push(x0({
            id: abs(site, href),
            name,
            pic: poster,
            remarks: '',
            style: {type: 'rect', ratio: 1.33},
        }));
    });
    return out;
}

const jutou4k = (() => {
    const st = {site: '', cookie: ''};
    const ensure = async (inReq) => {
        if (!st.site) {
            st.site = await resolveSite('jutou', JU_SITE, [], async (u) => {
                const html = await fetchText(u + '/', {timeout: 6000});
                return html.includes('/ju_') || html.includes('/mv_') || html.includes('国剧') || html.includes('剧透');
            }, inReq);
        }
        if (!st.cookie) {
            try {
                const r = await fetchText(st.site, {full: true, timeout: 10000, maxRedirects: 0, validateStatus: () => true});
                const cookies = r.headers?.['set-cookie'];
                st.cookie = (Array.isArray(cookies) ? cookies : [cookies]).filter(Boolean).map((c) => String(c).split(';')[0].trim()).join('; ');
            } catch { st.cookie = ''; }
        }
        return st.site;
    };
    const apiFetch = async (url, referer) => fetchText(url, {referer: referer || st.site + '/', headers: st.cookie ? {Cookie: st.cookie} : {}});
    const home = async (inReq) => { await ensure(inReq); return R0(JU_CLASSES, {}); };
    const category = async (inReq) => {
        const site = await ensure(inReq);
        const b = inReq.body || {};
        const cate = clean(b.filters?.cateId || b.id || b.tid || JU_CLASSES[0].type_id);
        const page = posInt(b.page || b.pg, 1);
        const $ = load(await apiFetch(`${site}/${encodeURIComponent(cate)}_${page}/`));
        const list = jutouList($, site, jutouPosterUrl(inReq));
        return Pe({page, pagecount: list.length < 15 ? page : page + 1, limit: 15, total: 0, list});
    };
    const detail = async (inReq) => {
        const site = await ensure(inReq);
        const poster = jutouPosterUrl(inReq);
        const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
        const out = [];
        for (const raw of ids.filter(Boolean)) {
            const url = abs(site, raw);
            const $ = load(await apiFetch(url));
            const name = clean($('body > div > div.s20erx.erx-m-bot.erx-content > main > article > h1').first().text()) || url;
            const links = [];
            $('article .dlipp-cont-bd a[href]').each((_, a) => {
                const h = String($(a).attr('href') || '');
                if (isPanLink(h)) links.push(h);
            });
            out.push(await detailWithPan({id: raw, name, pic: poster}, links, inReq));
        }
        return u0(out);
    };
    const search = async (inReq) => {
        const site = await ensure(inReq);
        const wd = clean(inReq.body?.wd || inReq.body?.key);
        const page = posInt(inReq.body?.page || inReq.body?.pg, 1);
        if (!wd) return Pe({page, pagecount: 1, list: []});
        const $ = load(await apiFetch(`${site}/search/?keyword=${encodeURIComponent(wd)}&page=${page}`));
        const list = jutouList($, site, jutouPosterUrl(inReq));
        return Pe({page, pagecount: list.length < 15 ? page : page + 1, limit: 15, total: 0, list});
    };
    const play = async (inReq, out) => panPlay(inReq, out);
    const poster = (req, res) => res
        .header('Content-Type', 'image/jpeg')
        .header('Cache-Control', 'public, max-age=86400')
        .send(JUTOU_POSTER);
    return {
        meta: {key: 'jutou', name: '剧透4K', type: 3},
        api: makeApi({
            init: async () => ({siteUrl: await ensure({})}),
            home, category, detail, search, play, poster,
            proxy: async (inReq, out) => panProxy(inReq, out),
        }),
    };
})();

export {qwmkv4k, pianku4k, jutou4k};
export default [qwmkv4k, pianku4k, jutou4k];
