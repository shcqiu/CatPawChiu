/**
 * JS 目录自动站源 —— 把 <NODE_PATH>/js/*.js 里的脚本直接注册成站源
 *
 * 加载器逐行对齐神秘包 Lmentor 的 mAa/pAa/oAa/cAa/hAa/Fet：
 *  - 目录固定 <NODE_PATH>/js（与神秘包一致，用户把 .js 丢进去即生效）
 *  - 脚本用 ESM 写法：import x from 'y' + export default；用原生动态 import() 加载（完整 ESM 语法）
 *  - import 说明符 core/xxx.js、util/xxx.js、包名统一从 __CAT_JS_UTIL 注入表取
 *  - 文件名（去掉 .js）当站源 key；export default 可以是 {meta, api} 或工厂函数
 *
 * 与本项目自带 custom-source.js 的 js-local 区别：
 *  - js-local 要在配置端逐条登记路径且是 CommonJS(module.exports) 格式
 *  - 这里零配置：扫目录即注册，且兼容神秘包那套 ESM 脚本
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

import req from './req.js';
import * as misc from './misc.js';
import * as pan from './pan.js';
import * as htmlParser from './htmlParser.js';
import * as playMode from './play-mode.js';
import * as utils from './utils.js';
import * as titleClean from './title-clean.js';
import * as timeouts from './timeouts.js';
import * as safeUrl from './safe-url.js';
import * as network from './network.js';
import * as linkDetect from './linkDetect.js';
import * as maccmsSubclass from './maccms-subclass.js';
import * as siteList from './site-list.js';
import axios from 'axios';
import cheerio from 'cheerio';
import CryptoJS from 'crypto-js';
import iconv from 'iconv-lite';
import qs from 'qs';

export const JS_DIR = path.join(process.env.NODE_PATH || process.cwd(), 'js');
const ORDER_KEY = '/js/order';
const cache = new Map(); // filePath -> {mtimeMs, size, spider, error}

/** 和神秘包一致：文件名 stem 做 key，非法字符 -> _ */
export function keyOf(filename) {
    return String(filename || '')
        .replace(/\.js$/i, '')
        .trim()
        .replace(/[^\u4e00-\u9fa5a-zA-Z0-9_\-]/g, '_');
}

/** 确保目录存在（用户可直接往里丢 JS） */
export function ensureJsDir() {
    try { fs.mkdirSync(JS_DIR, {recursive: true}); } catch (_) {}
    return JS_DIR;
}

/** JS 上传上限，和 Lmentor 一致默认 5MB，可用 JS_MAX_UPLOAD_MB 调（封顶 20MB） */
export function maxUploadBytes() {
    const n = Number(process.env.JS_MAX_UPLOAD_MB || 0);
    if (!Number.isFinite(n) || n <= 0) return 5 * 1024 * 1024;
    return Math.min(Math.floor(n * 1024 * 1024), 20 * 1024 * 1024);
}

/** 文件名必须是纯 basename + .js，杜绝 ../ 写穿目录 */
export function safeJsName(raw) {
    const name = String(raw || '').trim().replace(/^\.\/+/, '');
    if (!name || path.basename(name) !== name || /[\/\\\0-\x1f\x7f]/.test(name) || !/\.js$/i.test(name)) {
        throw new Error('文件名非法或后缀不是 .js');
    }
    return name;
}

const sizeStr = (n) => !n || n < 1024 ? `${n || 0}B` : n < 1048576 ? `${(n / 1024).toFixed(0)}K` : `${(n / 1048576).toFixed(1)}M`;

/** 列出目录里的 JS 文件；/js/order 里登记过的优先，其余按文件名排 */
export async function listJsFiles(server) {
    ensureJsDir();
    const all = [];
    try {
        for (const ent of fs.readdirSync(JS_DIR, {withFileTypes: true})) {
            if (!ent.isFile() || !/\.js$/i.test(ent.name) || ent.name.startsWith('.upload-')) continue;
            try {
                const st = fs.statSync(path.join(JS_DIR, ent.name));
                all.push({name: ent.name, path: path.join(JS_DIR, ent.name), size: st.size, size_str: sizeStr(st.size), mtime: st.mtimeMs, key: keyOf(ent.name)});
            } catch (_) {}
        }
    } catch (_) { return []; }
    let order = [];
    try { order = await server?.db?.getObjectDefault?.(ORDER_KEY, []) || []; } catch (_) {}
    const byName = new Map(all.map(f => [f.name, f]));
    const out = [];
    const seen = new Set();
    for (const name of Array.isArray(order) ? order : []) {
        const f = byName.get(String(name));
        if (f && !seen.has(f.name)) { out.push(f); seen.add(f.name); }
    }
    all.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')).forEach(f => {
        if (!seen.has(f.name)) out.push(f);
    });
    return out;
}

/** 写 JS 文件：支持文本或 Buffer；先写临时文件再 rename，避免半截脚本被加载 */
export async function writeJsFile(server, rawName, data, {overwrite = false} = {}) {
    const name = safeJsName(rawName);
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data ?? ''), 'utf8');
    if (!buf.length) throw new Error('文件内容为空');
    if (buf.length > maxUploadBytes()) {
        const e = new Error(`文件超过 ${(maxUploadBytes() / 1048576).toFixed(1)}MB 上限`);
        e.code = 'JS_UPLOAD_TOO_LARGE';
        throw e;
    }
    ensureJsDir();
    const target = path.join(JS_DIR, name);
    if (!overwrite && fs.existsSync(target)) {
        const e = new Error(`文件 ${name} 已存在，确认覆盖后重试`);
        e.code = 'JS_UPLOAD_EXISTS';
        e.name = name;
        throw e;
    }
    const tmp = path.join(JS_DIR, `.upload-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
    try {
        await fs.promises.writeFile(tmp, buf, {flag: 'wx'});
        await fs.promises.rename(tmp, target);
    } finally {
        try { await fs.promises.unlink(tmp); } catch (_) {}
    }
    return {name, key: keyOf(name), size: buf.length, size_str: sizeStr(buf.length), path: target};
}

export async function deleteJsFile(server, rawName) {
    const name = safeJsName(rawName);
    try { await fs.promises.unlink(path.join(JS_DIR, name)); }
    catch (e) { if (e?.code !== 'ENOENT') throw e; }
    try {
        const order = await server?.db?.getObjectDefault?.(ORDER_KEY, []);
        if (Array.isArray(order) && order.includes(name)) await server.db.push(ORDER_KEY, order.filter(x => x !== name));
    } catch (_) {}
    return {name};
}

export async function saveJsOrder(server, body) {
    const raw = Array.isArray(body) ? body : (Array.isArray(body?.order) ? body.order : []);
    const order = [];
    for (const item of raw) {
        try {
            const name = safeJsName(typeof item === 'string' ? item : item?.name);
            if (!order.includes(name)) order.push(name);
        } catch (_) {}
    }
    await server?.db?.push?.(ORDER_KEY, order);
    return order;
}

/** 「本地JS」管理入口的占位源：空接口，配置端齿轮挂在这里 */
export const jsManagerSpider = {
    meta: {key: 'localjs', name: '📦 本地JS', type: 3, js: true},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', async () => ({class: [], filters: {}, list: []}));
        fastify.post('/category', async () => ({page: 1, pagecount: 1, total: 0, limit: 0, list: []}));
        fastify.post('/detail', async () => ({list: []}));
        fastify.post('/play', async () => ({parse: 0, url: '', header: {}}));
        fastify.post('/search', async () => ({page: 1, pagecount: 1, total: 0, limit: 0, list: []}));
    },
};

/**
 * 下面这套加载器逐行对齐 Lmentor 神秘包的 mAa/pAa/oAa/cAa/hAa/Fet：
 *  - 用原生动态 import()（data: URL）加载脚本，天然支持完整 ESM 语法
 *    （解构导入、别名、* as、多行 import、副作用 import —— vm 正则替换这些都处理不了）
 *  - import 说明符分三类：core/xxx.js、util/xxx.js、包名；统一从 __CAT_JS_UTIL 注入表取
 *  - 依赖注入表既挂 globalThis 又通过闭包传入，双保险（bundle 内 globalThis 一定可读）
 *  - 若脚本用了相对路径 ./ ../ 且磁盘上真有该文件，则走真实文件 import（兼容多文件脚本）
 */

/** 把包名/路径规整成注入表键：core/xxx.js -> xxx, util/xxx.js -> xxx, axios -> axios */
function moduleKeyOf(spec) {
    const s = String(spec || '').trim();
    let m = s.match(/(?:^|\/)core\/([A-Za-z0-9_-]+)\.js$/);
    if (m) return m[1];
    m = s.match(/(?:^|\/)util\/([A-Za-z0-9_-]+)\.js$/);
    if (m) return m[1];
    return s;
}

/** 判断说明符能否从注入表解析 */
function resolvableSpec(spec, table) {
    const key = moduleKeyOf(spec);
    return Object.prototype.hasOwnProperty.call(table, key) ? key : null;
}

/**
 * 把一条 import 语句改写成从 __CAT_JS_UTIL 取值。
 * 支持：import X from 'y' / import * as X from 'y' / import {a, b as c} from 'y'
 *       / import X, {a} from 'y' / import 'y'（副作用 import 保留从注入表触发）
 */
function rewriteImport(bindingText, spec, table) {
    const key = resolvableSpec(spec, table);
    if (!key) return null; // 无法解析：调用方保留原句（让 data: import 自然报错）
    const ref = `globalThis.__CAT_JS_UTIL[${JSON.stringify(key)}]`;
    const binding = String(bindingText || '').trim();
    const parts = [];
    // import * as X from 'y'
    const ns = binding.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (ns) return `const ${ns[1]} = ${ref};`;
    // 拆 default 绑定与 { named }
    let def = '';
    let named = '';
    const brace = binding.indexOf('{');
    if (brace === -1) {
        if (binding) def = binding;
    } else {
        def = binding.slice(0, brace).replace(/,\s*$/, '').trim();
        const close = binding.indexOf('}', brace);
        named = close >= 0 ? binding.slice(brace + 1, close) : '';
    }
    if (def) parts.push(`const ${def} = ${ref} && ${ref}.default !== undefined ? ${ref}.default : ${ref};`);
    if (named.trim()) {
        const pairs = named.split(',').map(x => x.trim()).filter(Boolean).map(x => {
            const alias = x.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
            return alias ? `${alias[1]}: ${alias[2]}` : x;
        });
        parts.push(`const { ${pairs.join(', ')} } = ${ref};`);
    }
    // 副作用 import 'y'（binding 空）：保留引用以触发潜在副作用，同时不报错
    if (!parts.length) return `void ${ref};`;
    return parts.join('\n');
}

/** 替换脚本里所有 import 语句（含多行、副作用），无法解析的保留原样 */
function rewriteImports(code, table) {
    const re = /import\s+([\s\S]*?)\s+from\s+(['"])([^'"]+)\2\s*;?|import\s+(['"])([^'"]+)\4\s*;?/g;
    return code.replace(re, (full, binding, _q1, spec, _q2, sideSpec) => {
        const s = spec || sideSpec;
        const out = rewriteImport(binding || '', s, table);
        return out === null ? full : out;
    });
}

/** 注入表：和神秘包 __CAT_JS_UTIL 对齐，键为 core/util 短名或包名 */
function buildUtilTable(server) {
    const reqCtx = (key, def) => server?.db?.getObjectDefault?.(`/jsConfig/${key}`, def ?? {});
    return {
        // npm 包
        axios: axios.default || axios,
        cheerio: cheerio.default || cheerio,
        'crypto-js': CryptoJS,
        'iconv-lite': iconv,
        qs,
        // node 内置
        crypto,
        fs,
        path,
        os,
        'node:crypto': crypto,
        'node:fs': fs,
        'node:path': path,
        'node:os': os,
        // 项目 util（短名，供 util/xxx.js 解析）
        req,
        misc,
        pan,
        htmlParser,
        playMode,
        utils,
        titleClean,
        timeouts,
        safeUrl,
        network,
        linkDetect,
        maccmsSubclass,
        siteList,
        // 同时保留 util/xxx.js 全名键，兼容脚本直接写全路径
        'util/req.js': req,
        'util/misc.js': misc,
        'util/pan.js': pan,
        'util/htmlParser.js': htmlParser,
        'util/play-mode.js': playMode,
        'util/utils.js': utils,
        'util/title-clean.js': titleClean,
        'util/timeouts.js': timeouts,
        'util/safe-url.js': safeUrl,
        'util/network.js': network,
        'util/linkDetect.js': linkDetect,
        'util/maccms-subclass.js': maccmsSubclass,
        'util/site-list.js': siteList,
        // 运行时上下文
        'runtime-context': {getConfig: reqCtx, getDb: () => server?.db},
        'core/runtime-context.js': {getConfig: reqCtx, getDb: () => server?.db},
    };
}

/** 校验导出对象并规范化 meta（对齐 hAa） */
function normalizeSpider(exported, fallback) {
    if (!exported || typeof exported !== 'object') throw new Error('JS 模块导出值不是 spider 对象');
    if (!exported.meta || typeof exported.meta !== 'object') throw new Error('JS 模块缺少 meta');
    if (typeof exported.api !== 'function') throw new Error('JS 模块缺少 api(fastify)');
    const meta = {...exported.meta};
    const key = keyOf(meta.key || fallback?.key || fallback?.name || 'local_js');
    const name = String(meta.name || fallback?.name || key || '本地JS').trim();
    if (!key) throw new Error('JS spider key 不能为空');
    return {...exported, meta: {...meta, key, name, type: Number(meta.type ?? fallback?.type ?? 3), js: true}};
}

/** 用原生 import 加载单个脚本模块，返回 export default（对齐 mAa/fAa） */
async function importScriptModule(filePath, code) {
    const table = globalThis.__CAT_JS_UTIL;
    // 相对路径 ./ ../ 且磁盘上有对应文件 -> 走真实文件 import（多文件脚本）
    const relSpecs = [...code.matchAll(/(?:from|import)\s+['"](\.{1,2}\/[^'"]+)['"]/g)].map(m => m[1]);
    if (relSpecs.length) {
        const fsMod = await import('node:fs');
        const pathMod = await import('node:path');
        const {pathToFileURL} = await import('node:url');
        const hasReal = relSpecs.some(spec => {
            try {
                const target = pathMod.resolve(pathMod.dirname(filePath), spec);
                return fsMod.existsSync(target) || fsMod.existsSync(`${target}.js`) ||
                    fsMod.existsSync(pathMod.join(target, 'index.js'));
            } catch (_) { return false; }
        });
        if (hasReal) {
            const st = fs.statSync(filePath);
            const url = pathToFileURL(filePath);
            url.searchParams.set('mtime', String(Math.floor(st.mtimeMs)));
            const mod = await import(url.href);
            return mod.default || mod;
        }
    }
    // 常规：改写 import 为注入表取值，再 data: URL 动态 import
    const rewritten = rewriteImports(code, table);
    const mod = await import(`data:text/javascript;charset=utf-8,${encodeURIComponent(rewritten)}`);
    return mod.default || mod;
}

/** 加载单个 JS 文件 -> {meta, api}；失败返回 {error} */
async function loadOne(filePath, server, displayName) {
    let stat;
    try { stat = fs.statSync(filePath); } catch (e) { return {error: e.message}; }
    const hit = cache.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) return hit;

    let out = {error: ''};
    try {
        // 每次加载都刷新注入表（server 可能变），挂到 globalThis 供 data: 模块读取
        globalThis.__CAT_JS_UTIL = buildUtilTable(server);
        const code = fs.readFileSync(filePath, 'utf8');
        const exported = await importScriptModule(filePath, code);
        if (!exported) throw new Error('JS 模块没有可用导出');
        // 工厂函数：传配置 + 名字（兼容神秘包 (name, config) 调用约定）
        const built = typeof exported === 'function'
            ? await Promise.resolve(exported(displayName || {}, {server}))
            : exported;
        const spider = normalizeSpider(await Promise.resolve(built), {name: displayName});
        out = {spider, error: ''};
    } catch (e) {
        out = {error: e?.message || String(e)};
        console.warn(`[js-dir] 加载 ${path.basename(filePath)} 失败:`, out.error);
    }
    cache.set(filePath, {mtimeMs: stat.mtimeMs, size: stat.size, ...out});
    return out;
}

/**
 * 扫描 JS 目录，返回可直接 push 进 buildSpiders 的站源数组。
 * 每个站源的 api 在调用时才真正加载脚本（惰性），失败时给空站源，不影响其它源。
 */
export async function loadJsDirSources(server) {
    // Lmentor 原实现全量注册，不对文件名做静默过滤；真正的 key 冲突交给
    // router.js buildSpiders 的统一去重处理，避免合法添加的脚本被悄悄丢弃。
    const files = await listJsFiles(server);

    const spiders = [];
    const siteNames = new Map();
    try {
        const list = await server?.db?.getObjectDefault?.('/sites/list', []);
        if (Array.isArray(list)) list.forEach(s => { if (s?.key) siteNames.set(s.key, s.name); });
    } catch (_) {}

    for (const file of files) {
        const key = keyOf(file.name);
        if (!key) continue;
        const filePath = file.path;
        const name = siteNames.get(key) || key;
        const rec = await loadOne(filePath, server, name);
        const meta = rec.spider?.meta
            ? {...rec.spider.meta, key, name}
            : {key, name, type: 3};
        spiders.push({
            meta,
            api: async (fastify) => {
                if (!rec.spider) {
                    // 加载失败：注册空接口，客户端看到「无内容」而不是 500
                    fastify.post('/home', async () => ({class: [], filters: {}, list: []}));
                    fastify.post('/category', async () => ({page: 1, pagecount: 1, limit: 0, list: []}));
                    fastify.post('/detail', async () => ({list: []}));
                    fastify.post('/play', async () => ({parse: 0, url: '', error: rec.error}));
                    fastify.post('/search', async () => ({page: 1, pagecount: 1, limit: 0, list: []}));
                    return;
                }
                await rec.spider.api(fastify);
            },
        });
    }
    return spiders;
}

/** 配置改动后清缓存，下次 buildSpiders 重新加载 */
export function clearJsDirCache() {
    cache.clear();
}

export default {loadJsDirSources, clearJsDirCache, ensureJsDir, keyOf, JS_DIR};
