/**
 * 盘搜 — 按 merged_by_type 分组模式实现
 *
 * 2026-12-08：从 `{kw,res:'results'} -> data.results` 的扁平模式，
 * 换成 `channels/plugins/cloud_types -> data.merged_by_type` 的分组模式：
 *   - 请求体带 channels(111) / plugins(65) / cloud_types(12)，服务端按网盘类型分组并去重，
 *     实测全量配置搜一个词 2~3s 返回 267 条、8 个分组，比默认全量搜索快得多；
 *   - search 时把 merged_by_type 存进内存缓存，只下发「短 token」当 vod_id
 *     （pansou_group@@@类型@@@关键词@@@searchToken），不再把 30 条链接塞进 base64（原先实测 17KB）；
 *   - category 用 token 从缓存取回分组数据，展开成资源列表；
 *   - detail 仍走本项目的统一网盘解析 panDetail。
 *
 * API 的两种响应模式互不兼容：
 *   带 channels/plugins/cloud_types 数组 -> data.merged_by_type（本文件采用）
 *   带 res:'results'                    -> data.results（旧实现，已弃用）
 */
import req from '../../util/req.js';
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos, shareKey, buildVodLinks, panItemVodId, parsePanItemVodId} from '../../util/pan.js';
import {TIMEOUT_SLOW} from '../../util/timeouts.js';
import {sortFolders} from '../../util/folder-sort.js';

export const DEFAULT_URL = 'https://so.111651.xyz/';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
// 两台后端是同一套盘搜服务，主站偶发 400/限流时自动换备用域名
const FALLBACK_URLS = ['https://so.252035.xyz/'];

/** 默认频道 / 插件 / 网盘类型（配置端可覆盖） */
export const DEFAULT_CHANNELS = ["tgsearchers7","Aliyun_4K_Movies","yunpanx","yp123pan","yunpanxunlei","tianyifc","peccxinpd","gotopan","PanjClub","baicaoZY","MCPH02","MCPH03","bdwpzhpd","Q66Share","ucwpzy","shareAliyun","Quark_Movies","XiangxiuNBB","ucquark","xx123pan","yingshifenxiang123","zyfb123","Lsp115","taoxgzy","Channel_Shares_115","vip115hot","wp123zy","yunpan139","yunpan189","yunpanuc","yydf_hzl","leoziyuan","yoyokuakeduanju","TG654TG","QukanMovie","yeqingjie_GJG666","movielover8888_film3","Baidu_netdisk","D_wusun","FLMdongtianfudi","KaiPanshare","rjyxfx","PikPak_Share_Channel","newproductsourcing","QuarkFree","yunpanNB","kkdj001","xxzlzn","pxyunpanxunlei","jxwpzy","kuakedongman","xiangnikanj","solidsexydoll","guoman4K","zdqxm","kduanju","cilidianying","CBduanju","SharePanFilms","dzsgx","BooksRealm","douerpan","Netdisk_Movies","yunpanquark","ciliziyuanku","jzmm_123pan","wpan8","mqte5","regengguangya","regeng115","regeng123","yy80986098","pan_guangya","guangyapan_episode","guangya_hdhive","guangyapindao","quark_res","domgmingapk","dianying4k","tgbokee","ucshare","gokuapan","WFYSFX03","gimy100","gimy115iso","fcij5","xvth5","xuexiziliaobaibaoku","phzvip","jdbigdiscount","youxigs","zhoulanziyuan","seedhub_pro","jnjy_5","xxziliao","wpzyk","ruanjianfenxiang77","jpnd5","XunLeiPinDao","a123fxme","WPpindao","kuyupan","djya5","zh_vip","gdsharing","guangyaya2026","alyp_17362","baidyunpan","yunpans","rbzhwpzy","Panzi88com"];
export const DEFAULT_PLUGINS = ["diduan","jutoushe","labi","libvio","lou1","susu","wanou","zhizhen","aipan","clxiong","djgou","duoduo","dyyj","dyyjpro","haitunsou","hdmoli","huban","jsnoteclub","lingjisp","meitizy","miosou","muou","nsgame","ouge","quarkres","quarktv","shandian","ting77","xiaokupan","yunsou","5266ys","btbtlb","cldi","clmao","cyg","duanjuw","dy4k","dygang","feikuai","gaoqing888","gying","hunhepan","ikantv","kkv","leso","melost","nyaa","panlian","pansearch","qqpd","quark4k","quarksoo","sousou","thepiratebay","weibo","xb6v","xiaoyu","xiaozhang","yingso","yulinshufa","yunso","zlxapp","zxzj","rrbt","u3c3"];
export const DEFAULT_CLOUD_TYPES = ["quark","uc","aliyun","baidu","xunlei","tianyi","mobile","123","115","pikpak","magnet","ed2k"];

// 网盘类型别名归一（请求 cloud_types 用服务端认识的名字）
const TYPE_ALIAS = {
    ali: 'aliyun', alipan: 'aliyun', a189: 'tianyi', 189: 'tianyi', tianyi: 'tianyi',
    yidong: 'mobile', a139: 'mobile', cmcc: 'mobile', mobile: 'mobile',
    '123': '123', pan123: '123', '123pan': '123',
    a115: '115', pan115: '115', '115': '115',
    thunder: 'xunlei', xunlei: 'xunlei', guangyapan: 'guangya', guangya: 'guangya',
    quark: 'quark', uc: 'uc', baidu: 'baidu', pikpak: 'pikpak', magnet: 'magnet', ed2k: 'ed2k',
};
// 服务端 cloud type -> 本项目 pan key
const CLOUD_TO_PAN = {
    aliyun: 'ali', mobile: 'yidong', '123': '123', '115': '115',
    guangya: 'guangyapan', tianyi: 'tianyi', xunlei: 'xunlei',
    quark: 'quark', uc: 'uc', baidu: 'baidu', pikpak: '', magnet: '', ed2k: '',
};

const cleanText = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

export function normalizeUrl(raw) {
    let s = cleanText(raw);
    if (!s) return DEFAULT_URL;
    if (s.startsWith('//')) s = `https:${s}`;
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    try {
        const u = new URL(s);
        if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return DEFAULT_URL;
        const path = String(u.pathname || '').replace(/\/+$/, '');
        return `${u.origin}${path}/`;
    } catch (_) {
        return DEFAULT_URL;
    }
}

const splitCfg = (v, fallback) => {
    const arr = Array.isArray(v) ? v : String(v || '').split(',');
    const out = arr.map((x) => cleanText(x)).filter(Boolean);
    return out.length ? out : fallback.slice();
};

/** 配置读写沿用 /pansou，兼容旧 url 字段与 channels/plugins/cloudTypes */
export async function getConfig(server) {
    let cfg = {};
    try {
        cfg = (await server?.db?.getObjectDefault('/pansou', {})) || {};
    } catch (_) {}
    const raw = cfg.pansou_url || cfg.url || server?.config?.pansou?.url || DEFAULT_URL;
    return {
        url: normalizeUrl(raw),
        channels: splitCfg(cfg.channels, DEFAULT_CHANNELS),
        plugins: splitCfg(cfg.plugins, DEFAULT_PLUGINS),
        cloudTypes: splitCfg(cfg.cloudTypes, DEFAULT_CLOUD_TYPES),
    };
}

/** 兼容旧调用：只取 API 地址 */
export async function getApiUrl(server) {
    return (await getConfig(server)).url;
}

const normType = (t) => TYPE_ALIAS[String(t || '').trim().toLowerCase()] || String(t || '').trim().toLowerCase();

// ── 内存缓存：search 存 merged_by_type，category 用 token 取回 ──────────────
const GROUP_PREFIX = 'pansou_group@@@';
const CACHE_TTL = 5 * 60 * 1000;
const CACHE_MAX = 30;
const groupCache = new Map(); // token -> {merged, expiresAt}

function tokenOf(cloudType, keyword, searchToken) {
    return `${GROUP_PREFIX}${encodeURIComponent(cloudType)}@@@${encodeURIComponent(keyword)}@@@${encodeURIComponent(searchToken)}`;
}

function parseToken(raw) {
    const s = String(raw || '');
    if (!s.startsWith(GROUP_PREFIX)) return null;
    const parts = s.slice(GROUP_PREFIX.length).split('@@@');
    if (parts.length < 2) return null;
    try {
        return {
            cloudType: decodeURIComponent(parts[0] || ''),
            keyword: decodeURIComponent(parts[1] || ''),
            searchToken: decodeURIComponent(parts[2] || ''),
        };
    } catch (_) {
        return null;
    }
}

function cachePut(merged) {
    const token = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    groupCache.set(token, {merged, expiresAt: Date.now() + CACHE_TTL});
    while (groupCache.size > CACHE_MAX) groupCache.delete(groupCache.keys().next().value);
    return token;
}

function cacheGet(token) {
    const hit = groupCache.get(token);
    if (!hit) return null;
    if (hit.expiresAt <= Date.now()) {
        groupCache.delete(token);
        return null;
    }
    return hit.merged;
}

function normalizeShareUrl(raw) {
    const s = cleanText(raw).replace(/\\+/g, '');
    if (!s) return '';
    if (s.startsWith('//')) return `https:${s}`;
    if (/^(https?:|magnet:|ed2k:)/i.test(s)) return s;
    return `https://${s}`;
}

function passwordOf(link) {
    let pwd = cleanText(link?.password);
    if (!pwd) {
        const m = String(link?.url || '').match(/[?&]pwd=([^&#]+)/i);
        if (m) {
            try { pwd = decodeURIComponent(m[1]); } catch (_) { pwd = m[1]; }
        }
    }
    return pwd;
}

function withPwd(url, pwd) {
    if (!url || !pwd || /[?&]pwd=/i.test(url)) return url;
    return `${url}${url.includes('?') ? '&' : '?'}pwd=${encodeURIComponent(pwd)}`;
}

/** merged_by_type 里一条链接 -> 本项目的 pan key（以 URL 识别为准，服务端 type 只做参考） */
function panOf(url, cloudType) {
    const pans = getPanInfos();
    const wanted = CLOUD_TO_PAN[normType(cloudType)];
    const byType = wanted && pans.find((p) => p.key === wanted);
    if (byType?.validator?.(url)) return byType;
    return pans.find((p) => p.validator?.(url)) || null;
}

/** searchApi：带 channels/plugins/cloud_types，读 data.merged_by_type；主备域名 fallback */
async function searchApi(kw, cfg) {
    const body = {kw};
    if (cfg.channels.length) body.channels = cfg.channels;
    if (cfg.plugins.length) body.plugins = cfg.plugins;
    if (cfg.cloudTypes.length) body.cloud_types = cfg.cloudTypes;

    const urls = [cfg.url, ...FALLBACK_URLS.map(normalizeUrl).filter((u) => u !== cfg.url)];
    for (const base of urls) {
        try {
            const resp = await req.post(`${base}api/search`, body, {
                headers: {
                    'User-Agent': UA,
                    'Content-Type': 'application/json',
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
            if (data?.code === 0 && data?.data && typeof data.data.merged_by_type === 'object') {
                return data.data.merged_by_type;
            }
            console.warn('[pansou] 搜索返回异常:', base, resp.status, data?.code ?? '', data?.message || '');
        } catch (e) {
            console.warn('[pansou] 搜索失败:', base, e?.message || e);
        }
    }
    return null;
}

/**
 * /search：把 merged_by_type 存缓存，按网盘类型下发分类文件夹。
 * vod_id 是短 token，不再内嵌链接。
 */
async function search(inReq) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword || '');
    if (!wd) return {page: 1, pagecount: 1, list: []};
    const page = Number(inReq.body?.page) || 1;
    if (page > 1) return {page, pagecount: 1, list: []};

    const cfg = await getConfig(inReq.server);
    const merged = await searchApi(wd, cfg);
    if (!merged) return {page: 1, pagecount: 1, list: []};

    const pans = getPanInfos();
    const searchToken = cachePut(merged);
    const list = [];
    for (const [cloudType, arr] of Object.entries(merged)) {
        if (!Array.isArray(arr) || !arr.length) continue;
        const type = normType(cloudType);
        const panKey = CLOUD_TO_PAN[type];
        const panInfo = pans.find((p) => p.key === panKey);
        const name = panInfo?.name || cloudType;
        const pic = panInfo?.pic || '';
        const id = tokenOf(cloudType, wd, searchToken);
        list.push({
            vod_id: id,
            vod_name: name,
            vod_pic: pic,
            vod_remarks: `${arr.length} 条结果`,
            vod_tag: 'folder',
            type_id: 'pan_category',
            type_name: '网盘分类',
            panType: type,
            cate: {id, name},
        });
    }
    // 文件夹统一排序：网盘分类按名称自然排序
    return {page: 1, pagecount: 1, list: sortFolders(list)};
}

/**
 * /category：短 token 从缓存取回 merged_by_type 的某一组，展开成资源列表。
 * 按封面 URL 去重，vod_id 是链接列表的 base64url。
 */
async function category(inReq) {
    const raw = Array.isArray(inReq.body?.id)
        ? inReq.body.id[0]
        : (inReq.body?.id || inReq.body?.type_id || inReq.body?.categoryId);
    const token = parseToken(raw);
    if (!token) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
    const page = Number(inReq.body?.page) || 1;
    if (page > 1) return {page, pagecount: 1, limit: 0, total: 0, list: []};

    let merged = cacheGet(token.searchToken);
    if (!merged) {
        // 缓存过期：按原参数重搜一次
        const cfg = await getConfig(inReq.server);
        merged = await searchApi(token.keyword, cfg);
        if (!merged) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
    }
    let arr = merged[token.cloudType] || merged[normType(token.cloudType)] || [];
    if (!Array.isArray(arr)) arr = [];

    const byPic = new Map();
    for (const item of arr) {
        const url = normalizeShareUrl(item?.url || item?.URL);
        if (!url) continue;
        const image = Array.isArray(item?.images) && item.images.length ? cleanText(item.images[0]) : '';
        const key = image || url;
        let bucket = byPic.get(key);
        if (!bucket) {
            bucket = {
                links: [],
                pic: image,
                title: cleanText(String(item?.note || '').replace(/^(名称[：:])/, '')) || token.keyword,
                source: cleanText(item?.source || ''),
            };
            byPic.set(key, bucket);
        }
        const pwd = passwordOf(item);
        const withCode = withPwd(url, pwd);
        // 同分享（忽略提取码）只留一条；已有无码版本时优先替换成带码版本
        const sKey = shareKey(withCode);
        const dup = bucket.links.findIndex((x) => shareKey(x) === sKey);
        if (dup >= 0) {
            if (pwd && !/[?&]pwd=/i.test(bucket.links[dup])) bucket.links[dup] = withCode;
        } else {
            bucket.links.push(withCode);
        }
    }

    const list = [];
    for (const bucket of byPic.values()) {
        const id = Buffer.from(JSON.stringify({name: bucket.title, links: bucket.links}), 'utf8').toString('base64url');
        const pans = [...new Set(bucket.links.map((x) => panOf(x, token.cloudType)?.name).filter(Boolean))].join('/');
        const source = bucket.source.replace(/^(tg:|plugin:)/, '');
        // 列表页原生盘检只从 panitem:// vod_id 读分享链接；bucket 多链接存入 links 供点击 detail 还原全部线路
        const panVodId = panItemVodId({
            url: bucket.links[0], title: bucket.title, name: bucket.title,
            pan: token.cloudType || '', links: bucket.links,
        });
        const entry = {
            vod_id: panVodId || id,
            vod_name: bucket.title,
            vod_pic: bucket.pic,
            vod_remarks: `${pans}${source ? ' · ' + source : ''}`,
            vod_content: `盘搜：${bucket.links.length} 条线路`,
        };
        const cardLinks = buildVodLinks(bucket.links);
        if (cardLinks.length) entry.vod_links = cardLinks;
        list.push(entry);
    }
    // 资源列表保持上游原始顺序：上游按相关度/收录顺序排，前几条通常是有效分享；
    // 按名称重排会把符号/数字开头的失效链接顶到最前面（曾导致点进去全是「分享已取消」）
    return {page, pagecount: 1, limit: list.length, total: list.length, list};
}

/** 单条解析兜底超时：网盘接口偶尔不回包，不能让整页 detail 一直挂着 */
function withTimeout(promise, ms) {
    let timer;
    const guard = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`解析超时 ${ms}ms`)), ms);
    });
    return Promise.race([promise, guard]).finally(() => clearTimeout(timer));
}

async function detail(inReq) {
    const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id;
    const s = String(raw || '');
    let pack = null;
    const panObj = parsePanItemVodId(s);
    if (panObj) {
        const rawLinks = Array.isArray(panObj.links) && panObj.links.length ? panObj.links : [panObj.url];
        pack = {name: panObj.name || panObj.title || '搜索结果', links: rawLinks};
    } else {
        try {
            pack = JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));
        } catch (_) {
            // 兼容旧版「链接1|链接2」的 id
            if (/^https?:\/\//i.test(s)) pack = {name: '搜索结果', links: s.split('|')};
        }
    }
    const links = Array.isArray(pack?.links)
        ? pack.links.map((x) => (typeof x === 'string' ? x : x?.url)).filter(Boolean)
        : [];
    const vod = {
        vod_id: s,
        vod_name: cleanText(pack?.name) || '盘搜搜索结果',
        vod_content: links[0] || '盘搜搜索结果',
    };
    const itemVodLinks = buildVodLinks(links);
    if (itemVodLinks.length) vod.vod_links = itemVodLinks;
    if (!links.length) return {list: [vod]};

    const settled = await Promise.allSettled(
        links.map((link) => withTimeout(panDetail([link], inReq), 15000))
    );
    const froms = [];
    const urls = [];
    const seen = new Map();
    const reasons = [];
    for (const r of settled) {
        if (r.status !== 'fulfilled' || !r.value) {
            reasons.push(r.reason?.message || '解析超时');
            continue;
        }
        for (const e of (r.value.errors || [])) {
            if (e?.message) reasons.push(e.message);
        }
        if (!r.value?.froms || !r.value?.urls) continue;
        const fList = String(r.value.froms).split('$$$');
        const uList = String(r.value.urls).split('$$$');
        for (let i = 0; i < fList.length; i += 1) {
            const name = fList[i];
            const n = (seen.get(name) || 0) + 1;
            seen.set(name, n);
            froms.push(n > 1 ? `${name}-${n}` : name);
            urls.push(uList[i] || '');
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

/** 轻量探活：用短词确认上游可用（含主备地址切换），不做真实大搜索 */
async function test(server) {
    const t0 = Date.now();
    // 之前这里跑的是真实 searchApi('test')：等于每次体检都发一次全量搜索，
    // 上游 12~18s 才回，批量体检必然超时，看着像源挂了。
    // 探活只关心「上游还活着」，打 /api/health 就够。
    try {
        const cfg = await getConfig(server);
        const bases = [cfg.url, ...FALLBACK_URLS.map(normalizeUrl)]
            .filter((u, i, arr) => u && arr.indexOf(u) === i);
        let lastErr = '';
        for (const base of bases) {
            try {
                const r = await req.get(`${base}api/health`, {
                    headers: {'User-Agent': UA, Accept: 'application/json'},
                    timeout: 8000,
                    proxy: false,
                    validateStatus: () => true,
                });
                let body = r.data;
                if (typeof body === 'string') {
                    try { body = JSON.parse(body); } catch (_) { body = null; }
                }
                // PanSou 的 /api/health 返回 {status:'ok', auth_enabled:...}；
                // 个别部署只回 auth_enabled，两种都认。
                const ok = r.status === 200 && (body?.status === 'ok' || body?.auth_enabled !== undefined);
                if (ok) return {ok: true, url: base, ms: Date.now() - t0};
                lastErr = `HTTP ${r.status}`;
            } catch (e) {
                lastErr = e?.message || '探活失败';
            }
        }
        return {ok: false, url: cfg.url, ms: Date.now() - t0, message: lastErr || '所有入口均不可用'};
    } catch (e) {
        return {ok: false, url: '', ms: Date.now() - t0, message: e?.message || '探活失败'};
    }
}

export default {
    meta: {key: 'pansou', name: '盘搜', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', async () => ({class: [], filters: {}, list: []}));
        const t = async (req) => test(req.server);
        fastify.post('/test', t);
        fastify.get('/test', t);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', panPlay);
        fastify.post('/search', search);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', panProxy);
    },
};
