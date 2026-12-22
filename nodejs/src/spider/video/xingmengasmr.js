// 星梦ASMR（www.asmrzy.top）—— Wordpress Joe 主题，站内 HLS（joe-dplayer src=...m.m3u8）。
//
// 链路（2026-12-22 实测，直连无需代理）：
//   /home     → 分类固定 5 个；list 取「中国」第 1 页
//   /category GET /category/{slug}/{page}/  → li.joe_list__item 列表；分页取 joe_pagination 最大数字
//   /search   GET /?s=词 会 302 到 /search/{词}/，req 默认跟随 302；列表同 category
//   /detail   GET /{id}.html → h1.joe_detail__title / 封面在分享链接 pics= / joe-dplayer[src]
//   /play     站内 m3u8 直链，parse:0 下发给客户端（分片相对路径，客户端自拼）
//
// 注意：原 py 里 B站/YouTube iframe 分支在本站样本未出现（全是站内 m3u8），保留兜底不误伤。
// 封面：列表页 img[data-src]（img.xmyun.org）；详情页无 og:image，封面藏在 QQ 分享链接 pics= 参数。
// 站点 verify=False（自签/过期证书），本项目 req 已按需 TLS 降级，无需额外处理。

import req from '../../util/req.js';
import {load} from 'cheerio';

const KEY = 'xingmengasmr';
const NAME = '星梦ASMR';
const SITE = 'https://www.asmrzy.top';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

// 导航栏顺序：中国/韩国/日本/其他/音频
const CLASSES = [
  {type_id: 'cn', type_name: '中国'},
  {type_id: 'kr', type_name: '韩国'},
  {type_id: 'jp', type_name: '日本'},
  {type_id: 'other', type_name: '其他'},
  {type_id: 'listen', type_name: '音频'},
];
const VALID_IDS = new Set(CLASSES.map((c) => c.type_id));

function clean(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

/** 拉 HTML：失败返回空串；跟随 302（搜索页靠它） */
async function fetchHtml(url, extra = {}) {
  try {
    const {data, status} = await req.get(url, {
      timeout: 20000,
      headers: {...HEADERS, ...(extra.headers || {})},
      maxRedirects: 5,
      responseType: 'text',
    });
    if (status !== 200) return '';
    return typeof data === 'string' ? data : '';
  } catch {
    return '';
  }
}

/** 绝对地址补全 */
function abs(u) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('//')) return `https:${u}`;
  if (u.startsWith('/')) return `${SITE}${u}`;
  return `${SITE}/${u}`;
}

/** 从 li.joe_list__item 解析单条 */
function parseItem($, li) {
  const row = $(li);
  const a = row.find('a.title').first();
  let name = clean(a.text() || a.attr('title'));
  const href = clean(a.attr('href') || row.find('a.thumbnail').first().attr('href'));
  if (!name || !href) return null;
  const m = /\/(\d+)\.html/.exec(href);
  const id = m ? m[1] : href;
  let pic = clean(row.find('img').first().attr('data-src') || row.find('img').first().attr('src'));
  pic = abs(pic);
  const time = clean(row.find('time').first().text() || row.find('.meta li').first().text());
  const abstract = clean(row.find('a.abstract').first().text());
  return {
    vod_id: id,
    vod_name: name,
    vod_pic: pic,
    vod_remarks: time,
    vod_content: abstract,
  };
}

/** 解析列表页（分类 / 搜索通用） */
function parseList(html) {
  const $ = load(html);
  const items = $('li.joe_list__item').toArray();
  const list = items.map((li) => parseItem($, li)).filter(Boolean);
  // 去重（缩略图与标题同一篇会各出现一次，但我只取 a.title 所以天然不重复）
  const seen = new Set();
  const uniq = list.filter((x) => !seen.has(x.vod_id) && seen.add(x.vod_id));
  // 分页：joe_pagination 内所有纯数字，取最大
  let pagecount = 1;
  const pages = $('ul.joe_pagination a')
    .toArray()
    .map((a) => Number(clean($(a).text())))
    .filter((n) => Number.isSafeInteger(n) && n > 0);
  if (pages.length) pagecount = Math.max(...pages);
  return {list: uniq, pagecount};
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
  const tid = String(body.id ?? body.tid ?? 'cn').trim();
  if (!VALID_IDS.has(tid)) {
    return {page, pagecount: page, limit: 20, total: 0, list: []};
  }
  const url = page > 1 ? `${SITE}/category/${tid}/${page}/` : `${SITE}/category/${tid}/`;
  const {list, pagecount} = parseList(await fetchHtml(url));
  return {page, pagecount: Math.max(page, pagecount), limit: 20, total: 0, list};
}

async function search(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const wd = clean(body.wd || body.key);
  if (!wd) return {page, pagecount: page, limit: 20, total: 0, list: []};
  // 站点 /?s=词 302 到 /search/词/；分页 /search/词/page/N/ 或 ?s=&page=，实测后者跟随即可
  const url = page > 1
    ? `${SITE}/?s=${encodeURIComponent(wd)}&page=${page}`
    : `${SITE}/?s=${encodeURIComponent(wd)}`;
  const {list, pagecount} = parseList(await fetchHtml(url));
  return {page, pagecount: Math.max(page, pagecount), limit: 20, total: 0, list};
}

/** 详情页封面：分享链接 pics= 参数 → 正文首图 → og:image */
function detailPic($, html) {
  const share = $('a[href*="pics="]').first().attr('href') || '';
  const m = /[?&]pics=([^&]+)/.exec(share);
  if (m) {
    try {
      const u = decodeURIComponent(m[1]);
      if (/^https?:\/\//i.test(u)) return u;
    } catch { /* ignore */ }
  }
  const og = $('meta[property="og:image"]').attr('content') || $('meta[name="og:image"]').attr('content');
  if (og) return abs(og);
  const img = $('article img').first().attr('data-src') || $('article img').first().attr('src');
  if (img && /xmyun/i.test(img)) return abs(img);
  return '';
}

/** 从详情页提取视频地址：joe-dplayer[src] 优先，再 iframe / video / 直链 */
function extractVideo($, html) {
  const dplayer = clean($('joe-dplayer').first().attr('src'));
  if (dplayer) return abs(dplayer);
  const iframe = clean($('iframe').first().attr('src'));
  if (iframe && !/google|trustpilot|tree-nation/i.test(iframe)) return abs(iframe);
  const video = clean($('video').first().attr('src'));
  if (video) return abs(video);
  const source = clean($('source').first().attr('src'));
  if (source) return abs(source);
  const direct = /https?:\/\/[^\s"']+\.(?:mp4|m3u8|webm|flv)/i.exec(html);
  if (direct) return direct[0];
  return '';
}

/** 视频地址 → 播放 id：直链扁平下发；B站/YouTube 保留平台前缀交 play 解析 */
function playIdOf(url) {
  if (!url) return '';
  const bv = /(?:bilibili\.com\/video\/|player\.bilibili\.com\/player\.html\?[^"']*bvid=)([a-zA-Z0-9]+)/i.exec(url);
  if (bv) return `bilibili://${bv[1]}`;
  const aid = /player\.bilibili\.com\/player\.html\?[^"']*aid=(\d+)/i.exec(url);
  if (aid) return `bilibili_aid://${aid[1]}`;
  const yt = /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/i.exec(url);
  if (yt) return `youtube://${yt[1]}`;
  return url;
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw])
    .map((x) => String(x ?? '').trim())
    .filter((x) => x && /^\d+$/.test(x));
  const out = [];
  for (const id of ids) {
    const html = await fetchHtml(`${SITE}/${id}.html`);
    if (!html) continue;
    const $ = load(html);
    const name = clean($('h1.joe_detail__title').first().text()) || '未知';
    const pic = detailPic($, html);
    const desc = clean($('meta[name="description"]').attr('content') || $('meta[property="og:description"]').attr('content'));
    const playUrl = extractVideo($, html);
    const pid = playIdOf(playUrl);
    out.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_content: desc,
      vod_play_from: pid ? '视频' : '',
      vod_play_url: pid ? `正片$${pid}` : '',
    });
  }
  return {list: out};
}

/** B站 aid→bvid 再取 durl 直链 */
async function biliDirect(vid, isAid) {
  try {
    let view = `https://api.bilibili.com/x/web-interface/view?bvid=${vid}`;
    if (isAid) {
      const {data: j} = await req.get(`https://api.bilibili.com/x/web-interface/view?aid=${vid}`, {
        timeout: 12000, headers: {Referer: 'https://www.bilibili.com', 'User-Agent': UA},
      });
      const bvid = j?.data?.bvid;
      if (bvid) view = `https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`;
    }
    const {data: j1} = await req.get(view, {timeout: 12000, headers: {Referer: 'https://www.bilibili.com', 'User-Agent': UA}});
    const cid = j1?.data?.cid;
    if (!cid) return '';
    const bvid = j1?.data?.bvid || (isAid ? '' : vid);
    const {data: j2} = await req.get(
      `https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&qn=80`,
      {timeout: 12000, headers: {Referer: 'https://www.bilibili.com', 'User-Agent': UA}}
    );
    return j2?.data?.durl?.[0]?.url || '';
  } catch {
    return '';
  }
}

async function play(req) {
  const id = String(req?.body?.id ?? '').trim();
  const header = {Referer: `${SITE}/`, 'User-Agent': UA};
  if (id.startsWith('bilibili://')) {
    const bv = id.slice('bilibili://'.length);
    const url = await biliDirect(bv, false);
    return {parse: 0, url: url || `https://player.bilibili.com/player.html?bvid=${bv}`, header: {Referer: 'https://www.bilibili.com', 'User-Agent': UA}};
  }
  if (id.startsWith('bilibili_aid://')) {
    const aid = id.slice('bilibili_aid://'.length);
    const url = await biliDirect(aid, true);
    return {parse: 0, url: url || `https://player.bilibili.com/player.html?aid=${aid}`, header: {Referer: 'https://www.bilibili.com', 'User-Agent': UA}};
  }
  if (id.startsWith('youtube://')) {
    const yid = id.slice('youtube://'.length);
    return {parse: 0, url: `https://www.youtube.com/embed/${yid}?autoplay=1`, header: {}};
  }
  if (/^https?:\/\//i.test(id)) return {parse: 0, url: id, header};
  return {parse: 0, url: '', header: {}};
}

async function test() {
  try {
    const html = await fetchHtml(`${SITE}/category/cn/`);
    const {list} = parseList(html);
    return list.length
      ? {code: 0, msg: `星梦ASMR OK（中国分类 ${list.length} 条）`}
      : {code: 1, msg: '星梦ASMR 列表为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '星梦ASMR 检测失败'};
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
