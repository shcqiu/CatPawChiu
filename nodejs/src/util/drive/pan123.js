/**
 * 我的网盘 · 123云盘
 *
 * 凭证：website/pan123 的账号密码，util/pan123.js 登录后把 JWT 写 /pan123/pan_auth
 * 列表：/b/api/file/list/new（web 端接口，接受登录 JWT）
 * 直链：/b/api/file/download_info → data.redirect_url
 */
import {initPan123Cloud, Pan} from '../pan123.js';
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG} from '../timeouts.js';

const HOSTS = ['https://www.123684.com', 'https://www.123865.com', 'https://www.123pan.cn'];
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

async function getAuth(server, force = false) {
    await initPan123Cloud({server});
    let auth = await server.db.getObjectDefault('/pan123/pan_auth', '');
    if (!auth || force) {
        try {
            if (force) Pan.auth = '';
            await Pan.init();
        } catch (e) {
            // 未配置账号密码时保持未登录
        }
        auth = await server.db.getObjectDefault('/pan123/pan_auth', '');
    }
    return auth || '';
}

const req = async (auth, path, params) => {
    let last = '';
    for (const host of HOSTS) {
        const r = await client.get(host + path, {
            headers: {
                'User-Agent': UA,
                Accept: 'application/json, text/plain, */*',
                Authorization: `Bearer ${auth}`,
                platform: 'web',
                'app-version': '3',
                Referer: `${host}/`,
            },
            params,
            timeout: TIMEOUT_LONG,
        });
        const d = r.data || {};
        if (r.status === 404 || r.status === 502) {
            last = `${host} ${r.status}`;
            continue;
        }
        return {host, data: d, status: r.status};
    }
    throw new Error(`123云盘接口不可用：${last}`);
};

export default {
    meta: {key: 'pan123', name: '123云盘', root: '0'},

    async ready(server) {
        try {
            const auth = await server.db.getObjectDefault('/pan123/pan_auth', '');
            if (auth) return true;
            const passport = await server.db.getObjectDefault('/pan123/pan_passport', '');
            return !!passport;
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = '0', page = 1) {
        const auth = await getAuth(server);
        if (!auth) throw new Error('123云盘未登录');
        const {data, status, host} = await req(auth, '/b/api/file/list/new', {
            driveId: 0,
            limit: 100,
            next: 0,
            orderBy: 'file_name',
            orderDirection: 'asc',
            parentFileId: parentId || '0',
            trashed: 'false',
            SearchData: '',
            Page: page,
            orderBy: 'file_name',
        });
        if (Number(data?.code) !== 0) {
            throw new Error(`123云盘目录获取失败：${data?.message || status} ${brief(data, 120)}`);
        }
        const d = data.data || {};
        const arr = Array.isArray(d.InfoList) ? d.InfoList : [];
        return {
            total: Number(d.Total || arr.length),
            host,
            items: arr.map(it => item({
                id: it.FileId,
                name: it.FileName,
                dir: Number(it.Type) === 1,
                size: it.Size,
                pickcode: JSON.stringify({etag: it.Etag, s3keyFlag: it.S3KeyFlag, size: it.Size}),
            })),
        };
    },

    async link(server, it) {
        const auth = await getAuth(server);
        if (!auth) throw new Error('123云盘未登录');
        let extra = {};
        try {
            extra = JSON.parse(it.pickcode || '{}');
        } catch (e) {
            extra = {};
        }
        const {data, status} = await req(auth, '/b/api/file/download', {
            driveId: 0,
            etag: extra.etag || '',
            fileId: it.id,
            fileName: it.name,
            s3keyFlag: extra.s3keyFlag || '',
            size: extra.size || it.size,
            type: 0,
        });
        const url = data?.data?.redirect_url || data?.data?.DownloadUrl || data?.data?.url;
        if (!url) throw new Error(`123云盘直链获取失败：${data?.message || status}`);
        return {url, headers: {'User-Agent': UA}};
    },
};
