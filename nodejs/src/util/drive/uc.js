/** 我的网盘 · UC 网盘 */
import {getCache, setCache} from '../../website/uc.js';
import {makeQuarkUc} from './quarkuc.js';

export default makeQuarkUc({
    key: 'uc',
    name: 'UC网盘',
    host: 'https://pc-api.uc.cn/1/clouddrive/',
    referer: 'https://drive.uc.cn',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch',
    // UC 的 clouddrive 接口只认 UCBrowser，传 ucpro 会被判成 guest 直接 401
    pr: 'UCBrowser',
    getCache,
    setCache,
});
