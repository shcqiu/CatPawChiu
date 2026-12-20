/**
 * HTTP 超时常量（毫秒）
 *
 * 历史遗留：8/12/15/20/30 五档超时值散落在各站源与网盘实现里（一百多处），
 * 改一档要全仓搜索。这里收成唯一来源，语义按「上游有多慢」分档：
 *
 *   FAST    探活、轻量探测、健康检查         8s
 *   SHORT   登录 / 换令牌 / 短请求          12s
 *   NORMAL  常规列表、详情、搜索            15s（默认档）
 *   LONG    偏重的详情与播放解析            20s
 *   SLOW    上游本身就慢的接口              30s
 *
 * 数值与历史保持一致，只是把「魔法数字」换成有语义的名字，不改变任何站点行为。
 */
export const TIMEOUT_FAST = 8000;
export const TIMEOUT_SHORT = 12000;
export const TIMEOUT_NORMAL = 15000;
export const TIMEOUT_LONG = 20000;
export const TIMEOUT_SLOW = 30000;

/** 数字 → 常量名，供脚本批量替换时对照 */
export const TIMEOUT_BY_MS = {
    8000: 'TIMEOUT_FAST',
    12000: 'TIMEOUT_SHORT',
    15000: 'TIMEOUT_NORMAL',
    20000: 'TIMEOUT_LONG',
    30000: 'TIMEOUT_SLOW',
};

export default {
    TIMEOUT_FAST,
    TIMEOUT_SHORT,
    TIMEOUT_NORMAL,
    TIMEOUT_LONG,
    TIMEOUT_SLOW,
};
