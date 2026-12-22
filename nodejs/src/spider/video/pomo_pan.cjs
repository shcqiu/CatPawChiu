'use strict';
/*
 * 原盘网盘（pomo_pan）· 站点层
 * ---------------------------------------------------------------------------
 * 站点：https://pomo.mom（WordPress + 影视主题，4K原盘）
 *   分类   /<slug>/page/<n>       例：/dianshiju/page/2
 *   搜索   /?s=<关键词>&paged=<n>
 *   详情   /<id>                  例：/3962
 *
 * 详情页内容：
 *   · 网盘分享链接（夸克为主）→ 交给 pan.detail
 *   · 磁力链接（几十条）       → 单独一条「磁力」线路，播放直接返回 magnet
 */
// 2026-12-22：pomo.mom 主站证书异常（Node 默认校验证书会 TLS 断开），
// 同时官方导航页 pomo4k.com 给出多条等价线路。保留主站优先，逐条探活。
const HOSTS = [
  'https://pomo.mom',
  'https://pomo4k.mom',
  'https://www.pomo4k.mom',
  'https://www.omo2.cc',
  'https://omo1.cc',
];

const UA =
  'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36';

// type_id 就是路径 slug
const CLASSES = [
  { type_id: 'huayurm', type_name: '华语热映' },
  { type_id: 'dianshiju', type_name: '剧集' },
  { type_id: 'donghuadadiany', type_name: '动画大电影' },
  { type_id: 'jiating', type_name: '家庭' },
  { type_id: 'lengmenjiapian', type_name: '冷门佳片' },
  { type_id: 'paihangbang', type_name: '排行榜' },
];


// ---------------------------------------------------------------- 筛选
// 2026-12-04 实测：首页/各分类页顶部有一组 GET 筛选表单（action=https://pomo.mom/），
// 5 个参数 genre/year/area/lang/order，选项在 6 个分类页上完全相同，照抄首页表单：
//   genre 类型 32 个 / year 年份 82 个（2026..1931，旧年份段有缺）/ area 地区 21 个
//   lang 语言 19 个 / order 排序 new 最新上映（默认）/ old 最早上映 / rating IMDB评分
// 分类+筛选的标准地址是 /?genre=..&year=..&area=..&lang=..&order=..&sort=<分类号>，
// 其中 sort 是 emlog 分类号（各分类页“清除”链接 ?sort=N 暴露），翻页再加 &page=N；
// 不筛选时沿用原 /<slug> 与 /<slug>/page/<n>。
// 注意：本站对测试机出口 IP 带查询串的请求直接空回包（http 444），
// 本地实测走 Google 翻译代理验证，家用网络直连应正常。
const SORT_ID = { jiating: '1', donghuadadiany: '2', paihangbang: '3', huayurm: '6', lengmenjiapian: '7', dianshiju: '11' };

const GENRES = ['人性', '传记', '儿童', '冒险', '剧情', '动作', '动画', '历史', '古装', '同性', '喜剧', '奇幻', '家庭', '恐怖', '悬疑', '情色', '惊悚', '战争', '歌舞', '武侠', '灾难', '爱情', '犯罪', '真人秀', '短片', '科幻', '纪录片', '脱口秀', '西部', '运动', '音乐', '黑色电影'];
const YEARS = ['2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015', '2014', '2013', '2012', '2011', '2010', '2009', '2008', '2007', '2006', '2005', '2004', '2003', '2002', '2001', '2000', '1999', '1998', '1997', '1996', '1995', '1994', '1993', '1992', '1991', '1990', '1989', '1988', '1987', '1986', '1985', '1984', '1983', '1982', '1981', '1980', '1979', '1978', '1977', '1976', '1975', '1974', '1973', '1972', '1971', '1970', '1969', '1968', '1967', '1966', '1965', '1964', '1963', '1962', '1961', '1960', '1959', '1958', '1957', '1955', '1954', '1953', '1950', '1949', '1946', '1943', '1940', '1939', '1937', '1936', '1931'];
const AREAS = ['大陆', '香港', '台湾', '亚洲', '海外', '欧美', '美国', '日本', '韩国', '英国', '法国', '德国', '印度', '泰国', '瑞典', '巴西', '加拿大', '俄罗斯', '意大利', '西班牙', '澳大利亚'];
const LANGS = ['汉语普通话', '国语', '英语', '法语', '粤语', '日语', '韩语', '泰语', '德语', '俄语', '闽南语', '丹麦语', '波兰语', '瑞典语', '印地语', '挪威语', '意大利语', '西班牙语', '无对白'];
const ORDERS = [{ n: '最新上映', v: 'new' }, { n: '最早上映', v: 'old' }, { n: 'IMDB评分', v: 'rating' }];

function filterGroup() {
  const opts = (arr) => [{ n: '全部', v: '' }].concat(arr.map((n) => ({ n, v: n })));
  return [
    { key: 'order', name: '排序', value: [{ n: '全部', v: '' }].concat(ORDERS) },
    { key: 'genre', name: '类型', value: opts(GENRES) },
    { key: 'year', name: '年份', value: opts(YEARS) },
    { key: 'area', name: '地区', value: opts(AREAS) },
    { key: 'lang', name: '语言', value: opts(LANGS) },
  ];
}
const FILTERS = Object.fromEntries(CLASSES.map((c) => [c.type_id, filterGroup()]));
const pickOpt = (v, list) => (list.includes(String(v || '')) ? String(v) : '');

const MAX_MAGNETS = 30;

const PAN_RE =
  /https?:\/\/(?:pan\.quark\.cn|drive\.uc\.cn|pan\.baidu\.com|115cdn\.com|115\.com|anxia\.com|aliyundrive\.com|alipan\.com|cloud\.189\.cn|caiyun\.139\.com|pan\.xunlei\.com)\/[^\s"'<>\\]+/gi;
const MAG_RE = /magnet:\?xt=urn:btih:[a-zA-Z0-9]+[^\s"'<>\\]*/gi;

let activeHost = '';
let hostAt = 0;

// 本项目的宿主（CatPaw/Arcane）与上游壳不同，不注入宿主级全局 req；
// 潇洒包原实现靠宿主 req 取页，在这里取不到任何页面 → /category 恒返回空列表（
// /home 的 6 个分类是本地常量，所以只有分类能显示）。
// 改为模块自带 Node 内置 http/https 直连，写法与 fourkmp.cjs / mino.cjs 等本地 .cjs 源一致。
const http = require('node:http');
const https = require('node:https');

function request(url, opt) {
  opt = opt || {};
  const headers = opt.headers || {};
  const timeout = opt.timeout || 20000;
  const redirect = opt.redirect || 0;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const lib = u.protocol === 'https:' ? https : http;
    // 站点证书链已失效/不被信任，curl -k 与 Node 关闭校验均可正常取到页面；
    // 仅对这个站源的请求关闭证书校验，不影响其他源。
    const tlsOpt = u.protocol === 'https:' ? { rejectUnauthorized: false } : {};
    const r = lib.request(u, Object.assign({ method: 'GET', headers, timeout }, tlsOpt), (res) => {
      const loc = res.headers.location;
      if (res.statusCode >= 300 && res.statusCode < 400 && loc && redirect < 4) {
        res.resume();
        resolve(request(new URL(loc, u).href, { headers, timeout, redirect: redirect + 1 }));
        return;
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    r.on('timeout', () => r.destroy(new Error('timeout ' + u.host)));
    r.on('error', reject);
    r.end();
  });
}

function fetchText(url, timeout) {
  return request(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    },
    timeout: timeout || 20000,
  }).then(
    (r) => (r.status >= 200 && r.status < 400 ? r.body.toString('utf8') : ''),
    () => ''
  );
}

function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function abs(host, u) {
  // 站点偶尔会在文件名里留空格（例：p2934500802 (1).webp），补成 %20，壳子那边才稳
  const s = String(u || '').replace(/\\\//g, '/').replace(/\s+/g, '%20').trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('//')) return 'https:' + s;
  return String(host || '').replace(/\/+$/, '') + (s.charAt(0) === '/' ? '' : '/') + s;
}

// ---------------------------------------------------------------- 封面（vod_pic）
// 2026-10 站点改版后的图片结构（实测 home/category/search/detail 一致）：
//   · 列表卡片  <div class="bg-cardbg ..."> → <a href="/<id>"> → <img src="/content/uploadfile/db/poster_xxx.jpg" alt="片名">
//   · 顶部轮播  <img class="carousel-media ..." src="https://cdnjson.com/..."> → <h1><a href="/<id>">片名 (年份)</a></h1>
//   · 详情页    没有 og:image，海报是正文里 alt=片名 的那张 /content/uploadfile/db/ 图
// 旧写法只在锚点后 600 字符里取第一个 src：带 TOP 徽标的卡片图片位置更靠后 → vod_pic 为空；
// 轮播里的同名条目又会先被记下并占位。下面改成「卡片块优先 + 海报打分」，两种结构都能取到海报。

const IMG_TAG_SRC = '<img\\b[^>]*>';
const CARD_MARKERS = ['<div class="bg-cardbg', 'class="module-item', 'class="public-list-box', 'class="stui-vodlist__box'];

function htmlText(s) {
  return decodeEntities(String(s == null ? '' : s).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function imgSrc(tag) {
  const m =
    /\bdata-original="([^"]+)"/i.exec(tag) ||
    /\bdata-lazy-src="([^"]+)"/i.exec(tag) ||
    /\bdata-src="([^"]+)"/i.exec(tag) ||
    /\bsrc="([^"]+)"/i.exec(tag);
  const s = m ? decodeEntities(m[1]).trim() : '';
  return /^(?:data:|javascript:|about:)/i.test(s) ? '' : s;
}

function imgAlt(tag) {
  return decodeEntities((/\balt="([^"]*)"/i.exec(tag) || [])[1] || '').trim();
}

function imgClass(tag) {
  return (/class="([^"]*)"/i.exec(tag) || [])[1] || '';
}

// 去掉年份和空白后再比片名，片子对得上才加分
function normName(s) {
  return decodeEntities(String(s == null ? '' : s))
    .replace(/[（(]\s*\d{4}\s*[)）]/g, '')
    .replace(/[\s·・:：]+/g, '')
    .trim();
}

function picScore(tag, name) {
  const src = imgSrc(tag);
  if (!src) return -1e9;
  if (/logo/i.test(src)) return -1000; // 站标
  let s = 1;
  if (/\/content\/uploadfile\/db\//i.test(src)) s += 10; // 海报库
  if (/carousel|hero|banner/i.test(imgClass(tag))) s -= 6; // 轮播横图
  if (/\/still_/i.test(src)) s -= 3; // 剧照
  if (/\/content\/uploadfile\/20\d{4}\//i.test(src)) s -= 2; // 站内 banner 图
  const a = normName(imgAlt(tag));
  const b = normName(name);
  if (a && b && (a === b || a.indexOf(b) === 0 || b.indexOf(a) === 0)) s += 6;
  return s;
}

// 一段 HTML 里挑最像海报的一张，返回 { url, score }
function pickPic(text, name) {
  let url = '';
  let score = -1e9;
  const re = new RegExp(IMG_TAG_SRC, 'gi');
  let m;
  while ((m = re.exec(text))) {
    const sc = picScore(m[0], name);
    if (sc > score) {
      score = sc;
      url = imgSrc(m[0]);
    }
  }
  if (!url || score <= -50) return { url: '', score: -1e9 }; // 只剩站标就当没图
  return { url, score };
}

// 卡片的片名：h1-h4 → 锚点 title → 锚点文字 → 海报 alt
function cardName(block) {
  const h = (/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(block) || [])[1];
  if (h) {
    const t = htmlText(h);
    if (t) return t;
  }
  const at = (/\btitle="([^"]+)"/i.exec(block) || [])[1];
  if (at) {
    const t = decodeEntities(at).trim();
    if (t) return t;
  }
  const im = (/<img[^>]*\balt="([^"]+)"/i.exec(block) || [])[1];
  return im ? decodeEntities(im).trim() : '';
}

// 同名条目合并取名：只认同前缀且只差年份/后缀那种，避免拼出怪名字
function betterName(a, b) {
  if (!a) return b || '';
  if (!b) return a;
  if (b.length > a.length && b.indexOf(a) === 0 && b.length - a.length <= 12) return b;
  if (a.length > b.length && a.indexOf(b) === 0) return a;
  return a;
}

// 详情页封面：有 og:image 就用它；当前主题没有，退回「alt=片名」的那张海报
function pickDetailPic(html, host, name) {
  const meta =
    (/<meta[^>]+(?:property|name)="(?:og:image|og:image:secure_url|twitter:image)"[^>]+content="([^"]+)"/i.exec(html) || [])[1] ||
    (/<meta[^>]+content="([^"]+)"[^>]+(?:property|name)="(?:og:image|twitter:image)"/i.exec(html) || [])[1] ||
    '';
  if (meta) return abs(host, meta);
  return abs(host, pickPic(html, name).url);
}

async function resolveHost(force) {
  if (!force && activeHost && Date.now() - hostAt < 10 * 60 * 1000) return activeHost;
  for (const host of HOSTS) {
    const html = await fetchText(host + '/', 8000);
    if (/\/\d{2,6}["']/.test(html)) {
      activeHost = host;
      hostAt = Date.now();
      return host;
    }
  }
  activeHost = activeHost || HOSTS[0];
  hostAt = Date.now();
  return activeHost;
}

// 列表卡片：href="/3962" title="片名"
function parseCards(html, host) {
  const src = String(html || '');
  const out = [];
  const byId = new Map();
  const scoreById = new Map();

  const add = (id, name, pick) => {
    if (!id) return;
    let it = byId.get(id);
    if (!it) {
      it = { vod_id: id, vod_name: '', vod_pic: '', vod_remarks: '' };
      byId.set(id, it);
      out.push(it);
    }
    it.vod_name = betterName(it.vod_name, name || '');
    if (pick && pick.url && pick.score > (scoreById.has(id) ? scoreById.get(id) : -1e9)) {
      it.vod_pic = abs(host, pick.url);
      scoreById.set(id, pick.score);
    }
  };

  // 1) 卡片块：当前主题一块一卡，块内 href 和海报一一对应，最可靠
  const anchorOf = /<a[^>]+href="(?:https?:\/\/[^"\/]+)?\/(\d{2,6})"[^>]*>/i;
  let cardsFound = false;
  for (const marker of CARD_MARKERS) {
    const parts = src.split(marker);
    if (parts.length < 4) continue; // 少于 3 张卡就不认这个标记
    cardsFound = true;
    for (let i = 1; i < parts.length; i++) {
      const block = parts[i];
      const am = anchorOf.exec(block);
      if (!am) continue;
      const name = cardName(block);
      add(am[1], name, pickPic(block, name));
    }
    break;
  }

  // 2) 兜底/补漏：没有卡片容器的主题全靠这一步；有卡片时用它捡回「只在轮播里出现」的条目
  const re = new RegExp(anchorOf.source, 'gi');
  let m;
  while ((m = re.exec(src))) {
    const id = m[1];
    const tail = src.slice(m.index, Math.min(src.length, m.index + 1200));
    const inner = tail.slice(m[0].length);
    const close = inner.search(/<\/a>/i);
    const textIn = close === -1 ? '' : htmlText(inner.slice(0, close));
    const name = textIn && textIn.length <= 60 ? textIn : '';
    // 轮播的图在锚点前面，卡片的图在锚点后面，两边都看，取得分高的
    const back = pickPic(src.slice(Math.max(0, m.index - 1200), m.index), name);
    const fwd = pickPic(tail, name);
    const pick = back.score > fwd.score ? back : fwd;
    if (byId.has(id)) add(id, name, pick);
    else if (!cardsFound) add(id, name, pick);
    else if (name && pick.url) add(id, name, pick); // 有卡片时只收「有名字 + 真有图」的，别捡到年份/标签链接
  }

  return out;
}

function parseDetail(html, host, id) {
  const name = decodeEntities(
    (/<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(html) || [])[1] || (/<title>([\s\S]*?)<\/title>/i.exec(html) || [])[1] || ''
  )
    .replace(/<[^>]+>/g, '')
    .replace(/\s*-\s*4K原盘免费下载\s*$/i, '')
    .trim();

  const pic = pickDetailPic(html, host, name);
  const content = decodeEntities(
    (/<meta[^>]+name="description"[^>]+content="([^"]*)"/i.exec(html) || [])[1] || ''
  );

  const text = String(html || '').replace(/&amp;/g, '&').replace(/\\\//g, '/');
  const links = [];
  const seen = new Set();
  let m;
  const rePan = new RegExp(PAN_RE.source, 'gi');
  while ((m = rePan.exec(text))) {
    const url = String(m[0]).replace(/[)）,，。;；]+$/, '');
    if (seen.has(url)) continue;
    seen.add(url);
    links.push(url);
  }
  const magnets = [];
  const seenMag = new Set();
  const reMag = new RegExp(MAG_RE.source, 'gi');
  while ((m = reMag.exec(text))) {
    const url = String(m[0]).replace(/[)）,，。;；]+$/, '');
    if (seenMag.has(url)) continue;
    seenMag.add(url);
    magnets.push(url);
  }

  return {
    vod: { vod_id: id, vod_name: name || '原盘资源 ' + id, vod_pic: pic, vod_content: content },
    links,
    magnets: magnets.slice(0, MAX_MAGNETS),
  };
}

// ---------------------------------------------------------------- 备用播放线路
// 原站部分条目只有磁力、没有网盘分享，客户端不会把 magnet 当可播线路 → 表现为「没有播放接口」。
// 这里在详情阶段按片名去其他站源找同片，把已经解析好的播放线路借过来；播放时按来源转发到对应
// 站源的 /play，客户端拿到的仍是本站 /play 地址，无需任何改动。
const FALLBACK_CACHE = new Map();
const FALLBACK_TTL = 10 * 60 * 1000;
const FALLBACK_ROUTES = new Map();
const FALLBACK_SOURCES = ['pianku', 'tiantian_4k'];
const SOURCE_LABEL = { pianku: '片库', tiantian_4k: '天天4K' };

function normalizeTitle(s) {
  return String(s == null ? '' : s)
    .replace(/[\s:：·・\-—_()（）\[\]【】{}]/g, '')
    .replace(/[！!？?，,。.、'"“”‘’]/g, '')
    .toLowerCase();
}

function localApiBase(server) {
  try {
    const addr = typeof server?.address === 'function' ? server.address() : null;
    const fromUrl = addr?.url ? new URL(addr.url) : null;
    const port = Number(addr?.port) || Number(fromUrl?.port) || 9988;
    return `http://127.0.0.1:${port}`;
  } catch (_) {
    return 'http://127.0.0.1:9988';
  }
}

function postJson(url, body, timeout) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body || {});
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const r = http.request(u, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: timeout || 12000,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) return reject(new Error('HTTP ' + res.statusCode));
        try { resolve(JSON.parse(text)); } catch (e) { reject(e); }
      });
      res.on('error', reject);
    });
    r.on('timeout', () => r.destroy(new Error('timeout')));
    r.on('error', reject);
    r.end(payload);
  });
}

function matchTitle(a, b) {
  const x = normalizeTitle(a);
  const y = normalizeTitle(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const short = x.length <= y.length ? x : y;
  const long = x.length <= y.length ? y : x;
  if (long.indexOf(short) === -1) return false;
  // 中文片名常常只有 3~4 个字（如「玻璃工人」），不能套英文片名的长度阈值
  if (/[\u3400-\u9fff]/.test(short)) return short.length >= 3;
  return short.length >= 6 && short.length / long.length >= 0.5;
}

function fallbackRouteKey(flag, id) {
  return `${flag}\u0000${id}`;
}

function rememberFallbackRoutes(source, lines, urls) {
  lines.forEach((f, i) => {
    String(urls[i] || '').split('#').forEach((ep) => {
      const text = String(ep);
      const cut = text.indexOf('$');
      const pid = cut > 0 ? text.slice(cut + 1) : text;
      if (!pid) return;
      FALLBACK_ROUTES.set(fallbackRouteKey(f, pid), { source, flag: f, id: pid });
    });
  });
  // 只是详情→播放之间的短时映射，限制上限防止长时间运行后无限增长
  if (FALLBACK_ROUTES.size > 3000) {
    let n = FALLBACK_ROUTES.size - 3000;
    for (const k of FALLBACK_ROUTES.keys()) {
      if (n-- <= 0) break;
      FALLBACK_ROUTES.delete(k);
    }
  }
}

async function playFallback(flag, id, server) {
  const route = FALLBACK_ROUTES.get(fallbackRouteKey(flag, id));
  if (!route) return null;
  const base = localApiBase(server) + `/spider/${route.source}/3`;
  try {
    return await postJson(`${base}/play`, { flag: route.flag, id: route.id }, 30000);
  } catch (e) {
    return { parse: 0, url: [], error: `备用线路播放失败：${e?.message || e}` };
  }
}

async function fallbackPlayLines(name, server) {
  const key = normalizeTitle(name);
  if (!key) return null;
  const cached = FALLBACK_CACHE.get(key);
  if (cached && Date.now() - cached.at < FALLBACK_TTL) {
    if (cached.value) rememberFallbackRoutes(cached.value.source, cached.value.lines, cached.value.urls);
    return cached.value;
  }

  const queries = [];
  const push = (s) => {
    const q = String(s == null ? '' : s).trim();
    if (q.length >= 2 && !queries.includes(q)) queries.push(q);
  };
  push(name);
  push(String(name || '').split(/[（(]/)[0]);
  push(String(name || '').replace(/\s+[A-Za-z][\s\S]*$/, ''));
  push(String(name || '').split(/[\s:：]/)[0]);

  let value = null;
  for (const source of FALLBACK_SOURCES) {
    const base = localApiBase(server) + `/spider/${source}/3`;
    for (const wd of queries) {
      try {
        const search = await postJson(`${base}/search`, { wd, page: 1 }, 10000);
        const hits = Array.isArray(search?.list) ? search.list : [];
        for (const hit of hits.slice(0, 3)) {
          if (!matchTitle(name, hit?.vod_name)) continue;
          try {
            const detail = await postJson(`${base}/detail`, { id: hit.vod_id }, 18000);
            const v = (detail?.list || [])[0];
            const froms = String(v?.vod_play_from || '').split('$$$').filter(Boolean);
            const urls = String(v?.vod_play_url || '').split('$$$');
            const lines = [];
            const playUrls = [];
            froms.forEach((f, i) => {
              if (!f || /磁力|magnet/i.test(f)) return;
              const u = String(urls[i] || '').trim();
              if (!u) return;
              lines.push(f);
              playUrls.push(u);
            });
            if (lines.length) {
              value = { lines, urls: playUrls, source, label: SOURCE_LABEL[source] || source };
              rememberFallbackRoutes(source, lines, playUrls);
              break;
            }
          } catch (_) { /* 单条详情失败继续下一条 */ }
        }
      } catch (_) { /* 搜索失败继续下一个查询 */ }
      if (value) break;
    }
    if (value) break;
  }
  FALLBACK_CACHE.set(key, { value, at: Date.now() });
  return value;
}

module.exports = {
  meta: { key: 'pomo_pan', name: '原盘网盘', type: 3, searchable: 1, quickSearch: 1, filterable: 1 },

  api: async (fastify) => {
    const pan = fastify.pan || globalThis.__pan;

    fastify.post('/home', async () => ({ class: CLASSES, filters: FILTERS, list: [] }));

    fastify.post('/category', async (request) => {
      const body = request.body || {};
      const tid = String(body.id || body.type_id || 'huayurm').trim();
      const page = Math.max(1, parseInt(body.page, 10) || 1);
      const ext = body.extend || body.filters || body.ext || {};
      const host = await resolveHost();
      const genre = pickOpt(ext.genre || ext.class, GENRES);
      const year = pickOpt(ext.year, YEARS);
      const area = pickOpt(ext.area, AREAS);
      const lang = pickOpt(ext.lang || ext.language, LANGS);
      const order = pickOpt(ext.order || ext.sort, ['new', 'old', 'rating']);
      let url;
      if (genre || year || area || lang || order) {
        // 有筛选：走站内筛选地址 /?genre=..&year=..&area=..&lang=..&order=..&sort=<分类号>，翻页 &page=N
        const q = new URLSearchParams();
        if (genre) q.set('genre', genre);
        if (year) q.set('year', year);
        if (area) q.set('area', area);
        if (lang) q.set('lang', lang);
        if (order) q.set('order', order);
        const sid = SORT_ID[tid];
        if (sid) q.set('sort', sid);
        if (page > 1) q.set('page', String(page));
        url = sid ? `${host}/?${q}` : `${host}/${encodeURIComponent(tid)}?${q}`;
      } else {
        url = page <= 1 ? `${host}/${encodeURIComponent(tid)}` : `${host}/${encodeURIComponent(tid)}/page/${page}`;
      }
      const list = parseCards(await fetchText(url), host);
      return { page, pagecount: list.length >= 15 ? page + 1 : page, limit: 20, total: list.length ? 9999 : 0, list };
    });

    fastify.post('/search', async (request) => {
      const body = request.body || {};
      const wd = String(body.wd || body.keyword || '').trim();
      const page = Math.max(1, parseInt(body.page, 10) || 1);
      if (!wd) return { page, pagecount: page, limit: 20, total: 0, list: [] };
      const host = await resolveHost();
      // 2026-10 改版：站点搜索参数从 ?s= 改成 ?keyword=（?s= 会被忽略、恒返回首页默认列表）
      const url = `${host}/?keyword=${encodeURIComponent(wd)}${page > 1 ? '&paged=' + page : ''}`;
      const list = parseCards(await fetchText(url), host);
      return { page, pagecount: page, limit: 20, total: list.length, list };
    });

    fastify.post('/detail', async (request) => {
      const body = request.body || {};
      const raw = Array.isArray(body.id) ? body.id[0] : body.id || body.ids;
      const id = String(raw || '').split('@')[0].replace(/[^0-9A-Za-z]/g, '');
      if (!id) return { list: [] };

      const host = await resolveHost();
      const html = await fetchText(`${host}/${id}`);
      if (!html) return { list: [] };

      const parsed = parseDetail(html, host, id);
      const vod = parsed.vod;

      const lines = [];
      const urls = [];
      const notes = [];

      // 网盘线路
      if (parsed.links.length && pan && typeof pan.detail === 'function') {
        const out = await pan.detail(vod.vod_name, parsed.links, {
          base: 'http://' + ((request.headers && request.headers.host) || '127.0.0.1:9988'),
          server: request.server,
        });
        String(out.vod_play_from || '').split('$$$').forEach((name, i) => {
          if (!name) return;
          lines.push(name);
          urls.push(String(out.vod_play_url || '').split('$$$')[i] || '');
        });
        (out.notes || []).filter(Boolean).forEach((n) => notes.push(n));
      }

      // 原站只有磁力、没有网盘分享时，客户端不会把 magnet 当可播线路（表现为「没有播放接口」）。
      // 按片名去片库借同片的网盘线路，播放仍由本站 /play 分发，客户端无需改动。
      if (!parsed.links.length && vod.vod_name) {
        try {
          const fb = await fallbackPlayLines(vod.vod_name, request.server);
          if (fb) {
            fb.lines.forEach((lineName, i) => {
              lines.push(lineName);
              urls.push(fb.urls[i] || '');
            });
            notes.push('备用播放线路来自' + (fb.label || fb.source));
          }
        } catch (e) {
          console.warn('[pomo_pan] 片库补线路失败:', e?.message || e);
        }
      }

      // 磁力线路
      if (parsed.magnets.length) {
        const eps = parsed.magnets.map((m, i) => `磁力${i + 1}$${m}`).join('#');
        lines.push('磁力');
        urls.push(eps);
      }

      if (!lines.length) {
        vod.vod_remarks = (vod.vod_remarks ? vod.vod_remarks + ' · ' : '') + '没抓到网盘/磁力链接';
        return { list: [vod] };
      }

      vod.vod_play_from = lines.join('$$$');
      vod.vod_play_url = urls.join('$$$');
      vod.vod_remarks = parsed.links.length + ' 个网盘' + (parsed.magnets.length ? ' · ' + parsed.magnets.length + ' 个磁力' : '') + (notes.length ? ' · ' + notes.join(' / ') : '');
      return { list: [vod] };
    });

    fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', async (request, reply) => {
      if (pan && typeof pan.proxy === 'function') return pan.proxy(request, reply);
      return reply.code(404).send('proxy unavailable');
    });

    fastify.post('/play', async (request) => {
      const body = request.body || {};
      const flagIn = String(body.flag || '');
      const id = String(body.id || '');
      if (!id) return { parse: 0, url: '' };
      if (/^magnet:/i.test(id) || /^(https?:|ed2k:)/i.test(id)) return { parse: 0, url: id };
      // 详情页从别的站源借来的线路：转发回原站源解析，避免 pan.play 不认识自定义线路名
      const fallback = await playFallback(flagIn, id, request.server);
      if (fallback) return fallback;
      if (!pan || typeof pan.play !== 'function') return { parse: 0, url: id };
      // 客户端标准契约是 {flag, id} 两个字段；潇洒包契约的 play(id) 需要「线路名$播放串」，
      // 这里把 flag 拼回去，否则 wrapper 解不出线路名 → 夸克等网盘线路拿不到地址
      return pan.play(flagIn ? `${flagIn}$${id}` : id, request);
    });
  },
};
