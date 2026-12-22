// 91爱视频（a2d.91aimf.fun 等 8 个镜像）—— MacCMS HTML 路由，播放页 player_aaaa JSON 给 m3u8 直链。
// 页面走多域名自动择优（仅 Karing 3066 出口可达，30min 记忆 + 慢了对冲 + 故障切换）；
// 分片走 HLS 代理的出口自动测速择优 + 预取。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import {load} from 'cheerio';
import {createHlsProxy} from '../../util/hls-proxy.js';
import {getSmart} from '../../website/jku88-domains.js';

const KEY = 'ai91';
const NAME = '91爱视频';
const SITE = 'https://a2d.91aimf.fun';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: `${SITE}/`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

// 分类 id 沿用站点原表，名称做中性化展示
const CLASSES = [
  ['1', '国产自拍'], ['2', '主播诱惑'], ['3', '探花现场'], ['4', '偷拍视角'],
  ['5', '吃瓜黑料'], ['6', '抖阴短片'], ['7', '传媒剧情'], ['8', '日韩主播'],
  ['9', '日韩无码'], ['10', '中文字幕'], ['11', 'AV解说'], ['12', '换脸明星'],
  ['13', '伦理系列'], ['14', '女优明星'], ['15', '欧美激情'], ['16', '重口系列'],
  ['17', '三级伦理'], ['18', '动漫'], ['20', 'SM调教'], ['21', '女同性恋'],
  ['22', 'VR视角'],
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
  for (const m of html.matchAll(/href="(\/play\/(\d+)-1-1\.html)"/g)) {
    const vid = m[2];
    if (seen.has(vid)) continue;
    const seg = html.slice(m.index, m.index + 800);
    let pic = '', title = '';
    const im = /<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/.exec(seg);
    if (im) { pic = im[1]; title = im[2]; }
    else {
      const im2 = /<img[^>]+alt="([^"]*)"[^>]*src="([^"]+)"/.exec(seg);
      if (im2) { title = im2[1]; pic = im2[2]; }
    }
    if (!pic) continue;
    const rk = /<p>([^<]{1,30})<\/p>/.exec(seg);
    seen.add(vid);
    out.push({
      vod_id: vid,
      vod_name: clean(title) || vid,
      vod_pic: abs(pic, base),
      vod_remarks: clean(rk?.[1]),
    });
  }
  return out;
}

function extractM3u8(html) {
  const p = /player_aaaa\s*=\s*(\{.*?\})<\/script>/s.exec(html);
  if (p) {
    try {
      const u = String(JSON.parse(p[1]).url || '').replace(/\\\//g, '/');
      if (/^https?:\/\//i.test(u) && /m3u8|mp4/i.test(u)) return u;
    } catch { /* fallback */ }
  }
  const m = /(https?:\/\/[^"'\s<>]+\.(?:m3u8|mp4)(?:\?[^"'\s<>]*)?)/i.exec(html);
  return m ? m[1].replace(/\\\//g, '/') : '';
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
  const tid = String(body.id ?? body.tid ?? '1').trim() || '1';
  const {html, base} = await getHtml(req, `/type/${encodeURIComponent(tid)}-${page > 1 ? page : ''}.html`);
  const pages = [...html.matchAll(new RegExp(`/type/${tid}-(\\d+)\\.html`, 'g'))]
    .map((m) => Number(m[1])).filter(Boolean);
  const pagecount = Math.max(page, ...(pages.length ? pages : [1]));
  return {page, pagecount, limit: 24, total: 24 * pagecount, list: items(html, base)};
}

async function search(req) {
  const body = req?.body || {};
  const wd = clean(body.wd || body.key);
  if (!wd) return {page: 1, pagecount: 1, limit: 24, total: 0, list: []};
  const {html, base} = await getHtml(req, `/vodsearch/-------------.html?wd=${encodeURIComponent(wd)}`);
  const list = items(html, base);
  return {page: 1, pagecount: 1, limit: 24, total: list.length, list};
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x ?? '').trim()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    const {html, base} = await getHtml(req, `/play/${id}-1-1.html`);
    if (!html) continue;
    const $ = load(html);
    const name = clean($('h1').first().text());
    let pic = clean($('meta[property="og:image"]').attr('content'));
    if (!pic) {
      pic = clean($('img[src]').toArray()
        .map((el) => $(el).attr('src') || '')
        .find((s) => /^https?:\/\//i.test(s) && !/template|loading|logo/i.test(s)) || '');
    }
    const m3u8 = extractM3u8(html);
    out.push({
      vod_id: id,
      vod_name: name || id,
      vod_pic: abs(pic, base),
      vod_play_from: m3u8 ? '正片' : '',
      vod_play_url: m3u8 ? `正片$${m3u8}` : '',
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
    const {html, base} = await getHtml(inReq, '/type/1-.html');
    const n = items(html, base).length;
    return n ? {code: 0, msg: `91爱视频 OK（列表 ${n} 条）`} : {code: 1, msg: '91爱视频 列表为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '91爱视频 检测失败'};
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
