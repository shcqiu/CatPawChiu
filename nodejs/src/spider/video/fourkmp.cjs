"use strict";
// 4KMP —— 本地 Node 猫源（打包台格式）
// 源站：https://4k-av.com
// 2026-12-07 修订：站点改版为「语言前缀 + 新搜索参数 + 选集页」结构
//   * 列表：/{movie|tv|av}/page-N.html（N=1 为最新；页面底部 Page No. X/Y 给总页数）
//   * 搜索：/s?u=<关键词>（旧版 /s?z= 已废弃）
//   * 详情：/tv/<id>-<slug>/ 或 /movie/<id>-<slug>/，直链在 <source src="...m3u8">
//   * 剧集：详情页 #rtlist 是该剧的分集导航，逐集有独立详情页
// 打包台格式：CommonJS + 只用 Node 内置模块，不 import ../../util/req.js，不用 cheerio。
const http = require('node:http');
const https = require('node:https');

const HOST = String(process.env.FOURKMP_HOST || 'https://4k-av.com').replace(/\/+$/, '');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const UA_APPLE = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const PER_PAGE = 24;

const pageOf = (b) => {
  const raw = b && (b.pg != null ? b.pg : b.page != null ? b.page : b.pageNum);
  const n = Math.floor(Number(raw || 1));
  return Number.isFinite(n) && n > 0 ? n : 1;
};
const idOf = (b) => {
  if (b == null) return '';
  const raw = b.id != null ? b.id
    : b.play != null ? b.play
      : b.playUrl != null ? b.playUrl
        : b.play_url != null ? b.play_url
          : b.playId != null ? b.playId
            : b.ids != null ? b.ids
              : b.vod_id != null ? b.vod_id
                : b.url != null ? b.url
                  : b.input;
  return String(Array.isArray(raw) ? (raw[0] == null ? '' : raw[0]) : raw == null ? '' : raw).trim();
};
const argOf = (b, keys, dflt) => {
  for (const k of keys) {
    const v = b && b[k];
    if (v != null && String(v) !== '') return String(Array.isArray(v) ? v[0] : v);
  }
  return dflt;
};
function abs(u, base) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return 'https:' + s;
  try { return new URL(s, base || HOST).toString(); } catch { return s; }
}
function strip(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// —— 极简 Cookie 罐：源站用 langID 决定语言，保留会话可少踩一次跳转 ——
const cookieJar = new Map(); // hostname -> Map(name -> value)
function cookieHeader(u) {
  try {
    const host = new URL(u).hostname;
    const m = cookieJar.get(host);
    if (!m || !m.size) return '';
    return [...m.entries()].map(([k, v]) => k + '=' + v).join('; ');
  } catch { return ''; }
}
function storeCookies(u, setCookie) {
  if (!setCookie) return;
  try {
    const host = new URL(u).hostname;
    if (!cookieJar.has(host)) cookieJar.set(host, new Map());
    const m = cookieJar.get(host);
    for (const line of [].concat(setCookie)) {
      const kv = String(line).split(';')[0];
      const i = kv.indexOf('=');
      if (i > 0) m.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
  } catch { /* 忽略 */ }
}

function request(url, opt) {
  opt = opt || {};
  const method = opt.method || 'GET';
  const headers = Object.assign({}, opt.headers || {});
  const body = opt.body == null ? null : Buffer.isBuffer(opt.body) ? opt.body : Buffer.from(String(opt.body), 'utf8');
  const timeout = opt.timeout || 20000;
  const redirect = opt.redirect || 0;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const lib = u.protocol === 'https:' ? https : http;
    const h = Object.assign({}, headers);
    const ck = cookieHeader(url);
    if (ck) h['Cookie'] = h['Cookie'] ? h['Cookie'] + '; ' + ck : ck;
    if (body) h['Content-Length'] = body.length;
    const req = lib.request(u, { method, headers: h, timeout }, (res) => {
      storeCookies(url, res.headers['set-cookie']);
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc && redirect < 5) {
        res.resume();
        const next = new URL(loc, u).href;
        const nextHeaders = Object.assign({}, headers);
        if (nextHeaders['Referer']) nextHeaders['Referer'] = next;
        resolve(request(next, { method: method === 'POST' ? 'GET' : method, headers: nextHeaders, timeout, redirect: redirect + 1 }));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), url: u.href }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout ' + u.host)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 403 / 429 / 5xx 多半是源站风控或限流：退避重试，仍失败就给一句能看懂的错
async function getHtml(url, ua, attempt) {
  const maxTry = attempt == null ? 3 : attempt;
  let last = '';
  for (let i = 0; i < maxTry; i++) {
    const r = await request(url, {
      headers: {
        'User-Agent': ua || UA,
        Referer: HOST + '/',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (r.status === 200) return r.body.toString('utf8');
    last = 'HTTP ' + r.status + ' ' + url;
    if (r.status === 403 || r.status === 429 || r.status >= 500) {
      if (i < maxTry - 1) { await sleep(700 * (i + 1)); continue; }
      throw new Error(last + '（源站风控/限流，换出口 IP 或稍后重试）');
    }
    throw new Error(last);
  }
  throw new Error(last);
}

function parseList(html) {
  const list = [];
  const parts = String(html || '').split(/<div class="NTMitem"[^>]*>/).slice(1);
  for (const chunk of parts) {
    const href = (/<div class="title">\s*<a[^>]*href="([^"]+)"/.exec(chunk) || /href="([^"]+)"/.exec(chunk) || [])[1] || '';
    const name = (/<h2[^>]*>([^<]*)<\/h2>/.exec(chunk) || [])[1] || '';
    const pic = (/<img[^>]*src="([^"]+)"/.exec(chunk) || [])[1] || '';
    if (!href || !name) continue;
    const res = (/<label title="Resolution">([^<]*)<\/label>/.exec(chunk) || [])[1] || '';
    const year = (/<label title="Years">([^<]*)<\/label>/.exec(chunk) || [])[1] || '';
    const remarks = [res, year].filter(Boolean).join(' · ');
    list.push({ vod_id: abs(href), vod_name: strip(name), vod_pic: abs(pic), vod_remarks: remarks });
  }
  return list;
}

function pageInfo(html) {
  const m = /Page No\.\s*(\d+)\s*\/\s*(\d+)/.exec(String(html || ''));
  if (!m) return { page: 1, pagecount: 1 };
  return { page: Number(m[1]) || 1, pagecount: Number(m[2]) || 1 };
}

async function fetchList(tid, page) {
  // page-1.html 与 /tid/ 等价；两者都试，避免某一版被临时拦
  const candidates = [HOST + '/' + tid + '/page-' + page + '.html'];
  if (page === 1) candidates.push(HOST + '/' + tid + '/');
  let lastErr = null;
  for (const url of candidates) {
    try {
      const html = await getHtml(url);
      return { html, url };
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('列表获取失败');
}

async function home() {
  const classList = [
    { type_id: 'movie', type_name: '电影' },
    { type_id: 'tv', type_name: '剧集' },
  ];
  let list = [];
  try {
    const { html } = await fetchList('movie', 1);
    list = parseList(html);
  } catch (e) {
    // 首屏拿不到不阻塞分类，交给 category 再报错
    list = [];
  }
  return { class: classList, filters: {}, list };
}

async function category(b) {
  const page = pageOf(b);
  const tid = argOf(b, ['tid', 'type_id', 'id'], 'movie');
  const { html } = await fetchList(tid, page);
  const list = parseList(html);
  const info = pageInfo(html);
  const pagecount = info.pagecount || (list.length ? page + 1 : page);
  return {
    page,
    pagecount,
    limit: PER_PAGE,
    total: pagecount * PER_PAGE,
    list,
  };
}

function parseEpisodes(html, pageUrl) {
  const rt = (/<ul id="rtlist">([\s\S]*?)<\/ul>/.exec(html) || [])[1] || '';
  if (!rt) return [];
  const out = [];
  const re = /<li>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = re.exec(rt))) {
    const li = m[1];
    const href = (/<a[^>]*href="([^"]+)"/.exec(li) || [])[1] || '';
    const label = (/<span[^>]*>([^<]*)<\/span>/.exec(li) || [])[1] || '';
    const title = (/<img[^>]*alt="([^"]*)"/.exec(li) || [])[1] || label || '播放';
    const url = href ? abs(href, pageUrl) : pageUrl;
    if (!url) continue;
    out.push({ label: strip(label || title), url });
  }
  // 去重（当前集没有 a 标签，href 回落到本页）
  const seen = new Set();
  return out.filter((e) => {
    const k = e.label + '|' + e.url;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function detail(b) {
  const ids = Array.isArray(b && b.id) ? b.id : [idOf(b)];
  const list = [];
  for (const id of ids.filter(Boolean)) {
    const url = abs(id);
    const html = await getHtml(url, UA_APPLE);
    const name = ((/<div class="MainTitle"[^>]*title="([^"]*)"/.exec(html) || [])[1] || '')
      || ((/<div class="MainTitle"[^>]*>([^<]*)</.exec(html) || [])[1] || '')
      || ((/<div id="tophead"><h1[^>]*>([^<]*)</.exec(html) || [])[1] || '')
      || ((/<h1[^>]*>([^<]*)<\/h1>/.exec(html) || [])[1] || '');
    const pic = ((/<div id="MainContent_poster"[^>]*>[\s\S]*?<img[^>]*src="([^"]+)"/.exec(html) || [])[1] || '')
      || ((/<img[^>]*src="([^"]*poster[^"]*)"/.exec(html) || [])[1] || '');
    const desc = strip((/<div class="videodesc[^"]*">([\s\S]*?)<\/div>/.exec(html) || [])[1] || '');
    const source = ((/<source[^>]*src="([^"]+)"/.exec(html) || [])[1] || '');
    const quality = /\/4K\//i.test(source) ? '4K' : /1080P/i.test(source) ? '1080P' : /720P/i.test(source) ? '720P' : (source ? '播放' : '');

    const eps = parseEpisodes(html, url);
    let plays = [];
    if (eps.length > 1) {
      // 剧集：每个分集一条，点进去再取该集的 <source>
      plays = eps.map((e) => (e.label || '播放') + '$' + e.url);
    } else if (source) {
      plays = [(quality || '播放') + '$' + abs(source, url)];
    } else if (eps.length === 1) {
      plays = [(eps[0].label || '播放') + '$' + eps[0].url];
    }

    list.push({
      vod_id: id,
      vod_name: strip(name),
      vod_pic: abs(pic, url),
      vod_content: desc,
      vod_remarks: quality || (eps.length > 1 ? eps.length + '集' : ''),
      vod_play_from: '4KMP',
      vod_play_url: plays.join('#'),
    });
  }
  return { list };
}

async function play(b) {
  const id = idOf(b);
  if (!id) return { parse: 1, url: '' };
  if (/\.m3u8|\.mp4/i.test(id)) {
    return { parse: 0, url: id, header: { 'User-Agent': UA, Referer: HOST + '/' } };
  }
  const html = await getHtml(abs(id), UA_APPLE);
  const src = ((/<source[^>]*src="([^"]+)"/.exec(html) || [])[1] || '');
  if (src) return { parse: 0, url: abs(src, id), header: { 'User-Agent': UA, Referer: id } };
  return { parse: 1, url: id, header: {} };
}

async function search(b) {
  const page = pageOf(b);
  const wd = argOf(b, ['wd', 'keyword', 'key', 'searchKey'], '');
  if (!wd) return { page, pagecount: 1, limit: PER_PAGE, total: 0, list: [] };
  // 站点改版：搜索参数从 z 改成 u（GET 表单 name="u"，action=/s）
  const html = await getHtml(HOST + '/s?u=' + encodeURIComponent(wd));
  const list = parseList(html);
  const pi = pageInfo(html);
  const p = Math.max(1, Number(pi.page) || page);
  return { page: p, pagecount: Math.max(p, Number(pi.pagecount) || (list.length ? p + 1 : 1)), limit: PER_PAGE, total: list.length ? Math.max(list.length, (p - 1) * PER_PAGE + list.length) : 0, list };
}

const meta = {
  key: 'fourkmp',
  name: '4KMP',
  type: 3,
  searchable: 1,
  quickSearch: 1,
  filterable: 1,
};

module.exports = {
  meta,
  api: async (fastify) => {
    fastify.post('/init', async () => ({}));
    fastify.post('/home', async () => home());
    fastify.post('/category', async (req) => category(req.body || {}));
    fastify.post('/search', async (req) => search(req.body || {}));
    fastify.post('/detail', async (req) => detail(req.body || {}));
    fastify.post('/play', async (req) => play(req.body || {}));
  },
};
