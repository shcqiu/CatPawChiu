import {load} from 'cheerio';
import {ua, init as _init, detail as _detail, proxy, play, buildVodLinks} from '../../util/pan.js';
import {createSmartUrl, cmsClassValidate} from '../../util/smart-url.js';
import {resolveSubClasses, buildFilters} from '../../util/maccms-subclass.js';
import {TIMEOUT_SHORT} from '../../util/timeouts.js';
import registerSpiderRoutes from './register.js';

/**
 * DYXS2 模板苹果CMS 通用 spider 工厂
 *
 * 路径与上游同名源（labi/shandian/duoduo/ouge/huajuan/huban/xiaoban）对齐：
 *   列表：/index.php/vod/show[/area/x][/by/y][/class/z]/id/{tid}/page/{p}[/year/y].html
 *   兼容：/index.php/vod/type/id/{tid}.html?page={p}   ← 部分站只认这一种
 *   详情：/index.php/vod/detail/id/{id}.html
 *   搜索：/index.php/vod/search.html?wd=xx&page=N
 *         /index.php/vod/search/wd/{wd}.html
 *         /index.php/vod/search/page/{p}/wd/{wd}.html
 *
 * 三个站点模板差异都在这三种写法里，所以一律「多种路径依次试，谁先出条目用谁」，
 * 避免像之前那样写死 type 路径、遇到只开 show 的站（小班）直接 500。
 *
 * @param {object} opt {key, name, type, getUrls, dbPath}
 */
export default function DYXS2(opt) {
  const {key, name, type = 3, getUrls, dbPath} = opt;

  // 域名择优统一走 smart-url：GET 分类页 + 内容校验（能否解析出分类），
  // 不再用 HEAD 状态码 —— 301 跳转页会伪装成 200 且延迟更低，把真实域名挤掉
  // （虎斑 xhban.xyz 就是这样导致分类永远为空）。createSmartUrl 同 id 幂等，
  // website 侧 DomainModule 已注册过实例，这里拿到的就是同一个。
  const smart = createSmartUrl({
    id: key,
    label: name,
    dbPath,
    getUrls,
    probePaths: ['/index.php/vod/show/id/1.html', '/index.php/vod/type/id/1.html'],
    validate: cmsClassValidate,
  });

  const getUrl = async (server) => await smart.pick(server);

  /**
   * 分类列表缓存（每个源一份闭包，互不影响）。
   *
   * 这 7 个源（蜡笔/闪电/多多/欧歌/花卷/虎斑/小班）的 home 都是「GET 一次分类页再解析」，
   * 站点单页普遍 2~5s，而分类几个月都不变一次。旧实现每次进源都重新抓，
   * 客户端每次切到这个源都要白等 2~5s。
   *
   * 只缓存 class 列表；filters 仍每次重算，但 resolveSubClasses 自己有内存缓存，
   * 命中时是纯内存操作，0 网络 —— 这样后台精修出来的词表能立刻生效，不被 home 缓存挡住。
   */
  let homeCache = {at: 0, classes: null, base: ''};
  const HOME_TTL = 30 * 60 * 1000;

  // GET 实测失败时拉黑当前域名并换域名重试（对付伪装页 / 504 / 520）
  // validate 可选：返回 false 表示内容无效（如空分类），同样换域名
  //
  // 注意：闪电（sd.sduc.site）这类站会随机 ECONNRESET（实测成功率只有 20~40%），
  // 失败一次就 markBad 会把还活着的域名拉黑 3 分钟，越修越空。
  // 所以同一个 URL 先连续试几次；只有持续失败才认定域名故障、换线路。
  // 统一走 smart.fetchPage：按实时排名发请求，慢了对冲下一个域名。
  //
  // 旧实现是「同一个 URL 串行 2 次 + 并发 4 次爆发」，最坏 6 次请求 ~15s 才考虑换域名。
  // 方向错了：同一个域名重试，命中率不会变高；换一个域名才会。
  // 闪电（sd.sduc.site）那种随机 ECONNRESET 的站，对冲比爆发重试更快也更省。
  //
  // validate 可选：返回 false 表示内容无效（如空分类），同样视为这次失败、去对冲。
  const request = async (url, server, retry = 0, validate = null) => {
    try {
      const r = await smart.fetchPage(url, {
        server,
        headers: {
          'User-Agent': ua,
          // 多多会按 Accept 返回「随机图片接口」占位页（无分类/无条目），
          // 必须用浏览器式 Accept 才能拿到真正的 MACCMS 分类页
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9',
          'Referer': '@origin',
        },
        timeout: TIMEOUT_SHORT,
        hedgeAfter: 900,
        validate: validate || null,
      });
      return r.body;
    } catch (err) {
      // 所有域名都失败：不抛 500，返回错误页让上层优雅处理（home 会返回空分类）
      console.log(`[域名全部失败] ${name}: ${err.message} @ ${url}`);
      return '<html></html>';
    }
  };

  const fixImg = (img) => {
    if (!img) return '';
    let s = String(img).trim();
    // 站点图片代理前缀（img.php / db.php）：剥掉后是图床直链
    const proxy = s.match(/^\/(?:img|db)\.php\?url=(.+)$/i);
    if (proxy) s = decodeURIComponent(proxy[1]);
    // 协议相对 URL 补 https
    if (s.startsWith('//')) s = 'https:' + s;
    // 站点把第三方图床写成 /host/path（单斜杠），补 https:// 否则客户端拼到 API base 回 404
    if (/^\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/|$)/i.test(s)) s = 'https://' + s.replace(/^\//, '');
    return s;
  };

  // 解析列表项：兼容 MACCMS 的几种皮肤
  //  - 列表式：div.module-item > div.module-item-style.video-name a
  //  - 海报式：a.module-item 自身即详情链接
  //  - 搜索页：.module-search-item > .video-serial
  //  - 精简式：#main .module-item（上游那套选择器）
  const DETAIL_HREF = /detail\/id\/(\d+)(?:\.html)?/;
  const parseItems = ($) => {
    const rows = $('div.module-item, a.module-item, #main .module-item, .module-search-item');
    const out = [];
    const seen = new Set();
    rows.each((_, el) => {
      const $el = $(el);
      const isAnchor = el.tagName === 'a';
      const linkEl = isAnchor ? $el
        : $el.find('div.module-item-style.video-name a').first().length ? $el.find('div.module-item-style.video-name a').first()
          : $el.find('.video-serial').first().length ? $el.find('.video-serial').first()
            : $el.find('a[href*="detail/id/"]').first();
      const href = (linkEl.attr('href') || '').trim();
      const idm = href.match(DETAIL_HREF);
      if (!idm) return;
      if (seen.has(idm[1])) return;
      seen.add(idm[1]);
      const imgEl = $el.find('div.module-item-pic img, img').first();
      const img = imgEl.attr('data-src') || imgEl.attr('data-original') || imgEl.attr('data-lazy') || imgEl.attr('src');
      // 标题优先级：专用标题容器 > 图片 alt > a[title] > a 文本（a 文本可能是备注，放最后）
      const title = $el.find('.module-card-item-title, .module-poster-item-title, .module-item-title').first().text().trim()
        || $el.find('div.module-item-style.video-name a').first().text().trim()
        || imgEl.attr('alt')
        || linkEl.attr('title')
        || linkEl.text().trim();
      const remarks = $el.find('.module-item-caption, .module-item-note, .module-item-text').first().text().trim();
      out.push({
        vod_id: idm[1],
        vod_name: title.slice(0, 80),
        vod_pic: fixImg(img),
        vod_remarks: remarks.slice(0, 30),
      });
    });
    return out;
  };

  // 分类列表的多套 URL（show 优先：上游同名源都用它；type 兜底）
  const buildShowUrl = (tid, page, filters = {}) => {
    let u = '/index.php/vod/show';
    if (filters.area) u += `/area/${encodeURIComponent(filters.area)}`;
    const by = filters.by || filters.sort;
    if (by) u += `/by/${by}`;
    if (filters.class) u += `/class/${encodeURIComponent(filters.class)}`;
    u += `/id/${tid}/page/${page}`;
    if (filters.year) u += `/year/${filters.year}`;
    return u + '.html';
  };
  const buildTypeUrl = (tid, page, filters = {}) => {
    const q = new URLSearchParams();
    if (filters.area) q.set('area', filters.area);
    const by = filters.by || filters.sort;
    if (by) q.set('by', by);
    if (filters.class) q.set('class', filters.class);
    if (filters.year) q.set('year', filters.year);
    q.set('page', String(page));
    return `/index.php/vod/type/id/${tid}.html?${q.toString()}`;
  };

  // 候选路径**并发**试，返回第一个能解析出条目的。
  //
  // 原来是 `for (const p of paths) await request(...)` 串行：show 路径能出条目时只发 1 个请求，
  // 但遇到「show 返回 200 却解析不到条目」的站（蜡笔列表页 12s 一页），
  // 还要再串行等 type 路径 12s —— 一次点开就 24s+。
  // 并发后总耗时 = 最慢那个路径，代价是多一次请求（快站 0.1s 可忽略）。
  const tryList = async (server, base, paths) => {
    const uniq = [...new Set(paths)];
    const rows = await Promise.all(uniq.map(async (p) => {
      const html = await request(`${base}${p}`, server);
      const $ = load(html);
      const list = parseItems($);
      const hasNext = $('#page a:contains("下一页"), .page a:contains("下一页"), a:contains("下一页")').length > 0;
      return {list, hasNext};
    }));
    return rows.find(r => r.list.length) || {list: [], hasNext: false};
  };

  async function init(inReq, outResp) {
    await _init(inReq, outResp);
    return {};
  }

  async function home(inReq) {
    // 以「能不能解析出分类」为准：不少站的备用域名是 301 跳转页
    // （HEAD 200、正文只有一段跳转脚本），只按状态码判断会一直选中它 → 分类永远为空。
    // 现在测速阶段（smart-url.cmsClassValidate）就已经把这类壳页筛掉了。
    const parseHome = (html) => {
      const $ = load(html);
      const list = [];
      const seen = new Set();
      $('a[href]').each((_, a) => {
        const href = a.attribs.href || '';
        const m = href.match(/\/vod\/(?:show|type)\/id\/(\d+)(?:\.html|\/page\/\d+\.html)?(?:[?#]|$)/);
        if (!m) return;
        const tname = $(a).text().trim();
        if (!tname || tname.length > 10) return;
        if (/^(全部|更多|筛选|展开)/.test(tname)) return;
        if (seen.has(m[1])) return;
        seen.add(m[1]);
        list.push({type_id: m[1], type_name: tname});
      });
      return list;
    };

    // 每个域名先试 show 路径，个别站只开 type 路径再退一步
    const tryBase = async (base) => {
      // 测速阶段刚 GET 过同一个分类页（慢站一次 5~12s），有缓存就直接解析，
      // 省掉首次进源时「测速等一遍 + 抓页面再等一遍」的重复等待
      const cached = smart.cachedBody?.(base, '/index.php/vod/show/id/1.html');
      if (cached) {
        const c = parseHome(cached);
        if (c.length) return c;
      }
      let c = parseHome(await request(`${base}/index.php/vod/show/id/1.html`, inReq.server, 0));
      if (!c.length) c = parseHome(await request(`${base}/index.php/vod/type/id/1.html`, inReq.server, 0));
      return c;
    };

    let cls = [];
    let resolvedBase = '';
    // smart 测速阶段已经用「能否解析出分类」筛过域名，优先直接用选中的线路：
    // 1~2 次请求即可，不必像以前那样把全部候选域名挨个 GET 一遍。
    const cacheFresh = homeCache.classes && Date.now() - homeCache.at < HOME_TTL;
    if (cacheFresh) {
      cls = homeCache.classes;
      resolvedBase = homeCache.base || (await getUrl(inReq.server)) || '';
    } else {
      const preferred = await getUrl(inReq.server);
      if (preferred) {
        cls = await tryBase(preferred);
        if (cls.length) { await smart.pinVerified(inReq.server, preferred); resolvedBase = preferred; }
      }
      if (!cls.length) {
        /**
         * 兜底：优选线路解析不出分类时，只再试**一个**测速里确实能连上的其它域名。
         *
         * 原来这里是 `for (const base of allUrls)` 全遍历 + 失败就 markBad：
         * 死域名（ECONNRESET / 超时）每个要在 request 里连试 6 次，实测一个死域名
         * 就白等 30~70s（花卷 hjzhencai.top 曾把 home 拖到 90s）。
         * 而同站镜像页面结构完全一致，多试几个基本是重复失败 —— 试一个够用。
         */
        const st = await smart.state(inReq.server).catch(() => null);
        const alt = (st?.list || [])
          .filter(x => x && x.url !== preferred && x.ok)
          .sort((a, b) => (Number(a.ms) || 1e9) - (Number(b.ms) || 1e9))[0];
        if (alt) {
          cls = await tryBase(alt.url);
          if (cls.length) {
            await smart.pinVerified(inReq.server, alt.url);
            resolvedBase = alt.url;
          }
        }
      }
      if (cls.length) homeCache = {at: Date.now(), classes: cls, base: resolvedBase};
    }
    // 子分类：上游同名源是「每个主类硬编码 class/area/year/by 四组」，
    // 这里照做但更进一步——抓页面拿站点真实词表，再逐个探测剔除 0 条的词，
    // 最后用硬编码词表兜底（页面抓不到的主类），保证 UI 一定有子分类可用。
    let subs = {};
    if (resolvedBase && cls.length) {
      try {
        subs = await resolveSubClasses({
          base: resolvedBase,
          classes: cls,
          fetchHtml: (u) => request(u, inReq.server, 0),
        });
      } catch (e) { subs = {}; }
    }
    const filters = {};
    for (const c of cls) {
      const name = String(c.type_name || '');
      filters[c.type_id] = buildFilters(subs[c.type_id] || [], {
        area: true,
        year: true,
        by: true,
        byInit: /剧|电视|连续/.test(name) ? 'time' : '',
      });
    }
    return {class: cls, filters};
  }

  async function category(inReq) {
    const url = await getUrl(inReq.server);
    const tid = String(inReq.body.id || '');
    let page = parseInt(inReq.body.page) || 1;
    if (page < 1) page = 1;
    const filters = inReq.body.filters || {};
    // 只要用户真的选了筛选，就**绝不回退到不带筛选的路径**——
    // 否则站点某条筛选命中很少/解析不到时，会静默返回全量列表，
    // 用户看到「筛选没生效」，比返回空列表更糟（空列表至少说明该子类确实没内容）。
    const hasFilter = ['class', 'area', 'year', 'by', 'sort'].some((k) => filters[k]);
    const paths = hasFilter
      ? [buildShowUrl(tid, page, filters), buildTypeUrl(tid, page, filters)]
      : [buildShowUrl(tid, page, {}), buildTypeUrl(tid, page, {})];
    const {list, hasNext} = await tryList(inReq.server, url, [...new Set(paths)]);
    return {
      page,
      pagecount: hasNext ? page + 1 : page,
      limit: list.length,
      total: list.length,
      list,
    };
  }

  async function detail(inReq) {
    const url = await getUrl(inReq.server);
    const ids = !Array.isArray(inReq.body.id) ? [inReq.body.id] : inReq.body.id;
    const videos = [];
    for (const rawId of ids) {
      const id = String(rawId || '');
      // vod_id 可能是纯数字（本项目列表解析）、相对路径或完整 URL（上游式列表）
      const detailUrl = /^https?:\/\//i.test(id) ? id
        : id.startsWith('/') ? url + id
          : `${url}/index.php/vod/detail/id/${id}.html`;
      const html = await request(detailUrl, inReq.server);
      const $ = load(html);
      const vod = {
        vod_id: id,
        // 列表式皮肤: .page-title；海报式皮肤: h1
        vod_name: $('.page-title').first().text().trim() || $('h1').first().text().trim(),
        vod_pic: fixImg($('.mobile-play .lazyload').first().attr('data-src')
          || $('.module-item-pic img').first().attr('data-src')
          || $('meta[property="og:image"]').attr('content')
          || ''),
        vod_content: $('.video-info-content').first().text().trim()
          || $('.module-info-content').first().text().trim()
          || $('.video-info-itemtitle:contains("剧情")').next().find('p').text().trim(),
      };
      // 结构化字段：上游同款（备注 / 导演 / 主演 / 年份 / 地区）
      $('.video-info-itemtitle').each((_, el) => {
        const label = $(el).text().trim();
        const $next = $(el).next();
        const links = $next.find('a').map((__, a) => $(a).text().trim()).get().filter(Boolean).join(', ');
        if (label.includes('备注')) vod.vod_remarks = $next.text().trim() || vod.vod_remarks;
        else if (label.includes('导演')) vod.vod_director = links;
        else if (label.includes('主演')) vod.vod_actor = links;
        else if (label.includes('年份')) vod.vod_year = $next.text().trim();
        else if (label.includes('地区') || label.includes('语言')) vod.vod_area = $next.text().trim();
      });
      // 网盘链接：列表式在 div.module-row-info p；海报式在 .down-card-url[href]
      let shareUrls = $('div.module-row-info p')
        .map((_, p) => $(p).text().trim())
        .get()
        .filter(u => /^https?:\/\//.test(u));
      if (!shareUrls.length) {
        shareUrls = $('.down-card-url[href], .down-card-urlbox[title]')
          .map((_, a) => a.attribs.href || a.attribs.title || '')
          .get()
          .filter(u => /^https?:\/\//.test(u));
      }
      if (!shareUrls.length) {
        // 兜底：从全文正则提取网盘链接
        shareUrls = [...new Set(String(html).match(
          /https?:\/\/[^\s"'<>]*(?:pan\.quark\.cn|pan\.baidu\.com|aliyundrive\.com|alipan\.com|alipan\.cn|115\.com|115cdn\.com|115pan\.com|anxia\.com|123pan\.com|123684\.com|123865\.com|123912\.com|123592\.com|drive\.uc\.cn|uc\.cn|cloud\.189\.cn|yun\.139\.com)[^\s"'<>]*/g
        ) || [])];
      }
      const vodFromUrl = await _detail(shareUrls, inReq);
      if (vodFromUrl && vodFromUrl.froms) {
        vod.vod_play_from = vodFromUrl.froms;
        vod.vod_play_url = vodFromUrl.urls;
      }
      const vodLinks = buildVodLinks(shareUrls);
      if (vodLinks.length) vod.vod_links = vodLinks;
      videos.push(vod);
    }
    return {list: videos};
  }

  async function search(inReq) {
    const url = await getUrl(inReq.server);
    const wd = encodeURIComponent(inReq.body.wd || '');
    if (!wd) return {list: []};
    let page = parseInt(inReq.body.page) || 1;
    if (page < 1) page = 1;
    const paths = [
      `/index.php/vod/search.html?wd=${wd}&page=${page}`,
      `/index.php/vod/search/wd/${wd}.html`,
      `/index.php/vod/search/page/${page}/wd/${wd}.html`,
    ];
    const {list} = await tryList(inReq.server, url, paths);
    return {page, pagecount: list.length >= 20 ? page + 1 : page, list};
  }

  async function test(inReq, outResp) {
    try {
      const prefix = inReq.server.prefix;
      // 配置中心批量体检传 light=true：只要 home 能解析出分类就算这个源能用。
      // 完整模式（浏览器直接 GET /test）仍会把分类/详情/搜索都跑一遍，方便排查。
      const light = Boolean(inReq.light);
      const result = {};
      let resp = await inReq.server.inject().post(`${prefix}/init`);
      result.init = resp.json() || {};
      resp = await inReq.server.inject().post(`${prefix}/home`);
      result.home = resp.json() || {};
      // home 拉不到分类时返回的是空对象，直接 .class.length 会抛
      // "Cannot read properties of undefined"，配置中心就只剩一句 JS 报错。
      const homeCls = Array.isArray(result.home.class) ? result.home.class : [];
      if (!light && homeCls.length > 0) {
        resp = await inReq.server.inject().post(`${prefix}/category`).payload({
          id: homeCls[0].type_id, page: 1, filters: {},
        });
        result.category = resp.json() || {};
        if (Array.isArray(result.category.list) && result.category.list.length > 0) {
          resp = await inReq.server.inject().post(`${prefix}/detail`).payload({
            id: result.category.list[0].vod_id,
          });
          result.detail = resp.json() || {};
        }
      }
      if (!light) {
        resp = await inReq.server.inject().post(`${prefix}/search`).payload({wd: '爱', page: 1});
        result.search = resp.json() || {};
      }
      return result;
    } catch (err) {
      outResp.code(500);
      return {err: err.message};
    }
  }

  return {
    meta: {key, name, type},
    api: async (fastify) => registerSpiderRoutes(fastify, {init, home, category, detail, play, search, proxy, test}),
    check: getUrl,
  };
}
