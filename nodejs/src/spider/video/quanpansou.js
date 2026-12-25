/**
 * 全盘搜（quanpansou）
 *
 * 2026-12-09 重写：原实现是从上游 bundle 机械移植的混淆代码，缺失 dLr/mLr/pLr/lLr/xLr
 * 等多个函数（search/category/detail 一调用就报 "dLr is not defined"），且上游 quanpan.xyz
 * 全站 API 已 403。现改为干净的 merged_by_type 实现，上游指向同源 PanSou 部署。
 *
 * 2026-12-11 修：原来只写死 bus.wulii.eu.cc，实测该域名在本机 DNS 被污染到 198.20.0.139
 * （TLS 握手直接失败），而同一套 PanSou 后端在 so.111651.xyz 上是通的 —— 两个入口的
 * /api/health channels 列表完全一致，说明是同一实例的不同域名。
 * 现在改成多入口顺序兜底：第一个失败就换下一个，成功过的入口会被记住优先使用。
 *
 * 请求协议与本项目盘搜一致：POST /api/search {kw,...} -> {code:0,data:{merged_by_type}}。
 * 复用 pan.js 的统一网盘解析与去重键，播放/中转也走它。
 */
import req from '../../util/req.js';
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos, shareKey, buildVodLinks, panItemVodId, parsePanItemVodId} from '../../util/pan.js';
import {TIMEOUT_NORMAL, TIMEOUT_SLOW} from '../../util/timeouts.js';
import {sortFolders} from '../../util/folder-sort.js';

/**
 * 多入口，按顺序尝试：
 *   bus.wulii.eu.cc  原作者部署（部分网络环境 DNS 被污染，会快速 ECONNRESET）
 *   so.111651.xyz    同实例另一域名，实测可用（/api/health channels 列表完全一致）
 *
 * 不做「成功即记住」：曾经试过 preferIndex，结果一次偶然成功就把后续请求锁到最慢的入口，
 * 前一个明明可用反而不再尝试。第一个入口失败只要 ~0.3s，固定顺序的代价可以忽略。
 *
 * 曾经把 so.252035.xyz 也放进来当兜底，但它的 443 端口跑的是明文 HTTP 服务
 * （/api/health 返回 "plain HTTP request was sent to HTTPS port" 的 HTML），
 * 会让探活误判成"全部不可用"，已移除。
 */
const UPSTREAMS = [
    'https://bus.wulii.eu.cc',
    'https://so.111651.xyz',
];

/**
 * 兜底入口：JJ搜的 merged_by_type 接口。
 *
 * 上游「全盘搜」本身就是 PanSou 的一个前端，豆儿包里的同名源干脆直接用
 * JJ搜的接口出结果。这里照做：PanSou 两个入口全挂时，用 JJ搜顶上，
 * 返回结构完全一致（merged_by_type），后续分组/去重/解析逻辑不用改。
 */
const JJSou_API = 'https://jjsou.jjsou.com/api/search';
const JJSou_SITE = 'https://www.jjsou.com/';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const LIMIT = 30;

const cleanText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();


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

async function searchApi(kw, base = UPSTREAMS[0]) {
    try {
        const resp = await req.post(`${base}/api/search`, {kw}, {
            headers: {'User-Agent': UA, 'Content-Type': 'application/json',
                      Accept: 'application/json', Referer: `${base}/`},
            timeout: TIMEOUT_SLOW,
            proxy: false,
            validateStatus: () => true,
        });
        let data = resp.data;
        if (typeof data === 'string') {
            try { data = JSON.parse(data); } catch (_) { data = null; }
        }
        if (Number(data?.code) !== 0 || !data?.data?.merged_by_type) return null;
        return data.data.merged_by_type;
    } catch (e) {
        console.warn(`[quanpansou] ${base} 搜索失败:`, e?.message || e);
        return null;
    }
}

/**
 * JJ搜兜底：GET {api}?kw= -> {code:0,data:{merged_by_type}}。
 * 超时给得比 PanSou 宽一点：这个接口实测 5~10 秒，短超时只会白白失败。
 */
async function searchViaJjsou(kw) {
    try {
        const resp = await req.get(JJSou_API, {
            params: {kw},
            headers: {
                'User-Agent': UA,
                Referer: JJSou_SITE,
                Accept: 'application/json',
            },
            timeout: TIMEOUT_SLOW,
            proxy: false,
            validateStatus: () => true,
        });
        let data = resp.data;
        if (typeof data === 'string') {
            try { data = JSON.parse(data); } catch (_) { data = null; }
        }
        if (Number(data?.code) !== 0 || !data?.data?.merged_by_type) return null;
        return data.data.merged_by_type;
    } catch (e) {
        console.warn('[quanpansou] JJ搜兜底失败:', e?.message || e);
        return null;
    }
}

/**
 * 顺序尝试各入口，返回第一个有结果的。
 * 全失败返回 null —— 调用方据此区分"没结果"和"上游全挂"。
 */
async function searchBuckets(kw) {
    for (const base of UPSTREAMS) {
        const buckets = await searchApi(kw, base);
        if (buckets) {
            if (base !== UPSTREAMS[0]) console.log(`[quanpansou] 本次使用备用入口 ${base}`);
            return buckets;
        }
    }
    // PanSou 部署全挂：换 JJ搜同构接口，保证「全盘搜」还有结果
    const alt = await searchViaJjsou(kw);
    if (alt) {
        console.log('[quanpansou] PanSou 入口均不可用，已切换到 JJ搜兜底');
        return alt;
    }
    return null;
}

function makeFolder(name, links, panKey, remarks) {
    const info = getPanInfos().find((p) => p.key === panKey);
    return {
        vod_id: encodeId({name, links, scope: panKey || 'all'}),
        vod_name: name,
        sort_name: info?.name || '',
        vod_pic: info?.pic || '',
        vod_remarks: remarks,
        vod_tag: 'folder',
        vod_content: `全盘搜：${links.length} 条资源`,
    };
}

async function search(inReq) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword || '');
    if (!wd) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
    const buckets = await searchBuckets(wd);
    if (!buckets || typeof buckets !== 'object') return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};

    // 按网盘分组 + 统一去重（忽略提取码，有码优先），每组最多 LIMIT 条
    const groups = new Map();
    for (const [type, arr] of Object.entries(buckets)) {
        if (!Array.isArray(arr)) continue;
        for (const item of arr) {
            const raw = cleanText(item?.url);
            if (!raw) continue;
            const pan = panOf(raw, type);
            if (!pan) continue;
            const pwd = cleanText(item?.password);
            const entry = {url: withPwd(raw, pwd), title: cleanText(item?.note) || wd, pan: pan.key};
            if (!groups.has(pan.key)) groups.set(pan.key, new Map());
            const bucket = groups.get(pan.key);
            const key = shareKey(entry.url);
            const dup = bucket.get(key);
            if (!dup) {
                if (bucket.size < LIMIT) bucket.set(key, entry);
            } else if (pwd && !/[?&]pwd=/i.test(dup.url)) {
                bucket.set(key, entry); // 有码版本替换无码版本
            }
        }
    }

    const list = [];
    // 综合：各盘轮流取一条
    const keys = [...groups.keys()];
    const mixed = [];
    for (let i = 0; i < LIMIT; i += 1) {
        let added = false;
        for (const k of keys) {
            const entry = [...groups.get(k).values()][i];
            if (entry && !mixed.some((x) => shareKey(x.url) === shareKey(entry.url))) {
                mixed.push(entry);
                added = true;
            }
        }
        if (!added) break;
    }
    if (mixed.length) list.push(makeFolder(wd, mixed, '', `共 ${mixed.length} 条资源`));
    const agg = mixed.length ? list[0] : null;
    for (const [k, bucket] of groups) {
        const arr = [...bucket.values()];
        if (!arr.length) continue;
        const name = getPanInfos().find((p) => p.key === k)?.name || k;
        list.push(makeFolder(wd, arr, k, `共 ${arr.length} 条${name}链接`));
    }
    // 文件夹统一排序：综合置顶，其余网盘分组按名称自然排序
    return {page: 1, pagecount: 1, limit: list.length, total: list.length, list: sortFolders(list, {pinFirst: (it) => it === agg})};
}

async function category(inReq) {
    const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : (inReq.body?.id || inReq.body?.type_id);
    const pack = decodeId(raw);
    if (!pack) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
    const list = pack.links.map((link, i) => {
        const url = cleanText(typeof link === 'string' ? link : link?.url);
        const panKey = typeof link === 'string' ? '' : (link?.pan || '');
        const info = getPanInfos().find((p) => p.key === panKey);
        const vname = cleanText(typeof link === 'string' ? '' : link?.title) || `资源${i + 1}`;
        const panVodId = panItemVodId({url, title: vname, name: vname, pan: panKey});
        const entry = {
            vod_id: panVodId || encodeId({name: pack.name || '搜索结果', title: vname, scope: 'item', links: [link]}),
            vod_name: vname,
            vod_remarks: `${info?.name || '网盘'} · ${String(url).replace(/^https?:\/\//i, '').slice(0, 40)}`,
            vod_content: `全盘搜结果：${url}`,
        };
        const cardLinks = buildVodLinks([{url, password: (typeof link === 'object' ? (link?.password || link?.pwd) : '') || ''}]);
        if (cardLinks.length) entry.vod_links = cardLinks;
        return entry;
    }).filter((x) => x.vod_name);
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
        vod_name: cleanText(pack.title) || pack.name || '全盘搜资源',
        vod_content: pack.scope === 'item' ? String(links[0] || '') : `全盘搜：${links.length} 条资源`,
    };
    const itemVodLinks = buildVodLinks(links);
    if (itemVodLinks.length) vod.vod_links = itemVodLinks;
    if (!links.length) return {list: [vod]};
    const settled = await Promise.allSettled(links.map((url) => panDetail([url], inReq)));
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
        // 全部解析失败：不再伪造「资源1 = 原始分享链接」的假线路（点播放必定无地址），
        // 直接把失败原因和原链接展示出来，用户能判断是分享失效并换一条结果。
        const why = [...new Set(reasons)].filter(Boolean).slice(0, 3).join('；');
        vod.vod_remarks = '分享已失效';
        vod.vod_content = `分享链接已失效或解析失败${why ? `（${why}）` : ''}\n${links.join('\n')}`;
    }
    return {list: [vod]};
}

/** 轻量探活：先打上游 /api/health，全挂时再试 JJ搜兜底 */
async function test() {
    const t0 = Date.now();
    let lastErr = '';
    for (const base of UPSTREAMS) {
        try {
            const r = await req.get(`${base}/api/health`, {
                headers: {'User-Agent': UA}, timeout: TIMEOUT_NORMAL,
                proxy: false, validateStatus: () => true,
            });
            const body = typeof r.data === 'string' ? JSON.parse(r.data || '{}') : (r.data || {});
            const ok = r.status === 200 && (body.status === 'ok' || body.auth_enabled !== undefined);
            if (ok) return {ok: true, url: `${base}/`, ms: Date.now() - t0};
            lastErr = `HTTP ${r.status}`;
        } catch (e) {
            lastErr = e?.message || '探活失败';
        }
    }
    // PanSou 全挂：探一下 JJ搜兜底是否可用，可用就算这个源仍然健康
    const alt = await searchViaJjsou('test');
    if (alt && Object.keys(alt).length) {
        return {ok: true, url: JJSou_API, ms: Date.now() - t0, message: '已切换到 JJ搜兜底'};
    }
    return {ok: false, url: UPSTREAMS[0] + '/', ms: Date.now() - t0,
            message: lastErr || '所有入口均不可用'};
}

export default {
    meta: {key: 'quanpansou', name: '全盘搜', type: 3},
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
