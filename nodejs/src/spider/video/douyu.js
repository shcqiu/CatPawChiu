// 斗鱼直播
// 列表 / 搜索走官方接口；详情 / 播放优先直连官方接口并本地签名（免第三方中转），
// 官方链路失败时自动回退到旧的中转 + AES-128-ECB 方案。
// 播放地址由本机 /proxy/flv 边拉边转发：斗鱼签名直链是一次性的且 5 分钟过期
// （游客 expire=300），客户端直连会在断流/过期后被播放器自动切到下一档（低码率）；
// 走本机代理后，上游断开由服务端重新签名并续接，客户端看到的是一条不断流的流。
// 弹幕：/play 下发 extra.liveDanmaku 订阅票据，客户端直连 wss://danmuproxy.douyu.com:8506/
//
// 官方签名：GET getEncryption 取 key/rand_str/enc_time，MD5 迭代算 auth，
// POST getH5PlayV1/{rid} 拿 rtmp_url + rtmp_live。可选登录 cookie 从 DB /douyu.cookie 读，
// 在部分提供蓝光档的房间用来解锁原画；没有 cookie 也能拿游客档位。
//
// 中转地址、AES 密钥、弹幕开关可在 DB 的 /jsConfig/douyu 覆盖：
//   {"relay": "http://your-relay:3000", "relays": ["https://r1", "https://r2"],
//    "aesKey": "0123456789abcdef", "liveDanmaku": false}
// relays 支持多个地址，主中转失败会自动降级到下一个；relay 是旧版的单个地址写法，
// 两者都填时 relay 排在最前。没写就沿用真实可用的默认值。
//
// 注意：本文件给「猫源」静态站源用，导出的是 {meta, api}，
// 与上游 custom-spiders 里的 createSpider(name, config) 工厂函数形态不同。

import axios from 'axios';
import crypto from 'crypto';
import {Readable} from 'node:stream';
import {TIMEOUT_NORMAL, TIMEOUT_SHORT, TIMEOUT_LONG} from '../../util/timeouts.js';

const KEY = 'douyu';
const NAME = '斗鱼';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36';

// 顶级分类（官方 customClassId）
const TOP_IDS = ['4', '5', '6', '20'];
const TOP_NAMES = ['网页竞技', '单机游戏', '手游游戏', '娱乐'];

const DEFAULT_RELAY = 'http://dh.baicanuc.cn:3000';
const RETRY_LIMIT = 2; // 单个中转的重试次数（不含首次）
const RETRY_BACKOFF = [200, 400]; // 第 1/2 次重试前的等待毫秒

let RELAYS = [DEFAULT_RELAY];
let activeRelay = '';
let AES_KEY = '0123456789abcdef';
let LIVE_DANMAKU = true;

// 斗鱼弹幕服务器（客户端按 STT 协议自行握手：loginreq / joingroup / mrkl）
const DANMU_WSS = 'wss://danmuproxy.douyu.com:8506/';

let filtersCache = null;
let defaults = {};

// ---------------- 通用小工具 ----------------

function str(v, d = '') {
  return v === null || v === undefined || v === '' ? d : String(v);
}

function pageOf(v, d = 1) {
  const p = Number.parseInt(v, 10);
  return Number.isFinite(p) && p > 0 ? p : d;
}

function stripPrefix(id, prefix) {
  const s = String(id || '');
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}

function douyuHeaders() {
  return { 'User-Agent': UA, referer: 'https://www.douyu.com/' };
}

function relayBase() {
  return activeRelay || RELAYS[0] || DEFAULT_RELAY;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function aesEncrypt(plain, key = AES_KEY) {
  const c = crypto.createCipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
  return c.update(String(plain || ''), 'utf8', 'base64') + c.final('base64');
}

function aesDecrypt(cipher, key = AES_KEY) {
  const n = String(cipher || '').trim();
  if (!n) return '';
  const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
  return d.update(n, 'base64', 'utf8') + d.final('utf8');
}

// 中转返回的是「带引号 + 转义」的 base64 密文，先剥壳再解密
function aesDecryptLoose(text, key = AES_KEY) {
  let n = typeof text === 'string' ? text.trim() : String(text || '').trim();
  if (n.length >= 2 && n.startsWith('"') && n.endsWith('"')) n = n.slice(1, -1);
  n = n.replace(/\\\//g, '/').replace(/\\n/g, '').replace(/\\r/g, '').replace(/\\"/g, '"');
  return aesDecrypt(n, key);
}

async function getJson(url, headers = {}) {
  const res = await axios.get(url, { headers, responseType: 'json', timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false });
  return res.data || {};
}

// 从播放串里的完整中转 URL 提取 path+query，便于换 host 重试
function relayPathOf(url) {
  try {
    const u = new URL(String(url));
    return u.pathname + u.search;
  } catch (e) {
    return String(url || '');
  }
}

// 组装尝试顺序：播放串里嵌入的中转优先（与 detail 生成时一致），其余依次兜底
function relayOrder(embedded) {
  const out = [];
  try {
    const origin = new URL(String(embedded)).origin;
    if (/^https?:\/\//i.test(origin)) out.push(origin);
  } catch (e) {
    // 不是完整 URL，忽略
  }
  for (const r of RELAYS) if (!out.includes(r)) out.push(r);
  return out.length ? out : [DEFAULT_RELAY];
}

// 中转请求：多地址降级 + 单地址重试退避 + 区分错误类型。
// HTTP 4xx 视为该中转不提供此接口，不重试、直接换下一个；
// 5xx / 网络错误 / 空响应才在同地址重试，仍失败则换下一个。
async function relayGet(url) {
  const path = relayPathOf(url);
  const order = relayOrder(url);
  const deadline = Date.now() + TIMEOUT_LONG;
  let lastErr = null;

  for (const base of order) {
    for (let attempt = 0; attempt <= RETRY_LIMIT; attempt++) {
      if (Date.now() >= deadline) break;
      const timeout = Math.max(1000, Math.min(TIMEOUT_SHORT, deadline - Date.now()));
      try {
        const res = await axios.get(base + path, {
          headers: douyuHeaders(),
          responseType: 'text',
          transformResponse: [(d) => d],
          timeout,
          validateStatus: () => true,
          proxy: false,
        });
        if (res.status >= 400 && res.status < 500) {
          lastErr = new Error(`中转 HTTP ${res.status}`);
          break; // 换下一个中转，不在同地址重试
        }
        const text = String(res.data || '');
        if (text.trim()) {
          activeRelay = base;
          return text;
        }
        lastErr = new Error('中转返回空');
      } catch (e) {
        lastErr = e;
      }
      if (attempt < RETRY_LIMIT) await sleep(RETRY_BACKOFF[attempt] || 200);
    }
  }
  throw lastErr || new Error('斗鱼中转请求失败');
}

// ---------------- 官方接口直连 + 本地签名 ----------------

// 每个进程一个随机 did（与网页端/牛二包一致），避免固定 did 被风控或限流
const DOUYU_DID = crypto.randomUUID().replace(/-/g, '');
const ENCRYPTION_API = 'https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption';
const PLAY_API = 'https://www.douyu.com/lapi/live/getH5PlayV1/';

function md5(s) {
  return crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
}

// 从 server.db 读可选登录 cookie（配置中心 /douyu.cookie）
async function readDouyuCookie(server) {
  try {
    if (!server?.db) return '';
    const obj = await server.db.getObjectDefault('/douyu', {});
    return String(obj?.cookie || '').trim();
  } catch (e) {
    return '';
  }
}

function officialHeaders(cookie) {
  const h = { ...douyuHeaders() };
  if (cookie) h.Cookie = cookie;
  return h;
}

async function getEncryption(cookie) {
  const res = await axios.get(ENCRYPTION_API, {
    params: { did: DOUYU_DID },
    headers: officialHeaders(cookie),
    responseType: 'json',
    timeout: TIMEOUT_SHORT,
    validateStatus: () => true,
    proxy: false,
  });
  const d = res.data || {};
  if (d.error !== 0 || !d.data?.key || !d.data?.rand_str) throw new Error('斗鱼加密参数获取失败');
  return d.data;
}

function computeAuth(rid, ts, enc) {
  const suffix = enc.is_special === 1 ? '' : `${rid}${ts}`;
  let f = str(enc.rand_str);
  const times = Number(enc.enc_time) || 1;
  for (let i = 0; i < times; i++) f = md5(f + str(enc.key));
  return md5(f + str(enc.key) + suffix);
}

// 拿某一档码率的官方直链；rtmp_url + rtmp_live 拼成完整地址
// 码率排序：从高到低，第一条即最高档。
// 斗鱼 multirates 的 `rate` 是接口参数，不是码率高低；真实码率在 `bit`。
// 中转返回可能只有名字，所以先解析任意 xM / xMbps，再按真实码率与通用名称兜底。
// 只调整输出顺序，不改码率参数与播放串。
function rateScore(item) {
  const s = str(item?.name ?? item?.displayName ?? item?.sDisplayName);

  // 先按名字里的明确档位判断：原画 > 8M > 4M > 超清 > 高清 > 流畅。
  // 不能直接用接口的 bit，斗鱼同一档位不同时刻会返回 7900 / 20266 这种抖动值，
  // 排序会跟着乱跳；也不能先跑 K/M 正则，「4K超高清」的 "4K" 会被当成 4Kbps。
  // 「4K超高清」是 40M 的实验档，家宽/手机基本拉不动，固定放最后，
  // 免得客户端默认选中一个播不了的流后又自动往下切。
  if (/4k/i.test(s)) return 1;
  if (/原画/i.test(s)) return 20000;

  const mbps = s.match(/(\d+(?:\.\d+)?)\s*m(?:bps)?\b/i);
  if (mbps) {
    const n = Number(mbps[1]);
    if (Number.isFinite(n) && n > 0) return n * 1000;
  }
  const kbps = s.match(/(\d+(?:\.\d+)?)\s*k(?:bps)?\b/i);
  if (kbps) {
    const n = Number(kbps[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }

  const bit = Number(item?.bit ?? item?.bitrate ?? item?.iBitRate);
  if (Number.isFinite(bit) && bit > 0) return bit;

  if (/超清|1080p/i.test(s)) return 2000;
  if (/高清|720p|标清/i.test(s)) return 1000;
  if (/流畅|极速/i.test(s)) return 500;
  return 0;
}
function sortRates(list) {
  return (list || [])
    .map((r, i) => ({ r, i, w: rateScore(r) }))
    .sort((a, b) => (b.w - a.w) || (a.i - b.i))
    .map((x) => x.r);
}

// 档位名带上真实码率：「原画2K60」这种名字看不出要多少带宽，
// 用户选了才发现 20M 播不动，还以为是源坏了。名字里已有 8M/4M 这种就不重复加。
// 注意：斗鱼的 bit 字段不稳（同一档位不同时刻可能 7900 / 20266），
// 所以这里按名字推断固定估算值，不用 bit，避免标注忽高忽低。
function rateLabel(r) {
  const name = str(r.name);
  // 名字里已有明确码率（8M / 4M）就不重复加。
  // 只认 M 不认 K：「原画2K60」里的 2K 是分辨率，不是码率。
  if (/\d+(?:\.\d+)?\s*m(?:bps)?\b/i.test(name)) return name;
  if (/4k/i.test(name)) return `${name} (约40M)`;
  if (/原画/i.test(name)) return `${name} (约20M)`;
  if (/超清|1080/i.test(name)) return `${name} (约2M)`;
  if (/高清|720/i.test(name)) return `${name} (约1M)`;
  if (/流畅|标清/i.test(name)) return `${name} (约900K)`;
  return name;
}

async function requestOfficialStream(rid, rate, enc, cookie, cdn = '') {
  const ts = Math.floor(Date.now() / 1000);
  const body = new URLSearchParams({
    enc_data: str(enc.enc_data),
    tt: String(ts),
    did: DOUYU_DID,
    auth: computeAuth(rid, ts, enc),
    cdn: str(cdn),
    rate: String(rate),
    hevc: '0',
    fa: '0',
    ive: '0',
  });
  const res = await axios.post(PLAY_API + encodeURIComponent(rid), body.toString(), {
    headers: { ...officialHeaders(cookie), 'Content-Type': 'application/x-www-form-urlencoded' },
    responseType: 'json',
    timeout: TIMEOUT_SHORT,
    validateStatus: () => true,
    proxy: false,
  });
  const d = res.data || {};
  if (d.error !== 0 || !d.data?.rtmp_url || !d.data?.rtmp_live) throw new Error('斗鱼官方流地址获取失败');
  return `${d.data.rtmp_url}/${d.data.rtmp_live}`;
}

// 官方链路：拿房间信息 + 码率表，每档只存「码率参数」，播放时再签名换成新鲜地址。
// 之前是 detail 阶段就把每一档的直链都请求一遍并存进密文（快照），
// 直播流地址有过期时间，用户从打开详情到真正点播放往往超过有效期，
// 客户端一断流就自动 nextEpisode 切到下一档，表现出来就是「总是跳低码率」。
async function roomDetailOfficial(rid, cookie) {
  const enc = await getEncryption(cookie);

  // 一次请求同时拿到首档直链（用于探活/兜底）和 multirates 码率表
  const ts = Math.floor(Date.now() / 1000);
  const body = new URLSearchParams({
    enc_data: str(enc.enc_data), tt: String(ts), did: DOUYU_DID,
    auth: computeAuth(rid, ts, enc), cdn: '', rate: '0', hevc: '0', fa: '0', ive: '0',
  });
  const pr = await axios.post(PLAY_API + encodeURIComponent(rid), body.toString(), {
    headers: { ...officialHeaders(cookie), 'Content-Type': 'application/x-www-form-urlencoded' },
    responseType: 'json', timeout: TIMEOUT_SHORT, validateStatus: () => true, proxy: false,
  });
  const pd = pr.data || {};
  if (pd.error !== 0 || !pd.data?.rtmp_url || !pd.data?.rtmp_live) throw new Error('斗鱼官方流地址获取失败');

  let rates = [{ name: '原画', rate: '0', bit: pd.data?.bit || 0 }];
  const mr = pd.data?.multirates || [];
  if (mr.length) rates = sortRates(mr).map((r) => ({ name: str(r.name), rate: str(r.rate, '0'), bit: r.bit }));

  // 房间信息（可选，失败不影响播放）
  let info = {};
  try {
    const br = await axios.get(`https://www.douyu.com/betard/${encodeURIComponent(rid)}`, {
      headers: officialHeaders(cookie), responseType: 'json', timeout: TIMEOUT_SHORT,
      validateStatus: () => true, proxy: false,
    });
    const room = br.data?.room || {};
    info = { roomName: room.room_name, nickname: room.nickname, cate2Name: room.cate_name };
  } catch (e) { /* 房间信息可选 */ }

  const vod = {
    vod_id: `${KEY}_${rid}`,
    vod_name: str(info.roomName),
    vod_pic: '',
    vod_actor: str(info.nickname),
    vod_content: `https://www.douyu.com/${rid}`,
    vod_remarks: 'douyu',
  };

  // 每档密文只存「码率参数 + 房间号」，play 时用当前时刻重新签名换新鲜地址。
  // 档位名补一个固定估算码率（原画2K60 这种名字看不出要多少带宽），方便判断自家网速够不够。
  const eps = rates.map((r) => `${rateLabel(r)}$${aesEncrypt(`OF2|${r.rate}|${rid}`)}`);
  if (!eps.length) throw new Error('斗鱼官方无可用码率');

  vod.vod_play_from = '官方线路';
  vod.vod_play_url = eps.join('#');
  return vod;
}

// ---------------- 实时弹幕票据 ----------------

// 客户端只认「订阅票据」：roomId + wss 地址 + 握手头，协议细节在客户端实现
function buildLiveDanmaku(roomId) {
  const rid = str(roomId);
  if (!/^[1-9]\d{0,31}$/.test(rid)) return null;
  return {
    version: 1,
    platform: 'douyu',
    roomId: rid,
    url: DANMU_WSS,
    headers: {
      'User-Agent': UA,
      Origin: 'https://www.douyu.com',
      Referer: `https://www.douyu.com/${rid}`,
    },
  };
}

// 播放参数里带的是中转地址，房间号在 rid 查询参数上
function ridFromRelayUrl(u) {
  try {
    const q = new URL(u).searchParams;
    return str(q.get('rid')) || str(q.get('roomid')) || str(q.get('room_id'));
  } catch (e) {
    return '';
  }
}

// ---------------- 分类与筛选 ----------------

function classList() {
  return TOP_IDS.map((id, i) => ({ type_id: id, type_name: TOP_NAMES[i] }));
}

async function loadFilters() {
  if (filtersCache) return filtersCache;
  defaults = {};
  const out = {};
  await Promise.all(
    TOP_IDS.map(async (cid) => {
      const options = [];
      try {
        const data = await getJson(
          `https://www.douyu.com/japi/weblist/apinc/getC2List?customClassId=${cid}&offset=0&limit=200`,
          douyuHeaders()
        );
        for (const it of data?.data?.list || []) {
          const n = str(it.cname2);
          const v = str(it.cid2);
          if (!n || !v) continue;
          if (!defaults[cid]) defaults[cid] = v;
          options.push({ n, v });
        }
      } catch (e) {
        // 单个分类拿不到不影响其它分类
      }
      if (!options.length) {
        out[cid] = [];
        return;
      }
      // 斗鱼二级分类特别多（网页竞技 116 / 单机 193 / 手游 165），全部塞进
      // 同一个筛选组会让客户端挤在一行、显示不全。拆成两组、用不同 key
      // （type / type2）保证客户端按两个筛选行渲染；category 里两行任选其一
      // 都能参与筛选。
      const half = Math.ceil(options.length / 2);
      out[cid] = [
        { key: 'type', name: '', value: options.slice(0, half) },
        { key: 'type2', name: '', value: options.slice(half) },
      ];
    })
  );
  filtersCache = out;
  return out;
}

// ---------------- 列表 / 搜索 ----------------

async function roomList(cid, page) {
  const data = await getJson(
    `https://www.douyu.com/gapi/rkc/directory/mixList/2_${encodeURIComponent(cid)}/${page}`,
    douyuHeaders()
  );
  return (data?.data?.rl || [])
    .map((it) => {
      const rid = str(it.rid);
      if (!rid) return null;
      return {
        vod_id: `${KEY}_${rid}`,
        vod_name: str(it.rn),
        vod_pic: str(it.rs1),
        vod_remarks: str(it.nn),
      };
    })
    .filter((v) => v && v.vod_id && v.vod_name);
}

async function roomSearch(wd, page) {
  const data = await getJson(
    `https://www.douyu.com/japi/search/api/searchShow?page=${page}&pageSize=28&kw=${encodeURIComponent(wd)}`,
    douyuHeaders()
  );
  return (data?.data?.relateShow || [])
    .map((it) => {
      const rid = str(it.rid);
      if (!rid) return null;
      return {
        vod_id: `${KEY}_${rid}`,
        vod_name: str(it.roomName),
        vod_pic: str(it.roomSrc),
        vod_remarks: '',
      };
    })
    .filter((v) => v && v.vod_id && v.vod_name);
}

// ---------------- 详情 ----------------

async function roomDetail(rid, server) {
  // 优先官方直连（本地签名，免中转）；带 cookie 失败则去掉 cookie 重试；再失败回退旧中转
  const cookie = await readDouyuCookie(server);
  if (cookie) {
    try {
      return await roomDetailOfficial(rid, cookie);
    } catch (e) {
      console.warn(NAME + ' 带 Cookie 官方链路失败，改用游客态重试: ' + ((e && e.message) || String(e)));
    }
  }
  try {
    return await roomDetailOfficial(rid, '');
  } catch (e) {
    console.warn(NAME + ' 官方链路失败，回退中转: ' + ((e && e.message) || String(e)));
  }
  const raw = await relayGet(`${relayBase()}/getDouyuData?rid=${encodeURIComponent(rid)}`);
  const data = JSON.parse(aesDecryptLoose(raw));
  const info = data.roomInfo || {};

  const vod = {
    vod_id: `${KEY}_${rid}`,
    vod_name: str(info.roomName),
    vod_pic: str(info.roomSrc),
    vod_actor: str(info.nickname),
    vod_area: str(info.hn),
    vod_content: `https://www.douyu.com/${rid}`,
    vod_remarks: 'douyu',
    type_name: str(info.cate2Name),
  };

  // 每条 CDN 一条播放线路，线路内按码率从高到低排列，第一条即最高档
  const froms = [];
  const lines = [];
  const sortedRates = sortRates(data.multirates || []);
  (data.cdnsWithName || []).forEach((cdn, i) => {
    froms.push(`线路_${String(i + 1).padStart(2, '0')}`);
    const eps = [];
    for (const r of sortedRates) {
      const rate = str(r.rate, '-1') || '-1';
      const target =
        `${relayBase()}/getDouyuData?rid=${encodeURIComponent(rid)}` +
        `&rate=${encodeURIComponent(rate)}&cdn=${encodeURIComponent(str(cdn.cdn))}`;
      eps.push(`${str(r.name)}$${aesEncrypt(target)}`);
    }
    lines.push(eps.join('#'));
  });

  vod.vod_play_from = froms.join('$$$');
  vod.vod_play_url = lines.join('$$$');
  return vod;
}

// ---------------- 路由 ----------------

async function init() {
  return {};
}

async function home() {
  return { class: classList(), filters: await loadFilters(), list: [] };
}

async function category(req) {
  const body = req?.body || {};
  const ext = body.extend || body.filters || {};
  const cid = String(body.id || body.tid || '4');
  const page = pageOf(body.page || body.pg);

  await loadFilters();
  // 双排两行：第一行 type，第二行 type2，任选其一都生效
  const cid2 = str(ext.type) || str(ext.type2) || defaults[cid] || cid;
  const list = await roomList(cid2, page);

  return {
    page,
    pagecount: Number.MAX_SAFE_INTEGER,
    limit: 120,
    total: Number.MAX_SAFE_INTEGER,
    list,
  };
}

async function detail(req) {
  const body = req?.body || {};
  const ids = Array.isArray(body.id) ? body.id : [body.id];
  const list = [];
  for (const id of ids.filter(Boolean)) {
    list.push(await roomDetail(stripPrefix(id, `${KEY}_`), req?.server));
  }
  return { list };
}

// 官方直链不复用缓存：斗鱼签名地址一次性（同一条地址第二次连接很快被掐断），
// 缓存旧地址会让客户端重连时直接断流，进而被播放器自动切到下一档低码率。
async function freshOfficialStream(rid, rate, cookie, cdn = '') {
  // 带 cookie 优先（能拿高码率），cookie 失效再退回游客态
  const attempts = cookie ? [cookie, ''] : [''];
  let lastErr = null;
  for (const c of attempts) {
    try {
      const enc = await getEncryption(c);
      return await requestOfficialStream(rid, rate, enc, c, cdn);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error('斗鱼官方流地址获取失败');
}

// ---------------- 直播流本机代理（参考牛二包：服务端续签 + 续传，客户端不再切档） ----------------

const FLV_MAX_RETRY = 4; // 连续重连失败上限（拿到数据后计数清零）
const FLV_RETRY_BASE = 400; // 重连退避基数（毫秒）

function flvProxyUrl(req, params) {
  const headers = req?.headers || {};
  const rawHost = String(headers['x-forwarded-host'] || headers.host || '').split(',')[0].trim();
  const proto = String(headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  let origin = '';
  if (rawHost) {
    const host = rawHost.replace(/^(0\.0\.0\.0|\[::\])(?=:|$)/, '127.0.0.1');
    origin = `${proto}://${host}`;
  } else {
    try { origin = req?.server?.address?.().url || ''; } catch (e) { origin = ''; }
  }
  if (!origin) return '';
  const prefix = String(req?.server?.prefix || `/spider/${KEY}/3`).replace(/\/+$/, '');
  return `${origin.replace(/\/+$/, '')}${prefix}/proxy/flv?${new URLSearchParams(params).toString()}`;
}

function relayOriginAllowed(url) {
  try {
    const origin = new URL(url).origin;
    return relayOrder('').some((r) => {
      try { return new URL(r).origin === origin; } catch (e) { return false; }
    });
  } catch (e) {
    return false;
  }
}

// 拉取上游 FLV 流（每次调用都用新签名/新中转结果，不复用旧地址）
async function openFlvStream(url, signal) {
  const res = await axios.get(url, {
    responseType: 'stream',
    timeout: TIMEOUT_NORMAL,
    signal,
    headers: {'Accept-Encoding': 'identity'},
    validateStatus: () => true,
    proxy: false,
  });
  if (res.status !== 200) {
    try { res.data?.destroy?.(); } catch (e) { /* 忽略 */ }
    throw new Error(`斗鱼媒体 HTTP ${res.status}`);
  }
  return res;
}

// 把上游 FLV 流接到客户端：上游断开/过期时用 open() 重新拿地址续接；
// 重连后的新流会再带一个 13 字节 FLV 头，跳过它避免污染已开始的流。
export async function* pumpFlvStream(firstRes, open, signal) {
  let res = firstRes;
  let reconnected = false;
  let failures = 0;
  while (!signal.aborted) {
    if (!res) {
      try {
        res = await open(signal);
        reconnected = true;
      } catch (e) {
        failures++;
        if (failures > FLV_MAX_RETRY) throw e;
        await sleep(FLV_RETRY_BASE * failures);
        continue;
      }
    }
    try {
      let pending = null;
      let skipHeader = reconnected;
      for await (let chunk of res.data) {
        if (signal.aborted) return;
        if (skipHeader) {
          pending = pending ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
          if (pending.length < 13) continue;
          const isFlv = pending.subarray(0, 3).toString('ascii') === 'FLV';
          chunk = pending.subarray(isFlv ? 13 : 0);
          pending = null;
          skipHeader = false;
          if (!chunk.length) continue;
        }
        failures = 0;
        yield chunk;
      }
      throw new Error('斗鱼直播流已结束');
    } catch (e) {
      if (signal.aborted) return;
      try { res?.data?.destroy?.(); } catch (err) { /* 忽略 */ }
      res = null;
      failures++;
      if (failures > FLV_MAX_RETRY) throw e;
      await sleep(FLV_RETRY_BASE * failures);
    }
  }
}

async function flvProxy(req, reply) {
  const q = req?.query || {};
  const rid = str(q.rid);
  const rate = str(q.rate, '-1') || '-1';
  const cdn = str(q.cdn);
  const rl = str(q.rl);
  let open = null;

  if (/^[0-9]{1,20}$/.test(rid) && /^-?[0-9]{1,9}$/.test(rate) && /^[A-Za-z0-9_-]{0,40}$/.test(cdn)) {
    open = async (signal) => {
      const cookie = await readDouyuCookie(req?.server);
      const url = await freshOfficialStream(rid, rate, cookie, cdn);
      return openFlvStream(url, signal);
    };
  } else if (rl) {
    let relayUrl = '';
    try { relayUrl = aesDecrypt(rl); } catch (e) { relayUrl = ''; }
    if (!/^https?:\/\//i.test(relayUrl) || !relayOriginAllowed(relayUrl)) return reply.code(400).send();
    open = async (signal) => {
      const raw = await relayGet(relayUrl);
      const data = JSON.parse(aesDecryptLoose(raw));
      const url = str(data.url);
      if (!/^https?:\/\//i.test(url)) throw new Error('斗鱼播放地址为空');
      return openFlvStream(url, signal);
    };
  } else {
    return reply.code(400).send();
  }

  const ac = new AbortController();
  const onClose = () => ac.abort();
  reply.raw.on('close', onClose);
  req.raw?.on?.('aborted', onClose);

  let first = null;
  try {
    first = await open(ac.signal);
  } catch (e) {
    reply.raw.off('close', onClose);
    req.raw?.off?.('aborted', onClose);
    return reply.code(502).type('text/plain; charset=utf-8').send('斗鱼直播流获取失败');
  }
  reply
    .header('Content-Type', 'video/x-flv')
    .header('Cache-Control', 'no-store')
    .header('Accept-Ranges', 'none');
  return reply.send(Readable.from(pumpFlvStream(first, open, ac.signal)));
}

async function play(req) {
  const id = String(req?.body?.id || '').trim();
  if (!id) throw new Error('斗鱼播放参数为空');

  // ① 密文解出播放参数
  let payload = '';
  try {
    payload = aesDecryptLoose(`"${id}"`);
  } catch (e) {
    payload = '';
  }
  if (!payload) throw new Error('斗鱼播放参数解密失败');

  let url = '';
  let rid = '';
  if (payload.startsWith('OF2|')) {
    // 新格式：OF2|码率参数|房间号 —— 播放时重新签名，拿当下有效的新地址。
    // 不直接把直链给客户端：斗鱼直链一次性且会过期，断流后客户端会自动切下一档。
    // 改为下发本机 /proxy/flv，服务端每次重连都重新签名并续接。
    const parts = payload.split('|');
    const rate = str(parts[1], '0');
    rid = str(parts[2]);
    if (!rid) throw new Error('斗鱼播放参数缺少房间号');
    url = flvProxyUrl(req, {rid, rate});
    if (!url) {
      const cookie = await readDouyuCookie(req?.server);
      url = await freshOfficialStream(rid, rate, cookie);
    }
  } else if (payload.startsWith('OF|')) {
    // 旧格式兼容：OF|流地址|房间号
    const parts = payload.slice(3).split('|');
    url = parts.slice(0, -1).join('|');
    rid = parts[parts.length - 1] || '';
  } else {
    // 旧格式：中转接口 URL，保留兼容；同样走本机代理以便断流后续签
    if (!/^https?:\/\//i.test(payload)) throw new Error('斗鱼播放参数异常');
    rid = ridFromRelayUrl(payload);
    url = flvProxyUrl(req, {rl: aesEncrypt(payload)});
    if (!url) {
      const raw = await relayGet(payload);
      const data = JSON.parse(aesDecryptLoose(raw));
      url = str(data.url);
    }
  }
  if (!/^https?:\/\//i.test(url)) throw new Error('斗鱼播放地址为空');

  // 附带实时弹幕订阅票据（失败不影响播放）
  const extra = { nodanmu: true };
  if (LIVE_DANMAKU && rid) {
    try {
      const danmu = buildLiveDanmaku(rid);
      if (danmu) extra.liveDanmaku = danmu;
    } catch (e) {
      // 忽略：无票据时客户端仅不显示直播弹幕
    }
  }

  return { parse: 0, url, format: 'video/x-flv', header: douyuHeaders(), isLive: true, extra };
}

async function search(req) {
  const body = req?.body || {};
  const wd = String(body.wd || body.key || '').trim();
  const page = pageOf(body.page || body.pg);
  if (!wd) return { page: 1, pagecount: 1, limit: 28, total: 0, list: [] };

  const list = await roomSearch(wd, page);
  return {
    page,
    pagecount: Number.MAX_SAFE_INTEGER,
    limit: 28,
    total: Number.MAX_SAFE_INTEGER,
    list,
  };
}

// 轻量探活：官方列表 + 官方签名链路（主），中转仅作附加信息不影响 ok
async function test(req) {
  const started = Date.now();
  const errs = [];
  let probe = '';
  try {
    const data = await getJson(
      'https://www.douyu.com/gapi/rkc/directory/mixList/2_4/1',
      douyuHeaders()
    );
    const rl = data?.data?.rl || [];
    if (!rl.length) errs.push('官方列表为空');
    else probe = str(rl[0]?.rid);
  } catch (e) {
    errs.push('官方列表: ' + ((e && e.message) || String(e)));
  }
  if (probe) {
    try {
      const cookie = await readDouyuCookie(req?.server);
      const enc = await getEncryption(cookie);
      const u = await requestOfficialStream(probe, 0, enc, cookie);
      if (!/^https?:\/\//i.test(u)) errs.push('官方流地址异常');
    } catch (e) {
      errs.push('官方签名: ' + ((e && e.message) || String(e)));
    }
  }
  return {
    ok: errs.length === 0,
    ms: Date.now() - started,
    ...(errs.length ? { err: errs.join('; ') } : {}),
  };
}

/** 配置覆盖：DB /jsConfig/douyu 里的 relay / relays / aesKey / liveDanmaku */
export function configure(cfg = {}) {
  const relays = [];
  if (Array.isArray(cfg.relays)) {
    for (const x of cfg.relays) {
      const s = String(x || '').trim().replace(/\/+$/, '');
      if (/^https?:\/\//i.test(s) && !relays.includes(s)) relays.push(s);
    }
  }
  if (cfg.relay) {
    const s = String(cfg.relay).trim().replace(/\/+$/, '');
    if (/^https?:\/\//i.test(s) && !relays.includes(s)) relays.unshift(s);
  }
  if (relays.length) {
    RELAYS = relays;
    activeRelay = '';
  }
  if (cfg.aesKey) AES_KEY = String(cfg.aesKey);
  if (cfg.liveDanmaku === false) LIVE_DANMAKU = false;
  filtersCache = null;
}

export default {
  meta: {
    key: KEY,
    name: NAME,
    type: 3,
  },
  api: async (fastify) => {
    fastify.post('/init', init);
    fastify.post('/home', home);
    fastify.post('/category', category);
    fastify.post('/detail', detail);
    fastify.post('/play', play);
    fastify.get('/proxy/flv', flvProxy);
    fastify.post('/search', search);
    fastify.post('/test', test);
    fastify.get('/test', test);
  },
};
