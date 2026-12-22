/**
 * 站源下发列表（`/config` 与 `/full-config` 共用同一套逻辑）
 *
 * 背景：两个接口原先各写一遍「取站点列表 + enable 过滤 + 排序」。
 * `/full-config` 下发全量（配置中心「所有站源」用），`/config` 还要按
 * `/sites/list` 里保存的开关过滤。两份实现分开演进，就出现过
 * `/config` 报 0 个源、`/full-config` 却正常（2026-12-05 那次导入无源）的问题。
 *
 * 现在只有这一处实现，差异只剩 `respectEnable` 一个参数：
 *   - `respectEnable: false`（`/full-config`）= 保存顺序 + 全量，不看开关
 *   - `respectEnable: true`（`/config`）= 保存顺序 + 只留 `enable !== false`
 *
 * 两边都做「保存顺序 → 新源追加到末尾 → 按分类分区重排 → 其他类归尾」，
 * 所以同一份数据在两个接口里的顺序也一致。
 */
import {sortByGroupOrder, tailGroups} from './site-order.js';

/**
 * 「陌上尘」按钮一键隐藏的站源 key（配置中心 + 客户端「选择视频源」同步隐藏）。
 * 只是下发/展示层过滤：不改 /sites/list 的 enable，源本身依旧可用。
 */
export const HIDE_SITE_KEYS = new Set([
  'nodejs_getav', 'nodejs_manko', 'nodejs_huangdou', 'nodejs_chengguo', 'nodejs_jinguoduanju',
  'nodejs_xingmengasmr', 'nodejs_mizhi', 'nodejs_prshinezenx',
  'nodejs_binafuren', 'nodejs_wz91', 'nodejs_ai91', 'nodejs_nai11',
]);

/** 读取隐藏开关（服务端 DB，默认隐藏；只有显式设为 false 才显示） */
export const getHideSensitive = async (server) => {
  try {
    const obj = await server.db.getObjectDefault('/sites', {});
    return obj?.hideSensitive !== false;
  } catch (e) {
    return true;
  }
};

/**
 * 没有保存顺序时的初始排序：把「搜索」类源提到前部。
 *
 * 客户端「站源」页的分类标签按站源出现顺序收集，且只展示前几个；
 * 搜索类源默认排在 20 位之后会被挤出标签（表现为没有「搜索」分类）。
 *
 * @param {Array} sites 站源数组
 * @returns {Array} 调整后的新数组
 */
export function hoistSearchSites(sites) {
    const arr = Array.isArray(sites) ? sites.slice() : [];
    const search = arr.filter((site) => site?.group === '搜索');
    if (!search.length) return arr;
    const rest = arr.filter((site) => site?.group !== '搜索');
    const at = Math.min(2, rest.length);
    return [...rest.slice(0, at), ...search, ...rest.slice(at)];
}

/**
 * 生成下发用的视频站源列表。
 *
 * @param {Array} sites      spider 全量站源（已带 name/group/defaultName/api/key）
 * @param {Array} savedSites `/sites/list` 里保存的列表（含 enable/group/customName）
 * @param {Object} [options]
 * @param {boolean} [options.respectEnable=false] true 时跳过 `enable === false` 的源
 * @param {boolean} [options.hideSensitive=false] true 时跳过「陌上尘」按钮隐藏的 12 个源（仅 /config 下发）
 * @param {string[]} [options.groupOrder] 配置中心自定义的分组顺序；不传则用默认 SOURCE_GROUPS
 * @returns {Array} 排好序的站源数组
 */
export function buildVideoSiteList(sites, savedSites, {respectEnable = false, hideSensitive = false, groupOrder} = {}) {
    const all = Array.isArray(sites) ? sites : [];
    const saved = (Array.isArray(savedSites) ? savedSites : []).filter((site) => site?.key);
    // 自定义分类顺序：按用户的顺序聚类，不再强制把「其他」挪到末尾（用户可能特意把它放前面）
    const custom = Array.isArray(groupOrder) && groupOrder.length > 0;
    const byGroup = (list) => custom
        ? sortByGroupOrder(list, groupOrder)
        : tailGroups(sortByGroupOrder(list), ['其他']);
    if (!saved.length) {
        const picked = hideSensitive ? all.filter((s) => !HIDE_SITE_KEYS.has(s.key)) : all;
        return byGroup(hoistSearchSites(picked));
    }
    const byKey = new Map(all.map((site) => [site.key, site]));
    // visited 记录「保存列表里出现过的 key」：哪怕这条源已经失效或已停用，
    // 也不会在后面的「新源追加」里被重新捡回来（启用状态只由保存列表决定）。
    const visited = new Set();
    const picked = [];
    for (const row of saved) {
        if (visited.has(row.key)) continue;
        visited.add(row.key);
        const site = byKey.get(row.key);
        if (!site) continue;                                  // 保存列表里已失效的源跳过
        if (respectEnable && row.enable === false) continue;   // 已停用的源不下发
        picked.push(site);
    }
    // 保存列表之后新增的源追加到末尾，默认启用
    for (const site of all) {
        if (!visited.has(site.key)) picked.push(site);
    }
    // 「陌上尘」隐藏开关：仅过滤下发列表，不动 enable / 保存列表
    const finalPicked = hideSensitive ? picked.filter((s) => !HIDE_SITE_KEYS.has(s.key)) : picked;
    return byGroup(hoistSearchSites(finalPicked));
}

export default buildVideoSiteList;
