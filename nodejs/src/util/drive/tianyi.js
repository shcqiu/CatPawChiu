/**
 * 我的网盘 · 天翼云盘（189）
 *
 * 凭证：复用 website/tianyi 的账号密码，util/cloud.js 登录后写 /tyi/cloud_cookie
 * 列表：/api/open/file/listFiles.action（根目录 folderId=-11）
 * 直链：/api/open/file/getFileDownloadUrl.action 跟随一次 302
 */
import {Cloud, initCloud} from '../cloud.js';
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG} from '../timeouts.js';

const UA = 'Mozilla/5.0 (Linux; U; Android 11; KB2000 Build/RP1A.201005.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.136 Mobile Safari/537.36 Ecloud/9.0.6 Android/30 clientId/538135150693412 clientModel/KB2000 clientChannelId/qq proVersion/1.0.6';
const API = 'https://cloud.189.cn/api';
const ROOT = '-11';

async function getCookie(server, force = false) {
    await initCloud({server});
    let cookie = await server.db.getObjectDefault('/tyi/cloud_cookie', '');
    if (!cookie || force) {
        try {
            await Cloud.init();
        } catch (e) {
            // 没账号密码时保持未登录
        }
        cookie = await server.db.getObjectDefault('/tyi/cloud_cookie', '');
    }
    return cookie || '';
}

export default {
    meta: {key: 'tianyi', name: '天翼云盘', root: ROOT},

    async ready(server) {
        try {
            const cookie = await server.db.getObjectDefault('/tyi/cloud_cookie', '');
            if (cookie) return true;
            const account = await server.db.getObjectDefault('/tyi/cloud_account', '');
            return !!account;
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = ROOT, page = 1) {
        const cookie = await getCookie(server);
        if (!cookie) throw new Error('天翼云盘未登录');
        const r = await client.get(`${API}/open/file/listFiles.action`, {
            headers: {Cookie: cookie, 'User-Agent': UA, Accept: 'application/json;charset=UTF-8'},
            params: {
                folderId: parentId || ROOT,
                fileType: 0,
                mediaAttr: 0,
                iconOption: 5,
                pageNum: page,
                pageSize: 100,
                recursive: 0,
                orderBy: 'filename',
                descending: false,
            },
            timeout: TIMEOUT_LONG,
        });
        const d = r.data || {};
        if (r.status >= 400 || d?.errorCode) {
            throw new Error(`天翼云盘目录获取失败：${d?.errorMsg || d?.errorCode || r.status}`);
        }
        const ao = d.fileListAO || {};
        const folders = Array.isArray(ao.folderList) ? ao.folderList : [];
        const files = Array.isArray(ao.fileList) ? ao.fileList : [];
        const items = [
            ...folders.map(f => item({id: f.id, name: f.name, dir: true, size: 0})),
            ...files.map(f => item({id: f.id, name: f.name, dir: false, size: f.size})),
        ];
        return {total: Number(ao.count || items.length), items};
    },

    async link(server, it) {
        let cookie = await getCookie(server);
        if (!cookie) throw new Error('天翼云盘未登录');
        const headers = {Cookie: cookie, 'User-Agent': UA, Accept: 'application/json;charset=UTF-8'};

        const tries = [
            `${API}/portal/getFileDownloadUrl.action`,
            `${API}/open/file/download.action`,
        ];
        let last = '';
        for (const url of tries) {
            const r = await client.get(url, {headers, params: {fileId: it.id}, maxRedirects: 0, timeout: TIMEOUT_LONG});
            const loc = r.headers?.location;
            if (loc) return {url: loc, headers: {'User-Agent': UA}};
            const bodyUrl = r.data?.data?.downloadUrl || r.data?.downloadUrl;
            if (bodyUrl) return {url: bodyUrl, headers: {'User-Agent': UA}};
            last = `${r.status} ${brief(r.data, 120)}`;
        }
        // cookie 可能过期，重登一次再试
        cookie = await getCookie(server, true);
        if (cookie) {
            const r = await client.get(tries[0], {
                headers: {Cookie: cookie, 'User-Agent': UA},
                params: {fileId: it.id},
                maxRedirects: 0,
                timeout: TIMEOUT_LONG,
            });
            const loc = r.headers?.location;
            if (loc) return {url: loc, headers: {'User-Agent': UA}};
        }
        throw new Error(`天翼云盘直链获取失败：${last}`);
    },
};
