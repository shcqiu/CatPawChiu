/**
 * JJ搜（勾勾网盘搜索）— 2026-12-11 修上游域名漂移
 *
 * 旧 runtime 版依赖 duanjutv.top/api/other/web_search，该服务已不可达；
 * 新版站点首页（www.jjsou.com）通过 window.SITE_CFG.upstreamHost 暴露真实接口。
 *
 * 注意：接口域名会换。2026-12-05 是 wpso.jjsou.com，2026-12-11 实测已返回
 * Cloudflare 1016（源站 DNS 失效），站点公布的新地址是 jjsou.jjsou.com。
 * 所以这里不再写死单一域名：默认用最新地址，失败时回主站读一次 upstreamHost 自动纠正。
 *
 *   GET https://jjsou.jjsou.com/api/search?kw=<关键词>
 *   -> {code:0, data:{total, merged_by_type:{quark:[{url,password,note,source}], ...}}}
 *
 * 结构与旧版 merged_by_type 一致，这里沿用 pansou 的结果组织方式：
 * 每类网盘一个文件夹，点进去是单条资源，详情走统一网盘解析。
 */
import axios from 'axios';
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos, shareKey, buildVodLinks, panItemVodId, parsePanItemVodId} from '../../util/pan.js';
import {TIMEOUT_LONG, TIMEOUT_SHORT} from '../../util/timeouts.js';
import {sortFolders} from '../../util/folder-sort.js';

const API_DEFAULT = 'https://jjsou.jjsou.com/api/search';
const SITE = 'https://www.jjsou.com/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const LIMIT = 30;

// 当前生效的接口地址；发现新地址后写回这里，后续请求直接用
let apiUrl = API_DEFAULT;

/**
 * 从站点首页读 SITE_CFG.upstreamHost。
 *
 * 只在默认地址失败时才调用，稳态零额外请求。首页里是 JSON 嵌在 HTML 中，
 * 斜杠被转义成 `\/`，取出来要先还原。
 */
async function discoverApi() {
    try {
        const r = await axios.get(SITE, {
            headers: {'User-Agent': UA},
            timeout: TIMEOUT_SHORT,
            proxy: false,
            validateStatus: () => true,
            transformResponse: [(x) => x],
        });
        const m = String(r.data || '').match(/upstreamHost[^:]{0,8}:\s*"([^"]+)"/);
        if (!m) return '';
        const url = m[1].replace(/\\\//g, '/').trim();
        return /^https?:\/\//i.test(url) ? url : '';
    } catch (_) {
        return '';
    }
}


const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const shortUrl = (url) => String(url || '').replace(/^https?:\/\//i, '').slice(0, 42);
// 去重键：忽略 pwd/password 等提取码，同分享不同码不重复（pan.js 统一实现）
const stripQuery = (url) => shareKey(url);

const TYPE_ALIAS = {
    quark: 'quark', baidu: 'baidu', uc: 'uc',
    aliyun: 'ali', ali: 'ali', alipan: 'ali',
    '115': '115', p115: '115',
    '123': '123', pan123: '123',
    tianyi: 'tianyi', ty: 'tianyi',
    mobile: 'yidong', yidong: 'yidong',
    guangya: 'guangyapan', guangyapan: 'guangyapan',
    xunlei: 'xunlei',
};

function panOf(url, type) {
    const pans = getPanInfos();
    const key = TYPE_ALIAS[String(type || '').trim().toLowerCase()];
    const byType = key && pans.find((p) => p.key === key);
    if (byType?.validator?.(url)) return byType;
    return pans.find((p) => p.validator?.(url)) || null;
}

function withPwd(url, pwd) {
    if (!url || !pwd || /[?&]pwd=/i.test(url)) return url;
    return `${url}${url.includes('?') ? '&' : '?'}pwd=${encodeURIComponent(pwd)}`;
}

const encodeId = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
function decodeId(raw) {
    const p = parsePanItemVodId(raw);
    if (p) {
        const links = Array.isArray(p.links) && p.links.length
            ? p.links
            : [{url: p.url, title: p.title || p.name || '', pan: p.pan || ''}];
        return {name: p.name || p.title || '搜索结果', title: p.title || p.name || '', scope: 'item', links};
    }
    try {
        const obj = JSON.parse(Buffer.from(String(raw || ''), 'base64url').toString('utf8'));
        return obj && Array.isArray(obj.links) ? obj : null;
    } catch (_) {
        return null;
    }
}

async function searchApi(kw, url = apiUrl) {
    try {
        const resp = await axios.get(url, {
            params: {kw},
            headers: {'User-Agent': UA, Referer: SITE, Accept: 'application/json'},
            timeout: TIMEOUT_LONG,
            proxy: false,
            validateStatus: () => true,
        });
        const data = typeof resp.data === 'string' ? JSON.parse(resp.data || '{}') : (resp.data || {});
        if (Number(data.code) !== 0 || !data?.data?.merged_by_type) return null;
        return data.data.merged_by_type;
    } catch (e) {
        console.warn('[jjsou] 搜索失败:', e?.message || e);
        return null;
    }
}

/**
 * 搜索 + 域名自愈：默认地址失败时回主站重新发现一次，成功就记住新地址。
 * 返回 null 表示彻底失败（调用方据此区分"没结果"和"上游挂了"）。
 */
async function searchBuckets(kw) {
    const first = await searchApi(kw);
    if (first) return first;
    const alt = await discoverApi();
    if (!alt || alt === apiUrl) return null;
    const again = await searchApi(kw, alt);
    if (again) {
        apiUrl = alt;
        console.log(`[jjsou] 接口地址已自动切换为 ${alt}`);
        return again;
    }
    return null;
}

function makeFolder(name, links, scope, remarks, sortName = '') {
    return {
        vod_id: encodeId({name, links, scope}),
        vod_name: name,
        sort_name: sortName,
        vod_remarks: remarks,
        vod_tag: 'folder',
        vod_content: `JJ搜：${links.length} 条资源`,
    };
}

async function search(inReq) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword);
    if (!wd) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};

    const buckets = await searchBuckets(wd);
    const list = [];
    const panNames = getPanInfos();

    // 综合：各盘轮流取一条
    const mixed = [];
    const keys = Object.keys(buckets || {});
    for (let i = 0; i < LIMIT; i += 1) {
        let added = false;
        for (const key of keys) {
            const arr = buckets[key];
            const item = Array.isArray(arr) ? arr[i] : null;
            if (!item) continue;
            const url = withPwd(cleanText(item.url), cleanText(item.password));
            if (!url) continue;
            const pan = panOf(url, key);
            if (!pan) continue;
            if (mixed.some((x) => stripQuery(x.url) === stripQuery(url))) continue;
            mixed.push({url, title: cleanText(item.note) || wd, pan: pan.key});
            added = true;
            if (mixed.length >= LIMIT) break;
        }
        if (!added) break;
    }
    if (mixed.length) list.push(makeFolder(wd, mixed, 'all', `共 ${mixed.length} 条资源`));
    const agg = mixed.length ? list[0] : null;

    for (const key of keys) {
        const arr = buckets[key];
        if (!Array.isArray(arr)) continue;
        const entries = [];
        for (const item of arr) {
            if (entries.length >= LIMIT) break;
            const url = withPwd(cleanText(item.url), cleanText(item.password));
            if (!url) continue;
            const pan = panOf(url, key);
            if (!pan) continue;
            if (entries.some((x) => stripQuery(x.url) === stripQuery(url))) continue;
            entries.push({url, title: cleanText(item.note) || wd, pan: pan.key});
        }
        if (!entries.length) continue;
        const name = panNames.find((p) => p.key === entries[0].pan)?.name || key;
        list.push(makeFolder(wd, entries, key, `共 ${entries.length} 条${name}链接`, name));
    }
    // 文件夹统一排序：综合置顶，其余网盘分组按名称自然排序
    return {page: 1, pagecount: 1, limit: list.length, total: list.length, list: sortFolders(list, {pinFirst: (it) => it === agg})};
}

function withTimeout(promise, ms) {
    let timer;
    const guard = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`解析超时 ${ms}ms`)), ms);
    });
    return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function category(inReq) {
    const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : (inReq.body?.id || inReq.body?.type_id);
    const pack = decodeId(raw);
    if (!pack) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
    const list = [];
    for (let i = 0; i < pack.links.length; i += 1) {
        const link = pack.links[i] || {};
        const url = cleanText(link.url);
        if (!url) continue;
        const panName = getPanInfos().find((p) => p.key === link.pan)?.name || '网盘';
        const vname = cleanText(link.title) || `资源${i + 1}`;
        const panVodId = panItemVodId({url, title: vname, name: vname, pan: link.pan || ''});
        const entry = {
            vod_id: panVodId || encodeId({name: pack.name || '搜索结果', title: vname, scope: 'item', links: [link]}),
            vod_name: vname,
            vod_remarks: `${panName} · ${shortUrl(url)}`,
            vod_content: `JJ搜结果：${url}`,
        };
        const cardLinks = buildVodLinks([{url, password: link.password || link.pwd || ''}]);
        if (cardLinks.length) entry.vod_links = cardLinks;
        list.push(entry);
    }
    // 资源列表保留上游原始顺序，不做名称重排
    return {page: 1, pagecount: 1, limit: list.length, total: list.length, list};
}

async function detail(inReq) {
    const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id;
    const pack = decodeId(raw);
    if (!pack) return {list: []};
    const links = pack.links.map((x) => cleanText(typeof x === 'string' ? x : x?.url)).filter(Boolean);
    const vod = {
        vod_id: String(raw),
        vod_name: cleanText(pack.title) || pack.name || 'JJ搜资源',
        vod_content: pack.scope === 'item' ? String(links[0] || '') : `JJ搜：${links.length} 条资源`,
    };
    const itemVodLinks = buildVodLinks(links);
    if (itemVodLinks.length) vod.vod_links = itemVodLinks;
    if (!links.length) return {list: [vod]};

    const settled = await Promise.allSettled(links.map((url) => withTimeout(panDetail([url], inReq), 15000)));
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

/** 轻量探活：用一个短词确认上游接口可用，不做真实大搜索（顺带触发域名自愈） */
async function test() {
    const t0 = Date.now();
    try {
        const buckets = await searchBuckets('test');
        const ok = !!buckets && typeof buckets === 'object' && Object.keys(buckets).length > 0;
        return {ok, url: apiUrl, ms: Date.now() - t0, message: ok ? '' : '上游无有效结果'};
    } catch (e) {
        return {ok: false, url: apiUrl, ms: Date.now() - t0, message: e?.message || '探活失败'};
    }
}

export default {
    meta: {key: 'jjsou', name: 'JJ搜', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', async () => ({class: [], filters: {}, list: []}));
        fastify.post('/test', test);
        fastify.get('/test', test);
        fastify.post('/category', category);
        fastify.post('/search', search);
        fastify.post('/detail', detail);
        fastify.post('/play', panPlay);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
