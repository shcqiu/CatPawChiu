/**
 * 上游移植源的共用底座
 *
 * 背景：上游包把 67 个站源打进一个 9MB 级 bundle，站点实现体与它的框架
 * （请求层 / cheerio 装载 / 文本工具 / 网盘解析 / 图标资源）混在同一个作用域里。
 * 本项目的约定是每个源一个文件、依赖 `src/util/*`，所以移植时把上游那层框架
 * 收敛成这一份最小适配层，站点文件只保留自己的解析逻辑：
 *
 *   we   上游的 axios 实例        → 本项目 util/req.js（带 TLS 降级重试的 axios 实例）
 *   ot   上游的 cheerio 装载       → cheerio.load
 *   OV   上游的「取文本」封装       → 本文件，语义逐行对齐（Referer/UA 默认头、超时）
 *   k0   去标签取纯文本           → 本文件
 *   pr   去首尾空白               → 本文件
 *   XI   相对地址转绝对           → 本文件
 *   jN   从 {list|records|items|data} 里取数组 → 本文件
 *   ur   网盘分享链接聚合解析      → util/pan.js 的 detail()（返回 froms/urls/links，同签名）
 *   xr   网盘播放地址解析          → util/pan.js 的 play()
 *   lr   网盘直链中转              → util/pan.js 的 proxy()
 *   zx   网盘显示名                → globalThis.getPanName（index.js 启动时挂上）
 *   Oi   网盘信息表                → util/pan.js 的 getPanInfos()
 *
 * 这里刻意不引任何上游 runtime 代码，构建产物里不会出现那份 bundle。
 */
import req from '../../util/req.js';
import * as cheerio from 'cheerio';
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos} from '../../util/pan.js';
import * as acorn from 'acorn';
import * as nodeCrypto from 'node:crypto';
import * as nodeZlib from 'node:zlib';
import * as nodeStream from 'node:stream';
import * as nodeHttps from 'node:https';
import * as nodeHttp from 'node:http';
import * as nodeHttp2 from 'node:http2';
import * as nodeUrl from 'node:url';
import * as nodeUtil from 'node:util';
import * as nodeEvents from 'node:events';
import * as nodeAssert from 'node:assert';
import * as nodeNet from 'node:net';
import * as nodeTls from 'node:tls';
import * as nodeTty from 'node:tty';
import * as nodeBuffer from 'node:buffer';
import * as nodePath from 'node:path';
import * as nodeOs from 'node:os';
import * as nodeFs from 'node:fs';
import * as ws from 'ws';
import * as nodeModule from 'node:module';
import * as nodeDiag from 'node:diagnostics_channel';
import * as nodePerf from 'node:perf_hooks';
import * as nodeTimers from 'node:timers/promises';
import * as nodeDns from 'node:dns/promises';
import * as nodeDnsCb from 'node:dns';
import * as nodeConstants from 'node:constants';

/** 上游 `we`：axios 实例（get/post 都返回 {data}） */
export const we = req;

/** 默认 UA（Chrome 126 / Windows），Y3e 与多数站点的请求头都用它 */
export const LVi = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
/** 默认超时 20s */
export const UVi = 20000;

/** 上游 bundle 里的 `He(x)`（esbuild 的 __toESM）：取默认导出用 */
export function He(m) {
    return m && m.__esModule ? m : {__esModule: true, default: m, ...m};
}

/**
 * 上游 bundle 里内嵌模块用 `require('node:xxx')` 取 Node 内置模块。
 * ES module 里没有 require，这里用一张静态表还原（必须是静态 import，
 * 构建成 CJS 单文件后 import.meta.url / createRequire 不可靠）。
 */
const MODULES = {
    'node:crypto': nodeCrypto, crypto: nodeCrypto,
    'node:zlib': nodeZlib, zlib: nodeZlib,
    'node:stream': nodeStream, stream: nodeStream,
    'node:https': nodeHttps, https: nodeHttps,
    'node:http': nodeHttp, http: nodeHttp,
    'node:url': nodeUrl, url: nodeUrl,
    'node:util': nodeUtil, util: nodeUtil,
    'node:events': nodeEvents, events: nodeEvents,
    'node:assert': nodeAssert, assert: nodeAssert,
    'node:net': nodeNet, net: nodeNet,
    'node:tls': nodeTls, tls: nodeTls,
    'node:tty': nodeTty, tty: nodeTty,
    'node:buffer': nodeBuffer, buffer: nodeBuffer,
    'node:path': nodePath, path: nodePath,
    'node:os': nodeOs, os: nodeOs,
    http2: nodeHttp2,
    constants: nodeConstants,
    ws: ws, 'node:ws': ws,
    'node:module': nodeModule, module: nodeModule,
    'node:diagnostics_channel': nodeDiag,
    'node:perf_hooks': nodePerf, perf_hooks: nodePerf,
    'node:timers/promises': nodeTimers, 'timers/promises': nodeTimers,
    'dns/promises': nodeDns, 'node:dns/promises': nodeDns,
    'node:dns': nodeDnsCb, dns: nodeDnsCb,
    fs: nodeFs, 'node:fs': nodeFs,
    nodeFs: nodeFs,
};

const otelStub = {
    trace: {
        getTracer: () => ({
            startSpan: () => ({setAttribute() {}, setStatus() {}, recordException() {}, end() {}, spanContext: () => ({})}),
            startActiveSpan: (_n, fn) => fn({setAttribute() {}, setStatus() {}, recordException() {}, end() {}, spanContext: () => ({})}),
        }),
    },
    context: {active: () => ({}), with: (_c, fn) => fn()},
    SpanStatusCode: {UNSET: 0, OK: 1, ERROR: 2},
    SpanKind: {INTERNAL: 0, CLIENT: 1},
};

export function req_(name) {
    if (name === 'supports-color') return {supportsColor: false, stdout: false, stderr: false};
    if (name === '@opentelemetry/api') return otelStub;
    const m = MODULES[name];
    if (m) return m.default ?? m;
    throw new Error('douer-kit: 未适配的 require: ' + name);
}


/**
 * esbuild 在 bundle 里用的模块互操作 helper。上游的站点体里有内嵌的小模块
 * （dash/MPD 播放器、protobuf 壳），靠这几个 helper 组装，移植时按原语义补齐。
 */
const gQ = Object.defineProperty;
const $Yr = Object.create;
const jYr = Object.getPrototypeOf;
const qYr = Object.getOwnPropertyNames;
const HYr = Object.prototype.hasOwnProperty;

export const gi = (t, e) => {
    for (const r in e) gQ(t, r, {get: e[r], enumerable: true});
};
export const igt = (t, e, r, n) => {
    if (e && (typeof e === 'object' || typeof e === 'function')) {
        for (const i of qYr(e)) {
            if (!HYr.call(t, i) && i !== r) {
                const d = Object.getOwnPropertyDescriptor(e, i);
                gQ(t, i, {get: () => e[i], enumerable: !d || d.enumerable});
            }
        }
    }
    return t;
};
export const VYr = (t) => igt(gQ({}, '__esModule', {value: true}), t);
/** CommonJS 惰性包装：var X = S((exports, module) => {...})，调用 X() 取 exports */
export const S = (t, e) => () => {
    if (!e) {
        e = {exports: {}};
        t(e.exports, e);
    }
    return e.exports;
};
/** 惰性初始化包装 */
export const ye = (t, e) => () => {
    if (t) {
        e = t(t = 0);
    }
    return e;
};

/** acorn 解析器：上游的「远程源协议配置」用它把 JS 配置文本读成声明表，项目里 acorn 本来就是依赖 */
export const acornParse = (src, opts) => acorn.parse(src, opts);

/** 上游 `ot`：cheerio.load；传空值时给一个空文档，避免站点在异常分支里炸掉 */
export function ot(html) {
    return cheerio.load(typeof html === 'string' ? html : String(html ?? ''));
}

/** 上游 `k0`：去掉脚本/样式/标签，解实体，压空白 */
export function k0(t = '') {
    return String(t || '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/gi, ' ')
        .replace(/&amp;/gi, '&')
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
}

/** 上游 `pr` */
export function pr(t) {
    return String(t ?? '').trim();
}

/** 上游 `XI`：把站内相对地址拼成绝对地址 */
export function XI(t = '', e) {
    let r = String(t || '').trim().replace(/^["']|["']$/g, '');
    if (!r) return '';
    if (/^https?:\/\//i.test(r)) return r;
    if (r.startsWith('//')) return 'https:' + r;
    if (r.startsWith('/')) return e + r;
    return e + '/' + r.replace(/^\.\//, '');
}

/** 上游 `jN`：从各种列表包装里取数组 */
export function jN(t = {}) {
    const e = t?.data ?? t;
    if (Array.isArray(e)) return e;
    if (Array.isArray(e?.list)) return e.list;
    if (Array.isArray(e?.records)) return e.records;
    if (Array.isArray(e?.items)) return e.items;
    return [];
}

/** 上游 `Y3e`：默认请求头（UA + 语言 + Referer） */
export function Y3e(t, e) {
    return {
        'User-Agent': LVi,
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Referer: e || t + '/',
    };
}

/**
 * 上游 `OV`：取页面文本。
 * 第 3 个参数支持 {method, headers, referer, data, timeout}。
 */
export async function OV(t, e, r = {}) {
    const n = /^https?:\/\//i.test(e) ? e : XI(e, t);
    const i = await we(n, {
        method: r.method || 'get',
        headers: {...Y3e(t, r.referer), ...(r.headers || {})},
        data: r.data,
        timeout: r.timeout || UVi,
        responseType: 'text',
        transformResponse: [(s) => s],
    });
    return String(i.data || '');
}

/** 上游 `ur`：网盘分享链接 → {froms, urls, links}（util/pan.js 同签名） */
export function ur(links, ctx) {
    return panDetail(links, ctx);
}

/** 上游 `xr`：网盘播放地址解析 */
export function xr(inReq, outResp) {
    return panPlay(inReq, outResp);
}

/** 上游 `lr`：网盘直链中转 */
export function lr(inReq, outResp) {
    return panProxy(inReq, outResp);
}

/** 上游 `zx`：网盘显示名（线路名前缀） */
export async function zx(key) {
    return globalThis.getPanName?.(key) || '';
}

/** 上游 `Oi`：网盘信息表 */
export function Oi() {
    return getPanInfos();
}

export {getPanInfos};
