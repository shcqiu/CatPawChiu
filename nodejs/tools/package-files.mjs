/**
 * 整包产物的唯一清单
 *
 * 猫源包在宿主里的形态是「index.js + index.config.js + 两个同名 .md5」四个文件，
 * 同层不能再夹数据库：`陌上尘.db.json` 是首次启动时由服务自己生成的用户数据，
 * 一旦跟包一起发出去，导入时会把用户已经调好的站源列表和开关覆盖掉。
 *
 * 打包 / 同步都从这里取清单，避免哪天又多出一条“顺手把 db 也复制过去”的路径。
 */
import {createHash} from 'node:crypto';
import {existsSync, readdirSync, readFileSync, statSync, unlinkSync} from 'node:fs';
import path from 'node:path';

/** 允许进入整包的文件（顺序即复制与展示顺序） */
export const PKG_FILES = ['index.js', 'index.config.js', 'index.js.md5', 'index.config.js.md5'];

/** 数据库文件（含备份副本）：任何打包路径都必须排除 */
export const isDbFile = (name) => /\.db\.json(\..*)?$/i.test(String(name || ''));

/** 计算文件 md5 */
export const md5File = (file) => createHash('md5').update(readFileSync(file)).digest('hex');

/**
 * 清理 dist 里的不该进包的文件。
 *
 * dist 是构建产物目录，这里只会删数据库文件和历史备份（都该在别处生成），
 * 其它非清单文件只报告、不删除，免得误伤。
 *
 * @param {string} dir 产物目录，默认 dist
 * @returns {{removed: string[], extra: string[]}}
 */
export function cleanDist(dir = 'dist') {
    const removed = [];
    const extra = [];
    if (!existsSync(dir)) return {removed, extra};
    for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (!statSync(full).isFile()) continue;
        if (isDbFile(name) || name.includes('.bak-')) {
            unlinkSync(full);
            removed.push(name);
            continue;
        }
        if (!PKG_FILES.includes(name)) extra.push(name);
    }
    return {removed, extra};
}
