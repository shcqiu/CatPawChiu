import DomainModule from './domain-module.js';

// 38.76.197.172:12521 现在 302 到下面这个 IP，但跳转后的 show 路径返回 404，
// 直接用新地址；旧两个域名一个 500（站点 DB 连接数满）、一个已失联，仅留作兜底。
const {getCache, plugin} = DomainModule('xiaoban', [
    "http://103.205.254.65:15153",
    "http://103.40.14.172:12512",
    "http://38.76.197.172:12521",
    "http://xsayang.fun:12512"
  ]);
export {getCache};
export default plugin;
