/**
 * 觅盘（mipan）— 从上游包移植，2026-12 实测可用
 *
 * 纯网盘搜索引擎，自身没有列表，走 mipan.so 的公开接口：
 *   GET  /api/token                 取 X-Mipan-Token（TTL 通常 24h，缓存到过期前 60s）
 *   POST /api/search  {kw}          返回 data.merged_by_type（按网盘分组的分享链接）
 *
 * 搜索结果不落具体文件，而是打成一个 base64url 的文件夹 id：
 *   id = base64url({name, links:[{url,title,pan}]})
 * 点进去 detail 再交给 util/pan.js 解析成可播放线路，播放/中转也直接复用它。
 *
 * 上游包里的 quanpan（全盘）其实是同一套接口的另一层皮，没必要重复注册两份源。
 */
import req from '../../util/req.js';
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos, shareKey as panShareKey, buildVodLinks, panItemVodId, parsePanItemVodId} from '../../util/pan.js';
import {TIMEOUT_SHORT, TIMEOUT_SLOW} from '../../util/timeouts.js';
import {sortFolders} from '../../util/folder-sort.js';

const API = 'https://www.mipan.so';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const TYPE_ALIAS = {
    aliyun: 'ali', ali: 'ali', mobile: 'yidong', yidong: 'yidong',
    quark: 'quark', uc: 'uc', xunlei: 'xunlei', baidu: 'baidu',
    '115': '115', 123: '123', tianyi: 'tianyi', ty: 'tianyi',
};

let tokenCache = null;

async function getToken() {
    const now = Date.now();
    if (tokenCache && tokenCache.expireAt > now + 60_000) return tokenCache.token;
    try {
        const resp = await req.get(`${API}/api/token`, {
            headers: {'User-Agent': UA, Accept: 'application/json'},
            timeout: TIMEOUT_SHORT,
            proxy: false,
            validateStatus: () => true,
        });
        let data = resp.data;
        if (typeof data === 'string') {
            try { data = JSON.parse(data); } catch (_) { data = null; }
        }
        const token = data?.token || '';
        if (!token) throw new Error('接口未返回 token');
        tokenCache = {token, expireAt: now + (Number(data.ttl) || 7200) * 1000};
        return token;
    } catch (e) {
        console.warn('[mipan] token 失败:', e?.message || e);
        return '';
    }
}

async function searchApi(kw, token) {
    try {
        const resp = await req.post(`${API}/api/search`, {kw}, {
            headers: {
                'User-Agent': UA,
                'Content-Type': 'application/json',
                Accept: 'application/json',
                'X-Mipan-Token': token,
            },
            timeout: TIMEOUT_SLOW,
            proxy: false,
            validateStatus: () => true,
        });
        let data = resp.data;
        if (typeof data === 'string') {
            try { data = JSON.parse(data); } catch (_) { data = null; }
        }
        if (data?.code !== 0) return null;
        return data?.data?.merged_by_type || null;
    } catch (e) {
        console.warn('[mipan] 搜索失败:', e?.message || e);
        return null;
    }
}

const encodeId = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const decodeId = (s) => {
    const p = parsePanItemVodId(s);
    if (p) {
        const links = Array.isArray(p.links) && p.links.length
            ? p.links
            : [{url: p.url, title: p.title || p.name || '', pan: p.pan || ''}];
        return {name: p.name || p.title || '搜索结果', title: p.title || p.name || '', scope: 'item', links};
    }
    try {
        const o = JSON.parse(Buffer.from(String(s || ''), 'base64url').toString('utf8'));
        return o && Array.isArray(o.links) ? o : null;
    } catch (_) {
        return null;
    }
};

const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** 去重键统一走 pan.js：忽略 pwd/password，保留其它查询参数 */
const shareKey = (url) => panShareKey(url);

function panOf(url, typeKey) {
    const pan = getPanInfos();
    const direct = pan.find((p) => p.key === TYPE_ALIAS[String(typeKey || '').toLowerCase()]);
    if (direct?.validator?.(url)) return direct;
    return pan.find((p) => p.validator?.(url)) || null;
}

function withPwd(url, password) {
    if (!url || !password || /[?&]pwd=/.test(url)) return url;
    return url + (url.includes('?') ? '&' : '?') + 'pwd=' + encodeURIComponent(password);
}

function makeFolder(name, links, panKey, remarks, scope) {
    const info = getPanInfos().find((p) => p.key === panKey);
    // scope 参与 id 编码：只有一家网盘时「综合」与「单网盘」链接相同，不区分会出现两条完全一样的条目
    return {
        vod_id: encodeId({name, links, scope}),
        vod_name: name,
        sort_name: info?.name || '',
        vod_pic: info?.pic || '',
        vod_remarks: remarks,
        vod_tag: 'folder',
        vod_content: `觅盘搜索：${links.length} 条${remarks}`,
    };
}

async function search(inReq, _out) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword || '');
    if (!wd) return {list: []};
    let token = await getToken();
    if (!token) return {list: []};
    let merged = await searchApi(wd, token);
    if (!merged) {
        tokenCache = null;
        token = await getToken();
        if (!token) return {list: []};
        merged = await searchApi(wd, token);
    }
    if (!merged || typeof merged !== 'object') return {list: []};

    // 每家网盘最多 30 条，按分享链接去重；有提取码的优先替换掉没码的同链接
    const buckets = new Map();
    const seen = new Map();
    for (const [type, arr] of Object.entries(merged)) {
        if (!Array.isArray(arr)) continue;
        for (const item of arr) {
            const rawUrl = String(item?.url || '').trim();
            if (!rawUrl) continue;
            const pan = panOf(rawUrl, type);
            if (!pan) continue;
            const key = shareKey(rawUrl);
            const entry = {
                url: withPwd(rawUrl, item.password),
                title: cleanText(item.note) || wd,
                pan: pan.key,
            };
            if (!buckets.has(pan.key)) buckets.set(pan.key, []);
            const bucket = buckets.get(pan.key);
            const dup = bucket.findIndex((x) => shareKey(x.url) === key);
            if (dup >= 0) {
                if (item.password && !/[?&]pwd=/.test(bucket[dup].url)) bucket[dup] = entry;
                continue;
            }
            if (bucket.length >= 30) continue;
            bucket.push(entry);
            if (!seen.has(key)) seen.set(key, entry);
        }
    }

    const list = [];
    // 综合条目：各网盘轮流取一条，避免 30 条夸克把其它家全挡在后面
    const mixed = [];
    const keys = [...buckets.keys()];
    for (let i = 0; i < 30; i++) {
        let added = false;
        for (const k of keys) {
            const entry = buckets.get(k)?.[i];
            if (entry && !mixed.some((x) => shareKey(x.url) === shareKey(entry.url))) {
                mixed.push(entry);
                added = true;
            }
        }
        if (!added) break;
    }
    if (mixed.length) list.push(makeFolder(wd, mixed, '', `共 ${mixed.length} 条直链线路`, 'all'));
    const agg = mixed.length ? list[0] : null;
    for (const [k, arr] of buckets) {
        if (!arr.length) continue;
        list.push(makeFolder(wd, arr, k, `共 ${arr.length} 条${getPanInfos().find((p) => p.key === k)?.name || k}链接`, k));
    }
    // 网页搜索分类 folder 卡片：综合置顶，其余按网盘名称自然排序
    return {page: 1, pagecount: 1, list: sortFolders(list, {pinFirst: (it) => it === agg})};
}

/** 单条解析兜底超时：网盘接口偶尔不回包，不能让整页 detail 一直挂着 */
function withTimeout(promise, ms) {
    let timer;
    const guard = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`解析超时 ${ms}ms`)), ms);
    });
    return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

const shortUrl = (url) => String(url || '').replace(/^https?:\/\//i, '').slice(0, 42);

const pickRawId = (inReq) => Array.isArray(inReq.body?.id)
    ? inReq.body.id[0]
    : (inReq.body?.id || inReq.body?.type_id || inReq.body?.categoryId);

/**
 * 搜索结果带 vod_tag:'folder'，客户端点进去走的是 /category，不是 /detail。
 * 原来这里硬编码返回空数组，于是「搜索有结果、点进去目录永远是空的」。
 * 按盘搜同样的链路：把 base64 ID 解码成一条条网盘资源，每条再单链接走 detail。
 */
async function category(inReq) {
    const pack = decodeId(pickRawId(inReq));
    if (!pack) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
    const page = Number(inReq.body?.page) || 1;
    const infos = getPanInfos();
    const list = [];
    for (let i = 0; i < pack.links.length; i++) {
        const link = typeof pack.links[i] === 'string' ? {url: pack.links[i]} : (pack.links[i] || {});
        const url = cleanText(link.url);
        if (!url) continue;
        const panKey = link.pan || panOf(url, link.pan)?.key || '';
        const info = infos.find((p) => p.key === panKey);
        const title = cleanText(link.title) || cleanText(pack.name) || `资源${i + 1}`;
        // 原生列表盘检只认 panitem:///pan115:// 编码的 vod_id（v1.5.109 实测 vod_links 字段不被列表读取）
        const panVodId = panItemVodId({url, title, name: title, pan: panKey});
        const entry = {
            vod_id: panVodId || encodeId({name: pack.name || '搜索结果', title, scope: 'item', links: [{...link, url}]}),
            vod_name: title,
            vod_pic: info?.pic || '',
            vod_remarks: `${info?.name || panKey || '网盘'} · ${shortUrl(url)}`,
            vod_content: `觅盘搜索结果：${url}`,
        };
        // 列表页盘检直接从卡片字段读取原始分享链接，不依赖逐条 detail
        const cardLinks = buildVodLinks([{url, password: link.password || link.pwd || ''}]);
        if (cardLinks.length) entry.vod_links = cardLinks;
        list.push(entry);
    }
    // 资源列表保留上游原始顺序，不做名称重排
    return {page, pagecount: 1, limit: list.length, total: list.length, list};
}

async function detail(inReq, _out) {
    const raw = pickRawId(inReq);
    const pack = decodeId(raw);
    if (!pack) return {list: []};
    const links = pack.links.map((x) => (typeof x === 'string' ? x : x?.url)).filter(Boolean);
    const vod = {
        vod_id: String(raw),
        vod_name: cleanText(pack.title) || pack.name || '搜索结果',
        vod_content: pack.scope === 'item' ? String(links[0] || '') : '觅盘搜索结果',
    };
    const itemVodLinks = buildVodLinks(links);
    if (itemVodLinks.length) vod.vod_links = itemVodLinks;
    if (!links.length) return {list: [vod]};
    // 逐条解析 + 单条超时：一条失效、挂住不影响其它线路
    const settled = await Promise.allSettled(links.map((link) => withTimeout(panDetail([link], inReq), 15000)));
    const froms = [];
    const urls = [];
    const reasons = [];
    for (const r of settled) {
        if (r.status !== 'fulfilled' || !r.value) {
            reasons.push(r.reason?.message || '解析失败');
            continue;
        }
        for (const e of (r.value.errors || [])) {
            if (e?.message) reasons.push(e.message);
        }
        if (r.value?.froms && r.value?.urls) {
            froms.push(r.value.froms);
            urls.push(r.value.urls);
        }
    }
    if (urls.length) {
        vod.vod_play_from = froms.join('$$$');
        vod.vod_play_url = urls.join('$$$');
    } else {
        // 全部解析失败：不再伪造「资源 = 原始分享链接」的假线路（点播放必定无地址）
        const why = [...new Set(reasons)].filter(Boolean).slice(0, 3).join('；');
        vod.vod_remarks = '分享已失效';
        vod.vod_content = `分享链接已失效或解析失败${why ? `（${why}）` : ''}\n${links.join('\n')}`;
    }
    return {list: [vod]};
}

/** 轻量探活：只取一次 token，不执行搜索 */
async function test() {
    const t0 = Date.now();
    try {
        const token = await getToken();
        const ok = !!token;
        return {ok, url: API, ms: Date.now() - t0, message: ok ? '' : '上游未返回 token'};
    } catch (e) {
        return {ok: false, url: API, ms: Date.now() - t0, message: e?.message || '探活失败'};
    }
}

export default {
    meta: {key: 'mipan', name: '觅盘', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', async () => ({class: [], filters: {}, list: []}));
        fastify.post('/test', test);
        fastify.get('/test', test);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', panPlay);
        fastify.post('/search', search);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
