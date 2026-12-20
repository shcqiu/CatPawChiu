/**
 * 热搜（GDrile）公共层：站点接口、暗号门控 Cookie、登录与账号读取。
 *
 * 站点是账号密码型资源索引：/pan/api/* 要带 gdrile_gate 暗号 Cookie 与 Bearer token。
 * 海报 /pan/poster/*.jpg 也要带暗号 Cookie，所以由站源自己的 /poster/:id.jpg 代理下发，
 * 客户端直接请求会撞上门控占位图。
 */
import crypto from 'node:crypto';
import req from './req.js';

export const RESOU_BASE = 'https://pan.lubao88.dpdns.org';
export const RESOU_DB = '/resou';
export const RESOU_UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';
export const RESOU_GATE_SIZE = 2849023;
export const RESOU_GATE_COOKIE = `gdrile_gate=${crypto.createHash('sha256').update('gdrile-gate:wucaishi').digest('hex')}`;

const tokenCache = new Map();

export const resouBase = (input) => String(input || RESOU_BASE).trim().replace(/\/+$/, '') || RESOU_BASE;

export function resouHeaders(base, token = '') {
    const h = {
        'User-Agent': RESOU_UA,
        'Accept': 'application/json, text/plain, */*',
        'Cookie': RESOU_GATE_COOKIE,
        'Referer': resouBase(base) + '/',
    };
    if (token) h.Authorization = 'Bearer ' + token;
    return h;
}

const asJson = (data) => {
    if (data && typeof data === 'object') return data;
    try { return JSON.parse(String(data || '{}')); } catch { return {}; }
};

/** 统一 GET 接口；返回 {status, data}，失败也带上游 error 原因 */
export async function resouApi(path, {base = RESOU_BASE, token = '', timeout = 25000} = {}) {
    try {
        const r = await req.get(resouBase(base) + path, {
            headers: resouHeaders(base, token),
            timeout,
            validateStatus: () => true,
            proxy: false,
        });
        return {status: r.status, data: asJson(r.data)};
    } catch (e) {
        return {status: 0, data: {error: e?.message || String(e)}};
    }
}

/** 账号密码登录，token 按 base + 账号缓存；force=true 强制重登 */
export async function resouLogin(account, force = false) {
    const base = resouBase(account?.base);
    const username = String(account?.username || '').trim();
    const password = String(account?.password || '');
    const cacheKey = `${base}|${username}`;
    if (!force && tokenCache.get(cacheKey)) return {ok: true, token: tokenCache.get(cacheKey)};
    if (!username || !password) return {ok: false, message: '请在「配置中心 → 账号 → 站源账号」填写热搜账号密码'};
    try {
        const r = await req.post(base + '/pan/api/login', {username, password}, {
            headers: {...resouHeaders(base), 'Content-Type': 'application/json'},
            timeout: 25000,
            validateStatus: () => true,
            proxy: false,
        });
        const data = asJson(r.data);
        const token = String(data.token || '');
        if (r.status === 200 && token) {
            tokenCache.set(cacheKey, token);
            return {ok: true, token, nickname: String(data.user?.username || username)};
        }
        tokenCache.delete(cacheKey);
        return {ok: false, message: `登录失败：${data.error || `HTTP ${r.status}`}`};
    } catch (e) {
        tokenCache.delete(cacheKey);
        return {ok: false, message: `登录失败：${e?.message || String(e)}`};
    }
}

export function forgetResouToken(account) {
    tokenCache.delete(`${resouBase(account?.base)}|${String(account?.username || '').trim()}`);
}

/** 账号存 DB /resou（不写进源码） */
export async function readResouAccount(server) {
    let obj = {};
    try { obj = await server?.db?.getObjectDefault(RESOU_DB, {}); } catch { /* ignore */ }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) obj = {};
    return {
        username: String(obj.username || '').trim(),
        password: String(obj.password || ''),
        base: resouBase(obj.url || obj.base || RESOU_BASE),
    };
}
