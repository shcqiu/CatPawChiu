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
import jpeg from 'jpeg-js';
import {PNG as PngJs} from 'pngjs';
import {load} from 'cheerio';
import {we} from './niuer-kit.js';
import {R0, Pe, u0, v0, x0, A0, Jn, Dn, ea, Um0} from './niuer-kit.js';
import {detail as panDetail, play as panPlay, proxy as panProxy} from '../../util/pan.js';
import {sortFolders} from '../../util/folder-sort.js';
import registerSpiderRoutes from './register.js';
import {defaultPosterHandler, defaultPosterUrl} from '../../util/poster-asset.js';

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

/**
 * 滑块拼图自动求解（站点 2026-12 起把人机验证从 pow 升级为 slider）。
 * 纯 JS 实现：jpeg-js 解背景、pngjs 解拼图块，用归一化互相关(NCC)在背景上找缺口横坐标。
 * 只在拼图块「内部实心像素」上做匹配（alpha>240 且四邻域也实心），避开边缘阴影噪声。
 * 得到 x 后构造一条先快后慢、带轻微抖动的拖动轨迹，模拟真人拖动。
 */
function solvePkSlider(challenge) {
    const dataUrl = (u) => Buffer.from(String(u || '').split(',')[1] || '', 'base64');
    const bg = jpeg.decode(dataUrl(challenge?.bg), {useTArray: true, formatAsRGBA: false});
    const piece = PngJs.sync.read(dataUrl(challenge?.piece));
    const W = bg.width, PW = piece.width, PH = piece.height;
    const bp = (x, y, c) => bg.data[(y * W + x) * 3 + c];
    const pp = (x, y, c) => piece.data[(y * PW + x) * 4 + c];
    // 拼图块内部实心像素（亮度），避开半透明边缘
    const pts = [];
    for (let y = 2; y < PH - 2; y++) {
        for (let x = 2; x < PW - 2; x++) {
            if (pp(x, y, 3) < 240 || pp(x - 2, y, 3) < 240 || pp(x + 2, y, 3) < 240
                || pp(x, y - 2, 3) < 240 || pp(x, y + 2, 3) < 240) continue;
            pts.push([x, y, (pp(x, y, 0) + pp(x, y, 1) + pp(x, y, 2)) / 3]);
        }
    }
    if (!pts.length) throw new Error('滑块拼图无有效像素');
    let best = {x: 0, s: -Infinity};
    for (let ox = 0; ox <= W - PW; ox++) {
        let sa = 0, sb = 0, sab = 0, na = 0, nb = 0;
        for (const [x, y, a] of pts) {
            const b = (bp(ox + x, y, 0) + bp(ox + x, y, 1) + bp(ox + x, y, 2)) / 3;
            sa += a * a; sb += b * b; sab += a * b; na += a; nb += b;
        }
        const n = pts.length;
        const cov = sab / n - (na / n) * (nb / n);
        const va = sa / n - (na / n) ** 2;
        const vb = sb / n - (nb / n) ** 2;
        const s = cov / (Math.sqrt(va * vb) + 1e-6);
        if (s > best.s) best = {x: ox, s};
    }
    // 拖动轨迹：先快后慢 + 轻微纵向抖动，30 步、约 1.5 秒
    const target = best.x, durationMs = 1500, trail = [];
    for (let i = 1; i <= 30; i++) {
        const p = i / 30;
        const ease = p < 0.3 ? p * 1.5 : p > 0.7 ? 0.45 + (p - 0.7) * 1.83 : 0.45 + (p - 0.3) * 0.5;
        trail.push([
            Math.round(target * Math.min(1, ease)),
            Math.round(Math.sin(i * 1.3) * 1.2),
            Math.round(durationMs * p + Math.sin(i) * 3),
        ]);
    }
    return {x: target, duration_ms: durationMs, trail};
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
    const postGate = async (body, cookie) => {
        const r2 = await we.post(gate, body, {
            timeout: 15000,
            responseType: 'text',
            transformResponse: [(x) => x],
            validateStatus: () => true,
            headers: {...baseHeaders, 'Content-Type': 'application/json', ...(cookie ? {Cookie: cookie} : {})},
        });
        const nextCookie = mergeCookie(cookie, pkCookies(r2));
        let d = {};
        try { d = JSON.parse(String(r2.data || '')); } catch { d = {}; }
        return {cookie: nextCookie, data: d};
    };
    // 验证失败后 challenge 立即过期，必须重新取题；最多试 3 次。
    let lastErr = '';
    for (let attempt = 0; attempt < 3; attempt++) {
        let r = await fetchText(gate, {
            full: true, timeout: 15000, mobile: true, referer, validateStatus: () => true,
            headers: {'Accept': 'application/json,text/plain,*/*', 'Cache-Control': 'no-cache'},
        });
        let cookie = mergeCookie('', pkCookies(r));
        let data = {};
        try { data = JSON.parse(String(r.data || '')); } catch { data = {}; }
        if (data.verified) {
            pkGate.cookie = cookie;
            pkGate.until = Date.now() + 6 * 3600 * 1000;
            return cookie;
        }
        let body = '';
        if (data.mode === 'pow' && data.challenge) {
            const sol = solvePkPow(data.challenge);
            body = JSON.stringify({
                mode: 'pow', id: data.challenge.id, sig: data.challenge.sig,
                nonce: sol.nonce, elapsed_ms: sol.elapsed_ms,
            });
        } else if (data.mode === 'slider' && data.challenge) {
            const sol = solvePkSlider(data.challenge);
            body = JSON.stringify({
                mode: 'slider', id: data.challenge.id, sig: data.challenge.sig,
                x: sol.x, duration_ms: sol.duration_ms, trail: sol.trail,
            });
        } else {
            lastErr = `未支持的验证模式: ${data.mode || 'unknown'}`;
            continue;
        }
        if (!body) continue;
        const res = await postGate(body, cookie);
        cookie = res.cookie;
        data = res.data;
        if (data.verified) {
            pkGate.cookie = cookie;
            pkGate.until = Date.now() + 6 * 3600 * 1000;
            return cookie;
        }
        lastErr = String(data.message || data.msg || '验证未通过');
    }
    throw new Error(`片库4K人机验证失败: ${lastErr}`);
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
    const fetchRows = async () => {
        const cookie = await ensurePkGate(site, detailUrl);
        const text = await fetchText(`${site}/openapi/resources/fetch.php?vod_id=${encodeURIComponent(m[1])}`, {
            timeout: 20000,
            mobile: true,
            referer: detailUrl || site + '/',
            headers: {Accept: 'text/event-stream,application/json,text/plain,*/*', Cookie: cookie},
        });
        // 站点对 fetch.php 有频率限制：命中时返回「访问过于频繁」而非资源列表。
        if (/访问过于频繁|请稍后再试|too many requests/i.test(String(text || ''))) {
            const err = new Error('片库4K资源访问过于频繁');
            err.rateLimited = true;
            throw err;
        }
        const rows = pkResourceLinks(text).filter((r) => /夸克|UC|迅雷|百度|115|123|移动|天翼|光鸭/i.test(r.platform));
        // 2026-12-24：站点一部片子常挂 100+ 条资源，且光鸭/迅雷往往排在前面；
        // 迅雷本源无解析器、光鸭非会员下大文件受 code:254 限制，若按原始顺序限量取前 8 条，
        // 默认线路会全是播不了的光鸭/迅雷。先按平台优先级排序，再限量（每家 2 条、共 8 条），
        // 保证夸克/UC/百度/115 等可播网盘优先入选并排在客户端默认第一条。
        const PK_PRIORITY = ['夸克', 'UC', '百度', '115', '123', '天翼', '移动', '阿里', '迅雷', '光鸭'];
        const pkPri = (p) => {
            const i = PK_PRIORITY.findIndex((k) => String(p || '').includes(k));
            return i < 0 ? 8 : i;
        };
        rows.sort((a, b) => pkPri(a.platform) - pkPri(b.platform));
        // 每条 open.php 要 4s 且失败即过期，解析前先限量，避免详情拖到分钟级超时。
        const perPan = new Map();
        const picked = [];
        for (const row of rows) {
            const key = clean(row.platform) || '网盘';
            const n = perPan.get(key) || 0;
            if (n >= 2) continue;
            perPan.set(key, n + 1);
            picked.push(row);
            if (picked.length >= 8) break;
        }
        const resolved = await Promise.all(picked.map(async (row) => {
            try {
                const real = await pkResolveOpen(site, row.link, cookie, detailUrl || site + '/');
                return real && isPanLink(real) ? {...row, link: real} : null;
            } catch { return null; }
        }));
        return resolved.filter(Boolean);
    };
    try {
        return await fetchRows();
    } catch (e) {
        if (e?.rateLimited) {
            // 命中限流：清掉 gate 缓存，等 3 秒后重试一次（重新验证 + 取资源）。
            pkGate.cookie = ''; pkGate.until = 0;
            await new Promise((r) => setTimeout(r, 3000));
            try { return await fetchRows(); } catch (e2) {
                console.warn('[niuer4k][pianku] 资源接口限流重试仍失败:', e2?.message || e2);
                return [];
            }
        }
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
// 剧透默认视频封面：共享内嵌照片（util/poster-asset.js），通过本源 /poster.jpg 路由下发
// 不再使用会显示成「唐三NO.1」的第三方占位图。
const JUTOU_POSTER_PATH = '/poster.jpg';
function jutouPosterUrl(inReq) {
    return defaultPosterUrl(inReq, JUTOU_POSTER_PATH);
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
    const poster = defaultPosterHandler;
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
