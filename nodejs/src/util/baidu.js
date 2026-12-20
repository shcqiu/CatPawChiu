/**
 * 百度网盘解析模块
 * 提供百度网盘分享链接的解析和文件获取功能
 *
 * 2026-12-15 对齐牛二包优化：
 *   - 提取码只验证一次，tempCookie 随分享会话走，不再每次播放改全局 Cookie
 *   - 接口请求改用百度 App UA / DLNA UA，避免 Web 端限流
 *   - App 直链的 sekey 与 Cookie 严格一致
 *   - dlink 提前解析 302 并缓存最终地址
 *   - 目录扫描分页 + 深度限制 + visited 去重
 *   - 直链失败显式日志，Web 流兜底仍保留
 */
import axios from "axios";
import qs from "qs";
import CryptoJS from "crypto-js";
import chunkStream from "./chunk.js";
import smartChunkStream from "./smart-chunk.js";
import {videosHandle} from "./utils.js";
import {panPlayMode, chunkOption, playLabel, playModeForFlag} from "./play-mode.js";
import {TIMEOUT_NORMAL, TIMEOUT_LONG} from './timeouts.js';
import {getCache} from '../website/baidu.js';

const getPanName = async (key) => {
  return globalThis.getPanName ? await globalThis.getPanName(key) : key;
};

let db;
let currentServer = null;
let localData = {};
const ENV = {
  set(key, value) {
    localData[key] = value;
    db?.push(`/baidu/${key}`, value);
  },
  get(key) {
    return localData[key];
  }
};

// 分享会话只在内存里保留 tempCookie；重启后 detail 会重建
const liveShares = new Map();
const SHARE_TTL_MS = 30 * 60 * 1000;

const WEB_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const APP_UA = 'netdisk;13.38.4;BVL-AN16;android-android;12;JSbridge4.4.0;jointBridge;1.1.0;';
const DLNA_UA = 'netdisk;P2SP;2.2.91.136;android-android;';
const PLAYER_UA = 'com.android.chrome/131.0.6778.200 (Linux;Android 10) AndroidXMedia3/1.5.1';

const API = 'https://pan.baidu.com';
const APP_ID = 250528;
const CHANNEL = 'chunlei';

// 牛二包里同一套无限速 DLNA 参数
const DEVUID = '73CED981D0F186D12BC18CAE1684FFD5|VSRCQTF6W';
const DLNA_CHANNEL = 'android_12_zhao_bd-netdisk_1024266h';
const DLNA_VERSION = '11.30.2';
const UID_SALT = 'ebrcUYiuxaZv2XGu7KIYKxUrqfnOfpDF';
const DLNA_SECRET = 'ae5821440fab5e1a61a025f014bd8972';

const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const MAX_DEPTH = 3;
const VIDEO_RE = /\.(mp4|mkv|avi|mov|wmv|flv|webm|m4v|ts|m2ts|iso|mpg|mpeg|rmvb|m3u8|mp3|flac|aac|m4a)$/i;

// 百度无限线路默认使用牛二同款 smart 代理（16 线程 × 1MB 分片 + 预取）。
// 保留老环境变量名以兼容已有配置，设任意一个为 0 可回退老 chunkStream。
const BAIDU_SMART = String(process.env.CATPAW_BAIDU_SMART || process.env.CATPAW_BAIDU_PARALLEL || process.env.CATPAW_BAIDU_RANGE || '1') !== '0';

export const initBaidu = async (req) => {
  db = req.server.db;
  currentServer = req.server;
  localData = await db.getObjectDefault(`/baidu`, {});
};

function stripBDCLND(cookie) {
  return String(cookie || '')
    .replace(/BDCLND=[^;]*;?\s*/gi, '')
    .replace(/;\s*$/, '')
    .trim();
}

function withBDCLND(cookie, randsk) {
  if (!randsk) return String(cookie || '');
  const base = stripBDCLND(cookie);
  return base ? `${base}; BDCLND=${randsk}` : `BDCLND=${randsk}`;
}

function cookieValue(cookie, name) {
  const m = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`, 'i').exec(String(cookie || ''));
  return m ? m[1] : '';
}

function apiHeaders(cookie, ua = APP_UA) {
  return {
    'User-Agent': ua,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Referer': 'https://pan.baidu.com/',
    'Cookie': cookie || '',
  };
}

function dlnaHeaders(cookie) {
  return {
    'User-Agent': DLNA_UA,
    'Accept': 'application/json, text/plain, */*',
    'Accept-Language': 'zh,en-GB;q=0.9,en-US;q=0.8,en;q=0.7,zh-CN;q=0.6',
    'Referer': 'https://pan.baidu.com/',
    'Cookie': cookie || '',
  };
}

function dlnaPlayerHeaders() {
  return {'User-Agent': DLNA_UA};
}

function findUrl(obj, strict = true) {
  if (!obj) return '';
  if (typeof obj === 'string') return /^https?:\/\//i.test(obj) ? obj : '';
  if (Array.isArray(obj)) {
    for (const x of obj) {
      const r = findUrl(x, strict);
      if (r) return r;
    }
    return '';
  }
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'string' && /^https?:\/\//i.test(v) && (!strict || /^(dlink|downloadurl|download_url|url)$/i.test(k))) return v;
    const r = findUrl(v, strict);
    if (r) return r;
  }
  return '';
}

function putShare(surl, info) {
  if (!surl || !info) return;
  liveShares.set(surl, {...info, at: Date.now()});
  // 持久化最小信息；tempCookie 只留内存，避免把分享态 Cookie 长期写进 DB
  ENV.set(`baidu_share_${surl}`, {
    surl: info.surl,
    pwd: info.pwd,
    link: info.link,
    uk: info.uk,
    shareid: info.shareid,
  });
}

function getShare(surl) {
  if (!surl) return null;
  const live = liveShares.get(surl);
  if (live && Date.now() - Number(live.at || 0) < SHARE_TTL_MS) return live;
  const saved = ENV.get(`baidu_share_${surl}`);
  if (!saved) return null;
  liveShares.set(surl, {...saved, at: Date.now()});
  return liveShares.get(surl);
}

/**
 * 解析分享链接，提取shareId和密码
 * @param {string} url - 百度网盘分享链接
 * @returns {Object|null} 分享数据对象 {shareId, sharePwd}
 */
export function getShareData(url) {
  const m = /https?:\/\/pan\.baidu\.com\/s\/([A-Za-z0-9_-]+)(?:\?pwd=([A-Za-z0-9]+))?/i.exec(String(url || ''));
  return m ? {shareId: m[1], sharePwd: m[2] || ''} : null;
}

// 播放状态诊断：只记状态/域名/错误文案，不记 Cookie 和完整 URL
const debugState = globalThis.__catpawBaiduDebug || (globalThis.__catpawBaiduDebug = {lastPlay: null, history: []});
function recordBaiduPlay(status, extra = {}) {
  const row = {at: new Date().toISOString(), status, ...extra};
  debugState.lastPlay = row;
  debugState.history.unshift(row);
  if (debugState.history.length > 20) debugState.history.length = 20;
}
function hostOf(url) {
  try { return new URL(String(url)).host; } catch { return ''; }
}

/**
 * 百度网盘驱动类
 */
class BaiduDrive {
  constructor() {
    this.regex = /https?:\/\/pan\.baidu\.com\/s\/([A-Za-z0-9_-]+)(?:\?pwd=([A-Za-z0-9]+))?/i;
    this.type = ['M3U8_AUTO_4K', 'M3U8_AUTO_2K', 'M3U8_AUTO_1080', 'M3U8_AUTO_720', 'M3U8_AUTO_480'];
    this.api = API;
    this.link = '';
    this.pwd = '';
    this.surl = '';
    this.shorturl = '';
    this.uk = '';
    this.shareid = '';
    this.tempCookie = '';
    this.app_id = APP_ID;
    this.view_mode = 1;
    this.channel = CHANNEL;
  }

  get cookie() {
    return ENV.get('baidu_cookie') || '';
  }

  async getSurl(url) {
    this.link = String(url || '');
    const m = this.regex.exec(this.link);
    if (!m) throw new Error('不是有效的百度网盘分享链接');
    this.surl = m[1];
    this.shorturl = this.surl.replace(/^1/, '');
    this.pwd = m[2] || '';
  }

  /** 获取 sign（分享态 Cookie 必须带正确 BDCLND） */
  async getSign(cookie = this.tempCookie || this.cookie) {
    const url = `${this.api}/share/tplconfig?surl=${encodeURIComponent(this.surl)}`
      + `&fields=Espace_info,card_info,sign,timestamp&view_mode=${this.view_mode}`
      + `&channel=${this.channel}&web=1&app_id=${this.app_id}&t=${Date.now()}`;
    const r = await axios.get(url, {proxy: false, headers: apiHeaders(cookie), timeout: TIMEOUT_LONG});
    const sign = r.data?.data?.sign;
    if (!sign) throw new Error(`获取sign失败: ${JSON.stringify(r.data).slice(0, 200)}`);
    return sign;
  }

  /**
   * 验证提取码。纯函数：只返回 randsk，不再改全局 Cookie。
   * 由调用方用 withBDCLND 生成该分享专属 tempCookie。
   */
  async getRandsk(pwd, cookie = this.cookie) {
    if (!pwd) return '';
    const data = qs.stringify({pwd, vcode: '', vcode_str: ''});
    const url = `${this.api}/share/verify?surl=${encodeURIComponent(this.shorturl)}`
      + `&t=${Date.now() * 1000}`;
    const r = await axios.post(url, data, {
      proxy: false,
      headers: {
        'User-Agent': APP_UA,
        'Referer': this.link,
        'Accept': 'application/json, text/plain, */*',
        'Cookie': stripBDCLND(cookie),
      },
      timeout: TIMEOUT_LONG,
    });
    const j = r.data || {};
    if (Number(j.errno || 0) !== 0) throw new Error(j.show_msg || j.errmsg || '百度提取码校验失败');
    return j.randsk || '';
  }

  async fetchShareList(params, cookie) {
    const q = new URLSearchParams({
      web: '1',
      app_id: String(this.app_id),
      clienttype: '0',
      channel: this.channel,
      ...params,
    });
    const r = await axios.get(`${this.api}/share/list?${q.toString()}`, {
      proxy: false,
      headers: apiHeaders(cookie),
      timeout: TIMEOUT_LONG,
    });
    const d = r.data || {};
    if (Number(d.errno) !== 0) throw new Error(`百度网盘目录获取失败：errno=${d.errno}${d.errmsg ? ' ' + d.errmsg : ''}`);
    return d;
  }

  /** 分享根目录：分页拉全，最多 MAX_PAGES 页 */
  async getShareList() {
    const randsk = await this.getRandsk(this.pwd, this.cookie);
    this.tempCookie = withBDCLND(this.cookie, randsk);

    let root = null;
    for (let page = 1; page <= MAX_PAGES; page++) {
      const d = await this.fetchShareList({
        desc: '1',
        showempty: '0',
        page: String(page),
        num: String(PAGE_SIZE),
        order: 'time',
        shorturl: this.shorturl,
        root: '1',
        view_mode: String(this.view_mode),
      }, this.tempCookie);
      if (!root) root = {...d, list: []};
      root.uk = d.uk ?? root.uk;
      root.share_id = d.share_id ?? root.share_id;
      root.title = d.title ?? root.title;
      const arr = Array.isArray(d.list) ? d.list : [];
      root.list.push(...arr);
      if (arr.length < PAGE_SIZE) break;
    }
    if (!root) return null;

    this.uk = String(root.uk || '');
    this.shareid = String(root.share_id || '');

    const visited = new Set();
    const videos = [];
    const dirs = [];

    for (const it of root.list || []) {
      const name = String(it.server_filename || '');
      if (String(it.category) === '6' || Number(it.isdir) === 1) dirs.push(String(it.path || ''));
      if (String(it.category) === '1' || VIDEO_RE.test(name)) {
        videos.push({
          vod_name: name || String(it.path || '').split('/').pop(),
          vod_id: [String(it.path || '').replaceAll('#', '\0'), this.uk, this.shareid, it.fs_id || it.fsid, this.surl].join('*'),
          vod_size: Number(it.size || 0),
        });
      }
    }

    const groups = await Promise.all(dirs.filter(Boolean).map((path) =>
      this.getSharepath(path, 1, visited).catch(() => [])
    ));
    for (const g of groups) videos.push(...g);

    const file = {};
    file[root.title || '分享'] = videos;
    return file;
  }

  /** 子目录：用分享态 tempCookie，不再重复验证提取码 */
  async getSharepath(path, depth, visited) {
    if (!path || depth > MAX_DEPTH) return [];
    const key = `${this.uk}:${this.shareid}:${path}`;
    if (visited.has(key)) return [];
    visited.add(key);

    const videos = [];
    const dirs = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const d = await this.fetchShareList({
        is_from_web: 'true',
        uk: this.uk,
        shareid: this.shareid,
        order: 'other',
        desc: '1',
        showempty: '0',
        view_mode: String(this.view_mode),
        page: String(page),
        num: String(PAGE_SIZE),
        dir: path,
        t: String(Date.now() * 1000),
      }, this.tempCookie);
      const arr = Array.isArray(d.list) ? d.list : [];
      for (const it of arr) {
        const name = String(it.server_filename || '');
        if (String(it.category) === '6' || Number(it.isdir) === 1) dirs.push(String(it.path || ''));
        if (String(it.category) === '1' || VIDEO_RE.test(name)) {
          videos.push({
            vod_name: name || String(it.path || '').split('/').pop(),
            vod_id: [String(it.path || '').replaceAll('#', '\0'), this.uk, this.shareid, it.fs_id || it.fsid, this.surl].join('*'),
            vod_size: Number(it.size || 0),
          });
        }
      }
      if (arr.length < PAGE_SIZE) break;
    }

    const groups = await Promise.all(dirs.filter(Boolean).map((sub) =>
      this.getSharepath(sub, depth + 1, visited).catch(() => [])
    ));
    for (const g of groups) videos.push(...g);
    return videos;
  }

  sha1(message) {
    return CryptoJS.SHA1(message).toString(CryptoJS.enc.Hex);
  }

  /** 用 App 端接口取 uid，不再用浏览器 UA */
  async getUid(cookie = this.tempCookie) {
    const url = 'https://mbd.baidu.com/userx/v1/info/get?appname=baiduboxapp'
      + '&fields=%5B%22bg_image%22,%22member%22,%22uid%22,%22avatar%22,%22avatar_member%22%5D'
      + '&client&clientfrom&lang=zh-cn&tpl&ttt';
    const r = await axios.get(url, {
      proxy: false,
      headers: apiHeaders(cookie),
      timeout: TIMEOUT_LONG,
    });
    const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data || {});
    const m = /"uid"\s*:\s*"?(\d+)"?/.exec(text);
    if (!m) throw new Error(text.includes('BDUSS失效') ? '百度 Cookie 已失效，请重新配置' : '获取用户UID失败');
    return m[1];
  }

  /** Web 转码兜底线路 */
  async getShareUrl(path, uk, shareid, fsid, cookie = this.tempCookie) {
    const sign = await this.getSign(cookie);
    const t = Math.floor(Date.now() / 1000);
    return this.type.map((it) => ({
      name: it.replace('M3U8_AUTO_', ''),
      url: `${this.api}/share/streaming?channel=${this.channel}&uk=${uk}&fid=${fsid}`
        + `&sign=${sign}&timestamp=${t}&shareid=${shareid}&type=${it}`
        + `&vip=0&jsToken&isplayer=1&check_blue=1&adToken`,
    }));
  }

  /** 与牛二一致的 uid 签名 */
  signUid(uid, time, cookie) {
    const bduss = cookieValue(cookie, 'BDUSS');
    if (!bduss) throw new Error('百度 Cookie 缺少 BDUSS');
    return this.sha1(
      this.sha1(bduss) + uid + UID_SALT + time + DEVUID + DLNA_VERSION + DLNA_SECRET
    );
  }

  /** 把 dlink 的 302 提前解析掉，避免每个 Range 都多跳一次 */
  async resolveDlink(url, headers) {
    try {
      const r = await axios.get(url, {
        proxy: false,
        headers,
        maxRedirects: 0,
        timeout: TIMEOUT_LONG,
        validateStatus: (s) => s >= 200 && s < 400,
      });
      if (r.status >= 300 && r.status < 400 && r.headers?.location) return r.headers.location;
    } catch {}
    return url;
  }

  /** App / DLNA 无限速直链 */
  async getAppShareUrl(path, uk, shareid, fsid, cookie = this.tempCookie) {
    const sekey = cookieValue(cookie, 'BDCLND');
    if (!sekey) throw new Error('百度分享 sekey 为空，请重新打开详情页');
    const uid = await this.getUid(cookie);
    const time = String(Date.now());
    const rand = this.signUid(uid, time, cookie);

    const q = new URLSearchParams({
      shareid: String(shareid),
      uk: String(uk),
      fid: String(fsid),
      sekey,
      origin: 'dlna',
      devuid: DEVUID,
      clienttype: '1',
      channel: DLNA_CHANNEL,
      version: DLNA_VERSION,
      time,
      rand,
    });
    const r = await axios.get(`${this.api}/share/list?${q.toString()}`, {
      proxy: false,
      headers: dlnaHeaders(cookie),
      timeout: TIMEOUT_LONG,
      validateStatus: () => true,
    });
    const data = r.data || {};
    const errno = Number(data.errno ?? data.error_code ?? 0);
    if (errno !== 0) throw new Error(data.show_msg || data.errmsg || `百度原画直链获取失败 errno=${errno}`);
    const dlink = findUrl(data, true) || findUrl(data, false);
    if (!dlink) throw new Error('百度原画直链返回地址为空');
    return await this.resolveDlink(dlink, dlnaPlayerHeaders()) || dlink;
  }
}

const baiduDrive = new BaiduDrive();

/**
 * 获取文件详情（统一接口）
 */
export async function detail(shareUrl, req) {
  await initBaidu(req);
  await baiduDrive.getSurl(shareUrl);
  const shareData = await baiduDrive.getShareList();
  if (!shareData) return null;

  putShare(baiduDrive.surl, {
    surl: baiduDrive.surl,
    pwd: baiduDrive.pwd,
    link: baiduDrive.link,
    uk: baiduDrive.uk,
    shareid: baiduDrive.shareid,
    tempCookie: baiduDrive.tempCookie,
  });

  const panName = (await getPanName('baidu')) || '百度';
  // 模式后缀统一由 pan.js 生成（百度原画 / 百度原画(无限)），这里只给网盘名
  const froms = [];
  const urls = [];
  Object.keys(shareData).forEach((it) => {
    const data = videosHandle(panName, shareData[it]);
    if (data && data.from && data.url) {
      froms.push(data.from);
      urls.push(data.url);
    }
  });
  if (froms.length === 0) return null;
  return {from: froms.join('$$$'), url: urls.join('$$$')};
}

// 播放链接缓存：key = surl:fsid，改成有上限的 LRU，避免长跑无限涨
const baiduPlayUrlCache = new Map();
const PLAY_CACHE_MAX = 512;
const pendingAppLinks = new Map();

function playCacheGet(key) {
  const value = baiduPlayUrlCache.get(key);
  if (!value) return null;
  baiduPlayUrlCache.delete(key);
  baiduPlayUrlCache.set(key, value);
  return value;
}

function playCacheSet(key, value) {
  if (baiduPlayUrlCache.has(key)) baiduPlayUrlCache.delete(key);
  baiduPlayUrlCache.set(key, value);
  while (baiduPlayUrlCache.size > PLAY_CACHE_MAX) {
    baiduPlayUrlCache.delete(baiduPlayUrlCache.keys().next().value);
  }
}

function restoreShare(surl) {
  const info = getShare(surl) || ENV.get(`baidu_share_${surl}`);
  if (!info) return null;
  baiduDrive.surl = info.surl || surl;
  baiduDrive.pwd = info.pwd || '';
  baiduDrive.link = info.link || '';
  baiduDrive.uk = info.uk || '';
  baiduDrive.shareid = info.shareid || '';
  baiduDrive.shorturl = baiduDrive.surl ? baiduDrive.surl.replace(/^1/, '') : '';
  baiduDrive.tempCookie = info.tempCookie || '';
  return info;
}

async function ensureTempCookie(info, server) {
  if (baiduDrive.tempCookie) return baiduDrive.tempCookie;
  if (!info?.pwd) return baiduDrive.tempCookie;
  const cookie = await getCache(server || currentServer);
  const randsk = await baiduDrive.getRandsk(info.pwd, cookie);
  baiduDrive.tempCookie = withBDCLND(cookie, randsk);
  info.tempCookie = baiduDrive.tempCookie;
  liveShares.set(baiduDrive.surl, {...info, at: Date.now()});
  return baiduDrive.tempCookie;
}

/**
 * 获取播放链接（统一接口）
 */
export async function play(inReq, _outResp) {
  const ids = String(inReq.body?.id || '').split('*');
  await initBaidu(inReq);

  const surl = ids[4];
  const fsid = ids[3];
  if (!surl || !fsid) throw new Error('百度播放参数无效');

  const info = restoreShare(surl);
  if (!info) throw new Error('百度分享缓存已失效，请重新打开详情页');
  await ensureTempCookie(info, inReq.server);

  const proxyUrl = inReq.server.address().url + inReq.server.prefix + '/proxy/baidu';
  const fileId = `${ids[0]}*${ids[1]}*${ids[2]}*${ids[3]}`;
  const encodedFileId = encodeURIComponent(fileId);
  const cacheKey = `${surl}:${fsid}`;

  // 牛二式线路：原画和原画(无限)都走 App/DLNA 原画直链，只是线路名不同。
  // 之前「原画」走 Web 转码，速度远慢于牛二；Web 只作为直链失败后的兜底。
  const mode = playModeForFlag(String(inReq.body?.flag || ''), 'baidu');
  const tryAppDirect = async (status, label) => {
    try {
      let directTask = pendingAppLinks.get(cacheKey);
      if (!directTask) {
        directTask = baiduDrive.getAppShareUrl(ids[0], ids[1], ids[2], ids[3], baiduDrive.tempCookie);
        pendingAppLinks.set(cacheKey, directTask);
      }
      let directUrl;
      try {
        directUrl = await directTask;
      } finally {
        pendingAppLinks.delete(cacheKey);
      }
      const entry = {
        type: 'app',
        url: directUrl,
        fileId,
        headers: dlnaPlayerHeaders(),
      };
      entry.refresh = async () => {
        const fresh = await baiduDrive.getAppShareUrl(ids[0], ids[1], ids[2], ids[3], baiduDrive.tempCookie);
        entry.url = fresh;
        return fresh;
      };
      playCacheSet(cacheKey, entry);
      recordBaiduPlay(status, {surl, fsid, host: hostOf(directUrl), proxyMode: BAIDU_SMART ? 'smart' : 'legacy'});
      console.log(`[baidu] ${label}直链获取成功 surl=${surl} fsid=${fsid}`);
      return {
        parse: 0,
        url: [label, `${proxyUrl}/src/down/${surl}/${encodedFileId}/.bin`],
        header: {},
      };
    } catch (error) {
      recordBaiduPlay('fallback-web', {surl, fsid, status, error: String(error?.message || error)});
      console.warn(`[baidu] ${label}直链失败，降级 Web 流 surl=${surl} fsid=${fsid}: ${error?.message || error}`);
      return null;
    }
  };

  if (mode.infinite) {
    const direct = await tryAppDirect('infinite', '原画(无限)');
    if (direct) return direct;
  } else {
    const direct = await tryAppDirect('original', '原画');
    if (direct) return direct;
  }

  const urls = await baiduDrive.getShareUrl(ids[0], ids[1], ids[2], ids[3], baiduDrive.tempCookie);
  if (urls?.length) {
    const entry = {
      type: 'web',
      urls,
      fileId,
      headers: {'User-Agent': WEB_UA, Referer: 'https://pan.baidu.com/'},
    };
    entry.refresh = async () => {
      const fresh = await baiduDrive.getShareUrl(ids[0], ids[1], ids[2], ids[3], baiduDrive.tempCookie);
      entry.urls = fresh;
      return fresh[0]?.url || '';
    };
    playCacheSet(cacheKey, entry);
    recordBaiduPlay('web', {surl, fsid, qualities: urls.length, proxyMode: 'legacy'});
    const urlList = [];
    for (const item of urls) urlList.push(item.name, `${proxyUrl}/src/${item.name}/${surl}/${encodedFileId}/.bin`);
    return {parse: 0, url: urlList, header: {}};
  }
  throw new Error('获取播放链接失败');
}

/**
 * 代理请求处理
 */
export async function proxy(inReq, outResp) {
  const site = inReq.params.site;
  const shareId = inReq.params.shareId;
  const fileId = inReq.params.fileId;
  const flag = inReq.params.flag;

  if (site !== 'baidu') return outResp.status(400).send({error: 'Invalid site'});

  const fsid = String(fileId).split('*').pop();
  const cached = playCacheGet(`${shareId}:${fsid}`);
  if (!cached) return outResp.status(404).send({error: 'Play URL not found in cache'});

  let targetUrl;
  if (cached.type === 'app') {
    targetUrl = cached.url;
  } else if (cached.type === 'web') {
    const urlInfo = cached.urls.find((u) => u.name === flag);
    if (!urlInfo) return outResp.status(404).send({error: 'Quality not found'});
    targetUrl = urlInfo.url;
  } else {
    return outResp.status(500).send({error: 'Invalid cache type'});
  }

  if (flag === 'redirect') return outResp.redirect(targetUrl);
  const cacheKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(`${shareId}:${fileId}`)).toString();
  const opt = chunkOption('baidu', {
    timeout: TIMEOUT_NORMAL,
    refreshUrl: cached.refresh,
    retries: 2,
    retryDelay: 15,
  });

  // 只给 App/DLNA 原画直链走牛二同款 smart 代理；Web 转码地址仍用老 chunkStream
  if (cached.type === 'app' && BAIDU_SMART) {
    try {
      const smarted = await smartChunkStream(inReq, outResp, targetUrl, cacheKey, cached.headers, {
        ...opt,
        noRedirect: true,
      });
      if (smarted) return smarted;
      console.warn(`[baidu] smart 不支持该地址 Range，回退老分段代理 type=${cached.type}`);
    } catch (e) {
      console.warn(`[baidu] smart 代理不可用，回退老分段代理: ${e?.message || e}`);
    }
  }
  return chunkStream(inReq, outResp, targetUrl, cacheKey, cached.headers, opt);
}
