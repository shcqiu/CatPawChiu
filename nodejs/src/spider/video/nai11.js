// 11奶（hc2.34nai.sbs 等 6 个镜像）—— MacCMS 风格 HTML 路由，播放页 mac_url=unescape(...) 给多线路 m3u8。
// 页面走多域名自动择优（仅 Karing 3066 出口可达，30min 记忆 + 慢了对冲 + 故障切换）；
// 分片走 HLS 代理的出口自动测速择优（3066/3067/3065 动态选最快 + 慢请求对冲 + 预取）。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import {load} from 'cheerio';
import {createHlsProxy} from '../../util/hls-proxy.js';
import {getSmart} from '../../website/jku88-domains.js';

const KEY = 'nai11';
const NAME = '11奶';
const SITE = 'https://hc2.34nai.sbs';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: `${SITE}/`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

const CLASSES = [
  ['5', '国产自拍'], ['11', '传媒影片'], ['16', '主播自拍'], ['17', '足交视频'],
  ['18', '中文字幕'], ['21', '国语解说'], ['6', '亚洲激情'], ['7', '欧美激情'],
  ['8', '成人动漫'], ['9', 'sm另类'], ['10', '伦理三级'], ['19', 'ts人妖'],
  ['20', '伦理系列'],
].map(([type_id, type_name]) => ({type_id, type_name}));

function clean(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function abs(u, base) {
  const s = clean(u);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return `https:${s}`;
  const b = base || SITE;
  return `${b}${s.startsWith('/') ? '' : '/'}${s}`;
}

/** 所有页面请求走 smart-url：按真实延迟选最快镜像域名，慢了对冲、失败自动切换 */
async function getHtml(inReq, path) {
  const r = await getSmart(KEY).fetchPage(path, {
    server: inReq?.server,
    headers: {
      'User-Agent': UA,
      Accept: HEADERS.Accept,
      'Accept-Language': HEADERS['Accept-Language'],
      Referer: '@origin',
    },
    timeout: 12000,
    hedgeAfter: 1500,
  });
  return {html: r.body, base: r.base};
}

function items(html, base) {
  const out = [];
  const seen = new Set();
  for (const m of html.matchAll(/href="(\/vod\/(\d+)\/)"/g)) {
    const vid = m[2];
    if (seen.has(vid)) continue;
    const seg = html.slice(m.index, m.index + 1200);
    const im = /<img[^>]+src="([^"]+)"/.exec(seg);
    if (!im) continue;
    const tm = /<p>([^<]{1,80})<\/p>/.exec(seg);
    seen.add(vid);
    out.push({
      vod_id: vid,
      vod_name: clean(tm?.[1]) || vid,
      vod_pic: abs(im[1], base),
      vod_remarks: '',
    });
  }
  return out;
}

/** mac_url=unescape('%uXXXX...') 解码并按 $$$ 拆线路 */
function decodeMacUrl(html) {
  const mu = /mac_url=unescape\('([^']+)'\)/.exec(html);
  if (!mu) return [];
  let dec = mu[1].replace(/%u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  try { dec = decodeURIComponent(dec); } catch { /* keep */ }
  const fm = /mac_from='([^']+)'/.exec(html);
  const froms = fm ? fm[1].split('$$$').map((x) => clean(x)).filter(Boolean) : [];
  return dec.split('$$$').map((u, i) => {
    const body = u.trim();
    if (!body) return null;
    const idx = body.indexOf('$');
    const epName = idx > 0 ? clean(body.slice(0, idx)) : '正片';
    const purl = (idx > 0 ? body.slice(idx + 1) : body).trim();
    if (!/^https?:\/\//i.test(purl)) return null;
    return {from: froms[i] || '', ep: epName.replace(/[$#]/g, '') || '正片', url: purl};
  }).filter(Boolean);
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
  const tid = String(body.id ?? body.tid ?? '5').trim() || '5';
  const {html, base} = await getHtml(req, `/f/${encodeURIComponent(tid)}/${page}/`);
  const pages = [...html.matchAll(new RegExp(`/f/${tid}/(\\d+)/`, 'g'))]
    .map((m) => Number(m[1])).filter(Boolean);
  const pagecount = Math.max(page, ...(pages.length ? pages : [1]));
  return {page, pagecount, limit: 20, total: 20 * pagecount, list: items(html, base)};
}

async function search(req) {
  const body = req?.body || {};
  const wd = clean(body.wd || body.key);
  if (!wd) return {page: 1, pagecount: 1, limit: 20, total: 0, list: []};
  const {html, base} = await getHtml(req, `/index.php?m=vod-search-pg-1-wd-${encodeURIComponent(wd)}.html`);
  const list = items(html, base);
  return {page: 1, pagecount: 1, limit: 20, total: list.length, list};
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x ?? '').trim()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    const {html, base} = await getHtml(req, `/vod/${id}/`);
    if (!html) continue;
    const $ = load(html);
    const title = clean($('title').first().text());
    const name = title.split(/[,，]/)[0].trim() || id;
    let pic = clean($('meta[property="og:image"]').attr('content'));
    if (!pic) {
      pic = clean($('img[src]').toArray()
        .map((el) => $(el).attr('src') || '')
        .find((s) => /^https?:\/\//i.test(s) && /upload\/vod|poster/i.test(s)) || '');
    }
    const {html: phtml} = await getHtml(req, `/play/${id}/1/1/`);
    const lines = decodeMacUrl(phtml);
    let from = '', url = '';
    if (lines.length) {
      const uniqueFrom = [...new Set(lines.map((x) => x.from).filter(Boolean))];
      from = uniqueFrom.length === lines.length ? uniqueFrom.join('$$$') : '正片';
      url = lines.map((x) => `${x.ep}$${x.url}`).join('#');
    } else {
      const m = /(https?:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?)/i.exec(html);
      if (m) { from = '正片'; url = `正片$${m[1]}`; }
    }
    out.push({
      vod_id: id,
      vod_name: name,
      vod_pic: abs(pic, base),
      vod_play_from: from,
      vod_play_url: url,
    });
  }
  return {list: out};
}

async function play(req, proxy) {
  const id = String(req?.body?.id ?? '').trim();
  const header = {Referer: `${SITE}/`, 'User-Agent': UA};
  const m3u8 = /^https?:\/\//i.test(id) ? id : '';
  if (m3u8) return {parse: 0, url: proxy.proxyUrl(req, m3u8), header: {'User-Agent': UA}};
  return {parse: 0, url: '', header, message: '播放地址解析失败'};
}

async function test(inReq) {
  try {
    const {html, base} = await getHtml(inReq, '/f/5/1/');
    const n = items(html, base).length;
    return n ? {code: 0, msg: `11奶 OK（列表 ${n} 条）`} : {code: 1, msg: '11奶 列表为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '11奶 检测失败'};
  }
}

export default {
  meta: {key: KEY, name: NAME, type: 3},
  api: async (fastify) => {
    const proxy = createHlsProxy(fastify, {key: KEY, type: 3, headers: HEADERS, allowDirect: false});
    fastify.post('/home', home);
    fastify.post('/category', category);
    fastify.post('/detail', detail);
    fastify.post('/play', (req) => play(req, proxy));
    fastify.post('/search', search);
    fastify.post('/test', test);
    fastify.get('/test', test);
  },
};
