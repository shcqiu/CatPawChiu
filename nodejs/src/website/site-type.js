/**
 * 「按类型」视图的类型名与分组键。
 *
 * type 取值来自站源声明的 meta.type（/full-config 里每个视频源都带 type），
 * 数值沿用 CatVod 的区间约定：0~9 影视、10~19 阅读、20~29 漫画、30~39 音乐、40~49 网盘。
 * 抽成独立模块，让配置页和静态核对脚本用同一份实现，避免两边各写一套再走偏。
 */
export const TYPE_RANGES = [
    [0, 9, '影视'],
    [10, 19, '阅读'],
    [20, 29, '漫画'],
    [30, 39, '音乐'],
    [40, 49, '网盘'],
];

/** 把 `type 3` 这类分组键还原成数字；没有有效类型时返回 null */
export function typeNumberOf(key) {
    const text = String(key ?? '').replace(/^type\s+/, '');
    const n = Number(text);
    return text !== '' && Number.isFinite(n) ? n : null;
}

/** 分组键：按 type 数值分组，没声明 type 的归到 `type ?` */
export function typeGroupKey(site) {
    const raw = site?.type;
    const n = Number(raw);
    const ok = raw !== undefined && raw !== null && raw !== '' && Number.isFinite(n);
    return `type ${ok ? n : '?'}`;
}

/**
 * 从站源的 api 末段取 type：`/spider/<key>/<type>` → type
 *
 * 配置中心下面发的每个源都带 `api`（router.js 拼的），但老版本的 `/sites/list`
 * 记录、以及某些宿主改过的 payload 里可能没有 `type` 字段，用 api 末段兜底。
 */
export function typeFromApi(api) {
    const seg = String(api || '').split('?')[0].split('/').filter(Boolean).pop();
    const n = Number(seg);
    return Number.isFinite(n) && String(seg).trim() !== '' ? n : null;
}
/** 分组显示名：可读类型名 + 原始值，例如 `影视 · type 3` */
export function typeGroupLabel(key) {
    const n = typeNumberOf(key);
    if (n === null) return '未声明类型';
    const hit = TYPE_RANGES.find(([from, to]) => n >= from && n <= to);
    return `${hit ? hit[2] : '其它'} · type ${n}`;
}

export default {TYPE_RANGES, typeNumberOf, typeGroupKey, typeGroupLabel, typeFromApi};
