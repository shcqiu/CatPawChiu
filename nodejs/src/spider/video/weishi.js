// 卫视直播（华视界网页电视）
// 来源：第三方导航页 https://526900.pages.dev/p/LCu6S1wg ，真站 huashijie.tv（MACCMS 直播模板）。
//
// 链路（2026-12-22 实测）：
//   /home     GET /api.php/live/get_category + get_list?cate_id=8  →  央视(18) / 卫视(33) 两类
//   /category GET /api.php/live/get_list?cate_id=8                →  按 id 段过滤（381-398 央视 / 399-431 卫视）
//   /detail   GET /api.php/live/get_detail?live_id=NNN            →  info.live_url_list[0].url
//   /play     GET live_resolve.php?src=<b64> 取 302 Location       →  腾讯 CDN m3u8 直链（parse:0 下发）
//
// 关键：live_url_list[0].url 是 `https://huashijie.tv/live_resolve.php?src=<base64>`，
// 它 302 跳转到 `https://live-dtocnc-cdn.ysp.cctv.cn/<长串>/2024078203.m3u8?...&revoi=<签名>`。
// 只有跟到 CDN 直链，m3u8 里的相对 ts（自带签名 query）才能正确播放；且签名有时效，
// 每次 /play 都现场取一次 302，不缓存。API 无台标图，封面统一用用户提供的默认照片
// （util/poster-asset.js 内嵌，经本源 /poster.jpg 下发），不再留空。
//
// 导出 {meta, api}，给「猫源」静态站源用。仅下发 web_playable=1 的 cate_id=8 频道。

import axios from 'axios';
import {defaultPosterHandler, defaultPosterUrl} from '../../util/poster-asset.js';

const KEY = 'weishi';
const NAME = '卫视';
const SITE = 'https://huashijie.tv';
const API = `${SITE}/api.php/live`;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const REFERER = `${SITE}/`;

// cate_id=8 是站点唯一 web_playable=1 的分类（中国），其余分类站点自身强制 APP 观看
const CATE_ID = 8;
// 央视/卫视按 live_id 段划分（导航页：381-398 央视，399-431 卫视）
const CCTV_MAX = 398;
const WS_MIN = 399;
const WS_MAX = 431;
const ID_MIN = 381;

const LIST_TTL = 10 * 60 * 1000;
const CATEGORY_TTL = 30 * 60 * 1000;

let listCache = {at: 0, data: null};
let categoryCache = {at: 0, data: null};

// 导航页用的中文频道名（CCTV1 → 1綜合…），保留 API 原名做兜底
const CCTV_NAMES = {
  381: '1綜合', 382: '2財經', 383: '3綜藝', 384: '4中文國際', 385: '5體育',
  386: '5+體育賽事', 387: '6電影', 388: '7國防軍事', 389: '8連續劇', 390: '9紀錄',
  391: '10科教', 392: '11戲曲', 393: '12社會與法', 394: '13新聞', 395: '14少兒',
  396: '15音樂', 397: '16奧林匹克', 398: '17農業農村',
};

const CLASSES = [
  {type_id: 'cctv', type_name: '央視'},
  {type_id: 'ws', type_name: '衛視'},
];

function httpGet(url, opts = {}) {
  return axios.get(url, {
    timeout: 20000,
    proxy: false,
    ...opts,
    headers: {
      'User-Agent': UA,
      Referer: REFERER,
      Accept: 'application/json, text/plain, */*',
      ...(opts.headers || {}),
    },
  });
}

function pageOf(body) {
  const n = Number(body?.page ?? body?.pg);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

function cleanText(value) {
  return String(value ?? '').replace(/<[^>]*>/g, '').trim();
}

// 站点 API 无台标图，统一用用户提供的默认封面（util/poster-asset.js 内嵌照片）
const POSTER_PATH = '/poster.jpg';
function posterOf(req) {
  return defaultPosterUrl(req, POSTER_PATH) || 'poster.jpg';
}
function withPoster(item, req) {
  const {group, ...rest} = item;
  return {...rest, vod_pic: posterOf(req)};
}

/** 频道 -> 列表条目 */
function mapChannel(item) {
  const id = Number(item?.live_id);
  if (!Number.isSafeInteger(id) || id < ID_MIN || id > WS_MAX) return null;
  const group = id <= CCTV_MAX ? 'cctv' : 'ws';
  const name = cleanText(item.live_name) || (group === 'cctv' ? CCTV_NAMES[id] : `卫视${id}`) || `频道${id}`;
  return {
    vod_id: String(id),
    vod_name: group === 'cctv' ? (CCTV_NAMES[id] || name) : name,
    vod_pic: cleanText(item.live_pic),
    vod_remarks: group === 'cctv' ? '央視' : '衛視',
    vod_actor: group === 'cctv' ? '中国中央电视台' : '衛視',
    type_name: group === 'cctv' ? '央視' : '衛視',
    // 供 category/detail 判断分组，避免重复请求
    group,
  };
}

/** 拿全部分类（缓存） */
async function getCategories() {
  if (categoryCache.data && Date.now() - categoryCache.at < CATEGORY_TTL) return categoryCache.data;
  const {data} = await httpGet(`${API}/get_category`);
  const list = Array.isArray(data?.list) ? data.list : [];
  // 只保留网页可看的分类；站点当前只有 cate_id=8
  const usable = list.filter((c) => Number(c?.web_playable) === 1).map((c) => String(c.cate_id));
  const out = usable.length ? usable : [String(CATE_ID)];
  categoryCache = {at: Date.now(), data: out};
  return out;
}

/** 拿 cate_id=8 全部频道（缓存） */
async function getChannels() {
  if (listCache.data && Date.now() - listCache.at < LIST_TTL) return listCache.data;
  const {data} = await httpGet(`${API}/get_list`, {
    params: {cate_id: CATE_ID, limit: 200, offset: 0, orderby: 'sort'},
  });
  const list = Array.isArray(data?.list) ? data.list : [];
  const channels = list.map(mapChannel).filter(Boolean);
  listCache = {at: Date.now(), data: channels};
  return channels;
}

async function home(req) {
  try {
    await getCategories();
    const channels = await getChannels();
    const cctv = channels.filter((c) => c.group === 'cctv').length;
    const ws = channels.filter((c) => c.group === 'ws').length;
    return {
      class: CLASSES.map((c) => ({...c})),
      filters: Object.fromEntries(CLASSES.map((c) => [c.type_id, []])),
      list: channels.slice(0, 20).map((c) => withPoster(c, req)),
      total: cctv + ws,
    };
  } catch (e) {
    return {class: CLASSES.map((c) => ({...c})), filters: {}, list: [], message: e?.message || '频道列表获取失败'};
  }
}

async function category(req) {
  const body = req?.body || {};
  const page = pageOf(body);
  const id = String(body.id ?? body.tid ?? '').trim();
  if (id !== 'cctv' && id !== 'ws') {
    return {page, pagecount: page, limit: 20, total: 0, list: []};
  }
  try {
    const channels = await getChannels();
    const list = channels.filter((c) => c.group === id).map((c) => withPoster(c, req));
    return {page, pagecount: page, limit: 20, total: list.length, list};
  } catch (e) {
    return {page, pagecount: page, limit: 20, total: 0, list: [], message: e?.message || '频道获取失败'};
  }
}

async function search(req) {
  const body = req?.body || {};
  const page = pageOf(body);
  const wd = cleanText(body.wd || '').toLowerCase();
  if (!wd) return {page, pagecount: page, limit: 20, total: 0, list: []};
  try {
    const channels = await getChannels();
    const list = channels
      .filter((c) => c.vod_name.toLowerCase().includes(wd) || String(c.vod_id) === wd)
      .map((c) => withPoster(c, req));
    return {page, pagecount: page, limit: 20, total: list.length, list};
  } catch (e) {
    return {page, pagecount: page, limit: 20, total: 0, list: [], message: e?.message || '搜索失败'};
  }
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw])
    .map((x) => String(x ?? '').trim())
    .filter((x) => /^\d+$/.test(x));
  const list = await Promise.all(
    ids.map(async (id) => {
      try {
        const {data} = await httpGet(`${API}/get_detail`, {params: {live_id: id}});
        const info = data?.info;
        if (Number(data?.code) !== 1 || !info) return null;
        const group = Number(id) <= CCTV_MAX ? 'cctv' : 'ws';
        const url = info.live_url_list?.[0]?.url || '';
        return {
          vod_id: String(info.live_id ?? id),
          vod_name: group === 'cctv' ? (CCTV_NAMES[id] || info.live_name || '央視') : (info.live_name || '衛視'),
          vod_pic: posterOf(req),
          vod_remarks: info.live_status === 1 ? (group === 'cctv' ? '央視直播' : '衛視直播') : '未开播',
          vod_actor: group === 'cctv' ? '中国中央电视台' : '衛視',
          vod_director: '华视界',
          type_name: group === 'cctv' ? '央視' : '衛視',
          vod_content: `${info.live_name || ''} 直播`.trim(),
          vod_play_from: 'HD',
          vod_play_url: url ? `HD$${id}` : '',
        };
      } catch {
        return null;
      }
    })
  );
  return {list: list.filter(Boolean)};
}

/** 把 live_resolve.php?src= 换成腾讯 CDN 的真实 m3u8 直链（不缓存，签名有时效） */
async function resolveLiveUrl(resolveUrl) {
  const {data, headers} = await httpGet(resolveUrl, {
    maxRedirects: 0,
    validateStatus: (s) => s === 200 || s === 301 || s === 302 || s === 303 || s === 307 || s === 308,
  });
  const location = headers?.location || headers?.Location;
  if (location) {
    return String(location).startsWith('//') ? `https:${location}` : location;
  }
  // 少数情况下 resolve 直接返回 m3u8 文本而非跳转，原样交客户端
  if (typeof data === 'string' && data.includes('#EXTM3U')) return resolveUrl;
  return '';
}

async function play(req) {
  const raw = String(req?.body?.id ?? '').trim();
  if (!/^\d+$/.test(raw)) return {parse: 0, url: '', header: {}, message: '频道编号无效'};
  try {
    const {data} = await httpGet(`${API}/get_detail`, {params: {live_id: raw}});
    const info = data?.info;
    if (Number(data?.code) !== 1 || !info) return {parse: 0, url: '', header: {}, message: '频道信息获取失败'};
    const resolveUrl = info.live_url_list?.[0]?.url || '';
    if (!resolveUrl) return {parse: 0, url: '', header: {}, message: '该频道暂无可用线路'};
    const real = await resolveLiveUrl(resolveUrl);
    if (!real) return {parse: 0, url: '', header: {}, message: '直播流解析失败，请重试'};
    return {
      parse: 0,
      jx: 0,
      url: real,
      header: {Referer: REFERER, 'User-Agent': UA},
      headers: {Referer: REFERER, 'User-Agent': UA},
      format: 'hls',
      type: 'application/vnd.apple.mpegurl',
    };
  } catch (e) {
    return {parse: 0, url: '', header: {}, message: e?.message || '播放地址获取失败'};
  }
}

async function test() {
  try {
    const channels = await getChannels();
    return {code: 0, msg: `卫视直播 OK（${channels.length} 个频道）`};
  } catch (e) {
    return {code: 1, msg: e?.message || '卫视直播检测失败'};
  }
}

export default {
  meta: {key: KEY, name: NAME, type: 3},
  api: async (fastify) => {
    fastify.post('/home', home);
    fastify.post('/category', category);
    fastify.post('/detail', detail);
    fastify.post('/play', play);
    fastify.post('/search', search);
    fastify.post('/test', test);
    fastify.get('/test', test);
    fastify.get('/poster.jpg', defaultPosterHandler);
  },
};
