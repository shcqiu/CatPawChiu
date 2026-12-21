/**
 * TG频道（上游 key: tgchannel，站源名「「盘」TG搜」）
 *
 * 对齐上游 _9r 的实现：
 *   home     用 homeChannelUsername 当分类，channelNameMap 映射显示名
 *   category 抓 ${url}/s/<频道>，分页游标是消息 id（before=）
 *   search   并发抓 ${url}/s/<频道>?q=<词>；保留网盘直链与帖子内 t.me 消息链接两类条目
 *   detail   把 id 中 | 分隔的链接交给 pan.js 解析；t.me 消息 / telegra 页面再展开一次
 *
 * 配置见 src/website/tgchannel.js（DB /tgchannel，与上游 jst 字段一致）。
 */
import {init as _init, detail as _detail, proxy, play, getPanInfos} from '../../util/pan.js';
import * as cheerio from 'cheerio';
import {ConverterFactory} from 'opencc-js/core';
import toSimplifiedChinese from 'opencc-js/to/cn';
import {fetchTgHtml, describeTgError} from '../../util/tg-fetch.js';
import {
  getHomeChannelUsernameCache,
  getChannelUsernameCache,
  getCountCache,
  getUrlCache,
  getPicCache,
  getNameMapCache,
  getProxyCache,
} from '../../website/tgchannel.js';

// 繁简转换器与 tgsou.js / danmu-service 同源，构建一次全局复用
const toSimplified = ConverterFactory(toSimplifiedChinese);

const isTgLink = (u) => /t\.me\/.+\/.+/.test(String(u || ''));
const isTelegraLink = (u) => /^https?:\/\/(?:telegra\.ph|graph\.org|telesign\.me)\//i.test(String(u || ''));
const panOf = (link) => getPanInfos().find(pan => pan.validator(link));

function findImg(node) {
  const style = node.attr('style') || '';
  const m = /background-image:url\('([^']+)'\)/.exec(style);
  return m?.[1];
}

function replaceTitle(text) {
  let t = String(text || '');
  t = t.replace(/https?:\/\/[^\s]+/gi, '');
  t = t.split(/名称[：|:]/)?.[1] || t;
  t = t.split(/\(|（/)?.[0] || t;
  t = t.split('\n')?.[0] || t;
  t = t.split(' ').slice(0, 2).join(' ');
  t = t.split(/，|,/)?.[0];
  return (t || '').trim();
}

/**
 * 空白 / 标点 / 符号（ASCII + 常见全角/CJK）。
 * 不用 /[\s\p{P}\p{S}]/u：部分移动端 JS 引擎不支持 Unicode 属性转义，
 * 会在加载 bundle 时直接抛 "Invalid property name in character class"。
 */
const PUNCT_SYMBOL_RE = /[\s!-\/:-@\[-`{-~\u00a1-\u00bf\u2000-\u206f\u2e00-\u2e7f\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65\uffe0-\uffee]+/g;

/** 繁转简 + 小写 + 去掉空白/标点，避免标题写法差异影响匹配 */
function normalizeForMatch(text) {
  return toSimplified(String(text || '').toLowerCase()).replace(PUNCT_SYMBOL_RE, '');
}

/**
 * 本地关键词匹配：Telegram 网页版频道搜索 ?q= 对中文是单字模糊匹配
 * （搜「好女无双」会带出只含「好」「女」「无」「双」任意字的帖子），结果里混入大量无关内容。
 * 这里要求标题+正文（繁简归一后）完整包含关键词；多个词用空格分隔时按 AND 处理。
 */
function matchKeyword(item, wd) {
  const tokens = String(wd || '').trim().split(/\s+/).filter(Boolean)
    .map(normalizeForMatch).filter(Boolean);
  if (!tokens.length) return true;
  const hay = normalizeForMatch(`${item.title || ''}\n${item.description || ''}`);
  return tokens.every((t) => hay.includes(t));
}

/** 从一组 <a> 节点里取网盘链接（上游 v9r 同时看正文与内联按钮） */
function panLinksFromNodes(nodes) {
  const out = [];
  for (const node of nodes || []) {
    const href = node.attribs?.href;
    if (href && panOf(href) && !out.includes(href)) out.push(href);
  }
  return out;
}

function firstTgLink(nodes) {
  for (const node of nodes || []) {
    const href = node.attribs?.href;
    if (isTgLink(href)) return href;
  }
}

function linksFromText(text) {
  const out = [];
  for (const link of String(text || '').match(/https?:\/\/[^\s]+/gi) || []) {
    if (panOf(link) && !out.includes(link)) out.push(link);
  }
  return out;
}

const TG_TIMEOUT = 15000;

/**
 * 点击条目时 detail 的硬性时间上限。
 *
 * pan.js 里各网盘的 axios 请求都没有超时（默认 0 = 永不超时），
 * 只要有一个网盘接口卡住（123/115/quark 被限流、连接被黑洞），
 * 这个 /detail 就永远不返回，客户端一直等下去，表现就是「一点击就卡死」。
 * 这里给整条解析链套一个总闸，超时就带着已解析到的线路返回，绝不挂住请求。
 */
const DETAIL_DEADLINE_MS = Math.max(1000, Number(process.env.TG_DETAIL_DEADLINE_MS || 15000));
/** 一条帖子最多解析几个网盘链接（多到十几个只会把时间拖长） */
const MAX_LINKS_PER_ITEM = Math.max(1, Number(process.env.TG_MAX_LINKS || 8));
/** 单条详情最多回多少个选集，防止超大分享把响应体和客户端渲染撑爆 */
const MAX_EPISODES = Math.max(1, Number(process.env.TG_MAX_EPISODES || 400));

const TIMEOUT = Symbol('tg-timeout');

/** 给一个 promise 套超时：超时返回 TIMEOUT，原 promise 的异常一律吞掉不外泄 */
function withDeadline(promise, ms) {
  const work = Promise.resolve(promise).catch(() => null);
  let timer;
  const guard = new Promise((resolve) => {
    timer = setTimeout(() => resolve(TIMEOUT), ms);
  });
  return Promise.race([work, guard]).finally(() => clearTimeout(timer));
}

/** 把 froms / urls 两个平行数组按上限截断后再拼串 */
function joinCapped(froms, urls, max = MAX_EPISODES) {
  const f = froms.slice(0, Math.max(1, max));
  const u = urls.slice(0, Math.max(1, max));
  return {froms: f.join('$$$'), urls: u.join('$$$')};
}

/**
 * 抓 t.me 页面。
 *
 * 代理默认直连（与原实现一致，环境里那个失效的 HTTPS_PROXY 也不会再影响它），
 * 但不再是写死直连：配置项 proxy 打开后就走代理，见 util/tg-fetch.js。
 * 同时带上 1 分钟缓存、并发上限与 429 退避重试。
 */
async function getHtml(url, proxy, timeout = TG_TIMEOUT) {
  return fetchTgHtml(url, {timeout, proxy});
}

/** 一条帖子 -> 可播条目 */
async function parseChannelHtml(channelLink, proxy) {
  const $ = cheerio.load(await getHtml(channelLink, proxy));
  $('br').replaceWith('\n');
  const rs = [];
  for (const block of $('.tgme_widget_message')) {
    const post = block.attribs?.['data-post'];
    const node = $(block);
    const cover = findImg(node.find('.tgme_widget_message_photo_wrap'));
    const textNode = node.find('.tgme_widget_message_text');
    const text = textNode.text();
    // 上游 v9r：正文 <a> + 内联按钮 <a> 都算，缺了按钮会漏一大半资源
    const anchors = [...textNode.find('a'), ...node.find('.tgme_widget_message_inline_button a')];
    const panLinks = panLinksFromNodes(anchors);
    const links = panLinks.length ? [...panLinks] : [];
    if (!links.length) {
      const tgLink = firstTgLink(anchors);
      if (tgLink) links.push(tgLink);
      const telegra = anchors.map(a => a.attribs?.href).find(isTelegraLink);
      if (telegra) links.push(telegra);
    }
    if (!links.length) continue;
    rs.push({
      id: links.join('|'),
      title: replaceTitle(text),
      description: text,
      cover,
      panLinks,
      messageId: Number(String(post || '').split('/')[1]) || 0,
    });
  }
  return rs;
}

/** t.me 消息页 / telegra 页面兜底展开 */
async function expandLink(link, baseUrl, proxy) {
  const url = isTgLink(link) ? String(link).replace(/^https?:\/\/t\.me/, baseUrl) : link;
  const $ = cheerio.load(await getHtml(url, proxy));
  const desc = $('meta[property="og:description"]').attr('content') || '';
  const links = linksFromText(desc);
  if (links.length) return links;
  // telegra/graph 正文里的 <a>
  return panLinksFromNodes($('.tgme_widget_message_text a, a').toArray());
}

async function init(inReq, outResp) {
  await _init(inReq, outResp);
  return {};
}

async function home(inReq) {
  const [channels, names] = await Promise.all([
    getHomeChannelUsernameCache(inReq.server),
    getNameMapCache(inReq.server),
  ]);
  return {
    class: channels.map(id => ({type_id: id, type_name: names[id] || id})),
  };
}

// 分页游标：key = 频道 + 关键词。
// 旧实现只按频道名存键，同一频道的搜索页与分类页、两路并发翻页会互相覆盖串页。
const channelEndIdMap = new Map();
const channelCurrentIdMap = new Map();
const cursorKey = (id, wd) => `${id}\u0000${String(wd || '').trim()}`;

async function listChannel(server, id, page = 1, wd = '') {
  const [url, cfg, proxy] = await Promise.all([
    getUrlCache(server), getPicCache(server), getProxyCache(server),
  ]);
  const key = cursorKey(id, wd);
  const cursor = channelCurrentIdMap.get(key);
  // Telegram 搜索不做繁简归一：繁体关键词先转简体再抓，否则频道里的简体帖子搜不到
  const q = wd ? toSimplified(String(wd).trim()) : '';
  const qs = [];
  if (q) qs.push(`q=${encodeURIComponent(q)}`);
  if (page > 1 && cursor) qs.push(`before=${cursor}`);
  const data = await parseChannelHtml(`${url}/s/${id}${qs.length ? `?${qs.join('&')}` : ''}`, proxy);
  if (!data.length) return {list: [], isLast: true, pic: cfg};
  const oldest = data[0].messageId;
  const isLast = page > 1 && oldest === cursor;
  channelCurrentIdMap.set(key, oldest);
  if (page === 1) channelEndIdMap.set(key, data[data.length - 1].messageId);
  // Telegram ?q= 中文单字模糊匹配：按完整关键词本地过滤，游标仍用过滤前的 data 计算，翻页不漏帖
  const matched = q ? data.filter((item) => matchKeyword(item, q)) : data;
  return {list: matched.reverse(), isLast, pic: cfg};
}

function toVod(item, channel, names, pic) {
  const panNames = [];
  let panPic;
  const links = item.panLinks.length ? item.panLinks : String(item.id).split('|');
  for (const link of links) {
    const info = panOf(link);
    if (info) {
      if (!panNames.includes(info.name)) panNames.push(info.name);
      if (!panPic) panPic = info.pic;
    }
  }
  return {
    vod_id: item.id,
    vod_name: item.title,
    vod_pic: (pic ? (item.cover || panPic) : panPic) || 'https://telegram.org/img/apple-touch-icon.png',
    vod_remarks: [panNames.join('/'), names[channel] || channel].filter(Boolean).join(':'),
    rawData: item,
  };
}

async function category(inReq) {
  const page = Number(inReq.body?.page) || 1;
  const rawId = String(inReq.body?.id || '');
  // 兼容 id 自带 ?q= 的调用（搜索页历史写法）
  const [id, query] = rawId.split('?q=');
  const wd = query ? decodeURIComponent(query) : '';
  try {
    const {list, isLast, pic} = await listChannel(inReq.server, id, page, wd);
    const names = await getNameMapCache(inReq.server);
    const vods = list.map(item => {
      const v = toVod(item, id, names, pic);
      delete v.rawData;
      return v;
    });
    return {
      page,
      pagecount: vods.length && !isLast ? page + 1 : page,
      list: vods,
    };
  } catch (e) {
    // 抓取失败就报错，不能吞成空列表：否则「频道挂了」和「这页真的没资源」在客户端无法区分
    const reason = describeTgError(e, e?.tgStatus);
    console.error('[tgchannel] category failed', rawId, reason);
    throw new Error(`TG频道 抓取失败：${id || rawId} ${reason}`);
  }
}

async function detail(inReq, outResp) {
  const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
  const [url, names, proxy] = await Promise.all([
    getUrlCache(inReq.server),
    getNameMapCache(inReq.server),
    getProxyCache(inReq.server),
  ]);
  const videos = [];
  const notes = [];
  for (const raw of ids) {
    const id = String(raw || '');
    const started = Date.now();
    let links = id.split('|').filter(Boolean).slice(0, MAX_LINKS_PER_ITEM);
    let note = '';
    if (links.length === 1 && (isTgLink(links[0]) || isTelegraLink(links[0]))) {
      const expanded = await withDeadline(expandLink(links[0], url, proxy), DETAIL_DEADLINE_MS);
      if (expanded === TIMEOUT) {
        note = '展开帖子超时';
        links = [];
      } else {
        links = (expanded || []).slice(0, MAX_LINKS_PER_ITEM);
      }
    }
    let parsed = null;
    if (links.length) {
      const budget = Math.max(1000, DETAIL_DEADLINE_MS - (Date.now() - started));
      const result = await withDeadline(_detail(links, inReq), budget);
      if (result === TIMEOUT) {
        note = note || '解析网盘超时';
      } else {
        parsed = result;
      }
    }
    const vod = {vod_id: id};
    // 上游 d3i：把列表阶段记住的名字回写，客户端详情标题不会变空
    const known = Object.entries(names).find(([ch]) => id.includes(ch));
    if (known) vod.vod_name = known[1];
    if (parsed) {
      const capped = joinCapped(String(parsed.froms || '').split('$$$'), String(parsed.urls || '').split('$$$'));
      vod.vod_play_from = capped.froms;
      vod.vod_play_url = capped.urls;
      vod.vod_links = parsed.links;
    }
    if (note) {
      vod.msg = `TG频道 ${note}（${DETAIL_DEADLINE_MS}ms 上限），已返回能拿到部分`;
      notes.push(note);
    }
    videos.push(vod);
  }
  const out = {list: videos};
  if (notes.length) {
    // 让客户端知道「不是没资源，是解析超时」，而不是白屏/干等
    out.msg = `TG频道 详情部分超时：${notes.join('、')}`;
  }
  return out;
}

async function search(inReq) {
  const [count, channels, url, names, pic, proxy] = await Promise.all([
    getCountCache(inReq.server),
    getChannelUsernameCache(inReq.server),
    getUrlCache(inReq.server),
    getNameMapCache(inReq.server),
    getPicCache(inReq.server),
    getProxyCache(inReq.server),
  ]);
  const wd = String(inReq.body?.wd || '').trim();
  if (!channels.length) return {page: 1, pagecount: 1, list: []};
  // Telegram 搜索不做繁简归一：繁体关键词先转简体再抓
  const q = wd ? toSimplified(wd) : '';

  const failed = [];
  const perChannel = await Promise.all(channels.map(async (ch) => {
    try {
      const qs = `q=${encodeURIComponent(q)}`;
      const data = await parseChannelHtml(`${url}/s/${ch}?${qs}`, proxy);
      // Telegram ?q= 中文单字模糊匹配：按完整关键词本地过滤，避免无关帖子混进结果
      const matched = q ? data.filter(item => matchKeyword(item, q)) : data;
      // 上游 f3i：网盘直链或帖子内 t.me 消息链接都算，别只留直链
      const usable = matched.filter(item => item.panLinks.length || item.id.split('|').some(isTgLink));
      return (count > 0 ? usable.slice(0, count) : usable).map(item => toVod(item, ch, names, pic));
    } catch (e) {
      const reason = describeTgError(e, e?.tgStatus);
      failed.push({channel: ch, reason});
      console.error('[tgchannel] search channel failed', ch, reason);
      return [];
    }
  }));

  const seen = new Set();
  const list = [];
  for (const arr of perChannel) {
    for (const v of arr) {
      if (seen.has(v.vod_id)) continue;
      seen.add(v.vod_id);
      delete v.rawData;
      list.push(v);
    }
  }
  // 一条都没搜到、而且有频道是「抓取失败」：抛错，而不是把网络故障伪装成「没有资源」
  if (!list.length && failed.length) {
    const detail = failed.slice(0, 3).map(f => `${f.channel}（${f.reason}）`).join('、');
    throw new Error(`TG频道 搜索失败：${failed.length}/${channels.length} 个频道抓取失败，例如 ${detail}`);
  }
  const out = {page: 1, pagecount: 1, list};
  if (failed.length) {
    // 部分频道失败：结果照常返回，同时把失败原因带回去
    out.msg = `部分频道抓取失败（${failed.length}/${channels.length}）：`
      + failed.slice(0, 5).map(f => `${f.channel} ${f.reason}`).join('；');
    out.failed = failed;
  }
  return out;
}

export default {
  meta: {
    key: 'tgchannel',
    name: 'TG频道',
    type: 3,
  },
  api: async (fastify) => {
    fastify.post('/init', init);
    fastify.post('/home', home);
    fastify.post('/category', category);
    fastify.post('/detail', detail);
    fastify.post('/play', play);
    fastify.post('/search', search);
    fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', proxy);
  },
};
