#!/usr/bin/env node
/**
 * 构建后校验：配置中心的 GET /config 接口必须返回 {code:0,data}
 *
 * 背景：2026-12-08 TG搜 配置面板弹「请求失败」，根因是
 * src/website/spider-cfg-tgsou.js 的 GET /config 直接 res.send(裸对象)，
 * 而前端 App.jsx 的 http 拦截器要求所有响应带 code===0。
 * 这类接口新增/重建时很容易再犯，所以把契约检查固化到 build 里。
 *
 * 本脚本只做**静态源码检查**，不启动服务、不发网络请求：
 *   1. 扫描 src/website/*.js 里所有 `fastify.get('/config', ...)`；
 *   2. 在该路由块里确认出现了 `code: 0`；
 *   3. 顺带检查 danmu-status.js 里配置页用的 /danmu/service 与 /danmu/last。
 *
 * 这样既能覆盖通过 cfgPlugins 动态注册的接口（tgsou / pansou），
 * 又不会像运行时探测那样因为某个源需要参数而误报。
 */
import {readdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const websiteDir = path.join(root, 'src', 'website');
const indexFile = path.join(websiteDir, 'index.js');
const cfgPluginFile = path.join(websiteDir, 'spider-cfg.js');
const danmuStatusFile = path.join(root, 'src', 'danmu-status.js');

const read = (file) => readFileSync(file, 'utf8');

/** `import xxx from './yyy.js'` -> Map(变量名 -> 文件名) */
const parseImports = (src) => {
    const out = new Map();
    const re = /import\s+(\w+)(?:\s*,\s*\{[^}]*\})?\s+from\s+['"]\.\/([\w.-]+\.js)['"]/g;
    let m;
    while ((m = re.exec(src))) out.set(m[1], m[2]);
    return out;
};

/** src/website/index.js 里 `fastify.register(quark, {prefix:'/quark'})` -> Map(文件名 -> 前缀) */
const parseRegisterPrefixes = (src, imports) => {
    const out = new Map();
    const re = /fastify\.register\(\s*(\w+)\s*,\s*\{\s*prefix:\s*['"]([^'"]+)['"]\s*\}\s*\)/g;
    let m;
    while ((m = re.exec(src))) {
        const file = imports.get(m[1]);
        if (file) out.set(file, m[2]);
    }
    return out;
};

/** spider-cfg.js 里 `{key:'tgsou', prefix:'/spider-cfg/tgsou', plugin: tgsouCfg}` -> Map(文件名 -> 前缀) */
const parseCfgPluginPrefixes = (src) => {
    const imports = parseImports(src);
    const out = new Map();
    const re = /\{\s*key:\s*['"][^'"]+['"]\s*,\s*prefix:\s*['"]([^'"]+)['"]\s*,\s*plugin:\s*(\w+)\s*\}/g;
    let m;
    while ((m = re.exec(src))) {
        const file = imports.get(m[2]);
        if (file) out.set(file, m[1]);
    }
    return out;
};

/** 取路由处理函数的源码片段（到下一个 fastify. 或 1600 字符为止） */
const routeBlock = (src, index) => {
    const next = src.indexOf('fastify.', index + 8);
    return src.slice(index, next > index ? next : Math.min(src.length, index + 1600));
};

const failures = [];
const checks = [];

const indexSrc = read(indexFile);
const importMap = parseImports(indexSrc);
const prefixByFile = parseRegisterPrefixes(indexSrc, importMap);
for (const [file, prefix] of parseCfgPluginPrefixes(read(cfgPluginFile))) {
    prefixByFile.set(file, prefix);
}

const files = readdirSync(websiteDir)
    .filter((f) => f.endsWith('.js') && f !== 'index.js')
    .sort();

for (const file of files) {
    const src = read(path.join(websiteDir, file));
    const re = /fastify\.get\(\s*['"]\/config['"]/g;
    let m;
    while ((m = re.exec(src))) {
        const block = routeBlock(src, m.index);
        const ok = /code\s*:\s*0/.test(block);
        const prefix = prefixByFile.get(file) || '(前缀未识别)';
        checks.push({endpoint: `${prefix}/config`, file, ok});
    }
}

// 配置页还会直接读这两条；它们定义在 danmu-status.js 而不是 website 插件里
const danmuStatusSrc = read(danmuStatusFile);
for (const endpoint of ['/danmu/service', '/danmu/last']) {
    const index = danmuStatusSrc.indexOf(`fastify.get('${endpoint}'`);
    const ok = index >= 0 && /code\s*:\s*0/.test(routeBlock(danmuStatusSrc, index));
    checks.push({endpoint: `/website${endpoint}`, file: 'src/danmu-status.js', ok});
}

console.log('配置接口契约检查（GET 必须返回 {code:0,data}）：');
for (const c of checks) {
    console.log(`${c.ok ? '·' : '✗'} ${c.endpoint}  [${c.file}]`);
    if (!c.ok) failures.push(c);
}

if (!checks.length) {
    console.error('✗ 没有扫描到任何 GET /config 接口，检查脚本本身可能失效');
    process.exit(1);
}
if (failures.length) {
    console.error(`\n✗ ${failures.length} 个配置接口未返回 {code:0,data}，前端会弹「请求失败」`);
    process.exit(1);
}
console.log(`\n✓ ${checks.length} 个配置接口契约检查通过`);
