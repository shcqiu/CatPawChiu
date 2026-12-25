import { ua, init as _init ,detail as _detail ,proxy ,play ,buildVodLinks } from '../../util/pan.js';
import { load } from 'cheerio';
import {smart} from "../../website/wogg.js";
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
 * 旧的 failover() 要重新全量探测（6 个请求 / 7s），对冲只要一个阈值。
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
        console.log(`[域名全部失败] 玩偶: ${err.message} @ ${reqUrl}`);
        return '';
    }
}

async function init(inReq, _outResp) {
    await _init(inReq, _outResp);
    return {};
}

/**
 * 分类列表缓存。
 *
 * 站点单页 190KB / 4~5s，而分类（电影/剧集/动漫…）几个月都不变一次。
 * 旧实现每次 home 都重新抓一遍，客户端每次进源都要白等 3~5s。
 * 抓成功才写缓存，失败（空分类）不写，下次仍会重试。
 */
let homeCache = {at: 0, classes: null};
const HOME_TTL = 30 * 60 * 1000;

/**
 * 筛选（对齐牛二猫源玩偶的实现）：
 * 客户端读 home 返回的 filters[type_id]，而不是 category 里的老式 filter 字段。
 * 旧实现只在 category 里下发 filter，客户端筛选面板拿不到 → 点了没反应。
 * 这里改成 home 下发语义化 key（class/area/year/letter/sort）的 filters。
 *
 * 站点 vodshow URL 12 段，筛选值位置（2026-12-20 实测）：
 *   0=tid 1=area 2=by(sort) 3=class 4=- 5=letter 6/7=- 8=page 9/10=- 11=year
 */
const F = (name, key, values) => ({name, key, value: [{n: '全部', v: ''}, ...values.map((v) => ({n: v, v}))]});
const AREA_ALL = ['中国大陆','中国香港','中国台湾','美国','西班牙','法国','英国','日本','韩国','泰国','德国','印度','意大利','加拿大','其他'];
const AREA_AC = ['中国大陆','日本','美国','英国','西班牙','法国','其他'];
const AREA_VAR = ['中国大陆','中国台湾','美国','法国','英国','日本','韩国'];
const YEAR_ALL = ['2026','2025','2024','2023','2022','2021','2020','2019','2018','2017','2016','2015','2014','2013','2012','2011','2010'];
const YEAR_SHORT = ['2026','2025','2024','2023','2022','2021'];
const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ', '0-9'];
const SORT = () => ({name: '排序', key: 'sort', value: [
    {n: '全部', v: ''}, {n: '时间', v: 'time'}, {n: '人气', v: 'hits'}, {n: '评分', v: 'score'},
]});
const CLASS_MV = ['喜剧','爱情','恐怖','动作','科幻','剧情','战争','警匪','犯罪','古装','奇幻','武侠','冒险','枪战','悬疑','惊悚','经典','青春','文艺','微电影','历史'];
const CLASS_AC = ['情感','科幻','热血','推理','搞笑','冒险','萝莉','校园','动作','机战','运动','战争','少年','少女','社会','原创','亲子','益智','励志','其他'];
const CLASS_DJ = ['男频','女频','都市','甜宠','年代','穿越','古装','亲情','奇幻','萌宝','重生','冒险','逆袭','虐恋','鉴宝','复仇','修仙'];

// 每个分类的筛选组。按站点真实词表硬编码，避免每次进分类都抓页面。
const FILTERS = {
    1:  [F('剧情', 'class', CLASS_MV), F('地区', 'area', AREA_ALL), F('年份', 'year', YEAR_ALL), F('字母', 'letter', LETTERS), SORT()],
    2:  [F('剧情', 'class', CLASS_MV), F('地区', 'area', AREA_ALL), F('年份', 'year', YEAR_ALL), F('字母', 'letter', LETTERS), SORT()],
    3:  [F('剧情', 'class', CLASS_AC), F('地区', 'area', AREA_AC), F('年份', 'year', YEAR_ALL), F('字母', 'letter', LETTERS), SORT()],
    4:  [F('地区', 'area', AREA_VAR), F('年份', 'year', YEAR_ALL), F('字母', 'letter', LETTERS), SORT()],
    5:  [F('字母', 'letter', LETTERS), SORT()],
    6:  [F('剧情', 'class', CLASS_DJ), F('年份', 'year', YEAR_SHORT), F('字母', 'letter', LETTERS), SORT()],
    44: [F('剧情', 'class', CLASS_MV.filter((x) => x !== '喜剧')), F('地区', 'area', AREA_ALL), F('年份', 'year', YEAR_ALL), F('字母', 'letter', LETTERS), SORT()],
    46: [F('年份', 'year', YEAR_ALL), F('字母', 'letter', LETTERS), SORT()],
};

async function home(_inReq, _outResp) {
    if (homeCache.classes && Date.now() - homeCache.at < HOME_TTL) {
        return {class: homeCache.classes, filters: homeCache.filters || {}};
    }
    const url = await getUrl(_inReq.server)
    // 测速阶段刚抓过同一个页面，优先复用，省掉一次 4~5s 的重复等待
    const cachedBody = smart.cachedBody?.(url, '/index.php/vodshow/1-----------.html');
    const html = cachedBody || await request(`${url}/index.php/vodshow/1-----------.html`);
    const $ = load(html);
    const classes = [];
    const seen = new Set();
    $('div.library-box-first a[href*=/vodshow/]').each((_, a) => {
        const id = (a.attribs.href.match(/vodshow\/(\d+)-----------\.html/) || [])[1];
        // 站点把名字塞在 title 里且带前导空格（" 玩偶电影"），去掉前缀后必须 trim，
        // 否则客户端分类标签会显示成「 电影」
        const name = String(a.attribs.title || '').replace(/片库|玩偶/g, '').trim();
        if (!id || !name || seen.has(id)) return;
        seen.add(id);
        classes.push({type_id: id, type_name: name});
    });
    // 按 type_id 下发筛选：客户端读 home.filters[id]，拿不到就显示不出筛选面板
    const filters = {};
    for (const c of classes) filters[c.type_id] = FILTERS[c.type_id] || FILTERS[1];
    if (classes.length) homeCache = {at: Date.now(), classes, filters};
    return {class: classes, filters};
}

function fixImgUrl(imgUrl) {
    if (!imgUrl) return '';
    let s = String(imgUrl).trim();
    // 站点图片代理前缀（新版改成了 db.php，旧版 img.php）：剥掉后拿到的就是图床直链
    const proxy = s.match(/^\/(?:img|db)\.php\?url=(.+)$/i);
    if (proxy) s = decodeURIComponent(proxy[1]);
    // 协议相对 URL（//host/path）补 https，避免客户端拿不到协议
    if (s.startsWith('//')) s = 'https:' + s;
    // 站点把第三方图床写成 /host/path（单斜杠），补 https:// 否则客户端会拼到 API base 回 404
    if (/^\/[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/|$)/i.test(s)) s = 'https://' + s.replace(/^\//, '');
    return s;
}

function getHrefInfoIdx(data) {
    const hrefs = Array.isArray(data) ? data : data.split('-');
    for (let j = 1; j < hrefs.length; j++) {
        if (hrefs[j] != '') {
            return j;
        }
    }
    return -1;
}

async function category(inReq, _outResp) {
    const url = await getUrl(inReq.server)
    const tid = inReq.body.id;
    const pg = inReq.body.page;
    const extend = inReq.body.filters || {};
    let page = pg || 1;
    if (page == 0) page = 1;
    if (tid.startsWith('s-')) {
        const href = ['', '', '', '', '', '', '', '', '', '', page, '', '', ''];
        const tids = tid.split('-');
        href[parseInt(tids[1])] = tids[2];
        const html = await request(`${url}/index.php/vodsearch/${href.join('-')}.html`);
        const $ = load(html);
        const videos = $('div.module-items > div.module-search-item')
          .map((_, div) => {
              const t = $(div).find('div.video-info-header h3 a')[0];
              return {
                  vod_id: t.attribs.href.match(/voddetail\/(.*).html/)[1],
                  vod_name: t.attribs.title,
                  vod_pic: fixImgUrl($(div).find('div.module-item-pic img')[0].attribs['data-src']),
                  vod_remarks: $(div).find('a.video-serial').text(),
              };
          })
          .get();
        return {
            page: page,
            pagecount: videos.length < 10 ? page : page + 1,
            list: videos,
        };
    } else {
        // 语义化筛选 → vodshow 12 段 URL
        // 位置：0=tid 1=area 2=sort 3=class 5=letter 8=page 11=year
        const href = [tid, '', '', '', '', '', '', '', page, '', '', ''];
        href[1] = extend.area || '';
        href[2] = extend.sort || '';
        href[3] = extend.class || '';
        href[5] = extend.letter || '';
        href[11] = extend.year || '';
        const html = await request(`${url}/index.php/vodshow/${href.join('-')}.html`);
        const $ = load(html);
        const videos = $('div.module-items > div.module-item')
          .map((_, div) => {
              const t = $(div).find('div.video-name a')[0];
              return {
                  vod_id: t.attribs.href.match(/voddetail\/(.*).html/)[1],
                  vod_name: t.attribs.title,
                  vod_pic: fixImgUrl($(div).find('div.module-item-pic img')[0].attribs['data-src']),
                  vod_remarks: $(div).find('div.module-item-text').text(),
              };
          })
          .get();
        return {
            page: page,
            pagecount: videos.length < 70 ? page : page + 1,
            list: videos,
        };
    }
}

async function detail(inReq, _outResp) {
    const url = await getUrl(inReq.server)
    const ids = !Array.isArray(inReq.body.id) ? [inReq.body.id] : inReq.body.id;
    const videos = [];
    for (const id of ids) {
        const html = await request(`${url}/index.php/voddetail/${id}.html`);
        if (!html) continue;
        const $ = load(html);
        const director = [];
        const actor = [];
        let year = '';
        $('div.video-info-items a[href*=/vodsearch/]').each((_, a) => {
            const hrefs = a.attribs.href.match(/vodsearch\/(.*).html/)[1].split('-');
            const name = $(a).text().trim();
            const idx = getHrefInfoIdx(hrefs);
            if (idx === 5) {
                const c = { id: 's-5-' + decodeURIComponent(hrefs[5].toString()), name: name };
                director.push(`[a=cr:${JSON.stringify(c)}/]${name}[/a]`);
            } else if (idx === 1) {
                const c = { id: 's-1-' + decodeURIComponent(hrefs[1].toString()), name: name };
                actor.push(`[a=cr:${JSON.stringify(c)}/]${name}[/a]`);
            } else if (idx === 13) {
                year = name;
            }
        });
        let vod = {
            vod_name: $('.page-title')[0]?.children?.[0]?.data || '',
            vod_year: year,
            vod_actor: actor.join(', '),
            vod_director: director.join(', '),
            vod_content: $('div.video-info-content p[style*=none]')[0]?.children?.[0]?.data?.trim() || '',
        };

        const shareUrls = $('div.module-row-info p')
          .map((_, p) => p.children?.[0]?.data || '')
          .get()
          .filter(Boolean);

        const vodFromUrl = await _detail(shareUrls, inReq);
        if (vodFromUrl){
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



function findElementIndex(arr, elem) {
    return arr.indexOf(elem);
}

async function search(inReq, _outResp) {
    const url = await getUrl(inReq.server)
    const pg = inReq.body.page;
    const wd = inReq.body.wd;
    let page = pg || 1;
    if (page == 0) page = 1;
    const html = await request(`${url}/index.php/vodsearch/-------------.html?wd=${wd}`);
    const $ = load(html);
    const videos = $('div.module-items > div.module-search-item')
      .map((_, div) => {
          const t = $(div).find('div.video-info-header h3 a')[0];
          return {
              vod_id: t.attribs.href.match(/voddetail\/(.*).html/)[1],
              vod_name: t.attribs.title,
              vod_pic: fixImgUrl($(div).find('div.module-item-pic img')[0].attribs['data-src']),
              vod_remarks: $(div).find('a.video-serial').text(),
          };
      })
      .get();
    return {
        page: page,
        pagecount: videos.length < 10 ? page : page + 1,
        list: videos,
    };
}



async function test(inReq, outResp) {
    try {
        const printErr = function (json) {
            if (json.statusCode && json.statusCode == 500) {
                console.error(json);
            }
        };
        const prefix = inReq.server.prefix;
        // 配置中心批量体检传 light=true：home 能拿到分类就算可用，跳过分类/详情/播放/搜索
        const light = Boolean(inReq.light);
        const dataResult = {};
        let resp = await inReq.server.inject().post(`${prefix}/init`);
        dataResult.init = resp.json() || {};
        printErr(resp.json());
        resp = await inReq.server.inject().post(`${prefix}/home`);
        dataResult.home = resp.json() || {};
        printErr(resp.json());
        // home 拿不到分类时（域名挂了/被风控）这里会返回空对象，
        // 直接 .class.length 会抛 "Cannot read properties of undefined"，
        // 配置中心就只看到一句 JS 报错，看不出到底哪一步失败。
        const homeCls = Array.isArray(dataResult.home.class) ? dataResult.home.class : [];
        if (!light && homeCls.length > 0) {
            resp = await inReq.server.inject().post(`${prefix}/category`).payload({
                id: homeCls[0].type_id,
                page: 1,
                filter: true,
                filters: {},
            });
            dataResult.category = resp.json() || {};
            printErr(resp.json());
            if (Array.isArray(dataResult.category.list) && dataResult.category.list.length > 0) {
                resp = await inReq.server.inject().post(`${prefix}/detail`).payload({
                    id: dataResult.category.list[0].vod_id, // dataResult.category.list.map((v) => v.vod_id),
                });
                dataResult.detail = resp.json() || {};
                printErr(resp.json());
                if (dataResult.detail.list && dataResult.detail.list.length > 0) {
                    dataResult.play = [];
                    for (const vod of dataResult.detail.list) {
                        const flags = String(vod?.vod_play_from || '').split('$$$');
                        const ids = String(vod?.vod_play_url || '').split('$$$');
                        for (let j = 0; j < flags.length; j++) {
                            const flag = flags[j];
                            const urls = ids[j].split('#');
                            for (let i = 0; i < urls.length && i < 2; i++) {
                                resp = await inReq.server
                                  .inject()
                                  .post(`${prefix}/play`)
                                  .payload({
                                      flag: flag,
                                      id: urls[i].split('$')[1],
                                  });
                                dataResult.play.push(resp.json());
                            }
                        }
                    }
                }
            }
        }
        if (!light) {
            resp = await inReq.server.inject().post(`${prefix}/search`).payload({
                wd: '爱',
                page: 1,
            });
            dataResult.search = resp.json() || {};
            printErr(resp.json());
        }
        return dataResult;
    } catch (err) {
        console.error(err);
        outResp.code(500);
        return { err: err.message, tip: 'check debug console output' };
    }
}

export default {
    meta: {
        key: 'wogg',
        name: '玩偶',
        type: 3,
    },
    api: async (fastify) => registerSpiderRoutes(fastify, {init, home, category, detail, play, search, proxy, test}),
    check: getUrl
};
