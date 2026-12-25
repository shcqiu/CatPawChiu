/**
 * 万盘（64.90.0.215:15151）— 网盘资源聚合搜索
 *
 * 站点只有一个 JSON 接口 /wanpan.php：
 *   {}                          首页分类 + 热门推荐
 *   {wd, pg}                    搜索，返回「网盘目录」文件夹（vod_id = 搜索token|片名|网盘key）
 *   {t, pg, type?}              展开目录：网盘资源列表，或片库分类海报列表
 *   {ids}                       用资源 token 换真实分享地址
 *
 * 客户端（Arcane）点开搜索结果的 folder 走的是 /detail（app.so 里没有 /category 字面量），
 * 原来的 detail 把「1111|片名|quark」当资源 token 去换地址，上游直接回空列表，
 * 所以目录点开是空白。现在 detail 自己识别目录 id 并列出里面的资源；
 * /category 保留给其它调用方，两边共用同一套分页逻辑。
 */
import req from '../../util/req.js';
import {detail as panDetail, play as panPlay, getPanInfos, buildVodLinks} from '../../util/pan.js';
import {sortFolders} from '../../util/folder-sort.js';

// 2026-12-09: 上游从裸 IP 改为可配置——默认仍用原地址，但支持在 /wanpan 里配置
//   {url: "http://...", urls: ["主", "备"]} 或分离字段 wanpan_url。
// 主地址失败/超时自动切备用；探活成功的地址会被记住优先使用。
const DEFAULT_BASE = 'http://64.90.0.215:15151';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
// 模块级 server 引用（插件注册时设置一次），让 api() 能读到配置，无需改动所有调用点
let currentServer = null;
// 运行时记忆：最近一次探测可用的地址（进程内有效）
let preferredBase = '';

/** 读配置里的候选地址列表：优先 urls[]，其次 url，最后默认地址 */
async function getBases() {
    const out = [];
    const add = (v) => {
        const s = String(v || '').trim().replace(/\/+$/, '');
        if (/^https?:\/\//i.test(s) && !out.includes(s)) out.push(s);
    };
    try {
        if (currentServer?.db) {
            const cfg = await currentServer.db.getObjectDefault('/wanpan', {}) || {};
            if (Array.isArray(cfg.urls)) cfg.urls.forEach(add);
            add(cfg.url);
            add(cfg.wanpan_url);
        }
    } catch (_) {}
    add(preferredBase);
    add(DEFAULT_BASE);
    return out;
}
// 上游没给 limit 时的兜底每页条数
const DEFAULT_PAGE_SIZE = 10;
// 回填真实地址的单条超时（比整页超时短，宁缺不卡）
const RESOLVE_TIMEOUT = 8000;

const PAN_ALIAS = {
    quark: 'quark', uc: 'uc', aliyun: 'ali', ali: 'ali', baidu: 'baidu',
    tianyi: 'tianyi', ty: 'tianyi', '123': '123', pan123: '123',
    xunlei: 'xunlei', '115': '115', mobile: 'yidong', yidong: 'yidong',
    guangyapan: 'guangyapan',
};
const PAN_KEYS = new Set(Object.values(PAN_ALIAS));

const cleanText = (s) => String(s || '').replace(/\s+/g, ' ').trim();

const encodeId = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
function decodeId(raw) {
    try {
        const obj = JSON.parse(Buffer.from(String(raw || ''), 'base64url').toString('utf8'));
        return obj && typeof obj === 'object' ? obj : null;
    } catch (_) {
        return null;
    }
}

async function api(params, timeout = 25000) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
        if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
    }
    const bases = await getBases();
    for (const base of bases) {
        try {
            const resp = await req.get(`${base}/wanpan.php?${qs.toString()}`, {
                headers: {'User-Agent': UA, Accept: 'application/json', Referer: base + '/'},
                timeout,
                proxy: false,
                validateStatus: () => true,
            });
            let data = resp.data;
            if (typeof data === 'string') {
                try { data = JSON.parse(data); } catch (_) { data = null; }
            }
            if (resp.status === 200 && data && typeof data === 'object') {
                // 探活成功：记住该地址，后续请求优先走它
                if (preferredBase !== base) preferredBase = base;
                return data;
            }
        } catch (e) {
            console.warn('[wanpan] 地址失败，尝试备用:', base, e?.message || e);
        }
    }
    return {};
}

/** 根据 URL / 上游网盘标记找本项目网盘 key */
function panKeyOf(url, hint) {
    const pans = getPanInfos();
    const aliasKey = PAN_ALIAS[String(hint || '').trim().toLowerCase()];
    const byHint = aliasKey && pans.find((p) => p.key === aliasKey);
    if (byHint?.validator?.(url)) return byHint.key;
    return pans.find((p) => p.validator?.(url))?.key || aliasKey || '';
}

/** 目录 id 形如「1111|片名|网盘key」，上游搜索返回的 folder 就是这个形状 */
function isFolderId(raw) {
    const parts = String(raw || '').split('|');
    if (parts.length < 3) return false;
    const key = PAN_ALIAS[parts[parts.length - 1].trim().toLowerCase()] || '';
    return PAN_KEYS.has(key);
}

function panKeyFromFolder(id) {
    const parts = String(id || '').split('|');
    if (parts.length < 3) return '';
    const key = PAN_ALIAS[parts[parts.length - 1].trim().toLowerCase()] || '';
    return PAN_KEYS.has(key) ? key : '';
}

/** 上游 vod_play_url 形如「虎虎搜索$https://pan.quark.cn/s/xxx」 */
function realShareUrl(text) {
    const parts = String(text || '').split('$');
    return parts.length > 1 ? parts.slice(1).join('$') : '';
}

/** 目录里的每个资源都要编码 token + 网盘 key，下一层 detail 才能换真实地址 */
function packFolderItems(rawList, panKey) {
    const list = Array.isArray(rawList) ? rawList : [];
    if (!panKey) return list;
    return list.map((it) => ({
        ...it,
        vod_id: encodeId({id: it?.vod_id, pan: panKey, name: it?.vod_name}),
    }));
}

/**
 * 把上游「目录」接口的回包整理成分页结构。
 * 上游 {t} 只回 list/page/total，没有 pagecount；按 total/limit 补算，
 * 否则客户端拿到 pagecount=1，后面 20 多页资源永远翻不到。
 */
function folderResult(data, page, panKey) {
    // 目录内是资源条目，保留上游原始顺序；搜索页的网盘分组 folder 卡片才做名称排序
    const list = packFolderItems(data?.list, panKey);
    const limit = Number(data?.limit) || list.length || DEFAULT_PAGE_SIZE;
    const total = Number(data?.total) || list.length;
    const pagecount = Number(data?.pagecount) || Math.max(1, Math.ceil(total / (limit || DEFAULT_PAGE_SIZE)));
    return {
        page: Number(data?.page) || page,
        pagecount,
        limit,
        total,
        list,
    };
}

/**
 * 把一条资源 token 换成真正可播放的线路：
 * 上游 {ids} 只给「虎虎搜索$分享链接」，直接塞进 vod_play_url 点播放必失败
 * （播放接口要的是夸克 shareId*stoken*fid… 这类文件 ID，不是分享页 URL）。
 * 所以这里再交给统一网盘解析 panDetail，产出「夸克原画$文件名$ID#…」这类真实线路。
 */
async function resolvePlay(vodId, inReq) {
    const pack = decodeId(vodId);
    const id = pack?.id || String(vodId || '').trim();
    if (!id) return {pack: null, item: null, shareUrl: '', froms: '', urls: '', error: '资源标识无效'};
    const data = await api({ids: id}, RESOLVE_TIMEOUT);
    const item = (Array.isArray(data.list) ? data.list : [])[0] || null;
    if (!item) return {pack, item: null, shareUrl: '', froms: '', urls: '', error: '上游未返回该资源'};
    const shareUrl = (realShareUrl(item.vod_play_url) || String(item.vod_play_url || '').replace(/^[^$]*\$/, '')).trim();
    if (!shareUrl) return {pack, item, shareUrl: '', froms: '', urls: '', error: '上游未返回分享地址'};
    try {
        const r = await panDetail([shareUrl], inReq);
        if (r?.froms && r?.urls) return {pack, item, shareUrl, froms: r.froms, urls: r.urls, error: ''};
        const reasons = (r?.errors || []).map((e) => e?.message).filter(Boolean);
        return {
            pack, item, shareUrl, froms: '', urls: '',
            error: [...new Set(reasons)].slice(0, 3).join('；') || '未解析到可播放文件',
        };
    } catch (e) {
        return {pack, item, shareUrl, froms: '', urls: '', error: e?.message || '解析失败'};
    }
}

async function home() {
    const data = await api({});
    const list = Array.isArray(data.list) ? data.list : [];
    return {
        class: Array.isArray(data.class) ? data.class : [],
        filters: {},
        list,
    };
}

async function category(inReq) {
    const body = inReq.body || {};
    const id = String(Array.isArray(body.id) ? body.id[0] : (body.id || body.type_id || body.categoryId || ''));
    const page = Math.max(1, Number.parseInt(body.page, 10) || 1);
    if (!id) return {page, pagecount: 1, list: []};

    const panKey = panKeyFromFolder(id);
    const data = await api(panKey ? {t: id, pg: page, type: id.split('|').pop()} : {t: id, pg: page});
    return folderResult(data, page, panKey);
}

async function search(inReq) {
    const wd = cleanText(inReq.body?.wd || inReq.body?.keyword || '');
    const page = Math.max(1, Number.parseInt(inReq.body?.page, 10) || 1);
    if (!wd) return {page, pagecount: 1, list: []};
    const data = await api({wd, pg: page});
    const list = (Array.isArray(data.list) ? data.list : [])
        .filter((it) => it?.vod_id && !String(it.vod_id).includes('没有获取到资源'))
        .map((it) => {
            // 搜索结果的 folder 卡片 vod_name 都是关键词，真正的文件夹名（网盘名）放进 sort_name 供统一排序
            const panName = getPanInfos().find((p) => p.key === panKeyFromFolder(it.vod_id))?.name
                || cleanText(it.vod_remarks).split('·')[0].trim();
            return panName ? {...it, sort_name: panName} : it;
        });
    const limit = Number(data.limit) || list.length || DEFAULT_PAGE_SIZE;
    const total = Number(data.total) || list.length;
    return {
        page,
        // 上游搜索只有第一页（pg>1 直接回空），固定 1 页，避免客户端翻出空页
        pagecount: Number(data.pagecount) || 1,
        limit,
        total,
        list: sortFolders(list),
    };
}

async function detail(inReq) {
    const raw = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id;
    const page = Math.max(1, Number.parseInt(inReq.body?.page, 10) || 1);

    // 点开搜索结果的「网盘目录」：列出目录里面的资源
    if (isFolderId(raw)) {
        const panKey = panKeyFromFolder(raw);
        const data = await api({t: String(raw), pg: page, type: String(raw).split('|').pop()});
        const result = folderResult(data, page, panKey);
        // 兼容把目录 detail 当详情页（只取 list[0] 线路）的客户端：只给首条解析真实可播线路，
        // 不给整页 10 条资源逐条打网盘接口（既慢又容易触发上游限流）。
        // Arcane 点具体某条资源时还会再请求 item detail，那时才解析那一条。
        if (result.list[0]) {
            const first = await resolvePlay(result.list[0].vod_id, inReq).catch(() => null);
            if (first?.froms && first?.urls) {
                result.list[0] = {...result.list[0], vod_play_from: first.froms, vod_play_url: first.urls};
            }
        }
        return result;
    }

    const res = await resolvePlay(raw, inReq);
    const item = res.item;
    if (!item) return {list: []};

    const pack = res.pack;
    const url = res.shareUrl;
    const remarks = cleanText(item.vod_remarks);
    const key = panKeyOf(url, pack?.pan || remarks.split('-')[0]);
    const panInfo = getPanInfos().find((p) => p.key === key);

    const vod = {
        vod_id: String(raw),
        vod_name: cleanText(item.vod_name) || pack?.name || '万盘资源',
        vod_pic: cleanText(item.vod_pic),
        vod_remarks: remarks,
        vod_content: cleanText(item.vod_content) || '万盘网盘资源',
    };
    const itemVodLinks = buildVodLinks(url ? [url] : []);
    if (itemVodLinks.length) vod.vod_links = itemVodLinks;
    if (res.froms && res.urls) {
        vod.vod_play_from = res.froms;
        vod.vod_play_url = res.urls;
    } else {
        // 全部解析失败：不再伪造「资源 = 原始分享链接」的假线路（点播放必定无地址），
        // 明确告诉用户是失效还是网盘未启用/不支持，并保留原分享地址方便复制。
        const supported = Boolean(panInfo);
        vod.vod_remarks = supported ? '分享已失效' : '暂不支持';
        vod.vod_content = `${supported ? '分享链接已失效或解析失败' : '该网盘暂不支持在线播放'}${res.error ? `（${res.error}）` : ''}${url ? `\n${url}` : ''}`;
    }
    return {list: [vod]};
}

async function play(inReq) {
    const body = inReq.body || {};
    const id = String(body.id || '').trim();
    if (!/^https?:\/\//i.test(id)) return panPlay(inReq);

    // 兼容旧数据/外部调用仍传分享地址：先解析成文件 ID，再交给统一播放逻辑
    const oldFlag = body.flag;
    try {
        const r = await panDetail([id], inReq);
        const firstUrl = String(r?.urls || '').split('$$$')[0]?.split('#')[0] || '';
        const playId = firstUrl.includes('$') ? firstUrl.split('$').slice(1).join('$') : '';
        const playFlag = String(r?.froms || '').split('$$$')[0] || '';
        if (playId && playFlag) {
            body.id = playId;
            body.flag = playFlag;
            const result = await panPlay(inReq);
            const hasUrl = Array.isArray(result?.url) ? result.url.length > 0 : Boolean(result?.url);
            if (hasUrl) return result;
        }
        const reasons = (r?.errors || []).map((e) => e?.message).filter(Boolean);
        return {parse: 0, url: [], error: [...new Set(reasons)].slice(0, 2).join('；') || '该分享无法播放'};
    } finally {
        body.id = id;
        body.flag = oldFlag;
    }
}

/** 轻量探活：打首页空查询，确认至少一个候选地址可用 */
async function test() {
    const t0 = Date.now();
    const bases = await getBases();
    const data = await api({}, 10000);
    const ok = !!(data && (Array.isArray(data.list) || Array.isArray(data.class) || data.pagecount !== undefined));
    return {ok, url: preferredBase || bases[0] || '', ms: Date.now() - t0,
            message: ok ? '' : '所有候选地址均不可用'};
}

export default {
    meta: {key: 'wanpan', name: '万盘', type: 3},
    api: async (fastify) => {
        // 保存 server 引用供 api() 读配置（fastify 实例上挂了 db）
        currentServer = fastify.server || fastify;
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/test', test);
        fastify.get('/test', test);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};