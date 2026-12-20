/** 我的网盘 · 夸克网盘 */
import {getCache, setCache} from '../../website/quark.js';
import {makeQuarkUc} from './quarkuc.js';

export default makeQuarkUc({
    key: 'quark',
    name: '夸克网盘',
    host: 'https://drive.quark.cn/1/clouddrive/',
    referer: 'https://pan.quark.cn',
    ua: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch',
    // 夸克侧保持 ucpro，这是它自己的协议
    pr: 'ucpro',
    getCache,
    setCache,
});
