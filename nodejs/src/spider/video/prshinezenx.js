// 怦然心动（prshinezenx.blog）—— Alpine.js SPA，服务端按 URL 在 HTML 里内嵌 base64 数据块。
//
// 链路（2026-12-22 实测，直连无需代理）：
//   每个页面 GET 后，从 `atob('...')` 取 base64 → JSON.parse。关键字段：
//     request_data.list / request_data.total、vod_info、type_list
//   /home     GET /                                  → 首页 28 条 + type_list
//   /category GET /vodlist/type/{tid}/keyword/all/orderby/default/page/{n}.html → 分类列表
//   /search   GET /vodlist/type/all/keyword/{词}/orderby/default/page/{n}.html → 搜索
//   /detail   GET /voddetail/type/{tid}/id/{id}.html → vod_info（含 m3u8）
//   /play     从 vod_play_url 里剥出 m3u8 直链（外层 jxmaxa.com/?url= 是解析壳，取内层）
//
// 数据里 vod_play_url 形如「第1集$https://.../index.m3u8」或「https://jxmaxa.com/?url=https://.../index.m3u8」。
// 都提取其中的 http...m3u8 直链下发；m3u8 域名（iuewgnbvk.com 等）直连可用。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import req from '../../util/req.js';

const KEY = 'prshinezenx';
const NAME = '怦然心动';
const SITE = 'https://prshinezenx.blog';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

function clean(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

/** 拉页面并解出内嵌 base64 JSON */
async function fetchData(url) {
  for (let i = 0; i < 2; i++) {
    try {
      const {data, status} = await req.get(url, {timeout: 20000, headers: HEADERS});
      if (status !== 200 || typeof data !== 'string') continue;
      const m = /atob\('([^']+)'\)/.exec(data);
      if (!m) continue;
      const json = Buffer.from(m[1], 'base64').toString('utf8');
      const j = JSON.parse(json);
      if (j && typeof j === 'object') return j;
    } catch { /* retry */ }
  }
  return null;
}

/** vod 列表项 → 猫源条目 */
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
  // 先找 http...m3u8（可能带 $ 前缀或包在 ?url= 里）
  const m = /(https?:\/\/[^"'\s$?#]+\.m3u8(?:\?[^"'\s$#]*)?)/i.exec(s);
  if (m) return m[1];
  // 兜底：?url= 后的内容 decode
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
  const j = await fetchData(`${SITE}/`);
  const types = j?.type_list || [];
  const classes = types
    .filter((t) => String(t?.type_show) === '1')
    .map((t) => ({type_id: String(t.type_id), type_name: clean(t.type_name)}));
  const base = [{type_id: 'all', type_name: '全部'}, ...classes];
  const list = (j?.request_data?.list || []).map(mapItem).filter(Boolean);
  return {
    class: base,
    filters: Object.fromEntries(base.map((c) => [c.type_id, []])),
    list,
  };
}

async function category(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const tid = String(body.id ?? body.tid ?? 'all').trim() || 'all';
  const url = `${SITE}/vodlist/type/${encodeURIComponent(tid)}/keyword/all/orderby/default/page/${page}.html`;
  const j = await fetchData(url);
  const list = (j?.request_data?.list || []).map(mapItem).filter(Boolean);
  const total = Number(j?.request_data?.total) || 0;
  const limit = Number(j?.limit) || list.length || 28;
  const pagecount = Math.max(page, Math.ceil(total / limit) || 1);
  return {page, pagecount, limit, total, list};
}

async function search(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const wd = clean(body.wd || body.key);
  if (!wd) return {page, pagecount: page, limit: 28, total: 0, list: []};
  const url = `${SITE}/vodlist/type/all/keyword/${encodeURIComponent(wd)}/orderby/default/page/${page}.html`;
  const j = await fetchData(url);
  const list = (j?.request_data?.list || []).map(mapItem).filter(Boolean);
  const total = Number(j?.request_data?.total) || 0;
  const limit = Number(j?.limit) || list.length || 28;
  return {page, pagecount: Math.max(page, Math.ceil(total / limit) || 1), limit, total, list};
}

// id -> type_id 缓存：列表接口填充，详情路由必须带正确 type_id（用 all 会返回首页列表）
const typeCache = new Map();

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw])
    .map((x) => String(x ?? '').trim())
    .filter((x) => /^\d+$/.test(x));
  const out = [];
  for (const id of ids) {
    // type_id 优先取 body 传入，其次取列表缓存，最后兜底 00
    const tid = String(req?.body?.type_id || typeCache.get(id) || '00');
    const url = `${SITE}/voddetail/type/${encodeURIComponent(tid)}/id/${id}.html`;
    const j = await fetchData(url);
    const v = j?.vod_info;
    if (!v || String(v.vod_id) === 'undefined' || !String(v.vod_id || '')) continue;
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

async function play(req) {
  const id = String(req?.body?.id ?? '').trim();
  const header = {Referer: `${SITE}/`, 'User-Agent': UA};
  const m3u8 = extractM3u8(id);
  if (m3u8) return {parse: 0, url: m3u8, header};
  return {parse: 0, url: '', header, message: '播放地址解析失败'};
}

async function test() {
  try {
    const j = await fetchData(`${SITE}/`);
    const n = j?.request_data?.list?.length || 0;
    return n ? {code: 0, msg: `怦然心动 OK（首页 ${n} 条）`} : {code: 1, msg: '怦然心动 数据为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '怦然心动 检测失败'};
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
  },
};
