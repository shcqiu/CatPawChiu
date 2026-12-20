import DomainModule from './domain-module.js';

const {getCache, plugin} = DomainModule('duoduo', [
    "https://pan.yydsys.de",
    "https://tv.214521.xyz",
    "https://yydsys.de5.net",
    "https://tv.yydsys.cc"
  ]);
export {getCache};
export default plugin;
