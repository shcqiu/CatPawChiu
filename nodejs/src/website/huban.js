import DomainModule from './domain-module.js';

const {getCache, plugin} = DomainModule('huban', [
    "http://38.76.197.172:16969",
    "http://xhban.xyz:20720",
    "http://103.40.14.172:16968",
    "http://xhban.xyz"
  ]);
export {getCache};
export default plugin;
