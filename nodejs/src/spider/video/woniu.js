/**
 * 蜗牛 [网盘] —— 从上游包同名 key 移植（2026-12-07）
 *
 * 站点 wn4k.com 是 MACCMS 系，分类/列表/搜索**匿名可抓**，但详情页的网盘链接被锁：
 *   匿名  → .pan-link-meta 里是「https://****** 需登录可见」（.pan-link-item.is-locked）
 *   登录  → 才会渲染真实分享地址
 * 所以这里先做一次账号登录（账号密码走配置中心「账号 → 站源账号」，落 DB /woniu，不写进源码），
 * 再用带 Cookie 的请求抓详情页。
 *
 *   /init     确认站点可达，有账号就顺手登录一次
 *   /home     四个分类（电影 / 连续剧 / 综艺 / 动漫）+ 地区/类型/年代/排序筛选
 *   /category GET /vodtype/{id}/ 或 /vodtype/{id}-{page}/；带筛选走 /vodshow/{id}-{area}-{year}-{by}-{class}-{lang}-{letter}---{page}/
 *   /detail   GET /voddetail/{id}/，标题 .detail-title，网盘链接 .pan-link-meta
 *   /search   GET /vodsearch/{keyword}-------------/
 *   /play     交给 util/pan.js
 *
 * 列表项 HTML（2026-12 实测）：
 *   <a href="/voddetail/35768/" class="video-card" title="片名">
 *     <div class="video-poster"><img src="…"></div><div class="video-episode">更新至第 12 集</div>
 *   </a>
 */
import req from '../../util/req.js';
import {load} from 'cheerio';
import {detail as panDetail, play as panPlay, proxy as panProxy} from '../../util/pan.js';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const DEFAULT_HOST = 'https://wn4k.com';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const ACCOUNT_DB = '/woniu';

const CLASSES = [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '连续剧'},
    {type_id: '3', type_name: '综艺'},
    {type_id: '4', type_name: '动漫'},
];

/** 站点的地区/类型筛选（对应 /vodshow 的 area / class 段） */
const AREA_BY_TYPE = {
    1: ['大陆', '香港', '台湾', '美国', '法国', '日本', '韩国', '英国', '德国', '印度', '泰国'],
    2: ['大陆', '香港', '台湾', '日本', '韩国', '美国', '泰国', '英国'],
    3: [],
    4: ['大陆', '日本', '欧美'],
};

const CLASS_BY_TYPE = {
    1: ['动作', '喜剧', '爱情', '科幻', '恐怖', '剧情', '战争', '动画', '奇幻', '悬疑', '犯罪', '惊悚'],
    2: ['国产剧', '港台剧', '日韩剧', '欧美剧', '古装', '战争', '青春偶像', '喜剧', '家庭', '犯罪', '动作', '奇幻', '剧情', '历史', '经典'],
    3: ['选秀', '情感', '访谈', '播报', '旅游', '音乐', '美食', '纪实', '曲艺', '生活'],
    4: ['国产动漫', '日韩动漫', '港台动漫', '欧美动漫', '热血', '推理', '搞笑', '冒险', '萝莉', '科幻', '动作', '战争'],
};

const YEAR_MIN = 2014;
const YEAR_MAX = 2026;

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 相对地址补全（封面常见 //cdn.xxx/… 与 /upload/…） */
const absUrl = (base, src) => {
    const s = clean(src);
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    if (s.startsWith('//')) return 'https:' + s;
    return base + (s.startsWith('/') ? '' : '/') + s;
};

const k0 = (n, v) => ({n, v});

const buildFilters = (typeId) => {
    const out = {};
    const area = AREA_BY_TYPE[typeId] || [];
    const klass = CLASS_BY_TYPE[typeId] || [];
    if (area.length) out.area = {key: 'area', name: '地区', value: [k0('全部', ''), ...area.map((x) => k0(x, x))]};
    if (klass.length) out.class = {key: 'class', name: '类型', value: [k0('全部', ''), ...klass.map((x) => k0(x, x))]};
    const years = [];
    for (let y = YEAR_MAX; y >= YEAR_MIN; y--) years.push(k0(String(y), String(y)));
    out.year = {key: 'year', name: '年代', value: [k0('全部', ''), ...years]};
    out.by = {key: 'by', name: '排序', value: [k0('时间', 'time'), k0('人气', 'hits'), k0('评分', 'score')]};
    return out;
};

// ---------------- 登录态 ----------------

const session = {
    host: DEFAULT_HOST,
    cookies: new Map(),
    loggedIn: false,
    loginPromise: null,
    lastError: '',
};

const jarHeader = () => [...session.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

const absorb = (resp) => {
    const sc = resp?.headers?.['set-cookie'];
    if (!Array.isArray(sc)) return;
    for (const line of sc) {
        const kv = String(line).split(';')[0];
        const i = kv.indexOf('=');
        if (i > 0) session.cookies.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
};

/** 读配置中心里保存的站源账号（只读 /woniu，不碰别的键） */
const readAccount = async (server) => {
    try {
        const obj = await server?.db?.getObjectDefault(ACCOUNT_DB, {});
        if (!obj || typeof obj !== 'object') return null;
        const username = String(obj.username || '').trim();
        const password = String(obj.password || '');
        if (!username || !password) return null;
        return {username, password, url: String(obj.url || '').trim() || DEFAULT_HOST};
    } catch (_) {
        return null;
    }
};

const request = (url, options = {}) => req.get(url, {
    headers: {'User-Agent': UA, ...(options.headers || {})},
    timeout: TIMEOUT_NORMAL,
    maxRedirects: 3,
    validateStatus: () => true,
    transformResponse: [(x) => x],
    ...options,
});

/** 表单 POST 登录：/user/login.html，JSON code=1 即成功 */
async function doLogin(server) {
    if (session.loggedIn) return true;
    if (session.loginPromise) return session.loginPromise;
    session.loginPromise = (async () => {
        const account = await readAccount(server);
        if (!account) {
            session.lastError = '未配置站点账号';
            return false;
        }
        session.host = account.url.replace(/\/+$/, '') || DEFAULT_HOST;
        const host = session.host;
        try {
            // 先拿登录页，服务端会下发初始 Cookie（部分站点要求）
            try {
                const page = await request(`${host}/user/login/`, {Referer: `${host}/`});
                absorb(page);
            } catch (_) { /* 拿不到就直连登录接口 */ }
            const body = new URLSearchParams({user_name: account.username, user_pwd: account.password}).toString();
            const resp = await req.post(`${host}/user/login.html`, body, {
                headers: {
                    'User-Agent': UA,
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Referer: `${host}/user/login/`,
                    Origin: host,
                    'X-Requested-With': 'XMLHttpRequest',
                    ...(session.cookies.size ? {Cookie: jarHeader()} : {}),
                },
                timeout: TIMEOUT_NORMAL,
                validateStatus: () => true,
                transformResponse: [(x) => x],
            });
            absorb(resp);
            let data = {};
            try {
                data = JSON.parse(String(resp?.data ?? ''));
            } catch (_) {
                data = {};
            }
            if (Number(data?.code) === 1) {
                session.loggedIn = true;
                session.lastError = '';
                return true;
            }
            const code = Number(data?.code);
            session.lastError = code === 1003 ? '账号不存在或密码错误'
                : code === 1004 ? '账号已被封禁'
                    : String(data?.msg || '').trim() || `登录失败（HTTP ${resp?.status}）`;
            return false;
        } catch (e) {
            session.lastError = `登录异常：${e?.message || e}`;
            return false;
        }
    })();
    try {
        return await session.loginPromise;
    } finally {
        session.loginPromise = null;
    }
}

/** 带登录态的 GET；命中「需登录可见」时重登一次再抓 */
async function fetchText(url, server) {
    const opts = {Referer: session.host + '/'};
    let resp = await request(url, {...opts, ...(session.cookies.size ? {headers: {Cookie: jarHeader()}} : {})});
    absorb(resp);
    let html = typeof resp?.data === 'string' ? resp.data : String(resp?.data ?? '');
    if (/登录后可见|用户登录|is-locked/.test(html) && !session.loggedIn) {
        if (await doLogin(server)) {
            resp = await request(url, {...opts, headers: {Cookie: jarHeader()}});
            absorb(resp);
            html = typeof resp?.data === 'string' ? resp.data : String(resp?.data ?? '');
        }
    }
    return html;
}

// ---------------- 解析 ----------------

const parseList = (html, host) => {
    const $ = load(html);
    const out = [];
    $('a.video-card').each((_, el) => {
        const a = $(el);
        const href = clean(a.attr('href'));
        const title = clean(a.attr('title') || a.find('.video-title').text() || a.text());
        if (!href || !title) return;
        const img = a.find('.video-poster img').attr('src') || a.find('img').attr('src') || '';
        out.push({
            vod_id: absUrl(host, href),
            vod_name: title.replace('立刻播放', '').trim(),
            vod_pic: absUrl(host, img),
            vod_remarks: clean(a.find('.video-episode').text()),
            vod_tag: 'folder',
        });
    });
    return out;
};

const pageCount = (html, typeId, page, filtered) => {
    const $ = load(html);
    let max = page;
    $('a[href*="/vodtype/"], a[href*="/vodshow/"]').each((_, el) => {
        const href = String($(el).attr('href') || '');
        const m = href.match(/\/vod(?:type|show)\/[^/]*?(\d+)\/?$/);
        if (m) max = Math.max(max, parseInt(m[1], 10) || 0);
    });
    if (max > page) return max;
    // 没有分页条时退回「本页满 72 条就认为还有下一页」的保守判断
    return filtered ? (parseList(html, session.host).length >= 72 ? page + 1 : page) : page;
};

const panLabel = (url) => {
    if (/quark/i.test(url)) return '夸克';
    if (/baidu/i.test(url)) return '百度';
    if (/uc\.cn/i.test(url)) return 'UC';
    if (/123(pan|684|865|912|952|592)/i.test(url)) return '123';
    if (/ali(yundrive|pan)/i.test(url)) return '阿里';
    if (/189\.cn/i.test(url)) return '天翼';
    if (/139\.com/i.test(url)) return '移动';
    if (/xunlei/i.test(url)) return '迅雷';
    return '网盘';
};

const panLinks = (html) => {
    const $ = load(html);
    const seen = new Set();
    const urls = [];
    $('.pan-link-meta').each((_, el) => {
        const text = clean($(el).text());
        const m = text.match(/https?:\/\/\S+/);
        if (!m) return;
        const url = m[0];
        if (seen.has(url)) return;
        seen.add(url);
        urls.push(url);
    });
    return urls;
};

// ---------------- 路由 ----------------

async function init(inReq) {
    const account = await readAccount(inReq?.server);
    if (account) {
        session.host = account.url.replace(/\/+$/, '') || DEFAULT_HOST;
        await doLogin(inReq.server);
    }
    return {loggedIn: session.loggedIn, lastError: session.lastError};
}

async function home() {
    const filters = {};
    for (const c of CLASSES) filters[c.type_id] = buildFilters(c.type_id);
    return {class: CLASSES, filters};
}

async function category(inReq) {
    const typeId = clean(inReq.body?.id);
    let page = parseInt(inReq.body?.page, 10);
    if (!page || page < 1) page = 1;
    const f = inReq.body?.filters || {};
    const hasFilter = f.area || f.year || f.class || f.lang || f.letter || (f.by && f.by !== 'time');
    let path;
    if (hasFilter) {
        const area = encodeURIComponent(f.area || '');
        const year = f.year || '';
        const by = f.by === 'hits' ? 'hits' : f.by === 'score' ? 'score' : 'time';
        const klass = encodeURIComponent(f.class || '');
        const lang = encodeURIComponent(f.lang || '');
        const letter = f.letter || '';
        path = `/vodshow/${typeId}-${area}-${year}-${by}-${klass}-${lang}-${letter}---/`;
        if (page > 1) path = `/vodshow/${typeId}-${area}-${year}-${by}-${klass}-${lang}-${letter}---${page}/`;
    } else if (page <= 1) {
        path = `/vodtype/${typeId}/`;
    } else {
        path = `/vodtype/${typeId}-${page}/`;
    }
    const html = await fetchText(session.host + path, inReq?.server);
    if (!html) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const list = parseList(html, session.host);
    const pages = pageCount(html, typeId, page, !!hasFilter);
    const limit = list.length || 24;
    return {page, pagecount: pages, limit, total: limit * pages, list};
}

async function detail(inReq) {
    const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
    const list = [];
    for (const raw of ids) {
        const id = clean(raw);
        if (!id) continue;
        const url = /^https?:\/\//i.test(id) ? id : session.host + (id.startsWith('/') ? '' : '/') + id;
        const html = await fetchText(url, inReq?.server);
        if (!html) continue;
        const $ = load(html);
        const name = clean($('.detail-title').first().text() || $('h1').first().text() || $('title').text().split('-')[0]);
        const vod = {vod_id: id, vod_name: name, vod_tag: 'folder'};
        // 未登录时站点把链接脱敏成「https://****** 需登录可见」，这类占位串要丢掉
        const links = panLinks(html).filter((u) => !/\*{6}/.test(u) && !/需登录可见/.test(u));
        if (links.length === 0) {
            vod.vod_play_from = '提示';
            vod.vod_play_url = session.loggedIn
                ? '未找到网盘资源'
                : '需登录后可见（请在「账号 → 站源账号」里配置蜗牛账号）';
            list.push(vod);
            continue;
        }
        const r = await panDetail(links, inReq);
        const panList = Array.isArray(r?.links) && r.links.length > 0
            ? r.links
            : links.map((u) => ({name: panLabel(u), url: u}));
        vod.vod_play_from = String(r?.froms || '').trim() || [...new Set(panList.map((x) => x.name))].join('$$$');
        vod.vod_play_url = String(r?.urls || '').trim()
            || panList.map((x, i) => `${x.name}${i + 1}$${x.url}`).join('$$$');
        vod.vod_links = panList;
        const fromCount = String(vod.vod_play_from).split('$$$').filter(Boolean).length;
        if (fromCount > 1) vod.vod_remarks = `共${fromCount}个盘`;
        list.push(vod);
    }
    return {list};
}

async function search(inReq) {
    const wd = clean(inReq.body?.wd);
    let page = parseInt(inReq.body?.page, 10);
    if (!page || page < 1) page = 1;
    if (!wd) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const html = await fetchText(`${session.host}/vodsearch/${encodeURIComponent(wd)}-------------/`, inReq?.server);
    if (!html) return {page, pagecount: page, limit: 0, total: 0, list: []};
    const list = parseList(html, session.host);
    const limit = list.length || 24;
    return {page, pagecount: page, limit, total: limit, list};
}

export default {
    meta: {key: 'woniu', name: '蜗牛', type: 3},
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
