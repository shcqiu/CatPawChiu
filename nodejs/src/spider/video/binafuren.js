// 碧娜夫人（xn--tfr240n8eb.bnbrightgammac.xyz）—— Alpine.js SPA，服务端按 URL 内嵌 atob base64 数据。
// 与怦然心动（prshinezenx）同模板，分类表按本站 type_list 固定。
//   /category GET /vodlist/type/{tid}/keyword/all/orderby/default/page/{n}.html
//   /search   GET /vodlist/type/all/keyword/{词}/orderby/default/page/{n}.html
//   /detail   GET /voddetail/type/{tid}/id/{id}.html → vod_info.vod_play_url
//   /play     从 vod_play_url 剥出真实 m3u8（外层 jxmaxa.com/?url= 是解析壳）→ 服务端 HLS 代理
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import {createExitFetcher, createHlsProxy} from '../../util/hls-proxy.js';

const KEY = 'binafuren';
const NAME = '碧娜夫人';
const SITE = 'https://xn--tfr240n8eb.bnbrightgammac.xyz';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: `${SITE}/`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

const CLASSES = [
  {type_id: '43', type_name: '国产精品'},
  {type_id: '33', type_name: '日本女优'},
  {type_id: '35', type_name: '中文字幕'},
  {type_id: '39', type_name: '欧美视频'},
  {type_id: '53', type_name: '传媒拍摄'},
  {type_id: '29', type_name: '人妖视频'},
  {type_id: '23', type_name: '女同性爱'},
  {type_id: '31', type_name: '捆绑调教'},
];

function clean(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

const fetcher = createExitFetcher({headers: HEADERS, accept: HEADERS.Accept});

/** 拉页面并解出内嵌 base64 JSON */
async function fetchData(url) {
  for (let i = 0; i < 2; i++) {
    try {
      const {data, status} = await fetcher.get(url, {timeout: 20000});
      if (status !== 200 || typeof data !== 'string') continue;
      const m = /atob\('([^']+)'\)/.exec(data);
      if (!m) continue;
      const j = JSON.parse(Buffer.from(m[1], 'base64').toString('utf8'));
      if (j && typeof j === 'object') return j;
    } catch { /* retry */ }
  }
  return null;
}

const typeCache = new Map();

function mapItem(v) {
  const id = String(v?.vod_id ?? '').trim();
  if (!id) return null;
  if (v.type_id) typeCache.set(id, String(v.type_id));
  return {
    vod_id: id,
    vod_name: clean(v.vod_name),
    vod_pic: clean(v.vod_pic),
    vod_remarks: clean(v.vod_duration || v.vod_tag || ''),
    vod_content: clean(v.vod_tag || ''),
    type_id: String(v.type_id ?? ''),
  };
}

/** 从 vod_play_url 里剥出真实 m3u8 直链 */
function extractM3u8(playUrl) {
  const s = String(playUrl || '');
  const m = /(https?:\/\/[^"'\s$?#]+\.m3u8(?:\?[^"'\s$#]*)?)/i.exec(s);
  if (m) return m[1];
  const q = /[?&]url=([^&]+)/.exec(s);
  if (q) {
    try {
      const d = decodeURIComponent(q[1]);
      if (/^https?:\/\//i.test(d)) return d;
    } catch { /* ignore */ }
  }
  return '';
}

async function home() {
  const types = CLASSES.map((c) => ({...c}));
  return {
    class: types,
    filters: Object.fromEntries(types.map((c) => [c.type_id, []])),
    list: [],
  };
}

async function category(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const tid = String(body.id ?? body.tid ?? '43').trim() || '43';
  const url = `${SITE}/vodlist/type/${encodeURIComponent(tid)}/keyword/all/orderby/default/page/${page}.html`;
  const j = await fetchData(url);
  const list = (j?.request_data?.list || []).map(mapItem).filter(Boolean);
  const total = Number(j?.request_data?.total) || 0;
  const limit = Number(j?.limit) || list.length || 20;
  return {page, pagecount: Math.max(page, Math.ceil(total / limit) || 1), limit, total, list};
}

async function search(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const wd = clean(body.wd || body.key);
  if (!wd) return {page, pagecount: page, limit: 20, total: 0, list: []};
  const url = `${SITE}/vodlist/type/all/keyword/${encodeURIComponent(wd)}/orderby/default/page/${page}.html`;
  const j = await fetchData(url);
  const list = (j?.request_data?.list || []).map(mapItem).filter(Boolean);
  const total = Number(j?.request_data?.total) || 0;
  const limit = Number(j?.limit) || list.length || 20;
  return {page, pagecount: Math.max(page, Math.ceil(total / limit) || 1), limit, total, list};
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw])
    .map((x) => String(x ?? '').trim())
    .filter((x) => /^\d+$/.test(x));
  const out = [];
  for (const id of ids) {
    const tid = String(req?.body?.type_id || typeCache.get(id) || '00');
    const url = `${SITE}/voddetail/type/${encodeURIComponent(tid)}/id/${id}.html`;
    const j = await fetchData(url);
    const v = j?.vod_info;
    if (!v || !String(v.vod_id || '')) continue;
    const m3u8 = extractM3u8(v.vod_play_url);
    out.push({
      vod_id: String(v.vod_id),
      vod_name: clean(v.vod_name),
      vod_pic: clean(v.vod_pic),
      vod_content: clean(v.vod_tag || v.vod_name),
      vod_remarks: clean(v.vod_duration),
      vod_play_from: m3u8 ? '正片' : '',
      vod_play_url: m3u8 ? `正片$${m3u8}` : '',
    });
  }
  return {list: out};
}

async function play(req, proxy) {
  const id = String(req?.body?.id ?? '').trim();
  const header = {Referer: `${SITE}/`, 'User-Agent': UA};
  const m3u8 = id.startsWith('http') ? id : extractM3u8(id);
  if (m3u8) return {parse: 0, url: proxy.proxyUrl(req, m3u8), header: {'User-Agent': UA}};
  return {parse: 0, url: '', header, message: '播放地址解析失败'};
}

async function test() {
  try {
    const j = await fetchData(`${SITE}/vodlist/type/43/keyword/all/orderby/default/page/1.html`);
    const n = j?.request_data?.list?.length || 0;
    return n ? {code: 0, msg: `碧娜夫人 OK（列表 ${n} 条）`} : {code: 1, msg: '碧娜夫人 数据为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '碧娜夫人 检测失败'};
  }
}

export default {
  meta: {key: KEY, name: NAME, type: 3},
  api: async (fastify) => {
    const proxy = createHlsProxy(fastify, {key: KEY, type: 3, headers: HEADERS});
    fastify.post('/home', home);
    fastify.post('/category', category);
    fastify.post('/detail', detail);
    fastify.post('/play', (req) => play(req, proxy));
    fastify.post('/search', search);
    fastify.post('/test', test);
    fastify.get('/test', test);
  },
};
