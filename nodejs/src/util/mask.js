/**
 * 统一脱敏：日志里凡是要带凭证/账号的地方都走这里，只留掩码。
 *
 * 之前 util/cloud.js 直接 console.log 打印天翼明文密码与整串 Cookie，
 * src/index.js 的 messageToDart 还会把整库（含 /credentials）打进 stdout。
 */

/** 敏感字段名，命中即掩码 */
const SENSITIVE_KEY = /pass(word|wd)?$|pwd$|secret|token|cookie|authorization|session|credential|api[-_]?key|access[-_]?key|refresh[-_]?token|sign$/i;

/** 字符串掩码：长度太短直接全遮，长串留头 3 尾 2，避免「掩码也是凭证」 */
export function mask(value) {
    const s = value === undefined || value === null ? '' : String(value);
    if (!s) return '';
    if (s.length <= 8) return '****';
    return `${s.slice(0, 3)}****${s.slice(-2)}`;
}

/** Cookie 只保留键名，值全部遮掉 */
export function maskCookie(cookie) {
    return String(cookie || '')
        .split(';')
        .map((x) => x.trim())
        .filter(Boolean)
        .map((pair) => {
            const i = pair.indexOf('=');
            return i < 0 ? '****' : `${pair.slice(0, i)}=****`;
        })
        .join('; ');
}

/** 账号类：保留首字符与域名，例如 a****@qq.com */
export function maskAccount(account) {
    const s = String(account === undefined || account === null ? '' : account);
    if (!s) return '';
    const at = s.indexOf('@');
    if (at > 0) return `${s.slice(0, 1)}****${s.slice(at)}`;
    if (/^\d{6,}$/.test(s)) return `${s.slice(0, 3)}****${s.slice(-2)}`;
    return mask(s);
}

const MAX_DEPTH = 6;

/** 深拷贝并把敏感字段换成掩码，用于「必须打印对象」的场景 */
export function sanitizeForLog(value, depth = 0) {
    if (value === null || value === undefined) return value;
    if (typeof value === 'string') return value;
    if (typeof value !== 'object') return value;
    if (depth > MAX_DEPTH) return '[...]';
    if (Array.isArray(value)) return value.map((v) => sanitizeForLog(v, depth + 1));
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        if (SENSITIVE_KEY.test(k)) {
            out[k] = typeof v === 'string' ? mask(v) : '****';
            continue;
        }
        out[k] = sanitizeForLog(v, depth + 1);
    }
    return out;
}

export default {mask, maskCookie, maskAccount, sanitizeForLog};
