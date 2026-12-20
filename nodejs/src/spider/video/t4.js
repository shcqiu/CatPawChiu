import {createCmsSpider} from './cms-shared.js';

// 与 cms.js 共用一份实现，仅 flavor 不同；对 router.js 暴露的默认导出签名保持 (name, address)
export default function T4Factory(name, address) {
  return createCmsSpider(name, address, 't4');
}
