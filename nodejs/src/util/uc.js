import req from './req.js';
import chunkStream  from './chunk.js';
import CryptoJS from 'crypto-js';
import { findBestLCS, delay} from './misc.js';
import axios from "axios";
import {videosHandle} from "./utils.js";
import {isUcLink, sharePwdOf} from "./linkDetect.js";
import {getCache, getUtCache, refreshUt, setCache} from "../website/uc.js";
import {getCredential} from "./credential-store.js";
import {panPlayMode, chunkOption, playLabel, playModeForFlag} from './play-mode.js';
import {TIMEOUT_NORMAL} from './timeouts.js';

export const Addition = {
    DeviceID: '07b48aaba8a739356ab8107b5e230ad4',
    RefreshToken: '',
    AccessToken: ''
}

export const conf = {
    api:      "https://open-api-drive.uc.cn",
    clientID: "5acf882d27b74502b7040b0c65519aa7",
    signKey:  "l3srvtd7p42l0d0x1u8d7yc8ye9kki4d",
    appVer:   "1.6.8",
    channel:  "UCTVOFFICIALWEB",
    codeApi:  "http://api.extscreen.com/ucdrive",
}

export function generateDeviceID(timestamp) {
    return CryptoJS.MD5(timestamp).toString().slice(0, 16); // 取前16位
}

export function generateReqId(deviceID, timestamp) {
    return CryptoJS.MD5(deviceID + timestamp).toString().slice(0, 16);
}

export function generateXPanToken(method, pathname, timestamp, key) {
    const data = method + '&' + pathname + '&' + timestamp + '&' + key;
    return CryptoJS.SHA256(data).toString();
}

export function getShareData(url) {
    let regex = /https:\/\/drive\.uc\.cn\/s\/([^\\|#/?]+)/;
    let matches = regex.exec(String(url || ''));
    if (matches) {
        return {
            shareId: matches[1],
            folderId: '0',
            sharePwd: sharePwdOf(url),
        };
    }
    return null;
}

const pr = 'pr=UCBrowser&fr=pc';

export const baseHeader = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch',
    Referer: 'https://drive.uc.cn',
};

let localDb = null;
let localServer = null;
let ckey = null;

const apiUrl = 'https://pc-api.uc.cn/1/clouddrive/';
export let cookie = '';
export let tokenDbKey = '';
export let utDbKey = '';

const shareTokenCache = {};
const ucDirectCache = {};
const saveDirName = 'CatVodOpen';
let saveDirId = null;
let ut = ''

export async function initUC(inReq) {
    localDb = inReq.server.db;
    localServer = inReq.server;
    cookie = await getCache(inReq.server);
    tokenDbKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(inReq.server.config.uc.token)).toString();
    utDbKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(inReq.server.config.uc.ut)).toString();
    ut = await getUtCache(inReq.server)
    if (!ut) {
        // 上游同款：ut 不用用户填，用 cookie 请求一次 /file，服务端会把令牌回在响应体里
        ut = await refreshUt(inReq.server, cookie)
    }
}

/**
 * 对齐上游 UC 的两个开关（存在 /pans/list 里 key==='uc' 的项上，默认都开）：
 *   noLoginMode     免登录：分享页 / 取直链完全不带 Cookie，走 fr=wechat 的公共通道
 *   shareNoSaveMode 免转存：跳过「转存到自己网盘 → 再取播放地址」，直接用 file/download 拿 download_url
 * 两个都关才回到老流程（转存 + file/v2/play 转码）。
 */
export function ucMode() {
    const pan = (globalThis.Pans || []).find(x => x?.key === 'uc');
    // 已扫码登录时必须带账号取链：访客直链（fr=wechat）对多数分享会被 UC 防盗链回调拒绝
    const loggedIn = !!cookie && cookie.length > 20;
    return {
        loggedIn,
        // 无限 / 原画：原画模式直接跳过直链，走转存 + 官方转码
        infinite: panPlayMode('uc').infinite,
        noLogin: loggedIn ? false : pan?.noLoginMode !== false,
        noSave: pan?.shareNoSaveMode !== false,
    };
}

/** 播放直链的请求头：Referer 用直链自己的域名，且不要协商压缩（否则播放器解不开） */
function directHeaders(url, withCookie) {
    let referer = 'https://drive.uc.cn/';
    try { referer = new URL(url).origin + '/'; } catch (_) {}
    return {
        ...baseHeader,
        Referer: referer,
        'Accept-Encoding': 'identity',
        ...(withCookie && cookie ? { Cookie: cookie } : {}),
    };
}

/**
 * 上游源 sdt() 原样照搬：原画直链的请求头。
 * 关键点是不带 Cookie，Referer 直接给直链本身（上游源是 `url + '\\'`，这里保持一致）。
 */
function sdt(url) {
    const u = String(url || '').trim();
    return {
        'User-Agent': baseHeader['User-Agent'],
        Referer: u ? u + '\\' : baseHeader.Referer,
        'Accept-Encoding': 'identity',
    };
}

/**
 * 直链是否真的能读。区分三种结果，避免「一次网络抖动」就把直链永久降权：
 *   'ok'      能读 → 原画排第一
 *   'blocked' 401/403/412，UC 防盗链明确拒绝 → 代理排第一
 *   'unknown' 超时 / 网络异常，服务端探不到不代表播放器拉不动 → 仍然让原画排第一
 */
async function probeDirect(url, headers) {
    if (!url) return 'blocked';
    try {
        const r = await req.get(url, {
            headers: { ...headers, Range: 'bytes=0-1' },
            timeout: TIMEOUT_NORMAL,
            validateStatus: () => true,
            maxRedirects: 3,
            responseType: 'stream',
            proxy: false,
        });
        try { r.data?.destroy?.(); } catch (_) {}
        if (r.status === 200 || r.status === 206) return 'ok';
        if ([401, 403, 412].includes(r.status)) return 'blocked';
        return 'unknown';
    } catch (_) {
        return 'unknown';
    }
}

function transcodingPlay(ids, proxyUrl, transcoding) {
    const list = (transcoding || []).filter(t => t.accessable);
    if (!list.length) return null;
    const labels = {'4k': '4K', '2k': '2K', super: '蓝光', high: '高清', low: '标清', normal: '流畅'};
    const urls = [];
    for (const t of list) {
        urls.push(labels[String(t.resolution).toLowerCase()] || '转码');
        urls.push(`${proxyUrl}/trans/${String(t.resolution).toLowerCase()}/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.mp4`);
    }
    return {
        parse: 0,
        url: urls,
        header: { ...baseHeader, Cookie: cookie },
    };
}

/** 上游 Nee：不带任何 Cookie 的公共请求（免登录通道） */
async function guestApi(path, data, retry = 3) {
    const headers = {
        ...baseHeader,
        Accept: 'application/json, text/plain, */*',
        'Content-Type': 'application/json',
    };
    // UC 走本机代理会被重定向到自己（ERR_FR_TOO_MANY_REDIRECTS），必须直连
    const resp = await req.post(`${apiUrl}${String(path).replace(/^\/+/, '')}`, data, { headers, proxy: false })
        .catch((err) => err.response || { status: 500, data: {} });
    if ((resp.status === 429 || resp.status >= 500) && retry > 0) {
        await delay(1000);
        return guestApi(path, data, retry - 1);
    }
    return resp.data || {};
}

/**
 * 上游 jjt：直接拿分享文件的下载直链。
 * noLogin=true → 免登录（fr=wechat + 不带 Cookie）；
 * noLogin=false 但仍免转存 → 带 Cookie + ut（fr=pc&ut=...）。
 */
export async function directDownload(shareId, stoken, fileId, fileToken, noLogin = true) {
    if (!shareId || !fileId || !fileToken) return null;
    const cacheKey = `${shareId}:${fileId}:${noLogin ? 0 : 1}`;
    const hit = ucDirectCache[cacheKey];
    if (hit && hit.expireAt > Date.now()) return hit.data;
    let query = 'pr=UCBrowser&fr=wechat';
    if (!noLogin) {
        if (!cookie) throw new Error('UC 免转存需要 Cookie，请先在配置中心登录 UC');
        if (!ut) throw new Error('UC 自动获取 ut 失败，请稍后重试');
        query = `${pr}&ut=${encodeURIComponent(ut)}`;
    }
    let token = stoken;
    if (!token) {
        await getShareToken({ shareId });
        token = shareTokenCache[shareId]?.stoken || '';
    }
    if (!token) return null;
    const body = {
        fids: [fileId],
        fids_token: [fileToken],
        pwd_id: shareId,
        stoken: token,
        speedup_session: '',
    };
    const resp = noLogin
        ? await guestApi(`file/download?${query}`, body)
        : await api(`file/download?${query}`, body, {}, 'post');
    const first = Array.isArray(resp?.data) ? resp.data[0] : resp?.data;
    if (first?.download_url) {
        ucDirectCache[cacheKey] = {data: first, expireAt: Date.now() + 5 * 60 * 1000};
        return first;
    }
    delete ucDirectCache[cacheKey];
    return null;
}

async function api(url, data, headers, method, retry) {
    headers = headers || {};
    Object.assign(headers, baseHeader);
    Object.assign(headers, {
        Cookie: cookie || '',
    });
    method = method || 'post';
    // apiUrl 自带结尾 /，这里再补 / 会变成 clouddrive//file/v2/play，UC 会直接 404
    const endpoint = `${apiUrl.replace(/\/+$/, '')}/${String(url).replace(/^\/+/, '')}`;
    const resp =
        method == 'get'
            ? await req
                  .get(endpoint, {
                      headers: headers,
                      proxy: false,
                  })
                  .catch((err) => {
                      console.error(err);
                      if (err?.response?.status === 401) {
                          messageToDart({
                              action: 'toast',
                              opt: {
                                  message: 'UC token已过期，请前往【配置】站源进行配置',
                                  duration: 5
                              }
                          })
                      }
                      return err.response || { status: 500, data: {} };
                  })
            : await req
                  .post(endpoint, data, {
                      headers: headers,
                      proxy: false,
                  })
                  .catch((err) => {
                      console.error(err);
                      if (err?.response?.status === 401) {
                          messageToDart({
                              action: 'toast',
                              opt: {
                                  message: 'UC token已过期，请前往【配置】站源进行配置',
                                  duration: 5
                              }
                          })
                      }
                      return err.response || { status: 500, data: {} };
                  });
    const leftRetry = retry || 3;
    if (resp.headers['set-cookie']) {
        const puus = resp.headers['set-cookie'].join(';;;').match(/__puus=([^;]+)/);
        // 上游同款：set-cookie 里带了新的 __puus 就回写缓存，cookie 里原本没有也能补上
        if (puus) {
            const next = /__puus=/.test(cookie)
                ? cookie.replace(/__puus=[^;]+/, `__puus=${puus[1]}`)
                : `${cookie.replace(/;\s*$/, '')}; __puus=${puus[1]}`;
            if (next !== cookie) {
                cookie = next;
                if (localServer) await setCache(localServer, cookie);
                else if (ckey) await localDb.push(`/uc/${ckey}`, cookie);
            }
        }
    }
    if (resp.status === 429 && leftRetry > 0) {
        await delay(1000);
        return await api(url, data, headers, method, leftRetry - 1);
    }
    return resp.data || {};
}

async function clearSaveDir() {
    const listData = await api(`file/sort?${pr}&pdir_fid=${saveDirId}&_page=1&_size=200&_sort=file_type:asc,updated_at:desc`, {}, {}, 'get');
    if (listData.data && listData.data.list && listData.data.list.length > 0) {
        const del = await api(`file/delete?${pr}`, {
            action_type: 2,
            filelist: listData.data.list.map((v) => v.fid),
            exclude_fids: [],
        });
        console.log(del);
    }
}

async function createSaveDir(clean) {
    if (saveDirId) {
        // 删除所有子文件
        if (clean) await clearSaveDir();
        return;
    }
    const listData = await api(`file/sort?${pr}&pdir_fid=0&_page=1&_size=200&_sort=file_type:asc,updated_at:desc`, {}, {}, 'get');
    if (listData.data && listData.data.list)
        for (const item of listData.data.list) {
            if (item.file_name === saveDirName) {
                saveDirId = item.fid;
                if (clean) await clearSaveDir();
                break;
            }
        }
    if (!saveDirId) {
        const create = await api(`file?${pr}`, {
            pdir_fid: '0',
            file_name: saveDirName,
            dir_path: '',
            dir_init_lock: false,
        });
        console.log(create);
        if (create.data && create.data.fid) {
            saveDirId = create.data.fid;
        }
    }
}

async function getShareToken(shareData) {
    if (!shareTokenCache[shareData.shareId]) {
        delete shareTokenCache[shareData.shareId];
        const shareToken = await api(`share/sharepage/token?${pr}`, {
            pwd_id: shareData.shareId,
            passcode: shareData.sharePwd || '',
        });
        if (shareToken.data && shareToken.data.stoken) {
            shareTokenCache[shareData.shareId] = shareToken.data;
            return '';
        }
        return shareToken?.message || `分享信息获取失败${shareToken?.code ? `（${shareToken.code}）` : ''}`;
    }
    return '';
}

const subtitleExts = ['.srt', '.ass', '.scc', '.stl', '.ttml'];

export async function getFilesByShareUrl(shareInfo) {
    const shareData = typeof shareInfo === 'string' ? getShareData(shareInfo) : shareInfo;
    if (!shareData) return [];
    const tokenErr = await getShareToken(shareData);
    if (!shareTokenCache[shareData.shareId]) throw new Error(tokenErr || 'UC 分享链接已失效或需要提取码');
    const videos = [];
    const subtitles = [];
    const listFile = async function (shareId, folderId, page) {
        const prePage = 100;
        page = page || 1;
        const listData = await api(`share/sharepage/detail?${pr}&pwd_id=${shareId}&stoken=${encodeURIComponent(shareTokenCache[shareId].stoken)}&pdir_fid=${folderId}&force=0&_page=${page}&_size=${prePage}&_sort=file_type:asc,file_name:asc`, {}, {}, 'get');
        if (!listData.data) return [];
        const items = listData.data.list;
        if (!items) return [];
        const subDir = [];

        for (const item of items) {
            if (item.dir === true) {
                subDir.push(item);
            } else if (item.file === true && item.obj_category === 'video') {
                if (item.size < 1024 * 1024 * 5) continue;
                item.stoken = shareTokenCache[shareData.shareId].stoken;
                videos.push(item);
            } else if (item.type === 'file' && subtitleExts.some((x) => item.file_name.endsWith(x))) {
                subtitles.push(item);
            }
        }

        if (page < Math.ceil(listData.metadata._total / prePage)) {
            const nextItems = await listFile(shareId, folderId, page + 1);
            for (const item of nextItems) {
                items.push(item);
            }
        }

        for (const dir of subDir) {
            const subItems = await listFile(shareId, dir.fid);
            for (const item of subItems) {
                items.push(item);
            }
        }

        return items;
    };
    await listFile(shareData.shareId, shareData.folderId);
    if (subtitles.length > 0) {
        videos.forEach((item) => {
            var matchSubtitle = findBestLCS(item, subtitles);
            if (matchSubtitle.bestMatch) {
                item.subtitle = matchSubtitle.bestMatch.target;
            }
        });
    }

    return videos;
}

const saveFileIdCaches = {};

async function save(shareId, stoken, fileId, fileToken, clean) {
    await createSaveDir(clean);
    if (clean) {
        const saves = Object.keys(saveFileIdCaches);
        for (const save of saves) {
            delete saveFileIdCaches[save];
        }
    }
    if (!saveDirId) return null;
    if (!stoken) {
        await getShareToken({
            shareId: shareId,
        });
        if (!shareTokenCache[shareId]) return null;
    }
    const saveResult = await api(`share/sharepage/save?${pr}`, {
        fid_list: [fileId],
        fid_token_list: [fileToken],
        to_pdir_fid: saveDirId,
        pwd_id: shareId,
        stoken: stoken || shareTokenCache[shareId].stoken,
        pdir_fid: '0',
        scene: 'link',
    });
    if (saveResult.data && saveResult.data.task_id) {
        let retry = 0;
        // wait task finish
        while (true) {
            const taskResult = await api(`task?${pr}&task_id=${saveResult.data.task_id}&retry_index=${retry}`, {}, {}, 'get');
            if (taskResult.data && taskResult.data.save_as && taskResult.data.save_as.save_as_top_fids && taskResult.data.save_as.save_as_top_fids.length > 0) {
                return taskResult.data.save_as.save_as_top_fids[0];
            }
            retry++;
            if (retry > 5) break;
            await delay(1000);
        }
    }
    return false;
}

export async function getLiveTranscoding(shareId, stoken, fileId, fileToken) {
    if (!saveFileIdCaches[fileId]) {
        // 不再每次清空 CatPawPlay：并发选集时清空会把上一集刚转存的文件删掉，导致「文件已删除」
        const saveFileId = await save(shareId, stoken, fileId, fileToken, false);
        if (!saveFileId) return null;
        saveFileIdCaches[fileId] = saveFileId;
    }
    // 转存任务返回 fid 后文件可能还没落盘，直接播会报 21001「文件已删除」，重试几次
    for (let i = 0; i < 4; i++) {
        const transcoding = await api(`file/v2/play?${pr}`, {
            fid: saveFileIdCaches[fileId],
            resolutions: 'normal,low,high,super,2k,4k',
            supports: 'fmp4',
        });
        if (transcoding.data && transcoding.data.video_list) {
            return transcoding.data.video_list;
        }
        await delay(1200);
    }
    return null;
}

export async function getDownload(shareId, stoken, fileId, fileToken, clean) {
    // 免登录 / 免转存：跳过 save()，直接拿分享文件的 download_url
    const mode = ucMode();
    if (mode.infinite && (mode.noLogin || mode.noSave)) {
        return await directDownload(shareId, stoken, fileId, fileToken, mode.noLogin);
    }
    if (!saveFileIdCaches[fileId]) {
        const saveFileId = await save(shareId, stoken, fileId, fileToken, clean);
        if (!saveFileId) return null;
        saveFileIdCaches[fileId] = saveFileId;
    }
    const localCfg = await localDb.getObjectDefault(`/uc`, {});
    const token = await getCredential(inReq.server, 'pan/uc/tvToken', async () => localCfg[tokenDbKey] || '')
    const ut = (await getUtCache(inReq.server)) || localCfg[utDbKey]
    if (token) {
        let video = []
        const pathname = '/file';
        const timestamp = Math.floor(Date.now() / 1000).toString() + '000'; // 13位时间戳需调整
        const deviceID = Addition.DeviceID || generateDeviceID(timestamp);
        const reqId = generateReqId(deviceID, timestamp);
        const x_pan_token = generateXPanToken("GET", pathname, timestamp, conf.signKey);
        let config = {
            method: 'GET',
            url: `https://open-api-drive.uc.cn/file`,
            params: {
                req_id: reqId,
                access_token: token,
                app_ver: conf.appVer,
                device_id: deviceID,
                device_brand: 'Xiaomi',
                platform: 'tv',
                device_name: 'M2004J7AC',
                device_model: 'M2004J7AC',
                build_device: 'M2004J7AC',
                build_product: 'M2004J7AC',
                device_gpu: 'Adreno (TM) 550',
                activity_rect: '{}',
                channel: conf.channel,
                method: "streaming",
                group_by: "source",
                fid: saveFileIdCaches[fileId],
                resolution: "low,normal,high,super,2k,4k",
                support: "dolby_vision"
            },
            headers: {
                'User-Agent': 'Mozilla/5.0 (Linux; U; Android 9; zh-cn; RMX1931 Build/PQ3A.190605.05081124) AppleWebKit/533.1 (KHTML, like Gecko) Mobile Safari/533.1',
                'Connection': 'Keep-Alive',
                'Accept-Encoding': 'gzip',
                'x-pan-tm': timestamp,
                'x-pan-token': x_pan_token,
                'content-type': 'text/plain;charset=UTF-8',
                'x-pan-client-id': conf.clientID
            }
        }
        let req = await axios.request(config);
        if (req.status === 200) {
            const videoInfo = req.data.data.video_info.filter((t) => t.accessable)[0]
            videoInfo.download_url = videoInfo.url
            return videoInfo
        }
    } else {
        let url = `file/download?${pr}`
        if (ut) {
            url += `&ut=${ut}`
        }
        const down = await api(url, {
            fids: [saveFileIdCaches[fileId]],
        });
        if (down.data) {
            return down.data[0];
        }
    }
    return null;
}

export async function detail(shareUrl) {
    if (isUcLink(shareUrl)) {
        const shareData = getShareData(shareUrl);
        if (shareData) {
            let videos = await getFilesByShareUrl(shareData);
            videos = videos.map(v => {
                const ids = [shareData.shareId, v.stoken, v.fid, v.share_fid_token, v.subtitle ? v.subtitle.fid : '', v.subtitle ? v.subtitle.share_fid_token : ''];
                return {
                    vod_id: ids.join('*'),
                    vod_name: v.file_name,
                    vod_size: v.size,
                }
            })
            return videosHandle(getPanName('uc'), videos)
        } else {
            return {}
        }
    }
}

const ucTranscodingCache = {};
const ucDownloadingCache = {};

export async function proxy(inReq, outResp) {
    const site = inReq.params.site;
    const what = inReq.params.what;
    const shareId = inReq.params.shareId;
    const fileId = inReq.params.fileId;
    await initUC(inReq)
    if (site == 'uc') {
        let downUrl = '';
        const ids = fileId.split('*');
        const flag = inReq.params.flag;
        const mode = ucMode();
        // 免扫线路：flag=free 时强制游客通道（不登录、不转存、不带 Cookie）
        if (flag == 'free') {
            mode.infinite = true;
            mode.noLogin = true;
            mode.noSave = true;
        }
        // 转码需要「转存后自己的文件」，只有登录用户可用；直链被防盗链拒绝时播放端会回退到这里
        if (what == 'trans') {
            if (!mode.loggedIn) {
                outResp.code(400).send('UC 转码播放需要先扫码登录优夕');
                return;
            }
            if (!ucTranscodingCache[ids[1]]) {
                ucTranscodingCache[ids[1]] = ((await getLiveTranscoding(shareId, decodeURIComponent(ids[0]), ids[1], ids[2])) || []).filter((t) => t.accessable);
            }
            downUrl = (ucTranscodingCache[ids[1]].filter((t) => String(t.resolution).toLowerCase() == String(flag).toLowerCase())[0] || {}).video_info?.url;
            if (!downUrl) {
                outResp.code(502).send('UC 转码地址为空，请重新选集播放');
                return;
            }
            outResp.redirect(downUrl);
            return;
        }
        if (mode.noLogin || mode.noSave) {
            let direct = null;
            try {
                direct = await directDownload(shareId, decodeURIComponent(ids[0]), ids[1], ids[2], mode.noLogin);
            } catch (e) {
                outResp.code(502).send(e?.message || 'UC 取链失败');
                return;
            }
            if (!direct?.download_url) {
                outResp.code(502).send('UC 取链失败，请重新打开分享或稍后重试');
                return;
            }
            // 「转接」线路：只回一个 302，字节由播放器直连 CDN，服务器不参与搬运
            if (flag == 'redirect') {
                outResp.redirect(direct.download_url);
                return;
            }
            return await chunkStream(inReq, outResp, direct.download_url, ids[1],
                directHeaders(direct.download_url, !mode.noLogin),
                chunkOption('uc', {timeout: 1000 * 10}));
        }
        {
            if (!ucDownloadingCache[ids[1]]) {
                const down = await getDownload(shareId, decodeURIComponent(ids[0]), ids[1], ids[2], flag == 'down');
                if (down) ucDownloadingCache[ids[1]] = down;
            }
            downUrl = ucDownloadingCache[ids[1]]?.download_url || '';
            if (!downUrl) {
                outResp.code(502).send('UC 取链失败，请重新打开分享或稍后重试');
                return;
            }
            if (flag == 'redirect') {
                outResp.redirect(downUrl);
                return;
            }
        }
        return await chunkStream(
            inReq,
            outResp,
            downUrl,
            ids[1],
            directHeaders(downUrl, true),
          chunkOption('uc', {timeout: 1000 * 10})
        );
    }
}

export async function play(inReq, outResp) {
    const flag = inReq.body.flag;
    const id = inReq.body.id;
    const ids = id.split('*');
    await initUC(inReq)
    if (flag.startsWith(getPanName('uc'))) {
        // 线路名带「免扫 / 原画 / 极速 / 无限」时强制选模式：
        // 免扫=游客公共通道（不登录、不转存），极速=免登录公共通道，原画(无限)=账号通道直链，原画=转存转码
        const isFree = /免扫/.test(flag);
        const forced = playModeForFlag(flag, 'uc');
        const mode = {...ucMode(), infinite: forced.infinite};
        if (isFree) { mode.infinite = true; mode.noLogin = true; mode.noSave = true; }
        else if (/极速/.test(flag)) { mode.noLogin = true; mode.noSave = true; }
        else if (/无限/.test(flag)) { mode.noLogin = false; mode.noSave = true; }
        else if (/原画/.test(flag)) { mode.infinite = false; }
        const proxyUrl = inReq.server.address().url + inReq.server.prefix + '/proxy/uc';
        // 无限模式：对齐上游源 ddt()，直链**优先走免登录公共通道**（fr=wechat、请求头不带 Cookie）。
        // 上游源同一条分享实测单连接 44MB/s（抓包 518MB / 11.66s），带 Cookie 的 PC 通道反而会被限速；
        // 所以这里先用 noLogin=true 取链，失败才退回带账号的通道。
        if (mode.infinite) {
            let direct = null;
            try {
                direct = await directDownload(ids[0], ids[1], ids[2], ids[3], true);
            } catch (_) {}
            // 免扫只走游客通道：失败直接报错，不回退账号直链/转存转码
            if (!direct?.download_url && !isFree) {
                try {
                    direct = await directDownload(ids[0], ids[1], ids[2], ids[3], false);
                } catch (e) {
                    if (!mode.loggedIn) return {parse: 0, url: [], error: e?.message || 'UC 取链失败'};
                }
            }
            if (direct?.download_url) {
                const proxyPath = `${proxyUrl}/src/${isFree ? 'free' : 'down'}/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.bin`;
                // 对齐上游源 ddt()：parse:0 + ["原画", 直链, "代理", 代理链]，原画无条件排第一。
                // 直链请求头用 sdt()：不带 Cookie、Referer 直接给直链，避免被防盗链判成跨会话。
                const result = {
                    parse: 0,
                    url: [isFree ? '免扫' : (/极速/.test(flag) ? '极速' : (/无限/.test(flag) ? '原画(无限)' : '原画')), direct.download_url, '代理', proxyPath],
                    header: sdt(direct.download_url),
                };
                if (ids[4]) result.extra = {subt: `${proxyUrl}/src/subt/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[4]}*${ids[5]}/.bin`};
                return result;
            }
            if (isFree) {
                return {parse: 0, url: [], error: '优汐免扫取链失败（分享可能已失效或禁止访客取链）'};
            }
            // 登录用户直链被拒时回退「转存 + 转码」，非会员至少能拿到可播的标清
            if (mode.loggedIn) {
                const transcoding = ((await getLiveTranscoding(ids[0], ids[1], ids[2], ids[3])) || []).filter((t) => t.accessable);
                ucTranscodingCache[ids[2]] = transcoding;
                const fallback = transcodingPlay(ids, proxyUrl, transcoding);
                if (fallback) {
                    if (ids[4]) fallback.extra = {subt: `${proxyUrl}/src/subt/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[4]}*${ids[5]}/.bin`};
                    return fallback;
                }
                return {parse: 0, url: [], error: '优夕直链被分享方限制，且转码不可用；请确认账号状态或稍后重试'};
            }
            return {parse: 0, url: [], error: '该分享禁止免登录直链，请先在账号页扫码登录优夕'};
        }
        // 未登录 / 分享失效时返回 null，兜底成空数组（否则 .filter 抛 TypeError，播放直接 500）
        const transcoding = ((await getLiveTranscoding(ids[0], ids[1], ids[2], ids[3])) || []).filter((t) => t.accessable);
        ucTranscodingCache[ids[2]] = transcoding;
        const urls = [];
        const labels = {'4k': '4K', '2k': '2K', super: '蓝光', high: '高清', low: '标清', normal: '流畅'};
        const localCfg = await localDb.getObjectDefault(`/uc`, {});
        const token = await getCredential(inReq.server, 'pan/uc/tvToken', async () => localCfg[tokenDbKey] || '')
        const proxyVideo = ['代理', `${proxyUrl}/src/down/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.bin`]
        const rawVideo = ['原画', `${proxyUrl}/src/redirect/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.bin`]
        if (token) {
            urls.push(...rawVideo, ...proxyVideo)
        } else {
            urls.push(...proxyVideo, ...rawVideo)
        }
        const result = {
            parse: 0,
            url: urls,
            header: Object.assign(
                {
                    Cookie: cookie,
                },
                baseHeader,
            ),
        };
        if (token) {
            result.header = undefined
        }
        if (ids[4]) {
            result.extra = {
                subt: `${proxyUrl}/src/subt/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[4]}*${ids[5]}/.bin`,
            };
        }
        transcoding.forEach((t) => {
            urls.push(labels[String(t.resolution).toLowerCase()] || '转码');
            urls.push(`${proxyUrl}/trans/${t.resolution.toLowerCase()}/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.mp4`);
        });
        return result;
    }
}
