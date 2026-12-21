/**
 * 文件夹列表统一排序（对齐牛二 bz()/Rl0()）：
 *   - 文件夹（vod_tag=folder / folder / dir）排在普通条目之前；
 *   - 同类按名称自然排序（中文 zh-Hans-CN，数字按大小，忽略大小写/重音）。
 * 供「我的网盘」以及所有带文件夹视图的站源复用，避免各源各排各的。
 */
/**
 * 部分移动端 JS 引擎（Hermes 等）没有 Intl 全局，模块加载时直接 new Intl.Collator 会抛
 * "Intl is not defined" 导致整个 bundle 加载失败。这里懒加载并准备无 Intl 的自然排序兜底。
 */
function makeFallbackCollator() {
    const chunk = /(\d+|\D+)/g;
    const norm = (s) => String(s ?? '').toLowerCase();
    return {
        compare(a, b) {
            const as = norm(a).match(chunk) || [];
            const bs = norm(b).match(chunk) || [];
            const n = Math.min(as.length, bs.length);
            for (let i = 0; i < n; i++) {
                const x = as[i];
                const y = bs[i];
                if (x === y) continue;
                const xn = /^\d+$/.test(x);
                const yn = /^\d+$/.test(y);
                if (xn && yn) {
                    const diff = Number(x) - Number(y);
                    if (diff) return diff;
                    if (x.length !== y.length) return x.length - y.length;
                    continue;
                }
                return x < y ? -1 : 1;
            }
            return as.length - bs.length;
        },
    };
}

let collator = null;
function getCollator() {
    if (collator) return collator;
    try {
        if (typeof Intl !== 'undefined' && Intl && typeof Intl.Collator === 'function') {
            collator = new Intl.Collator('zh-Hans-CN', {numeric: true, sensitivity: 'base'});
            return collator;
        }
    } catch (_) {}
    collator = makeFallbackCollator();
    return collator;
}

export const folderCollator = {
    compare: (a, b) => getCollator().compare(a, b),
};

export const isFolderItem = (it) => !!it && (it.vod_tag === 'folder' || it.folder === true || it.dir === true || it.isFolder === true);

// 搜索类站源的 folder 卡片 vod_name 往往是关键词，真正的「文件夹名」（网盘名）放在 sort_name 里
const itemName = (it) => String(it?.sort_name ?? it?.vod_name ?? it?.name ?? it?.title ?? '');

/**
 * 返回排好序的新数组（不修改原数组）。
 * @param {Array} list
 * @param {{pinFirst?: (item) => boolean}} [opts] pinFirst 命中的条目保持原顺序置顶（例如「综合」聚合文件夹）
 */
export function sortFolders(list, opts = {}) {
    if (!Array.isArray(list) || list.length < 2) return Array.isArray(list) ? list.slice() : [];
    const pinFirst = typeof opts.pinFirst === 'function' ? opts.pinFirst : null;
    const pinned = [];
    const rest = [];
    for (const it of list) {
        if (pinFirst && pinFirst(it)) pinned.push(it);
        else rest.push(it);
    }
    rest.sort((a, b) => {
        const fa = isFolderItem(a);
        const fb = isFolderItem(b);
        if (fa !== fb) return fa ? -1 : 1;
        return folderCollator.compare(itemName(a), itemName(b));
    });
    return pinned.concat(rest);
}
