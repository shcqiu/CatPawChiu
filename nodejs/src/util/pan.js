import { IOS_UA, isEmpty} from './misc.js';
import * as Ali from './ali.js';
import * as Quark from './quark.js';
import * as UC from './uc.js';
import {Cloud, initCloud} from "./cloud.js";
import {Yun, initYun} from "./yun.js";
import {initPan123Cloud, Pan} from "./pan123.js";
import * as Y115 from './115.js';
import * as Baidu from './baidu.js';
import {videosHandle} from "./utils.js";
import * as Gy from './guangyapan-share.js';
import {is115Link, is123Link, isAliLink, isBaiduLink, isQuarkLink, isTyLink, isUcLink, isYdLink} from "./linkDetect.js";
import {settledLimit} from './limit.js';
import {panPlayMode, PAN_MODE_LABEL} from './play-mode.js';

// getPanName 由 src/index.js 在启动时挂到 globalThis；独立实例/测试环境未注入时给个同步兜底，
// 避免裸调用 ReferenceError（线上仍优先用注入的中文显示名）。
const getPanName = (key) => {
    try { return globalThis.getPanName?.(key) || key; } catch (e) { return key; }
};

export { isEmpty };
export const ua = IOS_UA;

/**
 * 搜索结果去重键：忽略提取码（pwd/password）与片段，只保留分享本体。
 * 各搜索源统一用它，避免同一分享因「带码/不带码」被当成两条重复条目。
 */
export function shareKey(raw) {
    try {
        const s = String(raw || '').trim();
        const i = s.search(/[?#]/);
        const base = i >= 0 ? s.slice(0, i) : s;
        const u = new URL(base);
        u.hash = '';
        // 只剔除提取码类参数，其它查询参数（如百度 shareid）保留，避免误合并不同资源
        for (const k of [...u.searchParams.keys()]) {
            if (/^(pwd|password|passcode|code)$/i.test(k)) u.searchParams.delete(k);
        }
        u.searchParams.sort();
        return u.toString().replace(/\/$/, '');
    } catch (_) {
        return String(raw || '').trim().split('?')[0].split('#')[0];
    }
}

export async function init(inReq, _outResp) {
    return {};
}

const SHARE_TEXT_URL_RE = /https?:\/\/[^\s"'<>，。；、）)】\]]+/i;
const SHARE_URL_SCAN_RE = /https?:\/\/[^\s"'<>#$*，。；、）)】\]]+/gi;

/** 从分享文本里拆出干净 URL 和提取码（兼容 URL 后紧跟「提取码:xxxx」、上游 ### 分隔残留） */
function parseShareText(raw) {
    const text = String(raw || '').trim();
    if (!text) return null;
    const m = text.match(SHARE_TEXT_URL_RE);
    if (!m) return null;
    let url = m[0].replace(/[，。；、,.!！?？:：]+$/g, '');
    let password = '';
    try {
        const u = new URL(url);
        // 部分上游把多条链接或参数用 ### 拼接（如 .../s/xxx#####?pwd=yyy），
        // # 之后会被 URL 解析成 fragment 导致链接和提取码一起变形；
        // 除 139/天翼这类 hash 路由分享页外，统一去掉 fragment。
        const host = u.hostname.toLowerCase();
        const hashRouting = host.endsWith('.139.com') || host === 'cloud.189.cn';
        if (!hashRouting && u.hash) {
            // 若 pwd 恰好在被截掉的 hash 里（如 #####?pwd=6666），尝试先捞出来
            const hm = u.hash.match(/[?&](?:pwd|password)=([^&#]+)/i);
            if (hm) password = decodeURIComponent(hm[1]);
            u.hash = '';
        }
        password = password || u.searchParams.get('pwd') || u.searchParams.get('password') || u.searchParams.get('passcode') || '';
        url = u.toString();
    } catch (_) { /* 非法 URL 后面由网盘 validator 拦截 */ }
    if (!password) {
        const pm = text.match(/(?:提取码|访问码|密码|pwd)[:：\s=]+([^\s&#?]+)/i) || text.match(/[?&](?:pwd|password)=([^&#\s]+)/i);
        if (pm) {
            try { password = decodeURIComponent(pm[1]); } catch (_) { password = pm[1]; }
        }
    }
    // 清洗后再去一次尾部脏字符（例如密码参数被截掉后留下的尾符号）
    url = url.replace(/[#&]+$/, '');
    return {url, password};
}

/**
 * Arcane 原生文件夹列表盘检识别的 panitem:// / pan115:// vod_id 编码。
 * 与神秘包 buildFolderList 的 panItemId / pan115Id 一致：前缀 + base64(JSON({url, ...}))。
 */
export function panItemVodId(payload) {
    const obj = payload && typeof payload === 'object' ? {...payload} : {url: String(payload || '')};
    const links = buildVodLinks([{url: obj.url, password: obj.password || obj.pwd || ''}]);
    let url = links[0]?.url || String(obj.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return '';
    // 提取码统一只放 URL 的 ?pwd= 里，不另带 password 字段：
    // 实测原生盘检在 URL 有 ?password= 且另有 password 字段时，会再拼一个 &pwd= 造成双参数。
    try {
        const u = new URL(url);
        const pwd = u.searchParams.get('password') || u.searchParams.get('pwd') || '';
        for (const k of [...u.searchParams.keys()]) {
            if (/^(pwd|password|passcode)$/i.test(k)) u.searchParams.delete(k);
        }
        if (pwd) u.searchParams.set('pwd', pwd);
        url = u.toString();
    } catch (_) { /* 保留原 url */ }
    let is115 = false;
    try {
        is115 = /(^|\.)115\.com$|(^|\.)115cdn\.com$/.test(new URL(url).hostname.toLowerCase());
    } catch (_) { is115 = false; }
    const body = {url, name: obj.name || obj.title || '', title: obj.title || obj.name || ''};
    if (obj.pan) body.pan = obj.pan;
    // 多链接分组卡片（如盘搜同图合并）保留完整 links，供自身 detail 还原全部线路
    if (Array.isArray(obj.links) && obj.links.length) body.links = obj.links;
    return (is115 ? 'pan115://' : 'panitem://') + Buffer.from(JSON.stringify(body), 'utf-8').toString('base64');
}

/** 解析 panitem:// / pan115:// vod_id，返回 {url, title, name, password} 或 null */
export function parsePanItemVodId(rawId) {
    const s = String(rawId || '');
    if (!s.startsWith('panitem://') && !s.startsWith('pan115://')) return null;
    try {
        const b64 = s.replace(/^pan(?:item|115):\/\//, '');
        const obj = JSON.parse(Buffer.from(b64, 'base64').toString('utf-8'));
        if (!obj || !/^https?:\/\//i.test(String(obj.url || ''))) return null;
        return obj;
    } catch (_) {
        return null;
    }
}

/** 按主机名识别 Arcane 盘检支持的网盘（不依赖本地是否启用该网盘，盘检查的是分享本身有效性） */
function matchCheckablePan(url) {
    let host = '';
    try {
        host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
    } catch (_) {
        return null;
    }
    const is123 = /(?:^|\.)123(?:pan|684|685|912|592|865)\.(?:com|cn)$/.test(host);
    let hit = null;
    if (host === 'pan.quark.cn' || host === 'quark.cn' || host.endsWith('.quark.cn')) hit = {key: 'quark', label: '夸克'};
    else if (host === 'uc.cn' || host.endsWith('.uc.cn')) hit = {key: 'uc', label: 'UC'};
    else if (host === 'pan.baidu.com' || host === 'yun.baidu.com') hit = {key: 'baidu', label: '百度'};
    else if (host === 'cloud.189.cn' || host.endsWith('.cloud.189.cn')) hit = {key: 'tianyi', label: '天翼云盘'};
    else if (is123) hit = {key: '123', label: '123网盘'};
    else if (host === '115.com' || host === '115cdn.com' || host.endsWith('.115.com') || host === 'anxia.com') hit = {key: '115', label: '115'};
    else if (['alipan.com', 'aliyundrive.com', 'alipan.cn', 'aliyundrive.cn'].some((d) => host === d || host.endsWith('.' + d))) hit = {key: 'ali', label: '阿里云盘'};
    else if (host === 'pan.xunlei.com' || host.endsWith('.xunlei.com')) hit = {key: 'xunlei', label: '迅雷'};
    else if (host === 'yun.139.com' || host === 'caiyun.139.com' || host.endsWith('.caiyun.139.com')) hit = {key: 'yidong', label: '移动云盘'};
    else if (host.endsWith('guangyapan.com')) hit = {key: 'guangyapan', label: '光鸭'};
    if (!hit) return null;
    let name = hit.label;
    try {
        const n = globalThis.getPanName?.(hit.key);
        if (typeof n === 'string' && n.trim()) name = n.trim();
    } catch (_) { /* 用兜底中文名 */ }
    return {key: hit.key, name};
}

/**
 * 生成 Arcane 原生详情页盘检读取的 vod_links（原始分享链接列表）。
 *
 * 原生盘检（Dart pan_check.dart）只认白名单网盘的直接分享 URL，不认各源 vod_play_url
 * 里解析后的内部播放 token。神秘包（Lmentor）在 detail 里额外返回 [{name, url}] 让
 * Arcane 做分享链接列表与有效性检测，这里对齐同一契约（另带 password 便于有码分享）。
 */
export function buildVodLinks(urls) {
    const list = Array.isArray(urls) ? urls : (urls ? [urls] : []);
    const out = [];
    const seen = new Set();
    const nameCount = new Map();
    for (const item of list) {
        if (out.length >= 100) break;
        const obj = item && typeof item === 'object' ? item : null;
        const ext = parseShareText(obj ? (obj.url || obj.href || '') : item);
        if (!ext) continue;
        const pan = matchCheckablePan(ext.url);
        if (!pan) continue; // 盘检只认白名单网盘的直接分享链接
        const password = obj?.password ? String(obj.password) : ext.password;
        const dedupKey = shareKey(ext.url);
        if (seen.has(dedupKey)) continue;
        seen.add(dedupKey);
        if (password && !/([?&])(pwd|password)=/i.test(ext.url)) {
            ext.url += (ext.url.includes('?') ? '&' : '?') + 'password=' + encodeURIComponent(password);
        }
        const baseName = (obj?.name ? String(obj.name) : '') || pan.name || pan.key;
        const cnt = (nameCount.get(baseName) || 0) + 1;
        nameCount.set(baseName, cnt);
        const entry = {name: cnt > 1 ? `${baseName}${cnt}` : baseName, url: ext.url};
        if (password) entry.password = password;
        out.push(entry);
    }
    return out;
}

/**
 * /detail 响应兜底：只补全/规范化 vod_links，绝不改动 vod_play_from / vod_play_url。
 * 返回是否修改过 data。
 */
export function normalizeDetailVodLinks(data) {
    if (!data || !Array.isArray(data.list)) return false;
    let changed = false;
    for (const vod of data.list) {
        if (!vod || typeof vod !== 'object') continue;
        let links = buildVodLinks(vod.vod_links);
        if (!links.length && typeof vod.vod_play_url === 'string' && vod.vod_play_url) {
            const found = vod.vod_play_url.match(SHARE_URL_SCAN_RE) || [];
            links = buildVodLinks(found);
        }
        if (links.length && JSON.stringify(vod.vod_links || null) !== JSON.stringify(links)) {
            vod.vod_links = links;
            changed = true;
        }
    }
    return changed;
}

/** 详情页最多同时解析 4 个网盘链接：原来全并发，一部片子挂 6 个网盘时会一起打出去 */
const PAN_DETAIL_CONCURRENCY = 4;

/**
 * 网盘线路名：跟随配置中心「播放模式」多选（2026-12-21 起支持多选 + 免扫）。
 * 每个网盘可同时启用多条线路，这里按选中模式逐个生成线路名，详情页只展示选中的：
 *   - `${n}免扫`  → 游客/匿名直链（不登录、不转存）
 *   - `${n}无限`  → 登录态不限速直链 + 本地分段并发代理
 *   - `${n}原画`  → 转存 + 官方转码线路
 *   - `${n}极速`  → 移动原文件直链
 * 顺序与 PAN_MODES 一致。前缀 n 是网盘配置名（百度/夸克/优汐…），flagIs 用它判断网盘类型。
 */
const lineLabels = (key, n) => {
    const modes = panPlayMode(key).modes || [];
    const out = modes.map((m) => `${n}${PAN_MODE_LABEL[m] || ''}`).filter(Boolean);
    return out.length ? out : [n];
};
const PAN_LINE_VARIANTS = {
    baidu: (n) => lineLabels('baidu', n),
    quark: (n) => lineLabels('quark', n),
    uc: (n) => lineLabels('uc', n),
    yidong: (n) => lineLabels('yidong', n),
};
function lineVariants(key, name) {
    const make = PAN_LINE_VARIANTS[key];
    return make ? make(name) : [name];
}

export async function detail(shareUrls, req) {
    shareUrls = !Array.isArray(shareUrls) ? [shareUrls] : shareUrls;
    const inputUrls = shareUrls.map((url) => String(url || '').trim()).filter(Boolean);
    const shareUrlsWithMoreInfo = shareUrls.map(url => {
        const key = getPanInfos().find(pan => pan.validator(url))?.key
        return {
            key,
            url,
            order: (globalThis.Pans || []).findIndex(pan => pan.key === key)
        }
    }).filter(item => item.key)
    shareUrlsWithMoreInfo.sort((a, b) => a.order - b.order);
    const knownUrls = new Set(shareUrlsWithMoreInfo.map((item) => item.url));
    shareUrls = shareUrlsWithMoreInfo.map(item => item.url)
    const errors = inputUrls
        .filter((url) => !knownUrls.has(url))
        .map((url) => ({url, message: '不支持的分享链接，或对应网盘未启用'}));

    const froms = [];
    const urls = [];

    /**
     * 每个分享链接独立解析，并发上限 PAN_DETAIL_CONCURRENCY（4）。
     *
     * 旧实现是 `for (const shareUrl of shareUrls)` 串行 await：一部片子常挂 3~6 个网盘，
     * 每个都要「请求分享页 → 拉目录 → 换直链」，单条 1.5~3s，串起来就是 5~15s，
     * 这是详情页打开慢的主因。上游同名源用 Promise.allSettled 全并发，这里对齐。
     *
     * 并发后仍按原数组顺序收集结果，保证线路顺序与网盘优先级一致（客户端默认选第一条）。
     * 单个链接失败不影响其它线路。
     */
    const settled = await settledLimit(shareUrls, PAN_DETAIL_CONCURRENCY, async (shareUrl) => {
        const out = {froms: [], urls: [], error: ''};
        const push = (data, key) => {
            if (data && data.from && data.url) {
                for (const from of lineVariants(key, String(data.from))) {
                    out.froms.push(from);
                    out.urls.push(data.url);
                }
            }
        };
        try {
            if (isAliLink(shareUrl)) {
                push(await Ali.detail(shareUrl), 'ali');
            } else if (isQuarkLink(shareUrl)) {
                if (req?.server) await Quark.initQuark({server: req.server});
                push(await Quark.detail(shareUrl), 'quark');
            } else if (isUcLink(shareUrl)) {
                push(await UC.detail(shareUrl), 'uc');
            } else if (isTyLink(shareUrl)) {
                const shareData = await Cloud.getShareData(shareUrl);
                if (shareData) {
                    const panName = await getPanName('tianyi');
                    Object.keys(shareData).forEach(it => push(videosHandle(panName, shareData[it]), 'tianyi'));
                }
            } else if (isYdLink(shareUrl)) {
                const shareData = await Yun.getShareData(shareUrl);
                const panName = await getPanName('yidong');
                Object.keys(shareData).forEach(it => push(videosHandle(panName, shareData[it]), 'yidong'));
            } else if (is123Link(shareUrl)) {
                const shareData = await Pan.getShareData(shareUrl);
                const files = await Pan.getFilesByShareUrl(shareData);
                const panName = await getPanName('123');
                Object.keys(files).forEach(it => push(videosHandle(panName, files[it]), '123'));
            } else if (is115Link(shareUrl)) {
                push(await Y115.detail(shareUrl), '115');
            } else if (isBaiduLink(shareUrl)) {
                push(await Baidu.detail(shareUrl, req), 'baidu');
            } else if (Gy.isShareLink(shareUrl)) {
                // 光鸭分享：列目录 → 文件名$shareId*code*token*fileId，播放时再转存取直链
                push(await Gy.detail(shareUrl, req?.server || req), 'guangyapan');
            }
        } catch (e) {
            // 单个网盘解析失败（链接失效 / 站点改版 / 未登录）不能拖垮整条 detail
            out.error = e?.message || '解析失败';
            console.error('[pan] detail 解析失败:', shareUrl, e?.message || e);
        }
        return out;
    });

    // 按原顺序合并，保证线路优先级不被并发打乱
    for (let i = 0; i < settled.length; i += 1) {
        const r = settled[i];
        const url = shareUrls[i];
        if (r.status !== 'fulfilled' || !r.value) {
            errors.push({url, message: r.reason?.message || '解析失败'});
            continue;
        }
        froms.push(...r.value.froms);
        urls.push(...r.value.urls);
        if (!r.value.froms?.length) {
            errors.push({
                url,
                message: r.value.error || '未解析到可播放文件（分享可能已失效、被取消或需要提取码）',
            });
        }
    }
    // 牛二式编号：同名的「夸克原画 / 百度原画(无限)」按第几个分享追加 #01/#02
    const nameCount = new Map();
    froms.forEach((item) => nameCount.set(item, (nameCount.get(item) || 0) + 1));
    const nameSeen = new Map();
    const finalFroms = froms.map((item) => {
        const total = nameCount.get(item) || 0;
        if (total <= 1) return item;
        const n = (nameSeen.get(item) || 0) + 1;
        nameSeen.set(item, n);
        return `${item}#${String(n).padStart(2, '0')}`;
    });

    return {
        froms: finalFroms.join('$$$'),
        urls: urls.join('$$$'),
        // 回填原始分享链接（{name, url, password?}），供 vod_links / Arcane 原生盘检使用
        links: buildVodLinks(shareUrls),
        // 每条解析失败的链接与原因，供调用方提示（旧调用方忽略该字段不受影响）
        errors,
    };
}

export async function proxy(inReq, _outResp) {
    const site = inReq.params.site;
    if (site == 'ali') {
        return await Ali.proxy(inReq, _outResp);
    } else if (site == 'quark') {
        return await Quark.proxy(inReq, _outResp);
    } else if (site == 'uc') {
        return await UC.proxy(inReq, _outResp);
    } else if (site == 'baidu') {
        return await Baidu.proxy(inReq, _outResp);
    } else if (site == 'guangyapan') {
        return await Gy.proxy(inReq, _outResp);
    }
    // 3 段路由 /proxy/:mode/:key/:end（redirect/direct/infinite）由光鸭 Gy.play 生成，
    // 不带 :site 参数；此前落到 panProxy 后所有分支都不匹配、直接返回 undefined → 200 空流。
    // 与 push.js 保持一致，统一交给 Gy.proxy 处理（不影响带 :site 的夸克/百度等 6 段路由）。
    if (!site) return await Gy.proxy(inReq, _outResp);
}

/** 线路名是否属于某个网盘（getPanName 可能返回 undefined，不能直接 startsWith） */
async function flagIs(flag, panKey) {
    const name = await getPanName(panKey);
    return Boolean(name) && flag.startsWith(name);
}

export async function play(inReq, _outResp) {
    const flag = String(inReq.body?.flag || '');
    const id = String(inReq.body?.id || '');
    if (!flag) {
        return {parse: 0, url: []};
    }
    // 光鸭线路名是「光鸭无限 / 光鸭原画」，与网盘配置名无关，直接按前缀接管
    if (flag.startsWith('光鸭')) {
        return await Gy.play(inReq, _outResp);
    }
    if (await flagIs(flag, 'ali')) {
        return await Ali.play(inReq, _outResp);
    } else if (await flagIs(flag, 'quark')) {
        return await Quark.play(inReq, _outResp);
    } else if (await flagIs(flag, 'uc')) {
        return await UC.play(inReq, _outResp);
    } else if (await flagIs(flag, 'tianyi')) {
        const ids = id.split('*');
        await initCloud(inReq)
        const url = await Cloud.getShareUrl(ids[0], ids[1]);
        return {
            parse: 0,
            url: ['原画', url],
        }
    } else if (await flagIs(flag, 'yidong')) {
        await initYun(inReq);
        // vod_id 形如 contentId*linkID*path*coType*suffix，path/coType/suffix 是 dlFromOutLinkV3 取原画直链必需的字段
        const [contentId, linkID, path = '', coType = '', suffix = ''] = id.split('*');
        const isFree = /免扫/.test(flag);
        // 牛二式线路：移动原画=官方转码，移动极速=原文件直链
        const forceOriginal = /原画/.test(flag) && !/极速/.test(flag);
        // ISO 原文件客户端播不了，本项目没做 ISO 本地流，ISO 仍走官方转码
        const isIso = String(suffix).toLowerCase() === 'iso';
        const useTranscode = forceOriginal || isIso;
        let url = '';
        if (isFree) {
            // 免扫：匿名游客通道，不带 Authorization 取高码率播放地址
            url = await Yun.getSharePlayByGuest(contentId, linkID);
        } else {
            url = useTranscode
                ? await Yun.getSharePlayByContentInfo(contentId, linkID)
                : await Yun.getSharePlay(contentId, linkID, path);
        }
        if (!url) {
            return {parse: 0, url: [], error: isFree ? '移动免扫取链失败（分享可能已失效）' : '移动网盘未返回可用播放地址'};
        }
        return {
            parse: 0,
            url: [isFree ? '免扫' : (useTranscode ? '原画' : '极速'), url],
        }
    } else if (await flagIs(flag, '123')) {
        await initPan123Cloud(inReq)
        const ids = id.split('*');
        let url = null;
        try {
            url = await Pan.getDownload(...ids);
        } catch (e) {
            console.warn('[pan123] download:', e?.message);
        }
        // 分享方提取流量不足时 download/info 会返回空，改走官方播放信息
        if (!url) {
            try {
                const list = await Pan.getLiveTranscoding(...ids);
                url = Array.isArray(list) ? list.find(x => x?.url)?.url : '';
            } catch (e) {
                console.warn('[pan123] transcoding:', e?.message);
            }
        }
        if (!url) return {parse: 0, url: [], error: '123 云盘取链失败：分享方提取流量不足或文件已失效'};
        return {
            parse: 0,
            url: ['原画', url],
            header: {'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36'},
        }
    } else if (await flagIs(flag, '115')) {
        return await Y115.play(inReq, _outResp);
    } else if (await flagIs(flag, 'baidu')) {
        return await Baidu.play(inReq, _outResp);
    }
}

export async function test(inReq, outResp) {
    try {
        const prefix = inReq.server.prefix;
        const dataResult = {};
        let resp = await inReq.server.inject().post(`${prefix}/init`);
        dataResult.init = resp.json();
        printErr(resp.json());
        resp = await inReq.server.inject().post(`${prefix}/home`);
        dataResult.home = resp.json();
        printErr(resp.json());
        let detailCalled = false;
        if (dataResult.home.class && dataResult.home.class.length > 0) {
            const typeId = dataResult.home.class[0].type_id;
            let filters = {};
            if (dataResult.home.filters) {
                let filter = dataResult.home.filters[typeId];
                if (filter) {
                    for (const filterCfg of filter) {
                        const initValue = filterCfg.init;
                        if (!initValue) continue;
                        for (const value of filterCfg.value) {
                            if (value.v == initValue) {
                                filters[filterCfg.key] = initValue;
                                break;
                            }
                        }
                    }
                }
            }
            resp = await inReq.server.inject().post(`${prefix}/category`).payload({
                id: typeId,
                page: 1,
                filter: true,
                filters: filters,
            });
            dataResult.category = resp.json();
            printErr(resp.json());
            if (dataResult.category.list.length > 0) {
                detailCalled = true;
                const vodId = dataResult.category.list[0].vod_id;
                await detailTest(inReq, vodId, dataResult);
            }
        }
        resp = await inReq.server.inject().post(`${prefix}/search`).payload({
            wd: '仙逆',
            page: 1,
        });
        dataResult.search = resp.json();
        if (!detailCalled && dataResult.search.list.length > 0) {
            const vodId = dataResult.search.list[0].vod_id;
            await detailTest(inReq, vodId, dataResult);
        }
        printErr(resp.json());
        return dataResult;
    } catch (err) {
        console.error(err);
        outResp.code(500);
        return { err: err.message, tip: 'check debug console output' };
    }
}

async function detailTest(inReq, vodId, dataResult) {
    const prefix = inReq.server.prefix;
    let resp = await inReq.server.inject().post(`${prefix}/detail`).payload({
        id: vodId,
    });
    dataResult.detail = resp.json();
    printErr(resp.json());
    if (dataResult.detail.list && dataResult.detail.list.length > 0) {
        dataResult.play = [];
        for (const vod of dataResult.detail.list) {
            const flags = vod.vod_play_from.split('$$$');
            const ids = vod.vod_play_url.split('$$$');
            for (let j = 0; j < flags.length; j++) {
                const flag = flags[j];
                const urls = ids[j].split('#');
                for (let i = 0; i < urls.length && i < 2; i++) {
                    resp = await inReq.server
                        .inject()
                        .post(`${prefix}/play`)
                        .payload({
                            flag: flag,
                            id: urls[i].split('$')[1],
                        });
                    dataResult.play.push(resp.json());
                }
            }
        }
    }
}

function printErr(json) {
    if (json.statusCode && json.statusCode == 500) {
        console.error(json);
    }
}

// 网盘信息表会被每个链接解析反复用到（tgsou 一个帖子可能有十几条链接），
// 依赖的 globalThis.Pans 只会在配置端改动，按清单内容做缓存
let panInfoCache = null;
let panInfoCacheKey = '';

export const getPanInfos = () => {
    const pans = globalThis.Pans || [];
    const cacheKey = pans.map(p => `${p.key}:${p.name}`).join('|');
    if (panInfoCache && panInfoCacheKey === cacheKey) return panInfoCache;
    panInfoCacheKey = cacheKey;
    panInfoCache = [
        {key: 'yidong', name: getPanName('yidong'), validator: isYdLink, 'pic': 'https://yun.139.com/w/static/img/LOGO.png'},
        {key: 'tianyi', name: getPanName('tianyi'), validator: isTyLink, pic: 'https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/a8/fa/f0/a8faf032-0fa4-d9c5-ac70-920d9c84dff1/AppIcon-0-0-1x_U007emarketing-0-7-0-0-sRGB-85-220.png/350x350.png'},
        {key: '115', name: getPanName('115'), validator: is115Link, pic: 'https://img.pcsoft.com.cn/soft/202104/093230-608b5e2ed5912.jpg'},
        {key: 'quark', name: getPanName('quark'), validator: isQuarkLink, pic: 'https://ts1.cn.mm.bing.net/th/id/R-C.a0d60e6a72806738e6f0b711a979bdf5?rik=lp5C9t5sYlkrLw&riu=http%3a%2f%2fpic.2265.com%2fupload%2f2020-10%2f202010151719492792.png&ehk=Pv6rq3JxJvKe2y1QsdzssyZ4Ez4cwiKWmIvK0aMgxi0%3d&risl=&pid=ImgRaw&r=0'},
        {key: 'uc', name: getPanName('uc'), validator: isUcLink, pic: 'https://ts1.cn.mm.bing.net/th/id/R-C.421c96e47df7c9719403654ee4f7c281?rik=yiiEoGCTgDDc3w&riu=http%3a%2f%2fpic.9663.com%2fupload%2f2023-5%2f20235111411256277.png&ehk=R81N%2flXMrl%2bxpRlST8DtHXDfab6rzaMb83gihuD71Fk%3d&risl=&pid=ImgRaw&r=0'},
        {key: 'ali', name: getPanName('ali'), validator: isAliLink, pic: 'https://inews.gtimg.com/newsapp_bt/0/13263837859/1000'},
        {key: '123', name: getPanName('123'), validator: is123Link, pic: 'https://statics.123957.com/static/favicon.ico'},
        {key: 'baidu', name: getPanName('baidu'), validator: isBaiduLink, pic: 'https://nd-static.bdstatic.com/m-static/disk-home/img/logo.png'},
        {key: 'guangyapan', name: '光鸭', validator: Gy.isShareLink, pic: 'https://account.guangyapan.com/favicon.ico'},
    ];
    return panInfoCache;
};
