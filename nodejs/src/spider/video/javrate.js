// JavRate（www.javrate.com）—— Bootstrap + Cloudflare Managed Challenge 的中文 AV 站。
// Node 原生 TLS 指纹一律 403，页面请求走 tools/javrate-cf-bridge.py（curl_cffi Chrome 指纹 + 会话复用）。
// 详情页 JSON-LD 给 embedUrl（/player?url=...），播放器页生成限时签名 m3u8；
// 签名 URL 的 master/子清单/分片必须带 query，因此播放统一走 createHlsProxy 展开并改写为绝对路径。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配；归「十八」分类受「陌上尘」隐藏按钮控制。

import {load} from 'cheerio';
import {reqOrigin} from '../../util/hls-proxy.js';
import {fetchPage} from '../../util/javrate-cf.js';

const KEY = 'javrate';
const NAME = 'JavRate';
const SITE = 'https://www.javrate.com';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HEADERS = {
  'User-Agent': UA,
  Referer: `${SITE}/`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
};

const CLASSES = [
  ['1', '最新', '/xg7kln/movie/new'],
  ['2', '无码', '/menu/uncensored'],
  ['3', '有码', '/gers78/menu/censored'],
  ['4', '国产', '/menu/chinese'],
  ['5', '热门', '/t1wj9o/best'],
  ['6', '中文字幕', '/9gd44z/movie/subtitle'],
  ['7', '去码', '/movie/demosaic'],
].map(([type_id, type_name, path]) => ({type_id, type_name, path}));
const CLASS_MAP = new Map(CLASSES.map((c) => [c.type_id, c]));

function clean(v) {
  return String(v ?? '').replace(/\s+/g, ' ').trim();
}

function abs(u) {
  const s = clean(u);
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return `https:${s}`;
  return `${SITE}${s.startsWith('/') ? '' : '/'}${s}`;
}

async function getHtml(path) {
  // 不覆盖请求头：curl_cffi 默认 Chrome 头与 TLS 指纹一致，手动改头会触发 CF 403
  const r = await fetchPage(path, {timeout: 22});
  return r.data || '';
}

/** 兼容新旧两套卡片模板：mg-item.mg-card / mgn-item / col-md-4 */
function items(html) {
  const $ = load(html);
  const out = [];
  const seen = new Set();
  $('a.movie-card-link[href*="/movie/detail/"]').each((_, el) => {
    const href = clean($(el).attr('href'));
    const id = /^\/movie\/detail\/([^/]+)\.html/.exec(href)?.[1] || href;
    if (!id || seen.has(id)) return;
    const title = clean($(el).attr('title') || $(el).find('img').attr('alt') || '');
    let pic = clean($(el).find('img').attr('src') || $(el).find('img').attr('data-src') || '');
    if (!pic) {
      const ss = clean($(el).find('source[srcset]').first().attr('srcset') || '');
      pic = clean(ss.split(',')[0].split(/\s+/)[0]);
    }
    const card = $(el).closest('.mg-item, .mgn-item, .col-md-4');
    const rk = clean(card.find('[class*="badge--duration"]').first().text() || '');
    seen.add(id);
    out.push({
      vod_id: id,
      vod_name: title || id,
      vod_pic: abs(pic),
      vod_remarks: rk,
    });
  });
  return out;
}

/** 从分页按钮提取分页模板与总页数（如 /movie/new/2-2-2 → /movie/new/2-2-{pg}） */
function pagination(html, page) {
  const $ = load(html);
  const hrefs = $('.pagination-btn[href]').toArray().map((el) => clean($(el).attr('href'))).filter(Boolean);
  const nums = hrefs.map((h) => Number(/-(\d+)\/?$/.exec(h)?.[1] || 0)).filter(Boolean);
  const info = clean($('.pagination-info').text() || $('[data-page-info]').attr('data-page-info') || '');
  const total = Number(/共\s*(\d+)\s*頁?页?/.exec(info)?.[1] || 0);
  const pagecount = Math.max(page, total, ...(nums.length ? nums : [1]));
  let template = '';
  for (const h of hrefs) {
    if (/-(\d+)\/?$/.test(h)) {
      template = h.replace(/-\d+\/?$/, '-{pg}');
      break;
    }
  }
  return {template, pagecount};
}

async function home() {
  return {
    class: CLASSES.map(({type_id, type_name}) => ({type_id, type_name})),
    filters: Object.fromEntries(CLASSES.map((c) => [c.type_id, []])),
    list: [],
  };
}

async function category(req) {
  const body = req?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const tid = String(body.id ?? body.tid ?? '1').trim() || '1';
  const cls = CLASS_MAP.get(tid) || CLASSES[0];
  let html = await getHtml(cls.path);
  let list = items(html);
  let {template, pagecount} = pagination(html, page);
  if (page > 1 && template) {
    html = await getHtml(template.replace('{pg}', String(page)));
    list = items(html);
    pagecount = pagination(html, page).pagecount || pagecount;
  }
  return {page, pagecount, limit: list.length || 40, total: (list.length || 40) * pagecount, list};
}

async function search(req) {
  const body = req?.body || {};
  const wd = clean(body.wd || body.key);
  if (!wd) return {page: 1, pagecount: 1, limit: 20, total: 0, list: []};
  const html = await getHtml(`/search/${encodeURIComponent(wd)}`);
  const list = items(html);
  return {page: 1, pagecount: 1, limit: 20, total: list.length, list};
}

/** play 阶段展开好的清单缓存（sid -> m3u8 文本），避免二次请求签名 URL 触发 CDN 指纹绑定 */
const PLAYLIST_CACHE = new Map();
let sidSeq = 0;

/** 把 player 页地址编进播放 id，避免依赖进程内缓存（跨重启稳定） */
function encodePlayId(embedUrl) {
  return 'jw_' + Buffer.from(embedUrl, 'utf8').toString('base64url');
}
function decodePlayId(id) {
  const s = clean(id);
  if (s.startsWith('jw_')) {
    try { return Buffer.from(s.slice(3), 'base64url').toString('utf8'); } catch { return ''; }
  }
  if (/^\/player\?/.test(s)) return abs(s);
  return /^https?:\/\//i.test(s) ? s : '';
}

function jsonLd(html) {
  for (const m of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const o = JSON.parse(m[1].trim());
      const arr = Array.isArray(o) ? o : [o];
      for (const x of arr) if (x && (x.embedUrl || x.contentUrl)) return x;
    } catch { /* ignore */ }
  }
  return {};
}

async function detail(req) {
  const raw = req?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw]).map((x) => String(x ?? '').trim()).filter(Boolean);
  const out = [];
  for (const id of ids) {
    const html = await getHtml(`/movie/detail/${encodeURIComponent(id)}.html`);
    if (!html || html.includes('Just a moment')) continue;
    const $ = load(html);
    const ld = jsonLd(html);
    const name = clean(ld.name || $('meta[property="og:title"]').attr('content') || $('title').first().text().replace(/\s*\|\s*Javrate\s*$/i, '')) || id;
    const pic = abs(ld.thumbnailUrl || $('meta[property="og:image"]').attr('content') || '');
    let embedUrl = '';
    if (ld.embedUrl) embedUrl = abs(String(ld.embedUrl).replace(/\\u0026/g, '&'));
    if (!embedUrl) {
      const em = /"embedUrl"\s*:\s*"([^"]+)"/.exec(html);
      if (em) embedUrl = abs(em[1].replace(/\\u0026/g, '&'));
    }
    out.push({
      vod_id: id,
      vod_name: name,
      vod_pic: pic,
      vod_play_from: embedUrl ? '正片' : '',
      vod_play_url: embedUrl ? `正片$${encodePlayId(embedUrl)}` : '',
    });
  }
  return {list: out};
}

/**
 * 播放器页取限时签名 m3u8，在 play 阶段一次性展开 master → 子清单并缓存。
 * CDN 签名 token 绑定首次请求的 TLS 指纹，所以清单必须由同一 HTTP 栈连续取完；
 * 展开后的分片全部是带签名的绝对 URL，客户端直连 CDN 拉分片（不经服务端中转）。
 */
async function play(inReq) {
  const id = String(inReq?.body?.id ?? '').trim();
  const embedUrl = decodePlayId(id);
  if (!embedUrl) return {parse: 0, url: '', header: HEADERS, message: '播放地址解析失败'};
  const get = async (u) => {
    const r = await fetch(u, {
      headers: {'User-Agent': UA, Accept: '*/*'},
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.text();
  };
  try {
    const html = await getHtml(embedUrl);
    const urls = [...html.matchAll(/https:\/\/cloud-hot-[^\s"'<>]+\.m3u8\?[^\s"'<>]+/g)]
      .map((m) => m[0].replace(/&amp;/g, '&'));
    const signed = urls.find((u) => /playlist\.m3u8/.test(u)) || urls[0];
    if (!signed) return {parse: 0, url: '', header: HEADERS, message: '未找到签名播放地址'};
    let text = await get(signed);
    let base = signed;
    if (/#EXT-X-STREAM-INF/i.test(text)) {
      const q = new URL(signed).search;
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      let sub = '';
      for (let i = 0; i < lines.length; i++) {
        if (/^#EXT-X-STREAM-INF/i.test(lines[i])) {
          for (let j = i + 1; j < lines.length; j++) {
            const t = lines[j].trim();
            if (t && !t.startsWith('#')) {
              sub = new URL(t, base).toString();
              if (!sub.includes('?')) sub += q;
              break;
            }
          }
          if (sub) break;
        }
      }
      if (!sub) return {parse: 0, url: '', header: HEADERS, message: '未找到子播放清单'};
      text = await get(sub);
      base = sub;
    }
    if (!text.includes('#EXTM3U')) return {parse: 0, url: '', header: HEADERS, message: '无效播放清单'};
    const q = new URL(base).search;
    const withQuery = (u) => (u.includes('?') || !q ? u : u + q);
    const out = [];
    for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('#')) {
        out.push(line.replace(/URI="([^"]+)"/i, (_all, uri) => {
          try { return `URI="${withQuery(new URL(uri, base).toString())}"`; }
          catch { return _all; }
        }));
      } else {
        try { out.push(withQuery(new URL(t, base).toString())); }
        catch { /* skip */ }
      }
    }
    if (out[0] !== '#EXTM3U') out.unshift('#EXTM3U');
    const sid = `j${++sidSeq}`;
    PLAYLIST_CACHE.set(sid, {text: out.join('\n'), at: Date.now()});
    while (PLAYLIST_CACHE.size > 60) PLAYLIST_CACHE.delete(PLAYLIST_CACHE.keys().next().value);
    return {parse: 0, url: `${reqOrigin(inReq)}/spider/${KEY}/3/hls?sid=${sid}`, header: HEADERS};
  } catch (e) {
    return {parse: 0, url: '', header: HEADERS, message: e?.message || '播放地址解析失败'};
  }
}

/** 返回 play 阶段展开并缓存好的 m3u8（全绝对签名 URL） */
async function hlsHandler(inReq, reply) {
  const sid = String(inReq?.query?.sid || '').trim();
  const hit = PLAYLIST_CACHE.get(sid);
  if (!hit || Date.now() - hit.at > 30 * 60 * 1000) return reply.code(404).send('playlist expired');
  return reply
    .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
    .header('Access-Control-Allow-Origin', '*')
    .header('Cache-Control', 'public, max-age=15')
    .send(hit.text);
}

async function test(inReq) {
  try {
    const html = await getHtml('/xg7kln/movie/new');
    const n = items(html).length;
    return n ? {code: 0, msg: `JavRate OK（列表 ${n} 条）`} : {code: 1, msg: 'JavRate 列表为空，站点可能改版'};
  } catch (e) {
    return {code: 1, msg: e?.message || 'JavRate 检测失败'};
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
    fastify.get('/hls', hlsHandler);
  },
};
