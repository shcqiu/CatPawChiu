import dayjs from 'dayjs';
import CryptoJS from 'crypto-js';
import { IOS_UA, findBestLCS, delay} from './misc.js';
import req from './req.js';
import * as HLS from 'hls-parser';
import {videosHandle} from "./utils.js";
import {isAliLink, sharePwdOf} from "./linkDetect.js";
import {getTokenCache, getToken280Cache, setTokenCache, setToken280Cache} from "../website/ali.js";

// https://www.alipan.com/s/8stgXuDFsLy
export function getShareData(url) {
    // 原正则 [^\\/]+ 会把 ?pwd=xxxx 一并吞进 shareId；统一按 URL 结构拆
    const m = /https:\/\/(?:www\.)?(?:alipan|aliyundrive)\.com\/s\/([^\\/?#]+)(?:\/folder\/([^\\/?#]+))?/i.exec(String(url || ''));
    if (m) {
        return {
            shareId: m[1],
            folderId: m[2] || 'root',
            sharePwd: sharePwdOf(url),
        };
    }
    return null;
}

const apiUrl = 'https://api.aliyundrive.com';
const openApiUrl = 'https://open.aliyundrive.com/adrive/v1.0';

const shareTokenCache = {};
let user = {};
let oauth = {};
let localDb = null;
let localServer = null;
const localTokenPath = '/ali';
const saveDirName = 'CatVodOpen';
let saveDirId = null;
let tokenKey = ''
let token280Key = ''
let token = ''
let token280 = ''

const baseHeaders = {
    'User-Agent': IOS_UA,
    Referer: 'https://www.aliyundrive.com/',
};

export async function initAli(inReq) {
    localDb = inReq.server.db;
    localServer = inReq.server;
    // 稳定键读取，旧 MD5 键会在 getTokenCache 内自动迁移
    token = await getTokenCache(inReq.server)
    token280 = await getToken280Cache(inReq.server)
}

async function api(url, data, headers, retry) {
    headers = headers || {};
    const auth = url.startsWith('adrive/');
    Object.assign(headers, baseHeaders);
    if (auth) {
        Object.assign(headers, {
            Authorization: user.auth,
        });
    }

    const resp = await req
        .post(`${apiUrl}/${url}`, data, {
            headers: headers,
        })
        .catch((err) => {
            console.error(err);
            return err.response || { status: 500, data: {} };
        });
    const leftRetry = retry || 3;
    if (resp.status === 429 && leftRetry > 0) {
        await delay(1000);
        return await api(url, data, headers, leftRetry - 1);
    }
    return resp.data || {};
}

async function openApi(url, data, headers, retry) {
    headers = headers || {};
    Object.assign(headers, {
        Authorization: oauth.auth,
    });
    const resp = await req
        .post(`${openApiUrl}/${url}`, data, {
            headers: headers,
        })
        .catch((err) => {
            console.error(err);
            return err.response || { status: 500, data: {} };
        });
    const leftRetry = retry || 3;
    if (resp.status === 429 && leftRetry > 0) {
        await delay(1000);
        return await openApi(url, data, headers, leftRetry - 1);
    }
    return resp.data || {};
}

async function login() {
    if (!user.user_id || user.expire_time - dayjs().unix() < 120) {
        let loginResp = await req
            .post(
                'https://auth.aliyundrive.com/v2/account/token',
                {
                    refresh_token: token,
                    grant_type: 'refresh_token',
                },
                { headers: baseHeaders }
            )
            .catch((err) => {
                return err.response || { status: 500, data: {} };
            });
        if (loginResp.status == 200) {
            user = loginResp.data;
            user.expire_time = dayjs(loginResp.data.expire_time).unix();
            user.auth = `${user.token_type} ${user.access_token}`;
            token = user.refresh_token;
            await setTokenCache(localServer, user.refresh_token);
        }
    }
}

// 兼容alist280, webdav280处理
async function openAuth() {
    if (!oauth.access_token || oauth.expire_time - dayjs().unix() < 120) {
        let openResp = await req.post('https://aliyundrive-oauth.messense.me/oauth/access_token',{
            grant_type: 'refresh_token',
            refresh_token: token280,
        }, {
            headers: baseHeaders,
        },).catch((err) => {return err.response || { status: 500, data: {} };});

        if (openResp.status != 200) {
            openResp = await req.post('https://api.nn.ci/alist/ali_open/token',{
                grant_type: 'refresh_token',
                refresh_token: token280,
            }, {
                headers: baseHeaders,
            },).catch((err) => {return err.response || { status: 500, data: {} };});
        }

        if (openResp.status == 200) {
            oauth = openResp.data;
            const info = JSON.parse(CryptoJS.enc.Base64.parse(openResp.data.access_token.split('.')[1]).toString(CryptoJS.enc.Utf8));
            oauth.expire_time = info.exp;
            oauth.auth = `${oauth.token_type} ${oauth.access_token}`;
            token280 = oauth.refresh_token;
            await setToken280Cache(localServer, oauth.refresh_token);
        }
    }
}

async function clearSaveDir() {
    const listData = await openApi(`openFile/list`, {
        drive_id: user.drive.resource_drive_id,
        parent_file_id: saveDirId,
        limit: 100,
        order_by: 'updated_at',
        order_direction: 'DESC',
    });
    if (listData.items) {
        for (const item of listData.items) {
            const del = await openApi(`openFile/delete`, {
                drive_id: user.drive.resource_drive_id,
                file_id: item.file_id,
            });
            /* 删除结果无需打印 */
        }
    }
}

async function createSaveDir(clean) {
    if (!user.device_id) return;
    if (saveDirId) {
        // 删除所有子文件
        if (clean) await clearSaveDir();
        return;
    }
    let driveInfo = await openApi(`user/getDriveInfo`, {});
    if (driveInfo.resource_drive_id) {
        user.drive = driveInfo;
        const resource_drive_id = driveInfo.resource_drive_id;
        const listData = await openApi(`openFile/list`, {
            drive_id: resource_drive_id,
            parent_file_id: 'root',
            limit: 100,
            order_by: 'updated_at',
            order_direction: 'DESC',
        });
        if (listData.items) {
            for (const item of listData.items) {
                if (item.name === saveDirName) {
                    saveDirId = item.file_id;
                    if (clean) await clearSaveDir();
                    break;
                }
            }
            if (!saveDirId) {
                const create = await openApi(`openFile/create`, {
                    check_name_mode: 'refuse',
                    drive_id: resource_drive_id,
                    name: saveDirName,
                    parent_file_id: 'root',
                    type: 'folder',
                });
                /* 创建结果无需打印 */
                if (create.file_id) {
                    saveDirId = create.file_id;
                }
            }
        }
    }
}

async function getShareToken(shareData) {
    if (!shareTokenCache[shareData.shareId] || shareTokenCache[shareData.shareId].expire_time - dayjs().unix() < 120) {
        delete shareTokenCache[shareData.shareId];
        const shareToken = await api(`v2/share_link/get_share_token`, {
            share_id: shareData.shareId,
            share_pwd: shareData.sharePwd || '',
        });
        if (shareToken.expire_time) {
            shareToken.expire_time = dayjs(shareToken.expire_time).unix();
            shareTokenCache[shareData.shareId] = shareToken;
            return '';
        }
        return shareToken?.message || `分享信息获取失败${shareToken?.code ? `（${shareToken.code}）` : ''}`;
    }
    return '';
}

const subtitleExts = ['srt', 'ass', 'scc', 'stl', 'ttml'];

export async function getFilesByShareUrl(shareInfo) {
    const shareData = typeof shareInfo === 'string' ? getShareData(shareInfo) : shareInfo;
    if (!shareData) return [];
    const tokenErr = await getShareToken(shareData);
    if (!shareTokenCache[shareData.shareId]) throw new Error(tokenErr || '阿狸分享链接已失效或需要提取码');

    const videos = [];
    const subtitles = [];
    const listFile = async function (shareId, folderId, nextMarker) {
        const listData = await api(
            `adrive/v2/file/list_by_share`,
            {
                share_id: shareId,
                parent_file_id: folderId,
                limit: 200,
                order_by: 'name',
                order_direction: 'ASC',
                marker: nextMarker || '',
            },
            {
                'X-Share-Token': shareTokenCache[shareId].share_token,
            }
        );

        const items = listData.items;
        if (!items) return [];

        if (listData.next_marker) {
            const nextItems = await listFile(shareId, folderId, listData.next_marker);
            for (const item of nextItems) {
                items.push(item);
            }
        }

        const subDir = [];

        for (const item of items) {
            if (item.type === 'folder') {
                subDir.push(item);
            } else if (item.type === 'file' && item.category === 'video') {
                if (item.size < 1024 * 1024 * 5) continue;
                item.name = item.name.replace(/玩偶哥.*【神秘的哥哥们】/g, '');
                videos.push(item);
            } else if (item.type === 'file' && subtitleExts.some((x) => item.file_extension.endsWith(x))) {
                subtitles.push(item);
            }
        }

        for (const dir of subDir) {
            const subItems = await listFile(dir.share_id, dir.file_id);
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

async function save(shareId, fileId, clean) {
    await login();
    await openAuth();
    await createSaveDir(clean);
    if (clean) {
        const saves = Object.keys(saveFileIdCaches);
        for (const save of saves) {
            delete saveFileIdCaches[save];
        }
    }
    if (!saveDirId) return null;
    await getShareToken({
        shareId: shareId,
    });
    if (!shareTokenCache[shareId]) return null;

    const saveResult = await api(
        `adrive/v2/file/copy`,
        {
            file_id: fileId,
            share_id: shareId,
            auto_rename: true,
            to_parent_file_id: saveDirId,
            to_drive_id: user.drive.resource_drive_id,
        },
        {
            'X-Share-Token': shareTokenCache[shareId].share_token,
        }
    );
    if (saveResult.file_id) return saveResult.file_id;
    return false;
}

export async function getLiveTranscoding(shareId, fileId) {
    if (!saveFileIdCaches[fileId]) {
        const saveFileId = await save(shareId, fileId, false);
        if (!saveFileId) return null;
        saveFileIdCaches[fileId] = saveFileId;
    }
    const transcoding = await openApi(`openFile/getVideoPreviewPlayInfo`, {
        file_id: saveFileIdCaches[fileId],
        drive_id: user.drive.resource_drive_id,
        category: 'live_transcoding',
        url_expire_sec: '14400',
    });
    /*if (transcoding.video_preview_play_info && transcoding.video_preview_play_info.live_transcoding_task_list) {
        return transcoding.video_preview_play_info.live_transcoding_task_list;*/
    const playInfo = transcoding?.video_preview_play_info;
    return playInfo?.quick_video_list ?? playInfo?.live_transcoding_task_list;
}

export async function getDownload(shareId, fileId) {
    if (!saveFileIdCaches[fileId]) {
        const saveFileId = await save(shareId, fileId, false);
        if (!saveFileId) return null;
        saveFileIdCaches[fileId] = saveFileId;
    }
    const down = await openApi(`openFile/getDownloadUrl`, {
        file_id: saveFileIdCaches[fileId],
        drive_id: user.drive.resource_drive_id,
    });
    if (down.url) {
        return down;
    }
    return null;
}

export async function detail(shareUrl) {
    if (isAliLink(shareUrl)) {
        const shareData = getShareData(shareUrl);
        if (shareData) {
            let videos = await getFilesByShareUrl(shareData);
            videos = videos.map(v => {
                const ids = [v.share_id, v.file_id, v.subtitle ? v.subtitle.file_id : ''];
                return {
                    vod_id: ids.join('*'),
                    vod_name: v.name,
                    vod_size: v.size,
                }
            })
            return videosHandle(getPanName('ali'), videos)
        } else {
            return {}
        }
    }
}

const aliTranscodingCache = {};
const aliDownloadingCache = {};

export async function proxy(inReq, outResp) {
    await initAli(inReq)
    const site = inReq.params.site;
    const what = inReq.params.what;
    const shareId = inReq.params.shareId;
    const fileId = inReq.params.fileId;
    if (site == 'ali') {
        let downUrl = '';
        const flag = inReq.params.flag;
        const end = inReq.params.end;
        if (what == 'trans') {
            if (aliTranscodingCache[fileId]) {
                const purl = (aliTranscodingCache[fileId].filter((t) => String(t.template_id).toLowerCase() == String(flag).toLowerCase())[0] || {}).url;
                const exp = purl ? parseInt((purl.match(/x-oss-expires=(\d+)/) || [])[1]) : 0;
                if (!purl || !exp || exp - dayjs().unix() < 15) {
                    delete aliTranscodingCache[fileId];
                }
            }

            if (aliTranscodingCache[fileId] && end.endsWith('.ts')) {
                const transcoding = aliTranscodingCache[fileId].filter((t) => t.template_id.toLowerCase() == flag)[0];
                if (transcoding.plist) {
                    const tsurl = transcoding.plist.segments[parseInt(end.replace('.ts', ''))].suri;
                    if (parseInt(tsurl.match(/x-oss-expires=(\d+)/)[1]) - dayjs().unix() < 15) {
                        delete aliTranscodingCache[fileId];
                    }
                }
            }

            if (!aliTranscodingCache[fileId]) {
                const transcoding = await getLiveTranscoding(shareId, fileId);
                aliTranscodingCache[fileId] = transcoding;
            }

            const transcoding = aliTranscodingCache[fileId].filter((t) => String(t.template_id).toLowerCase() == String(flag).toLowerCase())[0];
            if (!transcoding) {
                outResp.code(502).send('阿里转码清晰度不可用，请重新选集');
                return;
            }
            if (!transcoding.plist) {
                const resp = await req.get(transcoding.url, {
                    headers: {
                        'User-Agent': IOS_UA,
                    },
                });
                transcoding.plist = HLS.parse(resp.data);
                for (const s of transcoding.plist.segments) {
                    if (!s.uri.startsWith('http')) {
                        s.uri = new URL(s.uri, transcoding.url).toString();
                    }
                    s.suri = s.uri;
                    s.uri = s.mediaSequenceNumber.toString() + '.ts';
                }
            }

            if (end.endsWith('.ts')) {
                outResp.redirect(transcoding.plist.segments[parseInt(end.replace('.ts', ''))].suri);
                return;
            } else {
                const hls = HLS.stringify(transcoding.plist);
                let hlsHeaders = {
                    'content-type': 'audio/x-mpegurl',
                    'content-length': hls.length.toString(),
                };
                outResp.code(200).headers(hlsHeaders);
                return hls;
            }
        } else {
            if (aliDownloadingCache[fileId]) {
                const purl = aliDownloadingCache[fileId].url;
                if (parseInt(purl.match(/x-oss-expires=(\d+)/)[1]) - dayjs().unix() < 15) {
                    delete aliDownloadingCache[fileId];
                }
            }
            if (!aliDownloadingCache[fileId]) {
                const down = await getDownload(shareId, fileId);
                aliDownloadingCache[fileId] = down;
            }
            downUrl = aliDownloadingCache[fileId].url;
            if (flag == 'redirect') {
                outResp.redirect(downUrl);
                return;
            }
        }
    }
}

export async function play(inReq, outResp) {
    await initAli(inReq)
    const flag = inReq.body.flag;
    const id = inReq.body.id;
    const ids = id.split('*');
    let idx = 0;
    if (flag.startsWith(getPanName('ali'))) {
        // 未登录 / 分享失效时返回 null，兜底成空数组（否则 sort/forEach 抛 TypeError）
        const transcoding = (await getLiveTranscoding(ids[0], ids[1])) || [];
        aliTranscodingCache[ids[1]] = transcoding;
        transcoding.sort((a, b) => b.template_width - a.template_width);
        const p= ['超清','高清','标清','普画','极速'];
        const arr =['QHD','FHD','HD','SD','LD'];
        const urls = [];
        const proxyUrl = inReq.server.address().url + inReq.server.prefix + '/proxy/ali';
        urls.push('原画');
        urls.push(`${proxyUrl}/src/redirect/${ids[0]}/${ids[1]}/.bin`);
        const result = {
            parse: 0,
            url: urls,
        };
        if (ids[2]) {
            result.extra = {
                subt: `${proxyUrl}/src/subt/${ids[0]}/${ids[2]}/.bin`,
            };
        }
        transcoding.forEach((t) => {
            idx = arr.indexOf(t.template_id);
            urls.push(idx >= 0 ? p[idx] : (t.template_name || '转码'));
            urls.push(`${proxyUrl}/trans/${t.template_id.toLowerCase()}/${ids[0]}/${ids[1]}/.m3u8`);
        });
        return result;
    }
}


/* ================= 我的网盘：直接浏览自己账号下的文件 ================= */

/** 是否已有可用 token（来自配置端扫码/填写的 refresh_token） */
export async function ownReady(inReq) {
    await initAli(inReq);
    return !!token;
}

async function ensureOwnDrive() {
    await login();
    if (!user?.auth) throw new Error('阿里云盘未登录');
    if (!user.default_drive_id) {
        const info = await api('v2/user/get', {});
        if (info?.default_drive_id) user.default_drive_id = info.default_drive_id;
        if (info?.resource_drive_id) user.resource_drive_id = info.resource_drive_id;
    }
    const driveId = user.default_drive_id || user.resource_drive_id || user?.drive?.resource_drive_id;
    if (!driveId) throw new Error('阿里云盘 drive_id 获取失败');
    return driveId;
}

/**
 * 列出自己网盘目录
 * @param parentId 根目录为 root
 */
export async function listOwnFiles(inReq, parentId = 'root', page = 1) {
    await initAli(inReq);
    const driveId = await ensureOwnDrive();
    const data = await api('adrive/v3/file/list', {
        drive_id: driveId,
        parent_file_id: parentId || 'root',
        limit: 100,
        marker: page > 1 ? String(page - 1) : '',
        order_by: 'name',
        order_direction: 'ASC',
        fields: '*',
    });
    const arr = Array.isArray(data?.items) ? data.items : [];
    return {
        driveId,
        total: Number(data?.items?.length || arr.length),
        items: arr.map(it => ({
            id: it.file_id,
            name: it.name,
            dir: it.type === 'folder',
            size: it.size,
            updated: it.updated_at,
        })),
    };
}

/** 取自己网盘文件的下载地址 */
export async function getOwnDownloadUrl(inReq, fileId, driveId) {
    await initAli(inReq);
    const did = driveId || await ensureOwnDrive();
    const data = await api('adrive/v2/file/get_download_url', {
        drive_id: did,
        file_id: fileId,
        expire_sec: 900,
    });
    if (!data?.url) throw new Error('阿里云盘直链获取失败');
    return data.url;
}
