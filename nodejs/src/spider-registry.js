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
import fycr from "./spider/video/fycr.js";
import nai11 from "./spider/video/nai11.js";

import {getCache as getDanmuSetting} from "./website/danmu.js";
// 内置弹幕服务（移植 huangxd-/danmu_api）：/danmaku、/api/v2/*、/bili-danmu 都由这里挂上

// 弹幕自动推送：跨设备可用的对外地址 + 主服务端口（danmu-proxy 挂在主服务上）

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

import {createSpiderHealthApi} from './util/spider-health.js';
// 上游风格站源的插件包装：只保留 .server 语义与 detail/play 归一，不引入上游 runtime
import {wrapApi} from "./spider/video/plugin-wrap.js";
// 潇洒包移植的 4K 源（pomo_pan / tiantian_4k / yidong_4k；mino / fourkmp 已移除）
import pomoPan from './spider/video/pomo_pan.cjs';
import gyweb from './spider/video/gyweb.js';
import dongpian from './spider/video/dongpian.js';
// 牛二包 4K 网盘源（七味/片库/剧透；快映4K、多多4K 已移除）
import niuer4k from './spider/video/niuer4k.js';
import libvio from './spider/video/libvio.js';
import jinpai from './spider/video/jinpai.js';
import woniu from './spider/video/woniu.js';
import tiantian4k from './spider/video/tiantian_4k.cjs';
import yidong4k from './spider/video/yidong_4k.cjs';
// 网盘型站源（原盘·4K 等）要调宿主解析能力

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
        jinguoduanju, huangdou, chengguo, fenzhu, mengtaiqi, xiaopingguo, gulu, getav, manko, javrate, fycr,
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
    // 潇洒包移植的 4K 源（MiNO / fourkmp 已移除）
    const fourKExtra = [
        {meta: {...pomoPan.meta, name: '\uD83D\uDCBF原盘·4K'}, api: pomoPan.api},
        {meta: {...tiantian4k.meta, name: '\u2600\uFE0F天天 - 4K'}, api: tiantian4k.api},
        {meta: {...yidong4k.meta, name: '\u2668\uFE0F移动 - 4K'}, api: yidong4k.api},
    ];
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
export const getDanmuSettingCached = async (server) => {
    const now = Date.now();
    if (danmuSettingCache && now - danmuSettingCache.at < DANMU_SETTING_TTL) return danmuSettingCache.value;
    const value = await getDanmuSetting(server);
    danmuSettingCache = {at: now, value};
    return value;
};

export const getSpiders = async (server, force = false) => {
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
export const dynamicRoutes = new Map();  // key/type -> {at, handlers}

export async function collectHandlers(spider) {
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

export const spiderPrefix = '/spider';
export const getSpiderCacheAt = () => spiderCacheAt;

export const resetSpiderCaches = () => {
    spiderCache = null;
    spiderCacheAt = 0;
    dynamicRoutes.clear();
    danmuSettingCache = null;
};
