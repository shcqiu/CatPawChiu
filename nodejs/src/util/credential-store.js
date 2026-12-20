/**
 * 凭证持久化公共层
 *
 * 目标：
 * 1. 凭证不再依赖 config 里的占位值派生 DB key（默认值一变就找不到旧 Cookie）；
 * 2. 写入时留一份影子副本，导入/同步时可合并，避免整库覆盖把登录态清掉；
 * 3. 兼容旧数据，读取时自动迁移。
 *
 * 注意：稳定键必须存在，空字符串代表“用户主动清空”，不能拿旧数据把它复活。
 */

import {chmodPrivate} from './fs-safe.js';

const ROOT = '/credentials';
const SHADOW = '/credentialsBackup';

/** 会被配置导入 / WebDAV 覆盖的凭证分组 */
export const CREDENTIAL_GROUPS = [
    'credentials',
    'credentialsBackup',
    'uc',
    'quark',
    'y115',
    'ali',
    'baidu',
    'tyi',
    'yun',
    'pan123',
    'guangyapan',
    'xunlei',
    'pan-sites',
    'site-accounts',
    // 站源账号的 Cookie / 账号密码实际存在各自的 DB 分组里（不是 /site-accounts），
    // 不列进来等于「扫码登录成功，但导入 / WebDAV 一同步就掉登录」。
    'gying',
    'woniu',
    'miniyingshi',
    '123ypzysq',
    'doubi',
];

const getObj = async (server, path, def = {}) => {
    try {
        const v = await server.db.getObjectDefault(path, def);
        return v && typeof v === 'object' ? v : def;
    } catch (_) {
        return def;
    }
};

const isMissing = (v) => v === undefined || v === null;

/**
 * 读稳定凭证。
 * stable 为 null 表示从未写过，才会尝试旧 key / 影子副本。
 */
export async function getCredential(server, key, legacyLoader) {
    const path = `${ROOT}/${key}`;
    let stable = null;
    try {
        stable = await server.db.getObjectDefault(path, null);
    } catch (_) {}
    if (!isMissing(stable)) return stable;

    let legacy = '';
    if (legacyLoader) {
        try {
            legacy = (await legacyLoader()) || '';
        } catch (_) {}
    }
    if (legacy) {
        // 迁移时同时补影子副本，旧键以后被配置改动影响也不怕
        await setCredential(server, key, legacy);
        return legacy;
    }

    const shadow = await getObj(server, `${SHADOW}/${key}`, null);
    return shadow?.value || '';
}

/** 写稳定凭证 + 影子副本（空字符串只写稳定键，表示主动退出） */
export async function setCredential(server, key, value, opts = {}) {
    const v = value === undefined || value === null ? '' : value;
    await server.db.push(`${ROOT}/${key}`, v);
    if (v && opts.shadow !== false) {
        await server.db.push(`${SHADOW}/${key}`, {value: v, at: Date.now()});
    }
}

/** 从旧分组里找第一个像 Cookie 的值，避免误把 ut/token 当 Cookie */
export async function findLegacyCookie(server, group) {
    const obj = await getObj(server, `/${group}`, {});
    for (const v of Object.values(obj)) {
        if (typeof v === 'string' && /__puus|_UP_|;\s*[A-Za-z0-9_]+=|UID=/.test(v)) return v;
    }
    return '';
}

/** node-json-db 的精确旧 key 读取（key 由调用方按旧规则计算） */
export async function legacyValue(server, group, key) {
    const obj = await getObj(server, `/${group}`, {});
    return typeof obj?.[key] === 'string' ? obj[key] : '';
}

const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

/**
 * 合并凭证：导入/远端优先，但缺的、空的用本机补上。
 * 这样既接受远端更新，又不会因为旧备份没有 Cookie 把本机登录态清空。
 */
function mergeCredentialValue(local, incoming) {
    if (isPlainObject(local) && isPlainObject(incoming)) {
        const out = {...local};
        for (const [k, v] of Object.entries(incoming)) {
            out[k] = mergeCredentialValue(local[k], v);
        }
        return out;
    }
    if (Array.isArray(local) && Array.isArray(incoming)) return incoming.length ? incoming : local;
    if (incoming === undefined || incoming === null || incoming === '') return local;
    return incoming;
}

/** 配置库文件（21 组凭证的实际落盘位置）收紧到私有权限 */
export function hardenCredentialStore(server) {
    const filename = String(server?.db?.config?.filename || '');
    if (!filename) return false;
    return chmodPrivate(filename);
}

/** 把本机凭证合并进即将覆盖整库的数据，返回新对象 */
export async function mergeLocalCredentials(server, incoming) {
    const data = isPlainObject(incoming) ? JSON.parse(JSON.stringify(incoming)) : {};
    for (const group of CREDENTIAL_GROUPS) {
        const local = await getObj(server, `/${group}`, {});
        if (!Object.keys(local).length) continue;
        data[group] = mergeCredentialValue(local, data[group]);
    }
    return data;
}

/** 当前完整凭证快照（用于恢复/诊断） */
export async function snapshotCredentials(server) {
    const out = {};
    for (const group of CREDENTIAL_GROUPS) {
        const value = await getObj(server, `/${group}`, {});
        if (Object.keys(value).length) out[group] = JSON.parse(JSON.stringify(value));
    }
    return out;
}
