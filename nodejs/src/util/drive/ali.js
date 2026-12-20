/**
 * 我的网盘 · 阿里云盘
 * 复用 util/ali.js 的 token 刷新与 api 封装（ownReady / listOwnFiles / getOwnDownloadUrl）
 */
import {ownReady, listOwnFiles, getOwnDownloadUrl} from '../ali.js';
import {item} from './common.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

export default {
    meta: {key: 'ali', name: '阿里云盘', root: 'root'},

    async ready(server) {
        try {
            return await ownReady({server});
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = 'root', page = 1) {
        const res = await listOwnFiles({server}, parentId || 'root', page);
        return {
            total: res.total,
            driveId: res.driveId,
            items: res.items.map(it => item({
                id: it.id,
                name: it.name,
                dir: it.dir,
                size: it.size,
            })),
        };
    },

    async link(server, it) {
        const url = await getOwnDownloadUrl({server}, it.id);
        return {url, headers: {'User-Agent': UA, Referer: 'https://www.alipan.com/'}};
    },
};
