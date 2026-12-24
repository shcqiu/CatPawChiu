/**
 * 光鸭云盘分享解析（照搬上游包 push 源的 guangyapan 实现）
 *
 * 分享链接 https://www.guangyapan.com/s/<id>[_<code>]
 *   1) POST /userres/v1/get_share_access_token     取分享令牌 accessToken
 *   2) POST /nd.bizuserres.s/v1/get_share_page_files_list  列分享目录（resType 2 目录 / 1 文件）
 *   3) POST /userres/v1/restore_share + /userres/v1/get_task_status  转存到自己网盘的 CatPaw 目录
 *   4) POST /nd.bizuserres.s/v1/get_res_download_url  取 signedURL
 * 播放走 /spider/<key>/<type>/proxy 的 redirect / direct / infinite 三种模式。
 */
import crypto from 'crypto';
import {client, brief} from './drive/common.js';
import chunkStream from './chunk.js';
import {chunkOption} from './play-mode.js';
import {TIMEOUT_LONG, TIMEOUT_NORMAL} from './timeouts.js';

const API = 'https://api.guangyapan.com';
const ACCOUNT = 'https://account.guangyapan.com';
const CLIENT_ID = 'aMe-8VSlkrbQXpUR';
const DIR_NAME = 'CatPaw';
const SHARE_RE = /https?:\/\/www\.guangyapan\.com\/s\/([^?#]+)/;
// 电影类扩展名（与上游包一致）
const EXTS = ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.ts', '.m3u8', '.rmvb', '.rm', '.3gp',
    '.m4v', '.mpg', '.mpeg', '.vob', '.asf', '.divx', '.xvid', '.iso', '.bdmv', '.mts', '.m2ts', '.dat',
    '.ogm', '.ogv', '.f4v', '.tp', '.trp'];
const MIN_SIZE = 1024 * 1024 * 5;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export const isShareLink = (url) => SHARE_RE.test(String(url || ''));

const parseShare = (url) => {
    const m = SHARE_RE.exec(String(url || ''));
    if (!m) return null;
    const id = m[1];
    const i = id.indexOf('_');
    return {shareId: id, code: i >= 0 ? id.substring(i + 1) : id};
};

let memAccess = '';

const deviceId = async (server) => {
    let id = await server.db.getObjectDefault('/guangyapan/device_id', '');
    if (!id) {
        id = crypto.randomBytes(16).toString('hex');
        await server.db.push('/guangyapan/device_id', id);
    }
    return id;
};

const webHeaders = (did) => ({
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Client-Id': CLIENT_ID,
    'X-Client-Version': '0.0.1',
    'X-Device-Id': did,
    'X-Device-Model': 'chrome%2F147.0.0.0',
    'X-Device-Name': 'PC-Chrome',
    'X-Device-Sign': `wdi10.${did}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`,
    'X-Net-Work-Type': 'NONE',
    'X-OS-Version': 'Win32',
    'X-Platform-Version': '1',
    'X-Protocol-Version': '301',
    'X-Provider-Name': 'NONE',
    'X-SDK-Version': '9.0.2',
});

const apiHeaders = (did, access) => ({
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'User-Agent': UA,
    'X-Client-Id': CLIENT_ID,
    'X-Client-Version': '0.0.1',
    'X-Device-Id': did,
    Did: did,
    Dt: '4',
    ...(access ? {Authorization: `Bearer ${access}`} : {}),
});

/** refresh_token → access_token（配置端扫码后写在 /guangyapan/cookie） */
export async function getAccess(server, force = false) {
    if (memAccess && !force) return memAccess;
    const refresh = String(await server.db.getObjectDefault('/guangyapan/cookie', '')).trim();
    if (!refresh) return '';
    const did = await deviceId(server);
    const r = await client.post(`${ACCOUNT}/v1/auth/token`, {
        grant_type: 'refresh_token',
        refresh_token: refresh,
        client_id: CLIENT_ID,
    }, {headers: webHeaders(did), timeout: TIMEOUT_NORMAL}).catch(() => null);
    const data = r?.data || {};
    const access = String(data.access_token || data.accessToken || '').trim();
    if (access) memAccess = access;
    return access;
}

async function callApi(server, path, body, {access = '', raw = false} = {}) {
    const did = await deviceId(server);
    const r = await client.post(`${API}${path}`, body || {}, {
        headers: raw ? webHeaders(did) : apiHeaders(did, access),
        timeout: TIMEOUT_LONG,
    }).catch((e) => ({status: 0, data: {error: e?.message || String(e)}}));
    return {status: r.status, data: r.data || {}};
}

/** 分享令牌 */
async function shareToken(server, shareId, code) {
    const r = await callApi(server, '/userres/v1/get_share_access_token', {shareId, code}, {raw: true});
    const d = r.data || {};
    return String(d.data?.accessToken || d.accessToken || '').trim();
}

async function pageFiles(server, token, parentId = '', page = 1) {
    const r = await callApi(server, '/nd.bizuserres.s/v1/get_share_page_files_list', {
        accessToken: token,
        parentId: parentId || '',
        page: page || 1,
        pageSize: 50,
        orderBy: 0,
        sortType: 0,
    }, {raw: true});
    const d = r.data || {};
    if (d.msg !== 'success') return {list: [], total: 0};
    return {total: Number(d.data?.total || 0), list: Array.isArray(d.data?.list) ? d.data.list : []};
}

const isVideoFile = (f) => {
    if (Number(f?.resType) !== 1) return false;
    const name = String(f?.fileName || '').toLowerCase();
    if (!EXTS.some(ext => name.endsWith(ext))) return false;
    const size = Number(f?.fileSize || 0);
    return !size || size >= MIN_SIZE;
};

/** 递归列分享里的视频文件（上游包 xpt） */
async function collectFiles(server, token, parentId = '') {
    const out = [];
    for (let page = 1; page < 40; page++) {
        const {list} = await pageFiles(server, token, parentId, page);
        if (!list.length) break;
        for (const f of list) {
            if (Number(f?.resType) === 2) {
                out.push(...await collectFiles(server, token, f.fileId));
            } else if (isVideoFile(f)) {
                out.push(f);
            }
        }
        if (list.length < 50) break;
    }
    return out;
}

/** 转存目录：先找 CatPaw，找不到就建（上游包 SXr 的四种 create_dir 兜底） */
let dirCache = '';
async function ensureDir(server, access) {
    if (dirCache) return dirCache;
    const r = await callApi(server, '/nd.bizuserres.s/v1/file/get_file_list', {
        parentId: '', pageSize: 200, orderBy: 3, sortType: 1, fileTypes: [],
    }, {access});
    const list = r.data?.data?.list || [];
    const hit = list.find(it => Number(it.dirType) === 1 && it.fileName === DIR_NAME);
    if (hit?.fileId) {
        dirCache = hit.fileId;
        return dirCache;
    }
    const tries = [
        ['/userres/v1/file/create_dir', {parentId: '', dirName: DIR_NAME}],
        ['/userres/v1/file/create_dir', {parentId: '', fileName: DIR_NAME}],
        ['/userres/v1/file/create_dir', {parentId: '', name: DIR_NAME}],
        ['/nd.bizuserres.s/v1/file/create_dir', {parentId: '', dirName: DIR_NAME}],
    ];
    for (const [path, body] of tries) {
        const c = await callApi(server, path, body, {access});
        const id = c.data?.fileId || c.data?.data?.fileId || c.data?.id || '';
        if (id) {
            dirCache = id;
            return dirCache;
        }
    }
    return '';
}

async function listOwn(server, access, parentId = '') {
    const r = await callApi(server, '/nd.bizuserres.s/v1/file/get_file_list', {
        parentId: parentId || '', pageSize: 200, orderBy: 0, sortType: 0, fileTypes: [],
    }, {access});
    return r.data?.msg === 'success' ? (r.data?.data?.list || []) : [];
}

/** 转存分享文件，返回自己网盘里的文件（上游包 AXr + upt） */
async function transfer(server, access, token, fileIds, names) {
    const parentId = await ensureDir(server, access);
    if (!parentId) throw new Error('创建转存目录失败');
    // 2026-12-24：光鸭转存后会在自己网盘生成**全新 fileId**，不再等于分享里的 fileId；
    // 且 play() 没有把 fileName 传进 playRefs，导致旧逻辑 names/fileIds 都匹配不到 →
    // 明明已转存成功却一直轮询到「转存超时」。改为记录转存前已有 fileId，按差集定位新文件。
    const before = await listOwn(server, access, parentId);
    const beforeIds = new Set((before || []).map((it) => String(it.fileId)));
    const r = await callApi(server, '/userres/v1/restore_share', {accessToken: token, fileIds: [...new Set(fileIds)], parentId}, {access});
    const taskId = r.data?.taskId || r.data?.task_id || r.data?.data?.taskId || r.data?.data?.task_id || '';
    if (!taskId) throw new Error('转存失败');
    for (let i = 0; i < 24; i++) {
        if (i) await new Promise(res => setTimeout(res, 500));
        const s = await callApi(server, '/userres/v1/get_task_status', {taskId}, {access});
        if (Number(s.data?.status) === 3) throw new Error('转存失败');
        const list = await listOwn(server, access, parentId);
        const fresh = (list || []).filter((it) => !beforeIds.has(String(it.fileId)));
        const got = (fresh.length ? fresh : (list || []).filter((it) => names.includes(it.fileName) || fileIds.includes(it.fileId)))
            .sort((a, b) => Number(b.utime || b.ctime || 0) - Number(a.utime || a.ctime || 0));
        if (got.length && (Number(s.data?.status) === 2 || got.length >= fileIds.length)) return got;
        if (i === 23 && got.length) return got;
    }
    throw new Error('转存超时');
}

/** 自己网盘文件 → signedURL */
async function downloadUrl(server, access, fileId) {
    for (const path of ['/nd.bizuserres.s/v1/get_res_download_url', '/userres/v1/get_res_download_url']) {
        const r = await callApi(server, path, {fileId}, {access});
        const d = r.data || {};
        // 2026-12-24：非会员账号用网页端 SDK 下大文件会返回 code:254，
        // 透传真实原因，避免只报笼统「获取下载链接失败」让用户以为线路坏了。
        if (Number(d.code) === 254) {
            throw new Error(d.msg || '光鸭非会员下载大文件受限，请开通光鸭会员或换其他网盘线路');
        }
        const url = String(d.data?.signedURL || d.signedURL || d.data?.signedUrl || d.signedUrl || '').trim();
        if (url) return {url, fileSize: Number(d.data?.fileSize || d.data?.size || d.fileSize || d.size || 0)};
    }
    return null;
}

const lineLabel = async (server) => {
    const s = await server.db.getObjectDefault('/guangyapan_setting', {});
    return s?.infinite === false ? '光鸭原画' : '光鸭无限';
};

export async function detail(shareUrl, server) {
    const p = parseShare(shareUrl);
    if (!p) return {};
    const token = await shareToken(server, p.shareId, p.code);
    if (!token) return {};
    const files = await collectFiles(server, token);
    if (!files.length) return {};
    const label = await lineLabel(server);
    const url = files.map(f => `${f.fileName || '未知'}$${[p.shareId, p.code, token, f.fileId].join('*')}`).join('#');
    return {from: label, url};
}

/** 当前播放链接 → 转存后的自己文件（上游包 Q6e） */
const playKey = (shareId, fileId) => `${shareId}_${fileId}`;
const playRefs = new Map();
const linkCache = new Map();

async function ownTarget(server, key) {
    const ref = playRefs.get(key);
    if (!ref) throw new Error('播放链接已过期，请重新进入详情页');
    const cached = linkCache.get(key);
    if (cached && Date.now() - cached.ts < 6 * 60 * 1000) return cached;
    const access = await getAccess(server);
    if (!access) throw new Error('光鸭云盘未登录');
    const token = await shareToken(server, ref.shareId, ref.code) || ref.shareToken;
    if (!token) throw new Error('获取分享令牌失败');
    const got = await transfer(server, access, token, [ref.fileId], [ref.fileName].filter(Boolean));
    const own = got[0];
    if (!own?.fileId) throw new Error('转存失败');
    const link = await downloadUrl(server, access, own.fileId);
    if (!link?.url) throw new Error('获取下载链接失败');
    const v = {url: link.url, fileId: own.fileId, fileSize: link.fileSize || Number(own.fileSize || 0), ts: Date.now()};
    linkCache.set(key, v);
    return v;
}

export async function play(inReq, _outResp) {
    const flag = String(inReq.body?.flag || '');
    const parts = String(inReq.body?.id || '').split('*');
    if (parts.length < 4) return {parse: 0, url: []};
    const [shareId, code, tokenEnc, fileId] = parts;
    const key = playKey(shareId, fileId);
    playRefs.set(key, {shareId, code, shareToken: decodeURIComponent(tokenEnc), fileId});
    const base = inReq.server.address().url + inReq.server.prefix + '/proxy';
    if (flag.startsWith('光鸭原画')) {
        return {parse: 0, url: ['原画', `${base}/redirect/${key}/.mkv`], header: {}};
    }
    return {parse: 0, url: ['光鸭无限', `${base}/infinite/${key}/.mkv`], header: {}};
}

/** /proxy/:mode/:key/:end —— redirect / direct / infinite，行为对齐上游包 Xr */
export async function proxy(inReq, outResp) {
    const mode = inReq.params?.mode;
    const key = inReq.params?.key;
    let target;
    try {
        target = await ownTarget(inReq.server, key);
    } catch (e) {
        outResp.code(500).send({err: e?.message || '光鸭解析失败'});
        return;
    }
    if (mode === 'redirect') {
        outResp.redirect(target.url);
        return;
    }
    if (mode === 'direct') {
        return {url: target.url, header: {'User-Agent': UA}};
    }
    const opt = chunkOption('guangyapan', {
        timeout: 1000 * 60,
        refreshUrl: async () => (await ownTarget(inReq.server, key)).url,
    });
    return await chunkStream(inReq, outResp, target.url, key, {'User-Agent': UA}, opt);
}

export const guangyapanShareBrief = (data, n = 160) => brief(data, n);
