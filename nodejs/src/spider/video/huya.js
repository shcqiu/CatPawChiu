// 虎牙直播 —— 完整移植牛二猫源实现（2026-12-19「虎牙一起看」修复版）
//
// 播放链路（牛二 12-19 新包实证）：
//   1. 房间信息：mp.huya.com/cache.php 拿 CDN 列表 + 码率；失败抓房间页 stream: JSON 兜底
//   2. 票据：POST wup.huya.com 的 getCdnTokenInfoEx（WUP 二进制帧）拿 wsTime/fm/ctype/t
//   3. 播放签名：lPresenterUid 参与 wsSecret（t=103 带 uid/uuid，其余带 u），支持 sFlv / sHls
//   4. detail 下发 `huya://live?rid=&cdn=&rate=&format=` 的 AES 密文，play 时现场取票据签名（避免 URL 过期）
//
// 与牛二的唯一差异：牛二下线了虎牙弹幕（extra.nodanmu=true），本项目保留实时弹幕——
//   play 时附带 extra.liveDanmaku 订阅票据，客户端直连 wss://cdnws.api.huya.com/。
//
// 中转地址 / AES 密钥 / 弹幕开关可在 DB /jsConfig/huya 覆盖：
//   {"aesKey": "0123456789abcdef", "liveDanmaku": false}
// 旧版的 relay/relays 配置保留兼容但不再用于取流（牛二链路直接官方 WUP，无需中转）。

import axios from 'axios';
import { load } from 'cheerio';
import crypto from 'crypto';
import { TIMEOUT_NORMAL, TIMEOUT_FAST, TIMEOUT_SHORT, TIMEOUT_LONG } from '../../util/timeouts.js';

const KEY = 'huya';
const NAME = '虎牙';
const HOME = 'https://www.huya.com';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36';
const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1';
const WUP_URL = 'https://wup.huya.com';

// 顶级分类（牛二 B0r）
const TOP_CLASSES = [
  { type_id: '1', type_name: '网游竞技' },
  { type_id: '2', type_name: '单机热身' },
  { type_id: '8', type_name: '娱乐天地' },
  { type_id: '3', type_name: '手游休闲' },
];

// 二级分类（官方 gid），牛二 L0r。 gid=2135「一起看」即这次牛二修复项。
const SUB_TABLE = {
  '1': [
    ['英雄联盟', '1'], ['CS2', '862'], ['无畏契约', '5937'], ['lol云顶之弈', '5485'],
    ['穿越火线', '4'], ['炉石传说', '393'], ['逆战', '135'], ['DOTA2', '7'],
    ['地下城与勇士', '2'], ['魔兽争霸3', '4615'], ['坦克世界', '802'], ['网游竞技', '100023'],
    ['暴雪专区', '100043'], ['射击综合游戏', '100141'], ['棋牌休闲', '100301'], ['剑灵', '897'],
    ['魔兽世界', '8'], ['冒险岛', '2243'], ['传奇', '983'], ['桌游', '100305'],
    ['诛仙3', '1646'], ['QQ飞车', '9'], ['问道', '107'], ['NBA2KOL系列', '3959'],
  ],
  '2': [
    ['天天吃鸡', '2793'], ['主机游戏', '100032'], ['黑神话：悟空', '6111'], ['我的世界', '1732'],
    ['方舟', '1997'], ['逃离塔科夫', '3493'], ['单机热游', '100002'], ['互动点播', '5907'],
    ['永劫无间', '6219'], ['部落：上古', '1318'], ['恐怖游戏', '9453'], ['战地风云6', '4371'],
    ['怀旧游戏', '100125'], ['互动剧游', '6919'], ['Dread Hunger', '7601'], ['Among Us', '6163'],
    ['怪物猎人', '6479'], ['博德之门3', '6147'], ['Apex英雄', '5011'], ['FIFA足球', '1888'],
  ],
  '8': [
    ['户外', '2165'], ['星秀', '1663'], ['原创', '6861'], ['体育', '2356'],
    ['一起看', '2135'], ['交友', '4079'], ['二次元', '2633'], ['颜值', '2168'],
    ['娱乐', '100022'], ['一起玩', '6613'], ['吃喝玩乐', '100044'], ['互动组队', '5367'],
    ['虎牙文化', '4089'], ['音乐', '3793'], ['科技', '2408'], ['旅游', '6791'],
  ],
  '3': [
    ['王者荣耀', '2336'], ['无畏契约：源能行动', '62639'], ['三角洲行动', '9449'], ['和平精英', '3203'],
    ['金铲铲之战', '7185'], ['王者模拟战', '5699'], ['综合手游', '100029'], ['三国杀', '1669'],
    ['新游广场', '100052'], ['英雄联盟手游', '6203'], ['DNF手游', '4921'], ['逆水寒手游', '7725'],
    ['CF手游', '2413'], ['QQ飞车手游', '2928'], ['手游休闲', '100004'], ['原神', '5489'],
    ['崩坏：星穹铁道', '7349'], ['明日方舟', '4925'], ['绝区零', '7711'], ['COD手游', '4769'],
  ],
};

const CDN_NAMES = { AL: '阿里', TX: '腾讯', HS: '火山', QN: '七牛云', HY: '华为云' };

let AES_KEY = '0123456789abcdef';
let LIVE_DANMAKU = true;

// 实时弹幕票据（本项目保留）
const DANMU_WSS = 'wss://cdnws.api.huya.com/';
const DANMU_TTL = 60 * 1000;
const danmuCache = new Map();

// ---------------- 通用小工具 ----------------

function str(v, d = '') {
  return v === null || v === undefined || v === '' ? d : String(v);
}
function pageOf(v, d = 1) {
  const p = Number.parseInt(v, 10);
  return Number.isFinite(p) && p > 0 ? p : d;
}
function match1(text, re) {
  const m = String(text || '').match(re);
  return m ? m[1] : '';
}
function stripPrefix(id, prefix) {
  const s = String(id || '');
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}
function huyaHeaders() {
  return { 'User-Agent': UA, referer: 'https://www.huya.com/' };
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
const md5 = (s) => crypto.createHash('md5').update(String(s ?? ''), 'utf8').digest('hex');

async function getJson(url, headers = {}, timeout = TIMEOUT_NORMAL) {
  const res = await axios.get(url, { headers, responseType: 'json', timeout, validateStatus: () => true, proxy: false });
  return res.data || {};
}
async function getText(url, headers = {}, timeout = TIMEOUT_NORMAL) {
  const res = await axios.get(url, {
    headers, responseType: 'text', transformResponse: [(d) => d],
    timeout, validateStatus: () => true, proxy: false,
  });
  return String(res.data || '');
}

// ---------------- WUP 票据（牛二 P0r / eg0）----------------

// 构造 getCdnTokenInfoEx 的 WUP 二进制请求体
function wupFrame(streamName) {
  const t = (...g) => Buffer.concat(g.map((y) => Buffer.from(y)));
  const n = (g) => { const y = Buffer.alloc(4); y.writeUInt32BE(g); return y; };
  const o = (g, y) => {
    const A = Buffer.from(y);
    return A.length <= 255 ? t([g << 4 | 6, A.length], A) : t([g << 4 | 7], n(A.length), A);
  };
  const c = (g, y) => {
    const A = y.length;
    const _ = A <= 127 ? [0, A] : A <= 32767 ? [1, A >> 8, A & 255] : t([2], n(A));
    return t([g << 4 | 13, 0], _, y);
  };
  const u = t([10], o(0, ''), o(1, streamName), [44, 58, 12], o(1, ''), o(2, ''),
    o(3, 'pc_exe&7000000&official'), o(4, ''), [92], o(6, ''), o(7, ''), [11, 64, 66, 11]);
  const d = t([8, 0, 1], o(0, 'tReq'), c(1, u));
  const m = t([16, 3, 44, 60, 64, 1], o(5, 'liveui'), o(6, 'getCdnTokenInfoEx'), c(7, d), [140, 152, 12, 168, 12]);
  return t(n(m.length + 4), m);
}

// 从 WUP 响应里解析出 `wsSecret=...&wsTime=...&fm=...&ctype=...&t=...`
async function fetchWupTicket(streamName, signal) {
  const res = await axios.post(WUP_URL, wupFrame(streamName), {
    headers: { 'User-Agent': UA, 'Content-Type': false },
    responseType: 'arraybuffer', maxContentLength: 32768,
    timeout: TIMEOUT_LONG, proxy: false, signal, validateStatus: () => true,
  });
  const buf = Buffer.from(res.data || []);
  if (buf.length < 4 || buf.readUInt32BE(0) !== buf.length) throw new Error('虎牙取票响应长度无效');
  for (let o = buf.indexOf('wsSecret=', 4); o >= 0; o = buf.indexOf('wsSecret=', o + 1)) {
    let len = 0;
    if ((buf[o - 2] & 15) === 6) len = buf[o - 1];
    else if (o >= 5 && (buf[o - 5] & 15) === 7) len = buf.readUInt32BE(o - 4);
    if (len < 9 || len > 4096 || o + len > buf.length) continue;
    const s = buf.toString('ascii', o, o + len);
    if (s.includes('&wsTime=') && s.includes('&fm=')) return s;
  }
  throw new Error('虎牙取票响应没有 CDN 票据');
}

// ---------------- 官方房间信息（牛二 Khe）----------------

function cdns(info) {
  return Array.isArray(info?.stream?.baseSteamInfoList) ? info.stream.baseSteamInfoList : [];
}
function usableCdn(c, isHls) {
  const key = isHls ? 'sHls' : 'sFlv';
  return !!(c?.sCdnType && c[key + 'Url'] && c[key + 'UrlSuffix'] && c.sStreamName && Number(c.lPresenterUid) > 0);
}
function hasUsableCdn(info) {
  return !!(info?.liveData && cdns(info).some((c) => usableCdn(c, false) || usableCdn(c, true)));
}

async function fetchRoomInfo(rid, signal) {
  let roomId = String(rid || '');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(roomId)) return null;
  if (!/^\d+$/.test(roomId)) {
    const html = await getText(`${HOME}/${encodeURIComponent(roomId)}`, huyaHeaders(), TIMEOUT_SHORT);
    const canonical = str(html).match(/<link[^>]+canonical[^>]+href=["']([^"']+)/i)?.[1] || '';
    const found = canonical ? new URL(canonical, HOME).pathname.split('/').filter(Boolean).pop() : '';
    if (/^\d+$/.test(found || '')) roomId = found;
  }

  // 1) mp cache 接口（牛二用移动端 UA）
  let cacheData = null;
  try {
    const j = await getJson(
      `https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=${encodeURIComponent(roomId)}`,
      { 'User-Agent': MOBILE_UA }, TIMEOUT_SHORT
    );
    const d = j?.data || {};
    if (Number(j?.status) === 200 && ['ON', '1'].includes(str(d.realLiveStatus)) && hasUsableCdn(d)) cacheData = d;
  } catch (e) { /* 走 HTML 兜底 */ }

  // 2) 房间页 stream: JSON 兜底（含完整码率表 vMultiStreamInfo）
  let pageStream = null;
  let pageOffline = false;
  try {
    const html = await getText(`${HOME}/${encodeURIComponent(roomId)}`, huyaHeaders(), TIMEOUT_SHORT);
    const raw = html.match(/^\s*stream:\s*(\{[^\r\n]+\})\s*,?\s*$/m)?.[1];
    pageOffline = /\bliveStatus-off\b/.test(html);
    if (raw) pageStream = JSON.parse(raw);
  } catch (e) { /* cacheData 仍可用 */ }

  const first = pageStream?.data?.[0] || {};
  const live = first.gameLiveInfo;
  const rateArray = pageStream?.vMultiStreamInfo;

  if (live && pageOffline) return { liveData: live, offline: true };
  if (live && hasUsableCdn({ liveData: live, stream: { baseSteamInfoList: first.gameStreamInfoList } })) {
    const rate = { rateArray };
    return {
      liveData: live,
      stream: { baseSteamInfoList: first.gameStreamInfoList, flv: rate, hls: rate },
      offline: false,
    };
  }
  if (cacheData && hasUsableCdn(cacheData)) {
    const rate = { rateArray };
    cacheData.stream = { ...(cacheData.stream || {}), flv: rate, hls: rate };
    return { ...cacheData, offline: false };
  }
  throw new Error('虎牙暂时无法获取房间线路，请稍后重试');
}

// 码率表（牛二 Zh0）：iBitRate=0 用 bitRate 兜底，按码率从高到低
function rateRows(info, fmt) {
  const bit = Number(info?.liveData?.bitRate) || 0;
  const max = bit > 0 ? bit : Number.MAX_SAFE_INTEGER;
  const map = new Map();
  const arr = info?.stream?.[fmt]?.rateArray;
  for (const it of Array.isArray(arr) ? arr : []) {
    const rate = Number.parseInt(it?.iBitRate, 10);
    if (!Number.isFinite(rate) || rate < 0) continue;
    const key = rate || max;
    if (!rate || !map.has(key)) map.set(key, { rate, name: str(it?.sDisplayName) || (rate ? `${rate}K` : '原画') });
  }
  if (!map.size || bit > Math.max(...map.keys())) {
    const name = bit > 0 && bit % 1000 === 0 ? `原画 ${bit / 1000}M` : '原画';
    map.set(max, { rate: 0, name });
  }
  return [...map].sort(([a], [b]) => b - a).map(([, v]) => v);
}

function cdnName(code) {
  const k = str(code).toUpperCase();
  return CDN_NAMES[k] || str(code);
}

// 播放签名（牛二 Xh0）：lPresenterUid 参与 wsSecret
async function signUrl(cdn, isHls, rate, ticketCache, signal) {
  const key = isHls ? 'sHls' : 'sFlv';
  const stream = str(cdn.sStreamName).replaceAll('-imgplus', '');
  if (!ticketCache.has(stream)) ticketCache.set(stream, fetchWupTicket(stream, signal));
  const params = new URLSearchParams(await ticketCache.get(stream));
  const wsTime = params.get('wsTime');
  const fm = params.get('fm');
  if (!wsTime || !fm) throw new Error('虎牙播放票据缺少签名参数');
  const ctype = params.get('ctype') || 'huya_live';
  const t = params.get('t') || '100';
  const uid = BigInt(cdn.lPresenterUid);
  const low = uid & 0xffffffffn;
  const u = (uid - low) | (low << 8n & 0xffffffffn) | (low >> 24n);
  const now = Date.now();
  const seqid = String(BigInt(now) + uid);
  const fmPrefix = Buffer.from(decodeURIComponent(fm).replaceAll(' ', '+'), 'base64').toString('utf8').split('_')[0];
  const hash = md5([seqid, ctype, t].join('|'));
  const secret = md5([fmPrefix, t === '103' ? uid : u, stream, hash, wsTime].join('_'));
  const out = new URL(cdn[key + 'Url']);
  out.protocol = 'https:';
  out.pathname = out.pathname.replace(/\/+$/, '') + '/' + stream + '.' + cdn[key + 'UrlSuffix'];
  const q = { wsSecret: secret, wsTime, seqid, ctype, ver: '1', fm, fs: params.get('fs') || 'bgct', t, codec: '264' };
  if (t === '103') {
    q.uid = String(uid);
    q.uuid = String((BigInt(now) % 10000000000n) * 1000n % 4294967295n);
  } else {
    q.u = String(u);
  }
  if (rate && rate !== '0') q.ratio = rate;
  for (const [k, v] of Object.entries(q)) out.searchParams.set(k, v);
  return out.href;
}

// ---------------- 实时弹幕票据（本项目保留）----------------

async function huyaLiveDanmaku(rid) {
  const r = str(rid);
  if (!/^[1-9]\d{0,19}$/.test(r)) return null;
  const hit = danmuCache.get(r);
  if (hit && Date.now() - hit.at < DANMU_TTL) return hit.ticket;
  const data = await getJson(
    `https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=${encodeURIComponent(r)}`,
    { 'User-Agent': UA, referer: `https://www.huya.com/${r}` }, DANMU_TIMEOUT
  );
  const d = data?.data || {};
  const s = (d.stream?.baseSteamInfoList || [])[0] || {};
  const uid = str(d.profileInfo?.uid) || str(s.lPresenterUid);
  const channelId = str(s.lChannelId) || str(d.liveData?.lChannelId);
  const subChannelId = str(s.lSubChannelId) || str(d.liveData?.lSubChannelId) || '0';
  if (!/^[1-9]\d{0,19}$/.test(uid) || !/^[1-9]\d{0,19}$/.test(channelId)) return null;
  if (!/^\d{1,20}$/.test(subChannelId)) return null;
  const ticket = {
    version: 1, platform: 'huya',
    roomId: str(d.profileInfo?.profileRoom) || r,
    url: DANMU_WSS, uid, channelId, subChannelId,
    headers: { 'User-Agent': UA, Origin: 'https://www.huya.com', Referer: `https://www.huya.com/${r}` },
  };
  danmuCache.set(r, { at: Date.now(), ticket });
  return ticket;
}
const DANMU_TIMEOUT = 4000;

// ---------------- 分类与筛选 ----------------

function buildFilters() {
  const out = {};
  for (const [tid, pairs] of Object.entries(SUB_TABLE)) {
    out[tid] = [{ key: 'type', name: '筛选', value: pairs.map(([n, v]) => ({ n, v })) }];
  }
  return out;
}
function firstSubValue(tid) {
  const pairs = SUB_TABLE[tid];
  return pairs && pairs.length ? pairs[0][1] : '';
}

// ---------------- 列表 / 搜索 ----------------

async function roomList(gid, page) {
  const data = await getJson(
    `https://live.huya.com/liveHttpUI/getLiveList?iGid=${encodeURIComponent(gid)}&iPageNo=${page}&iPageSize=120`,
    huyaHeaders()
  );
  return (data?.vList || data?.data?.vList || [])
    .map((it) => {
      const rid = str(it.lProfileRoom);
      if (!rid) return null;
      return { vod_id: `${KEY}_${rid}`, vod_name: str(it.sIntroduction), vod_pic: str(it.sScreenshot), vod_remarks: str(it.sNick) };
    })
    .filter((v) => v && v.vod_id && v.vod_name);
}

async function roomSearch(wd) {
  const html = await getText(`https://www.huya.com/search?hsk=${encodeURIComponent(wd)}`, huyaHeaders(), TIMEOUT_FAST);
  const $ = load(html);
  const list = [];
  // 牛二 O0r：.game-live-item > a.title.new-clickstat
  $('.game-live-item > a.title.new-clickstat').each((_, el) => {
    const a = $(el);
    const rid = match1(a.attr('href'), /huya\.com\/(\d+)/);
    if (!rid) return;
    const img = a.next().find('img').first();
    const name = a.text().trim();
    if (!name) return;
    list.push({ vod_id: `${KEY}_${rid}`, vod_name: name, vod_pic: str(img.attr('src')), vod_remarks: '' });
  });
  // 兜底：旧结构 li.game-live-item
  if (!list.length) {
    $('li.game-live-item').each((_, el) => {
      const li = $(el);
      const href = li.find('a.video-info').attr('href') || li.find('a.title').attr('href') || '';
      const rid = match1(href, /huya\.com\/(\d+)/);
      if (!rid) return;
      const img = li.find('img.pic').first();
      const name = li.find('a.title').text().trim() || str(img.attr('alt')) || str(img.attr('title'));
      if (!name) return;
      list.push({ vod_id: `${KEY}_${rid}`, vod_name: name, vod_pic: str(img.attr('src')), vod_remarks: li.find('.nick').first().text().trim() });
    });
  }
  return list.filter((v) => v.vod_id && v.vod_name);
}

// ---------------- 详情 / 播放 id ----------------

// 牛二 Hh0：huya://live?rid=&cdn=&rate=&format= 再 AES 加密
function buildPlayId(rid, cdn, rate, format) {
  const url = 'huya://live?' + new URLSearchParams({
    rid: String(rid), cdn: String(cdn), rate: String(rate), format: String(format),
  });
  return aesEncrypt(url);
}

async function roomDetail(rid) {
  const info = await fetchRoomInfo(rid);
  if (!info) throw new Error('虎牙房间已下播或不存在');
  const live = info.liveData || {};
  const vod = {
    vod_id: `${KEY}_${rid}`,
    vod_name: str(live.introduction) || str(live.roomName) || str(live.nick) || `虎牙 ${rid}`,
    vod_pic: str(live.screenshot),
    vod_actor: str(live.nick),
    vod_content: `${HOME}/${rid}`,
    vod_remarks: str(live.gameFullName) || 'huya',
  };
  if (info.offline) {
    vod.vod_remarks = '已下播';
    vod.vod_content = '主播已下播，暂无直播线路。';
    return vod;
  }

  const froms = [];
  const lines = [];
  for (const fmt of ['flv', 'hls']) {
    const rows = rateRows(info, fmt);
    const seen = new Set();
    for (const c of cdns(info)) {
      if (!usableCdn(c, fmt === 'hls')) continue;
      const code = str(c.sCdnType).toUpperCase();
      if (seen.has(code)) continue;
      seen.add(code);
      froms.push(`${NAME}_${cdnName(code)}_${fmt}`);
      lines.push(rows.map((r) => `${r.name}$${buildPlayId(rid, code, r.rate, fmt)}`).join('#'));
    }
  }
  if (!froms.length) throw new Error('虎牙直播线路为空');
  vod.vod_play_from = froms.join('$$$');
  vod.vod_play_url = lines.join('$$$');
  return vod;
}

async function play(req) {
  const id = String(req?.body?.id || '').trim();
  if (!id) throw new Error('虎牙播放地址为空');
  const signal = req?.signal;

  let rid = '';
  let cdn = '';
  let rate = '';
  let format = '';
  if (/^\d{1,20}$/.test(id)) {
    rid = id; // 裸房间号快捷路径
  } else {
    let plain = '';
    try { plain = aesDecrypt(id); } catch (e) { plain = ''; }
    if (!plain) throw new Error('虎牙播放参数解密失败');
    if (plain.startsWith('huya://')) {
      const u = new URL(plain);
      rid = u.searchParams.get('rid') || '';
      cdn = u.searchParams.get('cdn') || '';
      rate = u.searchParams.get('rate') || '';
      format = u.searchParams.get('format') || '';
    } else {
      // 兼容旧缓存 OF|url|rid / HY|rid|cdn|rate / url|rid
      if (plain.startsWith('OF|')) {
        const parts = plain.slice(3).split('|');
        rid = parts[parts.length - 1] || '';
      } else if (plain.startsWith('HY|')) {
        const parts = plain.split('|');
        rid = parts[1] || '';
        cdn = parts[2] || '';
        rate = parts[3] || '0';
        format = parts[4] || 'flv';
      } else {
        const bar = plain.indexOf('|');
        rid = bar === -1 ? '' : plain.slice(bar + 1).trim();
      }
    }
  }
  if (!/^\d{1,20}$/.test(rid)) throw new Error('虎牙播放参数无效');

  const info = await fetchRoomInfo(rid, signal);
  if (!info || info.offline) throw new Error('虎牙房间已下播或不存在');

  const isHls = format === 'hls';
  const ticketCache = new Map();
  let url;
  let outFormat = isHls ? 'application/vnd.apple.mpegurl' : 'video/x-flv';

  if (cdn) {
    const item = cdns(info).find((c) => usableCdn(c, isHls) && c.sCdnType.toUpperCase() === cdn.toUpperCase());
    if (!item) throw new Error('虎牙直播线路不可用');
    url = await signUrl(item, isHls, rate, ticketCache, signal);
  } else {
    // 无 cdn：返回每条 CDN 一条直链（数组），第一条即最高档
    const highRate = String(rateRows(info, false)[0]?.rate ?? '0');
    const urls = [];
    const seen = new Set();
    for (const c of cdns(info)) {
      if (!usableCdn(c, false) || seen.has(c.sCdnType)) continue;
      seen.add(c.sCdnType);
      try { urls.push([cdnName(c.sCdnType), await signUrl(c, false, highRate, ticketCache, signal)]); }
      catch (e) { /* 单条 CDN 失败不影响其它 */ }
    }
    if (!urls.length) throw new Error('虎牙直播线路不可用');
    const extra = {};
    if (LIVE_DANMAKU) {
      try { const d = await huyaLiveDanmaku(rid); if (d) extra.liveDanmaku = d; } catch (e) { /* 忽略 */ }
    }
    return { parse: 0, url: urls, header: huyaHeaders(), format: 'video/x-flv', isLive: true, ...(extra.liveDanmaku ? { extra } : {}) };
  }

  const extra = {};
  if (LIVE_DANMAKU) {
    try { const d = await huyaLiveDanmaku(rid); if (d) extra.liveDanmaku = d; } catch (e) { /* 忽略 */ }
  }
  return {
    parse: 0, url, header: huyaHeaders(), format: outFormat, isLive: true,
    ...(extra.liveDanmaku ? { extra } : {}),
  };
}

// ---------------- 路由 ----------------

async function init() { return {}; }
async function home() { return { class: TOP_CLASSES, filters: buildFilters(), list: [] }; }

async function category(req) {
  const body = req?.body || {};
  const ext = body.extend || body.filters || {};
  const tid = String(body.id || body.tid || '1');
  const page = pageOf(body.page || body.pg);
  const gid = str(ext.type) || firstSubValue(tid) || tid;
  let list = [];
  try { list = await roomList(gid, page); }
  catch (e) { console.warn(NAME + ' 分类拉取失败: ' + ((e && e.message) || String(e))); }
  return { page, pagecount: Number.MAX_SAFE_INTEGER, limit: 120, total: Number.MAX_SAFE_INTEGER, list };
}

async function detail(req) {
  const body = req?.body || {};
  const ids = Array.isArray(body.id) ? body.id : [body.id];
  const list = [];
  for (const id of ids.filter(Boolean)) {
    try { list.push(await roomDetail(stripPrefix(String(id), `${KEY}_`))); }
    catch (e) { console.warn(NAME + ' 详情失败: ' + ((e && e.message) || String(e))); }
  }
  return { list };
}

async function search(req) {
  const body = req?.body || {};
  const wd = String(body.wd || body.key || '').trim();
  const page = pageOf(body.page || body.pg);
  if (!wd || page > 1) return { page, pagecount: 1, limit: 24, total: 0, list: [] };
  let list = [];
  try { list = await roomSearch(wd); }
  catch (e) { console.warn(NAME + ' 搜索失败: ' + ((e && e.message) || String(e))); }
  return { page, pagecount: 1, limit: 24, total: list.length, list };
}

async function test(req) {
  const started = Date.now();
  const errs = [];
  let probeRid = '';
  try {
    const data = await getJson(
      'https://live.huya.com/liveHttpUI/getLiveList?iGid=1&iPageNo=1&iPageSize=10', huyaHeaders(), TIMEOUT_FAST
    );
    const vl = data?.vList || data?.data?.vList || [];
    if (!vl.length) errs.push('官方列表为空');
    else probeRid = str(vl[0]?.lProfileRoom);
  } catch (e) { errs.push('官方列表: ' + ((e && e.message) || String(e))); }
  if (probeRid) {
    try {
      const info = await fetchRoomInfo(probeRid);
      const cdn = cdns(info).find((c) => usableCdn(c, false));
      if (!cdn) errs.push('官方 CDN 为空');
      else {
        const tk = await fetchWupTicket(cdn.sStreamName);
        try { signUrl(cdn, false, '0', new Map().set(cdn.sStreamName.replaceAll('-imgplus', ''), Promise.resolve(tk))); }
        catch (e) { errs.push('签名: ' + ((e && e.message) || String(e))); }
      }
    } catch (e) { errs.push('房间信息/WUP: ' + ((e && e.message) || String(e))); }
  }
  return { ok: errs.length === 0, ms: Date.now() - started, ...(errs.length ? { err: errs.join('; ') } : {}) };
}

/** 配置覆盖：DB /jsConfig/huya 里的 aesKey / liveDanmaku（relay/relays 保留兼容但不再使用） */
export function configure(cfg = {}) {
  if (cfg.aesKey) AES_KEY = String(cfg.aesKey);
  if (cfg.liveDanmaku === false) LIVE_DANMAKU = false;
  else if (cfg.liveDanmaku === true) LIVE_DANMAKU = true;
  danmuCache.clear();
}

export default {
  meta: { key: KEY, name: NAME, type: 3 },
  api: async (fastify) => {
    fastify.post('/init', init);
    fastify.post('/home', home);
    fastify.post('/category', category);
    fastify.post('/detail', detail);
    fastify.post('/play', play);
    fastify.post('/search', search);
    fastify.post('/test', test);
    fastify.get('/test', test);
  },
};
