/**
 * 我的网盘 · 百度网盘
 *
 * 列表：pan.baidu.com/api/list（目录用路径，根目录为 "/"）
 * 直链：api/filemetas 取 dlink → 带 Cookie 跟随一次 302 拿到带签名的真实地址
 */
import {getCache} from '../../website/baidu.js';
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG} from '../timeouts.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
// dlink/真实下载地址必须用 pan.baidu.com UA：用浏览器 UA 会 403 hitcode:119，
// 用 pan UA 才能拿到 302 跳转并最终 206 播放
const PAN_UA = 'pan.baidu.com';
const API = 'https://pan.baidu.com/api';

const baseParams = () => ({
    channel: 'chunlei',
    web: 1,
    app_id: 250528,
    clienttype: 0,
    t: Date.now(),
});

export default {
    meta: {key: 'baidu', name: '百度网盘', root: '/'},

    async ready(server) {
        try {
            const cookie = await getCache(server);
            // 只有 BDCLND 属于「分享」Cookie，必须带 BDUSS 才是登录态
            return /BDUSS=[^;\s]{8,}/.test(String(cookie || ''));
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = '/', page = 1) {
        const cookie = await getCache(server);
        if (!cookie) throw new Error('百度网盘未登录');
        const dir = parentId || '/';
        const r = await client.get(`${API}/list`, {
            headers: {'User-Agent': UA, Referer: `https://pan.baidu.com/disk/home`, Cookie: cookie},
            params: {...baseParams(), dir, order: 'time', desc: 1, showempty: 0, page, num: 100},
            timeout: TIMEOUT_LONG,
        });
        const d = r.data || {};
        if (Number(d.errno) === -6) throw new Error('百度网盘未登录（Cookie 中缺少 BDUSS）');
        if (Number(d.errno) !== 0) {
            throw new Error(`百度网盘目录获取失败：errno=${d.errno}${d.errmsg ? ' ' + d.errmsg : ''}`);
        }
        const arr = Array.isArray(d.list) ? d.list : [];
        return {
            total: arr.length,
            items: arr.map(it => item({
                id: it.path || `/${it.server_filename}`,
                name: it.server_filename,
                dir: Number(it.isdir) === 1,
                size: it.size,
                path: it.path,
            })),
        };
    },

    async link(server, it) {
        const cookie = await getCache(server);
        if (!cookie) throw new Error('百度网盘未登录');
        const path = it.path || it.id;
        if (!path) throw new Error('百度网盘文件路径缺失');

        const meta = await client.get(`${API}/filemetas`, {
            headers: {'User-Agent': UA, Referer: 'https://pan.baidu.com/disk/home', Cookie: cookie},
            params: {...baseParams(), target: JSON.stringify([path]), dlink: 1, clienttype: 0, bdstoken: ''},
            timeout: TIMEOUT_LONG,
        });
        const dlink = meta.data?.info?.[0]?.dlink;
        if (!dlink) throw new Error(`百度网盘直链获取失败：${brief(meta.data)}`);

        // dlink 必须用 pan.baidu.com UA + Cookie 换一次 302，才能得到真实下载地址；
        // 浏览器 UA 会返回 403 hitcode:119（跳转拿不到，播放器自然 loading failed）
        const jump = await client.get(dlink, {
            headers: {'User-Agent': PAN_UA, Cookie: cookie, Referer: 'https://pan.baidu.com/'},
            maxRedirects: 0,
            timeout: TIMEOUT_LONG,
        });
        const url = jump.status >= 300 && jump.status < 400 && jump.headers?.location
            ? jump.headers.location
            : dlink;
        return {
            url,
            // 真实地址同样只认 pan UA + BDUSS Cookie
            headers: {'User-Agent': PAN_UA, Referer: 'https://pan.baidu.com/', Cookie: cookie},
        };
    },
};
