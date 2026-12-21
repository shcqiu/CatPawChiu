//jiami-mark
import req from './req.js';
import chunkStream  from './chunk.js';
import CryptoJS from 'crypto-js';
import { findBestLCS, delay} from './misc.js';
import {videosHandle} from "./utils.js";
import {isQuarkLink, sharePwdOf} from "./linkDetect.js";
import {getCache, setCache} from "../website/quark.js";
import {panPlayMode, chunkOption, playLabel, playModeForFlag} from './play-mode.js';
import {TIMEOUT_NORMAL} from './timeouts.js';

export function getShareData(url) {
    // shareId 不能把 ?pwd=/&xxx 一起吞进来（旧正则 [^\\|#/]+ 会把查询串算进 ID）
    const regex = /https:\/\/pan\.quark\.cn\/s\/([^\\|#/?]+)/;
    const matches = regex.exec(String(url || ''));
    if (matches) {
        return {
            shareId: matches[1],
            folderId: '0',
            sharePwd: sharePwdOf(url),
        };
    }
    return null;
}

const pr = 'pr=ucpro&fr=pc';

export const baseHeader = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch',
    Referer: 'https://pan.quark.cn',
};

let localDb = null;
let localServer = null;
let ckey = null;

const apiUrl = 'https://drive.quark.cn/1/clouddrive/';
export let cookie = '';

const shareTokenCache = {};
const saveDirName = 'CatVodOpen';
let saveDirId = null;

export async function initQuark(inReq) {
    localDb = inReq.server.db;
    localServer = inReq.server;
    cookie = await getCache(inReq.server);
}

/**
 * 夸克每个接口响应都可能下发新的 __puus（会话轮换），且下载直链与「签发它时最新的 __puus」绑定：
 * 用旧 __puus 去请求 dl-pc-zb 直链会直接 412 Precondition Failed。
 * 所有带 Cookie 的请求（api() 与直接 req.post 的取链接口）都必须回写这里。
 */
async function applySetCookie(resp) {
    const setCookie = resp?.headers?.['set-cookie'];
    if (!setCookie) return;
    const puus = (Array.isArray(setCookie) ? setCookie.join(';;;') : String(setCookie)).match(/__puus=([^;]+)/);
    if (!puus) return;
    const old = (cookie.match(/__puus=([^;]+)/) || [])[1] || '';
    if (old === puus[1]) return;
    cookie = /__puus=/.test(cookie)
        ? cookie.replace(/__puus=[^;]+/, `__puus=${puus[1]}`)
        : `${cookie.replace(/;\s*$/, '')}; __puus=${puus[1]}`;
    if (localServer) await setCache(localServer, cookie);
    else if (ckey) await localDb.push(`/quark/${ckey}`, cookie);
}

async function api(url, data, headers, method, retry) {
    headers = headers || {};
    Object.assign(headers, baseHeader);
    Object.assign(headers, {
        Cookie: cookie || '',
    });
    method = method || 'post';
    // apiUrl 已带结尾 /，再补 / 会变成 clouddrive//share/...，夸克直接 404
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
                                  message: '夸克token已过期，请前往【配置】站源进行配置',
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
                                  message: '夸克token已过期，请前往【配置】站源进行配置',
                                  duration: 5
                              }
                          })
                      }
                      return err.response || { status: 500, data: {} };
                  });
    const leftRetry = retry || 3;
    await applySetCookie(resp);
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
        // 返回原因供 detail 展示（分享已取消 / 地址失效 / 提取码错误…）
        return shareToken?.message || `分享信息获取失败${shareToken?.code ? `（${shareToken.code}）` : ''}`;
    }
    return '';
}

const subtitleExts = ['.srt', '.ass', '.scc', '.stl', '.ttml'];

export async function getFilesByShareUrl(shareInfo) {
    const shareData = typeof shareInfo === 'string' ? getShareData(shareInfo) : shareInfo;
    if (!shareData) return [];
    const tokenErr = await getShareToken(shareData);
    if (!shareTokenCache[shareData.shareId]) throw new Error(tokenErr || '夸克分享链接已失效或需要提取码');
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
const quarkDirectCache = {};
const quarkGuestCache = {};

/**
 * 夸克免扫（2026-12-21，对齐免扫4K 的 QuarkDrive 匿名取链）：
 * 完全不带 Cookie，走 fr=wechat 公共通道直接拿分享文件 download_url，
 * 不登录、不转存、不占网盘空间。失败返回 null，由调用方报错。
 */
async function getGuestDownload(shareId, stoken, fileId, fileToken, force) {
    if (!shareId || !fileId) return null;
    const cached = quarkGuestCache[fileId];
    // force=true 用于直链过期时强制重新换链，跳过缓存
    if (!force && cached && cached.expireAt > Date.now() + 60000) return cached.data;
    try {
        const headers = {
            'User-Agent': baseHeader['User-Agent'],
            Referer: 'https://pan.quark.cn',
            Accept: 'application/json, text/plain, */*',
            'Content-Type': 'application/json; charset=utf-8',
        };
        const opt = {headers, proxy: false, timeout: TIMEOUT_NORMAL, validateStatus: () => true};
        const resp = await req.post(
            'https://drive-pc.quark.cn/1/clouddrive/file/download?pr=pc&fr=wechat',
            {
                fids: [fileId],
                fids_token: [fileToken || ''],
                pwd_id: shareId,
                stoken: stoken || '',
                speedup_session: '',
            },
            opt,
        );
        const item = Array.isArray(resp.data?.data) ? resp.data.data[0] : resp.data?.data;
        if (item?.download_url) {
            // 游客直链同样缓存 10 分钟，避免重复换链
            quarkGuestCache[fileId] = {data: item, expireAt: Date.now() + 10 * 60 * 1000};
            return item;
        }
    } catch (e) {
        console.warn('[quark] guest download failed:', e?.message || e);
    }
    return null;
}

/** 免扫直链请求头：不带 Cookie，Referer 给夸克域名，禁用压缩协商 */
const guestStreamHeaders = {
    'User-Agent': baseHeader['User-Agent'],
    Referer: 'https://pan.quark.cn',
    'Accept-Encoding': 'identity',
};

/**
 * 夸克提速：先用社交接口换 dl_token，再直接取分享文件 download_url，
 * 免去「转存到自己网盘 + 轮询任务」的一整轮等待（上游源同款）。
 */
async function getShareDownloadFast(shareId, stoken, fileId, fileToken, force) {
    if (!shareId || !fileId) return null;
    if (!force) {
        const cached = quarkDirectCache[fileId];
        if (cached && cached.expireAt > Date.now() + 60000) return cached.data;
    }
    try {
        const now = String(Date.now());
        const headers = {
            ...baseHeader,
            Cookie: cookie || '',
            Accept: 'application/json, text/plain, */*',
            'Content-Type': 'application/json',
        };
        const opt = {headers, proxy: false, timeout: TIMEOUT_NORMAL, validateStatus: () => true};
        const tk = await req.post(
            'https://drive-social-api.quark.cn/1/clouddrive/chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc',
            {conversation_id: `300000${now}`, conversation_type: 3, msg_id: `${now}000`},
            opt,
        );
        // dl_token 与请求 acquire_dl_token 时用的 Cookie 绑定：这两步之间不能换 __puus，
        // 否则 file/download 会报「非法token」。等 download 返回后再统一回写最新 __puus。
        const dlToken = tk.data?.data?.token;
        if (!dlToken) {
            await applySetCookie(tk);
            return null;
        }
        const resp = await req.post(
            'https://drive-pc.quark.cn/1/clouddrive/file/download?pr=ucpro&fr=pc',
            {
                fids: [fileId],
                fids_token: [fileToken || ''],
                pwd_id: shareId,
                stoken: stoken || '',
                speedup_session: '',
                token: dlToken,
            },
            opt,
        );
        // 直链与本次响应下发的 __puus 绑定，必须先回写再用（响应没带就退回用 tk 的）
        if (resp?.headers?.['set-cookie']) await applySetCookie(resp);
        else await applySetCookie(tk);
        const item = resp.data?.data?.[0];
        if (item?.download_url) {
            // 直链与「签发它时最新的 __puus」绑定。把这份 cookie 快照随结果返回，
            // 下载全程用它，避免并发请求里 initQuark() 重置全局 cookie 后用旧 __puus 打新直链 → 全部 412。
            item._cookie = cookie;
            // 直链缓存 10 分钟：既省重复换 token，又不会拿到过期地址
            quarkDirectCache[fileId] = {data: item, expireAt: Date.now() + 10 * 60 * 1000};
            return item;
        }
    } catch (e) {
        console.warn('[quark] fast download failed:', e?.message);
    }
    return null;
}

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
        // 不清空目录：并发选集会删掉上一集刚转存的文件
        const saveFileId = await save(shareId, stoken, fileId, fileToken, false);
        if (!saveFileId) return null;
        saveFileIdCaches[fileId] = saveFileId;
    }
    // 转存任务返回 fid 后文件可能尚未落盘，重试几次再判失败
    for (let i = 0; i < 4; i++) {
        const transcoding = await api(`file/v2/play?${pr}`, {
            fid: saveFileIdCaches[fileId],
            resolutions: 'normal,low,high,super,2k,4k',
            supports: 'fmp4',
        });
        if (transcoding.data && transcoding.data.video_list) {
            return transcoding.data.video_list;
        }
        await delay(1000);
    }
    return null;
}

export async function getDownload(shareId, stoken, fileId, fileToken, clean) {
    // 优先免转存直链，失败再走转存流程
    const fast = await getShareDownloadFast(shareId, stoken, fileId, fileToken);
    if (fast?.download_url) return fast;
    if (!saveFileIdCaches[fileId]) {
        const saveFileId = await save(shareId, stoken, fileId, fileToken, clean);
        if (!saveFileId) return null;
        saveFileIdCaches[fileId] = saveFileId;
    }
    const down = await api(`file/download?${pr}`, {
        fids: [saveFileIdCaches[fileId]],
    });
    if (down.data) {
        return down.data[0];
    }
    return null;
}

export async function detail(shareUrl) {
    if (isQuarkLink('https://pan.quark.cn')) {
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
            return videosHandle(getPanName('quark'), videos)
        } else {
            return {}
        }
    }
}

const quarkTranscodingCache = {};
const quarkDownloadingCache = {};
// 直链缓存有效期：过期后重新换链，避免一直复用已失效/已 412 的旧地址
const QUARK_DOWNLOAD_CACHE_TTL = 10 * 60 * 1000;

export async function proxy(inReq, outResp) {
    await initQuark(inReq)
    const site = inReq.params.site;
    const what = inReq.params.what;
    const shareId = inReq.params.shareId;
    const fileId = inReq.params.fileId;
    if (site == 'quark') {
        let downUrl = '';
        const ids = fileId.split('*');
        const flag = inReq.params.flag;
        if (what == 'trans') {
            if (!quarkTranscodingCache[ids[1]]) {
                quarkTranscodingCache[ids[1]] = ((await getLiveTranscoding(shareId, decodeURIComponent(ids[0]), ids[1], ids[2])) || []).filter((t) => t.accessable);
            }
            downUrl = (quarkTranscodingCache[ids[1]].filter((t) => String(t.resolution).toLowerCase() == String(flag).toLowerCase())[0] || {}).video_info?.url;
            if (!downUrl) {
                outResp.code(502).send('夸克转码地址为空，请重新选集播放');
                return;
            }
            outResp.redirect(downUrl);
            return;
        } else {
            // 免扫线路：flag=free 时强制游客取链 + 无 Cookie 代理，不碰账号通道
            if (flag == 'free') {
                // quarkGuestCache 存的是 {data: item, expireAt} 包装，不能直接当 item 读
                let guest = quarkGuestCache[ids[1]]?.data || null;
                if (!guest) {
                    guest = await getGuestDownload(shareId, decodeURIComponent(ids[0]), ids[1], ids[2]);
                }
                downUrl = guest?.download_url || '';
                if (!downUrl) {
                    outResp.code(502).send('夸克免扫取链失败，请重新打开分享或稍后重试');
                    return;
                }
                // 游客直链过期（403/412）时强制重取新链，headers 保持游客头（不带 Cookie）
                const refreshGuest = async () => {
                    const fresh = await getGuestDownload(shareId, decodeURIComponent(ids[0]), ids[1], ids[2], true);
                    if (fresh?.download_url) {
                        quarkGuestCache[ids[1]] = {data: fresh, expireAt: Date.now() + 10 * 60 * 1000};
                        return {url: fresh.download_url, headers: guestStreamHeaders};
                    }
                    return '';
                };
                return await chunkStream(
                    inReq,
                    outResp,
                    downUrl,
                    // 免扫与账号直链用不同 urlKey，避免共享 urlHeadCache / 分片缓存目录互相串数据
                    `${ids[1]}-free`,
                    guestStreamHeaders,
                    // 对齐免扫4K：游客直链单连接限速约 0.1MB/s、靠多连接线性叠加。
                    // 实测并发 32→2.9MB/s、64→4.8MB/s、96→5.0MB/s，故放开到 96；
                    // 分片从 512KB 细化到 256KB，减少慢块对有序输出的拖累。
                    chunkOption('quark', {
                        refreshUrl: refreshGuest,
                        memory: true,
                        poolSize: 96,
                        chunkSize: 512 * 1024,
                        startupChunkSize: 128 * 1024,
                        startupBytes: 2 * 1024 * 1024,
                        startupPoolSize: 16,
                        // 游客通道单连接极慢（~0.1MB/s），分片读超时放宽避免被误杀重试
                        timeout: 30000,
                    }),
                );
            }
            const cachedDown = quarkDownloadingCache[ids[1]];
            // 没有 _cookie 快照（旧缓存）或已过期：强制重取，确保拿到绑定正确 __puus 的直链
            if (!cachedDown || cachedDown.expireAt < Date.now() || !cachedDown.data?._cookie) {
                const down = await getShareDownloadFast(shareId, decodeURIComponent(ids[0]), ids[1], ids[2], true);
                if (down) quarkDownloadingCache[ids[1]] = {data: down, expireAt: Date.now() + QUARK_DOWNLOAD_CACHE_TTL};
            }
            const downData = quarkDownloadingCache[ids[1]]?.data;
            downUrl = downData?.download_url || '';
            if (!downUrl) {
                outResp.code(502).send('夸克取链失败，请重新打开分享或稍后重试');
                return;
            }
            if (flag == 'redirect') {
                outResp.redirect(downUrl);
                return;
            }
            // 关键：锁定「签发这条直链时的 __puus」快照。全局 cookie 会被并发的 initQuark()
            // 重置成 DB 旧值（免扫/其他线路请求都会触发），若下载用全局 cookie → 旧 __puus 打新直链 → 全部 412。
            // 实测：新 cookie 32/32 全 206，旧 cookie 32/32 全 412。故整条流只用这份快照。
            let dlCookie = downData?._cookie || cookie;
            const accHeaders = () => Object.assign({Cookie: dlCookie}, baseHeader);
            // 分片请求遇到 401/403/412（直链过期或 __puus 轮换）时强制换一条新链再继续。
            // 换链后把新的 _cookie 快照一起更新，headers 用新快照，避免新链配旧 Cookie 再 412。
            const refreshUrl = async () => {
                const fresh = await getShareDownloadFast(shareId, decodeURIComponent(ids[0]), ids[1], ids[2], true);
                if (fresh?.download_url) {
                    quarkDownloadingCache[ids[1]] = {data: fresh, expireAt: Date.now() + QUARK_DOWNLOAD_CACHE_TTL};
                    dlCookie = fresh._cookie || cookie;
                    return {
                        url: fresh.download_url,
                        headers: accHeaders(),
                    };
                }
                return '';
            };
            // 账号直链实测 pool=10 只有 ~5MB/s、pool=64 能到 ~8MB/s；用户配置偏低时抬高下限。
            const accChunk = chunkOption('quark', {
                refreshUrl,
                // 关键：走内存分段，绕开磁盘 .dl/.p 中转把吞吐从 3M 恢复到 20M+
                memory: true,
                // 内存分段实测 pool96 边下边播 ~15-16MB/s、pool64 ~13-14MB/s，取 96
                poolSize: 96,
                chunkSize: 512 * 1024,
                // 账号直链按节点限速，单分片可能超过 10s；放宽读超时避免被中止重试
                timeout: 30000,
                // 夸克单连接只有 0.3~0.5MB/s，预热区 4 并发会明显压低前几 MB 速度，提高到 8 并发
                startupBytes: 2 * 1024 * 1024,
                startupPoolSize: 8,
            });
            accChunk.poolSize = Math.max(accChunk.poolSize, 64);
            return await chunkStream(
                inReq,
                outResp,
                downUrl,
                ids[1],
                accHeaders(),
                accChunk,
            );
        }
    }
}

export async function play(inReq, outResp) {
    await initQuark(inReq)
    const flag = inReq.body.flag;
    const id = inReq.body.id;
    const ids = id.split('*');
    const panName = globalThis.getPanName?.('quark') || '';
    if (!panName || String(flag || '').startsWith(panName)) {
        // 线路名带「原画 / 极速」时强制选模式，不再只看全局网盘开关
        const mode = playModeForFlag(flag, 'quark');
        const proxyUrl = inReq.server.address().url + inReq.server.prefix + '/proxy/quark';
        const urls = [];
        const labels = {'4k': '4K', '2k': '2K', super: '蓝光', high: '高清', low: '标清', normal: '流畅'};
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
        // 直链尝试抽出来：用户实测「极速」直链可播，而「原画」走官方转码会 loading failed。
        // 现在原画/极速/无限都优先直链，只是线路显示名按牛二式保留；直链失败再回退官方转码。
        const flagText = String(flag || '');
        // 免扫：游客/匿名直链，不登录、不转存；失败直接报错，不回退账号转存/转码
        if (/免扫/.test(flagText)) {
            let direct = null;
            try {
                direct = await getGuestDownload(ids[0], ids[1], ids[2], ids[3]);
            } catch (e) {
                console.warn('[quark] 免扫取链失败:', e?.message || e);
            }
            if (!direct?.download_url) {
                return {parse: 0, url: [], error: '夸克免扫取链失败（分享可能已失效或禁止访客取链）'};
            }
            const freeResult = {
                parse: 0,
                url: ['免扫', `${proxyUrl}/src/free/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.bin`],
                header: guestStreamHeaders,
            };
            if (ids[4]) {
                freeResult.extra = {
                    subt: `${proxyUrl}/src/subt/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[4]}*${ids[5]}/.bin`,
                };
            }
            return freeResult;
        }
        const directLabel = /极速/.test(flagText)
            ? '极速'
            : (/无限/.test(flagText) ? '无限' : '原画');
        const tryDirect = async (label = directLabel) => {
            try {
                const direct = await getShareDownloadFast(ids[0], ids[1], ids[2], ids[3]);
                if (direct?.download_url) {
                    urls.push(label);
                    urls.push(`${proxyUrl}/src/down/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.bin`);
                    return true;
                }
            } catch (e) {
                console.warn(`[quark] ${label}直链获取失败，回退转码:`, e?.message || e);
            }
            return false;
        };
        // 原画/极速/无限都优先直链：原来只有无限/极速走这里，原画强行走转码导致不能播放。
        if (mode.infinite || /原画/.test(flagText)) await tryDirect(directLabel);

        // 直链没拿到：走转存 + 官方转码兜底
        if (!urls.length) {
            const transcoding = ((await getLiveTranscoding(ids[0], ids[1], ids[2], ids[3])) || []).filter((t) => t.accessable);
            quarkTranscodingCache[ids[2]] = transcoding;
            transcoding.forEach((t) => {
                urls.push(labels[String(t.resolution).toLowerCase()] || '转码');
                urls.push(`${proxyUrl}/trans/${t.resolution.toLowerCase()}/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[2]}*${ids[3]}/.mp4`);
            });
        }
        // 极端情况下直链第一次失败但官方转码也为空，再补一次兜底，避免整条线路返回空地址
        if (!urls.length) await tryDirect(directLabel);
        // tryDirect 可能刚刷新过 __puus，返回给播放器的请求头同步成最新 Cookie
        result.header.Cookie = cookie;
        if (ids[4]) {
            result.extra = {
                subt: `${proxyUrl}/src/subt/${ids[0]}/${encodeURIComponent(ids[1])}*${ids[4]}*${ids[5]}/.bin`,
            };
        }
        if (!urls.length) {
            return {parse: 0, url: [], error: '夸克未返回有效播放地址，请确认分享仍有效'};
        }
        return result;
    }
}
