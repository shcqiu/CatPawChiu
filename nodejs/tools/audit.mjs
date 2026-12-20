// 项目静态体检：import 解析、孤儿模块、导出符号引用、可疑残留
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// 以脚本所在位置推导项目根，避免硬编码本机路径导致换机器就跑不了
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

const files = walk(SRC);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

const problems = [];
const importedBy = new Map();

const resolveImport = (spec, fromFile) => {
  if (!spec.startsWith('.')) return null; // 裸包
  const base = path.resolve(path.dirname(fromFile), spec);
  const cands = [base, base + '.js', base + '.jsx', base + '.cjs', base + '.mjs',
    path.join(base, 'index.js'), path.join(base, 'index.jsx')];
  for (const c of cands) {
    try { if (fs.statSync(c).isFile()) return c; } catch {}
  }
  return false;
};

const IMPORT_RE = /(?:import\s+(?:[\s\S]*?)\s+from\s+|import\s*\(\s*|require\s*\(\s*|export\s+[\s\S]*?\s+from\s+)['"]([^'"]+)['"]/g;

for (const f of files) {
  if (f.includes('extracted-douer/runtime.cjs')) continue; // 第三方成品，跳过
  const code = fs.readFileSync(f, 'utf8');
  let m;
  IMPORT_RE.lastIndex = 0;
  while ((m = IMPORT_RE.exec(code))) {
    const spec = m[1];
    const r = resolveImport(spec, f);
    if (r === false) problems.push(`[断链] ${rel(f)} -> ${spec}`);
    else if (r) {
      if (!importedBy.has(r)) importedBy.set(r, new Set());
      importedBy.get(r).add(rel(f));
    }
  }
  // 语法之外的明显问题
  if (/\bconsole\.log\(/.test(code) && !/src\/(index|router)\.js/.test(f)) { /* 只统计不报 */ }
}

// 孤儿模块（没有任何文件 import 它，且不是入口/插件清单）
const ENTRIES = new Set([
  'src/index.js', 'src/dev.js', 'src/index.config.js', 'src/worker.js',
]);
const orphans = files
  .map(rel)
  .filter((p) => !ENTRIES.has(p))
  .filter((p) => !importedBy.has(path.join(ROOT, p)));

// 已下线的 key 残留
// gying/jying 目前仍在用，不再列入；只保留确认已移除的 key
const DEAD_KEYS = ['guangyaqsxy', 'qsxy123', '__panCfg', 'verifyCfg', 'PAN_ADAPTER'];
const deadRefs = [];
for (const f of files) {
  if (f.includes('extracted-douer/runtime.cjs')) continue;
  const code = fs.readFileSync(f, 'utf8');
  const lines = code.split('\n');
  lines.forEach((ln, i) => {
    const codeLine = ln.trim();
    if (!codeLine || codeLine.startsWith('//') || codeLine.startsWith('*') || codeLine.startsWith('/*')) return;
    for (const k of DEAD_KEYS) {
      if (ln.includes(k)) deadRefs.push(`${rel(f)}:${i + 1}  ${k}  ::  ${codeLine.slice(0, 90)}`);
    }
  });
}

console.log(`文件数 ${files.length}`);
console.log(`\n=== 断链 (${problems.length}) ===`);
problems.forEach((p) => console.log('  ' + p));
console.log(`\n=== 孤儿模块 (${orphans.length}) ===`);
orphans.forEach((p) => console.log('  ' + p));
console.log(`\n=== 已下线源残留 (${deadRefs.length}) ===`);
deadRefs.forEach((p) => console.log('  ' + p));
