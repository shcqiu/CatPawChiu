export const isAliLink = (shareUrl) => getPanEnabled('ali') && /www.alipan.com|www.aliyundrive.com/.test(shareUrl)
export const isQuarkLink = (shareUrl) => getPanEnabled('quark') && shareUrl.includes('https://pan.quark.cn')
export const isUcLink = (shareUrl) => getPanEnabled('uc') && shareUrl.includes('https://drive.uc.cn')
export const isTyLink = (shareUrl) => getPanEnabled('tianyi') && shareUrl.includes('https://cloud.189.cn')
export const isYdLink = (shareUrl) => getPanEnabled('yidong') && shareUrl.includes('yun.139.com')
// 123 分享链接：老格式 www.123pan.com/s/xxx，2026-12 起新增 {uid}.share.123pan.cn/123pan/xxx
export const is123Link = (shareUrl) => getPanEnabled('123') && /https?:\/\/(?:[\w-]+\.)*(?:123684\.com|123865\.com|123912\.com|123pan\.com|123pan\.cn|123592\.com)\/(?:s|123pan)\//i.test(String(shareUrl || ''))
export const is115Link = (shareUrl) => getPanEnabled('115') && /115.com|anxia.com|115cdn.com/.test(shareUrl)
export const isBaiduLink = (shareUrl) => getPanEnabled('baidu') && /pan\.baidu\.com/.test(shareUrl)
export const isGuangyapanLink = (shareUrl) => /https?:\/\/www\.guangyapan\.com\/s\//.test(String(shareUrl || ''))

/**
 * 从分享链接里取提取码：?pwd=xxxx / ?password=xxxx / ?passcode=xxxx / ?code=xxxx。
 * 盘搜/搜索源会把提取码拼到 URL 上（pan.js withPwd），各网盘解析如果不取出来，
 * 带码分享会被当成无码请求，直接返回「提取码错误/分享不存在」。
 */
export function sharePwdOf(raw) {
    const s = String(raw || '');
    if (!s) return '';
    try {
        const m = /[?&](?:pwd|password|passcode|code)=([^&#\s]+)/i.exec(s);
        if (m) return decodeURIComponent(m[1]).trim();
    } catch (_) {
        const m = /[?&](?:pwd|password|passcode|code)=([^&#\s]+)/i.exec(s);
        return m ? m[1].trim() : '';
    }
    // 少数链接把提取码放在 hash：.../s/xxx#abcd 或 #pwd=abcd
    const hash = (s.split('#')[1] || '').trim();
    const hm = /(?:pwd|password|passcode|code)=([A-Za-z0-9]+)/i.exec(hash);
    if (hm) return hm[1];
    return /^[A-Za-z0-9]{4}$/.test(hash) ? hash : '';
}