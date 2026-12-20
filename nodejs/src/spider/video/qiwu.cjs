"use strict";
// 七五网（75）—— 本地 Node 猫源（打包台格式）
// 主域名：https://www.xn--7gqrnv16j.com/（punycode = 七五网）
// 备用多域名：https://www.75dvd.com/ 、https://www.75mkv.com/ 、https://www.75avi.com/（同一站点）
//   可用 QIWU_HOST 覆盖，多个域名用英文逗号分隔，例如：
//     QIWU_HOST=https://www.75dvd.com,https://www.75mkv.com
// 站点形态：MacCMS + pianku 模板
//   * 首页 /                      首页推荐
//   * 分类 /vt/<tid>.html         第 1 页；/vt/<tid>-<page>.html 第 N 页（每页 42 条）
//   * 详情 /mv/<id>.html          h1 标题、.img>img 海报、ul.player 分组即线路、每集 /py/<id>-<sid>-<nid>.html
//   * 播放 /py/<id>-<sid>-<nid>.html   页内 var player_aaaa={...} 的 url 字段就是 m3u8 直链
//   * 搜索 /vs/-------------.html?wd=  站点开了 MacCMS 搜索验证（系统安全验证 + 图形验证码），
//                                    未通过验证前只回验证页；/index.php、/ajax 路径被 Cloudflare 403，/api.php/provide/vod/ 回 closed
//                                     因此 searchable=0，/search 仍保留路由但只回空列表，不伪造结果
// 打包台格式：CommonJS + 只用 Node 内置模块，不 import ../../util/req.js，不用 cheerio。
const http = require('node:http');
const https = require('node:https');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const PER_PAGE = 42;
const HOST_TTL = 10 * 60 * 1000; // 记下来的可用域名 10 分钟内优先复用

// 域名列表：QIWU_HOST 覆盖（逗号分隔），否则用内置四域名，顺序即兜底顺序
const HOSTS = (() => {
  const env = String(process.env.QIWU_HOST || '').split(',').map((s) => s.trim()).filter(Boolean);
  const base = env.length ? env : [
    'https://www.xn--7gqrnv16j.com',
    'https://www.75dvd.com',
    'https://www.75mkv.com',
    'https://www.75avi.com',
  ];
  const out = [];
  for (const h of base) {
    const v = h.replace(/\/+$/, '');
    if (/^https?:\/\//i.test(v) && !out.includes(v)) out.push(v);
  }
  return out.length ? out : ['https://www.xn--7gqrnv16j.com'];
})();

let goodHost = HOSTS[0];
let goodHostAt = 0;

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
  try { return new URL(s, base || goodHost).toString(); } catch { return s; }
}
function strip(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h1|h2|h3)>/gi, '\n')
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
// 极少数响应会被 CDN 以 JSON 转义后吐出（<\/a>、\" 之类），先还原一次再解析
function normalize(html) {
  const s = String(html || '');
  if (s.indexOf('\\/') < 0 && s.indexOf('\\"') < 0) return s;
  return s
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\r/g, '')
    .replace(/\\n/g, '\n')
    .replace(/\\t/g, '\t');
}
function dropComments(html) {
  return String(html || '').replace(/<!--[\s\S]*?-->/g, '');
}

const cookieJar = new Map(); // hostname -> Map(name -> value)
function cookieHeader(u) {
  try {
    const m = cookieJar.get(new URL(u).hostname);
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
    const req = lib.request(u, { method: opt.method || 'GET', headers: h, timeout }, (res) => {
      storeCookies(url, res.headers['set-cookie']);
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc && redirect < 5) {
        res.resume();
        const next = new URL(loc, u).href;
        const nextHeaders = Object.assign({}, headers);
        if (nextHeaders.Referer) nextHeaders.Referer = next;
        resolve(request(next, { method: 'GET', headers: nextHeaders, timeout, redirect: redirect + 1 }));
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

// 单域名取页面；403/429/5xx 退避重试两次
async function fetchFrom(base, path, attempt) {
  const url = /^https?:\/\//i.test(path) ? path : base + path;
  const maxTry = attempt == null ? 3 : attempt;
  let last = '';
  for (let i = 0; i < maxTry; i++) {
    const r = await request(url, {
      headers: {
        'User-Agent': UA,
        Referer: base + '/',
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (r.status === 200) return { html: normalize(r.body.toString('utf8')), url: r.url };
    last = 'HTTP ' + r.status + ' ' + url;
    if (r.status === 403 || r.status === 429 || r.status >= 500) {
      if (i < maxTry - 1) { await sleep(600 * (i + 1)); continue; }
      throw new Error(last + '（源站风控/限流）');
    }
    throw new Error(last);
  }
  throw new Error(last);
}

// 多域名兜底：先试最近可用的域名，失败再按顺序换下一个
// path 允许是绝对 URL（detail/play 传进来的就是页面里抓到的完整地址）：
// 这时只取 pathname+search，再换到其它域名重试 —— 否则主域名一挂，
// 列表还能出（走兜底），点进详情却会拿着挂掉域名的绝对 URL 直接失败。
function pathOf(u) {
  try {
    const x = new URL(u);
    return x.pathname + x.search;
  } catch {
    return String(u || '');
  }
}
async function getHtml(path) {
  const rel = /^https?:\/\//i.test(path) ? pathOf(path) : path;
  const ordered = [];
  if (goodHost && Date.now() - goodHostAt < HOST_TTL) ordered.push(goodHost);
  for (const h of HOSTS) if (!ordered.includes(h)) ordered.push(h);
  let lastErr = null;
  for (const base of ordered) {
    try {
      const r = await fetchFrom(base, rel);
      goodHost = base;
      goodHostAt = Date.now();
      return r;
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('七五网所有域名都不可用');
}

function parseList(html) {
  const src = dropComments(html);
  const sec = (/<ul class="content-list"[\s\S]*?<\/ul>/.exec(src) || [])[0] || '';
  const list = [];
  const blocks = sec.match(/<li>[\s\S]*?<\/li>/g) || [];
  for (const block of blocks) {
    const href = (/<a[^>]*href="(\/mv\/\d+\.html)"/.exec(block) || [])[1]
      || (/<a[^>]*href="([^"]*\/mv\/\d+\.html)"/.exec(block) || [])[1]
      || '';
    if (!href) continue;
    const name = strip((/<h3>\s*<a[^>]*>([\s\S]*?)<\/a>/.exec(block) || [])[1]
      || (/<a[^>]*title="([^"]*)"/.exec(block) || [])[1] || '');
    if (!name) continue;
    const pic = (/<img[^>]*src="([^"]+)"/.exec(block) || [])[1] || '';
    const tag = strip((/<div class="tag">([\s\S]*?)<\/div>/.exec(block) || [])[1] || '').replace(/\s*\/\s*/g, ' · ');
    const remark = strip((/<span class="bottom2">[\s\S]*?<\/i>([^<]*)</.exec(block) || [])[1] || '');
    list.push({
      vod_id: abs(href),
      vod_name: name,
      vod_pic: abs(pic),
      vod_remarks: remark || tag,
    });
  }
  return list;
}

function pageInfo(html, tid) {
  const re = new RegExp('/vt/' + String(tid).replace(/[^\d]/g, '') + '-(\\d+)\\.html', 'g');
  const nums = [];
  let m;
  while ((m = re.exec(html))) nums.push(Number(m[1]));
  const max = nums.length ? Math.max(...nums) : 1;
  const hasNext = /class="a1"[^>]*>\s*下一页/.test(html);
  // pianku 模板只输出「当前页附近的 5 个页码 + 下一页」，站点没给总页数：
  // 有下一页就把 pagecount 记成 max+1，翻到最后一页（无下一页）时再收敛
  return { pagecount: hasNext ? max + 1 : max };
}

// pianku 模板只给「当前页附近 5 个页码 + 下一页」，站点不输出总页数；
// 超过末页时站点回 200 空页（约 12KB，无可解析条目）。这里只做保守的下界估计：
// 第 1 页时按 40 → 20 → 10 探一次，命中就当作总页数（够翻下去），全空就用页面自带的页码；
// 之后翻到第 N 页时 pagecount 至少等于 N，不会把用户卡在前面。
const PAGE_CACHE_TTL = 30 * 60 * 1000;
const pageCache = new Map();
async function hasItems(tid, page) {
  try {
    const r = await getHtml(listPath(tid, page));
    return parseList(r.html).length > 0;
  } catch {
    return false;
  }
}
async function resolvePageCount(tid, page, info) {
  const cached = pageCache.get(tid);
  if (cached && Date.now() - cached.at < PAGE_CACHE_TTL) {
    return Math.max(cached.pagecount, page, info.pagecount);
  }
  let pagecount = info.pagecount;
  if (page <= 1) {
    for (const guess of [40, 20, 10]) {
      if (guess > pagecount && (await hasItems(tid, guess))) { pagecount = guess; break; }
    }
  }
  pagecount = Math.max(1, pagecount, page);
  pageCache.set(tid, { pagecount, at: Date.now() });
  return pagecount;
}

const CLASSES = [
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '剧集' },
  { type_id: '3', type_name: '综艺' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '30', type_name: '短剧' },
];

const listPath = (tid, page) => '/vt/' + tid + (page > 1 ? '-' + page : '') + '.html';

async function home() {
  let list = [];
  try {
    const r = await getHtml('/vt/1.html');
    list = parseList(r.html);
  } catch (e) {
    // 首屏拿不到不阻塞分类，交给 category 再报错
    list = [];
  }
  return { class: CLASSES, filters: {}, list };
}

async function category(b) {
  const page = pageOf(b);
  const rawTid = argOf(b, ['tid', 'type_id', 'id'], '1');
  const digits = String(rawTid).replace(/[^\d]/g, '');
  const tid = digits || '1';
  const r = await getHtml(listPath(tid, page));
  const list = parseList(r.html);
  const info = pageInfo(r.html, tid);
  // 没有「下一页」说明就是最后一页；否则试算一次真实总页数
  const pagecount = info.pagecount > page && list.length
    ? await resolvePageCount(tid, page, info)
    : Math.max(page, info.pagecount);
  return {
    page,
    pagecount,
    limit: PER_PAGE,
    total: pagecount * PER_PAGE,
    list,
  };
}

const INFO_KEYS = ['导演', '编剧', '主演', '类型', '地区', '年份', '语言', '上映'];

function parseInfo(html) {
  const out = {};
  for (const k of INFO_KEYS) {
    const m = new RegExp('<span>' + k + '：</span>([\\s\\S]*?)</div>').exec(html);
    if (!m) continue;
    const v = strip(m[1]);
    if (v) out[k] = v;
  }
  return out;
}

function parseGroups(html) {
  const groups = [];
  const ulRe = /<ul class="player[^"]*"[^>]*>([\s\S]*?)<\/ul>/g;
  let m;
  let sid = 0;
  while ((m = ulRe.exec(html))) {
    sid += 1;
    const items = [];
    const liRe = /<li>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/li>/g;
    let n;
    while ((n = liRe.exec(m[1]))) {
      const label = strip(n[2]) || '播放';
      items.push({ label, url: abs(n[1]) });
    }
    if (items.length) groups.push({ sid, items });
  }
  return groups;
}

// 线路名在 `<ul class="py-tabs">` 里，每项形如 `<li>西瓜 <div>12</div></li>`
// （div 是集数徽标）。py-tabs 的 DOM 顺序与后面各个 <ul class="player"> 一一对应，
// 所以按序号配对即可拿到「西瓜 / 天堂 / 暴风 …」这些线路名。
function parseTabs(html) {
  const sec = (/<ul class="py-tabs"[^>]*>([\s\S]*?)<\/ul>/.exec(html) || [])[1] || '';
  if (!sec) return [];
  const out = [];
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/g;
  let m;
  while ((m = liRe.exec(sec))) {
    const name = strip(m[1].replace(/<div[\s\S]*?<\/div>/g, '')).replace(/^\d+\s*$/, '').trim();
    out.push(name);
  }
  return out;
}

async function detail(b) {
  const ids = Array.isArray(b && b.id) ? b.id : [idOf(b)];
  const list = [];
  for (const id of ids.filter(Boolean)) {
    // 单个条目抓取失败不能拖垮整批（客户端一次可能传多个 id）
    try {
      const url = abs(id);
      const r = await getHtml(url);
      const html = r.html;
      const h1 = (/<h1>([\s\S]*?)<\/h1>/.exec(html) || [])[1] || '';
      const year = strip((/<h1>[\s\S]*?<span class="year">\(?(\d{4})\)?<\/span>/.exec(html) || [])[1] || '');
      const name = strip(h1.replace(/<span class="year">[\s\S]*?<\/span>/g, ''));
      const pic = (/<div class="img">\s*<img[^>]*src="([^"]+)"/.exec(html) || [])[1]
        || (/<img[^>]*src="([^"]*vvmp4[^"]*)"/.exec(html) || [])[1] || '';
      const remark = strip((/<div class="otherbox">[\s\S]*?<em>([^<]*)<\/em>/.exec(html) || [])[1] || '');
      const info = parseInfo(dropComments(html));
      const content = Object.keys(info).filter((k) => info[k] && !/-->/.test(info[k]))
        .map((k) => k + '：' + info[k]).join('\n');
      const groups = parseGroups(html);
      const tabs = parseTabs(html);
      // 线路名：优先用站点 py-tabs 里的名字（西瓜/天堂/暴风…），取不到再退化成「线路N」
      const seen = new Map();
      const names = groups.map((g, i) => {
        let n = String(tabs[i] || '').trim();
        if (!n) n = groups.length === 1 ? '七五' : '线路' + (i + 1);
        const hit = seen.get(n) || 0;
        seen.set(n, hit + 1);
        return hit ? n + '(' + (hit + 1) + ')' : n;
      });
      // 多线路必须用 $$$ 分开：拼成一条线路时客户端会把 13 条线路的 154 个「第N集」
      // 当成同一线路的 154 集，选集面板错乱、切线路也没了
      const playFrom = names.join('$$$');
      const playUrl = groups.map((g) => g.items.map((it) => it.label + '$' + it.url).join('#')).join('$$$');
      const maxEp = groups.length ? Math.max(...groups.map((g) => g.items.length)) : 0;
      const remarks = [remark, year].filter(Boolean).join(' · ') || (maxEp ? '全' + maxEp + '集' : '');
      list.push({
        vod_id: id,
        vod_name: name,
        vod_pic: abs(pic, url),
        vod_content: content,
        vod_remarks: remarks,
        vod_year: info['年份'] || year || '',
        vod_area: info['地区'] || '',
        vod_actor: info['主演'] || '',
        vod_class: info['类型'] || '',
        vod_play_from: playFrom || '七五',
        vod_play_url: playUrl,
      });
    } catch (e) {
      console.error('[qiwu] detail 失败 ' + id + ': ' + (e && e.message ? e.message : e));
    }
  }
  return { list };
}

// MacCMS 播放页：var player_aaaa={...,"url":"https://....m3u8",...}
function parsePlayer(html) {
  const m = /player_[A-Za-z0-9_]+\s*=\s*(\{[\s\S]*?\})\s*<\/script>/.exec(html);
  if (!m) return null;
  try { return JSON.parse(m[1]); } catch { return null; }
}

async function play(b) {
  const id = idOf(b);
  if (!id) return { parse: 1, url: '' };
  if (/\.m3u8|\.mp4/i.test(id) && /^https?:\/\//i.test(id)) {
    return { parse: 0, url: id, header: { 'User-Agent': UA, Referer: goodHost + '/' } };
  }
  const pageUrl = abs(id);
  const r = await getHtml(pageUrl);
  const p = parsePlayer(r.html);
  let src = p && p.url ? String(p.url) : '';
  if (src && p && Number(p.encrypt) !== 0 && !/^https?:\/\//i.test(src)) {
    // 少数线路 encrypt=1：MacCMS 的加密串是 base64url，还原一次看看
    try {
      const dec = Buffer.from(src.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
      if (/^https?:\/\//i.test(dec)) src = dec;
    } catch { /* 忽略 */ }
  }
  if (src) return { parse: 0, url: abs(src, pageUrl), header: { 'User-Agent': UA, Referer: pageUrl } };
  // 兜底：页面里直接出现的 m3u8
  const m = /https?:\/\/[^\s"'<>\\]+?\.m3u8[^\s"'<>\\]*/.exec(r.html);
  if (m) return { parse: 0, url: m[0], header: { 'User-Agent': UA, Referer: pageUrl } };
  return { parse: 1, url: pageUrl };
}

// 站点开了 MacCMS 搜索验证（系统安全验证 + 图形验证码）：未过验证只会拿到验证页。
// 这里如实返回空列表，不伪造结果；meta.searchable=0 让客户端不要走这个源做搜索。
const isVerifyPage = (html) => /系统安全验证|mac_verify/.test(html);

async function search(b) {
  const page = pageOf(b);
  const wd = argOf(b, ['wd', 'keyword', 'key', 'searchKey'], '');
  const empty = { page, pagecount: 1, limit: PER_PAGE, total: 0, list: [] };
  if (!wd) return empty;
  try {
    const r = await getHtml('/vs/-------------.html?wd=' + encodeURIComponent(wd));
    if (isVerifyPage(r.html)) return empty;
    const list = parseList(r.html);
    return { page, pagecount: 1, limit: PER_PAGE, total: list.length, list };
  } catch (e) {
    return empty;
  }
}

const meta = {
  key: 'qiwu',
  name: '七五',
  type: 3,
  searchable: 0,
  quickSearch: 0,
  filterable: 0,
};

module.exports = {
  meta,
  hosts: HOSTS,
  api: async (fastify) => {
    // 客户端把 5xx 直接渲染成「加载失败」红页，所以每个路由都要兜住异常，
    // 失败时返回结构完整的空结果，让用户看到「无内容」而不是报错。
    const guard = (tag, fallback, fn) => async (req, res) => {
      try {
        return await fn(req, res);
      } catch (e) {
        try { console.error('[qiwu] ' + tag + ' 失败: ' + (e && e.message ? e.message : e)); } catch { /* 忽略 */ }
        return typeof fallback === 'function' ? fallback(req) : fallback;
      }
    };
    fastify.post('/init', async () => ({}));
    fastify.post('/home', guard('home', () => ({ class: CLASSES, filters: {}, list: [] }), () => home()));
    fastify.post('/category', guard('category', (req) => ({ page: pageOf(req.body || {}), pagecount: 1, limit: PER_PAGE, total: 0, list: [] }), (req) => category(req.body || {})));
    fastify.post('/search', guard('search', () => ({ page: 1, pagecount: 1, limit: PER_PAGE, total: 0, list: [] }), (req) => search(req.body || {})));
    fastify.post('/detail', guard('detail', { list: [] }, (req) => detail(req.body || {})));
    fastify.post('/play', guard('play', { parse: 0, url: '', header: {} }, (req) => play(req.body || {})));
  },
};
