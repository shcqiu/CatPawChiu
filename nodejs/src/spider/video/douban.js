import req from '../../util/req.js';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

/**
 * 豆瓣（frodo）数据源
 *
 * 2026-12 改版要点（参考上游包的 douban 源）：
 * 1. 老的 Rexxar 链路是 apikey 0dad551e… + HMAC-SHA1 `_sig` + 设备 udid，豆瓣侧会回
 *    400 `{"code":997,"localized_message":"签名缺失"}`。签名是跟着设备 id 和时间走的，
 *    只要库里那条 device 记录或时钟有一点不对，整个分类页就是空的。
 *    现在改用微信小程序那套 apikey（无签名）+ 小程序 UA/Referer，实测分类、筛选、
 *    榜单、搜索、条目详情全部 200，也不再依赖 init 里的 device。
 * 2. 分类 id 一律不带 "/"：`movie/hot_gaia`、`subject_collection/tv_domestic/items`
 *    这种值一旦被客户端转义成 `movie%2Fhot_gaia`，服务端拼出来的 URL 直接 400 → 列表空。
 *    老 id 在 normalizeId() 里兼容，新 id 是 hot_gaia / tv_hot / anime / show_hot /
 *    movie / tv / rank_list_movie / rank_list_tv。
 * 3. 豆瓣图床没有 Referer 会回 418（图片 14 字节），所以海报统一走本服务的 `/pic` 代理。
 * 4. 所有接口都 try/catch，失败返回空列表，不再抛 500 让客户端整页白掉。
 */

const API = 'https://frodo.douban.com/api/v2';
const APIKEY = '0ac44ae016490db2204ce0a042db2916';
const PAGE_SIZE = 20;

const UA_MP =
    'Mozilla/5.0 (Windows NT 6.1; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/53.0.2785.143 Safari/537.36 MicroMessenger/7.0.9.501 NetType/WIFI MiniProgramEnv/Windows WindowsWechat';
const UA_WEB =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';

/** 依次尝试：小程序环境优先，失败再退浏览器 UA */
const HEADER_SETS = [
    {
        'User-Agent': UA_MP,
        Referer: 'https://servicewechat.com/wx2f9b06c1de1ccfca/84/page-frame.html',
        Accept: 'application/json, text/plain, */*',
    },
    {
        'User-Agent': UA_WEB,
        Referer: 'https://movie.douban.com/',
        Accept: 'application/json, text/plain, */*',
    },
];

const CLASSES = [
    {type_id: 'hot_gaia', type_name: '热门电影'},
    {type_id: 'tv_hot', type_name: '热播剧集'},
    {type_id: 'anime', type_name: '热门动漫'},
    {type_id: 'show_hot', type_name: '热门综艺'},
    {type_id: 'movie', type_name: '电影筛选'},
    {type_id: 'tv', type_name: '电视筛选'},
    {type_id: 'rank_list_movie', type_name: '电影榜单'},
    {type_id: 'rank_list_tv', type_name: '电视剧榜单'},
];

const YEAR_OPTIONS = [
    {n: '全部', v: ''},
    {n: '2026', v: '2026'},
    {n: '2025', v: '2025'},
    {n: '2024', v: '2024'},
    {n: '2023', v: '2023'},
    {n: '2022', v: '2022'},
    {n: '2021', v: '2021'},
    {n: '2020', v: '2020'},
    {n: '2019', v: '2019'},
    {n: '2010年代', v: '2010年代'},
    {n: '2000年代', v: '2000年代'},
    {n: '90年代', v: '90年代'},
    {n: '80年代', v: '80年代'},
    {n: '70年代', v: '70年代'},
    {n: '60年代', v: '60年代'},
    {n: '更早', v: '更早'},
];

const AREA_OPTIONS = [
    {n: '全部', v: ''},
    {n: '华语', v: '华语'},
    {n: '欧美', v: '欧美'},
    {n: '韩国', v: '韩国'},
    {n: '日本', v: '日本'},
    {n: '中国大陆', v: '中国大陆'},
    {n: '美国', v: '美国'},
    {n: '中国香港', v: '中国香港'},
    {n: '中国台湾', v: '中国台湾'},
    {n: '英国', v: '英国'},
    {n: '法国', v: '法国'},
    {n: '德国', v: '德国'},
    {n: '意大利', v: '意大利'},
    {n: '西班牙', v: '西班牙'},
    {n: '印度', v: '印度'},
    {n: '泰国', v: '泰国'},
    {n: '俄罗斯', v: '俄罗斯'},
    {n: '加拿大', v: '加拿大'},
    {n: '澳大利亚', v: '澳大利亚'},
];

const SORT_OPTIONS = [
    {n: '近期热度', v: 'T'},
    {n: '首映时间', v: 'R'},
    {n: '高分优先', v: 'S'},
];

const GENRE_OPTIONS = [
    {n: '全部类型', v: ''},
    {n: '喜剧', v: '喜剧'},
    {n: '爱情', v: '爱情'},
    {n: '动作', v: '动作'},
    {n: '科幻', v: '科幻'},
    {n: '动画', v: '动画'},
    {n: '悬疑', v: '悬疑'},
    {n: '犯罪', v: '犯罪'},
    {n: '惊悚', v: '惊悚'},
    {n: '冒险', v: '冒险'},
    {n: '音乐', v: '音乐'},
    {n: '历史', v: '历史'},
    {n: '奇幻', v: '奇幻'},
    {n: '恐怖', v: '恐怖'},
    {n: '战争', v: '战争'},
    {n: '传记', v: '传记'},
    {n: '歌舞', v: '歌舞'},
    {n: '武侠', v: '武侠'},
    {n: '灾难', v: '灾难'},
    {n: '西部', v: '西部'},
    {n: '纪录片', v: '纪录片'},
    {n: '短片', v: '短片'},
];

const PLATFORM_OPTIONS = [
    {n: '全部', v: ''},
    {n: '腾讯视频', v: '腾讯视频'},
    {n: '爱奇艺', v: '爱奇艺'},
    {n: '优酷', v: '优酷'},
    {n: '湖南卫视', v: '湖南卫视'},
    {n: 'bilibili', v: 'bilibili'},
    {n: 'Netflix', v: 'Netflix'},
    {n: 'HBO', v: 'HBO'},
    {n: 'BBC', v: 'BBC'},
    {n: 'NHK', v: 'NHK'},
    {n: 'CBS', v: 'CBS'},
    {n: 'NBC', v: 'NBC'},
    {n: 'tvN', v: 'tvN'},
];

const FILTERS = {
    hot_gaia: [
        {
            key: 'sort',
            name: '排序',
            value: [
                {n: '热度', v: 'recommend'},
                {n: '最新', v: 'time'},
                {n: '评分', v: 'rank'},
            ],
        },
        {
            key: 'area',
            name: '地区',
            value: [
                {n: '全部', v: '全部'},
                {n: '华语', v: '华语'},
                {n: '欧美', v: '欧美'},
                {n: '韩国', v: '韩国'},
                {n: '日本', v: '日本'},
            ],
        },
    ],
    tv_hot: [
        {
            key: 'type',
            name: '分类',
            value: [
                {n: '综合', v: 'tv_hot'},
                {n: '国产剧', v: 'tv_domestic'},
                {n: '欧美剧', v: 'tv_american'},
                {n: '日剧', v: 'tv_japanese'},
                {n: '韩剧', v: 'tv_korean'},
                {n: '动画', v: 'tv_animation'},
            ],
        },
    ],
    show_hot: [
        {
            key: 'type',
            name: '分类',
            value: [
                {n: '综合', v: 'show_hot'},
                {n: '国内', v: 'show_domestic'},
                {n: '国外', v: 'show_foreign'},
            ],
        },
    ],
    movie: [
        {key: '类型', name: '类型', value: GENRE_OPTIONS},
        {key: '地区', name: '地区', value: AREA_OPTIONS},
        {key: 'sort', name: '排序', value: SORT_OPTIONS},
        {key: '年代', name: '年代', value: YEAR_OPTIONS},
    ],
    tv: [
        {
            key: '类型',
            name: '类型',
            value: [
                {n: '不限', v: ''},
                {n: '电视剧', v: '电视剧'},
                {n: '综艺', v: '综艺'},
            ],
        },
        {key: '地区', name: '地区', value: AREA_OPTIONS},
        {key: 'sort', name: '排序', value: SORT_OPTIONS},
        {key: '年代', name: '年代', value: YEAR_OPTIONS},
        {key: '平台', name: '平台', value: PLATFORM_OPTIONS},
    ],
    rank_list_movie: [
        {
            key: '榜单',
            name: '榜单',
            value: [
                {n: '实时热门电影', v: 'movie_real_time_hotest'},
                {n: '一周口碑电影榜', v: 'movie_weekly_best'},
                {n: '豆瓣电影Top250', v: 'movie_top250'},
            ],
        },
    ],
    rank_list_tv: [
        {
            key: '榜单',
            name: '榜单',
            value: [
                {n: '实时热门电视', v: 'tv_real_time_hotest'},
                {n: '华语口碑剧集榜', v: 'tv_chinese_best_weekly'},
                {n: '全球口碑剧集榜', v: 'tv_global_best_weekly'},
                {n: '国内口碑综艺榜', v: 'show_chinese_best_weekly'},
                {n: '国外口碑综艺榜', v: 'show_global_best_weekly'},
            ],
        },
    ],
    anime: [
        {
            key: '类型',
            name: '类型',
            value: [
                {n: '全部', v: ''},
                {n: '动画', v: '动画'},
            ],
        },
        {
            key: '地区',
            name: '地区',
            value: [
                {n: '全部', v: ''},
                {n: '日本', v: '日本'},
                {n: '中国大陆', v: '中国大陆'},
                {n: '欧美', v: '欧美'},
            ],
        },
        {key: '年代', name: '年代', value: YEAR_OPTIONS.slice(0, 13)},
        {key: '平台', name: '平台', value: PLATFORM_OPTIONS},
    ],
};

/** 非影视类条目（书影音搜索里会混进来），直接丢掉 */
const NON_VIDEO_TYPES = new Set(['book', 'music', 'game', 'celebrity', 'group', 'review', 'doulist', 'event']);

const detailCache = new Map(); // id -> {at, data}
const DETAIL_TTL = 6 * 3600 * 1000;

function buildQuery(params) {
    const sp = new URLSearchParams();
    sp.set('apikey', APIKEY);
    for (const [k, v] of Object.entries(params || {})) {
        if (v === undefined || v === null) continue;
        sp.set(k, String(v));
    }
    return sp.toString();
}

async function apiGet(path, params) {
    const url = `${API}/${path}?${buildQuery(params)}`;
    let lastErr = null;
    for (const headers of HEADER_SETS) {
        try {
            // proxy:false —— 本机若配了 HTTP(S)_PROXY，axios 会把 HTTPS 走成明文代理请求，
            // 豆瓣 nginx 直接回 400「plain HTTP request was sent to HTTPS port」
            const resp = await req.get(url, {headers, timeout: TIMEOUT_NORMAL, proxy: false});
            if (resp.status === 200 && resp.data) return resp.data;
            lastErr = new Error(`douban ${resp.status} ${path}`);
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('douban request failed');
}

/** hot_gaia 的排序词表和 recommend 不一样：recommend / time / rank */
function hotGaiaSort(sort) {
    return {T: 'recommend', R: 'time', S: 'rank'}[sort] || 'recommend';
}

function normalizeFilters(raw) {    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [k, v] of Object.entries(raw)) {
        if (Array.isArray(v)) {
            if (v.length) out[k] = v.join(',');
        } else if (v !== undefined && v !== null && v !== '') {
            out[k] = String(v);
        }
    }
    return out;
}

/**
 * 老 id 兼容：
 *   movie/hot_gaia                          -> hot_gaia
 *   subject_collection/tv_domestic/items    -> tv_hot + {type: tv_domestic}
 *   subject_collection/movie_top250/items   -> rank_list_movie + {榜单: movie_top250}
 */
function normalizeId(raw) {
    let id = String(raw ?? '').trim();
    const preset = {};
    if (id.startsWith('movie/')) id = id.slice(6);
    const coll = id.match(/^subject_collection\/([^/]+)/);
    if (coll) {
        const key = coll[1];
        if (['tv_hot', 'tv_domestic', 'tv_american', 'tv_japanese', 'tv_korean', 'tv_animation'].includes(key)) {
            return {id: 'tv_hot', preset: {type: key}};
        }
        if (['show_hot', 'show_domestic', 'show_foreign'].includes(key)) {
            return {id: 'show_hot', preset: {type: key}};
        }
        return {id: 'rank_list_movie', preset: {榜单: key}};
    }
    return {id, preset};
}

function picOf(item) {
    const pic = item?.pic || {};
    return pic.large || pic.normal || item?.cover_url || item?.target?.cover_url || '';
}

function isDoubanImage(url) {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host === 'douban.com' || host.endsWith('.douban.com') || host === 'doubanio.com' || host.endsWith('.doubanio.com');
    } catch {
        return false;
    }
}

/**
 * 客户端和 Node 服务在同一台机器上（app.log 里客户端就是打 127.0.0.1:9988），
 * 海报优先用 127.0.0.1，避免多网卡/防火墙选错地址导致整页封面空白。
 */
function localBase(server) {
    try {
        const addr = server?.address?.();
        if (addr?.port) return `http://127.0.0.1:${addr.port}`;
        return addr?.url || '';
    } catch {
        return '';
    }
}

/** 豆瓣图床没 Referer 会 418，统一改走本机 /pic 代理 */
function picUrl(server, url) {
    if (!url || !isDoubanImage(url)) return url || '';
    const base = localBase(server);
    if (!base) return url;
    return `${base}${server.prefix}/pic?url=${encodeURIComponent(url)}`;
}

function yearOf(item, detail) {
    const cands = [detail?.year, item?.year, detail?.release_date, item?.release_date, detail?.pubdate, item?.pubdate];
    for (const c of cands) {
        const m = String(c || '').match(/\b(19\d{2}|20\d{2})\b/);
        if (m) return m[1];
    }
    // 兜底从 card_subtitle「2026 / 美国 / 剧情」里取
    const m = String(item?.card_subtitle || detail?.card_subtitle || '').match(/\b(19\d{2}|20\d{2})\b/);
    return m ? m[1] : '';
}

function fixEpisodes(text) {
    return String(text || '')
        .trim()
        .replace(/更新至第(\d+)集/g, '更新至$1集')
        .replace(/共(\d+)集/g, '全$1集')
        .replace(/(\d+)集全/g, '全$1集');
}

function episodesOf(item, detail) {
    const ep = item?.episodes_info || detail?.episodes_info;
    if (ep) return fixEpisodes(ep);
    const cur = item?.current_episode || detail?.current_episode;
    if (cur) return `更新至${cur}集`;
    const count = item?.episodes_count || detail?.episodes_count;
    if (count) return `全${count}集`;
    return '';
}

function remarksOf(item, detail) {
    const parts = [];
    const year = yearOf(item, detail);
    if (year) parts.push(year);
    const score = item?.rating?.value || detail?.rating?.value;
    if (score) parts.push(`${score}分`);
    const ep = episodesOf(item, detail);
    if (ep) parts.push(ep);
    return parts.join(' / ');
}

function toVod(server, item, detail) {
    return {
        vod_id: String(item.id ?? item.target_id ?? ''),
        vod_name: item.title || detail?.title || '',
        vod_pic: picUrl(server, picOf(item) || picOf(detail)),
        vod_remarks: remarksOf(item, detail),
        vod_year: yearOf(item, detail),
    };
}

async function subjectDetail(id) {
    const hit = detailCache.get(id);
    if (hit && Date.now() - hit.at < DETAIL_TTL) return hit.data;
    try {
        const data = await apiGet(`subject/${id}`, {});
        detailCache.set(id, {at: Date.now(), data});
        return data;
    } catch (e) {
        console.error('[douban] subject detail failed', id, e?.message || e);
        return null;
    }
}

async function init(_inReq, _outResp) {
    // 新链路不再需要设备 id / 签名，保留接口只为兼容客户端启动时的调用
    return {};
}

async function home(inReq, _outResp) {
    const list = [];
    try {
        const data = await apiGet('subject_collection/subject_real_time_hotest/items', {start: 0, count: PAGE_SIZE});
        const items = data?.subject_collection_items || data?.items || [];
        const seen = new Set();
        for (const it of items) {
            const id = String(it?.id ?? '');
            if (!/^\d+$/.test(id) || seen.has(id)) continue;
            const type = it?.type || '';
            if (type && NON_VIDEO_TYPES.has(type)) continue;
            seen.add(id);
            list.push(toVod(inReq.server, it, null));
        }
    } catch (e) {
        console.error('[douban] home list failed', e?.message || e);
    }
    return {
        class: CLASSES,
        filters: FILTERS,
        list,
    };
}

async function category(inReq, _outResp) {
    const body = inReq.body || {};
    const page = Math.max(1, parseInt(body.page) || 1);
    const start = (page - 1) * PAGE_SIZE;
    const {id, preset} = normalizeId(body.id ?? body.tid ?? body.ext ?? '');
    const filters = {...preset, ...normalizeFilters(body.filters)};

    const sort = filters.sort || 'T';
    const tags = Object.keys(filters)
        .filter((k) => k !== 'sort' && k !== 'type' && k !== 'area' && k !== '榜单')
        .map((k) => filters[k])
        .filter(Boolean)
        .join(',');

    let path = '';
    let params = {};
    let arrKey = 'items';
    switch (id) {
        case 'hot_gaia':
            path = 'movie/hot_gaia';
            params = {sort: filters.sort || 'recommend', area: filters.area || '全部', start, count: PAGE_SIZE};
            break;
        case 'tv_hot':
            path = `subject_collection/${filters.type || 'tv_hot'}/items`;
            params = {start, count: PAGE_SIZE};
            arrKey = 'subject_collection_items';
            break;
        case 'show_hot':
            path = `subject_collection/${filters.type || 'show_hot'}/items`;
            params = {start, count: PAGE_SIZE};
            arrKey = 'subject_collection_items';
            break;
        case 'rank_list_movie':
        case 'rank_list_tv':
            path = `subject_collection/${filters['榜单'] || (id === 'rank_list_tv' ? 'tv_real_time_hotest' : 'movie_real_time_hotest')}/items`;
            params = {start, count: PAGE_SIZE};
            arrKey = 'subject_collection_items';
            break;
        case 'anime': {
            const animeTags = ['动画', tags].filter(Boolean).join(',');
            path = 'tv/recommend';
            params = {sort, tags: animeTags, start, count: PAGE_SIZE};
            break;
        }
        case 'movie':
            // 不带筛选时走 hot_gaia（322 条、能翻页）；带筛选才走 movie/recommend，
            // 后者不带 tags 只回 8~9 条，做首屏太单薄
            if (!tags) {
                path = 'movie/hot_gaia';
                params = {sort: hotGaiaSort(filters.sort), area: '全部', start, count: PAGE_SIZE};
            } else {
                path = 'movie/recommend';
                params = {sort, tags, start, count: PAGE_SIZE};
            }
            break;
        case 'tv':
            if (!tags) {
                path = 'subject_collection/tv_hot/items';
                params = {start, count: PAGE_SIZE};
                arrKey = 'subject_collection_items';
            } else {
                path = 'tv/recommend';
                params = {sort, tags, start, count: PAGE_SIZE};
            }
            break;
        default:
            path = 'movie/recommend';
            params = {sort, tags, start, count: PAGE_SIZE};
            break;
    }

    try {
        const data = await apiGet(path, params);
        const items = Array.isArray(data?.[arrKey]) ? data[arrKey] : Array.isArray(data?.items) ? data.items : [];
        const seen = new Set();
        const list = [];
        for (const it of items) {
            if (!it) continue;
            const vodId = String(it.id ?? it.target_id ?? '');
            if (!/^\d+$/.test(vodId) || seen.has(vodId)) continue;
            const type = it.type || it.target_type || '';
            if (type && NON_VIDEO_TYPES.has(type)) continue;
            seen.add(vodId);
            list.push(toVod(inReq.server, it, null));
        }
        const total = Number(data?.total) || 0;
        return {
            page,
            pagecount: total ? Math.max(1, Math.ceil(total / PAGE_SIZE)) : page + 1,
            limit: PAGE_SIZE,
            total,
            list,
        };
    } catch (e) {
        console.error('[douban] category failed', id, path, e?.message || e);
        return {page, pagecount: page, limit: PAGE_SIZE, total: 0, list: []};
    }
}

/**
 * 豆瓣本身不提供播放地址，详情只补条目信息（简介/演员/年份/评分）。
 * 想看片请配合搜索类站源使用。
 */
async function detail(inReq, _outResp) {
    const raw = inReq.body?.id;
    const id = String(Array.isArray(raw) ? raw[0] : raw || '').trim();
    if (!/^\d+$/.test(id)) return {list: []};
    const data = await subjectDetail(id);
    if (!data) return {list: []};
    const actors = (data.actors || []).map((a) => a.name).filter(Boolean).join(',');
    const directors = (data.directors || []).map((d) => d.name).filter(Boolean).join(',');
    return {
        list: [
            {
                vod_id: id,
                vod_name: data.title || '',
                vod_pic: picUrl(inReq.server, picOf(data)),
                vod_year: yearOf(data, data),
                vod_area: (data.countries || []).join(',') || '',
                vod_lang: (data.languages || []).join(',') || '',
                vod_remarks: remarksOf(data, data),
                vod_actor: actors,
                vod_director: directors,
                vod_content: data.intro || data.card_subtitle || '',
                type_name: data.type || '',
            },
        ],
    };
}

async function play(_inReq, _outResp) {
    return {};
}

async function search(inReq, _outResp) {
    const wd = String(inReq.body?.wd || '').trim();
    const page = Math.max(1, parseInt(inReq.body?.page) || 1);
    if (!wd) return {page, pagecount: 1, limit: PAGE_SIZE, list: []};
    try {
        const data = await apiGet('search', {q: wd, start: (page - 1) * PAGE_SIZE, count: PAGE_SIZE});
        const items = data?.subjects?.items || [];
        const list = [];
        const seen = new Set();
        for (const it of items) {
            const target = it?.target || it;
            if (!target) continue;
            const type = it.target_type || target.type || '';
            if (type && type !== 'movie' && type !== 'tv') continue;
            const vodId = String(target.id ?? '');
            if (!/^\d+$/.test(vodId) || seen.has(vodId)) continue;
            seen.add(vodId);
            list.push(toVod(inReq.server, target, null));
        }
        return {page, pagecount: list.length ? page + 1 : page, limit: PAGE_SIZE, list};
    } catch (e) {
        console.error('[douban] search failed', wd, e?.message || e);
        return {page, pagecount: page, limit: PAGE_SIZE, list: []};
    }
}

/** 海报代理：豆瓣图床校验 Referer，客户端直连会拿到 418 的 14 字节空图 */
async function pic(inReq, outResp) {
    const url = String(inReq.query?.url || '');
    if (!url) {
        outResp.code(404);
        return outResp.send('');
    }
    if (!isDoubanImage(url)) {
        outResp.code(403);
        return outResp.send('');
    }
    try {
        const resp = await req.get(url, {
            responseType: 'arraybuffer',
            timeout: TIMEOUT_NORMAL,
            proxy: false,
            headers: {'User-Agent': UA_WEB, Referer: 'https://movie.douban.com/'},
        });
        const buf = Buffer.from(resp.data);
        outResp.header('Content-Type', resp.headers['content-type'] || 'image/jpeg');
        outResp.header('Cache-Control', 'public, max-age=86400');
        return outResp.send(buf);
    } catch (e) {
        outResp.code(502);
        return outResp.send('');
    }
}

/** 自检：/spider/douban/3/debug 一次跑完所有分类，返回条数与错误原因 */
async function debug(inReq, _outResp) {
    const result = [];
    for (const c of CLASSES) {
        const r = await category({body: {id: c.type_id, page: 1}, server: inReq.server}, {});
        result.push({id: c.type_id, name: c.type_name, count: r.list.length, pagecount: r.pagecount});
    }
    const homeData = await home(inReq, {});
    return {
        apikey: APIKEY,
        home: {class: homeData.class.length, list: homeData.list.length},
        categories: result,
    };
}

export default {
    meta: {
        key: 'douban',
        name: '豆瓣‍',
        type: 3,
        indexs: 1,
    },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
        fastify.get('/pic', pic);
        fastify.get('/debug', debug);
    },
};
