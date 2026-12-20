/**
 * detail 返回形状巡检（只告警，不改写响应）
 *
 * 2026-12-08 之前 OKemby / 七五都出过「分类能看、播放 500」：
 * 根因是 detail 里 vod_play_from / vod_play_url 的结构或字段不成立，
 * 但服务端没有统一校验，错误一直穿到客户端才暴露。
 *
 * 这里在 router 的 onSend 钩子里对 detail 响应做一次轻量检查：
 *   - 必填字段是否存在
 *   - 线路名 / 播放串是否用 $$$ 正确分组
 *   - 线路名是否重复（盘搜 / TG搜 移植时踩过）
 *   - 播放 id 是否带明显危险的协议头
 *
 * 设计原则：**只记录，不拦截、不修复**。
 * 站源形态差异很大（网盘 token、自定义协议、空壳降级响应都合法），
 * 一旦在这里改写 payload，极容易把本来能播的源改成不能播。
 * 所以问题只写进内存环形表 + 控制台，配置中心「体检」里能查到。
 */

const MAX_RECENT = 100;
const recent = [];

const BAD_PROTO = /^(?:javascript|data|file|vbscript):/i;

/** 播放串里可能带 `$` 的 token，只取第一段作为 id 检查协议 */
const playIdOf = (item) => {
    const s = String(item ?? '');
    const cut = s.indexOf('$');
    return (cut >= 0 ? s.slice(cut + 1) : s).trim();
};

/**
 * 检查一份 detail 响应，返回问题列表（没有问题返回空数组）。
 * payload 可以是已解析对象；调用方负责 JSON.parse。
 */
export function inspectVodDetail(payload) {
    const issues = [];
    if (!payload || typeof payload !== 'object') return ['detail 响应不是对象'];
    if (!Array.isArray(payload.list)) return ['缺少 list 数组'];

    // 站源异常时 router 会统一回 {list:[], msg}，这是预期行为，不算形状问题
    if (!payload.list.length) return issues;

    const vod = payload.list[0];
    if (!vod || typeof vod !== 'object') return ['list[0] 不是对象'];

    if (!vod.vod_name) issues.push('缺少 vod_name');
    if (!vod.vod_play_from) issues.push('缺少 vod_play_from');
    if (!vod.vod_play_url) issues.push('缺少 vod_play_url');
    if (issues.length) return issues;

    const froms = String(vod.vod_play_from).split('$$$').map((s) => String(s || '').trim());
    const urls = String(vod.vod_play_url).split('$$$');
    if (froms.length !== urls.length) {
        issues.push(`线路数不一致：vod_play_from ${froms.length} 段 / vod_play_url ${urls.length} 段`);
    }

    const names = froms.filter(Boolean);
    if (new Set(names).size !== names.length) issues.push('线路名重复');

    let badProto = 0;
    let emptyId = 0;
    for (const block of urls) {
        for (const item of String(block || '').split('#')) {
            if (!item) continue;
            const id = playIdOf(item);
            if (!id) { emptyId += 1; continue; }
            if (BAD_PROTO.test(id)) badProto += 1;
        }
    }
    if (badProto) issues.push(`${badProto} 个播放 id 使用危险协议`);
    if (emptyId) issues.push(`${emptyId} 个播放条目缺少 id`);

    return issues;
}

/** 记录一次巡检结果；只保留最近 100 条，避免长期运行占用内存 */
export function recordVodShape(key, payload) {
    const issues = inspectVodDetail(payload);
    if (!issues.length) return issues;
    recent.unshift({at: Date.now(), key: String(key || ''), issues});
    if (recent.length > MAX_RECENT) recent.pop();
    console.warn(`[vod-shape] ${key || '(未知源)'}: ${issues.join('；')}`);
    return issues;
}

/** 给配置中心「体检」面板读取最近异常 */
export function getVodShapeReport(limit = 20) {
    return recent.slice(0, Math.max(0, Math.min(Number(limit) || 20, MAX_RECENT)));
}
