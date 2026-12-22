// 91网址（91wz4.life / 91wz.life 等 6 个镜像）—— HTML 正则抓取，含长视频与短视频两套路由。
// 页面走多域名自动择优（仅 Karing 3066 出口可达，30min 记忆 + 慢了对冲 + 故障切换）；
// 分片走 HLS 代理的出口自动测速择优 + 预取。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import {load} from 'cheerio';
import {createHlsProxy} from '../../util/hls-proxy.js';
import {getSmart} from '../../website/jku88-domains.js';

const KEY = 'wz91';
const NAME = '91网址';
const SITE = 'https://91wz4.life';
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: `${SITE}/`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9',
};

const CLASSES = [
  ['36', 'AI短剧'], ['37', '明星脸'], ['50', 'AI换脸'],
  ['11', '国产自拍'], ['12', '吃瓜黑料'], ['13', '探花现场'], ['14', '乱伦系列'],
  ['15', '国产av'], ['16', '福利姬'], ['18', '成人主播'], ['19', '无码中字'],
  ['20', 'JAV自拍'], ['21', '中文字幕'], ['22', 'jav无码'], ['24', '欧美大片'],
  ['25', '黑人专区'], ['26', '留学生'], ['27', '港台三级'], ['28', '日韩三级'],
  ['29', '欧美三级'], ['51', '东南亚三级'], ['30', '3D动漫'], ['31', '次元动漫'],
  ['32', '男同GAY'], ['33', '女同百合'], ['34', '伪娘'],
  ['short39', '高燃混剪短视频'], ['short40', '网红达人短视频'], ['short41', '素人自拍短视频'],
  ['short42', '明星大瓜短视频'], ['short43', '反差系列短视频'], ['short44', '原创自拍短视频'],
].map(([type_id, type_name]) => ({type_id, type_name}));

const SUB_IDS = new Set([
  '11', '12', '13', '14', '15', '16', '18', '19', '20', '21', '22', '23',
  '24', '25', '26', '27', '28', '29', '51', '30', '31', '32', '33', '34',
  '36', '37', '50',
]);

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
  for (const m of html.matchAll(/href="(\/video\/play\/(\d+)-1-1\.html)"/g)) {
    const vid = m[2];
    if (seen.has(vid)) continue;
    const seg = html.slice(m.index, m.index + 1200);
    let pic = '', title = '';
    const im = /data-src="([^"]+)"[^>]*alt="([^"]*)"/.exec(seg);
    if (im) { pic = im[1]; title = im[2]; }
    else {
      const im2 = /<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/.exec(seg);
      if (im2 && !im2[1].includes('poster_loading')) { pic = im2[1]; title = im2[2]; }
    }
    if (!pic) continue;
    const du = /<div class="dur[^"]*">([^<]+)<\/div>/.exec(seg);
    seen.add(vid);
    out.push({
      vod_id: vid,
      vod_name: clean(title) || vid,
      vod_pic: abs(pic, base),
      vod_remarks: clean(du?.[1]),
    });
  }
  // 新模板（Categories 分类）：a.nx-card__media + img.nx-card__img
  for (const m of html.matchAll(/href="(\/video\/detail\/(\d+)\.html)"/g)) {
    const vid = m[2];
    if (seen.has(vid)) continue;
    const seg = html.slice(m.index, m.index + 1400);
    const im = /<img[^>]+class="nx-card__img"[^>]*src="([^"]+)"[^>]*alt="([^"]*)"/.exec(seg)
      || /<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/.exec(seg);
    if (!im) continue;
    const du = /<span class="nx-card__dur">([^<]+)<\/span>/.exec(seg);
    seen.add(vid);
    out.push({
      vod_id: vid,
      vod_name: clean(im[2]) || vid,
      vod_pic: abs(im[1], base),
      vod_remarks: clean(du?.[1]),
    });
  }
  for (const m of html.matchAll(/href="(\/short\/video\/id\/(\d+)\.html)"/g)) {
    const vid = `s${m[2]}`;
    if (seen.has(vid)) continue;
    const seg = html.slice(m.index, m.index + 1200);
    const im = /<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/.exec(seg);
    if (!im) continue;
    const du = /<span class="scard-dur">([^<]+)<\/span>/.exec(seg);
    seen.add(vid);
    out.push({
      vod_id: vid,
      vod_name: clean(im[2]) || vid,
      vod_pic: abs(im[1], base),
      vod_remarks: clean(du?.[1]),
    });
  }
  return out;
}

function categoryUrl(tid, page) {
  const p = page > 1 ? page : '';
  if (tid === 'short') {
    return page > 1 ? `${SITE}/short/index/page/${page}.html` : `${SITE}/short/index.html`;
  }
  if (tid.startsWith('short')) {
    const sid = tid.slice(5);
    return page > 1
      ? `${SITE}/short/type/id/${sid}/page/${page}.html`
      : `${SITE}/short/type/id/${sid}.html`;
  }
  if (SUB_IDS.has(tid)) return `${SITE}/video/filtering/${tid}-${p}.html`;
  return page > 1
    ? `${SITE}/video/Categories/${tid}-${page}.html`
    : `${SITE}/video/Categories/${tid}.html`;
}

function pagePattern(tid) {
  if (tid === 'short') return /\/short\/index\/page\/(\d+)\.html/g;
  if (tid.startsWith('short')) return new RegExp(`/short/type/id/${tid.slice(5)}/page/(\\d+)\\.html`, 'g');
  if (SUB_IDS.has(tid)) return new RegExp(`/video/filtering/${tid}-(\\d+)\\.html`, 'g');
  return new RegExp(`/video/Categories/${tid}-(\\d+)\\.html`, 'g');
}

function extractM3u8(html) {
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
  const tid = String(body.id ?? body.tid ?? '11').trim() || '11';
  const {html, base} = await getHtml(req, categoryUrl(tid, page));
  const pages = [...html.matchAll(pagePattern(tid))].map((m) => Number(m[1])).filter(Boolean);
  const pagecount = Math.max(page, ...(pages.length ? pages : [1]));
  return {page, pagecount, limit: 40, total: 40 * pagecount, list: items(html, base)};
}

async function search(req) {
  const body = req?.body || {};
  const wd = clean(body.wd || body.key);
  if (!wd) return {page: 1, pagecount: 1, limit: 40, total: 0, list: []};
  const {html, base} = await getHtml(req, `/search/keyword/wd/${encodeURIComponent(wd)}.html`);
  const list = items(html, base);
  return {page: 1, pagecount: 1, limit: 40, total: list.length, list};
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x ?? '').trim()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    let html = '', base = SITE;
    let name = '', pic = '';
    if (id.startsWith('s')) {
      const r = await getHtml(req, `/short/video/id/${id.slice(1)}.html`);
      html = r.html; base = r.base;
      if (html) {
        const $ = load(html);
        name = clean($('h1').first().text());
        pic = clean($('meta[property="og:image"]').attr('content'));
      }
    } else {
      const r = await getHtml(req, `/video/play/${id}-1-1.html`);
      html = r.html; base = r.base;
      if (html) {
        const $ = load(html);
        name = clean($('h1').first().text());
        pic = clean($('meta[property="og:image"]').attr('content'));
      }
      // 新模板：/video/play/ 无 m3u8 时走 /video/detail/ 并从 JSON-LD 找播放页
      if (!extractM3u8(html)) {
        const d = await getHtml(req, `/video/detail/${id}.html`);
        if (d.html) {
          base = d.base;
          const $ = load(d.html);
          if (!name) name = clean($('h1').first().text());
          if (!pic) pic = clean($('meta[property="og:image"]').attr('content'));
          const target = /"WatchAction"[^}]*?"target":"([^"]+)"/.exec(d.html);
          const playUrl = target ? target[1].replace(/\\\//g, '/') : '';
          if (playUrl) {
            const pr = await getHtml(req, playUrl);
            html = pr.html || html;
            if (pr.html) base = pr.base;
          }
        }
      }
    }
    if (!html) continue;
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
    const {html, base} = await getHtml(inReq, '/video/filtering/11-.html');
    const n = items(html, base).length;
    return n ? {code: 0, msg: `91网址 OK（列表 ${n} 条）`} : {code: 1, msg: '91网址 列表为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || '91网址 检测失败'};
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
