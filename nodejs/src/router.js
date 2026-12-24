import baseset from "./spider/video/baseset.js";
import mogg from "./spider/video/mogg.js";
import wogg from "./spider/video/wogg.js";
// tgsou 已重写为自主抓取版：直接抓 t.me/s/<频道>?q= 解析网盘，不再依赖已失效的第三方搜索服务
import tgsou from "./spider/video/tgsou.js";
import tgchannel from "./spider/video/tgchannel.js";
import douban from "./spider/video/douban.js";
import push from "./spider/video/push.js";
// 以下两个需在配置端填地址后才有内容，空配置时各接口返回空列表、不影响其它源
// kunyu77 已于 2026-12-05 移除：上游搜索接口降级为固定推荐位（换域名亦然），服务端下线
// 观影：账号密码登录型资源索引站（PoW 验证 + 登录态，配置在 /gying/*）
import gying from "./spider/video/gying.js";
// 直播：斗鱼 / 虎牙（详情与播放走第三方中转 + AES，弹幕票据直下客户端）
import douyu, {configure as configureDouyu} from "./spider/video/douyu.js";
import huya, {configure as configureHuya} from "./spider/video/huya.js";
import douyinlive, {configure as configureDouyinLive} from "./spider/video/douyinlive.js";
import bililive, {configure as configureBiliLive} from "./spider/video/bililive.js";
import weishi from "./spider/video/weishi.js";
import xingmengasmr from "./spider/video/xingmengasmr.js";
import mizhi from "./spider/video/mizhi.js";
import prshinezenx from "./spider/video/prshinezenx.js";
import binafuren from "./spider/video/binafuren.js";
import wz91 from "./spider/video/wz91.js";
import ai91 from "./spider/video/ai91.js";
import javrate from "./spider/video/javrate.js";
import nai11 from "./spider/video/nai11.js";
import {getCache, getGroupOrder, getHideSensitive} from "./website/sites.js";
import {getCache as getDanmuSetting, getAnimePref} from "./website/danmu.js";
// 内置弹幕服务（移植 huangxd-/danmu_api）：/danmaku、/api/v2/*、/bili-danmu 都由这里挂上
import {registerDanmuService, getDanmuServiceStatus, setDanmuServiceConfig, withBuiltinDanmuUrls} from "./danmu/service.js";
import {biliDanmuHandler} from "./danmu/bili.js";
// 弹幕请求也走统一实例：keepAlive 复用连接（同一集反复播放/多个弹幕源轮询），
// 且自带「证书报错才降级重试」的兜底 —— 原来直接 axios.get，遇到自签证书的弹幕源直接失败
import httpReq from "./util/req.js";
import { extractTitle, findEpisodeNumber, findSeasonNumber } from './util/danmu-utils.js';
import { transformDanmu } from './util/danmu-transform.js';
// 弹幕自动推送：跨设备可用的对外地址 + 主服务端口（danmu-proxy 挂在主服务上）
import {getIPAddress} from './util/network.js';
import {getMainServerPort, getServiceConfig} from './danmu/config.js';
import {getCache as getT4} from "./website/t4.js";
import T4Factory from "./spider/video/t4.js";
import {getCache as getCMS} from "./website/cms.js";
import CMSFactory from "./spider/video/cms.js";
import {getList as getCustomSources} from "./website/custom-sources.js";
import {createCustomSpider} from "./spider/video/custom-source.js";
import {loadJsDirSources, clearJsDirCache, jsManagerSpider} from "./util/js-dir-sources.js";
import {setSpiderInvalidator} from "./util/spider-invalidate.js";
import panSites from "./spider/video/pan-sites.js";
import DYXS2 from "./spider/video/dyxs2.js";
import {createEmbySpider} from "./spider/video/emby.js";
import mycloud from "./spider/video/mycloud.js";
// 从上游包补进来的两个源：爱看（m3u8 直连）+ 觅盘（网盘搜索）
import ikanbot from "./spider/video/ikanbot.js";
import mipan from "./spider/video/mipan.js";
// 盘搜已按上游源 pansou 协议重写，替换 runtime 里的旧 merged_by_type 实现
import pansou from "./spider/video/pansou.js";
// 好片严选：2026-12-05 按需求恢复（内置 6 频道 + 子类/地区/年份/排序筛选）
import haopian from "./spider/video/haopian.js";
// 万盘：IP 站聚合搜索（一个接口完成首页/搜索/目录/真实地址）
import wanpan from "./spider/video/wanpan.js";
// 热播（rebo）从上游包移植，2026-12-05 实测有效
import rebo from "./spider/video/rebo.js";
// 短剧|好看（baoduanju）从上游包移植百度好看官方 API，2026-12-05 实测有效
import baoduanju from "./spider/video/baoduanju.js";
// 短剧：禁果 / 黄豆 / 橙果，从「聚合影视库」页面实现移植（禁果全链路实测可用）
// 野果（yeguo）已于 2026-12-13 按需求移除（上游 yeguodj.com 长期不稳定）
import jinguoduanju from "./spider/video/jinguoduanju.js";
import huangdou from "./spider/video/huangdou.js";
import chengguo from "./spider/video/chengguo.js";
// JJ搜：站点 2026-12-05 改版，runtime 旧接口已挂，按 wpso.jjsou.com/api/search 重写
import jjsou from "./spider/video/jjsou.js";
// girigiri：站点 2026-12-05 改版为 SPA，按 m3u8.girigirilove.com/api.php/Vod/get_list 重写
import girigiri from "./spider/video/girigiri.js";
// 红果短剧：上游 runtime 里那版签名已失效（播放回 HTTP 200 空体），改用上游新版整段移植
import hongguo from "./spider/video/hongguo.cjs";
// 听友FM：有声小说 / 评书（上游是 MV-Next T4 插件，已按本项目 spider 契约重写）
import tingyoufm from "./spider/video/tingyoufm.js";
// 蜻蜓FM / 喜马拉雅 / 小唐短剧：从 TVBox Python 插件按本项目 spider 契约重写
import qingting from "./spider/video/qingting.js";
import ximalaya from "./spider/video/ximalaya.js";
import xiaotang from "./spider/video/xiaotang.js";
// 悦听吧 / 易听书网：有声书站源，从 TVBox Python 插件按本项目 spider 契约重写
import yuetingba from "./spider/video/yuetingba.js";
import yitingshu from "./spider/video/yitingshu.js";
import {getCache as getEmbyServers} from './website/emby.js';
import {getCache as getDuoduo} from './website/duoduo.js';
import {getCache as getOuge} from './website/ouge.js';
import {getCache as getHuajuan} from './website/huajuan.js';
import {getCache as getHuban} from './website/huban.js';
import {getCache as getXiaoban} from './website/xiaoban.js';
import {groupOf} from './website/source-groups.js';
import {buildVideoSiteList} from './util/site-list.js';
import {recordVodShape} from './util/vod-shape.js';
import {
    configureP3,
    createSpiderHealthApi,
    getP3Config,
    getSpiderHealth,
    getSpiderHealthSnapshot,
    preheatSpiderHealth,
} from './util/spider-health.js';
// 上游风格站源的插件包装：只保留 .server 语义与 detail/play 归一，不引入上游 runtime
import {wrapApi} from "./spider/video/plugin-wrap.js";
// 潇洒包移植的 4K 源（pomo_pan / tiantian_4k / fourkmp / yidong_4k；mino 已移除）
import pomoPan from './spider/video/pomo_pan.cjs';
import gyweb from './spider/video/gyweb.js';
import dongpian from './spider/video/dongpian.js';
// 牛二包 4K 网盘源（七味/片库/剧透；快映4K、多多4K 已移除）
import niuer4k from './spider/video/niuer4k.js';
import libvio from './spider/video/libvio.js';
import jinpai from './spider/video/jinpai.js';
import woniu from './spider/video/woniu.js';
import tiantian4k from './spider/video/tiantian_4k.cjs';
import fourkmp from './spider/video/fourkmp.cjs';
import yidong4k from './spider/video/yidong_4k.cjs';
// 网盘型站源（原盘·4K 等）要调宿主解析能力
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos} from './util/pan.js';
import {TIMEOUT_NORMAL, TIMEOUT_SHORT} from './util/timeouts.js';
import dguazi from './spider/video/guazi.js';
import djuzhi from './spider/video/juzhi.js';
import ddmghg from './spider/video/dmghg.js';

import dczzy from "./spider/video/czzy.js";
import ddashixiong from "./spider/video/dashixiong.js";
import ddoubi from "./spider/video/doubi.js";
import dxifannext from "./spider/video/xifannext.js";
import dzhuiju from "./spider/video/zhuiju.js";
// AppV7 系（2026-12-13 从「豆儿」包移植）：粉猪 / 蒙太奇 走同一套引导 + AES/RSA 协议
import fenzhu from "./spider/video/fenzhu.js";
import mengtaiqi from "./spider/video/mengtaiqi.js";
import xiaopingguo from "./spider/video/xiaopingguo.js";
import gulu from "./spider/video/gulu.js";
import getav from "./spider/video/getav.js";
import manko from "./spider/video/manko.js";
// 秒播系（2026-12-13 从「牛二」包移植）：悦悦 / 波波 / 枫叶 / 下饭（文采已移除）
import yueyue from "./spider/video/yueyue.js";
import bobo from "./spider/video/bobo.js";
import juxiafan from "./spider/video/juxiafan.js";
import fengye4k from "./spider/video/fengye4k.js";
// 本地DB：把 <NODE_PATH>/dudb 下的 SQLite 文件当视频库（从 Lmentor 包移植）
import dudb from "./spider/video/dudb.js";

// 上游包移植（2026-12-07）：按 src/spider/video 契约重写，不引上游 runtime
import dkafei from "./spider/video/kafei.js";
import dquanpansou from "./spider/video/quanpansou.js";
import d123ypzysq from "./spider/video/123ypzysq.js";
import dresou from "./spider/video/resou.js";
import djianpian from "./spider/video/jianpian.js";
import dxingya from "./spider/video/xingya.js";
import dhanju from "./spider/video/hanju.js";
import danich from "./spider/video/anich.js";
import ddbku from "./spider/video/dbku.js";
import dhanxiaoquan from "./spider/video/hanxiaoquan.js";
import dciyuancheng from "./spider/video/ciyuancheng.js";
// 上游包移植（2026-12-08）：短剧|小猫，App 私有协议（签名 + qm-params）
import dduanjuqimiao from "./spider/video/duanjuqimiao.cjs";
import dmanjuhuolong from "./spider/video/manjuhuolong.cjs";

/**
 * 构建全部站源实例。
 *
 * 注意：T4 / CMS 列表、上游运行时都是「进程内不变、只在配置端改动后才变」的数据，
 * 原实现每次 /config、/full-config 都重建一遍（60+ 源对象 + 两次 DB 读 + 域名测速实例），
 * 而客户端加载时会连打这两个接口。这里加一层短 TTL 缓存，改配置后最多 5 秒生效。
 */
const SPIDER_CACHE_TTL = 5000;
let spiderCache = null;
let spiderCacheAt = 0;

const buildSpiders = async (server) => {
    const spiders = [douban, mogg, wogg, tgchannel, tgsou, baseset, push, gying, douyu, huya, douyinlive, bililive, weishi, xingmengasmr, mizhi, prshinezenx, binafuren, wz91, ai91, nai11, ikanbot, mipan, pansou, haopian, wanpan, rebo, baoduanju, jjsou, girigiri, tingyoufm, woniu,
        dkafei, dquanpansou, d123ypzysq, dresou, djianpian, dxingya, dhanju, danich, ddbku, dhanxiaoquan, dciyuancheng, dczzy, ddashixiong, ddoubi, dxifannext, dzhuiju, dguazi, djuzhi, ddmghg, gyweb, dongpian, libvio, jinpai, dduanjuqimiao, dmanjuhuolong,
        ...niuer4k,
        jinguoduanju, huangdou, chengguo, fenzhu, mengtaiqi, xiaopingguo, gulu, getav, manko, javrate,
        yueyue, bobo, juxiafan, fengye4k, dudb, jsManagerSpider,
        qingting, ximalaya, xiaotang, yuetingba, yitingshu,
        {meta: hongguo.meta, api: wrapApi(hongguo.api)}];
    // 直播源的中转地址 / AES 密钥 / 弹幕开关允许在 DB 里覆盖（/jsConfig/douyu、/jsConfig/huya、/jsConfig/douyinlive、/jsConfig/BiliLive）
    try {
        const jsCfg = await server.db.getObjectDefault('/jsConfig', {});
        configureDouyu(jsCfg?.douyu || {});
        configureHuya(jsCfg?.huya || {});
        configureDouyinLive(jsCfg?.douyinlive || {});
        configureBiliLive(jsCfg?.BiliLive || {});
    } catch (e) {
        // 读不到就用内置默认值
        console.error('[router] 读取 /jsConfig 失败，沿用内置默认值:', e?.message || e);
    }
    // 潇洒包移植的 4K 源；CATPAW_DISABLE_4K_EXTRA=1 时跳过源站易挂的 fourkmp（MiNO 已移除）
    const fourKExtra = [
        {meta: {...pomoPan.meta, name: '\uD83D\uDCBF原盘·4K'}, api: pomoPan.api},
        {meta: {...tiantian4k.meta, name: '\u2600\uFE0F天天 - 4K'}, api: tiantian4k.api},
        {meta: {...fourkmp.meta, name: '\u25B6\uFE0FMM - 4K'}, api: fourkmp.api},
        {meta: {...yidong4k.meta, name: '\u2668\uFE0F移动 - 4K'}, api: yidong4k.api},
    ].filter((spider) => {
        if (String(process.env.CATPAW_DISABLE_4K_EXTRA || '') !== '1') return true;
        return !['fourkmp'].includes(String(spider.meta.key));
    });
    spiders.push(...fourKExtra);
    spiders.push(
        DYXS2({key: 'duoduo', name: '多多', getUrls: getDuoduo, dbPath: '/domainSpeed/duoduo'}),
        DYXS2({key: 'ouge', name: '欧歌', getUrls: getOuge, dbPath: '/domainSpeed/ouge'}),
        DYXS2({key: 'huajuan', name: '花卷', getUrls: getHuajuan, dbPath: '/domainSpeed/huajuan'}),
        DYXS2({key: 'huban', name: '虎斑', getUrls: getHuban, dbPath: '/domainSpeed/huban'}),
        DYXS2({key: 'xiaoban', name: '小班', getUrls: getXiaoban, dbPath: '/domainSpeed/xiaoban'})
    );
    // 动态源名称直接做 spider key；空名称或与内置源重名会让 Fastify 路由冲突，启动即失败。
    // 这里只做兜底修正，正常名称保持原样，避免改掉用户已经保存的 /sites/list 引用。
    const usedKeys = new Set(spiders.map(s => String(s.meta?.key || '')).filter(Boolean));
    const dynamicKey = (raw, prefix) => {
        let key = String(raw || '').trim();
        if (!key) key = prefix;
        if (usedKeys.has(key)) {
            let n = 2;
            while (usedKeys.has(`${key}_${n}`)) n += 1;
            key = `${key}_${n}`;
        }
        usedKeys.add(key);
        return key;
    };
    const t4Data = await getT4(server)
    t4Data.forEach(item => {
        const key = dynamicKey(item.name, 't4');
        spiders.push(T4Factory(key, String(item.address || '').trim()))
    })
    const cmsData = await getCMS(server)
    cmsData.forEach(item => {
        const key = dynamicKey(item.name, 'cms');
        spiders.push(CMSFactory(key, String(item.address || '').trim()))
    })
    // Emby：每台服务器单独一个站源（key = emby_<服务器id>，名称取服务器名）
    // 「我的网盘」仍是一个源
    try {
        const embyServers = await getEmbyServers(server)
        embyServers.forEach(cfg => {
            if (cfg && cfg.id) spiders.push(createEmbySpider(cfg))
        })
    } catch (e) {
        console.warn('[emby] 读取服务器列表失败:', e?.message)
    }
    spiders.push(mycloud)
    // 上游源网盘资源站：聚影（盘链、123臻藏阁、鸭社已于 2026-12-19 移除）
    spiders.push(...panSites);
    // 「+ 添加」菜单创建的自定义源（Alist / 本地JS / 外部JS / 外部猫源）
    try {
        const customRows = await getCustomSources(server);
        customRows.forEach(row => {
            const s = createCustomSpider(row);
            if (s) spiders.push(s);
        });
    } catch (e) {
      console.warn('[custom-sources] 加载失败:', e?.message);
    }
    // <NODE_PATH>/js/*.js 目录里的脚本自动注册成站源（零配置，丢文件即生效）。
    // key 用文件名 stem，名称可取 /sites/list 里的自定义名；不会和内置源冲突时加后缀由客户端配置决定。
    try {
        const dirSources = await loadJsDirSources(server);
        dirSources.forEach(s => {
            if (!spiders.some(x => String(x?.meta?.key) === String(s.meta.key))) spiders.push(s);
        });
    } catch (e) {
        console.warn('[js-dir] 自动加载站源失败:', e?.message);
    }
    // 统一观测层：所有站源自动补 /test，并记下最近一次成功/失败/耗时。
    // 原 api 不改；这里只包一层路由注册，错误仍由 router 的错误兜底处理。
    return spiders.map((spider) => ({
      ...spider,
      api: createSpiderHealthApi(String(spider?.meta?.key || 'unknown'), spider.api, spider.meta),
    }))
}

/** 弹幕配置短缓存：onSend 每次 detail/play 都读 DB，1.5 秒内复用，改配置后最多延迟 1.5 秒 */
const DANMU_SETTING_TTL = 1500;
let danmuSettingCache = null;
const getDanmuSettingCached = async (server) => {
    const now = Date.now();
    if (danmuSettingCache && now - danmuSettingCache.at < DANMU_SETTING_TTL) return danmuSettingCache.value;
    const value = await getDanmuSetting(server);
    danmuSettingCache = {at: now, value};
    return value;
};

const getSpiders = async (server, force = false) => {
    const now = Date.now();
    if (!force && spiderCache && now - spiderCacheAt < SPIDER_CACHE_TTL) {
        return spiderCache;
    }
    spiderCache = await buildSpiders(server);
    spiderCacheAt = now;
    return spiderCache;
}

/** 配置端改动后立刻生效，不用等 5 秒 TTL */
setSpiderInvalidator(() => {
    spiderCache = null;
    spiderCacheAt = 0;
    dynamicRoutes.clear();
    clearJsDirCache();
});

/**
 * 动态源路由兜底。
 *
 * 服务启动时 fastify.register 只会注册当时的 spider；
 * 之后用户在配置端新增的 CMS/T4/Alist/JS/外部猫源虽然会出现在 /config，
 * 但没有对应 /spider/{key}/{type}/{action} 路由，点进去就是 404。
 * 这里注册一条通配路由，静态路由优先命中，只有没注册过的 key 才走到这里：
 * 现场重建 spider，用 mock fastify 收集它注册的 handler 再转发。
 */
const dynamicRoutes = new Map();  // key/type -> {at, handlers}

async function collectHandlers(spider) {
    const handlers = new Map();
    const mock = {
        post: (p, h) => handlers.set('POST ' + String(p).replace(/^\//, ''), h),
        get:  (p, h) => handlers.set('GET ' + String(p).replace(/^\//, ''), h),
        put:  (p, h) => handlers.set('PUT ' + String(p).replace(/^\//, ''), h),
        delete: (p, h) => handlers.set('DELETE ' + String(p).replace(/^\//, ''), h),
        // 子插件 / check 在兜底路径里用不到，忽略即可
        register: () => {},
        log: console,
    };
    await spider.api(mock);
    return handlers;
}

const spiderPrefix = '/spider';

/**
 * 站源名里的分类后缀（`花卷 [网盘]` / `花卷〖网盘〗`）。
 *
 * 客户端只读 name，分类只能拼在名字里；拼接前先剥掉旧后缀，
 * 避免配置端把带后缀的名字存进 /sites/list 后越拼越长。
 */
const SITE_GROUP_SUFFIX = /\s*[\[〖][^\[\]〖〗]{1,8}[\]〗]\s*$/;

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
const danmuInfo = new Map();

const pruneDanmu = () => {
    const now = Date.now();
    for (const [k, v] of danmuInfo) {
        if (now - (v?.at || 0) > DANMU_TTL) danmuInfo.delete(k);
    }
    while (danmuInfo.size > DANMU_MAX) {
        danmuInfo.delete(danmuInfo.keys().next().value);
    }
};

/** 最近一次自动匹配弹幕的结果，供 /danmu/last 与配置页排查 */
const lastDanmu = {
    at: 0,
    name: '',
    episodeNumber: '',
    matched: '',
    sourceName: '',
    count: 0,
    error: '',
};

/**
 * 弹幕自动推送：从请求里取站源裸 key（去掉 nodejs_ 前缀）。
 * 静态路由 key 在 req.params.key；动态兜底路由也是 :key；再兜底从 URL 路径解析。
 */
const spiderKeyOf = (req) => {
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
const danmuExcluded = (bareKey, siteGroup, excludeSites) => {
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
const danmuInjectBase = (setting, server) => {
    const host = String(setting?.service?.host || '').trim() || getIPAddress();
    const port = getMainServerPort(server);
    return `http://${host}:${port}`;
};

/**
 * 处理结果缓存：热门剧一集弹幕 4 万条、原始 xml 4MB，
 * 每次播放都重新拉取 + 解析会把起播拖慢，同一集 10 分钟内直接复用。
 * 规则变化会改变签名，缓存自然失效。
 */
const DANMU_RESULT_TTL = 10 * 60 * 1000;
const DANMU_RESULT_MAX = 20;
const danmuResultCache = new Map();

/**
 * /danmu-proxy 的总时间预算。
 *
 * 客户端播放器是**同步等**这个响应的，而原实现没有任何总时限：
 *   搜索阶段最坏 TIMEOUT_SHORT(12s) × 全部源，
 *   候选阶段最多 4 个候选各 TIMEOUT_NORMAL(15s) 串行，
 *   加起来最坏 72s —— 播放器转圈一分钟，用户以为卡死。
 * 这里给一个硬预算，到点就把已经拿到的结果交回去（没有就返回空 xml）。
 */
const DANMU_BUDGET = 10000;

/**
 * 「确实没有弹幕」的短缓存。
 *
 * 原实现只缓存 count > 0 的结果，理由是「空结果下次还允许重试」。
 * 但没弹幕的剧集占大多数，等于每次播放都要重新搜一遍（十几秒）才返回空 xml。
 * 用一张独立的小表记空结果，5 分钟内不再重复搜；不占用 danmuResultCache
 * （那张表存的是几 MB 的正文，容量只有 20）。
 */
const DANMU_EMPTY_TTL = 5 * 60 * 1000;
const DANMU_EMPTY_MAX = 200;
const danmuEmptyCache = new Map();
const danmuEmptyHit = (key) => {
    const until = danmuEmptyCache.get(key);
    if (!until) return false;
    if (until <= Date.now()) { danmuEmptyCache.delete(key); return false; }
    return true;
};
const danmuEmptyMark = (key) => {
    while (danmuEmptyCache.size >= DANMU_EMPTY_MAX) {
        danmuEmptyCache.delete(danmuEmptyCache.keys().next().value);
    }
    danmuEmptyCache.set(key, Date.now() + DANMU_EMPTY_TTL);
};
const danmuRuleSignature = (setting) => [
    setting.danmuLimit, setting.groupMinute, setting.blockedWords,
    setting.convertColor, setting.convertTopBottomToScroll,
    setting.colorPool, setting.gradientChance, setting.gradientColors,
    setting.danmuOffset, setting.danmuOutputFormat, setting.likeSwitch,
    (Array.isArray(setting.urls) ? setting.urls : []).map(u => `${u?.address || ''}:${u?.enabled === false ? 0 : 1}`).join(','),
].join('|');

/** 剧名归一：去掉标注（年份）/【电影】等尾巴后比较 */
const bareAnimeTitle = (title) => String(title || '').split('(')[0].split('（')[0].trim();

/** 判断某个搜索结果是否是「电影」条目（没有分集概念） */
const isMovieAnime = (anime) => {
    if (!anime) return false;
    const type = String(anime.type || '');
    const title = String(anime.animeTitle || '');
    return type === '电影' || title.includes('【电影】');
};

/** 电影条目里挑「正片」，退化为第一个不是预告/花絮的分集 */
const pickMovieEpisode = (anime) => {
    const episodes = Array.isArray(anime?.episodes) ? anime.episodes : [];
    if (!episodes.length) return null;
    return episodes.find(item => /正片/.test(String(item.episodeTitle || '')))
        || episodes.find(item => !/预告|花絮|彩蛋|特辑|片段|MV/i.test(String(item.episodeTitle || '')))
        || episodes[0];
};

/**
 * 从弹幕源里挑出「这部剧这一集」对应的分集。
 *
 * 与原来的「取 animes[0] + episodes.find(集号) || episodes[0]」相比：
 *   1. 剧名要精确对上（去掉 (2024) 这类尾巴），否则宁可换下一个源；
 *   2. 集号必须严格等于当前播放的集，匹配不上时只有电影才退化取正片；
 *   3. 支持 preferAnimeId —— 用户在弹幕搜索页手动选过哪部剧，下次优先用它。
 * 多个源并发，第一个成功的结果直接用。
 */
const pickDanmuSource = ({name, episodeNumber, preferAnimeId, movie, urls, deadline}) => {
    const wantedTitle = bareAnimeTitle(name);
    const wantedEpisode = String(episodeNumber ?? '').trim();
    const movieMode = String(movie || '') === '1';

    return new Promise(resolve => {
        let finished = false;
        let pending = urls.length;
        if (!pending) return resolve(null);

        // 到点强制收工：宁可少一个源，也不能把播放器吊在这里
        let timer = null;
        const done = (value) => {
            if (finished) return;
            finished = true;
            if (timer) clearTimeout(timer);
            resolve(value);
        };
        if (deadline) {
            const left = Number(deadline) - Date.now();
            timer = setTimeout(() => done(null), Math.max(0, left));
            if (typeof timer.unref === 'function') timer.unref();
        }

        for (const item of urls) {
            // 内置源自带 loopback：服务端取自己的弹幕走 127.0.0.1，
            // 免得防火墙/多网卡时「自己连不上自己」；对外地址仍用 address
            const address = String(item.loopback || item.address || '').replace(/\/+$/, '');
            const sourceName = item.name || (() => {
                try {
                    return new URL(address).hostname;
                } catch (e) {
                    return address;
                }
            })();

            httpReq.get(`${address}/api/v2/search/episodes`, {
                params: {anime: name},
                // 不超过总预算：到点 done(null) 已经返回了，请求再挂着只是白占 socket
                timeout: deadline
                    ? Math.max(1000, Math.min(TIMEOUT_SHORT, Number(deadline) - Date.now()))
                    : TIMEOUT_SHORT,
            })
                .then(res => {
                    const animes = Array.isArray(res.data?.animes) ? res.data.animes : [];
                    if (!animes.length) return;

                    const candidates = [];
                    const seen = new Set();
                    const collect = (anime, episode) => {
                        if (!anime || !episode) return;
                        let url;
                        if (typeof episode.url === 'string' && /^https?:/i.test(episode.url)) {
                            url = `${address}/api/v2/comment?url=${encodeURIComponent(episode.url)}&format=xml`;
                        } else if (episode.episodeId !== undefined && episode.episodeId !== null) {
                            url = `${address}/api/v2/comment/${episode.episodeId}?format=xml`;
                        } else {
                            return;
                        }
                        if (seen.has(url)) return;
                        seen.add(url);
                        candidates.push({
                            url,
                            animeTitle: anime.animeTitle || '',
                            episodeTitle: episode.episodeTitle || '',
                            sourceName,
                        });
                    };

                    if (movieMode) {
                        const movies = animes.filter(isMovieAnime);
                        const exact = movies.find(a => bareAnimeTitle(a.animeTitle) === wantedTitle);
                        const prefix = movies.slice()
                            .sort((a, b) => String(a.animeTitle || '').length - String(b.animeTitle || '').length)
                            .find(a => String(a.animeTitle || '').startsWith(wantedTitle));
                        [exact, prefix, ...movies].forEach(a => collect(a, pickMovieEpisode(a)));
                    } else {
                        const withEpisodes = animes.filter(a => Array.isArray(a.episodes));
                        const episodeHit = (a) => a.episodes.find(e => String(findEpisodeNumber(e.episodeTitle)) === wantedEpisode);
                        // 1) 用户手动指定过 animeId，且这部剧里确实有当前集
                        if (preferAnimeId) {
                            const preferred = animes.find(a => String(a.animeId) === String(preferAnimeId));
                            collect(preferred, episodeHit(preferred));
                        }
                        // 2) 剧名精确 + 有当前集
                        withEpisodes
                            .filter(a => bareAnimeTitle(a.animeTitle) === wantedTitle)
                            .forEach(a => collect(a, episodeHit(a)));
                        // 3) 只要当前集对得上
                        withEpisodes.forEach(a => collect(a, episodeHit(a)));
                        // 4) 电影条目：取正片
                        withEpisodes.filter(isMovieAnime).forEach(a => collect(a, pickMovieEpisode(a)));
                    }

                    if (!candidates.length) return;
                    done(candidates.slice(0, 4));
                })
                .catch(e => {
                    console.error('danmu search failed:', address, e?.message || e);
                })
                .finally(() => {
                    pending -= 1;
                    if (pending === 0) done(null);
                });
        }
    });
};

/** 组装弹幕后处理上下文（剧名 / 季 / 集 / 来源 / 时长） */
const buildDanmuCtx = ({vodName, episodeNumber, episodeTitle, source, videoDuration}) => ({
    title: extractTitle(vodName || ''),
    fullTitle: String(vodName || ''),
    season: findSeasonNumber(String(vodName || '')) || findSeasonNumber(String(episodeTitle || '')) || null,
    episode: Number(findEpisodeNumber(episodeNumber ?? episodeTitle) ?? episodeNumber) || null,
    episodeTitle: episodeTitle || '',
    source: source || '',
    videoDuration: Number(videoDuration) || 0,
});

/**
 * 重置模块级缓存。宿主 stop() 后再 start() 会新建 fastify 实例与 JsonDB，
 * 但模块级缓存仍指向旧实例，必须在每次 start 时清掉。
 */
export const resetRouterCaches = () => {
    spiderCache = null;
    spiderCacheAt = 0;
    dynamicRoutes.clear();
    danmuInfo.clear();
    lastDanmu.at = 0;
    lastDanmu.name = '';
    lastDanmu.episodeNumber = '';
    lastDanmu.matched = '';
    lastDanmu.sourceName = '';
    lastDanmu.count = 0;
    lastDanmu.error = '';
    clearJsDirCache();
    danmuSettingCache = null;
};

/**
 * A function to initialize the router.
 *
 * @param {Object} fastify - The Fastify instance
 * @return {Promise<void>} - A Promise that resolves when the router is initialized
 */
export default async function router(fastify, {db, config: serverConfig}) {
    // 内置弹幕服务先挂：站源构建再慢、再有源挂掉，也不影响弹幕能力
    await registerDanmuService(fastify, fastify);
    // 根路径网页端入口：直接打开 http://<host>:<port>/ 给出猫源网页端导航，
    // 不再返回 404；默认短暂后进入配置中心，并列出弹幕搜索网页端等直达入口。
    fastify.get('/', async (request, reply) => {
        const page = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>猫源网页端</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
    background:linear-gradient(145deg,#f5f7fa,#e8edf5);color:#1f2937;padding:24px}
  .card{width:100%;max-width:440px;background:#fff;border-radius:18px;padding:32px 28px;
    box-shadow:0 12px 40px rgba(31,41,55,.10);text-align:center}
  .logo{width:56px;height:56px;line-height:56px;margin:0 auto 14px;border-radius:16px;
    font-size:28px;font-weight:700;color:#fff;background:linear-gradient(135deg,#2563eb,#3b82f6);
    box-shadow:0 6px 18px rgba(37,99,235,.28)}
  h1{font-size:22px;margin:0 0 6px;font-weight:700}
  .sub{font-size:13px;color:#6b7280;margin:0 0 24px}
  .btn{display:block;width:100%;padding:14px 18px;margin:10px 0;border-radius:12px;
    text-decoration:none;font-size:15px;font-weight:600;transition:transform .15s}
  .btn:hover{transform:translateY(-1px)}
  .btn.primary{background:linear-gradient(135deg,#2563eb,#3b82f6);color:#fff;
    box-shadow:0 6px 18px rgba(37,99,235,.28)}
  .btn.secondary{background:#f3f4f6;color:#1f2937}
  .btn small{display:block;font-weight:400;font-size:12px;opacity:.8;margin-top:3px}
  .tip{font-size:12px;color:#9ca3af;margin-top:18px}
  @media (prefers-color-scheme:dark){
    body{background:linear-gradient(145deg,#111827,#1f2937);color:#e5e7eb}
    .card{background:#1f2937;box-shadow:0 12px 40px rgba(0,0,0,.35)}
    .btn.secondary{background:#374151;color:#e5e7eb}
    .sub{color:#9ca3af}
  }
</style>
</head>
<body>
  <div class="card">
    <div class="logo">猫</div>
    <h1>猫源网页端</h1>
    <p class="sub" id="hint">正在进入配置中心…</p>
    <a class="btn primary" href="/website/" id="goConfig">猫源配置中心<small>站源 / 网盘 / 弹幕 / 账号设置</small></a>
    <a class="btn secondary" href="/website/danmu/fe">弹幕搜索网页端<small>按剧名查找并预览弹幕</small></a>
    <p class="tip">点任意入口即停止自动跳转</p>
  </div>
<script>
  var timer=setTimeout(function(){location.replace('/website/')},1800);
  document.addEventListener('click',function(){clearTimeout(timer)},true);
</script>
</body>
</html>`;
        return reply.type('text/html; charset=utf-8').send(page);
    });
    // P3：默认观察模式；DB 里保存过配置时以 DB 为准，自动模式仍需显式打开。
    try {
        configureP3(await db.getObjectDefault('/p3', {}));
    } catch (e) {
        console.warn('[p3] 读取配置失败，沿用观察模式:', e?.message || e);
    }
    // register all spider router
    const spiders = await getSpiders({db, config: serverConfig});
    // 「原盘·4K」类网盘站源调宿主解析：把 util/pan 的 detail/play 暴露成 fastify.pan
    if (!fastify.hasDecorator('pan')) {
        fastify.decorate('pan', {
            // 潇洒包契约：pan.detail(片名, [分享链接], opts) → {vod_play_from, vod_play_url, notes}
            async detail(_name, links, opts) {
                const list = (Array.isArray(links) ? links : [links]).filter(Boolean);
                if (!list.length) return {vod_play_from: '', vod_play_url: '', notes: []};
                try {
                    const out = await panDetail(list, {server: opts?.server || fastify});
                    return {vod_play_from: out?.froms || '', vod_play_url: out?.urls || '', notes: []};
                } catch (e) {
                    return {vod_play_from: '', vod_play_url: '', notes: [String(e?.message || e)]};
                }
            },
            // 夸克/UC 等网盘直链与转码线路都要走本地分段代理：站源侧注册 /proxy 后转到这里
            async proxy(req, reply) {
                return panProxy(req, reply);
            },
            // 潇洒包契约：pan.play(播放串) → {parse, url, header}；本项目 play 要 {flag, id}
            async play(id, req) {
                const raw = String(id || '');
                if (!raw) return {parse: 0, url: ''};
                const cut = raw.indexOf('$');
                const head = cut > 0 ? raw.slice(0, cut) : '';
                const rest = cut > 0 ? raw.slice(cut + 1) : raw;
                const flag = head || (getPanInfos().find((p) => p.validator?.(rest))?.key ?? '');
                try {
                    const out = await panPlay({body: {flag, id: rest}, server: req?.server || fastify}, {});
                    return out && typeof out === 'object' ? out : {parse: 0, url: ''};
                } catch (e) {
                    return {parse: 0, url: ''};
                }
            },
        });
    }
    /**
     * 站源错误兜底。
     *
     * 客户端把任何 5xx 直接渲染成「加载目录失败 / 播放失败」红页（DioException bad response），
     * 用户完全看不到是哪一步错了。而站源里抛错的原因往往是可预期的：
     * token 过期、站点改版、条目被删、某个上游 502……这些都不该以 500 的形式怼到脸上。
     *
     * 这里按动作返回**结构完整的空结果**，客户端会显示「暂无内容」而不是报错页，
     * 具体原因写进日志（控制台 + 客户端日志里都能看到）。
     */
    const EMPTY_BY_ACTION = {
        init: {},
        home: {class: [], filters: {}, list: []},
        category: {page: 1, pagecount: 1, limit: 0, total: 0, list: []},
        detail: {list: []},
        play: {parse: 0, url: '', header: {}},
        search: {page: 1, pagecount: 1, limit: 0, total: 0, list: []},
    };
    const actionOf = (req) => String(
        (req.params && req.params.action) || String(req.url || '').split('?')[0].replace(/\/+$/, '').split('/').pop() || ''
    );
    const attachSpiderErrorHandler = (f) => {
        f.setErrorHandler((err, req, reply) => {
            const action = actionOf(req);
            const empty = EMPTY_BY_ACTION[action];
            console.error(`[spider] ${req.method} ${req.url} 处理失败（${action || '未知动作'}）:`, err?.stack || err?.message || err);
            // 未知动作不猜结构，保持 500 让问题暴露出来
            if (!empty) return reply.code(500).send({message: err?.message || 'internal error'});
            const msg = String(err?.message || err || '').slice(0, 200);
            return reply.code(200).send({...empty, msg});
        });
    };

    spiders.forEach((spider) => {
        const path = spiderPrefix + '/' + spider.meta.key + '/' + spider.meta.type;
        // 包一层作用域，只为挂 errorHandler；路由方法/路径/顺序都不变
        fastify.register(async (f) => {
            attachSpiderErrorHandler(f);
            await spider.api(f);
        }, { prefix: path });
        spider.check?.(fastify)
        if (process.env.CATPAW_VERBOSE === '1') console.log('Register spider: ' + path);
    });
    // P3 自动模式可选预热：只预热影视源首页，不阻塞启动；观察模式不会执行。
    const p3Now = getP3Config();
    if (p3Now.auto && p3Now.preheat) {
        const keys = spiders
            .filter((s) => Number(s?.meta?.type) === 3)
            .map((s) => String(s.meta.key || ''))
            .filter(Boolean);
        setImmediate(() => {
            preheatSpiderHealth(keys, {server: fastify}, {concurrency: 2})
                .then((r) => console.log(`[p3] 首页预热完成：${r.total} 个影视源`))
                .catch((e) => console.warn('[p3] 首页预热失败:', e?.message || e));
        });
    }
    // 兜底：配置端后加的源没有静态路由，按 key 现取现调
    fastify.register(async (f) => {
        attachSpiderErrorHandler(f);
        const handleDynamic = async (req, reply) => {
            const {key, type, action} = req.params;
            const ctx = {db, config: serverConfig};
            const all = await getSpiders(ctx);
            const spider = all.find(s => s.meta.key === key && String(s.meta.type) === String(type));
            if (!spider) return reply.code(404).send({message: `站源不存在：${key}`});
            const routeKey = `${key}/${type}`;
            let rec = dynamicRoutes.get(routeKey);
            if (!rec || rec.at !== spiderCacheAt) {
                try {
                    rec = {at: spiderCacheAt, handlers: await collectHandlers(spider)};
                    dynamicRoutes.set(routeKey, rec);
                } catch (e) {
                    // 站源加载失败同样降级成空结果：客户端看到「无内容」比看到红页好
                    console.error(`[spider] 站源加载失败 ${key}:`, e?.stack || e?.message || e);
                    const empty = EMPTY_BY_ACTION[action];
                    if (!empty) return reply.code(500).send({message: `站源加载失败：${e?.message || e}`});
                    return reply.code(200).send({...empty, msg: `站源加载失败：${e?.message || e}`});
                }
            }
            const method = String(req.method || 'POST').toUpperCase();
            const handler = rec.handlers.get(`${method} ${action}`) || rec.handlers.get(`POST ${action}`);
            if (!handler) return reply.code(404).send({message: `接口不存在：${action}`});
            return handler(req, reply);
        };
        f.post('/:key/:type/:action', handleDynamic);
        f.get('/:key/:type/:action', handleDynamic);
    }, {prefix: spiderPrefix});
    /**
     * @api {get} /check 检查
     */
    fastify.register(
        /**
         *
         * @param {import('fastify').FastifyInstance} fastify
         */
        async (fastify) => {
            fastify.get(
                '/check',
                /**
                 * check api alive or not
                 * @param {import('fastify').FastifyRequest} _request
                 * @param {import('fastify').FastifyReply} reply
                 */
                async function (_request, reply) {
                    reply.send({ run: !fastify.stop });
                }
            );
            const buildConfig = async () => {
                const config = {
                    video: {
                        sites: [],
                    },
                    read: {
                        sites: [],
                    },
                    comic: {
                        sites: [],
                    },
                    music: {
                        sites: [],
                    },
                    pan: {
                        sites: [],
                    },
                    color: fastify.config.color || [],
                };
                const allSpiders = await getSpiders({db, config: serverConfig});
                // 配置中心保存的站源名、分类和总顺序（/sites/list）
                let savedSites = [];
                try {
                    savedSites = await getCache({db, config: serverConfig});
                } catch (e) {
                    // 读不到自定义配置不影响默认名和默认排序下发
                    console.error('[router] 读取站源自定义配置失败，按默认名与默认排序下发:', e?.message || e);
                }
                const customNames = {};
                const customGroups = {};
                for (const s of savedSites) {
                    if (!s?.key) continue;
                    if (s.customName) customNames[s.key] = s.customName;
                    if (s.group) customGroups[s.key] = s.group;
                }
                allSpiders.forEach((spider) => {
                    const meta = Object.assign({}, spider.meta);
                    // 最近一次真实请求的运行健康信息；配置中心用它显示「上次正常/异常 + 耗时」
                    const health = getSpiderHealth(String(spider.meta?.key || ''));
                    if (health) meta.health = health;
                    // 分类优先级：用户在配置端拖拽划分的 > source-groups.js 里的默认归类
                    meta.defaultGroup = groupOf(meta.key);
                    meta.group = customGroups['nodejs_' + meta.key] || customGroups[meta.key] || meta.defaultGroup;
                    // 客户端「选择视频源」只认 name，分类要拼进名字里（与上游源一致的 `名称 [分类]`）：
                    // 客户端会提取方括号里的词做成筛选标签。这里先剥掉可能残留的旧后缀，保证幂等
                    const defaultName = String(meta.name || '').replace(SITE_GROUP_SUFFIX, '').trim();
                    // 用户自定义名优先；同样剥掉结尾的旧分类后缀，再统一按当前分类重拼
                    const custom = String(
                        customNames['nodejs_' + meta.key] || customNames[meta.key] || ''
                    ).replace(SITE_GROUP_SUFFIX, '').trim();
                    meta.name = (custom || defaultName) + ' [' + meta.group + ']';
                    // 默认名单独下发一份，配置端「恢复默认名称」要用
                    meta.defaultName = defaultName;
                    meta.api = spiderPrefix + '/' + meta.key + '/' + meta.type;
                    meta.key = 'nodejs_' + meta.key;
                    const stype = spider.meta.type;
                    if (stype < 10) {
                        config.video.sites.push(meta);
                    } else if (stype >= 10 && stype < 20) {
                        config.read.sites.push(meta);
                    } else if (stype >= 20 && stype < 30) {
                        config.comic.sites.push(meta);
                    } else if (stype >= 30 && stype < 40) {
                        config.music.sites.push(meta);
                    } else if (stype >= 40 && stype < 50) {
                        config.pan.sites.push(meta);
                    }
                });
                // 用户在配置中心自定义的「分类标签顺序」；客户端 /config 的顺序也跟着变
                const groupOrder = await getGroupOrder({db, config: serverConfig});
                // 保存顺序 / 新源追加 / 分类重排都收敛到 site-list.js：
                // full-config 不下发 enable 过滤，但顺序与 /config 完全一致。
                config.video.sites = buildVideoSiteList(config.video.sites, savedSites, {respectEnable: false, groupOrder});
                // 弹幕源跟着下发：内置那条的地址要按实际监听端口/网卡改写，
                // 配置端与播放器看到的必须一致（index.config.js 里的静态地址只是兜底）
                if (fastify.config && fastify.config.danmu) {
                    config.danmu = withBuiltinDanmuUrls(fastify.config.danmu, fastify)
                }
                return {config, savedSites, groupOrder}
            }
            const getConfig = async () => (await buildConfig()).config
            // 站源健康快照：配置中心可单独刷新，不必重新拉全量配置
            fastify.get('/site-health', async () => getSpiderHealthSnapshot())
            fastify.get(
                '/config',
                /**
                 * get catopen format config
                 * @param {import('fastify').FastifyRequest} _request
                 * @param {import('fastify').FastifyReply} reply
                 */
                async function (_request, reply) {
                    const {config, savedSites, groupOrder} = await buildConfig()
                    // 同一套逻辑，只是按保存列表里的 enable 过滤（停用的源不下发客户端）；
                    // hideSensitive 由配置中心「陌上尘」按钮控制，同步隐藏「十八」分类（不改 enable）。
                    const hideSensitive = await getHideSensitive(_request.server)
                    config.video.sites = buildVideoSiteList(config.video.sites, savedSites, {respectEnable: true, hideSensitive, groupOrder})
                    // 用跨设备可达的对外地址，而不是写死 127.0.0.1（电视盒/手机上 127 指向设备自身）
                    const svcCfg = await getServiceConfig(_request.server).catch(() => ({}));
                    config.video.danmuSearchUrl = `${danmuInjectBase({service: svcCfg}, _request.server)}/website/danmu/fe`

                    reply.send(config);
                }
            );
            fastify.get('/full-config', getConfig)
        }
    );

    // 热门搜索（Arcane 搜索页「热门搜索」面板）：
    // 客户端会请求 /ky-hot?sd=YYYY-MM-DD&vt=2&plt=0，数据来自 ky.live 的 fullhot 日榜。
    // 上游当天可能还没出数据（plt=0 时 data 为 null），所以按 sd 向前回溯最多 7 天取最近一期有数据的。
    const kyHotCache = new Map()
    const KY_HOT_TTL = 10 * 60 * 1000
    const pad2 = (n) => String(n).padStart(2, '0')
    const fmtDay = (d) => `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`
    fastify.get('/ky-hot', async (request, reply) => {
        const {sd, vt = 2, plt = 0} = request.query || {}
        if (!sd) return reply.code(400).send({error: 'missing sd param'})
        const base = new Date(`${sd}T00:00:00Z`)
        if (isNaN(base.getTime())) return reply.code(400).send({error: 'invalid sd format'})
        const cacheKey = `${vt}|${plt}|${sd}`
        const hit = kyHotCache.get(cacheKey)
        if (hit && Date.now() - hit.at < KY_HOT_TTL) {
            return reply.header('Cache-Control', 'no-store').send(hit.data)
        }
        const days = []
        for (let i = 0; i < 7; i++) {
            const d = new Date(base)
            d.setUTCDate(d.getUTCDate() - i)
            days.push(fmtDay(d))
        }
        let lastErr = null
        try {
            for (const day of days) {
                try {
                    const resp = await httpReq.get('https://www.ky.live/api/fullhot', {
                        params: {vt, sd: day, plt},
                        headers: {
                            'User-Agent': 'Mozilla/5.0',
                            Referer: 'https://www.ky.live/pc.html',
                            Accept: 'application/json, text/plain, */*',
                        },
                        timeout: 8000,
                    })
                    const body = resp.data || {}
                    if (Array.isArray(body.data) && body.data.length > 0) {
                        const payload = {...body, used_sd: day}
                        kyHotCache.set(cacheKey, {at: Date.now(), data: payload})
                        if (kyHotCache.size > 32) kyHotCache.delete(kyHotCache.keys().next().value)
                        return reply.header('Cache-Control', 'no-store').send(payload)
                    }
                } catch (e) {
                    lastErr = e
                }
            }
            if (lastErr) {
                return reply.code(502).send({error: 'ky.live 7天回退均失败', message: lastErr?.message || String(lastErr)})
            }
            return reply.header('Cache-Control', 'no-store').send({status: true, message: '', data: [], used_sd: days[days.length - 1]})
        } catch (e) {
            return reply.code(502).send({error: 'ky.live 上游失败', message: e?.message || String(e)})
        }
    })

    fastify.get('/danmu/last', async (request, reply) => {
        reply.send({code: 0, data: lastDanmu})
    })

    // 内置弹幕服务的状态：配置页排障用（令牌只回显掩码）
    fastify.get('/danmu/service', async (request, reply) => {
        reply.send({code: 0, data: getDanmuServiceStatus(request.server)})
    })

    // 改服务参数（端口/令牌/上游源/缓存目录）：写 DB 的 /danmu/service，重启后生效
    fastify.post('/danmu/service', async (request, reply) => {
        const next = await setDanmuServiceConfig(request.server, request.body || {})
        reply.send({
            code: 0,
            data: next,
            message: '已保存；端口与缓存目录的改动在下次启动后生效',
        })
    })

    // B 站弹幕直取：B 站源播放时由播放器带 url 过来
    fastify.get('/bili-danmu', biliDanmuHandler)

    fastify.get('/danmu-proxy', async (request, reply) => {
        const EMPTY_DANMU = '<?xml version="1.0" encoding="UTF-8"?><i/>'
        const xmlHeaders = () => reply.header('Content-Type', 'application/xml')
        try {
            const {name, episodeNumber, preferAnimeId, movie, url: exactUrl} = request.query
            if (name || episodeNumber) {
                lastDanmu.at = Date.now()
                lastDanmu.name = name || ''
                lastDanmu.episodeNumber = episodeNumber || ''
                lastDanmu.matched = ''
                lastDanmu.count = 0
                lastDanmu.error = ''
                globalThis.lastDanmuProxyName = name || ''
            }
            const danmuSetting = await getDanmuSetting(request.server)
            const danmuUrls = (Array.isArray(danmuSetting?.urls) ? danmuSetting.urls : [])
                .filter(item => item && item.address && item.enabled !== false)
            // 没配弹幕源时必须直接返回空 xml：否则客户端会一直挂着
            if (!danmuUrls.length) {
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            const cacheKey = [
                name || '', episodeNumber || '', preferAnimeId || '', movie || '', exactUrl || '',
                danmuRuleSignature(danmuSetting),
            ].join('¦')
            const cached = danmuResultCache.get(cacheKey)
            if (cached && cached.expires > Date.now()) {
                lastDanmu.sourceName = cached.sourceName
                lastDanmu.matched = cached.matched
                lastDanmu.count = cached.count
                reply.header('Content-Type', cached.format === 'json' ? 'application/json' : 'application/xml')
                return reply.send(cached.text)
            }
            // 5 分钟内已经确认过「这部剧这一集没有弹幕」，别再搜一遍白等十几秒
            if (danmuEmptyHit(cacheKey)) {
                lastDanmu.matched = ''
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            // 整条链路共用一个截止时间：搜索 + 候选抓取都算在里面
            // 精确直连（红果等站源自带 player URL）不经过搜索，且客户端起播时同步等弹幕，
            // 给更紧的 3s 硬预算：超时立即降级空 XML，绝不拖垮起播导致 loading failed。
            const deadline = Date.now() + (exactUrl ? 3000 : DANMU_BUDGET)
            // 精确直连：站源自己给出可定位弹幕的 URL 时（如红果 player 链接），
            // 直接走内置弹幕服务的 /api/v2/comment?url=...，绕开「按剧名搜索」链路
            // （红果短剧在 douban/360/renren/hanjutv 里搜不到，且红果 source 的 search 已失效）。
            let candidates = []
            if (exactUrl && /^https?:\/\//i.test(exactUrl)) {
                const builtin = danmuUrls.find((item) => item.builtin) || danmuUrls[0]
                const base = String(builtin?.loopback || builtin?.address || '').replace(/\/+$/, '')
                candidates = [{
                    url: `${base}/api/v2/comment?url=${encodeURIComponent(exactUrl)}&format=xml`,
                    animeTitle: name || '',
                    episodeTitle: `第${episodeNumber || 1}集`,
                    sourceName: 'hongguo',
                }]
            } else {
                candidates = await pickDanmuSource({
                    name,
                    episodeNumber,
                    preferAnimeId,
                    movie,
                    urls: danmuUrls,
                    deadline,
                })
            }
            if (!candidates || !candidates.length) {
                // 静默跳过：首页/搜索直达等没有剧集映射的场景不应反复弹 toast
                lastDanmu.matched = ''
                danmuEmptyMark(cacheKey)
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            // 逐个候选试：有的条目存在但一条弹幕都没有，这种情况换下一个
            let result = null
            let used = null
            for (const candidate of candidates) {
                const left = deadline - Date.now()
                // 预算已经用光就别再开新请求了；剩多少时间就只给多少超时，
                // 否则最后一个候选能跑到 15s，总耗时直接顶穿预算
                if (left <= 500) break
                try {
                    const response = await httpReq.get(candidate.url, {
                        responseType: 'text',
                        timeout: Math.min(TIMEOUT_NORMAL, left),
                    })
                    let raw = response.data
                    if (typeof raw !== 'string') continue
                    // 部分源会带不可见控制字符，播放器解析会报错
                    raw = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
                    const ctx = buildDanmuCtx({
                        vodName: name,
                        episodeNumber,
                        episodeTitle: candidate.episodeTitle,
                        source: candidate.sourceName,
                    })
                    const current = transformDanmu(raw, danmuSetting, ctx)
                    if (current.count > 0) {
                        result = current
                        used = candidate
                        break
                    }
                    // 全都为空时，至少留一个空结果给客户端
                    if (!result) {
                        result = current
                        used = candidate
                    }
                } catch (e) {
                    console.error('danmu fetch failed:', candidate.url, e?.message || e)
                }
            }

            if (!result || !used) {
                danmuEmptyMark(cacheKey)
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            lastDanmu.sourceName = used.sourceName
            lastDanmu.matched = `${used.animeTitle} · ${used.episodeTitle}`
            lastDanmu.count = result.count

            if (result.count > 0) {
                if (danmuResultCache.size >= DANMU_RESULT_MAX) {
                    danmuResultCache.delete(danmuResultCache.keys().next().value)
                }
                danmuResultCache.set(cacheKey, {
                    text: result.text,
                    format: result.format,
                    count: result.count,
                    sourceName: used.sourceName,
                    matched: lastDanmu.matched,
                    expires: Date.now() + DANMU_RESULT_TTL,
                })
            } else {
                // 有候选条目但一条弹幕都没有：同样记进空结果表，别每次播放都重试
                danmuEmptyMark(cacheKey)
            }
            reply.header('Content-Type', result.format === 'json' ? 'application/json' : 'application/xml')
            return reply.send(result.text)
        } catch (e) {
            console.error('Danmu proxy error:', e)
            lastDanmu.error = e?.message || String(e)
            // 弹幕是旁路能力：出错也只降级成「没有弹幕」，不能给播放器一个 500
            // （客户端按 xml 解析，500 + JSON 会让它把整条播放链路判成失败）
            xmlHeaders()
            return reply.send(EMPTY_DANMU)
        }
    });

    // 注册统一的钩子
    fastify.addHook('onSend', async (request, reply, payload) => {
        // 只有 detail / play 需要弹幕注入，其它路由直接放行：
        // 原实现每个响应都会读一次弹幕配置并尝试 JSON.parse，属于无谓开销
        const url = String(request.url || '')
        if (!url.endsWith('/detail') && !url.endsWith('/play')) return payload
        // 路由里用 res.send() 没 return 时，fastify 会以 undefined payload 再走一遍钩子，
        // 这里必须放行，否则 JSON.parse(undefined) 会抛错并让进程崩在 writeHead
        if (typeof payload !== 'string') return payload
        // 一次解析贯穿形状巡检与弹幕注入，避免同一段 JSON 在 detail 上解析两遍
        let parsed = null;
        try { parsed = JSON.parse(payload) } catch (_) { /* 非 JSON / 空壳降级响应 */ }
        // detail 形状巡检：只记录异常，绝不改写响应。
        // 站源形态差异很大（网盘 token / 自定义协议 / 空壳降级都合法），
        // 一旦在这里动 payload，很容易把本来能播的源改成不能播。
        if (url.endsWith('/detail') && parsed) {
            try {
                recordVodShape(actionOf(request), parsed)
            } catch (_) { /* 非 JSON 或空壳降级响应不记录 */ }
        }
        try {
            // 这里做弹幕自动推送
            const danmuSetting = await getDanmuSettingCached(request.server)
            if (danmuSetting?.autoPush) {
                // 直播等站点不注入「剧集弹幕」：直播没有分集概念，拿直播间名去匹配剧集只会空跑一轮搜索。
                // excludeSites 同时支持中文分组名、英文别名和裸 key（见 danmuExcluded）。
                const bareKey = spiderKeyOf(request)
                const siteGroup = groupOf(bareKey)
                const excluded = danmuExcluded(bareKey, siteGroup, danmuSetting?.excludeSites)
                if (excluded && process.env.CATPAW_VERBOSE === '1') {
                    console.log(`[danmu] 站点 ${bareKey}[${siteGroup}] 在 excludeSites 内，跳过自动推送`)
                }

                if (url.endsWith('/detail')) {
                    // 调用detail接口时先把剧集信息存下来（被排除的站点不必建映射）
                    if (excluded || !parsed) return payload
                    const data = parsed
                    const vodInfo = data?.list?.[0]
                    if (!vodInfo?.vod_play_from || !vodInfo?.vod_play_url) return payload
                    pruneDanmu()
                    const lines = vodInfo.vod_play_from.split('$$$') || []
                    vodInfo.vod_play_url.split('$$$').filter(Boolean).forEach((vods, lineIndex) => {
                        // 兜底：播放列表项可能是「集名$播放ID」，也可能是纯 URL（无 $）。
                        // 纯 URL 时 split('$') 拿不到 id，改用整段做 id，保证 /play 时能命中映射。
                        const firstHalf = String(vods).split('#')[0]
                        vods.split('#').forEach((vod) => {
                            const pieces = String(vod).split('$')
                            const name = pieces.length > 1 ? pieces[0] : ''
                            const id = pieces.length > 1 ? pieces.slice(1).join('$') : firstHalf
                            if (!id) return
                            danmuInfo.set(`${lines[lineIndex]}_${id}`, {
                                name: extractTitle(vodInfo.vod_name),
                                fullTitle: vodInfo.vod_name,
                                season: findSeasonNumber(vodInfo.vod_name),
                                episodeNumber: findEpisodeNumber(name || vod) ?? '',
                                // 红果短剧用「剧集ID + 视频ID」直取弹幕，需记住 seriesId（vod_id）
                                ...(bareKey === 'hongguo' && String(vodInfo.vod_id || '').match(/^\d+$/)
                                    ? {seriesId: String(vodInfo.vod_id)} : {}),
                                at: Date.now(),
                            });
                        })
                    })
                }
                if (url.endsWith('/play')) {
                    if (excluded || !parsed) return payload
                    const data = parsed
                    if ((data.url || data.url?.length || data.urls?.length) && !data?.extra?.danmaku) {
                        const reqBody = request.body || {};
                        const key = `${reqBody.flag}_${reqBody.id}`
                        let episodeInfo = danmuInfo.get(key)
                        if (!episodeInfo && process.env.CATPAW_VERBOSE === '1') {
                            // 失配诊断：detail 建档与 play 查询的 key 必须字符串一致
                            console.log(`[danmu] 映射未命中 key=${key}（站点 ${bareKey}）`)
                        }
                        if (episodeInfo && !episodeInfo?.name) {
                            const playInfo = await messageToDart({
                                action: 'getPlayInfo',
                            })
                            if (playInfo) {
                                console.log('playInfo', playInfo)
                                episodeInfo.name = playInfo?.title
                            }
                        }
                        if (episodeInfo) {
                            if (!data.extra) {
                                data.extra = {}
                            }
                            const params = new URLSearchParams()
                            params.set('name', episodeInfo.name || episodeInfo.fullTitle || '')
                            params.set('episodeNumber', String(episodeInfo.episodeNumber ?? ''))
                            // 红果：用「剧集ID + 视频ID」拼官方 player 链接，让 /danmu-proxy 直取红果弹幕，
                            // 避免按剧名在 douban/360 等源里搜索（短剧名根本搜不到）
                            const playId = String(reqBody.id || '')
                            if (bareKey === 'hongguo' && episodeInfo.seriesId && /^\d{10,}$/.test(playId)) {
                                params.set('url', `https://hongguoduanju.com/player/${episodeInfo.seriesId}/${playId}`)
                            }
                            // 没有集号说明是电影：让匹配端允许退化取「正片」
                            if (episodeInfo.episodeNumber === '' || episodeInfo.episodeNumber === null) {
                                params.set('movie', '1')
                            }
                            // 用户在弹幕搜索页手动选过条目的话，下次优先用同一个
                            try {
                                const pref = await getAnimePref(request.server, episodeInfo.name)
                                if (pref?.animeId) params.set('preferAnimeId', pref.animeId)
                            } catch (e) {
                                // 读不到偏好不影响注入
                                console.error('[danmu] 读取剧集偏好失败，按无偏好注入:', e?.message || e);
                            }
                            // 用跨设备可达的对外地址，而不是写死 127.0.0.1（播放器在电视盒/手机上时 127 指向设备自身）
                            data.extra.danmaku = `${danmuInjectBase(danmuSetting, request.server)}/danmu-proxy?${params.toString()}`
                            return JSON.stringify(data)
                        } else {
                            // 找不到映射就静默跳过：原实现每次播放都弹「没有匹配的弹幕」，
                            // 首页热门/搜索直达等没走过 detail 的场景会被反复打扰
                            console.log('[danmu] 无剧集映射，跳过自动注入:', key)
                        }
                    }
                }
            }
        } catch (err) {
            console.error(err)
        }
        return payload
    })
}
