/**
 * 我的网盘 · 光鸭云盘
 *
 * 凭证：/guangyapan/cookie 存的是 refresh_token（扫码后写入）
 * 列表：POST api.guangyapan.com/nd.bizuserres.s/v1/file/get_file_list
 * 直链：POST /nd.bizuserres.s/v1/get_res_download_url → data.signedURL
 */
import crypto from 'crypto';
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG, TIMEOUT_NORMAL} from '../timeouts.js';

const API = 'https://api.guangyapan.com';
const ACCOUNT = 'https://account.guangyapan.com';
const CLIENT_ID = 'aMe-8VSlkrbQXpUR';
const PAGE_SIZE = 200;

let memAccess = '';

const deviceId = async (server) => {
    let id = await server.db.getObjectDefault('/guangyapan/device_id', '');
    if (!id) {
        id = crypto.randomBytes(16).toString('hex');
        await server.db.push('/guangyapan/device_id', id);
    }
    return id;
};

const webHeaders = (did) => ({
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Client-Id': CLIENT_ID,
    'X-Client-Version': '0.0.1',
    'X-Device-Id': did,
    'X-Device-Model': 'chrome%2F147.0.0.0',
    'X-Device-Name': 'PC-Chrome',
    'X-Device-Sign': `wdi10.${did}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`,
    'X-Net-Work-Type': 'NONE',
    'X-OS-Version': 'Win32',
    'X-Platform-Version': '1',
    'X-Protocol-Version': '301',
    'X-Provider-Name': 'NONE',
    'X-SDK-Version': '9.0.2',
});

async function getAccess(server, force = false) {
    if (memAccess && !force) return memAccess;
    const refresh = String(await server.db.getObjectDefault('/guangyapan/cookie', '')).trim();
    if (!refresh) return '';
    const did = await deviceId(server);
    const r = await client.post(`${ACCOUNT}/v1/auth/token`, {
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: CLIENT_ID,
    }, {headers: webHeaders(did), timeout: TIMEOUT_NORMAL});
    const data = r.data || {};
    const access = String(data.access_token || data.accessToken || '').trim();
    if (access) {
        memAccess = access;
        const next = String(data.refresh_token || data.refreshToken || '').trim();
        if (next && next !== refresh) await server.db.push('/guangyapan/cookie', next);
    }
    return access;
}

async function call(server, path, body, force = false) {
    const access = await getAccess(server, force);
    if (!access) throw new Error('光鸭云盘未登录');
    const did = await deviceId(server);
    const r = await client.post(API + path, body || {}, {
        headers: {
            Accept: 'application/json, text/plain, */*',
            'Content-Type': 'application/json',
            Did: did,
            Dt: '4',
            Authorization: `Bearer ${access}`,
        },
        timeout: TIMEOUT_LONG,
    });
    return {status: r.status, data: r.data || {}};
}

const pick = (o, keys) => {
    for (const k of keys) {
        const v = o?.[k];
        if (v !== undefined && v !== null && v !== '') return v;
    }
    return '';
};

export default {
    meta: {key: 'guangyapan', name: '光鸭云盘', root: 'root'},

    async ready(server) {
        try {
            return !!(await server.db.getObjectDefault('/guangyapan/cookie', ''));
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = 'root', page = 1) {
        const r = await call(server, '/nd.bizuserres.s/v1/file/get_file_list', {
            parentId: parentId && parentId !== 'root' ? String(parentId) : '',
            pageSize: PAGE_SIZE,
            orderBy: 0,
            sortType: 0,
            page: Math.max(0, (Number(page) || 1) - 1),
            fileTypes: [],
        });
        if (r.status < 200 || r.status >= 300) throw new Error(`光鸭云盘目录获取失败：${r.status} ${brief(r.data, 120)}`);
        const d = r.data?.data || r.data || {};
        const arr = Array.isArray(d.list) ? d.list : [];
        if (arr.length) {
            // 首次接入便于排查字段差异
            globalThis.__gyKeys = globalThis.__gyKeys || Object.keys(arr[0]);
        }
        return {
            total: Number(d.total || arr.length),
            items: arr.map(it => {
                // 实测字段：dirType === 1 表示目录（返回体里根本没有 isFolder/fileType 这些键）
                const isFolder = Number(it?.dirType) === 1
                    || Number(pick(it, ['isFolder', 'folder', 'fileType', 'type']) || 0) === 1
                    || String(pick(it, ['kind', 'category']) || '').toLowerCase().includes('folder');
                return item({
                    id: pick(it, ['fileId', 'file_id', 'id', 'resId', 'resourceId']),
                    name: pick(it, ['fileName', 'file_name', 'name', 'resName']),
                    dir: isFolder,
                    size: pick(it, ['size', 'fileSize', 'file_size']) || 0,
                });
            }).filter(it => it.id && it.name),
        };
    },

    async link(server, it) {
        let r = await call(server, '/nd.bizuserres.s/v1/get_res_download_url', {fileId: it.id});
        let url = String(r.data?.data?.signedURL || r.data?.data?.downloadUrl || '').trim();
        if (!url) {
            r = await call(server, '/nd.bizuserres.s/v1/get_res_download_url', {fileId: it.id}, true);
            url = String(r.data?.data?.signedURL || r.data?.data?.downloadUrl || '').trim();
        }
        if (!url) throw new Error(`光鸭云盘直链获取失败：${brief(r.data, 150)}`);
        return {url, headers: {'User-Agent': 'Mozilla/5.0'}};
    },
};
