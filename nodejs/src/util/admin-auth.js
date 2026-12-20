/**
 * 配置中心管理接口访问控制
 *
 * 服务需要监听 0.0.0.0 供电视盒/手机等播放器访问 /spider、/config、/danmu-proxy，
 * 但 /website/* 是管理面（可导出全部凭证、覆盖配置、上传并执行 JS），不能对局域网裸奔。
 *
 * 策略：
 *   - 回环请求（127.0.0.0/8、::1）直接放行 —— 本机 Arcane/浏览器打开配置页无需额外配置；
 *   - 非回环请求必须带管理令牌：环境变量 CATPAW_ADMIN_TOKEN，请求头 X-CatPaw-Token 或 ?token=；
 *   - 少数播放器/弹幕页必需的接口加入白名单（弹幕推送与拉取另有 SSRF 白名单约束）。
 *
 * 未配置 CATPAW_ADMIN_TOKEN 时，非回环访问管理接口一律 401，并提示如何开启。
 */
import crypto from 'node:crypto';

const TOKEN_HEADER = 'x-catpaw-token';

/** 当前进程的管理令牌（空字符串 = 未配置） */
export function getAdminToken() {
    return String(process.env.CATPAW_ADMIN_TOKEN || '').trim();
}

/** 判断请求是否来自本机回环地址 */
export function isLoopbackRequest(req) {
    const raw = String(
        req?.ip
        || req?.raw?.socket?.remoteAddress
        || req?.socket?.remoteAddress
        || ''
    ).trim();
    const ip = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
    if (!ip) return false;
    if (ip === '::1') return true;
    return /^127\./.test(ip);
}

/** 校验请求携带的管理令牌（定长比较，避免时序侧信道） */
export function hasValidAdminToken(req) {
    const expected = getAdminToken();
    if (!expected) return false;
    const header = req?.headers?.[TOKEN_HEADER];
    const supplied = String(
        (Array.isArray(header) ? header[0] : header)
        || req?.query?.token
        || ''
    ).trim();
    if (!supplied) return false;
    const a = Buffer.from(supplied, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    try {
        return crypto.timingSafeEqual(a, b);
    } catch (_) {
        return false;
    }
}

/** 管理面放行判断 */
export function canAccessAdmin(req) {
    return isLoopbackRequest(req) || hasValidAdminToken(req);
}

/**
 * 非管理面的白名单（播放器/弹幕搜索页会直接调用）：
 *   - /website/danmu/proxy   播放器拉取已推送的弹幕
 *   - /website/danmu/fe      弹幕搜索页
 *   - /website/danmu/push    弹幕搜索页「推送到播放器」
 *   - GET /website/danmu/setting  弹幕搜索页读取弹幕源列表
 * 注意：/website/danmu/push、/proxy 自身还有弹幕源域名白名单，见 website/danmu.js。
 */
export function isPublicWebsiteRoute(method, pathname) {
    const m = String(method || 'GET').toUpperCase();
    const p = String(pathname || '');
    if (p === '/website/danmu/proxy' || p.startsWith('/website/danmu/proxy/')) return true;
    if (p === '/website/danmu/fe' || p.startsWith('/website/danmu/fe/')) return true;
    if (p === '/website/danmu/push') return true;
    if (p === '/website/danmu/setting' && m === 'GET') return true;
    return false;
}

export default {getAdminToken, isLoopbackRequest, hasValidAdminToken, canAccessAdmin, isPublicWebsiteRoute};
