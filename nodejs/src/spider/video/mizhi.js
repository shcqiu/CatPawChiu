// 蜜汁影视（18811.mizhi18.xyz）—— MacCMS 视频站，HTML 路由（api.php 关闭）。
//
// 链路（2026-12-22 实测，直连无需代理）：
//   /home     分类固定 7 个（从导航抓），list 取第一分类
//   /category GET /index.php/vod/type/id/{tid}.html（page>1 加 /page/{n}.html）
//             → a.sp-card 列表；分页 a[href*="/page/"] 取最大数字
//   /detail   GET /index.php/vod/detail/id/{id}.html → h1 / img / 播放链接
//   /play     GET /index.php/vod/play/id/{id}/sid/1/nid/1.html → player_aaaa JSON 的 url（m3u8 直链）
//   /search   GET /index.php/vod/search.html?wd={词} → div.sp-res 列表
//
// 注意：m3u8 在 hsm3.hwzcfz.com 等 CDN，直连可用（偶发抖动重试即可）；maccms.url 指向的
// mizhi.zgtv.online 是备用域名，本项目只用当前站域名抓页面，不跟随它。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import req from '../../util/req.js';
import {load} from 'cheerio';

const KEY = 'mizhi';
const NAME = '蜜汁影视';
const SITE = 'https://18811.mizhi18.xyz';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

// 分类 slug = 数字 id；导航顺序
const CLASSES = [
  {type_id: '44', type_name: '网曝门'},
  {type_id: '1', type_name: '中文传媒'},
  {type_id: '34', type_name: '欧美AV'},
  {type_id: '38', type_name: '日本AV'},
  {type_id: '48', type_name: '动漫'},
  {type_id: '51', type_name: '吃瓜黑料'},
  {type_id: '24', type_name: '国产'},
];
const VALID_IDS = new Set(CLASSES.map((c) => c.type_id));

function clean(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function abs(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('//')) return `https:${u}`;
  if (u.startsWith('/')) return `${SITE}${u}`;
  return `${SITE}/${u}`;
}

/** 拉 HTML：带一次重试（CDN 偶发抖动） */
async function fetchHtml(url, extra = {}) {
  for (let i = 0; i < 2; i++) {
    try {
      const {data, status} = await req.get(url, {
        timeout: 20000,
        headers: {...HEADERS, ...(extra.headers || {})},
      });
      if (status === 200 && typeof data === 'string') return data;
    } catch { /* retry */ }
  }
  return '';
}

/** 从 a.sp-card（分类/首页列表）解析 */
function parseCard($, card) {
  const a = $(card);
  const href = clean(a.attr('href'));
  const idm = /\/detail\/id\/(\d+)/.exec(href);
  const id = idm ? idm[1] : '';
  if (!id) return null;
  const name = clean(a.attr('title') || a.find('b').first().text());
  const pic = abs(a.find('img').first().attr('src') || a.find('img').first().attr('data-src'));
  const remarks = clean(a.find('.sp-card__meta span').first().text());
  return {vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remarks};
}

/** 从 div.sp-res（搜索结果）解析 */
function parseResult($, row) {
  const box = $(row);
  const a = box.find('a[href*="/detail/id/"]').first();
  const idm = /\/detail\/id\/(\d+)/.exec(clean(a.attr('href')));
  if (!idm) return null;
  const id = idm[1];
  const name = clean(box.find('.sp-res__name').first().text());
  const pic = abs(box.find('img').first().attr('src') || box.find('img').first().attr('data-src'));
  const remarks = clean(box.find('.sp-res__meta').first().text());
  return {vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remarks};
}

function maxPage($) {
  const pages = $('a[href*="/page/"]')
    .toArray()
    .map((a) => {
      const m = /\/page\/(\d+)/.exec($(a).attr('href') || '');
      return m ? Number(m[1]) : 0;
    })
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  return pages.length ? Math.max(...pages) : 1;
}

async function home() {
  return {
    class: CLASSES.map((c) => ({...c})),
    filters: Object.fromEntries(CLASSES.map((c) => [c.type_id, []])),
    list: [],
  };
}

async function category(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const tid = String(body.id ?? body.tid ?? CLASSES[0].type_id).trim();
  if (!VALID_IDS.has(tid)) {
    return {page, pagecount: page, limit: 20, total: 0, list: []};
  }
  const url = page > 1
    ? `${SITE}/index.php/vod/type/id/${tid}/page/${page}.html`
    : `${SITE}/index.php/vod/type/id/${tid}.html`;
  const html = await fetchHtml(url);
  const $ = load(html);
  const list = $('a.sp-card').toArray().map((c) => parseCard($, c)).filter(Boolean);
  const seen = new Set();
  const uniq = list.filter((x) => !seen.has(x.vod_id) && seen.add(x.vod_id));
  const pagecount = Math.max(page, maxPage($));
  return {page, pagecount, limit: uniq.length, total: 0, list: uniq};
}

async function search(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const wd = clean(body.wd || body.key);
  if (!wd) return {page, pagecount: page, limit: 20, total: 0, list: []};
  const url = `${SITE}/index.php/vod/search.html?wd=${encodeURIComponent(wd)}${page > 1 ? `&page=${page}` : ''}`;
  const html = await fetchHtml(url);
  const $ = load(html);
  const list = $('li.sp-res').toArray().map((r) => parseResult($, r)).filter(Boolean);
  const seen = new Set();
  const uniq = list.filter((x) => !seen.has(x.vod_id) && seen.add(x.vod_id));
  return {page, pagecount: Math.max(page, maxPage($)), limit: uniq.length, total: 0, list: uniq};
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw])
    .map((x) => String(x ?? '').trim())
    .filter((x) => /^\d+$/.test(x));
  const out = [];
  for (const id of ids) {
    const html = await fetchHtml(`${SITE}/index.php/vod/detail/id/${id}.html`);
    if (!html) continue;
    const $ = load(html);
    const h1 = clean($('h1').first().text()).replace(/\d+\.\d+$/, '').trim();
    const name = h1 || clean($('a.sp-card').first().attr('title')) || '未知';
    const pic = abs($('img[alt]').first().attr('src') || $('img').first().attr('src'));
    const desc = clean($('meta[name="description"]').attr('content'));
    // 播放线路：从「立即播放」链接拿 sid/nid，编码成 vid_sid_nid 供 play 解析
    const playHref = clean($('a[href*="/vod/play/"]').first().attr('href'));
    const pm = /\/play\/id\/(\d+)\/sid\/(\d+)\/nid\/(\d+)/.exec(playHref);
    const playId = pm ? `${pm[1]}_${pm[2]}_${pm[3]}` : `${id}_1_1`;
    out.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_content: desc,
      vod_play_from: playHref ? '正片' : '',
      vod_play_url: playHref ? `正片$${playId}` : '',
    });
  }
  return {list: out};
}

/** 播放页 player_aaaa JSON 取 url */
async function play(req) {
  const body = req?.body || {};
  const raw = String(body.id ?? '').trim();
  const header = {Referer: `${SITE}/`, 'User-Agent': UA};
  // detail 下发 "vid_sid_nid"；也兼容直接传纯数字 id
  const parts = raw.split('_');
  const vid = clean(body.vid) || parts[0] || '';
  const sid = parts[1] || '1';
  const nid = parts[2] || '1';
  if (!/^\d+$/.test(vid)) return {parse: 0, url: '', header, message: '缺少视频 id'};
  const playUrl = `${SITE}/index.php/vod/play/id/${vid}/sid/${sid}/nid/${nid}.html`;
  const html = await fetchHtml(playUrl, {headers: {Referer: `${SITE}/`}});
  // 从 player_aaaa JSON 精确取 url（避免误抓 maccms.url 配置）
  const p = /player_aaaa\s*=\s*(\{[^;]+\})/.exec(html);
  if (p) {
    try {
      const j = JSON.parse(p[1]);
      const url = String(j.url || '').replace(/\\\//g, '/');
      if (url && /^https?:\/\//i.test(url) && /m3u8|mp4/i.test(url)) return {parse: 0, url, header};
    } catch { /* ignore */ }
  }
  // 兜底：正文里 .m3u8 直链
  const m = /(https?:\\?\/\\?\/[^"'\s]+?\.m3u8[^"'\s]*)/.exec(html);
  if (m) return {parse: 0, url: m[1].replace(/\\\//g, '/'), header};
  return {parse: 0, url: '', header, message: '播放地址解析失败'};
}

async function test() {
  try {
    const html = await fetchHtml(`${SITE}/index.php/vod/type/id/44.html`);
    const $ = load(html);
    const n = $('a.sp-card').length;
    return n ? {code: 0, msg: `蜜汁影视 OK（列表 ${n} 条）`} : {code: 1, msg: '蜜汁影视 列表为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '蜜汁影视 检测失败'};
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
