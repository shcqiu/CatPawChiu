/**
 * 宝塔 WAF（BT-WAF）人机验证 / 加密页 处理
 *
 * 部分站点在触发防火墙后会返回两类页面：
 *   1. 人机验证页（HTTP 403）：加载 /renji_*.js，3 秒后请求 yanzheng_ip.php 换取放行 Cookie；
 *   2. 加密页（HTTP 200/403）：正文是一段 AES 加密的 hex（实测存在 CBC / CTR / OFB / GCM 多种模式），
 *      key/iv/tag 以数组形式内联在页面里，浏览器解密后替换页面内容，并写入 btwaf-* Cookie（值为 UA 的 sha256）。
 *
 * 这里统一处理：拿到人机验证页就按 JS 里的 key/value 算 md5(stringToHex(value)) 调验证接口；
 * 拿到加密页就本地解密出真实 HTML，并补上 btwaf Cookie 供后续请求使用。
 */
import crypto from 'node:crypto';
import req from './req.js';
import {TIMEOUT_LONG} from './timeouts.js';

export const WAF_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

export const mergeCookie = (a, b) => {
    const jar = new Map();
    for (const line of [a, b].filter(Boolean)) {
        for (const part of String(line).split(';')) {
            const s = part.trim();
            const i = s.indexOf('=');
            if (i > 0) jar.set(s.slice(0, i), s.slice(i + 1));
        }
    }
    return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
};

export const setCookieOf = (res) => {
    const raw = res?.headers?.['set-cookie'];
    return (Array.isArray(raw) ? raw : [raw]).filter(Boolean)
        .map((x) => String(x).split(';')[0].trim()).filter(Boolean).join('; ');
};

/** 收集 JS 源码里所有名为 name 的字节数组（`var x=[..]` 与 `var x=new Uint8Array([..])`） */
function allByteArrays(src, name) {
    const re = new RegExp(`\\b${name}\\s*=\\s*(?:new\\s+Uint8Array\\s*\\()?\\[([^\\]]+)\\]`, 'g');
    const out = [];
    for (const m of String(src || '').matchAll(re)) {
        const v = m[1].split(',').map(Number).filter((n) => Number.isFinite(n) && n >= 0 && n <= 255);
        if (v.length) out.push(Buffer.from(v));
    }
    return out;
}

/** 解出来的明文是否真的是一个 HTML 页面（防止把 OFB 误当 CTR 时前 16 字节碰巧是 `<!DOCTYPE HTML` 而放行） */
function looksLikeHtml(txt) {
    const s = String(txt || '').replace(/^\uFEFF/, '').trimStart();
    if (!/^<!doctype\s+html\s*>/i.test(s) && !/^<html[\s>]/i.test(s)) return false;
    return /<\/html>/i.test(s) || /<body[\s>]/i.test(s) || /<head[\s>]/i.test(s);
}

/** 解密宝塔加密页；不是加密页或解密失败返回 null */
export function decryptBtPage(html, ua = WAF_UA) {
    const s = String(html || '');
    if (!/var\s+encrypted\s*=/.test(s)) return null;
    const encRe = /var\s+encrypted\s*=\s*["']([0-9a-fA-F]+)["']/g;
    let m;
    while ((m = encRe.exec(s))) {
        const at = m.index;
        const before = s.slice(0, at);
        const after = s.slice(at + m[0].length);
        // raw_key 在 encrypted 之前，iv/tag 紧跟在 encrypted 之后（页面里可能有诱饵变量，就近优先）
        const keys = allByteArrays(before, 'raw_key').reverse();
        const ivs = [...allByteArrays(after.slice(0, 4000), 'iv'), ...allByteArrays(before, 'iv').reverse()];
        const tags = [...allByteArrays(after.slice(0, 4000), 'tag'), ...allByteArrays(before, 'tag').reverse()];
        if (!keys.length || !ivs.length) continue;
        let bytes;
        try { bytes = Buffer.from(m[1], 'hex'); } catch (_) { continue; }
        if (bytes.length < 16) continue;
        let plain = '';
        for (const key of keys) {
            const bits = key.length * 8;
            if (![128, 192, 256].includes(bits)) continue;
            for (const iv of ivs) {
                // 2026-12 实测有 4 种：AES-GCM（带 tag，iv 12 字节）、AES-CTR、AES-OFB、AES-CFB、旧版 AES-CBC + Pkcs7
                const tries = [];
                for (const tag of tags) {
                    tries.push(() => {
                        const d = crypto.createDecipheriv(`aes-${bits}-gcm`, key, iv);
                        d.setAuthTag(tag);
                        return Buffer.concat([d.update(bytes), d.final()]);
                    });
                }
                if (iv.length === 16) {
                    for (const mode of ['ctr', 'ofb', 'cfb', 'cbc']) {
                        tries.push(() => {
                            const d = crypto.createDecipheriv(`aes-${bits}-${mode}`, key, iv);
                            return Buffer.concat([d.update(bytes), d.final()]);
                        });
                    }
                }
                for (const run of tries) {
                    try {
                        const txt = run().toString('utf8');
                        if (looksLikeHtml(txt)) { plain = txt; break; }
                    } catch (_) { /* 试下一种模式 */ }
                }
                if (plain) break;
            }
            if (plain) break;
        }
        if (!plain) continue;
        let name = '';
        for (const bm of s.matchAll(/['"](YnR3YWYt[A-Za-z0-9+/=]+)['"]/g)) {
            const v = Buffer.from(bm[1], 'base64').toString('utf8');
            if (/^btwaf-[0-9a-f-]+$/i.test(v)) { name = v; break; }
        }
        if (!name) {
            const nm = /btwaf-[0-9a-f-]{16,}/i.exec(plain);
            if (nm) name = nm[0];
        }
        let cookie = '';
        if (name) {
            const hash = crypto.createHash('sha256').update(ua).digest('hex');
            cookie = `${name}=${hash}`;
        }
        return {html: plain, cookie};
    }
    return null;
}

/** 人机验证页：按 renji_*.js 里的 key/value 调验证接口，返回合并后的 Cookie */
export async function solveBtWaf(origin, cookie, html, referer, ua = WAF_UA) {
    const jsPath = (String(html || '').match(/src=["'](\/renji_[^"']+\.js[^"']*)["']/i) || [])[1];
    if (!jsPath) return '';
    const jr = await req.get(origin + jsPath, {
        headers: {'User-Agent': ua, Cookie: cookie, Referer: referer || origin + '/'},
        timeout: TIMEOUT_LONG, proxy: false, validateStatus: () => true, transformResponse: [(x) => x],
    });
    const js = String(jr?.data || '');
    let jar = mergeCookie(cookie, setCookieOf(jr));
    const key = (js.match(/var\s+key\s*=\s*["']([^"']+)["']/) || js.match(/key\s*=\s*["']([^"']+)["']/) || [])[1];
    const value = (js.match(/value\s*=\s*["']([^"']+)["']/) || [])[1];
    const m = /get\(\s*["'](\/[^"'?]*yanzheng[^"'?]*)\?type=([0-9a-f]+)/i.exec(js);
    if (!key || !value || !m) return '';
    let hex = '';
    for (let i = 0; i < value.length; i++) hex += value.charCodeAt(i);
    const md5 = crypto.createHash('md5').update(hex).digest('hex');
    const verify = `${origin}${m[1]}?type=${m[2]}&key=${encodeURIComponent(key)}&value=${md5}`;
    const vr = await req.get(verify, {
        headers: {'User-Agent': ua, Cookie: jar, Referer: referer || origin + '/'},
        timeout: TIMEOUT_LONG, proxy: false, validateStatus: () => true, transformResponse: [(x) => x],
    });
    jar = mergeCookie(jar, setCookieOf(vr));
    return jar;
}

/**
 * 带 WAF 处理的请求：自动过人机验证、自动解密加密页。
 * 返回 {status, data(已解密文本), headers, cookie(合并后的 Cookie)}。
 */
export async function btFetch(url, opts = {}) {
    const {method = 'GET', data, headers = {}, cookie = '', referer = '', ua = WAF_UA, timeout = TIMEOUT_LONG} = opts;
    const origin = new URL(url).origin;
    let jar = String(cookie || '');
    let resp = null;
    let lastErr = null;
    for (let i = 0; i < 5; i++) {
        const h = {
            'User-Agent': ua,
            'Accept-Language': 'zh-CN,zh;q=0.9',
            Referer: referer || origin + '/',
            ...headers,
            ...(jar ? {Cookie: jar} : {}),
        };
        const conf = {headers: h, timeout, proxy: false, validateStatus: () => true, transformResponse: [(x) => x]};
        try {
            resp = String(method).toUpperCase() === 'POST'
                ? await req.post(url, data, conf)
                : await req.get(url, conf);
            lastErr = null;
        } catch (e) {
            // 复用被服务端关闭的 keep-alive 连接 / WAF 主动断开：稍等后换连接重试
            lastErr = e;
            await new Promise((r) => setTimeout(r, 400 + i * 300));
            continue;
        }
        jar = mergeCookie(jar, setCookieOf(resp));
        const text = String(resp?.data || '');
        if (/renji_/.test(text) && /人机验证/.test(text)) {
            try {
                const next = await solveBtWaf(origin, jar, text, referer || origin + '/', ua);
                if (next) { jar = next; continue; }
            } catch (_) { /* 落到下面返回原响应 */ }
        }
        const dec = decryptBtPage(text, ua);
        if (dec) {
            jar = mergeCookie(jar, dec.cookie);
            return {status: 200, data: dec.html, headers: resp.headers || {}, cookie: jar};
        }
        return {status: resp?.status || 0, data: text, headers: resp?.headers || {}, cookie: jar};
    }
    if (lastErr) throw lastErr;
    return {status: resp?.status || 0, data: String(resp?.data || ''), headers: resp?.headers || {}, cookie: jar};
}
