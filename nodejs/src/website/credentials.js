/**
 * 凭证安全兜底
 *
 * 配置库在 packages/dist 下，应用更新有可能重建该目录。除数据库内的稳定键和
 * 影子副本外，再把凭证快照写到 catpaw_data 根目录，尽量做到「更新/换包不丢登录」。
 *
 * 只在凭证分组完全不存在时自动恢复；主动退出后分组仍在（只是值为空），不会复活。
 */
import fs from 'fs';
import path from 'path';
import {CREDENTIAL_GROUPS, snapshotCredentials, hardenCredentialStore} from '../util/credential-store.js';
import {writeFileAtomicPrivate} from '../util/fs-safe.js';

const FILE_NAME = 'credentials-backup.json';
const LAST = '/credentialsBackup/latest';
let timer = null;
let saving = null;

function backupFile(server) {
    const filename = String(server?.db?.config?.filename || '');
    if (!filename) return path.resolve(process.cwd(), FILE_NAME);
    // 玩偶.db.json → packages/dist → packages → catpaw_data
    return path.resolve(path.dirname(filename), '..', '..', FILE_NAME);
}

/** 原子写 + 0600：凭证快照不该让同机其它账号读到 */
async function writeFileAtomic(file, text) {
    await writeFileAtomicPrivate(file, text);
}

export async function backupCredentialsFile(server) {
    if (saving) return saving;
    saving = (async () => {
        const data = await snapshotCredentials(server);
        delete data.credentialsBackup;
        if (!Object.keys(data).length) return {written: false, reason: 'empty'};
        const payload = {__catpawCredentials: 1, at: Date.now(), data};
        const text = JSON.stringify(payload, null, 2);
        const file = backupFile(server);
        await writeFileAtomic(file, text);
        await server.db.push(LAST, {at: payload.at, file, bytes: text.length});
        return {written: true, at: payload.at, file, bytes: text.length};
    })().finally(() => {
        saving = null;
    });
    return saving;
}

async function readBackupFile(server) {
    const file = backupFile(server);
    try {
        const text = await fs.promises.readFile(file, 'utf8');
        const parsed = JSON.parse(text);
        const data = parsed?.__catpawCredentials === 1 ? parsed.data : parsed;
        return data && typeof data === 'object' && !Array.isArray(data) ? data : null;
    } catch (_) {
        return null;
    }
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** 只补缺失键；已存在的空字符串代表主动退出，绝不覆盖 */
export function fillMissing(local, backup) {
    // 数组必须先于「非对象」判断：isObj 已排除数组，否则数组会被 backup 整组覆盖
    if (Array.isArray(local)) return {value: local, changed: false};
    if (!isObj(local) || local === null) return {value: backup, changed: true};
    const out = {...local};
    let changed = false;
    for (const [k, v] of Object.entries(backup || {})) {
        if (!Object.prototype.hasOwnProperty.call(out, k)) {
            out[k] = v;
            changed = true;
        } else if (isObj(out[k]) && isObj(v)) {
            const r = fillMissing(out[k], v);
            if (r.changed) {
                out[k] = r.value;
                changed = true;
            }
        }
    }
    return {value: out, changed};
}

/** 逐组、逐键恢复缺失的凭证；主动清空的值不会被复活 */
export async function restoreCredentialsIfMissing(server) {
    const data = await readBackupFile(server);
    if (!data) return {restored: false, reason: 'no-backup'};
    const restored = [];
    for (const group of CREDENTIAL_GROUPS) {
        if (!data[group] || typeof data[group] !== 'object') continue;
        let current = null;
        try {
            current = await server.db.getObjectDefault(`/${group}`, null);
        } catch (_) {}
        const r = fillMissing(current, data[group]);
        if (!r.changed) continue;
        await server.db.push(`/${group}`, r.value, true);
        restored.push(group);
    }
    return restored.length
        ? {restored: true, groups: restored}
        : {restored: false, reason: 'present'};
}

export default async function credentials(fastify) {
    // 启动时尝试恢复一次，然后定时落盘；unref 不阻止进程退出
    try {
        const r = await restoreCredentialsIfMissing(fastify);
        if (r.restored) console.log('[credentials] restored groups:', (r.groups || []).length);
    } catch (e) {
        console.warn('[credentials] restore failed:', e?.message);
    }
    try {
        await backupCredentialsFile(fastify);
    } catch (e) {
        console.warn('[credentials] backup failed:', e?.message);
    }
    // 配置库里存着全部 21 组凭证，库文件本身也按私有权限处理
    hardenCredentialStore(fastify);
    if (!timer) {
        timer = setInterval(() => {
            backupCredentialsFile(fastify).catch(() => {});
        }, 10 * 60 * 1000);
        timer.unref?.();
    }

    fastify.get('/status', async (req, res) => {
        const data = await snapshotCredentials(req.server);
        const counts = {};
        for (const [group, value] of Object.entries(data)) {
            counts[group] = value && typeof value === 'object' ? Object.keys(value).length : 0;
        }
        const file = backupFile(req.server);
        let fileAt = 0;
        try {
            const raw = JSON.parse(await fs.promises.readFile(file, 'utf8'));
            fileAt = Number(raw?.at) || 0;
        } catch (_) {}
        // 只回「是否已落盘 + 时间 + 各组条数」，不再把本机绝对路径发给调用方
        res.send({code: 0, data: {ready: fileAt > 0, fileAt, groups: counts}});
    });

    fastify.post('/backup', async (req, res) => {
        try {
            const r = await backupCredentialsFile(req.server);
            res.send({code: 0, data: {written: !!r?.written, at: r?.at || 0, bytes: r?.bytes || 0}});
        } catch (e) {
            res.code(500).send({code: -1, message: e?.message || '凭证备份失败'});
        }
    });

    fastify.post('/restore-file', async (req, res) => {
        const data = await readBackupFile(req.server);
        if (!data) return res.code(404).send({code: -1, message: '没有可用的凭证备份文件'});
        let groups = 0;
        for (const group of CREDENTIAL_GROUPS) {
            if (data[group] && typeof data[group] === 'object') {
                await req.server.db.push(`/${group}`, data[group], true);
                groups++;
            }
        }
        res.send({code: 0, data: {groups}, message: '已从凭证备份恢复'});
    });
}

export {backupFile};
