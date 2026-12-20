/** 我的网盘 · 115网盘 */
import {getCache} from '../../website/115.js';
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG} from '../timeouts.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HOST = 'https://webapi.115.com';

/**
 * 注意参数顺序是 (server, cookie, path, params)。
 * 早期版本写成 get(cookie, path, params) 却在调用处传成 get('/files', {...})，
 * 结果 HOST + 对象 → `Invalid URL`，115 一直是 0 项。
 */
const get = async (cookie, path, params) => {
    const r = await client.get(HOST + path, {
        headers: {'User-Agent': UA, Referer: 'https://115.com/', Cookie: cookie},
        params,
        timeout: TIMEOUT_LONG,
    });
    const d = r.data || {};
    if (d.state === false) throw new Error(`115网盘：${d.message || '请求失败'}`);
    return {status: r.status, data: d};
};

export default {
    meta: {key: 'y115', name: '115网盘', root: '0'},

    async ready(server) {
        try {
            return !!(await getCache(server));
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = '0', page = 1) {
        const cookie = await getCache(server);
        if (!cookie) throw new Error('115网盘未登录');
        const {status, data: d} = await get(cookie, '/files', {
            aid: 1,
            cid: parentId || '0',
            o: 'user_ptime',
            asc: 0,
            offset: (page - 1) * 100,
            show_dir: 1,
            limit: 100,
            snap: 0,
            natsort: 1,
            record_open_time: 1,
            format: 'json',
        });
        if (status === 401 || d?.errno === 40101004) throw new Error('115网盘登录已失效，请重新扫码登录');
        if (status >= 400) throw new Error(`115网盘请求失败：${status}`);
        if (d?.state === false) throw new Error(`115网盘：${d.message || d.error || '请求失败'}`);

        const arr = Array.isArray(d?.data) ? d.data : [];
        return {
            total: Number(d?.count || arr.length),
            items: arr
                .filter(it => it && (it.n || it.name))
                .map(it => item({
                    // 115 的目录用 cid，文件用 fid；isdir 判断要放在前面
                    id: it.fid ?? it.cid,
                    name: it.n ?? it.name,
                    dir: it.isdir === 1 || it.isdir === '1' || it.fid === undefined || it.fid === '',
                    size: it.s ?? it.size,
                    pickcode: it.pc ?? it.pick_code,
                })),
        };
    },

    async link(server, it) {
        const cookie = await getCache(server);
        if (!cookie) throw new Error('115网盘未登录');
        if (!it.pickcode) throw new Error('115网盘缺少 pickcode');
        const {data: d} = await get(cookie, '/files/download', {pickcode: it.pickcode});
        const url = d?.data?.file_url || d?.file_url;
        if (!url) throw new Error(`115网盘直链获取失败：${brief(d)}`);
        return {url, headers: {'User-Agent': UA, Referer: 'https://115.com/'}};
    },
};
