// 蜜汁影视（mizhi18.xyz 7 条线路）—— MacCMS 视频站，HTML 路由（api.php 关闭）。
//
// 链路（2026-12-22 实测，直连无需代理）：
//   /home     分类固定 7 个，list 留空
//   /category GET /index.php/vod/type/id/{tid}.html（page>1 加 /page/{n}.html）
//             → a.sp-card 列表；分页 a[href*="/page/"] 取最大数字
//   /detail   GET /index.php/vod/detail/id/{id}.html → h1 / img / 播放链接
//   /play     GET /index.php/vod/play/id/{id}/sid/1/nid/1.html → player_aaaa JSON 的 url（m3u8 直链）
//   /search   GET /index.php/vod/search.html?wd={词} → li.sp-res 列表
//
// 多域名自动择优：走 website/mizhi.js 的 smart-url（GET 分类页 + 内容校验 +
// 30min DB 记忆 + 慢了对冲 + 故障切换），配置中心 /domain-speed/mizhi 可查看/重测/固定。
// 播放 m3u8 与分片分散在多个 CDN（ergeirfmdfas.com / hsm3.hwzcfz.com /
// dpew.erlgnf.com / tsbfask.com:65），故 play 下发本服务 /hls 代理：
// 展开 master + 分片与 key 全部经 /hls-media 带源站 Referer 抓取，客户端只连本地。
// 站点成人向，与项目 GetAV 同类，仅做通用影视源接口适配。

import {load} from 'cheerio';
import req from '../../util/req.js';
import {assertSafeUrl} from '../../util/safe-url.js';
import {smart} from '../../website/mizhi.js';

const KEY = 'mizhi';
const NAME = '蜜汁影视';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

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

function abs(u, base) {
  if (!u) return '';
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith('//')) return `https:${u}`;
  const b = base || 'https://18811.mizhi18.xyz';
  if (u.startsWith('/')) return `${b}${u}`;
  return `${b}/${u}`;
}

/** 统一走 smart-url：按实时延迟选最快域名，慢了自动对冲下一个，失败自动切换 */
async function fetchHtml(inReq, path, extra = {}) {
  const r = await smart.fetchPage(path, {
    server: inReq?.server,
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Referer: '@origin',
      ...(extra.headers || {}),
    },
    timeout: 12000,
    hedgeAfter: 900,
  });
  return {html: r.body, base: r.base};
}

/** 从 a.sp-card（分类/首页列表）解析 */
function parseCard($, card, base) {
  const a = $(card);
  const href = clean(a.attr('href'));
  const idm = /\/detail\/id\/(\d+)/.exec(href);
  const id = idm ? idm[1] : '';
  if (!id) return null;
  const name = clean(a.attr('title') || a.find('b').first().text());
  const pic = abs(a.find('img').first().attr('src') || a.find('img').first().attr('data-src'), base);
  const remarks = clean(a.find('.sp-card__meta span').first().text());
  return {vod_id: id, vod_name: name, vod_pic: pic, vod_remarks: remarks};
}

/** 从 li.sp-res（搜索结果）解析 */
function parseResult($, row, base) {
  const box = $(row);
  const a = box.find('a[href*="/detail/id/"]').first();
  const idm = /\/detail\/id\/(\d+)/.exec(clean(a.attr('href')));
  if (!idm) return null;
  const id = idm[1];
  const name = clean(box.find('.sp-res__name').first().text());
  const pic = abs(box.find('img').first().attr('src') || box.find('img').first().attr('data-src'), base);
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

async function category(inReq) {
  const body = inReq?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const tid = String(body.id ?? body.tid ?? CLASSES[0].type_id).trim();
  if (!VALID_IDS.has(tid)) {
    return {page, pagecount: page, limit: 20, total: 0, list: []};
  }
  const path = page > 1
    ? `/index.php/vod/type/id/${tid}/page/${page}.html`
    : `/index.php/vod/type/id/${tid}.html`;
  const {html, base} = await fetchHtml(inReq, path);
  const $ = load(html);
  const list = $('a.sp-card').toArray().map((c) => parseCard($, c, base)).filter(Boolean);
  const seen = new Set();
  const uniq = list.filter((x) => !seen.has(x.vod_id) && seen.add(x.vod_id));
  const pagecount = Math.max(page, maxPage($));
  return {page, pagecount, limit: uniq.length, total: 0, list: uniq};
}

async function search(inReq) {
  const body = inReq?.body || {};
  const page = Math.max(1, Number(body.page || body.pg) || 1);
  const wd = clean(body.wd || body.key);
  if (!wd) return {page, pagecount: page, limit: 20, total: 0, list: []};
  const path = `/index.php/vod/search.html?wd=${encodeURIComponent(wd)}${page > 1 ? `&page=${page}` : ''}`;
  const {html, base} = await fetchHtml(inReq, path);
  const $ = load(html);
  const list = $('li.sp-res').toArray().map((r) => parseResult($, r, base)).filter(Boolean);
  const seen = new Set();
  const uniq = list.filter((x) => !seen.has(x.vod_id) && seen.add(x.vod_id));
  return {page, pagecount: Math.max(page, maxPage($)), limit: uniq.length, total: 0, list: uniq};
}

async function detail(inReq) {
  const raw = inReq?.body?.id;
  const ids = (Array.isArray(raw) ? raw : [raw])
    .map((x) => String(x ?? '').trim())
    .filter((x) => /^\d+$/.test(x));
  const out = [];
  for (const id of ids) {
    const {html, base} = await fetchHtml(inReq, `/index.php/vod/detail/id/${id}.html`);
    if (!html) continue;
    const $ = load(html);
    const h1 = clean($('h1').first().text()).replace(/\d+\.\d+$/, '').trim();
    const name = h1 || clean($('a.sp-card').first().attr('title')) || '未知';
    const pic = abs($('img[alt]').first().attr('src') || $('img').first().attr('src'), base);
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

// ─── 服务端 HLS 全链路代理 ────────────────────────────────────────────────
// 本源 m3u8 是 master + 根相对子 playlist，分片/密钥分散在多个 CDN
// （ergeirfmdfas.com / hsm3.hwzcfz.com / dpew.erlgnf.com / tsbfask.com:65），
// 播放器直连时偶发 403 / CORS / 非标准端口 / 超起播超时 → loading failed。
// 代理把 master 展开成单一子 playlist，并把每个分片与 key 都改写到本服务，
// 统一带源站 Referer 抓取；客户端只需请求本地 127.0.0.1 的单一 URL。

function reqOrigin(inReq) {
  const h = inReq?.headers || {};
  const proto = String(h['x-forwarded-proto'] || 'http').split(',')[0].trim() || 'http';
  const host = String(h.host || '127.0.0.1:9988').split(',')[0].trim();
  return `${proto}://${host}`;
}

function urlOrigin(u) {
  try {
    const x = new URL(String(u));
    return `${x.protocol}//${x.host}/`;
  } catch { return ''; }
}

function mediaProxyUrl(origin, target, ref, sid) {
  return `${origin}/spider/mizhi/3/hls-media?url=${encodeURIComponent(target)}&ref=${encodeURIComponent(ref)}&sid=${encodeURIComponent(sid)}`;
}

/** 拉取 m3u8 清单（小文件，直连即可） */
async function fetchUpstream(url, ref, extra = {}) {
  await assertSafeUrl(url, {allowPrivate: true, allowLoopback: false});
  const headers = {
    'User-Agent': UA,
    Accept: '*/*',
    ...(ref ? {Referer: ref} : {}),
    ...(extra.headers || {}),
  };
  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await req.get(url, {
        headers: i === 0 ? headers : {...headers, Referer: urlOrigin(url)},
        timeout: extra.timeout || 15000,
        responseType: extra.responseType || 'text',
        validateStatus: (s) => s >= 200 && s < 400,
        transformResponse: extra.responseType === 'arraybuffer' ? undefined : [(x) => x],
      });
      return r;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

// ── 分片加速：优选出口 + 后台预取缓存 ────────────────────────────────────────
// 实测该站 CDN 直连单片 4~9.7s（而每片仅对应 3~4.8s 画面），Karing 3066 出口
// 仅 1.5~2.5s；再配合后台预取，把上游抖动完全抹平在缓冲里。
const PROXY_PORTS = [3066, 3067, 3065];
let exitState = {port: 3066, at: Date.now(), fails: 0};
const SEG_CACHE = new Map();   // url -> {buf, ct, at}
const PLAYLISTS = new Map();   // sid -> {urls: [], at}
const INFLIGHT = new Map();    // url -> Promise
let sidSeq = 0;
const CACHE_MAX = 80;          // 约 30MB 上限
const CACHE_TTL = 5 * 60 * 1000;

function cachePut(url, data) {
  const now = Date.now();
  for (const [k, v] of SEG_CACHE) {
    if (now - v.at > CACHE_TTL) SEG_CACHE.delete(k);
  }
  SEG_CACHE.delete(url);
  SEG_CACHE.set(url, {buf: data.buf, ct: data.ct, at: now});
  while (SEG_CACHE.size > CACHE_MAX) SEG_CACHE.delete(SEG_CACHE.keys().next().value);
}

function proxyCfg(port) {
  return port ? {host: '127.0.0.1', port, protocol: 'http'} : false;
}

/** 分片 / key：按出口优先级尝试并记住最快可用出口，失败自动降级 */
async function fetchSegment(url, ref, extra = {}) {
  await assertSafeUrl(url, {allowPrivate: true, allowLoopback: false});
  const headers = {
    'User-Agent': UA,
    Accept: '*/*',
    ...(ref ? {Referer: ref} : {}),
    ...(extra.headers || {}),
  };
  const candidates = [...new Set([exitState.port, ...PROXY_PORTS, null])];
  let lastErr;
  for (const port of candidates) {
    try {
      const r = await req.get(url, {
        headers,
        proxy: proxyCfg(port),
        timeout: extra.timeout || 9000,
        responseType: 'arraybuffer',
        validateStatus: (s) => s >= 200 && s < 400,
        transformResponse: undefined,
      });
      exitState = {port, at: Date.now(), fails: 0};
      return {buf: Buffer.from(r.data), ct: r.headers?.['content-type'] || 'application/octet-stream'};
    } catch (e) {
      lastErr = e;
      if (exitState.port === port) {
        exitState.fails += 1;
        if (exitState.fails >= 2) exitState = {port: null, at: 0, fails: 0};
      }
    }
  }
  throw lastErr;
}

/** 带去重的后台预取（并发有限，静默失败） */
function prefetch(url, ref) {
  if (SEG_CACHE.has(url) || INFLIGHT.has(url)) return;
  const p = fetchSegment(url, ref)
    .then((d) => cachePut(url, d))
    .catch(() => { /* 交由客户端请求时再实时拉 */ })
    .finally(() => INFLIGHT.delete(url));
  INFLIGHT.set(url, p);
}

function prefetchWindow(sid, from, count = 6) {
  const pl = PLAYLISTS.get(sid);
  if (!pl) return;
  if (Date.now() - pl.at > CACHE_TTL) { PLAYLISTS.delete(sid); return; }
  for (const u of pl.urls.slice(from, from + count)) prefetch(u, pl.ref);
}

/** 展开 master 并把所有子 m3u8 / 分片 / key 改写成服务端代理地址 */
async function hlsHandler(inReq, reply) {
  const raw = String(inReq?.query?.url || '').trim();
  if (!raw) return reply.code(400).send('missing url');
  let m3u8Url = raw;
  try { await assertSafeUrl(m3u8Url, {allowPrivate: true, allowLoopback: false}); }
  catch { return reply.code(400).send('blocked url'); }
  const ref = String(inReq?.query?.ref || '').trim() || urlOrigin(m3u8Url);
  const origin = reqOrigin(inReq);
  const sid = `m${++sidSeq}`;

  try {
    let text = String((await fetchUpstream(m3u8Url, ref)).data || '');
    if (!text.includes('#EXTM3U')) return reply.code(502).send('invalid playlist');
    // master playlist：取第一条子流展开，避免客户端再处理根相对路径
    if (/#EXT-X-STREAM-INF/i.test(text)) {
      const lines = text.replace(/\r\n/g, '\n').split('\n');
      let sub = '';
      for (let i = 0; i < lines.length; i++) {
        if (/^#EXT-X-STREAM-INF/i.test(lines[i])) {
          for (let j = i + 1; j < lines.length; j++) {
            const t = lines[j].trim();
            if (t && !t.startsWith('#')) { sub = new URL(t, m3u8Url).toString(); break; }
          }
          if (sub) break;
        }
      }
      if (!sub) return reply.code(502).send('no variant stream');
      text = String((await fetchUpstream(sub, ref)).data || '');
      m3u8Url = sub;
    }
    const out = [];
    const segUrls = [];
    const keyUrls = [];
    for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
      const t = line.trim();
      if (!t) continue;
      if (t.startsWith('#')) {
        out.push(line.replace(/URI="([^"]+)"/i, (_all, uri) => {
          let abs;
          try { abs = new URL(uri, m3u8Url).toString(); } catch { return _all; }
          keyUrls.push(abs);
          return `URI="${mediaProxyUrl(origin, abs, ref, sid)}"`;
        }));
      } else {
        let abs;
        try { abs = new URL(t, m3u8Url).toString(); } catch { continue; }
        segUrls.push(abs);
        out.push(mediaProxyUrl(origin, abs, ref, sid));
      }
    }
    if (out[0] !== '#EXTM3U') out.unshift('#EXTM3U');
    // 记录分片序列，启动后台预取（客户端起播前即可备好前几片及 AES key）
    PLAYLISTS.set(sid, {urls: [...keyUrls, ...segUrls], ref, at: Date.now()});
    while (PLAYLISTS.size > 20) PLAYLISTS.delete(PLAYLISTS.keys().next().value);
    setImmediate(() => prefetchWindow(sid, 0, 6));
    return reply
      .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
      .header('Access-Control-Allow-Origin', '*')
      .header('Cache-Control', 'public, max-age=15')
      .send(out.join('\n'));
  } catch (e) {
    console.warn('[mizhi.hls] failed:', e?.message || e);
    return reply.code(502).send('upstream failed');
  }
}

/** 分片 / AES key 缓存透传代理：命中预取缓存秒回，未命中走优选出口并继续预取后续 */
async function hlsMediaHandler(inReq, reply) {
  const raw = String(inReq?.query?.url || '').trim();
  const ref = String(inReq?.query?.ref || '').trim();
  const sid = String(inReq?.query?.sid || '').trim();
  if (!raw) return reply.code(400).send('missing url');
  try { await assertSafeUrl(raw, {allowPrivate: true, allowLoopback: false}); }
  catch { return reply.code(400).send('blocked url'); }
  const range = inReq?.headers?.range;
  const sendBuf = (buf, ct, cached) => {
    reply
      .header('Content-Type', ct)
      .header('Access-Control-Allow-Origin', '*')
      .header('Accept-Ranges', 'bytes')
      .header('X-Mizhi-Cache', cached ? 'hit' : 'miss');
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (m) {
        const start = m[1] ? Number(m[1]) : 0;
        const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
        if (start <= end && start < buf.length) {
          const slice = buf.subarray(start, end + 1);
          reply.code(206).header('Content-Range', `bytes ${start}-${end}/${buf.length}`);
          return reply.send(slice);
        }
      }
    }
    return reply.send(buf);
  };
  try {
    const hit = SEG_CACHE.get(raw);
    if (hit && Date.now() - hit.at < CACHE_TTL) {
      // 命中后继续向后滚动预取
      const pl = PLAYLISTS.get(sid);
      if (pl) {
        const idx = pl.urls.indexOf(raw);
        if (idx >= 0) setImmediate(() => prefetchWindow(sid, idx + 1, 6));
      }
      return sendBuf(hit.buf, hit.ct, true);
    }
    // 始终拉完整分片再缓存，Range 由 sendBuf 本地切片，避免缓存半片
    const data = await fetchSegment(raw, ref);
    cachePut(raw, data);
    const pl = PLAYLISTS.get(sid);
    if (pl) {
      const idx = pl.urls.indexOf(raw);
      if (idx >= 0) setImmediate(() => prefetchWindow(sid, idx + 1, 6));
    }
    return sendBuf(data.buf, data.ct, false);
  } catch (e) {
    console.warn('[mizhi.hls-media] failed:', e?.message || e);
    return reply.code(502).send('upstream failed');
  }
}

/** 播放页 player_aaaa JSON 取 url，并包装成本服务 HLS 代理 */
async function play(inReq) {
  const body = inReq?.body || {};
  const raw = String(body.id ?? '').trim();
  // detail 下发 "vid_sid_nid"；也兼容直接传纯数字 id
  const parts = raw.split('_');
  const vid = clean(body.vid) || parts[0] || '';
  const sid = parts[1] || '1';
  const nid = parts[2] || '1';
  const header = {Referer: 'https://18811.mizhi18.xyz/', 'User-Agent': UA};
  if (!/^\d+$/.test(vid)) return {parse: 0, url: '', header, message: '缺少视频 id'};
  const path = `/index.php/vod/play/id/${vid}/sid/${sid}/nid/${nid}.html`;
  const {html, base} = await fetchHtml(inReq, path);
  header.Referer = `${base}/`;
  // 从 player_aaaa JSON 精确取 url（避免误抓 maccms.url 配置）
  let url = '';
  const p = /player_aaaa\s*=\s*(\{[^;]+\})/.exec(html);
  if (p) {
    try {
      const j = JSON.parse(p[1]);
      const u = String(j.url || '').replace(/\\\//g, '/');
      if (u && /^https?:\/\//i.test(u) && /m3u8|mp4/i.test(u)) url = u;
    } catch { /* ignore */ }
  }
  // 兜底：正文里 .m3u8 直链
  if (!url) {
    const m = /(https?:\\?\/\\?\/[^"'\s]+?\.m3u8[^"'\s]*)/.exec(html);
    if (m) url = m[1].replace(/\\\//g, '/');
  }
  if (!url) return {parse: 0, url: '', header, message: '播放地址解析失败'};
  // 全部走服务端 HLS 代理：展开 master + 分片/key 统一带源站 Referer 取，
  // 客户端无需处理跨域/Referer/非标准端口，直接播本地单一 URL
  return {
    parse: 0,
    url: `${reqOrigin(inReq)}/spider/mizhi/3/hls?url=${encodeURIComponent(url)}`,
    header: {'User-Agent': UA},
  };
}

async function test(inReq) {
  const {html} = await fetchHtml(inReq, '/index.php/vod/type/id/44.html');
  const $ = load(html);
  const n = $('a.sp-card').length;
  return n ? {code: 0, msg: `蜜汁影视 OK（列表 ${n} 条）`} : {code: 1, msg: '蜜汁影视 列表为空，站点可能改版'};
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
    fastify.get('/hls-media', hlsMediaHandler);
  },
};
