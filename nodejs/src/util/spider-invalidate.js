/**
 * 站源实例缓存失效通知。
 *
 * router.js 启动时一次性注册 spider 路由，后续 /config 靠 5 秒 TTL 缓存刷新。
 * 配置端改了 CMS/T4/自定义源后必须主动清缓存，否则要等 TTL，
 * 且动态新增的源还要靠 router.js 的兜底路由才能访问（见该文件 dynamicRoutes）。
 *
 * 单独放一个模块避免 website/* 反向 import router.js 造成循环依赖。
 */
let invalidator = null;
const extraClearers = new Set();

export const setSpiderInvalidator = (fn) => { invalidator = fn; };

/** 其它模块（如自定义 JS 源）把自己的缓存清理函数挂到这里，避免配置改完还读旧内容 */
export const registerSpiderCacheClearer = (fn) => {
    if (typeof fn === 'function') extraClearers.add(fn);
    return () => extraClearers.delete(fn);
};

export const invalidateSpiders = () => {
    try { invalidator && invalidator(); } catch (e) { console.warn('[spider-cache] 失效失败:', e?.message); }
    for (const clear of extraClearers) {
        try { clear(); } catch (e) { console.warn('[spider-cache] 附加缓存清理失败:', e?.message); }
    }
};
