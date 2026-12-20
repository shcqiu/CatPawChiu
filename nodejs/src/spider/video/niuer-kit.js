/**
 * 牛二包通用工具 — 从牛二 bundle (@4064000 附近) 提取，按其契约重写。
 * 只保留从牛二包移植「秒播」源所需的最小纯函数集合，避免整包依赖。
 * 请求层复用项目 req（见 douer-kit.js 的 we/OV）。
 */
import crypto from 'node:crypto';
import req from '../../util/req.js';

/** 请求层 */
export const we = req;

/** 默认 UA（牛二文采/悦悦系用 Chrome 118） */
export const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML; u) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36';

/* ---------- 数值/文本工具 ---------- */
const BRt = 2147483647;
export function WH(e, t) {
    const n = Number(e);
    return Number.isFinite(n) ? Math.max(0, Math.min(BRt, Math.floor(n))) : t;
}
export function Um0(e, t = 1) {
    const n = Number.parseInt(e, 10);
    return Number.isFinite(n) && n > 0 ? n : t;
}
export function bhe(e, t = '') { return e == null ? String(t || '') : String(e); }
export function Ahe(e) { return Array.isArray(e) ? e : []; }
export function LRt(e) {
    return String(e ?? '').trim().replace(/\$|#/g, ' ').replace(/<|>|《|》/g, '').replace(/\s+/g, ' ').trim();
}
export function MRt(e) {
    return String(e ?? '').trim().replace(/\$/g, ' ').replace(/<|>/g, '').replace(/\s+/g, ' ').trim();
}
export function Di0(e) {
    return Object.fromEntries(Object.entries(e).filter(([, t]) => t != null));
}
export function k0(t = '') { return String(t ?? '').replace(/<[^>]*>/g, '').trim(); }

/* ------------ 返回结构包装 ------------ */
export function R0(e = [], t = {}, n) {
    const o = {class: e, filters: t};
    if (n) o.list = n;
    return o;
}
export function Pe({page: e = 1, pagecount: t = 1, limit: n, total: o, list: c = []} = {}) {
    const l = {page: WH(e, 1), pagecount: WH(t, 1), list: c};
    if (n !== void 0) l.limit = WH(n, 0);
    if (o !== void 0) l.total = WH(o, 0);
    return l;
}
export const u0 = (e = []) => ({list: e});
export function v0({url: e = "", parse: t = 0, header: n, format: o, jx: c, extra: l, subs: d, lrc: m, lyric: g, danmaku: y} = {}) {
    const A = {parse: t, url: e};
    if (n !== void 0) A.header = n;
    if (o !== void 0) A.format = o;
    if (c !== void 0) A.jx = c;
    if (l !== void 0) A.extra = l;
    if (d !== void 0) A.subs = d;
    if (m !== void 0) A.lrc = m;
    if (g !== void 0) A.lyric = g;
    if (y !== void 0) A.danmaku = y;
    return A;
}
export function Cs(e = 'error') { return {list: [], msg: e}; }

/** 集标题$集id（名字里的 $ # 尖括号会被替换掉，避免破坏线路串） */
export function Jn(e, t) { return `${LRt(e)}$${String(t ?? "")}`; }
export function Dn(e, t) {
    return {name: MRt(e), urls: t.filter(Boolean).map(n => typeof n === 'string' ? n : Jn(n.name, n.id)).join("#")};
}
export function ea(e) {
    const t = e.filter(n => n && n.name && n.urls);
    return {
        vod_play_from: t.map(n => n.name).join("$$$"),
        vod_play_url: t.map(n => n.urls).join("$$$"),
    };
}
export function x0(e = {}) {
    return Di0({
        vod_id: e.id ?? e.vod_id,
        vod_name: e.name ?? e.vod_name,
        vod_pic: e.pic ?? e.vod_pic,
        vod_remarks: e.remarks ?? e.vod_remarks,
        vod_tag: e.tag ?? e.vod_tag,
        type_name: e.typeName ?? e.type_name,
        style: e.style,
    });
}
export function A0(e = {}) {
    const t = Di0({
        vod_id: e.id ?? e.vod_id,
        vod_name: e.name ?? e.vod_name,
        vod_pic: e.pic ?? e.vod_pic,
        vod_year: e.year ?? e.vod_year,
        vod_area: e.area ?? e.vod_area,
        vod_actor: e.actor ?? e.vod_actor,
        vod_director: e.director ?? e.vod_director,
        vod_content: e.content ?? e.vod_content,
        vod_tag: e.tag ?? e.vod_tag,
    });
    if (e.sources) Object.assign(t, ea(e.sources));
    if (e.vod_play_from) t.vod_play_from = e.vod_play_from;
    if (e.vod_play_url) t.vod_play_url = e.vod_play_url;
    return t;
}

/* ---------- 哈希/签名工具 ---------- */
export const md5 = (s) => crypto.createHash('md5').update(String(s ?? ''), 'utf8').digest('hex');
export const sha1 = (s) => crypto.createHash('sha1').update(String(s ?? ''), 'utf8').digest('hex');
export const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (e) => {
    const t = Math.floor(Math.random() * 16);
    return (e === 'x' ? t : (t & 3) | 8).toString(16);
});

/** 稳定排序的 query 序列化：sort keys，跳过空值 */
export function stableQuery(obj, encode = true) {
    const clean = {};
    for (const [k, v] of Object.entries(obj || {})) {
        const c = String(v ?? '');
        if (!c || c === 'undefined' || c === 'null') continue;
        clean[k] = c;
    }
    return Object.keys(clean).sort().map(k => `${k}=${encode ? encodeURIComponent(clean[k]) : clean[k]}`).join('&');
}
