import DomainModule from './domain-module.js';

const {getCache, plugin} = DomainModule('ouge', [
    "https://woog.nxog.eu.org",
    "https://ogkk.nxog.eu.org",
    "https://woog.430520.xyz"
  ]);
export {getCache};
export default plugin;
