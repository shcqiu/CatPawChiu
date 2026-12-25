import {load} from 'cheerio';
import https from 'node:https';
import {isIP} from 'node:net';
import axios from 'axios';
import {ua, init as _init, detail as _detail, proxy, play, buildVodLinks} from '../../util/pan.js';
import {createSmartUrl, cmsClassValidate} from '../../util/smart-url.js';
import {resolveSubClasses, buildFilters} from '../../util/maccms-subclass.js';
import {TIMEOUT_SHORT} from '../../util/timeouts.js';
import {defaultPosterUrl, defaultPosterHandler} from '../../util/poster-asset.js';
import registerSpiderRoutes from './register.js';

const IMG_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const coverHttpsAgent = new https.Agent({keepAlive: true, family: 4, maxSockets: 8, maxFreeSockets: 4, keepAliveMsecs: 30000});

// 直连实测 TLS 被重置、返回 52B 占位小图或文件大面积 404、需要服务端代拉（或代拉+豆瓣补图）的图床
const COVER_PROXY_HOSTS = new Set([
    'img.picbf.com', 'ku.dzzui.com', 'assets.heimuer.tv', 'img.bdzyimg1.com',
    'gimg0.baidu.com', 'img.ffzy888.com', 'img.lzzyimg.com', 'pic.ry-pic.com',
    'ry-pic.com', 'nxog.top',
]);
// 国内直连常被 RST 的图床在代拉失败时可回落到本机代理出口（非本机环境端口不通会立即拒绝，毫秒级跳过）
const LOCAL_PROXY_PORTS = [3066, 3065, 3067];

const PLACEHOLDER_IMG_RE = /\/(?:loading|load|logo|blank|default|placeholder)\.(?:png|gif|jpe?g)$/i;

/**
 * 清洗上游封面 URL：
 *  - 剥掉 /img.php?url= 站点代理壳、&amp; 实体、协议相对 //
 *  - 剥离豆瓣 ?@Referer=... 非标准超长后缀（带空格/控制字符会导致客户端 URL 解析直接失败）
 *  - 从「/空https://xxx/https://yyy/...」这类拼接脏数据中提取合法 http(s) 图片地址
 *  - 剔除 loading.png / logo.png 等站点占位图
 * @returns 干净的图片 URL；无可用封面时返回 ''
 */
export function cleanCoverUrl(raw) {
    if (!raw) return '';
    let s = String(raw).trim().replace(/&amp;/g, '&');
    if (!s) return '';
    const proxyMatch = s.match(/^(?:https?:\/\/[^/]+)?\/(?:img|db)\.php\?url=(.+)$/i);
    if (proxyMatch) {
        try { s = decodeURIComponent(proxyMatch[1]); } catch { s = proxyMatch[1]; }
    }
    if (s.startsWith('//')) s = 'https:' + s;
    if (/^\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/|$)/i.test(s)) s = 'https://' + s.slice(1);
    // 豆瓣图床优先剥掉 ? 后非标准后缀（其 @Referer 参数值里自带 https://，不能按多链接拼接处理）
    if (/^https?:\/\/([^/]+\.)?doubanio\.com\//i.test(s)) {
        try {
            const u0 = new URL(s);
            if (u0.pathname && !/https?:/i.test(u0.pathname)) return u0.origin + u0.pathname;
        } catch { /* 落到通用清洗 */ }
    }
    const httpMarks = [...s.matchAll(/https?:\/\//gi)].map(m => m.index);
    const startsHttp = httpMarks.length > 0 && httpMarks[0] === 0;
    if (!startsHttp) {
        const cands = [];
        for (let i = 0; i < httpMarks.length; i++) {
            const start = httpMarks[i];
            const end = i + 1 < httpMarks.length ? httpMarks[i + 1] : s.length;
            const seg = s.slice(start, end).split(/[\s"'<>，。]/)[0];
            try {
                const u = new URL(seg);
                if (u.hostname.includes('.') && !/https?:/i.test(u.pathname)) cands.push(seg);
            } catch { /* 跳过不完整片段 */ }
        }
        if (!cands.length) return '';
        s = cands[cands.length - 1];
    }
    if (!/^https?:\/\//i.test(s)) return '';
    try {
        const u = new URL(s);
        if (!u.hostname.includes('.')) return '';
        if (/(^|\.)doubanio\.com$/i.test(u.hostname)) {
            return u.origin + u.pathname;
        }
        if (PLACEHOLDER_IMG_RE.test(u.pathname)) return '';
        return u.toString();
    } catch {
        return '';
    }
}

/** 防止 /poster 被滥用扫描内网：仅允许公网 http(s) 目标 */
function isSafeCoverTarget(url) {
    try {
        const u = new URL(url);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
        const h = u.hostname.toLowerCase();
        if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
        if (isIP(h)) {
            if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h)) return false;
            const m = h.match(/^172\.(\d+)\./);
            if (m && Number(m[1]) >= 16 && Number(m[1]) <= 31) return false;
            if (h.startsWith('::1') || h.startsWith('fc') || h.startsWith('fd')) return false;
        }
        return true;
    } catch {
        return false;
    }
}

/** 校验图片魔数并过滤防盗链返回的十几字节占位像素图，返回准确 MIME */
function sniffImageMime(buf) {
    if (!buf || buf.length < 500) return '';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return '';
}

function coverReferer(url) {
    try {
        const u = new URL(url);
        if (/(^|\.)doubanio\.com$/i.test(u.hostname)) return 'https://www.douban.com/';
        return '';
    } catch {
        return '';
    }
}

async function fetchCoverBytes(url, proxyCfg = false) {
    if (!isSafeCoverTarget(url)) return {ok: false, netFail: false};
    const referer = coverReferer(url);
    try {
        const r = await axios.get(url, {
            httpsAgent: coverHttpsAgent,
            family: 4,
            // 显式 false：禁止 axios 读取进程环境变量里可能失效的 HTTP_PROXY/HTTPS_PROXY
            proxy: proxyCfg || false,
            timeout: proxyCfg ? 7000 : 6000,
            responseType: 'arraybuffer',
            maxContentLength: 8 * 1024 * 1024,
            validateStatus: () => true,
            headers: {'User-Agent': IMG_UA, ...(referer ? {Referer: referer} : {})},
        });
        if (r.status !== 200) return {ok: false, netFail: false};
        const buf = Buffer.from(r.data || []);
        const type = sniffImageMime(buf);
        // 200 但内容是 52B 占位像素图：视为无效（可尝试豆瓣补图），无需换代理重拉
        return type ? {ok: true, type, body: buf} : {ok: false, netFail: false};
    } catch {
        return {ok: false, netFail: true};
    }
}

async function fetchWithFallback(url) {
    const direct = await fetchCoverBytes(url, false);
    if (direct.ok) return {type: direct.type, body: direct.body};
    // 只有网络层失败（超时/RST/TLS 断开）才换本机代理出口；明确 404 直接走豆瓣补图
    if (direct.netFail) {
        for (const port of LOCAL_PROXY_PORTS) {
            const hit = await fetchCoverBytes(url, {host: '127.0.0.1', port, protocol: 'http'});
            if (hit.ok) return {type: hit.type, body: hit.body};
        }
    }
    return null;
}

const normTitle = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
const suggestCache = new Map();
const suggestAt = new Map();
const suggestPending = new Map();
// 豆瓣 suggest 并发闸门：避免整页补图同时打豆瓣触发反爬限流
let suggestActive = 0;
const suggestQueue = [];
const acquireSuggestSlot = () => new Promise((resolve) => {
    if (suggestActive < 3) { suggestActive++; resolve(); }
    else suggestQueue.push(resolve);
});
const releaseSuggestSlot = () => {
    suggestActive--;
    const next = suggestQueue.shift();
    if (next) { suggestActive++; next(); }
};

function findDoubanPosterByTitle(title) {
    const key = normTitle(title);
    if (!key) return Promise.resolve('');
    if (suggestCache.has(key) && Date.now() - (suggestAt.get(key) || 0) < 30 * 60 * 1000) {
        return Promise.resolve(suggestCache.get(key));
    }
    if (suggestPending.has(key)) return suggestPending.get(key);
    const task = (async () => {
        await acquireSuggestSlot();
        let posterUrl = '';
        try {
            const r = await axios.get(`https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(String(title).slice(0, 60))}`, {
                proxy: false,
                timeout: 5000,
                headers: {'User-Agent': IMG_UA, 'Referer': 'https://movie.douban.com/', 'Accept': 'application/json'},
                validateStatus: () => true,
            });
            if (r.status === 200 && Array.isArray(r.data) && r.data.length) {
                const exact = r.data.find((x) => x && normTitle(x.title) === key && x.img);
                const pick = exact || r.data.find((x) => x && x.img);
                if (pick?.img) posterUrl = cleanCoverUrl(pick.img);
            }
        } catch { /* 豆瓣搜索失败则由外层回默认封面 */ } finally {
            releaseSuggestSlot();
        }
        if (suggestCache.size > 300) { suggestCache.clear(); suggestAt.clear(); }
        suggestCache.set(key, posterUrl);
        suggestAt.set(key, Date.now());
        suggestPending.delete(key);
        return posterUrl;
    })();
    suggestPending.set(key, task);
    return task;
}

const posterCache = new Map();
const posterPending = new Map();

function posterProxyUrl(inReq, targetUrl, title) {
    const base = defaultPosterUrl(inReq, '/poster');
    if (!base) return targetUrl || '';
    const params = new URLSearchParams();
    if (targetUrl) params.set('u', Buffer.from(targetUrl, 'utf8').toString('base64url'));
    if (title) params.set('t', String(title).slice(0, 60));
    const qs = params.toString();
    return qs ? `${base}?${qs}` : targetUrl || '';
}

/** 列表/详情共用的封面地址决策：能直连的直返，防盗链/被墙/死链走本源 /poster 代理补图 */
export function resolveCoverPic(inReq, raw, title = '') {
    const cleaned = cleanCoverUrl(raw);
    if (cleaned) {
        try {
            const u = new URL(cleaned);
            const host = u.hostname.toLowerCase();
            // 同一封面库的国内直连镜像：xinlangtupian 直连被重置，image.maimn.com 同路径实测 100% 200
            if (host === 'xinlangtupian.com') {
                u.hostname = 'image.maimn.com';
                u.protocol = 'https:';
                return u.toString();
            }
            // 原始串是「/空https://...」等拼接脏数据时，提取出的直链往往也是死图，交给代理走豆瓣补图
            const dirtyRaw = /\/空|空https?:/.test(String(raw || ''));
            const needProxy = [...COVER_PROXY_HOSTS].some(d => host === d || host.endsWith('.' + d));
            if (dirtyRaw || host.endsWith('.doubanio.com') || needProxy) {
                return posterProxyUrl(inReq, cleaned, title);
            }
        } catch { /* 已校验 URL，忽略 */ }
        return cleaned;
    }
    if (title) return posterProxyUrl(inReq, '', title);
    return '';
}

/** GET /poster：代拉防盗链/被墙封面，原图 404/失效时按片名搜豆瓣海报兜底 */
async function poster(inReq, reply) {
    let target = String(inReq.query?.u || '');
    if (target && !/^https?:\/\//i.test(target)) {
        try { target = Buffer.from(target, 'base64url').toString('utf8'); } catch { target = ''; }
    }
    target = cleanCoverUrl(target);
    const title = String(inReq.query?.t || '').trim();
    const cacheKey = `${target}|${title}`;
    const send = (obj) => reply
        .header('Content-Type', obj.type)
        .header('Cache-Control', 'public, max-age=86400')
        .send(obj.body);

    const hit = posterCache.get(cacheKey);
    if (hit) return send(hit);
    if (posterPending.has(cacheKey)) {
        const shared = await posterPending.get(cacheKey);
        if (shared) return send(shared);
        return defaultPosterHandler(inReq, reply);
    }

    const task = (async () => {
        try {
            let got = target ? await fetchWithFallback(target) : null;
            if (!got && title) {
                const fallbackUrl = await findDoubanPosterByTitle(title);
                if (fallbackUrl && fallbackUrl !== target) {
                    got = await fetchWithFallback(fallbackUrl);
                }
            }
            if (got) {
                if (posterCache.size >= 240) {
                    const keys = [...posterCache.keys()].slice(0, 80);
                    for (const k of keys) posterCache.delete(k);
                }
                posterCache.set(cacheKey, got);
            }
            return got;
        } finally {
            posterPending.delete(cacheKey);
        }
    })();

    posterPending.set(cacheKey, task);
    const result = await task;
    if (result) return send(result);
    return defaultPosterHandler(inReq, reply);
}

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

  // 解析列表项：兼容 MACCMS 的几种皮肤
  //  - 列表式：div.module-item > div.module-item-style.video-name a
  //  - 海报式：a.module-item 自身即详情链接
  //  - 搜索页：.module-search-item > .video-serial
  //  - 精简式：#main .module-item（上游那套选择器）
  const DETAIL_HREF = /detail\/id\/(\d+)(?:\.html)?/;
  const parseItems = ($, inReq) => {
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
      const cleanTitle = title.slice(0, 80);
      const remarks = $el.find('.module-item-caption, .module-item-note, .module-item-text').first().text().trim();
      out.push({
        vod_id: idm[1],
        vod_name: cleanTitle,
        vod_pic: resolveCoverPic(inReq, img, cleanTitle),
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
  const tryList = async (inReq, server, base, paths) => {
    const uniq = [...new Set(paths)];
    const rows = await Promise.all(uniq.map(async (p) => {
      const html = await request(`${base}${p}`, server);
      const $ = load(html);
      const list = parseItems($, inReq);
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
    const {list, hasNext} = await tryList(inReq, inReq.server, url, [...new Set(paths)]);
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
      const vodName = $('.page-title').first().text().trim() || $('h1').first().text().trim();
      // 详情页主图常在 div.module-item-pic img 的 data-src（src 常是 loading.png 占位图）
      const picCandidates = [
        $('.module-item-pic img').first().attr('data-src'),
        $('.mobile-play .lazyload').first().attr('data-src'),
        $('.module-item-pic img').first().attr('data-original'),
        $('meta[property="og:image"]').attr('content'),
        $('.module-item-pic img').first().attr('src'),
      ];
      const bestPic = picCandidates.find(c => cleanCoverUrl(c)) || '';
      const vod = {
        vod_id: id,
        // 列表式皮肤: .page-title；海报式皮肤: h1
        vod_name: vodName,
        vod_pic: resolveCoverPic(inReq, bestPic, vodName),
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
    const {list} = await tryList(inReq, inReq.server, url, paths);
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
    api: async (fastify) => {
      registerSpiderRoutes(fastify, {init, home, category, detail, play, search, proxy, test});
      fastify.get('/poster', poster);
    },
    check: getUrl,
  };
}
