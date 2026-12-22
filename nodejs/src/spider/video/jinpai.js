/**
 * 金牌 [影视] —— 从上游包同名 key 移植（2026-12-07）
 *
 * 站点是 App 风格的 JSON 接口（/api/mw-movie/anonymous/…），没有 HTML。
 * 接口要求签名：
 *   sign = sha1(md5(按插入顺序拼接的 k=v，含 key 与 t))
 *   请求头带 t（毫秒时间戳）、sign、deviceid（随机 UUID）
 * 域名有多个备选，启动时并发探测（`/api/mw-movie/anonymous/get/filer/type`），
 * 取第一个 200 且是 JSON、code 不是 122012（签名被拒）的域名。
 *
 * 详情把 episodeList 拼成 `名称$播放id@@nid`，# 分隔；播放再拿 id+nid 换直链。
 */
import crypto from 'node:crypto';
import req from '../../util/req.js';
import {TIMEOUT_SHORT} from '../../util/timeouts.js';

const KEY = 'cb808529bae6b6be45ecfab29a4889bc';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.61 Safari/537.36';
const DEFAULT_HOSTS = [
    // 2026-12-22：老域名全部失效（超时 / 307 验证循环 / 签名被拒），
    // 上游当前可用线路是 m.sunnafh.com，签名算法与 KEY 不变。
    'https://m.sunnafh.com',
    'https://www.ksnnhbj.com',
    'https://m.hkybqufgh.com',
    'https://m.sizhengxt.com',
    'https://m.9zhoukj.com',
    'https://m.jiabaide.cn',
];

let base = '';
let probing = null;
// 线路探测结果缓存：金牌首页原本每次都串行打 4 个接口，探测失败还会一直用第一个域名。
// 这里给成功线路 10 分钟 TTL；探测失败时保留旧线路并缩短重试间隔，避免首页反复卡 8s。
const BASE_TTL = 10 * 60 * 1000;
const BASE_RETRY_TTL = 60 * 1000;
let baseSetAt = 0;

const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

/** 参数拼串：插入顺序，值可选 encode */
function toQuery(params, encode) {
    return Object.keys(params)
        .map((k) => {
            const v = params[k] == null ? '' : String(params[k]);
            return k + '=' + (encode ? encodeURIComponent(v) : v);
        })
        .join('&');
}

function headers(params) {
    const t = String(Date.now());
    const all = {...params, key: KEY, t};
    return {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        t,
        sign: sha1(md5(toQuery(all, false))),
        deviceid: crypto.randomUUID(),
    };
}

async function api(path, params = {}) {
    if (!base) return {};
    const query = toQuery(params, true);
    const url = base + path + (query ? '?' + query : '');
    try {
        const resp = await req.get(url, {headers: headers(params), timeout: TIMEOUT_SHORT, proxy: false, validateStatus: () => true});
        let data = resp.data;
        if (typeof data === 'string') {
            try {
                data = JSON.parse(data);
            } catch {
                return {};
            }
        }
        return data || {};
    } catch (e) {
        console.warn('[jinpai] 请求失败:', path, e?.message || e);
        return {};
    }
}

async function ensureBase(server) {
    if (base && Date.now() - baseSetAt < (baseSetAt ? BASE_TTL : BASE_RETRY_TTL)) return base;
    if (probing) return probing;
    probing = (async () => {
        let urls = DEFAULT_HOSTS;
        try {
            const configured = server?.config?.jinpai_url;
            if (configured) {
                urls = String(configured).split(',').map((s) => s.trim()).filter(Boolean)
                    .map((s) => (s.startsWith('http') ? s : 'https://' + s));
            }
        } catch { /* 配置读不到就用默认 */ }
        if (urls.length === 1) {
            base = urls[0];
            baseSetAt = Date.now();
            return base;
        }
        const probe = urls.map(async (u) => {
            // 注意：旧探测路径 /get/filer?type 在新线路上返回 122001（应用签名失败），
            // 实际分类接口是 /get/filer/type；/test 也用这个路径。
            const resp = await req.get(u + '/api/mw-movie/anonymous/get/filer/type', {
                headers: {...headers({}), 'User-Agent': UA},
                timeout: 5000,
                proxy: false,
                maxRedirects: 0,
                validateStatus: () => true,
                transformResponse: [(x) => x],
            });
            const status = resp.status || 0;
            const text = typeof resp.data === 'string' ? resp.data : '';
            if (status !== 200 || !text) throw new Error('probe bad status ' + status);
            const data = JSON.parse(text);
            if (data.code === 122012) throw new Error('probe signature rejected');
            if (!data.data) throw new Error('probe no data');
            return u;
        });
        try {
            base = await Promise.any(probe);
            baseSetAt = Date.now();
        } catch {
            // 探测全失败时保留上一次可用线路；没有旧线路才退回第一个域名。
            if (!base) base = urls[0];
            baseSetAt = Date.now() - BASE_TTL + BASE_RETRY_TTL;
        }
        return base;
    })();
    return probing;
}

/** 接口字段名转 vod_/type_ 前缀（vodName → vod_name） */
function normalize(key) {
    if (!key) return key;
    const k = String(key).toLowerCase();
    if (k.startsWith('vod') && k.length > 3) return k.replace(/^vod/, 'vod_');
    if (k.startsWith('type') && k.length > 4) return k.replace(/^type/, 'type_');
    return k;
}

function mapItem(item) {
    const out = {};
    if (!item || typeof item !== 'object') return out;
    for (const k of Object.keys(item)) out[normalize(k)] = item[k];
    return out;
}

const mapList = (arr) => (Array.isArray(arr) ? arr.map(mapItem) : []);

const pick = (obj, key, fallback = '') => (obj && obj[key] != null ? obj[key] : fallback);

const SORT = [
    {n: '最近更新', v: '2'},
    {n: '人气高低', v: '3'},
    {n: '评分高低', v: '4'},
];

function filterOf(key, name, list, textField, valueField) {
    const value = [];
    if (Array.isArray(list)) {
        for (const item of list) {
            value.push({
                n: item[textField] != null ? String(item[textField]) : '',
                v: item[valueField] != null ? String(item[valueField]) : '',
            });
        }
    }
    return {key, name, value};
}

async function init(server) {
    await ensureBase(server);
    return {};
}

async function home(inReq) {
    await ensureBase(inReq.server);
    if (!base) return {class: [], filters: {}, list: []};
    const classes = [];
    // 首屏的 4 个接口互不依赖，并发拉；热搜失败不影响主页列表。
    const [typeResp, filterResp, homeResp, hot] = await Promise.all([
        api('/api/mw-movie/anonymous/get/filer/type'),
        api('/api/mw-movie/anonymous/v1/get/filer/list'),
        api('/api/mw-movie/anonymous/v1/home/all/list'),
        api('/api/mw-movie/anonymous/home/hotSearch').catch(() => ({})),
    ]);
    for (const t of Array.isArray(typeResp.data) ? typeResp.data : []) {
        classes.push({
            type_name: t.typeName != null ? String(t.typeName) : '',
            type_id: String(t.typeId != null ? t.typeId : 0),
        });
    }
    const filterData = filterResp.data && typeof filterResp.data === 'object' ? filterResp.data : null;
    const filters = {};
    if (filterData) {
        for (const typeId of Object.keys(filterData)) {
            const f = filterData[typeId];
            if (!f || typeof f !== 'object') continue;
            const list = [];
            list.push(filterOf('type', '类型', f.typeList, 'itemText', 'itemValue'));
            list.push(filterOf('area', '地区', f.districtList, 'itemText', 'itemText'));
            list.push(filterOf('year', '年份', f.yearList, 'itemText', 'itemText'));
            list.push(filterOf('lang', '语言', f.languageList, 'itemText', 'itemText'));
            if (Array.isArray(f.plotList)) list.push(filterOf('v_class', '剧情', f.plotList, 'itemText', 'itemText'));
            const sort = [];
            for (let i = 0; i < SORT.length; i++) {
                if (typeId === '1' && i === 0) continue;
                sort.push(SORT[i]);
            }
            list.push({key: 'sort', name: '排序', value: sort});
            filters[typeId] = list;
        }
    }
    const items = [];
    const homeData = homeResp.data && typeof homeResp.data === 'object' ? homeResp.data : null;
    if (homeData) {
        for (const group of Object.keys(homeData)) {
            const g = homeData[group];
            if (g && Array.isArray(g.list)) items.push(...g.list);
        }
    }
    if (Array.isArray(hot.data)) items.push(...hot.data);
    return {class: classes, filters, list: mapList(items)};
}

async function category(inReq) {
    await ensureBase(inReq.server);
    if (!base) return {page: 1, pagecount: 1, limit: 30, total: 0, list: []};
    const typeId = inReq.body?.id;
    const page = Math.max(1, parseInt(inReq.body?.page || 1, 10));
    const f = inReq.body?.filters || {};
    const params = {
        area: pick(f, 'area'),
        filterStatus: '1',
        lang: pick(f, 'lang'),
        pageNum: String(page),
        pageSize: '30',
        sort: pick(f, 'sort', '1'),
        sortBy: '1',
        type: pick(f, 'type'),
        type1: typeId,
        v_class: pick(f, 'v_class'),
        year: pick(f, 'year'),
    };
    const resp = await api('/api/mw-movie/anonymous/video/list', params);
    const data = resp.data && typeof resp.data === 'object' ? resp.data : null;
    const list = data && Array.isArray(data.list) ? data.list : [];
    const rows = mapList(list);
    // 新线路已返回 totalPage/totalCount，直接用真实分页；没有时再退回保守值
    const totalPage = Number(data?.totalPage) || (rows.length ? page + 1 : 1);
    const totalCount = Number(data?.totalCount) || rows.length;
    return {page, pagecount: Math.max(1, totalPage), limit: 30, total: totalCount, list: rows};
}

async function detail(inReq) {
    await ensureBase(inReq.server);
    if (!base) return {list: []};
    const id = Array.isArray(inReq.body?.id) ? inReq.body.id[0] : inReq.body?.id;
    const resp = await api('/api/mw-movie/anonymous/video/detail', {id});
    const data = resp.data && typeof resp.data === 'object' ? resp.data : null;
    if (!data) return {list: []};
    const vod = mapItem(data);
    const episodes = Array.isArray(data.episodeList) ? data.episodeList : [];
    if (episodes.length > 0) {
        const parts = [];
        for (const ep of episodes) {
            const name = ep.name != null ? String(ep.name) : '';
            const nid = ep.nid != null ? String(ep.nid) : '';
            parts.push(episodes.length > 1 ? `${name}$${id}@@${nid}` : `${vod.vod_name || ''}$${id}@@${nid}`);
        }
        vod.vod_play_from = '金牌';
        vod.vod_play_url = parts.join('#');
    }
    delete vod.episodelist;
    return {list: [vod]};
}

async function play(inReq) {
    await ensureBase(inReq.server);
    const raw = inReq.body?.id;
    if (!base || !raw) return {parse: 0, url: '', header: {}};
    const parts = String(raw).split('@@');
    if (parts.length < 2) return {parse: 0, url: '', header: {}};
    const [id, nid] = parts;
    const resp = await api('/api/mw-movie/anonymous/v2/video/episode/url', {clientType: '1', id, nid});
    const data = resp.data && typeof resp.data === 'object' ? resp.data : null;
    const list = data && Array.isArray(data.list) ? data.list : [];
    const url = [];
    for (const item of list) {
        url.push(item.resolutionName != null ? String(item.resolutionName) : '');
        url.push(item.url != null ? String(item.url) : '');
    }
    return {parse: 0, url, header: {'User-Agent': UA, Origin: base, Referer: base + '/'}};
}

async function search(inReq) {
    await ensureBase(inReq.server);
    if (!base) return {page: 1, pagecount: 1, limit: 8, total: 0, list: []};
    const page = String(inReq.body?.page || 1);
    const resp = await api('/api/mw-movie/anonymous/video/searchByWord', {
        keyword: inReq.body?.wd,
        pageNum: page,
        pageSize: '8',
        sourceCode: '1',
    });
    const data = resp.data && typeof resp.data === 'object' ? resp.data : null;
    const result = data && data.result && typeof data.result === 'object' ? data.result : null;
    const list = result && Array.isArray(result.list) ? result.list : [];
    const rows = mapList(list);
    const p = parseInt(page, 10) || 1;
    const totalPage = Number(result?.totalPage) || (rows.length ? p + 1 : 1);
    const totalCount = Number(result?.totalCount) || rows.length;
    return {page: p, pagecount: Math.max(1, totalPage), limit: 8, total: totalCount, list: rows};
}

/** 配置中心测试按钮：只拉分类接口，不拉完整首页 */
async function test() {
    const t0 = Date.now();
    try {
        await ensureBase();
        const resp = await api('/api/mw-movie/anonymous/get/filer/type');
        const ok = Array.isArray(resp.data) && resp.data.length > 0;
        return {ok, ms: Date.now() - t0, url: base, ...(ok ? {} : {message: '分类接口为空'})};
    } catch (e) {
        return {ok: false, ms: Date.now() - t0, url: base, message: String(e?.message || e)};
    }
}

export default {
    meta: {key: 'jinpai', name: '金牌', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async (inReq) => init(inReq.server));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.post('/test', test);
        fastify.get('/test', test);
    },
};
