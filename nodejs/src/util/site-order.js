/**
 * 站源展示顺序
 *
 * 客户端的「选择视频源」列表顺序 = `/config` 的 video.sites 数组顺序 = `/sites/list` 顺序
 * （客户端本地 settings.json 的 search.known 只记录见过哪些 key，不参与排序）。
 *
 * 配置页是按分类分区渲染的（网盘 → 影视 → 直播 → TG → 搜索 → 音乐），
 * 而客户端是一条平铺列表，所以要把 `/sites/list` 也按同样规则聚类，
 * 两边看起来才一致；组内保持用户在配置页拖出来的相对顺序。
 */
import {groupOf, SOURCE_GROUPS} from '../website/source-groups.js';

const withPrefix = (key) => {
    const k = String(key || '').trim();
    if (!k) return '';
    return /^nodejs_/.test(k) || /^webhome_/.test(k) ? k : 'nodejs_' + k;
};

/**
 * 规范化分类顺序：按传入顺序去重，再把 SOURCE_GROUPS 里没提到的分类按默认顺序补在后面。
 * 这样无论库里存的是完整顺序还是只存了被调换的几个分类，都能得到稳定的完整顺序。
 *
 * @param {string[]} [order] 自定义分类顺序
 * @returns {string[]} 完整分类顺序
 */
export function normalizeGroupOrder(order) {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(order) ? order : []) {
        const g = String(item || '').trim();
        if (!g || seen.has(g)) continue;
        seen.add(g);
        out.push(g);
    }
    for (const g of SOURCE_GROUPS) {
        if (seen.has(g)) continue;
        seen.add(g);
        // 新增分类（如「十八」）插在「其他」之前，保证 TG / 杂项仍排在末尾
        const tail = out.indexOf('其他');
        if (tail >= 0) out.splice(tail, 0, g);
        else out.push(g);
    }
    return out;
}

/** /sites/list -> 排好序的 key 数组；mode=flat 时保持原样 */
export function orderFromSites(list, mode = 'group', groupOrder) {
    const rows = [];
    const seen = new Set();
    for (const site of Array.isArray(list) ? list : []) {
        const key = withPrefix(site?.key);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        const bare = key.replace(/^nodejs_/, '');
        const group = String(site?.group || '').trim() || groupOf(bare);
        rows.push({key, group});
    }
    if (mode === 'flat') return rows.map((r) => r.key);
    const groups = normalizeGroupOrder(groupOrder);
    const rank = (g) => {
        const i = groups.indexOf(g);
        return i < 0 ? groups.length : i;
    };
    // sort 是稳定排序，组内顺序不会被破坏
    return rows
        .map((r, i) => ({...r, i}))
        .sort((a, b) => rank(a.group) - rank(b.group) || a.i - b.i)
        .map((r) => r.key);
}

/** 直接返回重排后的站源数组（保留每个站源的完整字段） */
export function sortSitesByGroup(list, groupOrder) {
    const source = Array.isArray(list) ? list : [];
    const byKey = new Map();
    for (const site of source) {
        const key = withPrefix(site?.key);
        if (key && !byKey.has(key)) byKey.set(key, site);
    }
    return orderFromSites(source, 'group', groupOrder).map((k) => byKey.get(k)).filter(Boolean);
}

/**
 * 强制把指定分类挪到数组末尾。
 *
 * 客户端的分类标签是按 `/config` 里站源「首次出现顺序」生成的，
 * 用户拖拽保存的 `/sites/list` 顺序可能把 TG 排到中间（比如 网盘 → TG → 影视 …），
 * 导致客户端标签变成「网盘 / TG / 影视 / …」。TG 必须固定在最后（EMBY 之后），
 * 所以在下发 `/config` 前无条件做一次尾部归位，不依赖库里的顺序。
 */
export function tailGroups(list, groups = ['其他']) {
    const arr = Array.isArray(list) ? list : [];
    const head = [];
    const tail = [];
    for (const site of arr) {
        const group = String(site?.group || '').trim();
        if (groups.includes(group)) tail.push(site);
        else head.push(site);
    }
    return tail.length ? head.concat(tail) : arr;
}

/**
 * 按分类分区重排站源数组（组内保持原相对顺序）。
 *
 * 用途：让客户端「选择视频源」的平铺列表与配置端「所有站源」的分区列表顺序一致。
 *
 * 背景：配置端是**分区渲染**的（网盘 → 影视 → 短剧 → 直播 → 搜索 → 音乐 → EMBY → TG），
 * 而 `/sites/list` 里存的是**原始数组顺序**——搜索类源被排在第 5~10 位
 * （`hoistSearchSites` 的效果早已固化进库）。客户端是平铺列表，直接下发原始顺序
 * 就会出现「网盘×4 → 搜索×6 → 网盘×6 → 影视…」这种跟配置端对不上的排列。
 *
 * 排序用稳定排序（Array.prototype.sort 在 V8 里是稳定的），
 * 因此同一分区内用户拖拽出来的相对次序不会被破坏。
 *
 * @param {Array} list 站源数组（每项需有 group 字段）
 * @param {string[]} [groupOrder] 自定义分类顺序；不传则用 SOURCE_GROUPS
 * @returns {Array} 重排后的新数组
 */
export function sortByGroupOrder(list, groupOrder) {
    const arr = Array.isArray(list) ? list : [];
    if (arr.length < 2) return arr;
    const groups = normalizeGroupOrder(groupOrder);
    const rank = (g) => {
        const i = groups.indexOf(String(g || '').trim());
        return i < 0 ? groups.length : i;
    };
    return arr
        .map((site, i) => ({site, i}))
        .sort((a, b) => rank(a.site?.group) - rank(b.site?.group) || a.i - b.i)
        .map((x) => x.site);
}
