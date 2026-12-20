import {createCmsSpider} from './cms-shared.js';

// 与 t4.js 共用一份实现，仅 flavor 不同；对 router.js 暴露的默认导出签名保持 (name, address)
export default function CMSFactory(name, address) {
  return createCmsSpider(name, address, 'cms');
}
