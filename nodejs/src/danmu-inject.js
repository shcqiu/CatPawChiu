import {getIPAddress} from './util/network.js';
import {getMainServerPort} from './danmu/config.js';

/**
 * 站源名里的分类后缀（`花卷 [网盘]` / `花卷〖网盘〗`）。
 *
 * 客户端只读 name，分类只能拼在名字里；拼接前先剥掉旧后缀，
 * 避免配置端把带后缀的名字存进 /sites/list 后越拼越长。
 */
export const SITE_GROUP_SUFFIX = /\s*[\[〖][^\[\]〖〗]{1,8}[\]〗]\s*$/;

/**
 * detail 阶段记下的「线路_集id → 剧名/集数」映射，供 /play 时注入弹幕地址。
 *
 * 原实现是一个模块级对象，每次 /detail 都整体重置 `danmuInfo = {}`：
 * 两个客户端交替看不同的片子时，后者的 detail 会把前者的映射清掉，
 * 前一个客户端接着点播放就匹配不到、弹幕直接没有。
 * 这里改成带 TTL 与容量上限的 Map —— detail 只覆盖自己那条记录，不再整体清空。
 */
const DANMU_TTL = 2 * 60 * 60 * 1000;
const DANMU_MAX = 5000;
export const danmuInfo = new Map();

export const pruneDanmu = () => {
    const now = Date.now();
    for (const [k, v] of danmuInfo) {
        if (now - (v?.at || 0) > DANMU_TTL) danmuInfo.delete(k);
    }
    while (danmuInfo.size > DANMU_MAX) {
        danmuInfo.delete(danmuInfo.keys().next().value);
    }
};

/**
 * 弹幕自动推送：从请求里取站源裸 key（去掉 nodejs_ 前缀）。
 * 静态路由 key 在 req.params.key；动态兜底路由也是 :key；再兜底从 URL 路径解析。
 */
export const spiderKeyOf = (req) => {
    const p = String((req?.params && req.params.key) || '').trim();
    if (p) return p.replace(/^nodejs_/, '');
    const m = String(req?.url || '').match(/\/spider\/([^/?]+)/);
    return m ? m[1].replace(/^nodejs_/, '') : '';
};

/**
 * 站点是否应跳过弹幕自动注入（excludeSites）。
 * 配置项既有中文分组名（「直播」）也有英文别名（"live"），且用户可能拖过自定义 group，
 * 这里同时比对：裸 key / nodejs_ key / 默认分组 / 实际分组，任一命中即排除。
 */
export const danmuExcluded = (bareKey, siteGroup, excludeSites) => {
    if (!Array.isArray(excludeSites) || !excludeSites.length) return false
    const list = excludeSites
    const alias = {live: '直播', movie: '影视', tv: '影视', drama: '短剧', pan: '网盘', search: '搜索', music: '音乐'};
    return list.some((raw) => {
        const s = String(raw || '').trim();
        if (!s) return false;
        const norm = alias[s.toLowerCase()] || s;
        if (s === bareKey || s === `nodejs_${bareKey}`) return true;
        if (s === siteGroup || norm === siteGroup) return true;
        return false;
    });
};

/**
 * 注入给播放器的弹幕地址基址。danmu-proxy 挂在主服务上，必须给「跨设备可达」的地址：
 * 优先用弹幕服务配置里手填的 host，否则探测本机局域网 IP；端口用主服务实际端口。
 */
export const danmuInjectBase = (setting, server) => {
    const host = String(setting?.service?.host || '').trim() || getIPAddress();
    const port = getMainServerPort(server);
    return `http://${host}:${port}`;
};
