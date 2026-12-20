#!/usr/bin/env node
/**
 * 一条命令把 dist 的整包产物同步到某个包目录
 *
 * 做的事（顺序固定）：校验产物 → 备份目标里的同名文件 → 复制 → 重算并核对 md5 → 回写版本。
 * 四点约束写死在脚本里，别再手工绕过去：
 *   1. 只复制 PKG_FILES 里的四个文件，`*.db.json` 永远不进包、也不动目标里已有的库；
 *   2. 覆盖前把目标文件备份成 `<原名><后缀>`（默认 `.bak-<日期>-sync`，重名自动加序号）；
 *   3. 复制后重新计算目标文件的 md5，和包里的 .md5 不一致就报错退出（不回滚，但会指出文件）；
 *   4. 版本号回写到目标的 package.json（保留宿主写入的 type 字段）。
 *
 * 用法：
 *   node tools/sync-package.mjs --target "D:\...\packages\陌上尘"
 *   node tools/sync-package.mjs --target <dir> --dry-run          # 只打印计划
 *   node tools/sync-package.mjs --target <dir> --version 1.0.2
 *   node tools/sync-package.mjs --target <dir> --bump patch
 */
import {copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {PKG_FILES, isDbFile, md5File} from './package-files.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return fallback;
    const next = argv[i + 1];
    return next && !next.startsWith('--') ? next : true;
};
const has = (name) => argv.includes(`--${name}`);

const target = arg('target');
const from = path.resolve(root, String(arg('from', 'dist')));
const dryRun = Boolean(has('dry-run'));
const stamp = new Date();
const dateTag = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, '0')}${String(stamp.getDate()).padStart(2, '0')}`;
const backupSuffix = String(arg('backup-suffix', `.bak-${dateTag}-sync`));

const die = (msg) => {
    console.error(`✗ ${msg}`);
    process.exit(1);
};
const log = (...a) => console.log(...a);

if (!target || target === true) {
    die('缺少 --target：请给出要同步到的包目录，例如 --target "D:\\Program Files\\Arcane\\catpaw_data\\packages\\陌上尘"');
}
const targetDir = path.resolve(String(target));
if (!existsSync(targetDir)) {
    if (!has('create')) die(`目标目录不存在：${targetDir}（要新建请加 --create）`);
    if (!dryRun) mkdirSync(targetDir, {recursive: true});
}
if (existsSync(targetDir) && !statSync(targetDir).isDirectory()) die(`目标不是目录：${targetDir}`);

// ── 1. 校验产物：四个文件都在，且 .md5 与文件内容对得上 ──
const problems = [];
const sourceMd5 = {};
for (const name of PKG_FILES) {
    const file = path.join(from, name);
    if (!existsSync(file)) problems.push(`缺少 ${path.relative(root, file)}`);
}
for (const name of ['index.js', 'index.config.js']) {
    if (!existsSync(path.join(from, name))) continue;
    sourceMd5[name] = md5File(path.join(from, name));
    const md5Name = `${name}.md5`;
    if (!existsSync(path.join(from, md5Name))) continue;
    const declared = readFileSync(path.join(from, md5Name), 'utf8').trim().toLowerCase();
    if (declared !== sourceMd5[name]) {
        problems.push(`${md5Name} 与 ${name} 的内容不一致（文件 ${sourceMd5[name]} / 记录 ${declared}），先重新 npm run build`);
    }
}
for (const name of PKG_FILES) {
    if (isDbFile(name)) problems.push(`清单里出现了数据库文件 ${name}`);
}
if (problems.length) {
    problems.forEach((p) => console.error(`✗ ${p}`));
    process.exit(1);
}
log(`产物目录：${from}`);
log(`目标目录：${targetDir}`);
log(`备份后缀：${backupSuffix}`);
log(dryRun ? '模式：试运行（不写任何文件）' : '模式：实际同步');

// ── 2. 备份 + 3. 复制 ──
const backupPath = (file) => {
    let candidate = file + backupSuffix;
    let n = 2;
    while (existsSync(candidate)) candidate = `${file}${backupSuffix}-${n++}`;
    return candidate;
};

const copied = [];
const backups = [];
for (const name of PKG_FILES) {
    const src = path.join(from, name);
    const dst = path.join(targetDir, name);
    const exists = existsSync(dst);
    const same = exists && md5File(dst) === md5File(src);
    if (same) {
        log(`= ${name}：目标已是同一份，跳过`);
        copied.push(name);
        continue;
    }
    if (dryRun) {
        log(`→ ${name}：${exists ? '备份后覆盖' : '新增'}`);
        continue;
    }
    if (exists) {
        const bak = backupPath(dst);
        copyFileSync(dst, bak);
        backups.push(path.basename(bak));
        log(`↺ ${name}：原文件备份为 ${path.basename(bak)}`);
    }
    copyFileSync(src, dst);
    copied.push(name);
    log(`✓ ${name}：已复制（${statSync(dst).size} 字节）`);
}

// ── 4. 复制后核对 md5 ──
if (!dryRun) {
    const bad = [];
    for (const name of ['index.js', 'index.config.js']) {
        const copiedFile = path.join(targetDir, name);
        if (!existsSync(copiedFile)) continue;
        const actual = md5File(copiedFile);
        const declared = readFileSync(path.join(targetDir, `${name}.md5`), 'utf8').trim().toLowerCase();
        if (actual !== declared || (sourceMd5[name] && actual !== sourceMd5[name])) {
            bad.push(`${name}：目标 ${actual} / 记录 ${declared}`);
        }
        log(`· ${name} md5 = ${actual}`);
    }
    if (bad.length) {
        bad.forEach((b) => console.error(`✗ md5 核对失败 ${b}`));
        process.exit(1);
    }

    // 5. 回写版本：package.json 里的 version（宿主写入的 type 原样保留）
    const pkgFile = path.join(targetDir, 'package.json');
    let pkg = {};
    if (existsSync(pkgFile)) {
        try {
            pkg = JSON.parse(readFileSync(pkgFile, 'utf8')) || {};
        } catch (e) {
            die(`目标 package.json 不是合法 JSON，先手工检查：${pkgFile}`);
        }
    }
    const repoVersion = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).version || '0.0.0';
    const bump = arg('bump');
    let version = arg('version', null);
    if (version === true) version = null;
    if (bump) {
        const base = String(pkg.version || repoVersion).split('.').map((n) => Number(n) || 0);
        while (base.length < 3) base.push(0);
        if (bump === 'major') { base[0] += 1; base[1] = 0; base[2] = 0; }
        else if (bump === 'minor') { base[1] += 1; base[2] = 0; }
        else if (bump === 'patch') { base[2] += 1; }
        else die(`--bump 只支持 patch / minor / major，收到 ${bump}`);
        version = base.join('.');
    }
    if (!version) version = pkg.version || repoVersion;
    if (pkg.version === version && !has('force-version')) {
        log(`= 版本未变（${version}），package.json 不改`);
    } else {
        const hadPkg = existsSync(pkgFile);
        const bak = hadPkg ? backupPath(pkgFile) : '';
        if (hadPkg) copyFileSync(pkgFile, bak);
        const next = {...pkg, version, buildAt: stamp.toISOString()};
        writeFileSync(pkgFile, JSON.stringify(next, null, 4) + '\n', 'utf8');
        log(`✓ 版本回写：${path.basename(pkgFile)} version=${version}${hadPkg ? `（旧文件备份为 ${path.basename(bak)}）` : ''}`);
    }
}

log('');
log(dryRun ? '试运行结束，没有写入任何文件。' : `同步完成：复制 ${copied.length} 个文件，备份 ${backups.length} 个。`);
log('数据库文件未包含在内：目标目录里已有的 *.db.json 原样保留，首次启动时才由服务自己生成。');
if (backups.length) log(`备份：${backups.join(', ')}`);
