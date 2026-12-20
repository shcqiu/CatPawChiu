import DomainModule from './domain-module.js';

const {getCache, plugin} = DomainModule('huajuan', [
    "https://www.hjzhencai.top",
    "https://www.huanjuanwp.shop"
  ]);
export {getCache};
export default plugin;
