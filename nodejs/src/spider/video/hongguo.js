/**
 * 红果短剧（完全按《红果短剧-v15.py》2026-12-25 版重写的猫源原生实现）。
 *
 * 已彻底废弃旧豆儿压缩包 + 补丁叠层实现，核心链路：
 *  - 首页/筛选/分类/榜单：官网 hongguoduanju.com SSR _ROUTER_DATA（selectorList 动态筛选表 + 内置兜底）。
 *  - 搜索：官网 /incent_resource/suggestion 联想接口，并发 4 路补详情封面卡片并剔除无封面/不存在项。
 *  - 详情：官网详情页 + v5 签名 video_detail（全量数字 vid）并发；多季发现（基名搜索 + series_group_id 校验）
 *    合并「第X季」1080 线路与当前季「流畅」480 线路；单季为「超清」1080 +「流畅」480。
 *  - 播放：牛二猫签名服务 play → play_tab 带 CENC 密钥模型（回退 v5 reading / video_model / preload），
 *    由本站 /proxy/cenc 边下边解 AES-128-CTR 并按 moov 样本表重写输出标准 MP4（Range/206）。
 *    官网 360p 实测只有约 10 秒预告，绝不拿它冒充数字 vid 的正片（仅未映射 v1_ 网页令牌使用）。
 *  - 弹幕：每集按真实 vid + 所属季 sid 精确取弹幕（复用项目内置 HongguoSource 网页优先/App 签名回退），
 *    通过 extra.danmaku 指向本站 /proxy/danmaku 输出标准 XML，避免多季剧 router 用错 series_id 串季。
 */
import {getIPAddress} from '../../util/network.js';
import {getMainServerPort} from '../../danmu/config.js';
import HongguoSource from '../../danmu-service/sources/hongguo.js';
import {
    APP_UA, httpClient, getPlaybackModel, getStreamBundle, MEDIA_UA, parseJsonSafeBig,
    selectQuality, SITE, v5VideoDetail, WEB_UA, webProtectedPlayUrl, webPublicMp4Url,
} from './hongguo-app.js';
import {createCencProxyManager, deriveContentKey} from './hongguo-cenc.js';

const POSTER = {type: 'rect', ratio: 0.72};
const CATEGORY_TYPE = {all: 'real-drama', comic: 'comic-drama', ai_comic: 'ai-drama'};
const RANK_TYPE = {
    all: ['hot-drama', '热播总榜'],
    real: ['hot-real-drama', '真人剧热播榜'],
    comic: ['hot-comic-drama', '漫剧热播榜'],
    ai: ['hot-ai-drama', 'AI剧热播榜'],
};
const SELECTOR_FALLBACK = {
    'real-drama': [
        ['爱情', 'romance'], ['年代', 'period'], ['逆袭', 'comeback'], ['传奇', 'legend'],
        ['成长', 'growth'], ['家庭', 'family'], ['家族', 'clan'], ['萌宝', 'cute-kids'],
        ['悬疑', 'suspense'], ['惊悚', 'thriller'], ['恐怖', 'horror'], ['志怪', 'supernatural'],
        ['古装', 'costume'], ['玄幻', 'fantasy'], ['奇幻', 'wonder'], ['都市', 'urban'],
        ['青春', 'youth'], ['喜剧', 'comedy'], ['科幻', 'sci-fi'], ['灾难', 'disaster'],
        ['动作冒险', 'action-adventure'], ['战争', 'war'], ['综艺', 'variety'], ['剧情', 'drama'],
    ],
    'comic-drama': [
        ['脑洞', 'creative'], ['玄幻', 'fantasy'], ['剧情', 'drama'], ['末世', 'apocalypse'],
        ['豪门', 'wealthy-family'], ['奇幻', 'wonder'], ['科幻', 'sci-fi'], ['冒险', 'adventure'],
    ],
    'ai-drama': [
        ['脑洞', 'creative'], ['玄幻', 'fantasy'], ['剧情', 'drama'], ['末世', 'apocalypse'],
        ['豪门', 'wealthy-family'], ['奇幻', 'wonder'], ['科幻', 'sci-fi'], ['冒险', 'adventure'],
    ],
};

const QUALITY_LINES = [['超清', '1080'], ['流畅', '480']];
const EPISODE_PREFIX = 'hg-episode-v1:';
const VALID_EPISODE_RE = /^(?:\d+|v1_[A-Za-z0-9_-]{8,128})$/;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uriEncode = (s) => encodeURIComponent(String(s ?? '')).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const toInt = (v, def = 0) => { const n = parseInt(v, 10); return Number.isFinite(n) ? n : def; };

function parseObjMaybe(v) {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
    if (typeof v === 'string' && v.trim()) {
        try { const p = JSON.parse(v); return p && typeof p === 'object' && !Array.isArray(p) ? p : {}; } catch { return {}; }
    }
    return {};
}

/** 从 position 起的第一个 { 开始截取完整 JSON 对象（替代 Python raw_decode）。 */
function parseJsonObjectAt(text, fromIndex) {
    const start = text.indexOf('{', fromIndex);
    if (start < 0) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth++;
        else if (ch === '}') {
            depth--;
            if (depth === 0) return JSON.parse(text.slice(start, i + 1));
        }
    }
    return null;
}

function htmlUnescape(s) {
    return String(s || '')
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function parseRouterData(html) {
    const m = /(?:window\.)?_ROUTER_DATA\s*=\s*/.exec(html || '');
    if (!m) return null;
    try { return parseJsonObjectAt(html, m.index + m[0].length); } catch { return null; }
}

async function fetchRouterData(url, {timeout = 10000, attempts = 2} = {}) {
    let lastErr = null;
    for (let i = 0; i < Math.max(1, attempts); i++) {
        try {
            const r = await httpClient.get(url, {
                timeout,
                responseType: 'text',
                headers: {
                    'User-Agent': WEB_UA,
                    'Accept-Language': 'zh-CN,zh;q=0.9',
                    Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
                    'Cache-Control': 'no-cache',
                },
            });
            const html = typeof r.data === 'string' ? r.data : '';
            if (r.status === 200 && html && html.includes('_ROUTER_DATA')) {
                const data = parseRouterData(html);
                if (data) return {data, html};
            }
            lastErr = new Error(`页面无效 HTTP ${r.status}`);
        } catch (e) {
            lastErr = e;
        }
        if (i + 1 < attempts) await sleep(350 * (i + 1));
    }
    throw lastErr || new Error('页面拉取失败');
}

// ── 元数据与列表条目（v15 _hg_meta_* / _item / _rank_item） ──
const metaCache = new Map(); // sid -> {t, data}
const nameCache = new Map(); // sid -> {t, name}
const META_TTL = 30 * 60 * 1000;

function rememberName(sid, name) {
    const k = String(sid || ''), v = String(name || '').trim();
    if (!k || !v || v === '未命名') return;
    if (nameCache.size > 500) nameCache.clear();
    nameCache.set(k, {t: Date.now(), name: v});
}

function cachedName(sid) {
    const hit = nameCache.get(String(sid || ''));
    return hit && Date.now() - hit.t < META_TTL ? hit.name : '';
}

function rememberMeta(sid, meta) {
    const k = String(sid || '').trim();
    if (!k || !meta) return;
    const old = metaCache.get(k)?.data || {};
    const merged = {...old};
    for (const [kk, vv] of Object.entries(meta)) {
        if (vv !== undefined && vv !== null && vv !== '' && !(Array.isArray(vv) && !vv.length)) merged[kk] = vv;
    }
    if (metaCache.size > 500) metaCache.clear();
    metaCache.set(k, {t: Date.now(), data: merged});
    if (merged.title) rememberName(k, merged.title);
}

function cachedMeta(sid) {
    const hit = metaCache.get(String(sid || ''));
    return hit && Date.now() - hit.t < META_TTL ? {...hit.data} : {};
}

function countText(v) {
    const t = String(v || '').trim();
    if (!t || !/^\d+$/.test(t)) return t;
    const n = Number(t);
    if (n >= 1e8) return (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 1e4) return (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万';
    return t;
}

function celebritiesOf(row) {
    const out = [];
    for (const x of row?.celebrities || []) {
        if (!x || typeof x !== 'object') continue;
        const name = String(x.nickname || x.name || '').trim();
        if (!name) continue;
        const cid = String(x.celebrity_id || x.id || x.user_id || '');
        out.push({
            id: cid, name, avatar: String(x.avatar || ''),
            role: String(x.sub_title || x.role || '').replace(/^饰\s*/, ''),
            user_id: String(x.user_id || cid),
        });
    }
    return out;
}

function metaFromRow(row) {
    if (!row || typeof row !== 'object') return {};
    const tags = (row.tags || []).map((t) => String((t && typeof t === 'object') ? t.text : t || '').trim()).filter(Boolean);
    const hot = row.hot_score_data && typeof row.hot_score_data === 'object' ? row.hot_score_data : {};
    return {
        title: String(row.series_name || row.series_title || ''),
        cover: String(row.series_cover || ''),
        intro: String(row.series_intro || ''),
        score: row.rating || '',
        tags,
        celebrities: celebritiesOf(row),
        like: countText(row.series_like_count),
        favorite: countText(row.series_favorite_count),
        heat: String(hot.text || '').replace('热度', ''),
        record: String(row.record_number || ''),
        remarks: String(row.episode_right_text || ''),
        episode_cnt: row.episode_cnt || '',
    };
}

function cleanPic(u) {
    const s = String(u || '');
    if (!s) return '';
    try {
        const url = new URL(s);
        for (const k of ['x-expires', 'X-Expires', 'x-signature-expires', 'Expires', 'expires']) {
            const v = url.searchParams.get(k);
            if (v && /^\d+$/.test(v)) {
                const ms = Number(v) < 1e12 ? Number(v) * 1000 : Number(v);
                if (ms < Date.now() + 30000) {
                    const m = s.match(/^https?:\/\/p\d+-reading-sign\.fqnovelpic\.com(\/novel-pic\/[^~?#]+)/i);
                    if (m) return `https://p3-novel.byteimg.com${m[1]}~tplv-shrink:640:0.jpeg`;
                }
            }
        }
    } catch (_) {}
    return s;
}

function itemOf(x) {
    const row = x || {};
    const vd = row.video_data && typeof row.video_data === 'object' ? row.video_data : row;
    const sid = String(vd.series_id || row.series_id || row.keyword || vd.keyword || '');
    const name = String(vd.series_title || vd.series_name || row.series_name || row.name || '未命名');
    const count = vd.episode_cnt || row.episode_cnt || 0;
    rememberName(sid, name);
    const meta = metaFromRow(vd.series_id || vd.celebrities ? vd : row);
    rememberMeta(sid, meta);
    const item = {
        vod_id: sid,
        vod_name: name,
        vod_pic: cleanPic(vd.series_cover || row.series_cover || ''),
        vod_remarks: String(meta.remarks || '') || (count ? `全${count}集` : ''),
        vod_content: String(vd.series_intro || row.series_intro || ''),
        style: POSTER,
    };
    if (meta.celebrities?.length) item.vod_actor = meta.celebrities.map((c) => c.name).join(',');
    if (meta.tags?.length) item.type_name = meta.tags[0];
    return item;
}

function rankItemOf(x) {
    const r = x || {};
    const tags = (r.tags || []).map(String).filter(Boolean);
    let intro = String(r.description || '');
    if (tags.length) intro = `【${tags.join(' / ')}】` + intro;
    let remarks = r.rank ? `No.${r.rank}` : '';
    const heat = String(r.heatText || '').trim();
    if (heat) remarks = remarks ? `${remarks} · ${heat}` : heat;
    const sid = String(r.seriesId || r.id || '');
    const scoreM = String(r.scoreText || '').match(/([0-9]+(?:\.[0-9]+)?)/);
    rememberMeta(sid, {
        title: String(r.title || ''), cover: String(r.cover || ''), intro: String(r.description || ''),
        score: scoreM ? scoreM[1] : '', tags, heat: heat.replace('热度', ''),
        like: String(r.likeText || '').replace('点赞', ''), favorite: String(r.favoriteText || '').replace('收藏', ''),
        episode_cnt: r.episodeCount || '',
    });
    rememberName(sid, String(r.title || ''));
    const item = {
        vod_id: sid, vod_name: String(r.title || '未命名'), vod_pic: cleanPic(r.cover || ''),
        vod_remarks: remarks, vod_content: intro, style: POSTER,
    };
    if (tags.length) item.type_name = tags[0];
    return item;
}

function snapshotOf(sid, row, name, remarks) {
    let meta = cachedMeta(sid);
    if (row) {
        const fresh = metaFromRow(row);
        rememberMeta(sid, fresh);
        meta = {...meta, ...Object.fromEntries(Object.entries(fresh).filter(([, v]) => v !== '' && !(Array.isArray(v) && !v.length)))};
    }
    const title = name || String(meta.title || '');
    const tags = meta.tags || [];
    const stats = [];
    if (meta.heat) stats.push({label: '热度', value: String(meta.heat)});
    if (meta.like) stats.push({label: '点赞', value: String(meta.like)});
    if (meta.favorite) stats.push({label: '收藏', value: String(meta.favorite)});
    if (meta.episode_cnt) stats.push({label: '集数', value: `全${meta.episode_cnt}集`});
    const no = title ? seasonNo(title) : 0;
    const snap = {
        title,
        cover: cleanPic(meta.cover),
        intro: String(meta.intro || ''),
        sub_titles: tags.slice(0, 3).length ? tags.slice(0, 3) : (remarks ? [remarks] : []),
        score: meta.score || '',
        season: no ? `第${cnNum(no)}季` : '',
        tags: tags.map((t) => ({text: t})),
        stats,
        record: String(meta.record || ''),
        celebrities: meta.celebrities || [],
        lazy: !meta.intro,
    };
    return Object.fromEntries(Object.entries(snap).filter(([k, v]) => k === 'lazy' || (v !== '' && !(Array.isArray(v) && !v.length) && v != null)));
}

// ── 官网 SSR：首页 / 筛选 / 分类 / 榜单 / 联想搜索 ──
const uiCache = new Map(); // key -> {t, value}
function uiGet(key, ttl) {
    const hit = uiCache.get(key);
    return hit && Date.now() - hit.t < ttl ? hit.value : null;
}
function uiPut(key, value) {
    if (uiCache.size > 128) uiCache.delete(uiCache.keys().next().value);
    uiCache.set(key, {t: Date.now(), value});
}

async function fetchHomeList(timeout = 5000) {
    const data = await fetchRouterData(SITE + '/', {timeout, attempts: 1});
    const page = data.loaderData?.page || {};
    const out = [], seen = new Set();
    for (const sec of page.homeSections || []) {
        for (const v of sec.video_list || []) {
            const it = itemOf(v);
            if (it.vod_id && !seen.has(it.vod_id)) { seen.add(it.vod_id); out.push(it); }
        }
    }
    return out;
}

async function homeList() {
    const fresh = uiGet('home_list', 10 * 60 * 1000);
    if (fresh?.length) return fresh;
    try {
        const out = await fetchHomeList(5000);
        if (out.length) { uiPut('home_list', out); return out; }
    } catch (_) {}
    // 官网首页被反爬挡时退回真人短剧第一页，保证首屏不空
    try {
        const p = await categoryLoader(1, {}, '/category/real-drama');
        const list = (p.recommendList || []).map(itemOf);
        if (list.length) { uiPut('home_list', list); return list; }
    } catch (_) {}
    return uiCache.get('home_list')?.value || [];
}

async function fetchSelectors(contentType) {
    const {data} = await fetchRouterData(`${SITE}/category/${contentType}`, {timeout: 8000, attempts: 1});
    const page = data.loaderData?.['category_$'] || {};
    const items = [];
    for (const row of page.selectorList || []) {
        for (const it of row.items || []) {
            const name = String(it.show_name || '').trim();
            const sid = String(it.selector_item_id || '').trim();
            if (name && sid && !items.some((p) => p[1] === sid)) items.push([name, sid]);
        }
    }
    return items;
}

async function selectorPairs(contentType) {
    const hit = uiGet('sel_' + contentType, 6 * 3600 * 1000);
    if (hit?.length) return hit;
    // 秒开：先用内置表；后台异步拉官网真实 selectorList 写缓存供下次使用
    fetchSelectors(contentType)
        .then((items) => { if (items.length) uiPut('sel_' + contentType, items); })
        .catch(() => {});
    return SELECTOR_FALLBACK[contentType] || [];
}

async function categoryLoader(page, q, path = '/category') {
    page = Math.max(1, toInt(page, 1));
    const queryObj = {...(q || {})};
    if (page > 1) queryObj.page = String(page);
    const qs = new URLSearchParams(queryObj).toString();
    const url = SITE + path + (qs ? '?' + qs : '');
    let last = {};
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const {data} = await fetchRouterData(url, {timeout: 6000, attempts: 1});
            const p = data.loaderData?.['category_$'] || data.loaderData?.category_page || {};
            if ((p.recommendList && p.recommendList.length) || page > 1) return p;
            if (Object.keys(p).length) last = p;
        } catch (_) {}
        await sleep(450 * (attempt + 1));
    }
    return last;
}

function parseRankPayload(html) {
    if (!html) return {};
    const pos = html.indexOf('_ROUTER_DATA');
    if (pos >= 0) {
        try {
            const data = parseJsonObjectAt(html, pos);
            for (const value of Object.values(data?.loaderData || {})) {
                const content = value && typeof value === 'object' ? value.content : null;
                if (content && content.rankList) return content;
                if (value && value.rankList) return value;
            }
        } catch (_) {}
    }
    const scripts = html.match(/<script[^>]*modern-run-router-data-fn[^>]*>/g) || [];
    for (const tag of scripts) {
        const m = tag.match(/data-fn-args=(["'])([\s\S]*?)\1/);
        if (!m) continue;
        try {
            const args = JSON.parse(htmlUnescape(m[2]));
            if (Array.isArray(args) && args.length >= 3 && args[2] && typeof args[2] === 'object') return args[2];
        } catch (_) {}
    }
    return {};
}

async function rankLoader(rankKey, page) {
    const rk = RANK_TYPE[rankKey] ? rankKey : 'all';
    page = Math.max(1, toInt(page, 1));
    const ck = `rank_${rk}_${page}`;
    const fresh = uiGet(ck, 10 * 60 * 1000);
    if (fresh?.rankList) return fresh;
    const path = RANK_TYPE[rk][0];
    let last = {};
    for (let attempt = 0; attempt < 3; attempt++) {
        const q = {_r: String(Date.now()) + String(Math.floor(Math.random() * 900 + 100))};
        if (page > 1) q.page = String(page);
        try {
            const r = await httpClient.get(`${SITE}/rank/${path}?` + new URLSearchParams(q).toString(), {
                timeout: 6000, responseType: 'text',
                headers: {'User-Agent': WEB_UA, 'Cache-Control': 'no-cache', 'Accept-Language': 'zh-CN,zh;q=0.9'},
            });
            const p = r.status === 200 ? parseRankPayload(r.data) : {};
            if (p?.rankList?.length) { uiPut(ck, p); return p; }
            if (p) last = p;
        } catch (_) {}
        await sleep(450 * (attempt + 1));
    }
    return uiCache.get(ck)?.value || last;
}

async function detailCard(sid) {
    const key = String(sid || '');
    const cached = uiCache.get('card_' + key);
    if (cached && Date.now() - cached.t < 10 * 60 * 1000) return cached.value;
    let card = null;
    try {
        const {data} = await fetchRouterData(`${SITE}/detail?series_id=${uriEncode(key)}`, {timeout: 4500, attempts: 1});
        const s = data.loaderData?.detail_page?.seriesDetail || {};
        if (s.series_cover) {
            card = {
                series_id: key, series_title: String(s.series_name || ''), series_cover: String(s.series_cover),
                series_intro: String(s.series_intro || ''), episode_cnt: s.episode_cnt || (s.vid_list || []).length || 0,
            };
        }
    } catch (_) {}
    if (!card) {
        // 官网详情被火山挑战页拦截时，用 v5 App 详情补封面（含 series_cover）
        try {
            const d = await v5VideoDetail(key);
            const cover = d.meta?.series_cover || '';
            if (cover) {
                card = {
                    series_id: key, series_title: d.title || '', series_cover: String(cover),
                    series_intro: String(d.meta?.series_intro || ''), episode_cnt: d.meta?.episode_cnt || d.list.length,
                };
            }
        } catch (_) {}
    }
    uiPut('card_' + key, card);
    return card;
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let next = 0;
    async function worker() {
        while (next < items.length) {
            const i = next++;
            try { out[i] = await fn(items[i], i); } catch { out[i] = null; }
        }
    }
    await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
    return out;
}

async function fillSearchCards(rows) {
    const missing = rows.filter((r) => !r.series_cover);
    if (!missing.length) return rows;
    const cards = new Map();
    await Promise.race([
        (async () => {
            const results = await mapLimit(missing, 4, (r) => detailCard(r.series_id));
            missing.forEach((r, i) => cards.set(String(r.series_id), results[i]));
        })(),
        sleep(6000),
    ]);
    const out = [];
    for (const row of rows) {
        if (!row.series_cover) {
            const c = cards.get(String(row.series_id));
            if (!c) continue;
            for (const [k, v] of Object.entries(c)) if (v && !row[k]) row[k] = v;
        }
        out.push(row);
    }
    return out;
}

async function suggestRows(key, count = 20) {
    const ck = 'sug_' + key + '_' + count;
    const hit = uiGet(ck, 5 * 60 * 1000);
    if (hit) return hit;
    const url = `${SITE}/incent_resource/suggestion?app_id=8662&web_id=1234567890123456789&query=${uriEncode(key)}&count=${count}`;
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            const r = await httpClient.get(url, {headers: {'User-Agent': APP_UA}, timeout: 6000, responseType: 'text'});
            const data = typeof r.data === 'object' && r.data ? r.data : parseJsonSafeBig(String(r.data || '{}'));
            const rows = [], seen = new Set();
            for (const sug of data.suggest_list || []) {
                if (!sug || typeof sug !== 'object') continue;
                const vd = sug.video_data && typeof sug.video_data === 'object' ? sug.video_data : {};
                let sid = String(vd.series_id || '');
                if (!sid) {
                    const kw = String(sug.keyword || '');
                    if (/^\d{10,}$/.test(kw)) sid = kw; else continue;
                }
                if (seen.has(sid)) continue;
                seen.add(sid);
                rows.push({
                    series_id: sid,
                    series_title: String(vd.series_title || sug.name || ''),
                    series_cover: String(vd.series_cover || ''),
                    series_intro: String(vd.series_intro || ''),
                    episode_cnt: vd.episode_cnt || 0,
                });
            }
            if (rows.length) {
                const filled = await fillSearchCards(rows);
                if (filled.length) { uiPut(ck, filled); return filled; }
            }
        } catch (_) {}
        await sleep(400 * (attempt + 1));
    }
    return [];
}

async function searchLoader(key) {
    const rows = await suggestRows(key, 20);
    if (rows.length) return {searchList: rows, totalCount: rows.length};
    try {
        const {data} = await fetchRouterData(`${SITE}/search/${uriEncode(key)}`, {timeout: 10000, attempts: 1});
        const page = data.loaderData?.['search_(keyword)/page'] || {};
        if (page.searchList) return page;
    } catch (_) {}
    return {};
}

// ── 多季与剧集编号 ──
const SEASON_RE = /第\s*([0-9]{1,3}|[一二三四五六七八九十]{1,3})\s*[季部]/;
const TAIL_RE = /(?:[\s·\-—_：:.、]+)?(?<![0-9])([0-9]{1,3}|[一二三四五六七八九十]{1,3})\s*$/;
const MAIN_TAIL_RE = /(?:[\s·\-—_]*)(?:[（(]\s*([0-9]{1,2})\s*[)）]|(?<![0-9])([0-9]{1,2}))\s*$/;
const TAIL_SEASON_RE = /(?<![0-9一二三四五六七八九十])([0-9]{1,3}|[一二三四五六七八九十]{1,3})\s*季\s*$/;
const CN_DIGITS = '零一二三四五六七八九十';

function cnNum(n) {
    n = Number(n);
    if (n <= 10) return CN_DIGITS[n] ?? String(n);
    if (n < 20) return '十' + CN_DIGITS[n % 10];
    if (n < 100) return CN_DIGITS[Math.floor(n / 10)] + '十' + (n % 10 ? CN_DIGITS[n % 10] : '');
    return String(n);
}

function parseCnNum(t) {
    t = String(t || '');
    if (/^\d+$/.test(t)) return parseInt(t, 10);
    if (t === '十') return 10;
    if (t.startsWith('十')) return 10 + (CN_DIGITS.indexOf(t[1]) >= 0 ? CN_DIGITS.indexOf(t[1]) : 0);
    const idx = t.indexOf('十');
    if (idx >= 0) {
        const a = CN_DIGITS.indexOf(t[0]);
        const b = t[idx + 1] ? CN_DIGITS.indexOf(t[idx + 1]) : 0;
        return (a < 0 ? 0 : a) * 10 + (b < 0 ? 0 : b);
    }
    return CN_DIGITS.indexOf(t) >= 0 ? CN_DIGITS.indexOf(t) : 0;
}

function splitTitle(name) {
    const raw = String(name || '').trim();
    for (const sep of ['：', ':']) {
        const i = raw.indexOf(sep);
        if (i > 0 && i < raw.length - 1) return [raw.slice(0, i).trim(), raw.slice(i + 1).trim()];
    }
    return [raw, ''];
}

function seasonNo(name) {
    const s = String(name || '');
    let m = SEASON_RE.exec(s);
    if (m) return parseCnNum(m[1]);
    m = TAIL_SEASON_RE.exec(s);
    if (m && s.trim().length - m[0].length >= 4) { const n = parseCnNum(m[1]); return n > 0 && n <= 99 ? n : 0; }
    m = TAIL_RE.exec(s);
    if (m) { const n = parseCnNum(m[1]); return n > 0 && n <= 99 ? n : 0; }
    const [main, sub] = splitTitle(s);
    if (sub) {
        const mm = MAIN_TAIL_RE.exec(main);
        if (mm) { const n = Number(mm[1] || mm[2] || 0); return n > 0 && n <= 99 ? n : 0; }
    }
    return 0;
}

function baseName(name) {
    const raw = String(name || '').trim();
    let b = raw.replace(SEASON_RE, '').replace(/^[：:·\-—_　\s]+|[：:·\-—_　\s]+$/g, '');
    const trimTail = (s) => s.replace(TAIL_RE, '').replace(/^[：:·\-—_　\s]+|[：:·\-—_　\s]+$/g, '');
    if (b === raw) { const b2 = trimTail(raw); if (b2.length >= 4 && b2 !== raw) b = b2; }
    if (b === raw) { const b3 = raw.replace(TAIL_SEASON_RE, '').replace(/^[：:·\-—_　\s]+|[：:·\-—_　\s]+$/g, ''); if (b3.length >= 4 && b3 !== raw) b = b3; }
    return b.length < 4 ? '' : b;
}

function groupIdOf(sd) {
    return sd?.season_info?.series_group_id ? String(sd.season_info.series_group_id) : '';
}

const webToApp = new Map(), appToWeb = new Map();
const vidMeta = new Map(); // numeric vid -> {sid, durationSec, episode, seasonTitle}

function rememberAlias(webVid, appVid) {
    if (!String(webVid || '').startsWith('v1_') || !/^\d+$/.test(String(appVid || ''))) return;
    if (webToApp.size > 4096) {
        const k = webToApp.keys().next().value;
        webToApp.delete(k);
    }
    webToApp.set(String(webVid), String(appVid));
    appToWeb.set(String(appVid), String(webVid));
}

async function seriesDetailSite(sid) {
    try {
        const {data} = await fetchRouterData(`${SITE}/detail?series_id=${uriEncode(sid)}`, {timeout: 7000, attempts: 2});
        const s = data.loaderData?.detail_page?.seriesDetail || {};
        if (s && (s.vid_list || s.series_name)) return s;
    } catch (_) {}
    return null;
}

async function resolveEpisodes(sid, webVids) {
    const web = (webVids || []).map(String).filter((v) => VALID_EPISODE_RE.test(v));
    let detail = null;
    try { detail = await v5VideoDetail(sid); } catch (_) {}
    let app = [];
    if (detail) {
        app = detail.list.map((r) => r.vid);
        rememberName(sid, detail.title);
        if (detail.meta) rememberMeta(sid, metaFromRow(detail.meta));
        detail.list.forEach((row, i) => {
            let durSec = Number(row.duration) || 0;
            if (durSec > 10000) durSec = Math.round(durSec / 1000); // 防御毫秒单位
            vidMeta.set(row.vid, {sid: String(sid), durationSec: durSec, episode: row.idx || i + 1, seasonTitle: detail.title});
        });
    }
    if (!app.length) {
        for (const v of web) vidMeta.set(v, {sid: String(sid), durationSec: 0, episode: 0, seasonTitle: ''});
        return web;
    }
    web.forEach((w, i) => { if (i < app.length) rememberAlias(w, app[i]); });
    return app;
}

const seasonsCache = new Map(); // sid -> {t, seasons}

async function discoverSeasons(sid, title, siteRow) {
    const ck = String(sid);
    const hit = seasonsCache.get(ck);
    if (hit && Date.now() - hit.t < 15 * 60 * 1000) return hit.seasons;
    const base = baseName(title);
    const found = new Map();
    const curNo = seasonNo(title) || 1;
    found.set(curNo, String(sid));
    if (base) {
        let candidates = [];
        try {
            const [sRows, sug] = await Promise.all([
                searchLoader(base).then((r) => r.searchList || []).catch(() => []),
                suggestRows(base, 20).catch(() => []),
            ]);
            candidates = [...(sRows || []), ...(sug || [])];
        } catch (_) {}
        for (const r of candidates) {
            const cid = String(r.series_id || '');
            const cnm = String(r.series_title || '');
            if (!cid || !/^\d+$/.test(cid) || baseName(cnm) !== base) continue;
            const n = seasonNo(cnm) || 1;
            if (!found.has(n)) found.set(n, cid);
        }
    }
    if (found.size <= 1) {
        seasonsCache.set(ck, {t: Date.now(), seasons: []});
        return [];
    }
    // 若当前季官网详情带 series_group_id，对兄弟季做组号校验（官网被反爬挡住时退回基名匹配）
    const gid = groupIdOf(siteRow);
    let list = [...found.entries()].map(([n, c]) => [n, String(c)]);
    if (gid) {
        const verified = await mapLimit(list, 6, async ([n, c]) => {
            if (c === String(sid)) return [n, c];
            const d = await Promise.race([seriesDetailSite(c), sleep(5000).then(() => null)]);
            if (!d) return [n, c]; // 反爬挑战页无数据或超时时不误杀
            const cg = groupIdOf(d);
            if (cg && cg !== gid) return null;
            return [n, c];
        });
        const ok = verified.filter(Boolean);
        if (ok.length > 1) list = ok;
    }
    list.sort((a, b) => a[0] - b[0]);
    seasonsCache.set(ck, {t: Date.now(), seasons: list});
    return list;
}

// ── 评论与剧评（复用内置 HongguoSource 签名与身份） ──
const hgDanmuSource = new HongguoSource();

function formatTime(tsSec) {
    if (!tsSec) return '';
    const d = new Date(tsSec * 1000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function commentRowsFromApi(data) {
    const rows = [];
    for (const rec of data?.data?.data_list || []) {
        if (!rec || typeof rec !== 'object') continue;
        const c = rec.comment || {};
        const common = c.common || {};
        const text = String(common.content?.text || '').trim();
        if (!text) continue;
        const ui = common.user_info || {}, base = ui.base_info || {}, stat = c.stat || {}, expand = c.expand || {};
        const ts = Number(common.create_timestamp || 0);
        rows.push({
            id: String(c.comment_id || ''),
            author: String(base.user_name || ui.user_name || '红果用户'),
            avatar: String(base.expand_user_avatar || base.user_avatar || ui.user_avatar || ''),
            text,
            time: formatTime(ts), ts,
            like: toInt(stat.digg_count, 0), reply: toInt(stat.reply_count, 0),
            score: /^\d+(\.\d+)?$/.test(String(expand.score ?? '')) ? Number(expand.score) : null,
            score_text: String(expand.score_suffix_text || ''),
        });
    }
    return rows;
}

async function dramaReviews(sid, cursor = '', count = 3) {
    const payload = {
        comment_source: 1, server_channel: 34, group_id: String(sid),
        group_type: 1, comment_type: 2, count: Math.max(1, Math.min(50, count)),
        cursor: cursor || '', sort: 1,
        business_param: {book_id: String(sid), need_count: !cursor},
    };
    const data = await hgDanmuSource.request('POST', `/novel/commentapi/comment/list/${sid}/v1/`, {body: payload, comment: true});
    const info = data?.data?.common_list_info || {};
    const rows = commentRowsFromApi(data);
    return {rows, total: Number(info.total || 0) || rows.length, cursor: String(info.cursor || ''), has_more: Boolean(info.has_more)};
}

async function episodeComments(vid, sid, page = 1, count = 20) {
    const countClamped = Math.max(1, Math.min(50, count));
    const offset = Math.max(0, (page - 1) * countClamped);
    try {
        const q = new URLSearchParams({series_id: String(sid), group_id: String(vid), scope: 'episode', offset: String(offset), count: '20'});
        const r = await httpClient.get(`${SITE}/api/pc/comments?` + q.toString(), {
            timeout: 6000,
            headers: {'User-Agent': WEB_UA, Referer: SITE + '/', Accept: 'application/json, text/plain, */*'},
        });
        const data = r.data;
        if (r.status === 200 && data && data.isSuccess !== false) {
            const payload = data.data || {};
            const rows = [];
            for (const rec of payload.items || []) {
                const text = String(rec?.content || '').trim();
                if (!text) continue;
                const ts = toInt(rec.create_time, 0);
                rows.push({
                    id: String(rec.id || ''), author: String(rec.user_name || '红果用户'), avatar: String(rec.user_avatar || ''),
                    text, time: formatTime(ts), ts, like: toInt(rec.digg_count, 0), reply: toInt(rec.reply_count, 0),
                    score: null, score_text: '',
                });
            }
            return {rows, total: toInt(payload.total_count, 0) || rows.length, has_more: Boolean(payload.has_more)};
        }
    } catch (_) {}
    const payload = {
        comment_source: 4, server_channel: 18, group_id: String(vid),
        group_type: 30, comment_type: 4, count: countClamped,
        cursor: offset ? JSON.stringify({offset}) : '', sort: 1,
        business_param: {book_id: String(sid), need_count: offset === 0},
    };
    const data = await hgDanmuSource.request('POST', `/novel/commentapi/comment/list/${vid}/v1/`, {body: payload, comment: true});
    const info = data?.data?.common_list_info || {};
    const rows = commentRowsFromApi(data);
    return {rows, total: Number(info.total || 0) || rows.length, has_more: Boolean(info.has_more)};
}

async function reviewsPreview(sid) {
    try {
        const rev = await Promise.race([dramaReviews(sid, '', 3), sleep(2500).then(() => null)]);
        if (!rev || !rev.rows?.length) return {};
        return {
            reviews: rev.rows.map((r, i) => {
                const row = {
                    id: r.id || `hg-r-${i}`, author: r.author, avatar: r.avatar, text: r.text,
                    time: r.time, subtitle: r.score_text, likes: r.like, replies: r.reply,
                };
                if (r.score) row.star = r.score;
                return row;
            }),
            review_count: rev.total, reviews_has_more: rev.has_more, reviews_cursor: '',
        };
    } catch (_) {
        return {};
    }
}

// ── 弹幕 XML（精确到本季 sid + 本集 vid） ──
function xmlEscape(s) {
    return String(s || '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function danmakuXml(comments) {
    let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<i>\n';
    for (const c of comments || []) {
        const t = (Number(c.offsetMs || 0) / 1000).toFixed(2);
        xml += `<d p="${t},1,16777215,[hongguo]">${xmlEscape(c.text)}</d>\n`;
    }
    return xml + '</i>';
}

const dmCache = new Map();
const dmPending = new Map();

async function buildDanmakuXml(vid, sid, durSec) {
    const key = `${sid}:${vid}`;
    const hit = dmCache.get(key);
    if (hit && Date.now() - hit.t < 10 * 60 * 1000) return hit.xml;
    if (dmPending.has(key)) return dmPending.get(key);
    const task = (async () => {
        let rows = [];
        try {
            rows = await hgDanmuSource.getDanmuForEpisode({
                seriesId: String(sid), vid: String(vid),
                webVid: String(vid).startsWith('v1_') ? String(vid) : '',
                duration: Math.max(0, Number(durSec) || 0),
            });
        } catch (_) {}
        const xml = danmakuXml(rows);
        dmCache.set(key, {t: Date.now(), xml});
        while (dmCache.size > 60) dmCache.delete(dmCache.keys().next().value);
        return xml;
    })().finally(() => dmPending.delete(key));
    dmPending.set(key, task);
    return task;
}

// ── 对外代理地址构造（避免 127.0.0.1 导致手机/电视端拉不到） ──
function externalOrigin(req) {
    const headers = req.headers || {};
    const xfHost = String(headers['x-forwarded-host'] || '').split(',')[0].trim();
    const xfProto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim();
    const host = String(xfHost || headers.host || '').trim();
    if (host && !/^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)) {
        return `${xfProto || 'http'}://${host}`;
    }
    const port = getMainServerPort(req.server) || req.raw?.socket?.localPort || 3000;
    const ip = String(getIPAddress() || '').trim() || '127.0.0.1';
    return `http://${ip}:${port}`;
}

function spiderBasePath(req) {
    const p = String(req.url || '').split('?')[0];
    const cut = p.indexOf('/proxy/');
    if (cut >= 0) return p.slice(0, cut);
    for (const tail of ['/play', '/detail', '/search', '/category', '/home']) {
        if (p.endsWith(tail)) return p.slice(0, -tail.length);
    }
    return '/spider/hongguo/3';
}

function parseEpisodeToken(rawId, flag) {
    let body = String(rawId || '').trim();
    let q = '';
    if (body.startsWith(EPISODE_PREFIX)) body = body.slice(EPISODE_PREFIX.length);
    if (body.includes(':')) {
        const [head, tail] = body.split(':', 2);
        if (/^\d+$/.test(head) && VALID_EPISODE_RE.test(tail)) { q = head; body = tail; }
    }
    const flagQ = String(flag || '').match(/2160|1440|1080|720|540|480|360/);
    if (!q) {
        if (/流畅|480/.test(String(flag || ''))) q = '480';
        else q = flagQ ? flagQ[0] : '1080';
    }
    return {q, vid: body};
}

// ── 站源接口实现 ──
const detailResultCache = new Map(); // sid -> {t, payload}

async function homeContent() {
    const classList = [
        {type_id: 'rank', type_name: '热播榜单', style: POSTER},
        {type_id: 'all', type_name: '真人短剧', style: POSTER},
        {type_id: 'comic', type_name: '漫剧', style: POSTER},
        {type_id: 'ai_comic', type_name: 'AI剧', style: POSTER},
    ];
    const [home, selReal, selComic, selAi] = await Promise.all([
        homeList(),
        selectorPairs('real-drama'), selectorPairs('comic-drama'), selectorPairs('ai-drama'),
    ]);
    const filterGroup = (key, name, pairs) => ({
        key, name, value: pairs.map(([n, v]) => ({n, v})),
    });
    return {
        class: classList,
        filters: {
            rank: [filterGroup('rank', '榜单', Object.entries(RANK_TYPE).map(([k, v]) => [v[1], k]))],
            all: [filterGroup('cat', '类型', [['全部', ''], ...selReal])],
            comic: [filterGroup('cat', '类型', [['全部', ''], ...selComic])],
            ai_comic: [filterGroup('cat', '类型', [['全部', ''], ...selAi])],
        },
        list: home.slice(0, 40),
    };
}

async function categoryContent(req) {
    const body = req.body || {};
    const page = Math.max(1, toInt(body.page ?? body.pg ?? 1, 1));
    const tid = String(body.id || body.tid || body.type_id || 'all');
    const ext = {...parseObjMaybe(body.extend), ...(body.filters && typeof body.filters === 'object' ? body.filters : {})};
    if (tid === 'rank') {
        const rk = String(ext.rank || 'all');
        const p = await rankLoader(rk || 'all', page);
        const rows = p.rankList || [];
        if (!rows.length) return {page, pagecount: page, limit: 0, total: 0, list: []};
        const pg = p.pagination || {};
        const totalPages = toInt(pg.totalPages, 0);
        return {
            page,
            pagecount: totalPages >= page ? totalPages : page + 1,
            limit: rows.length,
            total: totalPages ? totalPages * rows.length : rows.length,
            list: rows.map(rankItemOf),
        };
    }
    const ct = CATEGORY_TYPE[tid] || (['real-drama', 'comic-drama', 'ai-drama'].includes(tid) ? tid : 'real-drama');
    const sel = String(ext.cat || '').trim();
    const base = '/category/' + ct;
    const paths = (sel && sel !== 'all' && sel !== '0' ? [`${base}/${encodeURIComponent(sel)}`] : []).concat([base]);
    for (const path of paths) {
        try {
            const p = await categoryLoader(page, {}, path);
            const rows = p.recommendList || [];
            if (rows.length) {
                const pd = p.pagination || {};
                return {
                    page,
                    pagecount: toInt(pd.totalPages, 1),
                    limit: rows.length,
                    total: toInt(pd.total, rows.length),
                    list: rows.map(itemOf),
                };
            }
        } catch (_) {}
    }
    return {page, pagecount: page, limit: 0, total: 0, list: []};
}

async function searchContent(req) {
    const body = req.body || {};
    const page = Math.max(1, toInt(body.page ?? 1, 1));
    const key = String(body.keyword || body.key || body.wd || body.q || '').trim() || '短剧';
    const p = await searchLoader(key);
    const rows = (p.searchList || []).map(itemOf);
    const list = page > 1 ? [] : rows;
    return {page, pagecount: 1, limit: list.length, total: toInt(p.totalCount, 0) || rows.length, list};
}

async function detailContent(req) {
    const body = req.body || {};
    const rawIds = body.id ?? body.ids ?? body.vod_id ?? '';
    const sid = String(Array.isArray(rawIds) ? rawIds[0] : rawIds).replace(/^hg-series-v1:/, '').trim();
    if (!sid) return {list: []};
    const hit = detailResultCache.get(sid);
    if (hit && Date.now() - hit.t < 15 * 60 * 1000) return hit.payload;

    const [siteRow, appVids] = await Promise.all([
        seriesDetailSite(sid),
        resolveEpisodes(sid, []).catch(() => []),
    ]);
    const webVids = (siteRow?.vid_list || []).map(String).filter(Boolean);
    const vids = appVids.length ? appVids : await resolveEpisodes(sid, webVids);

    if (siteRow) rememberMeta(sid, metaFromRow(siteRow));
    const meta = cachedMeta(sid);
    let detailName = String(siteRow?.series_name || meta.title || cachedName(sid) || '');
    if (!detailName) detailName = String(vidMeta.get(vids[0])?.seasonTitle || '').trim() || '红果短剧';
    let detailRemarks = String(siteRow?.episode_right_text || meta.remarks || '');
    const no = seasonNo(detailName);
    if (no && !/季|部/.test(detailRemarks)) {
        detailRemarks = `第${cnNum(no)}季` + (detailRemarks ? ` · ${detailRemarks}` : '');
    }
    const content = String(siteRow?.series_intro || meta.intro || '');
    const actors = (meta.celebrities || []).map((c) => c.name).join(',');
    const durByVid = new Map();
    for (const v of vids) durByVid.set(String(v), vidMeta.get(String(v))?.durationSec || 0);

    if (!vids.length && !(siteRow?.vid_list || []).length) {
        // App 与官网都拿不到任何分集时不返回空选集壳，让调用方看到干净空详情
        return {list: []};
    }
    const seasons = vids.length ? await discoverSeasons(sid, detailName, siteRow).catch(() => []) : [];
    const lineDefs = [];
    if (seasons.length > 1) {
        const curNo = seasonNo(detailName) || 1;
        // v15：当前季排第一，其余按季号升序
        const sorted = [...seasons].sort((a, b) => (Number(a[0] !== curNo) - Number(b[0] !== curNo)) || (a[0] - b[0]));
        const svMap = new Map([[String(sid), vids]]);
        const others = sorted.map((x) => x[1]).filter((c) => c !== String(sid));
        const otherVids = await mapLimit(others, 6, (c) => Promise.race([
            resolveEpisodes(c, []).catch(() => []),
            sleep(8000).then(() => []),
        ]));
        others.forEach((c, i) => svMap.set(c, otherVids[i] || []));
        for (const [n, c] of sorted) {
            const sv = svMap.get(String(c)) || [];
            if (sv.length) lineDefs.push({name: `第${cnNum(n)}季`, q: '1080', vids: sv, sid: String(c)});
        }
        if (vids.length && lineDefs.length) lineDefs.push({name: '流畅', q: '480', vids, sid: String(sid)});
        if (lineDefs.length <= 1 && vids.length) {
            lineDefs.splice(0, lineDefs.length, ...QUALITY_LINES.map(([name, q]) => ({name, q, vids, sid: String(sid)})));
        }
    } else {
        for (const [name, q] of QUALITY_LINES) lineDefs.push({name, q, vids, sid: String(sid)});
    }

    const playFrom = [], playUrl = [], playSources = [];
    for (const ld of lineDefs.filter((x) => Array.isArray(x.vids) && x.vids.length)) {
        const eps = ld.vids.map((v, i) => `第${i + 1}集$${v}`).join('#');
        const key = `${ld.name}`;
        playFrom.push(key);
        playUrl.push(eps);
        const epObjs = ld.vids.map((v, i) => ({name: `第${i + 1}集`, url: String(v)}));
        playSources.push({name: ld.name, flag: ld.name, show: ld.name, episodes: epObjs});
        ld.vids.forEach((v, i) => {
            const prev = vidMeta.get(String(v)) || {};
            vidMeta.set(String(v), {...prev, sid: ld.sid, durationSec: prev.durationSec || durByVid.get(String(v)) || 0, episode: i + 1, seasonTitle: detailName});
        });
    }

    const vod = {
        vod_id: String(sid),
        vod_name: detailName || '红果短剧',
        vod_pic: cleanPic(siteRow?.series_cover || meta.cover || ''),
        vod_year: '',
        vod_area: '',
        vod_director: '',
        vod_actor: actors,
        vod_content: content || (vids.length ? '' : '暂未取到该季分集，请稍后重试'),
        vod_remarks: detailRemarks || (vids.length ? `全${vids.length}集` : ''),
        vod_play_from: playFrom.join('$$$'),
        vod_play_url: playUrl.join('$$$'),
        vod_flags: playSources,
        vod_detail: snapshotOf(sid, siteRow, detailName, detailRemarks),
    };
    if (meta.tags?.length) vod.type_name = meta.tags[0];
    Object.assign(vod.vod_detail, await reviewsPreview(sid));
    if (!vod.vod_detail.celebrities?.length && actors) {
        vod.vod_detail.celebrities = actors.split(',').filter(Boolean).map((name) => ({name}));
    }

    const payload = {list: [vod]};
    if (vids.length) {
        if (detailResultCache.size > 64) detailResultCache.delete(detailResultCache.keys().next().value);
        detailResultCache.set(sid, {t: Date.now(), payload});
    }
    return payload;
}

async function playerContent(req) {
    const body = req.body || {};
    const flag = String(body.flag || '');
    const {q, vid} = parseEpisodeToken(body.id, flag);
    if (!VALID_EPISODE_RE.test(vid)) return {parse: 0, url: '', header: {}, msg: '无效的剧集编号'};

    const meta = vidMeta.get(String(vid)) || {};
    const sid = String(meta.sid || '');
    const durSec = meta.durationSec || 0;
    const origin = externalOrigin(req);
    const basePath = spiderBasePath(req);
    const dmUrl = `${origin}${basePath}/proxy/danmaku?vid=${encodeURIComponent(vid)}&sid=${encodeURIComponent(sid)}&dur=${durSec}`;

    // 未映射的官网 v1_ 令牌：App 链拿不到数字 vid，按 v15 才允许网页明文兜底（其余绝不拿 10 秒预告冒充正片）
    if (!/^\d+$/.test(vid)) {
        const direct = (await webPublicMp4Url(vid).catch(() => '')) || (await webProtectedPlayUrl(vid).catch(() => ''));
        if (direct) {
            return {parse: 0, url: direct, header: {'User-Agent': MEDIA_UA}, extra: {danmaku: dmUrl}};
        }
        const appVid = webToApp.get(vid);
        if (appVid) return playNumeric(appVid, q, origin, basePath, dmUrl);
        return {parse: 0, url: '', header: {}, msg: '网页分集未映射到 App 剧集编号'};
    }

    return playNumeric(vid, q, origin, basePath, dmUrl);
}

async function playNumeric(vid, q, origin, basePath, dmUrl) {
    try {
        // 先解析并验证模型（热缓存 2 分钟），让播放器首次打代理时直接命中会话准备
        await getStreamBundle(vid, q, false);
    } catch (err) {
        try {
            await getStreamBundle(vid, q, true);
        } catch (err2) {
            return {parse: 0, url: '', header: {}, msg: `红果取流失败: ${err2?.message || err?.message || '空模型'}`};
        }
    }
    const proxyUrl = `${origin}${basePath}/proxy/cenc?vid=${encodeURIComponent(vid)}&q=${encodeURIComponent(q)}`;
    return {
        parse: 0,
        url: proxyUrl,
        header: {'User-Agent': MEDIA_UA},
        extra: {danmaku: dmUrl},
    };
}

// v15 扩展接口参数兼容（dict / JSON 字符串 / 位置参数）
function extArgs(args) {
    const out = {};
    const merge = (v) => {
        if (Array.isArray(v)) {
            if (v.length && v.every((x) => typeof x === 'string' || typeof x === 'number')) {
                if (!out.ids) out.ids = v.map(String);
            } else v.forEach(merge);
        } else if (v && typeof v === 'object') {
            for (const [k, val] of Object.entries(v)) if (!(k in out)) out[k] = val;
        } else if (typeof v === 'string') {
            const t = v.trim();
            if (t.startsWith('{')) { try { merge(JSON.parse(t)); } catch (_) {} }
            else if (t && !out.id) { out.id = t; out.ids = [t]; }
        } else if (typeof v === 'number' && !out.pg) {
            out.pg = v;
        }
    };
    (args || []).forEach(merge);
    return out;
}

export default {
    meta: {key: 'hongguo', name: '红果', type: 3},
    api: async (t) => {
        const cencProxy = createCencProxyManager(httpClient);

        t.post('/init', async () => ({}));
        t.post('/home', async () => homeContent());
        t.post('/homeVod', async () => ({list: await homeList()}));
        t.post('/category', async (req) => categoryContent(req));
        t.post('/detail', async (req) => detailContent(req));
        t.post('/search', async (req) => searchContent(req));
        t.post('/play', async (req) => playerContent(req));

        // 短剧扩展路由（对应 v15 dramaInfo / dramaReview / dramaActor / commentContent / danmaku）
        t.post('/dramaInfo', async (req) => {
            const a = extArgs([req.body]);
            const sid = String(a.sid || a.id || a.ids?.[0] || '').replace(/^hg-series-v1:/, '').trim();
            if (!sid) return {};
            let meta = cachedMeta(sid);
            if (!meta.intro) {
                const s = await seriesDetailSite(sid);
                if (s) rememberMeta(sid, metaFromRow(s));
                try {
                    const d = await v5VideoDetail(sid);
                    rememberMeta(sid, metaFromRow(d.meta || {}));
                } catch (_) {}
                meta = cachedMeta(sid);
            }
            return {
                id: sid, vod_id: sid, title: meta.title || cachedName(sid), cover: cleanPic(meta.cover),
                intro: meta.intro || '', tags: meta.tags || [], score: meta.score || '',
                celebrities: meta.celebrities || [], stats: snapshotOf(sid, null, '', '').stats || [],
            };
        });
        t.post('/dramaReview', async (req) => {
            const a = extArgs([req.body]);
            const sid = String(a.sid || a.id || a.ids?.[0] || '').trim();
            if (!sid) return {rows: [], has_more: false, total: 0};
            try {
                const r = await dramaReviews(sid, String(a.cursor || ''), toInt(a.count, 20));
                return r;
            } catch (e) {
                return {rows: [], has_more: false, total: 0, msg: e.message};
            }
        });
        t.post('/dramaActor', async (req) => {
            const a = extArgs([req.body]);
            const sid = String(a.sid || a.id || a.ids?.[0] || '').trim();
            const meta = cachedMeta(sid);
            return {list: meta.celebrities || []};
        });
        t.post('/commentContent', async (req) => {
            const a = extArgs([req.body]);
            const id = String(a.vid || a.id || a.ids?.[0] || '').trim();
            const sid = String(a.sid || a.series_id || vidMeta.get(id)?.sid || id).trim();
            if (!id) return {rows: [], has_more: false, total: 0};
            try {
                return await episodeComments(id, sid, toInt(a.pg || a.page, 1), toInt(a.count, 20));
            } catch (e) {
                return {rows: [], has_more: false, total: 0, msg: e.message};
            }
        });
        t.post('/danmaku', async (req) => {
            const a = extArgs([req.body]);
            const vid = String(a.vid || a.id || a.ids?.[0] || '').trim();
            const sid = String(a.sid || vidMeta.get(vid)?.sid || '').trim();
            return {url: `/spider/hongguo/3/proxy/danmaku?vid=${encodeURIComponent(vid)}&sid=${encodeURIComponent(sid)}`, vid, sid};
        });

        // CENC Range 解密流代理
        const streamHandler = async (req, reply) => {
            req.cencLoader = async (vid, quality, force) => {
                try {
                    return await getStreamBundle(vid, quality, force);
                } catch (err) {
                    // 缓存模型选不到档时尝试非严格就近可播档（模型已含全清晰度列表）
                    const model = await getPlaybackModel(vid, force);
                    const {def, item} = selectQuality(model, quality, false);
                    const spade = item.spade_a || item.encrypt_info?.spade_a || '';
                    const urls = [item.main_url, item.backup_url].filter((u) => typeof u === 'string' && /^https?:\/\//.test(u));
                    if (!urls.length) throw err;
                    return {model, item, def, urls, keyHex: spade ? deriveContentKey(spade).toString('hex') : '', source: 'app-nearest'};
                }
            };
            return cencProxy.handle(req, reply);
        };
        t.head('/proxy/cenc', streamHandler);
        t.get('/proxy/cenc', streamHandler);

        // 弹幕 XML 接口
        t.get('/proxy/danmaku', async (req, reply) => {
            const q = req.query || {};
            const vid = String(q.vid || '');
            const sid = String(q.sid || vidMeta.get(vid)?.sid || '');
            const dur = Math.max(0, toInt(q.dur, 0));
            reply.header('Access-Control-Allow-Origin', '*');
            if (!VALID_EPISODE_RE.test(vid) || !sid) {
                return reply.type('application/xml; charset=utf-8').send(danmakuXml([]));
            }
            try {
                const xml = await buildDanmakuXml(vid, sid, dur);
                return reply.type('application/xml; charset=utf-8').header('Cache-Control', 'public, max-age=600').send(xml);
            } catch (_) {
                return reply.type('application/xml; charset=utf-8').send(danmakuXml([]));
            }
        });
    },
};
