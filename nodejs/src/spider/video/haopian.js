/**
 * 好片严选（haopianwang.com）
 *
 * 站点路由（静态 HTML，无需登录）：
 *   /vodshow/{type}.html                                 频道：1电影 2剧集 3综艺 4动漫 5短剧 6纪录片
 *   /vodshow/{type}/{area}/{地区}/year/{年}/by/{排序}/page/{n}.html
 *   /vodsearch.html?wd=关键词[&page=N]                    搜索
 *   /voddetail/{id}.html                                 详情：线路 tab + 选集 + JSON-LD
 *   /vodplay/{id}-{line}-{ep}.html                       播放页：iframe /Player/ec?episode=...
 *
 * 播放地址在 iframe 的 window.HP_PLAYER_CONFIG 里，优先取站点 /api_hp.php 代理的 m3u8，
 * 直链 m3u8/分片有 IP 限制。代理签名带 exp，必须 /play 时现取现用。
 *
 * 2026-12-05 注：该域名在国内部分网络会被 TLS 重置。支持在 /website/haopian/config
 * 里改站点地址或填写 HTTP/HTTPS 代理；直连恢复时无需任何配置。
 */
import req from '../../util/req.js';
import * as cheerio from 'cheerio';
import {TIMEOUT_FAST, TIMEOUT_LONG} from '../../util/timeouts.js';

const DEFAULT_BASE = 'https://haopianwang.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function normalizeBase(raw) {
    let s = cleanText(raw);
    if (!s) return DEFAULT_BASE;
    if (s.startsWith('//')) s = `https:${s}`;
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    try {
        const u = new URL(s);
        if (!['http:', 'https:'].includes(u.protocol)) return DEFAULT_BASE;
        return u.origin + String(u.pathname || '').replace(/\/+$/, '');
    } catch (_) {
        return DEFAULT_BASE;
    }
}

// 未填代理时不能盲信环境变量：Arcane 侧的 HTTPS_PROXY 常指向已失效的 63051。
// 改为在真直连和常见本地代理端口里探测一条真正能打开站点的线路，结果缓存复用。
const AUTO_PROXY_PORTS = [3066, 3067, 3065, 7890, 63051];
const PROBE_TTL = 10 * 60 * 1000;

let autoProxyCache = null;
let autoProxyTask = null;

function proxyOption(raw) {
    const s = cleanText(raw);
    if (!s) return 'auto';
    try {
        const u = new URL(s.includes('://') ? s : `http://${s}`);
        if (!['http:', 'https:'].includes(u.protocol)) return false;
        const opt = {
            protocol: u.protocol.slice(0, -1),
            host: u.hostname,
            port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
        };
        if (u.username) {
            opt.auth = {
                username: decodeURIComponent(u.username),
                password: decodeURIComponent(u.password),
            };
        }
        return opt;
    } catch (_) {
        return false;
    }
}

async function getConfig(server) {
    let cfg = {};
    try {
        cfg = (await server?.db?.getObjectDefault('/haopian', {})) || {};
    } catch (_) {}
    return {
        base: normalizeBase(cfg.url || server?.config?.haopian?.url || DEFAULT_BASE),
        proxy: proxyOption(cfg.proxy || server?.config?.haopian?.proxy || ''),
    };
}

const BASE_HEADERS = {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

/** 确认拿到的确实是站点页面，而不是代理返回的拦截页/错误页 */
function looksLikeSite(html) {
    return /好片严选|hp-card|voddetail|hp-source-tab/i.test(String(html || ''));
}

async function probeProxy(proxy, base) {
    try {
        const resp = await req.get(base + '/', {
            headers: {...BASE_HEADERS, Referer: base + '/'},
            timeout: TIMEOUT_FAST,
            proxy,
            validateStatus: () => true,
            transformResponse: [(x) => x],
        });
        return resp.status === 200 && looksLikeSite(resp.data);
    } catch (_) {
        return false;
    }
}

/**
 * 自动选线路：先真直连（显式 false 绕开环境变量里可能失效的代理），
 * 再逐个试常见本地代理端口。缓存 10 分钟，避免每次请求都探测。
 */
async function autoProxyOption(base) {
    const now = Date.now();
    if (autoProxyCache && autoProxyCache.base === base && now - autoProxyCache.at < PROBE_TTL) {
        return autoProxyCache.value;
    }
    if (autoProxyTask) return autoProxyTask;
    autoProxyTask = (async () => {
        const targets = [{label: '直连', value: false}];
        for (const port of AUTO_PROXY_PORTS) {
            targets.push({
                label: `http://127.0.0.1:${port}`,
                value: {protocol: 'http', host: '127.0.0.1', port},
            });
        }
        // 并发探全部线路，再按原优先级取第一条可用线路：
        // 串行探测最坏要等 6 × TIMEOUT_FAST，首页首屏会被线路探测拖住。
        const results = await Promise.all(targets.map(async (t, i) => ({
            i, t, ok: await probeProxy(t.value, base),
        })));
        const winner = results.filter((x) => x.ok).sort((a, b) => a.i - b.i)[0];
        if (winner) {
            console.log(`[haopian] 自动线路：${winner.t.label}`);
            return winner.t.value;
        }
        console.warn('[haopian] 自动线路探测全部失败，回退系统代理设置');
        return undefined;
    })();
    try {
        const value = await autoProxyTask;
        autoProxyCache = {base, value, at: Date.now()};
        return value;
    } finally {
        autoProxyTask = null;
    }
}

async function fetchHtml(server, pathOrUrl, extra = {}) {
    const {base, proxy} = await getConfig(server);
    const actualProxy = proxy === 'auto' ? await autoProxyOption(base) : proxy;
    try {
        const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : base + pathOrUrl;
        const resp = await req.get(url, {
            headers: {
                ...BASE_HEADERS,
                Referer: base + '/',
                ...(extra.headers || {}),
            },
            timeout: TIMEOUT_LONG,
            proxy: actualProxy,
            validateStatus: () => true,
            transformResponse: [(x) => x],
        });
        return resp.status === 200 ? String(resp.data || '') : '';
    } catch (e) {
        console.warn('[haopian] 请求失败:', pathOrUrl, e?.message || e);
        return '';
    }
}

/** 站点导航只有 6 个频道；子类 7~26 是各频道自己的筛选项，不混进 class 列表 */
const CLASSES = [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '剧集'},
    {type_id: '3', type_name: '综艺'},
    {type_id: '4', type_name: '动漫'},
    {type_id: '5', type_name: '短剧'},
    {type_id: '6', type_name: '纪录片'},
];

const SUBS = {
    1: [['动作片', '7'], ['喜剧片', '8'], ['爱情片', '9'], ['科幻片', '10'], ['恐怖惊悚', '11'], ['剧情片', '12'], ['战争犯罪', '13'], ['奇幻冒险', '14']],
    2: [['大陆剧', '15'], ['港台剧', '16'], ['日韩剧', '17'], ['欧美剧', '18'], ['海外剧', '19']],
    3: [['大陆综艺', '20'], ['港台综艺', '21'], ['日韩综艺', '22'], ['欧美综艺', '23']],
    4: [['国产动漫', '24'], ['日本动漫', '25'], ['欧美动漫', '26']],
    5: [],
    6: [],
};

const AREAS_ALL = ['大陆', '香港', '台湾', '美国', '韩国', '日本', '英国', '法国', '泰国'];
const AREAS_BY_CHANNEL = {
    1: AREAS_ALL, 2: AREAS_ALL, 3: AREAS_ALL, 6: AREAS_ALL,
    4: AREAS_ALL.filter((a) => a !== '法国'),
    5: ['大陆', '美国', '韩国', '日本', '英国', '泰国'],
};
const YEARS_ALL = ['2026', '2025', '2024', '2023', '2022', '2021', '2020'];
const YEARS_BY_CHANNEL = {
    1: YEARS_ALL, 2: YEARS_ALL, 3: YEARS_ALL, 4: YEARS_ALL, 6: YEARS_ALL,
    5: YEARS_ALL.slice(0, 7),
};

const group = (key, name, value) => ({key, name, init: '', value: [{n: '全部', v: ''}, ...value]});

/** filters 按 type_id 分组，客户端进不同频道只显示该频道自己的子类 */
const FILTERS = {};
for (const ch of CLASSES) {
    const id = ch.type_id;
    FILTERS[id] = [
        ...(SUBS[id].length ? [group('class', '子类', SUBS[id].map(([n, v]) => ({n, v})))] : []),
        group('area', '地区', AREAS_BY_CHANNEL[id].map((a) => ({n: a, v: a}))),
        group('year', '年份', YEARS_BY_CHANNEL[id].map((y) => ({n: y, v: y}))),
        {
            key: 'by', name: '排序', init: '',
            value: [{n: '最新上线', v: ''}, {n: '人气热度', v: 'hits'}, {n: '口碑评分', v: 'score'}],
        },
    ];
}

function normalizeFilters(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw)) {
        const val = Array.isArray(v) ? v[0] : v;
        if (val !== undefined && val !== null && String(val).trim()) out[k] = cleanText(val);
    }
    return out;
}

function categoryUrl(id, page, filters) {
    // 子类在站点上也是独立的 /vodshow/{id}.html，选中后用子类 id 替换频道 id
    const raw = filters.class || id || '1';
    const type = /^\d+$/.test(String(raw)) ? String(raw) : '1';
    const parts = ['', 'vodshow', type];
    if (filters.area) parts.push('area', encodeURIComponent(filters.area));
    if (filters.year) parts.push('year', encodeURIComponent(filters.year));
    if (filters.by) parts.push('by', encodeURIComponent(filters.by));
    if (page > 1) parts.push('page', String(page));
    return parts.join('/') + '.html';
}

function parsePageInfo(html) {
    const m = /当前第\s*(\d+)\s*\/\s*(\d+)\s*页/.exec(html || '');
    const total = /共\s*(\d+)\s*部影片/.exec(html || '');
    return {
        page: m ? Number(m[1]) : 1,
        pagecount: m ? Number(m[2]) : 1,
        total: total ? Number(total[1]) : 0,
    };
}

function parseCards(html, base) {
    const $ = cheerio.load(html || '');
    const out = [];
    const seen = new Set();
    $('.hp-card').each((_, el) => {
        const node = $(el);
        const a = node.find('a.hp-card-poster').first();
        const id = String(a.attr('href') || '').match(/\/voddetail\/(\d+)/)?.[1] || '';
        if (!id || seen.has(id)) return;
        seen.add(id);
        const img = node.find('img.hp-card-img').first();
        const pic = img.attr('data-fallback') || img.attr('src') || '';
        const name = cleanText(a.attr('title')) || cleanText(node.find('.hp-card-title').first().text());
        if (!name) return;
        const score = node.find('[data-hp-score-badge]').first().attr('data-hp-score-badge') || '';
        const badge = cleanText(node.find('.hp-card-badge-left').first().text());
        const sub = cleanText(node.find('.hp-card-sub').first().text());
        out.push({
            vod_id: id,
            vod_name: name,
            vod_pic: /^https?:\/\//i.test(pic) ? pic : (pic ? base + pic : ''),
            vod_remarks: [badge, score ? `豆瓣${score}` : '', sub].filter(Boolean).join(' · '),
        });
    });
    return out;
}

async function home(inReq) {
    const {base} = await getConfig(inReq.server);
    const html = await fetchHtml(inReq.server, categoryUrl('1', 1, {}));
    return {class: CLASSES, filters: FILTERS, list: parseCards(html, base)};
}

async function category(inReq) {
    const body = inReq.body || {};
    const {base} = await getConfig(inReq.server);
    const filters = normalizeFilters(body.filters);
    const page = Math.max(1, Number.parseInt(body.page, 10) || 1);
    const html = await fetchHtml(inReq.server, categoryUrl(body.id ?? body.tid ?? '1', page, filters));
    const info = parsePageInfo(html);
    const list = parseCards(html, base);
    return {page: info.page || page, pagecount: info.pagecount || 1, limit: list.length, total: info.total || list.length, list};
}

async function search(inReq) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword || '');
    const page = Math.max(1, Number.parseInt(inReq.body?.page, 10) || 1);
    if (!wd) return {page, pagecount: 1, limit: 0, total: 0, list: []};
    const {base} = await getConfig(inReq.server);
    const qs = new URLSearchParams({wd});
    if (page > 1) qs.set('page', String(page));
    const html = await fetchHtml(inReq.server, `/vodsearch.html?${qs.toString()}`);
    const info = parsePageInfo(html);
    const list = parseCards(html, base);
    return {page: info.page || page, pagecount: info.pagecount || 1, limit: list.length, total: info.total || list.length, list};
}

function readJsonLd(html) {
    const $ = cheerio.load(html || '');
    const nodes = [];
    $('script[type="application/ld+json"]').each((_, el) => {
        try {
            const o = JSON.parse($(el).html() || '');
            const arr = Array.isArray(o) ? o : (Array.isArray(o?.['@graph']) ? o['@graph'] : [o]);
            nodes.push(...arr);
        } catch (_) { /* 忽略坏 JSON */ }
    });
    return nodes.find((x) => ['Movie', 'TVSeries', 'TVMovie'].includes(x?.['@type'])) || null;
}

const joinNames = (v) => (Array.isArray(v) ? v : v ? [v] : [])
    .map((x) => (typeof x === 'string' ? x : x?.name)).filter(Boolean).join(',');

async function detail(inReq) {
    const {base} = await getConfig(inReq.server);
    const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
    const list = [];
    for (const raw of ids) {
        const id = String(raw || '').trim();
        if (!/^\d+$/.test(id)) continue;
        const html = await fetchHtml(inReq.server, `/voddetail/${id}.html`);
        if (!html) continue;
        const $ = cheerio.load(html);
        const ld = readJsonLd(html);
        const img = $('img').filter((_, el) => /data-fallback/.test(String($(el).attr('data-fallback') || ''))).first();
        const pic = img.attr('data-fallback') || ld?.image || '';
        const vod = {
            vod_id: id,
            vod_name: cleanText(ld?.name) || cleanText($('h1').first().text()) || id,
            vod_pic: /^https?:\/\//i.test(pic) ? pic : '',
            vod_content: cleanText(ld?.description) || cleanText($('.hp-summary-text').first().text()),
            vod_year: cleanText(ld?.datePublished) || '',
            vod_area: cleanText((ld?.genre || []).join(' ')),
            vod_actor: joinNames(ld?.actor),
            vod_director: joinNames(ld?.director),
            vod_remarks: cleanText(ld?.genre?.[0]) || '',
        };
        const lines = $('.hp-source-tab').map((_, el) => cleanText($(el).attr('data-line-raw-name') || $(el).text())).get();
        const groups = $('.hp-ep-group');
        const froms = [];
        const plays = [];
        groups.each((i, el) => {
            const eps = [];
            $(el).find('a.hp-ep-btn').each((_, a) => {
                const href = String($(a).attr('href') || '');
                const playId = href.match(/\/vodplay\/(\d+-\d+-\d+)\.html/)?.[1]
                    || href.match(/\/vodplay\/([^"'?]+)/)?.[1] || '';
                const name = cleanText($(a).text()) || `第${eps.length + 1}集`;
                if (playId) eps.push(`${name}$${playId}`);
            });
            if (!eps.length) return;
            froms.push(lines[i] || `线路${i + 1}`);
            plays.push(eps.join('#'));
        });
        if (froms.length) {
            vod.vod_play_from = froms.join('$$$');
            vod.vod_play_url = plays.join('$$$');
        }
        list.push(vod);
    }
    return {list};
}

async function play(inReq) {
    const {base} = await getConfig(inReq.server);
    const raw = String(inReq.body?.id || '').trim();
    if (!raw) return {parse: 0, url: '', header: {}};
    const playPath = raw.startsWith('/') ? raw : `/vodplay/${raw}.html`;
    const referer = base + '/voddetail/' + raw.split('-')[0] + '.html';
    const pageHtml = await fetchHtml(inReq.server, playPath, {headers: {Referer: referer}});
    const iframe = /<iframe[^>]*src="([^"]+)"/i.exec(pageHtml || '')?.[1] || `/Player/ec?episode=${raw}`;
    const frameUrl = /^https?:\/\//i.test(iframe) ? iframe : base + iframe;
    const html = await fetchHtml(inReq.server, frameUrl, {headers: {Referer: base + playPath}});
    const m = /window\.HP_PLAYER_CONFIG\s*=\s*(\{[\s\S]*?\});\s*<\/script>/.exec(html || '');
    if (!m) return {parse: 0, url: '', header: {}, error: '未取到播放器线路配置'};
    let cfg;
    try {
        cfg = JSON.parse(m[1]);
    } catch (e) {
        return {parse: 0, url: '', header: {}, error: '播放器配置解析失败'};
    }
    const abs = (u) => {
        const s = String(u || '').trim();
        if (!s) return '';
        if (/^https?:\/\//i.test(s)) return s;
        return base + (s.startsWith('/') ? s : '/' + s);
    };
    // 站点代理地址在本机出口 IP 上可用；直链 m3u8/分片有 IP 限制，优先用代理项。
    // hls_m3u8 会把分片也改写成 /api_hp.php?action=hls_seg，比 hls_clean（分片直连）更稳。
    const proxied = [cfg.url, ...(Array.isArray(cfg.backupUrls) ? cfg.backupUrls : [])]
        .map(abs)
        .filter((u) => /\/api_hp\.php\?/.test(u));
    const url = proxied.find((u) => /action=hls_m3u8/.test(u))
        || proxied.find((u) => /action=hls_clean/.test(u))
        || proxied[0]
        || abs(cfg.url)
        || abs(cfg.backupUrls?.[0]);
    if (!url) return {parse: 0, url: '', header: {}, error: '没有可用播放线路'};
    return {
        parse: 0,
        url,
        header: {'User-Agent': UA, Referer: base + '/'},
    };
}

/** 配置中心测试按钮：只拉一次首页 HTML，确认线路与站点页面正常 */
async function test(inReq) {
    const t0 = Date.now();
    try {
        const {base} = await getConfig(inReq.server);
        // 抓分类页而不是首页：首页只是壳，能拿到卡片才说明源真的可用。
        // 顺带把分类数/条数报回去，否则配置中心只会显示「0个分类」的绿色假成功。
        const html = await fetchHtml(inReq.server, categoryUrl('1', 1, {}));
        const ok = looksLikeSite(html);
        const count = ok ? parseCards(html, base).length : 0;
        return {
            ok,
            ms: Date.now() - t0,
            url: base,
            cls: ok ? CLASSES.length : 0,
            count,
            ...(ok ? {} : {message: '首页未返回站点内容'}),
        };
    } catch (e) {
        return {ok: false, ms: Date.now() - t0, message: String(e?.message || e)};
    }
}

export default {
    meta: {key: 'haopian', name: '好片严选', type: 3},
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
