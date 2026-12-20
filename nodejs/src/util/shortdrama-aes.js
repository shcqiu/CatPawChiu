/**
 * 野果 / 橙果短剧共用的响应解密：AES-128-CBC + PKCS7，密钥/IV 来自页面明文常量。
 * Node 用 crypto 即可，不需要移植页面里那 100 行手写 AES。
 */
import crypto from 'node:crypto';

const KEY = Buffer.from('2acf7e91e9864673', 'utf8');   // 16 bytes
const IV = Buffer.from('1c29882d3ddfcfd6', 'utf8');    // 16 bytes

/** 解密 {data:"<base64>"} 里的 data；不是加密串时原样返回 */
export function decryptData(data) {
    if (typeof data !== 'string' || data.length <= 20) return data;
    try {
        const decipher = crypto.createDecipheriv('aes-128-cbc', KEY, IV);
        decipher.setAutoPadding(true);
        const plain = Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
        return JSON.parse(plain);
    } catch (_) {
        return data;   // 解密失败不抛，交给上层按原结构解析
    }
}
