"use strict";
// MiNO4K —— 本地 Node 猫源（打包台格式）
// 源站：http://43.248.128.122:578
// 签名已从 spider.jar 字节码反汇编确认（2026-12-02，见 spider-analysis/hetun-mino-bytecode.md §2）：
//   密钥派生是标准 HKDF-SHA256，salt = session_id 的 UTF-8 字节，
//   info 分别为 bwv/apisec/ecdh-signkey/v1（签名）/ bwv/apisec/ecdh-bodykey/v1（解密），len 32。
//   X-Sign 是 9 段 "\n" 连接：METHOD / path（不含查询串）/ 排序后的查询串 / bodySha256 /
//   秒时间戳 / 32 位 hex nonce / device_id / session_id / 1.0.13，HMAC-SHA256(sk) 小写 hex。
//   查询串必须先按 key 排序（原文不动、不重编码），排序后的串既用于签名也用于实际发送的 URL。
//   响应 data.enc==1 时：payload 经 URL-safe base64 解码，前 12 字节为 GCM nonce，
//   剩余密文+tag，key=bk，AES/GCM/NoPadding。
// 分类映射（jar <clinit> 数组）：1=电影、2=连续剧、3=综艺、4=动漫、20=短剧、21=少儿、22=漫剧、23=纪录片。
// 打包台格式：CommonJS + 只用 Node 内置模块。
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');

const HOST = process.env.MINO_HOST || 'http://43.248.128.122:578';
const UA = 'okhttp/4.12.0';
const VERIFY_SIGN = '9D3F7BAD0E160DD63437A1D3267AE87C426700E376D505809E1055BBA42C15E9';
const VERSION = '1.0.13';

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
const hexRand = (n) => crypto.randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n);

function request(url, opt) {
  opt = opt || {};
  const method = opt.method || 'GET';
  const headers = opt.headers || {};
  const body = opt.body == null ? null : Buffer.isBuffer(opt.body) ? opt.body : Buffer.from(String(opt.body), 'utf8');
  const timeout = opt.timeout || 15000;
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(url); } catch (e) { return reject(e); }
    const lib = u.protocol === 'https:' ? https : http;
    const h = Object.assign({}, headers);
    if (body) h['Content-Length'] = body.length;
    const req = lib.request(u, { method, headers: h, timeout }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timeout ' + u.host)));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

// HKDF-SHA256（RFC 5869），len=32 时只需 T(1)。
function hkdf(ikm, salt, info, len) {
  const prk = crypto.createHmac('sha256', salt).update(ikm).digest();
  const t1 = crypto.createHmac('sha256', prk).update(Buffer.concat([Buffer.from(info, 'utf8'), Buffer.from([1])])).digest();
  return t1.subarray(0, len);
}

let S = { dev: '', sid: '', sk: null, bk: null, exp: 0 };

async function ensure() {
  if (S.dev === '') S.dev = hexRand(32);
  if (S.sid && Date.now() < S.exp && S.sk) return true;
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const pub = ecdh.getPublicKey(null, 'uncompressed');
  const baseBody = {
    platform: 'android', version: VERSION, device_id: S.dev,
    client_pub: pub.toString('base64'),
    device_brand: 'Xiaomi', device_manufacturer: 'Xiaomi', device_model: 'MI 8',
    sig_src: 'java',
  };
  // 字节码里 init body 含 so_version: 13（int）；先按 int 试，报参数错误再去掉重测。
  let j = null;
  for (const withSo of [true, false]) {
    const body = Object.assign({}, baseBody);
    if (withSo) body.so_version = 13;
    const r = await request(HOST + '/api/v1/security/init', {
      method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json' },
      body: JSON.stringify(body), timeout: 20000,
    });
    try { j = JSON.parse(r.body.toString('utf8')); } catch (e) { j = null; }
    if (j && j.code === 1 && j.data && j.data.server_pub) break;
    if (withSo) continue;
    throw new Error('MiNO init 失败: ' + (r.body.toString('utf8').slice(0, 200)));
  }
  const shared = ecdh.computeSecret(Buffer.from(j.data.server_pub, 'base64'));
  S.sid = j.data.session_id;
  S.sk = hkdf(shared, Buffer.from(S.sid, 'utf8'), 'bwv/apisec/ecdh-signkey/v1', 32);
  S.bk = hkdf(shared, Buffer.from(S.sid, 'utf8'), 'bwv/apisec/ecdh-bodykey/v1', 32);
  const expiresIn = Number(j.data.expires_in || 600);
  S.exp = Date.now() + Math.max(60, expiresIn - 60) * 1000;
  return true;
}

// 查询串规范化：按 "&" 切分，每段按第一个 "=" 切出 key，按 key 排序，原文不动、不重编码。
function canonicalQuery(query) {
  if (!query) return '';
  const frags = query.split('&').filter((x) => x !== '');
  const keyOf = (f) => { const i = f.indexOf('='); return i === -1 ? f : f.slice(0, i); };
  frags.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));
  return frags.join('&');
}

function ub64(s) {
  let t = String(s || '').replace(/-/g, '+').replace(/_/g, '/').replace(/[\r\n]/g, '');
  while (t.length % 4) t += '=';
  return Buffer.from(t, 'base64');
}

function gcmDecrypt(key, nonce, ct) {
  const d = crypto.createDecipheriv('aes-256-gcm', key, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
}

async function api(path, query, method, body, attempt) {
  attempt = attempt || 0;
  if (!(S.sid && Date.now() < S.exp)) await ensure();
  const cq = canonicalQuery(query || '');
  const bodyStr = body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body));
  const bodySha = crypto.createHash('sha256').update(Buffer.from(bodyStr, 'utf8')).digest('hex');
  const ts = String(Math.floor(Date.now() / 1000)); // 秒
  const nonce = hexRand(32);
  const signString = [method.toUpperCase(), path, cq, bodySha, ts, nonce, S.dev, S.sid, VERSION].join('\n');
  const sign = crypto.createHmac('sha256', S.sk).update(signString, 'utf8').digest('hex');
  const url = HOST + path + (cq ? '?' + cq : '');
  const r = await request(url, {
    method, timeout: 15000,
    headers: {
      'User-Agent': UA, 'Content-Type': 'application/json; charset=utf-8',
      'X-Session-Id': S.sid, 'X-Device-Id': S.dev,
      'X-Version-Code': '13', 'X-Device-Risk': '5', 'app-os': 'android',
      'app-api-verify-sign': VERIFY_SIGN, 'X-App-Version': VERSION,
      'X-Timestamp': ts, 'X-Nonce': nonce, 'X-Sign': sign, 'X-Body-Sha256': bodySha,
    },
    body: bodyStr || undefined,
  });
  const j = JSON.parse(r.body.toString('utf8'));
  if (attempt === 0 && (j.code === 4600 || j.code === 4601 || j.code === 401)) {
    S.exp = 0;
    return api(path, query, method, body, 1);
  }
  if (attempt === 0 && j.code === 4805) {
    S.dev = hexRand(32);
    S.exp = 0;
    return api(path, query, method, body, 1);
  }
  if (j.code !== 1) throw new Error('MiNO ' + path + ' code=' + j.code + ' ' + (j.msg || ''));
  let data = j.data;
  if (data && data.enc === 1 && data.payload) {
    const raw = ub64(data.payload);
    if (raw.length > 28) data = JSON.parse(gcmDecrypt(S.bk, raw.subarray(0, 12), raw.subarray(12)).toString('utf8'));
  }
  return data;
}

const CLASSES = [
  { type_id: '1', type_name: '电影' },
  { type_id: '2', type_name: '连续剧' },
  { type_id: '3', type_name: '综艺' },
  { type_id: '4', type_name: '动漫' },
  { type_id: '20', type_name: '短剧' },
  { type_id: '21', type_name: '少儿' },
  { type_id: '22', type_name: '漫剧' },
  { type_id: '23', type_name: '纪录片' },
];
// 筛选（2026-12-04 实测 /api/v1/category/videos）：
//   参数就是 sort/area/year/lang/class 五个键，值直接拼进查询串（category() 本来就这么传）。
//   sort/area/lang 的取自 spider.jar <clinit>（§2.6）：sort ""=默认/"hits"=最热/"score"=评分；
//   area 内地/中国香港/中国台湾/美国/韩国/日本/英国/法国/泰国/印度；
//   lang 国语/英语/日语/韩语/粤语；另实测 lang=普通话/法语/其他也返回数据（tid=1 分别 9250/777/1598 条），一并列入。
//   year 只认单年（2026..2000 实测 tid=1 每年都有数；2010_2019/90年代/2015-2011 这类范围写法一律返回 0 条，不用）。
//   class 的值来自详情 vod_class：先抽各分类第 1 页 20 条详情统计 token，再逐个调接口按 total 验证过
//   （不存在的值返回 0 条，如 class=不存在、lang=火星语、year=9999，说明是真匹配不是假筛选）。
//   例：电影 class=动作 7842 条（详情 vod_class 都含动作）、year=2024 2652 条（详情 vod_year 全是 2024）。
//   例外：短剧(20)详情 vod_year 全是 0、无 area/lang，class 只有“短剧”本身，只留排序；
//   少儿(21)/纪录片(23)详情 class 只有本类名、无 lang，只留排序+年份（+地区）；
//   漫剧(22)共 279151 条、area 几乎全是中国大陆，地区只给 中国大陆/中国（内地仅 2 条）。
const SORTS = [{ n: '默认', v: '' }, { n: '最热', v: 'hits' }, { n: '评分', v: 'score' }];
const AREAS = ['内地', '中国香港', '中国台湾', '美国', '韩国', '日本', '英国', '法国', '泰国', '印度'];
const LANGS = ['国语', '英语', '日语', '韩语', '粤语', '普通话', '法语', '其他'];
const YEARS = [''];
for (let y = 2026; y >= 2000; y--) YEARS.push(String(y));
function filterGroup(cls, area, lang, years) {
  const g = [{ key: 'sort', name: '排序', value: SORTS.slice() }];
  if (cls && cls.length) g.push({ key: 'class', name: '类型', value: [{ n: '全部', v: '' }].concat(cls.map((n) => ({ n, v: n }))) });
  if (area && area.length) g.push({ key: 'area', name: '地区', value: [{ n: '全部', v: '' }].concat(area.map((n) => ({ n, v: n }))) });
  if (lang && lang.length) g.push({ key: 'lang', name: '语言', value: [{ n: '全部', v: '' }].concat(lang.map((n) => ({ n, v: n }))) });
  if (years && years.length) g.push({ key: 'year', name: '年份', value: years.map((y) => ({ n: y || '全部', v: y })) });
  return g;
}
const FILTERS = {
  1: filterGroup(
    ['剧情', '喜剧', '动作', '爱情', '恐怖', '惊悚', '犯罪', '科幻', '悬疑', '奇幻', '冒险', '战争', '历史', '古装', '家庭', '传记', '武侠', '歌舞', '短片', '动画', '儿童', '青春', '灾难', '纪录'],
    AREAS, LANGS, YEARS),
  2: filterGroup(
    ['剧情', '爱情', '喜剧', '犯罪', '悬疑', '古装', '动作', '家庭', '奇幻', '科幻', '历史', '战争', '武侠', '言情', '都市', '农村', '警匪', '刑侦', '同性', '短片', '国产'],
    AREAS, LANGS, YEARS),
  3: filterGroup(
    ['真人秀', '情感', '游戏', '音乐', '文化', '美食', '脱口秀', '竞技', '晚会', '喜剧', '爱情', '生活', '芒果出品'],
    AREAS, LANGS, YEARS),
  4: filterGroup(
    ['动画', '奇幻', '热血', '日常', '动作', '搞笑', '冒险', '校园', '玄幻', '恋爱', '漫画改', '古装', '穿越', '萌系', '治愈', '武侠', '剧情', '科幻', '喜剧', '爱情', '青春', '战斗', '布袋戏'],
    AREAS, LANGS, YEARS),
  20: filterGroup(null, null, null, null),
  21: filterGroup(null, AREAS, null, YEARS),
  22: filterGroup(
    ['剧情', '爱情', '古装', '悬疑', '犯罪', '奇幻', '动作', '喜剧', '短片'],
    ['中国大陆', '中国'], LANGS, YEARS),
  23: filterGroup(null, AREAS, null, YEARS),
};

function vodRows(rows) {
  return (rows || []).map((x) => ({
    vod_id: String(x.vod_id || x.id || ''), vod_name: x.vod_name || x.title || '',
    vod_pic: String(x.vod_pic || '').startsWith('//') ? 'https:' + x.vod_pic : (x.vod_pic || ''),
    vod_remarks: x.vod_remarks || '', vod_year: x.vod_year, vod_area: x.vod_area,
  })).filter((v) => v.vod_id && v.vod_name);
}

async function home() {
  const d = await api('/api/v1/category/videos', 'page=1&page_size=20&type_id=2', 'GET', null);
  return { class: CLASSES, filters: FILTERS, list: vodRows(d && d.videos) };
}

async function category(b) {
  const page = pageOf(b);
  const tid = argOf(b, ['tid', 'type_id', 'id'], '1');
  const ext = (b && (b.filters || b.extend || b.ext || b.filter)) || {};
  let q = 'type_id=' + encodeURIComponent(tid) + '&page=' + page + '&page_size=20';
  for (const k of ['sort', 'area', 'year', 'lang', 'class']) {
    if (ext[k]) q += '&' + k + '=' + encodeURIComponent(ext[k]);
  }
  const d = await api('/api/v1/category/videos', q, 'GET', null);
  const list = vodRows(d && d.videos);
  const pg = (d && d.pagination) || {};
  return { page, pagecount: Number(pg.total_pages || 0) || (list.length ? page + 1 : page), limit: 20, total: Number(pg.total || 0), list };
}

async function search(b) {
  const page = pageOf(b);
  const wd = argOf(b, ['wd', 'keyword', 'key', 'searchKey'], '');
  if (!wd) return { page, pagecount: page, limit: 20, total: 0, list: [] };
  const d = await api('/api/v1/search', 'page=' + page + '&wd=' + encodeURIComponent(wd), 'GET', null);
  const list = vodRows(d && d.hits);
  const totalPages = Number((d && d.total_pages) || 0);
  return { page, pagecount: totalPages || (list.length ? page + 1 : 1), limit: 20, total: Number((d && d.total) || list.length), list };
}

async function detail(b) {
  const ids = Array.isArray(b && b.id) ? b.id : [idOf(b)];
  const list = [];
  for (const id of ids.filter(Boolean)) {
    const d = await api('/api/v1/video/detail', 'id=' + encodeURIComponent(id), 'GET', null);
    const v = (d && d.vod_info) || d || {};
    // vod_url_with_player 每项：{name:'4K', url:'第1集$tk:...'}。
    // 播放票据的 token 必须是 'tk:...' 这一段（实测：整段 '第1集$tk:...' 或去掉 tk: 前缀都会报 4805）。
    // 所以详情里按线路（name）分组，每集写成 集名$tk:...，票据只取 $ 后的 tk: 段。
    // 注意：每条线路的 url 字段里是全部集数，用 '#' 分隔，每集是 "集名$tk:..."。
    // 之前错把整个字段当成一集，还把里面的 $ 和 # 全替换成空格，
    // 结果变成一集巨型文本、集数也不对。先按 '#' 切集，再按 '$' 切集名和 token。
    const groups = {};
    for (const pp of (v.vod_url_with_player || [])) {
      const gname = String(pp.name || pp.player || pp.play_from || '播放').replace(/[$#]/g, ' ');
      const u = String(pp.url || pp.play_url || pp.playUrl || '');
      for (const seg of u.split('#')) {
        if (!seg) continue;
        const idx = seg.indexOf('$');
        const ep = idx === -1 ? '播放' : seg.slice(0, idx);
        const token = idx === -1 ? seg : seg.slice(idx + 1);
        if (!token) continue;
        (groups[gname] = groups[gname] || []).push(String(ep).replace(/[$#]/g, ' ') + '$' + token);
      }
    }
    const gnames = Object.keys(groups);
    const plays = gnames.map((g) => groups[g].join('#')).join('$$$');
    list.push({
      vod_id: id, vod_name: v.vod_name || '', vod_pic: v.vod_pic || '', vod_remarks: v.vod_remarks || '',
      vod_year: v.vod_year, vod_area: v.vod_area, vod_actor: v.vod_actor || '', vod_director: v.vod_director || '',
      vod_content: v.vod_content || v.vod_blurb || '',
      vod_play_from: gnames.join('$$$') || 'MiNO4K', vod_play_url: plays,
    });
  }
  return { list };
}

async function ticket(token) {
  const d = await api('/api/v1/vod/ticket', '', 'POST', JSON.stringify({ token }));
  return (d && d.ticket) || '';
}

// 票据是 base64 编码的 JSON，但有的票据后面还跟了 64 字节二进制签名，
// 直接 JSON.parse 会报 "Unexpected non-whitespace character"。
// 只取第一个完整 JSON 对象再解析。
function parseTicketJson(text) {
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') { depth--; if (depth === 0) return JSON.parse(text.slice(0, i + 1)); }
  }
  return JSON.parse(text);
}

async function resolve(ticketStr) {
  let j;
  try { j = parseTicketJson(Buffer.from(ticketStr, 'base64').toString('utf8')); } catch (e) { return ['', '']; }
  // ticket 是 base64 编码的 JSON，url / parse_api 在 data 里（不是顶层）。
  const dd = j.data || {};
  const url = dd.url || j.url || '';
  let parseApi = String(dd.parse_api || j.parse_api || '').replace(/\u00026/g, '&').split('\u0002').join('');
  if (!url) return ['', ''];
  if (!parseApi) return [url, ''];
  if (parseApi.startsWith('/')) parseApi = HOST + parseApi;
  let candidates = [];
  if (parseApi.indexOf('{md5}') !== -1) {
    const md5 = crypto.createHash('md5').update(url).digest('hex');
    candidates = [parseApi.split('{md5}').join(md5), parseApi.split('{md5}').join(encodeURIComponent(url))];
  } else {
    candidates = [parseApi + encodeURIComponent(url)];
  }
  for (const cand of candidates) {
    for (let i = 0; i < 2; i++) {
      try {
        const r = await request(cand, { method: 'GET', headers: { 'User-Agent': UA }, timeout: 25000 });
        const text = r.body.toString('utf8').trim();
        if (/^https?:/.test(text)) return [text.split('\n')[0].trim(), cand];
        try {
          const jj = JSON.parse(text);
          const u = jj.url || (jj.data && jj.data.url) || '';
          if (/^https?:/.test(u)) return [u, cand];
        } catch (e) { /* 不是 JSON，继续 */ }
        break;
      } catch (e) { /* 超时/失败，重试一次 */ }
    }
  }
  return ['', candidates[0] || ''];
}

async function play(b) {
  const id = idOf(b);
  if (/\.m3u8|\.mp4/i.test(id) && /^https?:/.test(id)) return { parse: 0, url: id, header: { 'User-Agent': UA } };
  const playStr = id.indexOf('|') === -1 ? id.split('$').pop() : id.slice(id.indexOf('|') + 1);
  const t = await ticket(playStr);
  const directUrl = await resolve(t);
  const header = { 'User-Agent': UA };
  if (/^https?:/.test(directUrl[0])) return { parse: 0, url: directUrl[0], header };
  if (/^https?:/.test(directUrl[1])) return { parse: 1, url: directUrl[1], header };
  return { parse: 1, url: '', header };
}

const meta = { key: 'mino', name: 'MiNO4K', type: 3, searchable: 1, quickSearch: 1, filterable: 1 };

async function safe(fn, fallback) {
  try { return await fn(); } catch (e) { console.error('[MiNO4K] ' + (e && e.message ? e.message : e)); return fallback; }
}
module.exports = {
  meta,
  api: async (fastify) => {
    fastify.post('/init', async () => ({}));
    fastify.post('/home', async () => safe(home, { class: CLASSES, filters: FILTERS, list: [] }));
    fastify.post('/category', async (req) => safe(() => category(req.body || {}), { list: [], page: 1, pagecount: 1, limit: 20, total: 0 }));
    fastify.post('/search', async (req) => safe(() => search(req.body || {}), { list: [], page: 1, pagecount: 1, limit: 20, total: 0 }));
    fastify.post('/detail', async (req) => safe(() => detail(req.body || {}), { list: [] }));
    fastify.post('/play', async (req) => safe(() => play(req.body || {}), { parse: 1, url: '' }));
  },
};
