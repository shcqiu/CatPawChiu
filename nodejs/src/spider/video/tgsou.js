/**
 * TG搜（盘）
 *
 * 配置优先级：DB /tgsou → index.config.js 里的 server.config.tgsou → 内置默认（逐字段回落）
 * （旧实现只读 DB，配置文件里的 url / count / channelUsername 完全不生效）
 *   url               TG 域名，默认 https://t.me
 *   count             单频道最多取几条资源，空/0 表示不限
 *   channelUsername   频道用户名，逗号分隔；实际频道池还会并上 tgchannel 的整池（默认 22 个）
 *   pic               是否显示帖子配图
 *   channelNameMap    {用户名: 显示名}
 *   proxy             代理：false/空=直连（默认）；true=用环境变量代理；字符串/对象=指定代理
 *
 * 实现：直接抓 https://t.me/s/<频道>?q=<关键词> 的网页版搜索页（`.tgme_widget_message`），
 * 解析帖子正文与内联按钮里的网盘分享链接，再交给 util/pan.js 解析成播放线路。
 * 不依赖任何第三方搜索服务（原生 tgsou 用的 tgsou.fish2018.ip-ddns.com 已失效）。
 *
 * 抓取统一走 util/tg-fetch.js：默认直连、可配代理、1 分钟缓存、并发上限 4、
 * 429/5xx 指数退避重试；「抓取失败」和「确实没结果」在 search 里是两回事。
 */
import {init as _init, detail as _detail, proxy, play, getPanInfos} from '../../util/pan.js';
import * as cheerio from 'cheerio';
import {ConverterFactory} from 'opencc-js/core';
import toSimplifiedChinese from 'opencc-js/to/cn';
import {fetchTgHtml, describeTgError} from '../../util/tg-fetch.js';
import {getChannelUsernameCache} from '../../website/tgchannel.js';

// 繁简转换器与 danmu-service/utils/zh-util.js 同源，构建一次全局复用
const toSimplified = ConverterFactory(toSimplifiedChinese);

const DEFAULTS = {
  url: 'https://t.me',
  count: '',
  channelUsername: '',
  pic: true,
  channelNameMap: {},
  proxy: false,
};

const TG_TIMEOUT = 15000;

const asList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(','))
  .map(s => String(s || '').trim()).filter(Boolean);

/**
 * 读取配置：DB /tgsou 优先，缺字段再回落 server.config.tgsou，最后用内置默认。
 *
 * 旧实现只读 DB /tgsou，config 文件里的 url / count / channelUsername 形同虚设。
 * count、pic 这类「0 / false 也是有效值」的字段必须用 hasOwnProperty 判断，
 * 不能用 `obj[key] || 默认值`——否则用户填 0、关图片都会被默认值吞掉。
 */
async function readCfg(server) {
  const dbObj = (await server.db.getObjectDefault('/tgsou', {})) || {};
  const fileObj = server.config?.tgsou || {};
  const pick = (key) => {
    if (Object.prototype.hasOwnProperty.call(dbObj, key)) return dbObj[key];
    if (Object.prototype.hasOwnProperty.call(fileObj, key)) return fileObj[key];
    return DEFAULTS[key];
  };
  const count = Number(pick('count'));
  const own = asList(pick('channelUsername'));
  // 频道池：直接复用 tgchannel 的整池（默认就是那 22 个频道），再并上 tgsou 自己配的频道去重。
  // 旧实现的池子里只有一个频道，搜索面比 tgchannel 窄一大截。
  let pool = [];
  try {
    pool = await getChannelUsernameCache(server);
  } catch (e) {
    console.warn('[tgsou] 读取 tgchannel 频道池失败，只用自身配置：', e?.message || e);
  }
  const channels = [...new Set([...own, ...pool])];
  const nameMap = pick('channelNameMap');
  return {
    url: String(pick('url') || '').trim().replace(/\/+$/, '') || DEFAULTS.url,
    count: Number.isFinite(count) && count > 0 ? Math.floor(count) : 0,
    channels,
    pic: pick('pic') !== false,
    nameMap: nameMap && typeof nameMap === 'object' ? nameMap : {},
    proxy: pick('proxy'),
  };
}

/** 从背景图 style 里取封面 */
function findImg(node) {
  const style = node.attr('style');
  const m = /background-image:url\('([^']+)'\)/.exec(style || '');
  return m && m.length > 1 ? m[1] : undefined;
}

/** 帖文 -> 干净标题 */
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

const isTgLink = (u) => /t\.me\/.+\/.+/.test(String(u || ''));
// telegra.ph / graph.org 文章页：部分频道把网盘链藏在文章里，帖子本身只给文章链接
const isTelegraLink = (u) => /^https?:\/\/(?:telegra\.ph|graph\.org)\//i.test(String(u || ''));
const panOf = (link) => getPanInfos().find(pan => pan.validator(link));

function panLinksFromNodes(nodes) {
  const rs = [];
  for (const node of nodes) {
    const link = node.attribs?.href;
    if (link && panOf(link)) rs.push(link);
  }
  return rs;
}

function panLinksFromText(text) {
  const rs = [];
  const links = String(text || '').match(/https?:\/\/[^\s]+/gi) || [];
  for (const link of links) {
    if (panOf(link)) rs.push(link);
  }
  return rs;
}

function tgMsgLinkFromNodes(nodes) {
  for (const node of nodes) {
    const link = node.attribs?.href;
    if (isTgLink(link)) return link;
  }
  return undefined;
}

/** 从文本 / <a> 里挑出 telegra.ph / graph.org 文章链接（去重） */
function telegraLinksFrom(text, nodes = []) {
  const out = [];
  const push = (u) => {
    const s = String(u || '').trim();
    if (isTelegraLink(s) && !out.includes(s)) out.push(s);
  };
  const matches = String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || [];
  matches.forEach(push);
  for (const node of nodes) push(node.attribs?.href);
  return out;
}

/**
 * telegra 文章正文 text() 会把相邻 <a> 的文字粘到 URL 尾部（如 ...pwd=8888UC），
 * 这里做一次保守清洗：砍掉 URL 后面的中文/箭头/HTML 实体，去掉行尾标点。
 */
function cleanArticleUrl(raw) {
  let s = String(raw || '').replace(/&amp;/g, '&');
  // URL 之后紧跟的中文或常见装饰字符不属于链接
  s = s.replace(/[\u4e00-\u9fa5【】《》「」（）()→►▶|｜]+.*$/, '');
  // 百度/阿里提取码固定 4 位：<a href>UC</a> 的文字会粘到 pwd=8888 后面，截回 4 位
  s = s.replace(/([?&]pwd=)([a-zA-Z0-9]{4})[a-zA-Z0-9]+/i, '$1$2');
  s = s.replace(/[)\]}>）】》」』〕〗〉﹞、。，,;；!?！？]+$/, '');
  return s;
}

/**
 * 抓 telegra 文章页，提取里面的网盘分享链接。
 * 复用 fetchTgHtml 的缓存 / 并发闸门 / 重试 / 代理配置，只是超时更短：
 * 文章解析属于「多捞一条路」的增强，失败不能拖垮整条详情。
 */
async function panLinksFromTelegra(articleUrl, cfg) {
  const html = await fetchTgHtml(articleUrl, {timeout: TG_TIMEOUT, proxy: cfg?.proxy, cache: true});
  const $ = cheerio.load(html);
  const body = $('.tl_article').text() || $('body').text() || '';
  const anchors = [...$('.tl_article a'), ...$('a')];
  const textLinks = (body.match(/https?:\/\/[^\s]+/gi) || []).map(cleanArticleUrl);
  const links = [
    ...textLinks.filter(panOf),
    ...panLinksFromNodes(anchors),
  ];
  return [...new Set(links)];
}

/** 并发展开一批 telegra 文章链接 -> 网盘链接；单条失败不影响其它 */
async function expandTelegraLinks(articleLinks, cfg) {
  const unique = [...new Set(articleLinks.filter(isTelegraLink))];
  const settled = await Promise.allSettled(unique.map((u) => panLinksFromTelegra(u, cfg)));
  const out = [];
  for (const r of settled) {
    if (r.status !== 'fulfilled') continue;
    for (const link of r.value) if (!out.includes(link)) out.push(link);
  }
  return out;
}

/** 抓频道页（带 ?q= 就是该频道内的关键词搜索） */
async function parseChannelHtml(url, cfg) {
  const html = await fetchTgHtml(url, {timeout: TG_TIMEOUT, proxy: cfg?.proxy});
  const $ = cheerio.load(html);
  $('br').replaceWith('\n');
  const blocks = $('.tgme_widget_message');
  const rs = [];
  for (const block of blocks) {
    const post = block.attribs?.['data-post'];
    const node = $(block);
    const cover = findImg(node.find('.tgme_widget_message_photo_wrap'));
    const textEl = node.find('.tgme_widget_message_text');
    const text = textEl.text();
    const title = replaceTitle(text);
    // 对齐上游 v9r：正文 <a> 与内联按钮 <a> 都要看，只取正文会漏内联按钮里的网盘
    const anchors = [...textEl.find('a'), ...node.find('.tgme_widget_message_inline_button a')];
    const inlineLinks = panLinksFromNodes(anchors);
    let links = inlineLinks;
    if (!links.length) {
      // 正文没直出网盘链：先看有没有 telegra 文章链接（detail 阶段展开取网盘链）
      const telegra = telegraLinksFrom(text, anchors);
      if (telegra.length) links = telegra;
    }
    if (!links.length) {
      // 再退化为「帖子内 t.me 消息链接」，detail 阶段再打开解析
      const tgLink = tgMsgLinkFromNodes(anchors);
      if (tgLink) links = [tgLink];
    }
    if (!links.length) continue;
    rs.push({
      id: links.join('|'),
      title,
      description: text,
      cover,
      panLinks: inlineLinks,
      messageId: post ? Number(String(post).split('/')[1]) || 0 : 0,
    });
  }
  return rs;
}

/** 单条消息页（搜索页里只拿到 t.me 消息链接时兜底再解析一次） */
async function parseMessageHtml(msgLink, baseUrl, cfg) {
  const url = String(msgLink).replace(/^https?:\/\/t\.me/, baseUrl);
  const html = await fetchTgHtml(url, {timeout: TG_TIMEOUT, proxy: cfg?.proxy});
  const $ = cheerio.load(html);
  const desc = $('meta[property="og:description"]').attr('content') || '';
  const direct = panLinksFromText(desc);
  return {
    title: replaceTitle(desc),
    cover: $('meta[property="og:image"]').attr('content'),
    // 优先直出网盘链；没有就带出 telegra 文章链接，交给 detail 展开
    links: direct.length ? direct : telegraLinksFrom(desc, [...$('a')]),
  };
}

/**
 * 翻页游标：key = 频道 + 关键词。
 *
 * 旧实现用 `channelCurrentIdMap[id]`，一个频道只存一个游标，而且是模块级全局：
 * 同一个频道里「分类翻页」和「频道内搜索翻页」会互相覆盖，两路并发点下一页直接串页。
 */
const cursorKey = (id, wd) => `${id}\u0000${String(wd || '').trim()}`;
const channelCurrentIdMap = new Map();

/** 抓某个频道的第 page 页（wd 非空 = 频道内搜索） */
async function listChannel(server, id, page = 1, wd = '') {
  const cfg = await readCfg(server);
  const key = cursorKey(id, wd);
  const cursor = channelCurrentIdMap.get(key);
  // Telegram 搜索不做繁简归一：繁体关键词先转简体再抓，否则频道里的简体帖子搜不到
  const q = wd ? toSimplified(String(wd).trim()) : '';
  const qs = [];
  if (q) qs.push(`q=${encodeURIComponent(q)}`);
  if (page > 1 && cursor) qs.push(`before=${cursor}`);
  const link = `${cfg.url}/s/${id}${qs.length ? `?${qs.join('&')}` : ''}`;
  const data = await parseChannelHtml(link, cfg);
  if (!data.length) return {cfg, list: [], isLast: true};
  // data 按页面顺序（旧 -> 新），最旧一条决定下一页的 before 游标
  const oldest = data[0].messageId;
  // 翻页后拿到的「最旧一条」和上一页一样，说明已经到频道最早的消息，避免无限翻页
  const isLast = page > 1 && oldest === cursor;
  channelCurrentIdMap.set(key, oldest);
  // Telegram ?q= 中文单字模糊匹配：按完整关键词本地过滤，游标仍用过滤前的 data 计算，翻页不漏帖
  const matched = q ? data.filter((item) => matchKeyword(item, q)) : data;
  return {cfg, list: matched.reverse(), isLast};
}

// 列表阶段记住 id -> 标题，上游 v3i detail 就是靠这张表回写 vod_name
const titleById = new Map();
// detail 里的 vod_id 是一串网盘链接，拿它去查 channelNameMap 永远查不到（键是频道名），
// 这里一并记下「这条资源来自哪个频道」，nameMap 兜底才真能命中。
const channelById = new Map();

function toVod(item, cfg, channelKey) {
  const panNames = [];
  let panPic;
  const links = item.panLinks.length ? item.panLinks : String(item.id).split('|');
  for (const link of links) {
    const info = panOf(link);
    if (info) {
      panNames.push(info.name);
      if (!panPic) panPic = info.pic;
    }
  }
  // 只有 telegra 文章链的条目，备注给个「文章」标记，别显示成空的
  if (!panNames.length && links.some(isTelegraLink)) panNames.push('文章');
  const name = cfg.nameMap?.[channelKey] || channelKey;
  const vod = {
    vod_id: item.id,
    vod_name: item.title,
    vod_pic: (cfg.pic ? (item.cover || panPic) : panPic) || 'https://telegram.org/img/apple-touch-icon.png',
    vod_remarks: [panNames.join('/'), name].filter(Boolean).join(':'),
  };
  titleById.set(vod.vod_id, vod.vod_name);
  channelById.set(vod.vod_id, channelKey);
  return vod;
}

async function init(inReq, _outResp) {
  await _init(inReq, _outResp);
  return {};
}

async function home(inReq) {
  const cfg = await readCfg(inReq.server);
  return {
    class: cfg.channels.map(ch => ({
      type_id: ch,
      type_name: cfg.nameMap?.[ch] || ch,
    })),
  };
}

async function category(inReq) {
  const page = Number(inReq.body.page) || 1;
  const id = String(inReq.body.id || '');
  // 兼容 id 里自带 ?q=关键词 的调用
  const [ch, query] = id.split('?q=');
  const wd = query ? decodeURIComponent(query) : '';
  try {
    const {cfg, list, isLast} = await listChannel(inReq.server, ch, page, wd);
    const vods = list.map(item => toVod(item, cfg, ch));
    return {
      page,
      // 有数据且未到最早一条就给下一页，否则停在当前页（原实现用 消息ID/本页条数 当页数，翻页完全是乱的）
      pagecount: vods.length && !isLast ? page + 1 : page,
      list: vods,
    };
  } catch (e) {
    // 抓取失败就报错，不能吞成空列表：否则「频道挂了」和「这页确实没有资源」在客户端长得一模一样
    const reason = describeTgError(e, e?.tgStatus);
    console.error('[tgsou] category failed', id, reason);
    throw new Error(`TG搜 频道抓取失败：${ch || id} ${reason}`);
  }
}

async function search(inReq, _outResp) {
  const cfg = await readCfg(inReq.server);
  const wd = String(inReq.body.wd || '').trim();
  if (!cfg.channels.length) return {page: 1, pagecount: 1, list: [], msg: 'TG搜 没有可用的频道'};
  const failed = [];
  const results = await Promise.all(cfg.channels.map(async (ch) => {
    try {
      const {list} = await listChannel(inReq.server, ch, 1, wd);
      // 不要按「正文是否直出网盘链」过滤：很多频道把资源放在帖子内的 t.me 消息链接里，
      // 过滤掉会让搜索少一大半结果。这类条目的 detail 阶段会再打开消息页解析。
      const picked = cfg.count > 0 ? list.slice(0, cfg.count) : list;
      return picked.map(item => toVod(item, cfg, ch));
    } catch (e) {
      const reason = describeTgError(e, e?.tgStatus);
      failed.push({channel: ch, reason});
      console.error('[tgsou] search failed', ch, reason);
      return [];
    }
  }));
  const seen = new Set();
  const list = [];
  for (const arr of results) {
    for (const vod of arr) {
      if (seen.has(vod.vod_id)) continue;
      seen.add(vod.vod_id);
      list.push(vod);
    }
  }
  // 一条都没搜到、而且有频道是「抓取失败」：抛错，让调用方看到失败原因，
  // 而不是把网络故障当成「这个关键词没有资源」。
  if (!list.length && failed.length) {
    const detail = failed.slice(0, 3).map(f => `${f.channel}（${f.reason}）`).join('、');
    throw new Error(`TG搜 搜索失败：${failed.length}/${cfg.channels.length} 个频道抓取失败，例如 ${detail}`);
  }
  const out = {page: 1, pagecount: 1, list};
  if (failed.length) {
    // 部分频道失败：结果照常返回，同时把失败情况带回去，配置端/日志能看出来
    out.msg = `部分频道抓取失败（${failed.length}/${cfg.channels.length}）：`
      + failed.slice(0, 5).map(f => `${f.channel} ${f.reason}`).join('；');
    out.failed = failed;
  }
  return out;
}

async function detail(inReq, _outResp) {
  const ids = !Array.isArray(inReq.body.id) ? [inReq.body.id] : inReq.body.id;
  const cfg = await readCfg(inReq.server);
  const videos = [];
  for (const id of ids) {
    const one = String(id);
    let links = one.split('|');
    // 只有一条 t.me 消息链接：打开消息页取网盘链（或它里面的 telegra 文章链）
    if (links.length === 1 && isTgLink(links[0])) {
      const parsedMsg = await parseMessageHtml(links[0], cfg.url, cfg).catch(() => null);
      links = parsedMsg?.links?.length ? parsedMsg.links : [];
    }
    // 没有直出网盘链、但有 telegra 文章链接：抓文章展开出网盘链
    // 藏在 telegra 文章里的资源靠这一步捞出来
    if (links.length && !links.some(panOf) && links.some(isTelegraLink)) {
      const expanded = await expandTelegraLinks(links, cfg);
      if (expanded.length) links = expanded;
    }
    const parsed = links.length ? await _detail(links, inReq).catch(() => null) : null;
    const vod = {vod_id: id};
    // nameMap 的键是频道名，`cfg.nameMap?.[id]` 用网盘链接去查永远落空（原来的兜底等于没有）；
    // 用列表阶段记下的「id -> 频道」再查才有意义。
    const known = titleById.get(id) || cfg.nameMap?.[channelById.get(id)];
    if (known) vod.vod_name = known;
    if (parsed) {
      vod.vod_play_from = parsed.froms;
      vod.vod_play_url = parsed.urls;
      vod.vod_links = parsed.links;
    }
    videos.push(vod);
  }
  return {list: videos};
}

export default {
  meta: {
    key: 'tgsou',
    name: 'TG搜',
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
