import {load} from 'cheerio';
import {ua, init, detail as _detail, proxy, play, buildVodLinks} from '../../util/pan.js';
import {smart} from "../../website/muou.js";
import {resolveSubClasses, buildFilters} from '../../util/maccms-subclass.js';
import {TIMEOUT_LONG} from '../../util/timeouts.js';
import registerSpiderRoutes from './register.js';

// request() 失败时要能找到 server 去换域名，getUrl() 每次刷新这个句柄
let activeServer = null;

const getUrl = async (server) => {
  activeServer = server;
  return await smart.pick(server);
}

/**
 * 统一走 smart.fetchPage：按实时排名发请求，慢了对冲下一个域名。
 *
 * 旧实现是「失败一次 → smart.failover() 全量重探」，木偶 4 个域名实测要 7018ms
 * 才切过去，而且重探本身又发 6 个请求。对冲的做法是：900ms 没回来就把同一个 path
 * 发给第二域名，谁先回用谁 —— 稳态零开销，切换只要一个阈值。
 */
async function request(reqUrl, retry = 0) {
  try {
    const r = await smart.fetchPage(reqUrl, {
      server: activeServer,
      headers: {'User-Agent': ua},
      timeout: TIMEOUT_LONG,
      hedgeAfter: 900,
    });
    return r.body;
  } catch (err) {
    console.log(`[域名全部失败] 木偶: ${err.message} @ ${reqUrl}`);
    return '';
  }
}

async function home(_inReq, _outResp) {
  // 分类 id 与名称以站点实际为准（2026-12 实测）：
  // 27「短剧」在站点已空、25 早已改成「115臻享」、29「综艺」和 30「少儿」之前漏掉了
  const classes = [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '剧集'},
    {type_id: '3', type_name: '动漫'},
    {type_id: '4', type_name: '纪录片'},
    {type_id: '22', type_name: '欧美'},
    {type_id: '25', type_name: '115臻享'},
    {type_id: '29', type_name: '综艺'},
    {type_id: '30', type_name: '少儿'},
  ];
  // 子分类：上游同名源（muou）是「每个主类硬编码 class/area/year/by 四组」，
  // 这里照做但更进一步——抓页面拿站点真实词表，再逐个探测剔除 0 条的词，
  // 最后用硬编码词表兜底（页面抓不到的主类），保证 UI 一定有子分类可用。
  let subs = {};
  try {
    const base = await getUrl(_inReq.server);
    if (base) {
      subs = await resolveSubClasses({
        base,
        classes,
        fetchHtml: (u) => request(u),
      });
    }
  } catch (e) { subs = {}; }
  const filterObj = {};
  for (const c of classes) {
    const name = String(c.type_name || '');
    filterObj[c.type_id] = buildFilters(subs[c.type_id] || [], {
      area: true,
      year: true,
      by: true,
      byInit: /剧|电视|连续/.test(name) ? 'time' : '',
    });
  }
  return ({class: classes, filters: filterObj});
}

/**
 * 列表页的备注是「年份 + 类型 + 演员」混排，站点里全是制表符/换行，还会被
 * slice(30) 从 emoji 中间截断（客户端显示成「è」这类乱码）。这里统一压空白、
 * 按字符（而不是 UTF-16 码元）截断。
 */
function cleanRemarks(text, max = 24) {
  const s = String(text || '').replace(/[\s\u3000]+/g, ' ').trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max).join('') + '…' : s;
}

async function category(inReq, _outResp) {
  const url = await getUrl(inReq.server)
  const tid = inReq.body.id;
  const page = Math.max(1, parseInt(inReq.body.page) || 1);
  const filters = inReq.body.filters || {};
  // 上游用 show 路径；个别站只认 type 路径，这里都试一遍。
  // 顺序与上游一致：/show[/area/x][/by/y][/class/z]/id/{主类}/page/{page}[/year/y].html
  const enc = (s) => encodeURIComponent(String(s || ''));
  const buildShow = (f) => {
    let u = '/index.php/vod/show';
    if (f.area) u += `/area/${enc(f.area)}`;
    const by = f.by || f.sort;
    if (by) u += `/by/${enc(by)}`;
    if (f.class) u += `/class/${enc(f.class)}`;
    u += `/id/${tid}/page/${page}`;
    if (f.year) u += `/year/${enc(f.year)}`;
    return u + '.html';
  };
  const buildType = (f) => {
    const q = new URLSearchParams();
    if (f.area) q.set('area', f.area);
    const by = f.by || f.sort;
    if (by) q.set('by', by);
    if (f.class) q.set('class', f.class);
    if (f.year) q.set('year', f.year);
    q.set('page', String(page));
    return `/index.php/vod/type/id/${tid}.html?${q.toString()}`;
  };
  const urlPath = `/index.php/vod/show/id/${tid}/page/${page}.html`;
  // 只要用户真的选了筛选，就**绝不回退到不带筛选的路径**——
  // 否则站点某条筛选命中很少/解析不到时，会静默返回全量列表，用户看到「筛选没生效」。
  const hasFilter = ['class', 'area', 'year', 'by', 'sort'].some((k) => filters[k]);
  const candidates = (hasFilter
    ? [buildShow(filters), buildType(filters)]
    : [buildShow({}), buildType({}), urlPath]
  ).filter(Boolean);
  let videos = [];
  for (const p of [...new Set(candidates)]) {
    const html = await request(url + p);
    const $ = load(html);
    const items = $('#main .module-item, div.module-item, a.module-item');
    const list = [];
    for (const item of items) {
      const a = $(item).is('a') ? $(item) : $(item).find('.module-item-pic a').first();
      const href = a.attr('href') || '';
      if (!/detail\/id\/\d+/.test(href)) continue;
      list.push({
        vod_id: href,
        vod_name: ($(item).find('.module-item-pic img').attr('alt') || $(item).find('.module-title').text() || '').trim(),
        vod_pic: $(item).find('.module-item-pic img').attr('data-src') || '',
        vod_remarks: cleanRemarks($(item).find('.module-item-text, .module-item-caption').text()),
      });
    }
    if (list.length) { videos = list; break; }
  }
  const hasMore = videos.length >= 20;
  return ({
    page,
    pagecount: hasMore ? page + 1 : page,
    limit: videos.length,
    total: videos.length,
    list: videos,
  });
}

async function detail(inReq, _outResp) {
  const url = await getUrl(inReq.server)
  const ids = !Array.isArray(inReq.body.id) ? [inReq.body.id] : inReq.body.id;
  const videos = [];
  for (const id of ids) {
    const html = await request(url + id);
    if (!html) continue;
    const $ = load(html);
    const vod = {
      vod_id: id,
      // 原实现直接 [0].children[0].data，详情页少一个节点就 TypeError 整源 500
      vod_name: $('.page-title').first().text().trim() || $('h1').first().text().trim(),
      vod_pic: $('.mobile-play .lazyload').first().attr('data-src')
        || $('.module-item-pic img').first().attr('data-src') || '',
      vod_remarks: $('.video-info-itemtitle:contains("备注")').next().text().trim(),
    };

    let video_items = $('.video-info-itemtitle');
    for (const item of video_items) {
      let key = $(item).text()
      let vItems = $(item).next().find('a')
      let value = vItems
        .map((i, el) => {
          let text = $(el).text().trim() // 获取并去除空白字符
          return text ? text : null // 只有非空的文本才返回
        })
        .get() // 将 jQuery 对象转换为普通数组
        .filter(Boolean) // 过滤掉 null 和空字符串
        .join(', ') // 用逗号和空格分割

      if (key.includes('剧情')) {
        vod.vod_content = $(item)
          .next()
          .find('p')
          .text()
          .trim()
      } else if (key.includes('导演')) {
        vod.vod_director = value.trim()
      } else if (key.includes('主演')) {
        vod.vod_actor = value.trim()
      }
    }

    // p.children[0].data 在空段落上会 undefined，直接喂给 pan.js 会中断整条链路
    let shareUrls = $('div.module-row-info p')
      .map((_, p) => ($(p).text() || '').trim())
      .get()
      .filter(u => /^https?:\/\//.test(u));
    if (!shareUrls.length) {
      shareUrls = [...new Set(String(html).match(
        /https?:\/\/[^\s"'<>]*(?:pan\.quark\.cn|pan\.baidu\.com|aliyundrive\.com|alipan\.com|alipan\.cn|115\.com|115cdn\.com|115pan\.com|anxia\.com|123pan\.com|123684\.com|123865\.com|123912\.com|123592\.com|drive\.uc\.cn|uc\.cn|cloud\.189\.cn|yun\.139\.com)[^\s"'<>]*/g
      ) || [])];
    }
    const vodFromUrl = await _detail(shareUrls, inReq);
    if (vodFromUrl) {
      vod.vod_play_from = vodFromUrl.froms;
      vod.vod_play_url = vodFromUrl.urls;
    }
    const vodLinks = buildVodLinks(shareUrls);
    if (vodLinks.length) vod.vod_links = vodLinks;
    videos.push(vod);
  }
  return {
    list: videos,
  };
}


async function search(inReq, _outResp) {
  const url = await getUrl(inReq.server)
  const page = Math.max(1, parseInt(inReq.body.page) || 1)
  const wd = inReq.body.wd || ''
  if (!wd) return {list: []}
  // 三种写法都见过：search.html?wd= / search/wd/x.html / search/page/N/wd/x.html
  const candidates = [
    `/index.php/vod/search.html?wd=${encodeURIComponent(wd)}&page=${page}`,
    `/index.php/vod/search/wd/${encodeURIComponent(wd)}.html`,
    `/index.php/vod/search/page/${page}/wd/${encodeURIComponent(wd)}.html`,
  ]
  let videos = []
  for (const p of candidates) {
    const html = await request(url + p)
    const $ = load(html)
    videos = $('.module-search-item')
      .map((_, div) => {
        const a = $(div).find('.video-serial').first()
        const href = a.attr('href') || ''
        if (!/detail\/id\/\d+/.test(href)) return null
        return {
          vod_id: href,
          vod_name: a.attr('title') || a.text().trim(),
          vod_pic: $(div).find('.module-item-pic > img').attr('data-src') || '',
          vod_remarks: a.text().trim().slice(0, 30),
        }
      })
      .get()
      .filter(Boolean)
    if (videos.length) break
  }
  return {
    page,
    pagecount: videos.length < 10 ? page : page + 1,
    list: videos,
  }
}


export default {
  meta: {
    key: 'muou',
    name: '木偶',
    type: 3,
  },
  api: async (fastify) => registerSpiderRoutes(fastify, {init, home, category, detail, play, search, proxy}),
  check: getUrl
};
