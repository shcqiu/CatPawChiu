/**
 * 爱看（ikanbot）— 从上游包移植，2026-12 实测可用
 *
 * 站点结构：
 *   /hot/index-{movie|tv|short}-热门[-p-N].html  分类列表
 *   /category/                                   短剧
 *   /search?q=关键词[&p=N]                       搜索
 *   /play/{id}                                   详情（隐藏域 current_id / e_token / mtype）
 *   /api/getResN?videoId=&mtype=&token=          线路列表（关键：token 由 e_token 派生）
 *
 * token 不是页面上的 v_tks，而是把 e_token 按 videoId 末四位数字切片拼出来的
 * （见下方 makeToken）。用空 token 调 getResN 会稳定返回 {"state":-401}，
 * 列表、详情全部正常但一条线路都没有 —— 移植时最容易踩的坑。
 *
 * 线路是 m3u8 直链，形如「正片$https://.../index.m3u8」，多条用 # 分隔。
 * 海报多来自豆瓣图床，无 Referer 会 418，统一走本源 /pic 代理。
 */
import req from '../../util/req.js';
import * as cheerio from 'cheerio';
import {TIMEOUT_LONG, TIMEOUT_NORMAL} from '../../util/timeouts.js';

// www1 子域已下线（ECONNRESET），主域 www.ikanbot.com 仍可用
const BASE = 'https://www.ikanbot.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

// 2026-12-22：详情页 /play/{id} 只要带 Referer 就返回 403，导致 e_token 拿不到、线路全丢。
// 列表/首页带不带 Referer 都一样，getResN 接口也不挑 Referer，所以这里统一不发 Referer。
const HEADERS = {
    'User-Agent': UA,
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

const CLASSES = [
    {type_id: 'movie', type_name: '电影'},
    {type_id: 'tv', type_name: '剧集'},
    {type_id: 'short', type_name: '短剧'},
];

/** 与上游包 r9n() 一致：videoId 末四位的每位数字决定从 e_token 里取哪一段 */
function makeToken(videoId, eToken) {
    try {
        const id = String(videoId || '');
        let rest = String(eToken || '');
        const tail = id.slice(-4);
        if (tail.length < 4) return '';
        let out = '';
        for (const ch of tail) {
            const digit = Number.parseInt(ch, 10);
            if (Number.isNaN(digit)) return '';
            const skip = digit % 3 + 1;
            if (rest.length <= skip) {
                rest = '';
                continue;
            }
            const end = Math.min(skip + 8, rest.length);
            out += rest.slice(skip, end);
            rest = rest.slice(end);
        }
        return out;
    } catch (_) {
        return '';
    }
}

/** 环境里若有 HTTP(S)_PROXY，axios 会把 HTTPS 当明文发出去被 nginx 400，这里统一关掉 */
async function getText(url, extra = {}) {
    try {
        const resp = await req.get(url, {
            headers: {...HEADERS, ...(extra.headers || {})},
            timeout: TIMEOUT_LONG,
            proxy: false,
            validateStatus: () => true,
            transformResponse: [(x) => x],
        });
        return resp.status === 200 ? String(resp.data || '') : '';
    } catch (e) {
        console.warn('[ikanbot] 请求失败:', url, e?.message || e);
        return '';
    }
}

async function getJson(url, extra = {}) {
    const text = await getText(url, extra);
    try {
        return JSON.parse(text);
    } catch (_) {
        try { return JSON.parse(text.replace(/^\)]}'\s*/, '')); } catch (__) { return null; }
    }
}

const absUrl = (u) => {
    const s = String(u || '').trim();
    if (!s) return '';
    if (s.startsWith('//')) return 'https:' + s;
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith('/')) return BASE + s;
    return BASE + '/' + s;
};

const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').trim();

const isDoubanImage = (url) => {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host === 'douban.com' || host.endsWith('.douban.com') || host === 'doubanio.com' || host.endsWith('.doubanio.com');
    } catch (_) {
        return false;
    }
};

function localBase(server) {
    try {
        const addr = server?.address?.();
        if (addr?.port) return `http://127.0.0.1:${addr.port}`;
        return addr?.url || '';
    } catch (_) {
        return '';
    }
}

function picUrl(server, url) {
    if (!url || !isDoubanImage(url)) return url || '';
    const base = localBase(server);
    return base ? `${base}${server.prefix}/pic?url=${encodeURIComponent(url)}` : url;
}

function imgOf($, node) {
    const img = node.find('img').first();
    return absUrl(img.attr('data-src') || img.attr('data-original') || img.attr('src') || '');
}

function vodFromCard(server, id, name, pic, remarks = '') {
    if (!id || !name) return null;
    return {
        vod_id: String(id),
        vod_name: cleanText(name),
        vod_pic: picUrl(server, pic),
        vod_remarks: cleanText(remarks),
        vod_tag: '',
    };
}

/** 列表页：.v-list / .list-wp 里的 a[href^="/play/"] */
function parseList(server, html) {
    const $ = cheerio.load(html || '');
    const out = [];
    const seen = new Set();
    $('.v-list a[href^="/play/"], .list-wp a[href^="/play/"]').each((_, el) => {
        const id = String($(el).attr('href') || '').match(/\/play\/(\d+)/)?.[1] || '';
        if (!id || seen.has(id)) return;
        seen.add(id);
        const name = cleanText($(el).find('p').first().text()) || cleanText($(el).attr('title')) || cleanText($(el).find('img').first().attr('alt'));
        const vod = vodFromCard(server, id, name, imgOf($, $(el)));
        if (vod) out.push(vod);
    });
    if (out.length) return out;

    // 兜底：整页按 /play/id + 邻近 img/p 抓（站点改 class 时还能用）
    const re = /<a[^>]+href="\/play\/(\d+)"[^>]*>[\s\S]*?(<img[^>]+>)[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>/g;
    let m;
    while ((m = re.exec(html || '')) !== null) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const pic = absUrl(/data-src="([^"]+)"/.exec(m[2])?.[1] || /src="([^"]+)"/.exec(m[2])?.[1] || '');
        const vod = vodFromCard(server, m[1], m[3], pic);
        if (vod) out.push(vod);
    }
    return out;
}

/** 搜索页：.media 卡片，标题在 .media-heading（里面有 a + span 标签） */
function parseSearch(server, html) {
    const $ = cheerio.load(html || '');
    const out = [];
    const seen = new Set();
    $('.media').each((_, el) => {
        const node = $(el);
        const id = String(node.find('a[href^="/play/"]').first().attr('href') || '').match(/\/play\/(\d+)/)?.[1] || '';
        if (!id || seen.has(id)) return;
        seen.add(id);
        const heading = node.find('.media-heading').first().clone();
        heading.find('.label').remove();
        const name = cleanText(heading.text());
        const vod = vodFromCard(server, id, name, imgOf($, node), node.find('.small').first().text());
        if (vod) out.push(vod);
    });
    if (out.length) return out;

    const re = /<a[^>]+href="\/play\/(\d+)"[^>]*>[\s\S]*?(<img[^>]+>)[\s\S]*?(?:<h5|<p)[^>]*>([\s\S]*?)<\/(?:h5|p)>/g;
    let m;
    while ((m = re.exec(html || '')) !== null) {
        if (seen.has(m[1])) continue;
        seen.add(m[1]);
        const pic = absUrl(/data-src="([^"]+)"/.exec(m[2])?.[1] || /src="([^"]+)"/.exec(m[2])?.[1] || '');
        const vod = vodFromCard(server, m[1], m[3], pic);
        if (vod) out.push(vod);
    }
    return out;
}

async function fetchCategory(server, type, page) {
    const p = Math.max(1, Number.parseInt(page, 10) || 1);
    let url;
    if (type === 'short') {
        url = p > 1 ? `${BASE}/category/?p=${p}` : `${BASE}/category/`;
    } else {
        const t = ['movie', 'tv'].includes(type) ? type : 'movie';
        url = `${BASE}/hot/index-${t}-${encodeURIComponent('热门')}${p > 1 ? `-p-${p}` : ''}.html`;
    }
    return parseList(server, await getText(url));
}

async function home(inReq, _out) {
    const list = await fetchCategory(inReq.server, 'movie', 1);
    return {class: CLASSES, filters: {}, list};
}

async function category(inReq, _out) {
    const id = String(inReq.body?.id || 'movie');
    const page = inReq.body?.page || 1;
    const list = await fetchCategory(inReq.server, id, page);
    const p = Math.max(1, Number.parseInt(page, 10) || 1);
    return {page: p, pagecount: list.length ? 99 : 1, limit: list.length || 20, total: list.length ? Math.max(list.length, 20) * 99 : 0, list};
}

async function search(inReq, _out) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword || '');
    const page = Math.max(1, Number.parseInt(inReq.body?.page, 10) || 1);
    if (!wd) return {page, pagecount: 1, limit: 0, total: 0, list: []};
    const url = `${BASE}/search?q=${encodeURIComponent(wd)}${page > 1 ? '&p=' + page : ''}`;
    const list = parseSearch(inReq.server, await getText(url));
    return {page, pagecount: list.length ? 99 : 1, limit: list.length, total: list.length * 99, list};
}

/** getResN 的 resData 是 JSON 字符串，个别站点混入了 JS 表达式，这里做两级兜底 */
function parseResData(raw) {
    const text = String(raw || '').trim();
    if (!text) return [];
    for (const candidate of [text, text.replace(/'/g, '"')]) {
        try {
            const v = JSON.parse(candidate);
            return Array.isArray(v) ? v : [];
        } catch (_) { /* next */ }
    }
    const out = [];
    const re = /\{\s*"?(?:flag|name)"?\s*:\s*"([^"]+)"[\s\S]*?"?url"?\s*:\s*"([^"]+)"/g;
    let m;
    while ((m = re.exec(text)) !== null) out.push({flag: m[1], url: m[2]});
    return out;
}

const encodePlayId = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const decodePlayId = (s) => {
    try {
        const o = JSON.parse(Buffer.from(String(s || ''), 'base64url').toString('utf8'));
        return o && typeof o.url === 'string' ? o : null;
    } catch (_) {
        return null;
    }
};

async function detail(inReq, _out) {
    const rawIds = inReq.body?.id;
    const ids = Array.isArray(rawIds) ? rawIds : [rawIds];
    const list = [];
    for (const raw of ids) {
        const id = String(raw || '').trim();
        if (!id) continue;
        const html = await getText(`${BASE}/play/${encodeURIComponent(id)}`);
        const $ = cheerio.load(html || '');
        // 详情里第一行 h2.meta.title 是片名本身，不是简介字段，排除掉避免年份/地区整体错位
        const meta = $('.detail .meta').not('.title').map((_, el) => cleanText($(el).text())).get();
        const name = cleanText($('#video_title').text()) || cleanText($('h1#video_title').text()) || meta[4] || id;
        const eToken = $('#e_token').attr('value') || '';
        const mtype = $('#mtype').attr('value') || '1';
        const vod = {
            vod_id: id,
            vod_name: name,
            vod_pic: picUrl(inReq.server, imgOf($, $('.item-root')) || imgOf($, $('body'))),
            vod_year: meta[1] || '',
            vod_area: meta[2] || '',
            vod_actor: meta[3] || '',
            vod_remarks: meta[0] || '',
            vod_content: meta.slice(0, 5).join(' / '),
        };
        if (!eToken) {
            list.push(vod);
            continue;
        }
        const token = makeToken(id, eToken);
        const api = `${BASE}/api/getResN?videoId=${encodeURIComponent(id)}&mtype=${encodeURIComponent(mtype)}&token=${encodeURIComponent(token)}`;
        const resp = await getJson(api, {
            headers: {
                Accept: 'application/json, text/javascript, */*; q=0.01',
                'X-Requested-With': 'XMLHttpRequest',
            },
        });
        const lines = resp?.state === 1 && Array.isArray(resp?.data?.list) ? resp.data.list : [];
        const froms = [];
        const plays = [];
        for (let i = 0; i < lines.length; i++) {
            const items = parseResData(lines[i]?.resData);
            const episodes = [];
            for (const item of items) {
                for (const chunk of String(item.url || '').split('#')) {
                    const parts = chunk.split('$');
                    const epName = parts.length >= 2 ? parts[0] : (item.flag || '正片');
                    const url = parts.length >= 2 ? parts.slice(1).join('$') : parts[0];
                    if (!/^https?:\/\//i.test(url)) continue;
                    episodes.push(`${cleanText(epName) || '正片'}$${encodePlayId({url, epName: cleanText(epName), flag: item.flag || ''})}`);
                }
            }
            if (!episodes.length) continue;
            froms.push(`线路${i + 1}`);
            plays.push(episodes.join('#'));
        }
        if (froms.length) {
            vod.vod_play_from = froms.join('$$$');
            vod.vod_play_url = plays.join('$$$');
        }
        list.push(vod);
    }
    return {list};
}

async function play(inReq, _out) {
    const raw = String(inReq.body?.id || '');
    const parsed = decodePlayId(raw);
    const url = parsed?.url || raw;
    if (!url) return {parse: 0, url: '', header: {}};
    if (/\.m3u8(?:[?#]|$)/i.test(url)) {
        const base = localBase(inReq.server);
        if (base) return {parse: 0, url: `${base}${inReq.server.prefix}/clean/${encodeURIComponent(url)}`, header: {}};
    }
    return {parse: 0, url, header: {Referer: BASE + '/', 'User-Agent': UA}};
}

/** m3u8 中转：把相对分片补成绝对地址，顺手把 #EXTINF 名字写进去 */
async function clean(inReq, outResp) {
    const url = decodeURIComponent(String(inReq.params?.ids || ''));
    if (!/^https?:\/\//i.test(url)) {
        outResp.code(400);
        return outResp.send('');
    }
    try {
        const resp = await req.get(url, {
            headers: {'User-Agent': UA, Referer: BASE + '/'},
            timeout: TIMEOUT_LONG,
            proxy: false,
            validateStatus: () => true,
            transformResponse: [(x) => x],
        });
        let text = String(resp.data || '');
        text = text.split('\n').map((line) => {
            const t = line.trim();
            if (!t || t.startsWith('#') || /^https?:\/\//i.test(t)) return line;
            try { return new URL(t, url).toString(); } catch (_) { return line; }
        }).join('\n');
        outResp.code(resp.status || 200);
        outResp.header('content-type', 'application/vnd.apple.mpegurl');
        return outResp.send(text);
    } catch (e) {
        outResp.code(502);
        return outResp.send('');
    }
}

/** 豆瓣图床代理：无 Referer 会回 418 的空图 */
async function pic(inReq, outResp) {
    const url = String(inReq.query?.url || '');
    if (!isDoubanImage(url)) {
        outResp.code(403);
        return outResp.send('');
    }
    try {
        const resp = await req.get(url, {
            responseType: 'arraybuffer',
            timeout: TIMEOUT_NORMAL,
            proxy: false,
            headers: {'User-Agent': UA, Referer: 'https://movie.douban.com/'},
        });
        outResp.header('Content-Type', resp.headers['content-type'] || 'image/jpeg');
        outResp.header('Cache-Control', 'public, max-age=86400');
        return outResp.send(Buffer.from(resp.data));
    } catch (_) {
        outResp.code(502);
        return outResp.send('');
    }
}

export default {
    meta: {key: 'ikanbot', name: '爱看', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.get('/pic', pic);
        fastify.get('/clean/:ids', clean);
    },
};
