/**
 * 我的网盘 · 百度网盘
 *
 * 列表：pan.baidu.com/api/list（目录用路径，根目录为 "/"）
 * 直链：api/filemetas 取 dlink → 带 Cookie 跟随一次 302 拿到带签名的真实地址
 */
import {getCache} from '../../website/baidu.js';
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG} from '../timeouts.js';
import CryptoJS from 'crypto-js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
// dlink/真实下载地址必须用 pan.baidu.com UA：用浏览器 UA 会 403 hitcode:119，
// 用 pan UA 才能拿到 302 跳转并最终 206 播放
const PAN_UA = 'pan.baidu.com';
const API = 'https://pan.baidu.com/api';

// 百度 App / DLNA 无限速通道（与分享源 util/baidu.js 同一套参数）
// 实测：普通 filemetas dlink 被限速到 ~80KB/s；带 origin=dlna + rand 签名换链后
// 单连接 ~1.8MB/s、多连接可到 3MB/s+，这是「我的网盘」百度播放慢的根因。
const APP_UA = 'netdisk;13.38.4;BVL-AN16;android-android;12;JSbridge4.4.0;jointBridge;1.1.0;';
const DLNA_UA = 'netdisk;P2SP;2.2.91.136;android-android;';
const DEVUID = '73CED981D0F186D12BC18CAE1684FFD5|VSRCQTF6W';
const DLNA_VERSION = '11.30.2';
const UID_SALT = 'ebrcUYiuxaZv2XGu7KIYKxUrqfnOfpDF';
const DLNA_SECRET = 'ae5821440fab5e1a61a025f014bd8972';

const sha1 = (s) => CryptoJS.SHA1(String(s)).toString(CryptoJS.enc.Hex);
const cookieValue = (c, name) => {
    const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, 'i').exec(String(c || ''));
    return m ? m[1] : '';
};

/** 用户 UID：DLNA 换链签名要用，按 Cookie 缓存 1 小时 */
let uidCache = {cookie: '', uid: '', at: 0};
async function getUid(cookie) {
    if (uidCache.cookie === cookie && uidCache.uid && Date.now() - uidCache.at < 3600 * 1000) return uidCache.uid;
    const r = await client.get(
        'https://mbd.baidu.com/userx/v1/info/get?appname=baiduboxapp'
        + '&fields=%5B%22bg_image%22%2C%22member%22%2C%22uid%22%5D&client&clientfrom&lang=zh-cn&tpl&ttt',
        {headers: {'User-Agent': APP_UA, Cookie: cookie}, timeout: TIMEOUT_LONG}
    );
    const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data || {});
    const m = /"uid"\s*:\s*"?(\d+)"?/.exec(text);
    if (!m) throw new Error('百度 UID 获取失败');
    uidCache = {cookie, uid: m[1], at: Date.now()};
    return m[1];
}

/** DLNA 无限速直链：origin=dlna + 签名参数换 dlink，再解析 302 到最终地址 */
async function dlnaLink(cookie, path) {
    const bduss = cookieValue(cookie, 'BDUSS');
    if (!bduss) throw new Error('百度 Cookie 缺少 BDUSS');
    const uid = await getUid(cookie);
    const time = String(Date.now());
    const rand = sha1(sha1(bduss) + uid + UID_SALT + time + DEVUID + DLNA_VERSION + DLNA_SECRET);
    const meta = await client.get(`${API}/filemetas`, {
        headers: {'User-Agent': DLNA_UA, Referer: 'https://pan.baidu.com/', Cookie: cookie},
        params: {
            channel: 'chunlei', web: 1, app_id: 250528, clienttype: 1, t: Date.now(),
            target: JSON.stringify([path]), dlink: 1,
            origin: 'dlna', devuid: DEVUID, version: DLNA_VERSION, time, rand,
            shareid: '0', uk: uid,
        },
        timeout: TIMEOUT_LONG,
    });
    const d = meta.data || {};
    if (Number(d.errno || 0) !== 0) throw new Error(`DLNA 换链失败 errno=${d.errno} ${d.errmsg || d.show_msg || ''}`);
    const dlink = d.info?.[0]?.dlink;
    if (!dlink) throw new Error('DLNA 换链返回 dlink 为空');
    const jump = await client.get(dlink, {
        headers: {'User-Agent': DLNA_UA, Cookie: cookie, Referer: 'https://pan.baidu.com/'},
        maxRedirects: 0,
        timeout: TIMEOUT_LONG,
    });
    const url = jump.status >= 300 && jump.status < 400 && jump.headers?.location ? jump.headers.location : dlink;
    return {url, headers: {'User-Agent': DLNA_UA, Referer: 'https://pan.baidu.com/', Cookie: cookie}};
}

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

        // 优先 DLNA 无限速通道；失败再回退普通 filemetas dlink（速度受限但可用）
        try {
            return await dlnaLink(cookie, path);
        } catch (e) {
            console.warn('[baidu] DLNA 换链失败，回退普通直链:', e?.message || e);
        }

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
