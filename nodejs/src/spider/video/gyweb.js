/**
 * 观影视界（gyweb）—— 网盘资源聚合搜索站
 *
 * 站点：https://gyweb.duckdns.org
 *   /            首页：最新 12 条，SSR，含标题 /r/<id> 与各网盘分享链接
 *   /search?q=xx 搜索：SSR，结果条同样带网盘分享链接
 *   /r/<id>      详情：SSR 只有元数据（简介/年份/集数），网盘链接由前端 JS 加载；
 *                      网盘链接改从「搜索结果缓存 / 首页」按 id 反查（见 linkIndex）。
 *
 * 网盘链接：夸克 pan.quark.cn / 百度 pan.baidu.com（提取码 6666）/ 光鸭 guangyapan.com。
 * 播放交给 util/pan.js 解析（与 pomo 同源），本站自身不提供在线流。
 *
 * 说明：域名走 duckdns 动态解析，配置端可改；请求失败不影响其它源。
 */
import req from '../../util/req.js';
import https from 'node:https';
import dns from 'node:dns';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {load} from 'cheerio';
import {detail as panDetail, play as panPlay, proxy as panProxy} from '../../util/pan.js';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const KEY = 'gyweb';
const DEFAULT_HOST = 'https://gyweb.duckdns.org';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const CLASSES = [
    {type_id: 'latest', type_name: '最新更新'},
];

// 详情页 /r/<id> → 网盘链接缓存：搜索/首页解析时顺手记下，detail 命中即免二次抓
const linkIndex = new Map();
const LINK_INDEX_MAX = 3000;
function remember(id, links) {
    if (!id || !links?.length) return;
    linkIndex.set(String(id), links);
    if (linkIndex.size > LINK_INDEX_MAX) {
        const oldest = linkIndex.keys().next().value;
        linkIndex.delete(oldest);
    }
}

// 手动指定的真实 IP（DB /gyweb.ip）。DNS 污染时 DoH 也拿不到、或 DoH 失败时，
// 可在配置库里塞 {"ip":"198.44.5.57"} 直接指定，域名 SNI 仍保持 gyweb.duckdns.org。
let manualIp = '';
async function loadManualIp(server) {
    try {
        const obj = await server?.db?.getObjectDefault?.('/gyweb', {});
        manualIp = String(obj?.ip || '').trim();
    } catch (e) { /* 读不到忽略 */ }
}

async function host(server) {
    try {
        const obj = await server?.db?.getObjectDefault?.('/gyweb', {});
        const h = String(obj?.url || '').trim().replace(/\/+$/, '');
        if (h) return h;
    } catch (e) { /* 读不到用默认 */ }
    return DEFAULT_HOST;
}

const headers = () => ({
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9',
});

/*
 * DNS 污染兜底（2026-12-17）
 *  duckdns 域名在系统 DNS 里被劫持成假 IP（198.20.0.x / fc00::3），
 *  node 走系统 DNS 就连不上；浏览器因为开启了「安全 DNS / DoH」能拿到真实 IP。
 *  这里用 DoH 查真实 IP 并缓存，再用自定义 lookup 把域名指到真实 IP
 *  （TLS SNI 仍是原域名，证书校验不变）。查不到 / 连不上就回退普通请求。
 */
const DOH_URLS = [
    'https://doh.pub/dns-query',
    'https://dns.alidns.com/resolve',
    'https://dns.google/resolve',
];
let realIpCache = {ip: '', at: 0};
const DOH_TTL = 10 * 60 * 1000;

async function resolveRealIp() {
    if (manualIp) return manualIp;              // 手动指定的 IP 优先
    if (realIpCache.ip && Date.now() - realIpCache.at < DOH_TTL) return realIpCache.ip;
    for (const base of DOH_URLS) {
        try {
            const url = `${base}?name=${encodeURIComponent('gyweb.duckdns.org')}&type=A`;
            const resp = await req.get(url, {headers: {accept: 'application/dns-json'}, timeout: 8000, validateStatus: () => true});
            const answers = resp.data?.Answer;
            const ip = Array.isArray(answers)
                ? answers.find((a) => Number(a.type) === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(a.data || ''))?.data
                : (answers?.type === 1 ? answers.data : '');
            if (ip && ip !== '198.20.0.6') {
                realIpCache = {ip, at: Date.now()};
                return ip;
            }
        } catch (e) { /* 换下一个 DoH */ }
    }
    return '';
}

function agentForIp(ip) {
    return new https.Agent({
        lookup: (host, opts, cb) => {
            if (typeof opts === 'function') { cb = opts; opts = {}; }
            if (host === 'gyweb.duckdns.org') {
                return opts && opts.all ? cb(null, [{address: ip, family: 4}]) : cb(null, ip, 4);
            }
            return dns.lookup(host, opts, cb);
        },
        keepAlive: true,
    });
}

/*
 * 代理通道（2026-12-17 实测有效方案）
 *  该域名系统 DNS 被污染、直连真实 IP 也 ECONNRESET；唯一能通的是走本机
 *  Karing 的 mixed 代理端口（实测 3066）。浏览器能开正是因为它走了这条通道。
 *  代理地址从 DB /gyweb.proxy 读，留空则自动探测本机常见端口。
 */
const PROXY_CANDIDATES = ['http://127.0.0.1:3066', 'http://127.0.0.1:3067', 'http://127.0.0.1:7890', 'http://127.0.0.1:10809'];
let proxyUrl = '';          // 空 = 未加载；'none' = 明确不用代理
let proxyDeadUntil = 0;     // 探测失败后短暂冷却，避免每次请求都全端口试一遍

async function loadProxy(server) {
    try {
        const obj = await server?.db?.getObjectDefault?.('/gyweb', {});
        proxyUrl = obj?.proxy != null ? String(obj.proxy).trim() : '';
    } catch (e) { /* 忽略 */ }
}

async function requestViaProxy(url) {
    const candidates = proxyUrl && proxyUrl !== 'none' ? [proxyUrl] : PROXY_CANDIDATES;
    for (const pu of candidates) {
        try {
            const agent = new HttpsProxyAgent(pu);
            const resp = await req.get(url, {
                headers: headers(), timeout: TIMEOUT_NORMAL, validateStatus: () => true,
                httpsAgent: agent, proxy: false,
            });
            if (resp.status >= 200 && resp.status < 400) {
                proxyUrl = pu;   // 记住可用的那个，下次优先
                return typeof resp.data === 'string' ? resp.data : '';
            }
        } catch (e) { /* 换下一个端口 */ }
    }
    proxyDeadUntil = Date.now() + 30 * 1000;
    return '';
}

async function fetchText(url, server) {
    if (!manualIp && server) { await loadManualIp(server); await loadProxy(server); }
    // 1) 代理通道优先（用户环境里唯一实测能通的路径）
    if (proxyUrl !== 'none' && Date.now() >= proxyDeadUntil) {
        const viaProxy = await requestViaProxy(url);
        if (viaProxy) return viaProxy;
    }
    // 2) 普通直连（DNS 正常的机器上这条最快）
    try {
        const resp = await req.get(url, {headers: headers(), timeout: TIMEOUT_NORMAL, validateStatus: () => true});
        if (resp.status >= 400) return null;
        const text = typeof resp.data === 'string' ? resp.data : '';
        if (text && !/ERR_CONNECTION|访问此页面|just a moment/i.test(text)) return text;
    } catch (e) { /* 落到 DoH */ }
    // 3) DoH 拿真实 IP + 自定义 lookup 直连
    try {
        const ip = await resolveRealIp();
        if (!ip) return null;
        const resp = await req.get(url, {
            headers: headers(), timeout: TIMEOUT_NORMAL, validateStatus: () => true,
            httpsAgent: agentForIp(ip),
        });
        if (resp.status >= 400) return null;
        return typeof resp.data === 'string' ? resp.data : '';
    } catch (e) {
        console.warn('[gyweb] fetch(DoH):', e.message);
        return null;
    }
}

// 网盘分享链接模式（含光鸭）
const PAN_RE = /https?:\/\/(?:pan\.quark\.cn\/s\/[a-zA-Z0-9]+|pan\.baidu\.com\/s\/[a-zA-Z0-9_-]+|(?:www\.)?guangyapan\.com\/s\/[0-9_a-zA-Z-]+)[^"'\s<]*/g;

function panLinks(text) {
    const set = new Set();
    let m;
    PAN_RE.lastIndex = 0;
    while ((m = PAN_RE.exec(text || '')) !== null) {
        set.add(m[0].replace(/&amp;/g, '&'));
    }
    return [...set];
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * 解析 SSR 列表页。页面里每条结果的模式：
 *   <a href="/r/15">片名</a> … N 个网盘 … <a href="/r/15">详情 / 全部网盘 →</a>
 * 用 cheerio 遍历 /r/<id> 链接，按 id 聚合周围的网盘链接。
 */
function parseList(html, base) {
    const $ = load(html);
    const out = [];
    const seen = new Set();
    $('a[href]').each((_, a) => {
        const href = String($(a).attr('href') || '');
        const mm = href.match(/(?:^|\/)r\/(\d+)(?:\?|$)/);
        if (!mm) return;
        const id = mm[1];
        if (seen.has(id)) return;
        seen.add(id);
        const title = clean($(a).text());
        // 「详情 / 全部网盘 →」这类不是片名，跳过；片名链接文字通常就是标题
        if (!title || /详情|全部网盘|^#|\d+个网盘/.test(title)) return;
        // 从该链接往上找最近的容器（card），在容器文字/链接里抠网盘地址
        let card = $(a);
        for (let i = 0; i < 4 && card.length; i++) {
            const cardHtml = $.html(card);
            const links = panLinks(cardHtml);
            if (links.length) { remember(id, links); break; }
            card = card.parent();
        }
        // 集数 / 年份：整张卡片的文字里找 “更新 N 集” / 四位年份
        const cardText = clean(card.text());
        // 集数比画质标签更有信息量，优先展示
        const remarks = (cardText.match(/(?:更新|全)\s*\d+\s*集|4K|60FPS|HDR\d+/i) || [''])[0];
        out.push({
            vod_id: String(id),
            vod_name: title,
            vod_pic: '',
            vod_remarks: remarks,
        });
    });
    return out;
}

async function init(inReq) {
    await loadManualIp(inReq?.server);
    return {};
}

async function home(inReq) {
    return {class: CLASSES, filters: {latest: []}, list: []};
}

async function category(inReq) {
    const page = Math.max(1, parseInt(inReq.body?.page, 10) || 1);
    const h = await host(inReq.server);
    // 站内只有一页最新列表；page>1 直接返回空，避免把第一页重复下发
    const html = page === 1 ? await fetchText(h + '/', inReq.server) : null;
    const list = html ? parseList(html, h) : [];
    return {page, pagecount: page, limit: list.length || 12, total: list.length, list};
}

async function search(inReq) {
    const wd = clean(inReq.body?.wd);
    const page = Math.max(1, parseInt(inReq.body?.page, 10) || 1);
    if (!wd) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const h = await host(inReq.server);
    const html = await fetchText(`${h}/search?q=${encodeURIComponent(wd)}`, inReq.server);
    const list = html ? parseList(html, h) : [];
    return {page, pagecount: page, limit: list.length || 12, total: list.length, list};
}

async function detail(inReq) {
    const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
    const h = await host(inReq.server);
    const out = [];
    for (const raw of ids) {
        const id = clean(raw);
        if (!id) continue;
        // 上游可能直接丢一条网盘链接进来
        if (/^https?:\/\//i.test(id)) {
            const r = await panDetail([id], inReq);
            if (r) out.push({vod_id: id, vod_name: '网盘资源', vod_play_from: r.froms, vod_play_url: r.urls});
            continue;
        }
        const html = await fetchText(`${h}/r/${encodeURIComponent(id)}`, inReq.server);
        if (!html) continue;
        const $ = load(html);
        let name = clean($('h1').first().text() || (html.match(/<title>([^<]*)<\/title>/) || [])[1] || '')
            .split('·')[0].split(' - ')[0].replace(/观影视界|资源搜索/g, '').trim();
        if (!name) name = `资源 ${id}`;
        const vod = {vod_id: id, vod_name: name};
        const cardText = clean($('body').text());
        const year = (cardText.match(/\b(19|20)\d{2}\b/) || [])[0];
        const eps = (cardText.match(/(\d+)\s*集/) || [])[1];
        if (year) vod.vod_year = year;
        if (eps) vod.vod_remarks = `${eps}集`;

        // 网盘链接：详情页 SSR 里若有就直接取；否则用搜索/首页时记下的缓存
        let links = panLinks(html);
        if (!links.length) links = linkIndex.get(String(id)) || [];
        // 缓存没有（例如直接从客户端点详情）：按片名去站内搜索一次补链接
        if (!links.length && name) {
            const shtml = await fetchText(`${h}/search?q=${encodeURIComponent(name)}`, inReq.server);
            if (shtml) {
                const s$ = load(shtml);
                const hit = s$(`a[href*="/r/${id}"]`).first();
                if (hit.length) links = panLinks(s$.html(hit.closest('div,article,li,section').first()) || '');
                if (!links.length) links = panLinks(shtml);
            }
        }
        if (!links.length) { out.push(vod); continue; }
        const r = await panDetail(links, inReq);
        if (r) {
            vod.vod_play_from = r.froms;
            vod.vod_play_url = r.urls;
            vod.vod_links = Array.isArray(r.links) && r.links.length > 0 ? r.links : links.map((url) => ({url}));
            const fromCount = String(r.froms).split('$$$').filter(Boolean).length;
            vod.vod_remarks = fromCount > 1 ? `共${fromCount}个盘${eps ? ' · ' + eps + '集' : ''}` : (eps ? `${eps}集` : '');
        }
        out.push(vod);
    }
    return {list: out};
}

/** 诊断：逐一测试各传输路径，输出哪种能拿到 gyweb 页面（临时排查用） */
async function diag(inReq) {
    const result = {systemDns: '', dohIp: '', plain: 0, dohDirect: 0, proxy: 0, proxyIp: 0, testUrl: '', snippet: ''};
    const testUrl = `${await host(inReq?.server)}/`;
    result.testUrl = testUrl;
    // 1) 系统 DNS
    try { result.systemDns = await new Promise((res) => dns.lookup('gyweb.duckdns.org', (e, a) => res(e ? 'ERR:' + e.code : a))); } catch (e) { result.systemDns = 'ERR'; }
    // 2) DoH IP
    try { result.dohIp = await resolveRealIp(); } catch (e) { result.dohIp = 'ERR'; }
    // 3) 普通请求
    try { const r = await req.get(testUrl, {headers: headers(), timeout: 8000, validateStatus: () => true}); result.plain = r.status; if (r.status === 200 && /观影视界|网盘/.test(String(r.data))) result.snippet = String(r.data).slice(0, 80); } catch (e) { result.plain = 'ERR:' + (e.code || e.message); }
    // 4) DoH + 直连真实 IP
    if (result.dohIp && /^\d/.test(result.dohIp)) {
        try { const r = await req.get(testUrl, {headers: headers(), timeout: 8000, validateStatus: () => true, httpsAgent: agentForIp(result.dohIp)}); result.dohDirect = r.status; if (r.status === 200 && !result.snippet) result.snippet = String(r.data).slice(0, 80); } catch (e) { result.dohDirect = 'ERR:' + (e.code || e.message); }
    }
    // 5) 走本机 Karing 代理（逐个端口，记录每个结果）
    const proxyResults = [];
    for (const port of [3066, 3067, 3057, 3065, 7890, 10809, 1080]) {
        try {
            const agent = new HttpsProxyAgent(`http://127.0.0.1:${port}`);
            const r = await req.get(testUrl, {headers: headers(), timeout: 8000, validateStatus: () => true, httpsAgent: agent, proxy: false});
            proxyResults.push(`${port}:${r.status}`);
            if (r.status === 200 && !result.snippet) result.snippet = String(r.data).slice(0, 80);
        } catch (e) { proxyResults.push(`${port}:ERR`); }
    }
    result.proxy = proxyResults.join(' | ');
    result.proxyIp = result.snippet ? 1 : 0;
    return result;
}

export default {
    meta: {key: KEY, name: '观影视界', type: 3},
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', panPlay);
        fastify.post('/search', search);
        fastify.post('/diag', diag);
        fastify.get('/diag', diag);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
