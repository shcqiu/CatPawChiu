import axios from "axios";
import CryptoJS from "crypto-js";

/**
 * 移动云盘（yun.139.com）分享解析 / 取链
 *
 * 2026-12-06 取链提速改造（对齐上游 uMe 的实现思路）：
 *   - 有登录态时优先走 dlFromOutLinkV3 拿 redrUrl「原文件直链」（支持 Range，
 *     播放器可预读、拖动直接定位），不再只能吃云端转码 HLS；
 *   - 无登录态、或取链失败（链接失效 / 未授权 / 接口异常）时，一律回落到改造前的
 *     匿名 getContentInfoFromOutLink（明文请求，返回云端转码地址），
 *     保证没配移动云盘登录的用户行为与改造前一模一样。
 *
 * 登录凭据来源优先级：globalThis.YidongAuthorization > 环境变量 > server.db /yun/authorization
 */

const AUTH_ENV_NAMES = ['CATPAW_YIDONG_AUTHORIZATION', 'YIDONG_AUTHORIZATION', 'YUN139_AUTHORIZATION'];
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'mkv', 'avi', 'mov', 'flv', 'ts', 'm2ts', 'm3u8', 'mpd', 'webm', 'wmv', 'rmvb', 'rm', 'f4v', 'm4s', '3gp', 'mpeg', 'mpg', 'iso']);
// 改造前这里所有请求都没有 timeout（axios 默认 0 = 永不超时），一个接口被限流就会把整条
// detail 拖死。统一给 8s 上限，和上游 postShareApi 的默认值对齐。
const REQUEST_TIMEOUT = 8000;

let db = null;

/** 取后缀：优先 coSuffix/suffix，其次从文件名推断（对齐上游 cMe） */
export function pickSuffix(item = {}) {
    const direct = String(item.coSuffix || item.suffix || '').trim().replace(/^\./, '').toLowerCase();
    if (direct) return direct;
    const matched = String(item.coName || item.name || '').trim().toLowerCase().match(/\.([a-z0-9]{1,10})$/i);
    return matched ? matched[1] : '';
}

/** 是否视频类后缀（coType=0 的分享靠它判断能不能直接取链） */
export function isVideoSuffix(item = {}) {
    return VIDEO_EXTS.has(pickSuffix(item));
}

/** vod_id 分段用：`*` 会破坏 id 分割，要转义（对齐上游 UHn） */
export const encodeIdPart = (value) => encodeURIComponent(String(value || '')).replace(/\*/g, '%2A');

/** 解 vod_id 里的 path 段（对齐上游 kVt，坏值原样返回） */
export const decodeIdPart = (value) => {
    try {
        return decodeURIComponent(String(value || ''));
    } catch {
        return String(value || '');
    }
};

/** 与 cloud.js 的 initCloud 对齐：play() 前注入 server.db，懒读 /yun 登录凭据 */
export const initYun = async (req) => {
    if (req?.server?.db) {
        db = req.server.db;
    }
    try {
        const store = await db?.getObjectDefault('/yun', {});
        const stored = store?.authorization || store?.yun_cookie || '';
        // 面板登录时 src/website/yun.js 已经会写 globalThis，这里只兜底「进程重启后第一次播放」
        if (stored && !globalThis.YidongAuthorization) {
            globalThis.YidongAuthorization = String(stored).replace(/^Basic\s+/i, '').trim();
        }
    } catch (error) {
        console.warn('[Yun] 读取 /yun 登录凭据失败:', error?.message || error);
    }
};

class YunDrive {
    constructor() {
        this.regexs = [
            /https:\/\/yun.139.com\/shareweb\/#\/w\/i\/([^&]+)/,
            /https:\/\/caiyun.139.com\/m\/i\?([^&]+)/,
            /https:\/\/caiyun.139.com\/w\/i\/([^&]+)/,
        ];
        this.x = CryptoJS.enc.Utf8.parse("PVGDwmcvfs1uV3d1");
        this.baseUrl = 'https://share-kd-njs.yun.139.com/yun-share/richlifeApp/devapp/IOutLink/';
        this.baseHeader = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'Accept': 'application/json, text/plain, */*',
            'Content-Type': 'application/json',
            'hcy-cool-flag': '1',
            'x-deviceinfo': '||3|12.27.0|chrome|131.0.0.0|5c7c68368f048245e1ce47f1c0f8f2d0||windows 10|1536X695|zh-CN|||'
        };
        this.linkID = '';
        this.cache = {}; // 添加缓存对象
    }

    // ── 登录态 ────────────────────────────────────────────────────────────
    /** 去掉 Basic 前缀的裸 token；没有登录态返回空串 */
    getAuthorizationToken() {
        const env = AUTH_ENV_NAMES
            .map((name) => globalThis.process?.env?.[name])
            .find((value) => String(value || '').trim());
        return String(globalThis.YidongAuthorization || env || '').trim().replace(/^Basic\s+/i, '').trim();
    }

    getAuthorizationHeader() {
        const token = this.getAuthorizationToken();
        return token ? `Basic ${token}` : '';
    }

    /** Authorizotion 明文形如 client:account:token，取第 2 段真实账号 */
    getAuthorizationAccount() {
        const token = this.getAuthorizationToken();
        if (!token) {
            return '';
        }
        try {
            return Buffer.from(token, 'base64').toString('utf8').split(':')[1] || '';
        } catch (error) {
            console.warn('[Yun] Authorization 解析账号失败:', error?.message || error);
            return '';
        }
    }

    getHeaders(extra = {}) {
        const headers = {...this.baseHeader, ...extra};
        const auth = this.getAuthorizationHeader();
        if (auth) {
            headers.Authorization = auth;
        }
        return headers;
    }

    buildCommonAccountInfo() {
        // 没登录态时 account 为空串，与改造前完全一致
        return {account: this.getAuthorizationAccount(), accountType: 1};
    }

    /** 缓存键带登录态：换账号不会命中旧缓存 */
    getAuthCacheKey() {
        const token = this.getAuthorizationToken();
        return token ? CryptoJS.MD5(token).toString().slice(0, 8) : 'anonymous';
    }

    encrypt(data) {
        let t = CryptoJS.lib.WordArray.random(16), n = "";
        if ("string" == typeof data) {
            const o = CryptoJS.enc.Utf8.parse(data);
            n = CryptoJS.AES.encrypt(o, this.x, {iv: t, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7});
        } else if (typeof data === 'object' && data !== null) {
            const a = JSON.stringify(data), s = CryptoJS.enc.Utf8.parse(a);
            n = CryptoJS.AES.encrypt(s, this.x, {iv: t, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7});
        }
        return CryptoJS.enc.Base64.stringify(t.concat(n.ciphertext));
    }

    decrypt(data) {
        const t = CryptoJS.enc.Base64.parse(data), n = t.clone(), i = n.words.splice(4);
        n.init(n.words), t.init(i);
        const o = CryptoJS.enc.Base64.stringify(t),
            a = CryptoJS.AES.decrypt(o, this.x, {iv: n, mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7}),
            s = a.toString(CryptoJS.enc.Utf8);
        return s.toString();
    }

    /** 响应可能是密文串、也可能是明文 JSON，两种都吃（对齐上游 parseShareResponse） */
    parseShareResponse(data) {
        if (data && typeof data === 'object') {
            return data;
        }
        const text = String(data || '').trim();
        if (!text) {
            return null;
        }
        try {
            const decrypted = this.decrypt(text);
            if (decrypted) {
                return JSON.parse(decrypted);
            }
        } catch {
            // 明文响应，继续往下走
        }
        try {
            return JSON.parse(text);
        } catch {
            return null;
        }
    }

    /** 加密请求统一入口：带 Authorization，8s 超时（对齐上游 postShareApi） */
    async postShareApi(api, body, timeout = REQUEST_TIMEOUT) {
        const data = JSON.stringify(this.encrypt(JSON.stringify(body)));
        const resp = await axios.post(this.baseUrl + api, data, {headers: this.getHeaders(), timeout, proxy: false});
        if (resp.status !== 200) {
            return null;
        }
        return this.parseShareResponse(resp.data);
    }

    async getShareID(url) {
        this.regexs.forEach(regex => {
            const matches = regex.exec(url);
            if (matches && matches[1]) {
                this.linkID = matches[1];
            }
        })
    }

    async getShareInfo(pCaID) {
        if (!this.linkID) {
            console.error('linkID is not set. Please call getShareID first.');
            return null;
        }
        const cacheKey = `${this.getAuthCacheKey()}-${this.linkID}-${pCaID}`;
        if (this.cache[cacheKey]) {
            return this.cache[cacheKey];
        }
        const common = this.buildCommonAccountInfo();
        const body = {
            "getOutLinkInfoReq": {
                "account": common.account,
                "linkID": this.linkID,
                "passwd": "",
                "caSrt": 0,
                "coSrt": 0,
                "srtDr": 1,
                "bNum": 1,
                "pCaID": pCaID,
                "eNum": 200
            },
            "commonAccountInfo": common
        };
        try {
            const json = (await this.postShareApi('getOutLinkInfoV6', body))?.data;
            if (!json) {
                return null;
            }
            this.cache[cacheKey] = json; // 缓存结果
            return json;
        } catch (error) {
            console.error('Error processing share info:', error);
            return null;
        }
    }

    async getShareData(url) {
        if (!url) {
            return {};
        }
        const isValidUrl = url.startsWith('http');
        let pCaID = isValidUrl ? 'root' : url;
        if (isValidUrl) {
            await this.getShareID(url);
        }
        let file = {};
        let fileInfo = await this.getShareFile(pCaID);
        if (fileInfo && Array.isArray(fileInfo)) {
            await Promise.all(fileInfo.map(async (item) => {
                const key = item.path || item.name;
                if (!(key in file)) {
                    file[key] = [];
                }
                let filelist = await this.getShareUrl(item.path);
                if (filelist && filelist.length > 0) {
                    file[key].push(...filelist);
                }
            }));
        }
        for (let key in file) {
            if (!Array.isArray(file[key]) || file[key].length === 0) {
                delete file[key];
            }
        }
        if (Object.keys(file).length === 0) {
            // 先按根目录内容列表取一次；还是空才退回目录树（与上游顺序一致）
            const rootList = await this.getShareUrl('root');
            if (rootList && rootList.length > 0) {
                file['root'] = rootList;
            } else {
                const rootFiles = await this.getShareFile(url);
                file['root'] = Array.isArray(rootFiles) ? rootFiles : [];
            }
        }
        Object.keys(file).forEach((key) => {
            file[key] = file[key]
                // 没有 contentId/linkID 的条目点了必然空地址，直接丢掉（否则会生成 "undefined*undefined" 的假条目）
                .filter((item) => item && item.contentId && item.linkID)
                .map((item) => {
                    return {
                        vod_name: item.name,
                        // path / coType / suffix 是 dlFromOutLinkV3 取原画直链必需的字段，
                        // 顺序与上游一致：contentId*linkID*path*coType*suffix
                        vod_id: [
                            item.contentId,
                            item.linkID,
                            encodeIdPart(item.path),
                            item.coType ?? '',
                            isVideoSuffix(item) ? pickSuffix(item) : '',
                        ].join('*'),
                        vod_size: item.size,
                    }
                });
            if (file[key].length === 0) {
                delete file[key];
            }
        })
        return file;
    }

    async getShareFile(pCaID) {
        if (!pCaID) {
            return null;
        }
        try {
            const isValidUrl = pCaID.startsWith('http');
            pCaID = isValidUrl ? 'root' : pCaID;
            const json = await this.getShareInfo(pCaID);
            if (!json || !json.caLst) {
                return null;
            }
            const caLst = json?.caLst;
            const names = caLst.map(it => it.caName);
            const rootPaths = caLst.map(it => it.path);
            const filterRegex = /App|活动中心|免费|1T空间|免流/;
            const videos = [];
            if (caLst && caLst.length > 0) {
                names.forEach((name, index) => {
                    if (!filterRegex.test(name)) {
                        videos.push({name: name, path: rootPaths[index]});
                    }
                });
                let result = await Promise.all(rootPaths.map(async (path) => this.getShareFile(path)));
                result = result.filter(item => item !== undefined && item !== null);
                return [...videos, ...result.flat()];
            }
        } catch (error) {
            console.error('Error processing share data:', error);
            return null;
        }
    }

    /** coType=3 是普通文件；coType=0（原盘/压缩包类）只有视频后缀才值得列出来取链 */
    isPlayableShareContent(item) {
        if (!item) {
            return false;
        }
        if (item.coType === 3) {
            return true;
        }
        return item.coType === 0 && isVideoSuffix(item);
    }

    async getShareUrl(pCaID) {
        try {
            const json = await this.getShareInfo(pCaID);
            if (!json || !('coLst' in json)) {
                return null;
            }
            const coLst = json.coLst;
            if (coLst !== null) {
                const filteredItems = coLst.filter(it => this.isPlayableShareContent(it));
                return filteredItems.map(it => ({
                    name: it.coName,
                    contentId: it.coID,
                    linkID: this.linkID,
                    size: it.coSize,
                    path: it.path || '',
                    coType: it.coType,
                    suffix: pickSuffix(it),
                }));
            } else if (json.caLst !== null) {
                const rootPaths = json.caLst.map(it => it.path);
                let result = await Promise.all(rootPaths.map(path => this.getShareUrl(path)));
                result = result.filter(item => item && item.length > 0);
                return result.flat();
            }
        } catch (error) {
            console.error('Error processing share URL:', error);
            return null;
        }
    }

    /** 播放地址兜底链（对齐上游 getPlayableUrl） */
    getPlayableUrl(contentInfo) {
        return (contentInfo && (contentInfo.presentURL || contentInfo.presentLURL || contentInfo.presentHURL || contentInfo.cdnDownLoadUrl)) || '';
    }

    /**
     * 改造前的老路径，保持不动：明文 getContentInfoFromOutLink → 云端转码地址。
     * 匿名用户走的就是这条，必须与改造前完全一致。
     */
    async getSharePlayByContentInfo(contentId, linkID) {
        let data = {
            "getContentInfoFromOutLinkReq": {
                "contentId": contentId,
                "linkID": linkID,
                "account": ""
            },
            "commonAccountInfo": {
                "account": "",
                "accountType": 1
            }
        };
        let resp = await axios.post(this.baseUrl + 'getContentInfoFromOutLink', data, {
            proxy: false,
            timeout: REQUEST_TIMEOUT,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/plain, */*',
                'Accept-Encoding': 'gzip, deflate, br, zstd',
                'Content-Type': 'application/json'
            }
        })
        if (resp.status === 200 && resp.data && resp.data.data) {
            return this.getPlayableUrl(resp.data.data.contentInfo);
        }
        return '';
    }

    /**
     * 免扫（2026-12-21，对齐免扫4K 的 YidongDrive）：
     * 匿名 getContentInfoFromOutLink 取高码率播放地址（不登录、不转存），
     * 优先 presentHURL（最高码率），m3u8 主清单再选 RESOLUTION 最大的子清单。
     */
    async getSharePlayByGuest(contentId, linkID) {
        let data = {
            "getContentInfoFromOutLinkReq": {
                "contentId": contentId,
                "linkID": linkID,
                "account": ""
            },
            "commonAccountInfo": {
                "account": "",
                "accountType": 1
            }
        };
        let resp = await axios.post(this.baseUrl + 'getContentInfoFromOutLink', data, {
            proxy: false,
            timeout: REQUEST_TIMEOUT,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                'Accept': 'application/json, text/plain, */*',
                'Accept-Encoding': 'gzip, deflate, br, zstd',
                'Content-Type': 'application/json'
            }
        }).catch((error) => {
            console.warn('[Yun] 免扫取链失败:', error?.message || error);
            return null;
        });
        const ci = resp?.status === 200 ? resp.data?.data?.contentInfo : null;
        if (!ci) return '';
        const url = ci.presentHURL || ci.presentURL || ci.presentLURL || ci.cdnDownLoadUrl || '';
        if (!url) return '';
        return await this.forceHq(url);
    }

    /**
     * 移动云盘 m3u8 主清单选最高码率子清单（对齐免扫4K 的 _force_hq）。
     * 子清单是相对路径且不带 query 时，把主清单的时效 sign query 拼回去。
     */
    async forceHq(url) {
        const u = String(url || '');
        if (!/\.m3u8/i.test(u)) return u;
        let txt = '';
        try {
            const r = await axios.get(u, {
                proxy: false,
                timeout: 15000,
                responseType: 'text',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
                    'Referer': 'https://yun.139.com/',
                },
            });
            txt = String(r.data || '');
        } catch (error) {
            console.warn('[Yun] 读取 m3u8 主清单失败，直接使用原地址:', error?.message || error);
            return u;
        }
        if (!txt.includes('#EXT-X-STREAM-INF')) return u;
        const lines = txt.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        let best = '';
        let bestArea = -1;
        for (let i = 0; i < lines.length; i += 1) {
            const l = lines[i];
            if (!l.startsWith('#EXT-X-STREAM-INF')) continue;
            const mres = /RESOLUTION=(\d+)x(\d+)/.exec(l);
            const next = lines[i + 1];
            if (!next || next.startsWith('#')) continue;
            const area = mres ? Number(mres[1]) * Number(mres[2]) : 0;
            if (area > bestArea) {
                bestArea = area;
                best = next;
            }
        }
        if (!best) return u;
        let child = '';
        try {
            child = new URL(best, u).toString();
        } catch (_) {
            child = best;
        }
        if (!best.includes('?') && u.includes('?')) {
            child += '?' + u.split('?')[1];
        }
        return child;
    }

    /**
     * 登录态专用：dlFromOutLinkV3 换原文件直链 redrUrl（支持 Range，播放器可预读/拖动）。
     * 无登录态或没给 path 时直接返回空，由调用方回落。
     */
    async getSharePlayByDownload(filePath, linkID) {
        if (!this.getAuthorizationHeader() || !filePath) {
            return '';
        }
        const common = this.buildCommonAccountInfo();
        const body = {
            "dlFromOutLinkReqV3": {
                "account": common.account,
                "linkID": linkID,
                "coIDLst": {"item": [filePath]}
            },
            "commonAccountInfo": common
        };
        const json = await this.postShareApi('dlFromOutLinkV3', body);
        return (json?.data?.redrUrl) || '';
    }

    /**
     * 取播放地址：有登录态优先原文件直链，取不到就回落匿名转码。
     * @param {string} contentId
     * @param {string} linkID
     * @param {string} path vod_id 里的 path 段（encodeURIComponent 过的）
     */
    async getSharePlay(contentId, linkID, path = '') {
        if (this.getAuthorizationHeader()) {
            try {
                const filePath = decodeIdPart(path) || contentId;
                const url = await this.getSharePlayByDownload(filePath, linkID);
                if (url) {
                    return url;
                }
            } catch (error) {
                console.warn('[Yun] dlFromOutLinkV3 取原画直链失败，回落到匿名转码:', error?.message || error);
            }
        }
        return await this.getSharePlayByContentInfo(contentId, linkID);
    }
}

export const Yun = new YunDrive();
