/**
 * 落盘安全小工具：文件权限收紧 + 路径白名单
 *
 * 背景：凭证快照（credentials-backup.json）与配置库默认是普通权限，同机其它账号可读；
 * 本地 JS 站源又能按配置里的任意绝对路径读文件。这里把两件事收在一个地方。
 */
import fs from 'node:fs';
import path from 'node:path';

const isWin = process.platform === 'win32';

/** 尽力收紧到「仅本人可读写」。Windows 上 chmod 只映射到只读位，属于尽力而为 */
export function chmodPrivate(file) {
    if (!file) return false;
    try {
        fs.chmodSync(file, 0o600);
        return true;
    } catch (_) {
        return false;
    }
}

/** 配置库里存着 21 组凭证，库文件本身也按私有权限处理 */
export function hardenDbFile(server) {
    const filename = String(server?.db?.config?.filename || '');
    if (!filename) return '';
    chmodPrivate(filename);
    return filename;
}

/** 原子写 + 私有权限 */
export async function writeFileAtomicPrivate(file, text) {
    await fs.promises.mkdir(path.dirname(file), {recursive: true});
    const tmp = `${file}.tmp`;
    await fs.promises.writeFile(tmp, text, {encoding: 'utf8', mode: 0o600});
    await fs.promises.rename(tmp, file);
    chmodPrivate(file);
}

function norm(p) {
    const s = path.resolve(p);
    return isWin ? s.toLowerCase() : s;
}

/** child 是否严格位于 parent 目录内（不含 parent 本身） */
export function isInsideDir(child, parent) {
    if (!child || !parent) return false;
    const rel = path.relative(norm(parent), norm(child));
    if (!rel) return false;
    if (rel.startsWith('..')) return false;
    return !path.isAbsolute(rel);
}

/**
 * js-local 站源允许的目录白名单。
 * 默认给两个位置，另外可用环境变量 CATPAW_JS_LOCAL_DIRS 追加（多个用系统路径分隔符隔开）。
 */
export function jsLocalAllowedDirs() {
    const dirs = [];
    const extra = String(process.env.CATPAW_JS_LOCAL_DIRS || '');
    extra.split(path.delimiter).map((x) => x.trim()).filter(Boolean)
        .forEach((d) => dirs.push(path.resolve(d)));
    const base = path.resolve(process.env.NODE_PATH || process.cwd());
    dirs.push(path.join(base, 'js-sources'));
    dirs.push(path.join(process.cwd(), 'js-sources'));
    return [...new Set(dirs)];
}

/** 把配置里的 js-local 路径解析成绝对路径，并确认落在白名单目录内 */
export function resolveJsLocalPath(raw) {
    const p = String(raw || '').trim();
    if (!p) throw new Error('本地JS源缺少文件路径');
    if (p.includes('\0')) throw new Error('本地JS源路径非法');
    const abs = path.resolve(p);
    const dirs = jsLocalAllowedDirs();
    if (!dirs.some((d) => isInsideDir(abs, d))) {
        throw new Error(`本地JS源只允许放在白名单目录内：${dirs.join(' | ')}`
            + '（可用环境变量 CATPAW_JS_LOCAL_DIRS 追加目录）');
    }
    return abs;
}

export default {
    chmodPrivate,
    hardenDbFile,
    writeFileAtomicPrivate,
    isInsideDir,
    jsLocalAllowedDirs,
    resolveJsLocalPath,
};
