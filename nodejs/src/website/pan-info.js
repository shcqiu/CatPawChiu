/**
 * 网盘账号状态公用工具（对齐上游源的 /check 约定）
 *
 * 每个网盘模块的 POST /{key}/check 都返回：
 *   {code: 0, data: {valid, nickname, vip, space, account?, expiresAtText?, error?}}
 * 配置中心「账号 → 网盘账号」直接把这几个字段渲染成标签：
 *   有效(绿) · 昵称 · 会员(橙/金) · 容量(蓝)
 */

/** 字节 -> 56.9GB / 1.2TB */
export function fmtSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '?';
    const units = [[1024 ** 4, 'TB'], [1024 ** 3, 'GB'], [1024 ** 2, 'MB'], [1024, 'KB']];
    for (const [base, unit] of units) {
        if (n >= base) return `${(n / base).toFixed(1).replace(/\.0$/, '')}${unit}`;
    }
    return `${n}B`;
}

/** 已用/总量 -> 56.9GB/6TB（拿不到总量就返回空，不显示该标签） */
export function spaceText(used, total) {
    const t = Number(total);
    if (!Number.isFinite(t) || t <= 0) return '';
    const u = Number(used);
    return `${Number.isFinite(u) && u > 0 ? fmtSize(u) : '0B'}/${fmtSize(t)}`;
}

/** 统一的空/失败状态 */
export function emptyStatus(error = '') {
    const out = {valid: false, nickname: '', vip: '', space: ''};
    if (error) out.error = error;
    return out;
}

/** 有凭证但是被服务端判无效（常见于登录态过期）——列表上显示红标签而不是「未登录」 */
export function staleStatus(error = '登录已失效，请重新扫码') {
    return emptyStatus(error);
}

/** 请求体里带了就用请求体的，否则回退到已入库的凭证（行级自动检测走这条） */
export function pickCookie(body, cached) {
    const fromBody = String(body?.cookie ?? '').trim();
    return fromBody || String(cached || '').trim();
}

/** 夸克/UC 那种 member_type -> 中文会员文案 */
export function memberText(type, expAt) {
    const t = String(type || '').toUpperCase();
    let text = '非会员';
    if (t === 'SVIP' || t === 'SUPER_VIP') text = 'SVIP';
    else if (t === 'EXP_SVIP') text = '体验SVIP';
    else if (t === 'VIP' || t.includes('VIP')) text = 'VIP';
    if (text !== '非会员' && expAt) {
        const ts = /^\d+$/.test(String(expAt)) ? Number(expAt) : Date.parse(expAt);
        const d = new Date(ts);
        if (!Number.isNaN(d.getTime())) {
            text = `${text}·${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}到期`;
        }
    }
    return text;
}
