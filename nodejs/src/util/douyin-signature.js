// 抖音直播弹幕签名：webcast/im/push/v2/ 需要 X-Bogus 形式的 signature。
// 算法来自抖音官方 webcast_signature.js（见 douyin-webcast-sdk.js），这里只负责把它跑在 vm 里。
import crypto from 'node:crypto';
import vm from 'node:vm';
import {DOUYIN_WEBCAST_SDK} from './douyin-webcast-sdk.js';

// 参与 md5 的参数顺序，上游写死
const SIGN_KEYS = [
    'live_id',
    'aid',
    'version_code',
    'webcast_sdk_version',
    'room_id',
    'sub_room_id',
    'sub_channel_id',
    'did_rule',
    'user_unique_id',
    'device_platform',
    'device_type',
    'ac',
    'identity',
];

const sdkScript = new vm.Script(DOUYIN_WEBCAST_SDK, {filename: 'douyin-webcast-sdk.js'});
const globalScript = new vm.Script('global = this;');
const signScript = new vm.Script('get_signature(__catpawStub)["X-Bogus"]');

/**
 * 给抖音 webcast 推送地址签上 signature。
 * @param {string} wssUrl 已带全部 query 的 wss 地址
 * @param {string} userAgent 跟票据一起下发的 UA，必须与连接时一致
 * @returns {string} X-Bogus
 */
export function signDouyinWebcast(wssUrl, userAgent) {
    const url = new URL(wssUrl);
    if (url.protocol !== 'wss:' || !url.hostname.endsWith('.douyin.com') || url.pathname !== '/webcast/im/push/v2/') {
        throw new TypeError('抖音弹幕签名只支持 webcast 推送地址');
    }
    const params = url.searchParams;
    for (const key of ['room_id', 'user_unique_id']) {
        if (!params.get(key)?.trim()) throw new TypeError(`抖音弹幕签名缺少 ${key}`);
    }
    if (typeof userAgent !== 'string' || !userAgent.trim()) {
        throw new TypeError('抖音弹幕签名需要 User-Agent');
    }

    const stub = SIGN_KEYS.map((key) => `${key}=${params.get(key) ?? ''}`).join(',');
    const context = vm.createContext({
        _navigator: {userAgent},
        __catpawStub: crypto.createHash('md5').update(stub, 'utf8').digest('hex'),
        console: {log() {}},
    });
    globalScript.runInContext(context, {timeout: 1000});
    sdkScript.runInContext(context, {timeout: 3000});
    return signScript.runInContext(context, {timeout: 1000});
}