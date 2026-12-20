/**
 * 站源配置插件注册
 *
 *   tgsou    TG域名 + 单频道资源数量 + 频道列表 + 显示图片（拓 t.me/s/<频道>?q= 解析网盘）
 *   pansou   API 地址 + TG频道/搜索插件/网盘类型（merged_by_type 架构）
 *
 * 说明：上游包的 7 个网盘站登录面板已随上游 runtime 一起下线，
 * 对应的 /panel/info、/panel/save、/panel/check、/panel/sign 适配器不再需要。
 *
 * 2026-12-07：上游 runtime（src/extracted-douer/runtime.cjs）已从构建下线，
 * runtime 自带的 __tgCfg 面板（tgsou / tgvideo）不再可用：
 *   - tgvideo 站源已随 runtime 下线，面板一并去掉；
 *   - tgsou 仍在（实现早已重写为抓 t.me 网页版），面板按同一契约在 ./spider-cfg-tgsou.js 里重建，
 *     读写同一份配置（DB /tgsou）。
 */
import tgsouCfg from './spider-cfg-tgsou.js';
import pansouCfg from './pansou.js';

const cfgPlugins = [
    {key: 'tgsou', prefix: '/spider-cfg/tgsou', plugin: tgsouCfg},
    // 盘搜已按上游源协议重写，配置面板只保留 API 地址，不再用 runtime 的复杂参数
    {key: 'pansou', prefix: '/spider-cfg/pansou', plugin: pansouCfg},
].filter(x => typeof x.plugin === 'function');

export default cfgPlugins;
