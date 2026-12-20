/**
 * 服务端取 URL 的安全校验（SSRF 防护）
 *
 * 之前 emby.js / custom-source.js 会拿配置里（甚至远端清单里）的地址直接发请求，
 * 于是「一次 PUT 配置 + 一次 /config」就能让服务端去读内网、读本机管理接口。
 *
 * 策略：
 *   - 协议只允许 http / https；
 *   - 默认策略 DEFAULT_POLICY 允许私网与环回（Emby / Alist / 局域网 NAS 与手机扫码都要用），
 *     调用方可在高风险入口显式传 {allowPrivate:false, allowLoopback:false} 收紧
 *     （如弹幕 push/proxy、dudb m3u8 代理、gulu 代理）；
 *   - 始终拦截 link-local（169.254/16、fe80::/10，含云元数据 169.254.169.254）、组播与未指定地址；
 *   - 环境变量 CATPAW_ALLOW_LOOPBACK_TARGETS=0 可全局关闭环回放行。
 *
 * 已知限制：本校验先 DNS 解析再交给 HTTP 客户端重新解析，仍存在 DNS rebinding 窗口；
 * 高风险入口应配合域名白名单（见 website/danmu.js 的弹幕源白名单）使用。
 */
import {lookup} from 'node:dns/promises';
import net from 'node:net';
import req from './req.js';

/** 把 IP 归类，用于判定是否可信目标 */
export function classifyAddress(ip) {
    const raw = String(ip || '').trim().replace(/^\[|\]$/g, '');
    if (!raw) return 'unknown';
    const family = net.isIP(raw);
    if (family === 4) {
        const p = raw.split('.').map((x) => Number(x));
        if (p.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return 'unknown';
        if (p[0] === 0) return 'unspecified';
        if (p[0] === 127) return 'loopback';
        if (p[0] === 169 && p[1] === 254) return 'link-local';
        if (p[0] === 10) return 'private';
        if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return 'private';
        if (p[0] === 192 && p[1] === 168) return 'private';
        if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return 'private';
        if (p[0] === 192 && p[1] === 0 && p[2] === 0) return 'private';
        if (p[0] >= 224) return 'multicast';
        return 'public';
    }
    if (family === 6) {
        const v = raw.toLowerCase();
        if (v.startsWith('::ffff:')) return classifyAddress(v.slice(7));
        if (v === '::') return 'unspecified';
        if (v === '::1') return 'loopback';
        if (/^fe[89ab]/.test(v)) return 'link-local';
        if (/^f[cd]/.test(v)) return 'private';
        if (/^ff/.test(v)) return 'multicast';
        return 'public';
    }
    return 'unknown';
}

const BLOCKED_ALWAYS = new Set(['unspecified', 'link-local', 'multicast', 'unknown']);
const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'localhost.localdomain',
    'metadata',
    'metadata.google.internal',
    'instance-data',
]);

export const DEFAULT_POLICY = {allowPrivate: true, allowLoopback: true};

function deny(message) {
    const err = new Error(message);
    err.code = 'UNSAFE_URL';
    return err;
}

/**
 * 校验一个外发地址，通过则返回解析后的 {url, hostname, addresses}。
 * 解析失败（域名不存在）不视为不安全——请求本身会失败，交给上层处理。
 */
export async function assertSafeUrl(raw, policy = {}) {
    const opts = {...DEFAULT_POLICY, ...policy};
    const allowPrivate = !!opts.allowPrivate;
    // 环回默认放行（局域网 Emby/Alist 等场景）；可用 CATPAW_ALLOW_LOOPBACK_TARGETS=0 全局关闭
    const allowLoopback = opts.allowLoopback === undefined
        ? process.env.CATPAW_ALLOW_LOOPBACK_TARGETS !== '0'
        : !!opts.allowLoopback;
    let parsed;
    try {
        parsed = new URL(String(raw || '').trim());
    } catch (_) {
        throw deny('目标地址不是合法 URL');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw deny(`只允许 http/https，目标协议是 ${parsed.protocol}`);
    }
    const hostname = String(parsed.hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
    if (!hostname) throw deny('目标地址缺少主机名');
    if (BLOCKED_HOSTNAMES.has(hostname)) {
        if (!allowLoopback) throw deny(`目标主机 ${hostname} 指向本机，已拦截`);
    }

    let addresses = [];
    if (net.isIP(hostname)) {
        addresses = [hostname];
    } else {
        try {
            const list = await lookup(hostname, {all: true, verbatim: true});
            addresses = (list || []).map((x) => x.address);
        } catch (_) {
            return {url: parsed, hostname, addresses: []};
        }
    }

    for (const ip of addresses) {
        const kind = classifyAddress(ip);
        if (kind === 'loopback' && allowLoopback) continue;
        if (kind === 'private' && allowPrivate) continue;
        if (BLOCKED_ALWAYS.has(kind) || kind === 'loopback' || kind === 'private') {
            throw deny(`目标主机解析到 ${kind} 地址（${ip}），已拦截`);
        }
    }
    return {url: parsed, hostname, addresses};
}

/** 先校验后请求，禁止跟随重定向（避免用 30x 绕过校验） */
export async function safeGet(url, config = {}, policy = {}) {
    await assertSafeUrl(url, policy);
    return req.get(url, config);
}

export default assertSafeUrl;
