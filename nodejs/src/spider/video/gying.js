/**
 * 观影 [网盘] —— 账号密码登录型资源索引站
 *
 * 站点本身不存视频，只有网盘分享链接；播放交给 util/pan.js 解析。
 * 所有请求都要先过 PoW「浏览器安全验证」并保持登录态（逻辑在 website/gying.js）。
 *
 * ★ 结构照上游源（runtime.cjs 的 guanying）实现：三层导航
 *   1. 分类页（电影/剧集/动漫）→ 每个影片是一个 folder（vod_tag:'folder'）
 *      vod_id = guanying_video@@@ + base64url({dir,id,name,pic,remarks,year,tag})
 *   2. 点影片 → GET /res/downurl/{dir}/{id} → 按网盘分组，每个网盘一个 folder
 *      vod_id = guanying_group@@@ + base64url({dir,id,name,panKey})
 *   3. 点网盘分组 → 该网盘下的分享链接列表（30 条/页）
 *      vod_id = guanying_link@@@ + base64url({url,title,type})
 *   4. 点链接 → detail 只解析「这一条」链接（这是快的关键，别再把整部片子的链接全解析一遍）
 *
 * ★ 封面：站点已从 s.tutu.pm 换到 img.1234cdn.com（站点 globals.js 的 _BT.imghost），
 *   路径规律 https://img.1234cdn.com/img/{dir}/{id}/{size}.webp，size 取 128/256/384。
 *   s.tutu.pm 现在全球 NXDOMAIN，写死它必然白图。
 */
import {
    openSession,
    fetchText,
    persistSession,
    getAccount,
    getCk,
} from '../../website/gying.js';
import { detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos, buildVodLinks, panItemVodId, parsePanItemVodId } from '../../util/pan.js';
import { sortFolders } from '../../util/folder-sort.js';

const IMG_HOST = 'https://img.1234cdn.com';
/** 分类页封面尺寸（站点 imgc: x=128 / xx=256 / xxx=384） */
const IMG_SIZE = 256;

const img = (dir, id) => `${IMG_HOST}/img/${dir}/${id || '0'}/${IMG_SIZE}.webp`;

const TAGS = {
    video: 'guanying_video@@@',
    group: 'guanying_group@@@',
    link: 'guanying_link@@@',
    /** 只有磁力/种子、没有网盘线路的说明条目 */
    none: 'guanying_noline@@@',
};

const DIRS = [
    { type_id: 'mv', type_name: '电影' },
    { type_id: 'tv', type_name: '剧集' },
    { type_id: 'ac', type_name: '动漫' },
];
const DIR_SET = new Set(DIRS.map((d) => d.type_id));

/**
 * 热门榜（上游源同名分类）：路径 /hits/{mv|tv|ac}/{day|week|month}，不分页。
 * 单独放，不进 DIR_SET —— 条目里的 dir 仍然是 mv/tv/ac，编码校验只认那三个。
 */
const HOT_DIRS = [
    { type_id: 'hits_tv', type_name: '热门剧集' },
    { type_id: 'hits_ac', type_name: '热门动漫' },
    { type_id: 'hits_mv', type_name: '热门电影' },
];

const PAGE_LIMIT = 30;      // 网盘链接分页（同上游 dj=30）
const LIST_LIMIT = 48;      // 分类页每页条数（同上游 nst=48）

/**
 * 分类筛选（照站点 list.js 的 lobj + l.r，实测 2026-12-20）：
 * 站点筛选接口 GET /res/{dir}?genre=..&year=..&region=..&lang=..&sort=..&quality=..&status=..&res=..
 * 电影/剧集与动漫的类型、状态选项不同，按 dir 分别下发。
 */
const GENRE_MV = ['剧情','科幻','动作','喜剧','爱情','冒险','儿童','歌舞','音乐','奇幻','动画','恐怖','惊悚','丧尸','战争','传记','纪录','犯罪','悬疑','西部','灾难','古装','武侠','家庭','短片','校园','文艺','运动','青春','同性','励志','人性','美食','女性','治愈','历史','真人秀','脱口秀'];
const GENRE_AC = ['剧情','萌系','科幻','日常','战斗','战争','热血','机战','游戏','搞笑','恋爱','后宫','百合','基腐','冒险','儿童','歌舞','音乐','奇幻','恐怖','惊悚','犯罪','悬疑','西部','灾难','古装','武侠','泡面','校园','运动','青春','美食','治愈','致郁','励志','历史','纪录','异世界'];
const REGIONS = ['海外','欧美','亚洲','美国','日本','韩国','英国','法国','德国','印度','泰国','瑞典','巴西','大陆','香港','台湾','加拿大','俄罗斯','意大利','西班牙','澳大利亚'];
const LANGS = ['英语','法语','国语','粤语','日语','韩语','泰语','德语','俄语','闽南语','丹麦语','波兰语','瑞典语','印地语','挪威语','意大利语','西班牙语','无对白'];
const SORTS = ['添加时间','更新时间','上映时间','评分最高','评分人数','评分总人数','综合评分','在线最多','磁力最多','网盘最多','随机'];
const SORT_VALUES = ['', 'uptime', 'date', 'score', 'number', 'numbers', 'cscore', 'zx', 'bt', 'wp', 'rand'];
const QUALITIES = ['全部','720P','1080P','4K','8K','3D','BD','HDR','DV','原盘'];
const QUALITY_VALUES = ['', '720P', '1080P', '4K', '8K', '3D', 'BD', 'HDR', 'DV', '原盘'];
const RES_TYPES = ['全部','在线','磁力','网盘'];
const RES_VALUES = ['', '在线', '磁力', '网盘'];

const optList = (names, values = names) => [
    { n: '全部', v: '' },
    ...names.map((n, i) => ({ n, v: String(values[i] ?? n) })),
];

/** 站点「年代」是近三年=3 / 具体年份 / 20年代=120 / ... / 更早=1 */
function yearOptions() {
    const y = new Date().getFullYear();
    const years = Array.from({ length: 10 }, (_, i) => y - i);
    const names = ['全部', '近三年', ...years.map(String), '20年代', '10年代', '00年代', '90年代', '80年代', '70年代', '60年代', '更早'];
    const values = ['', '3', ...years.map(String), '120', '110', '100', '90', '80', '70', '60', '1'];
    return names.map((n, i) => ({ n, v: values[i] }));
}

/** filters[type_id]：电影/剧集共用一套（类型 39 项），动漫单独一套 */
function buildFilters() {
    const mk = (genres, isMovie) => [
        { key: 'genre', name: '类型（可多选）', init: '', multiple: true, value: optList(genres) },
        { key: 'year', name: '年代', init: '', value: yearOptions() },
        { key: 'region', name: '地区', init: '', value: optList(REGIONS) },
        { key: 'lang', name: '语言', init: '', value: optList(LANGS) },
        { key: 'sort', name: '排序', init: '', value: optList(SORTS, SORT_VALUES) },
        { key: 'quality', name: '画质', init: '', value: optList(QUALITIES, QUALITY_VALUES) },
        { key: 'status', name: '状态', init: '', value: optList(isMovie ? ['预告','枪版'] : ['预告','连载','完结'], isMovie ? ['预告','抢先版'] : ['预告','连载','完结']) },
        { key: 'res', name: '资源', init: '', value: optList(RES_TYPES, RES_VALUES) },
        { key: 'imdb', name: 'IMDB', init: '', value: [{ n: '全部', v: '' }, { n: '仅 IMDB 评分', v: '1' }] },
        { key: 'rrange', name: '评分', init: '', value: [
            { n: '全部', v: '' }, { n: '9 分以上', v: '9_10' }, { n: '8 分以上', v: '8_10' },
            { n: '7 分以上', v: '7_10' }, { n: '6 分以上', v: '6_10' }, { n: '5 分以上', v: '5_10' },
        ] },
        { key: 'srange', name: '评分人数', init: '', value: [
            { n: '全部', v: '' }, { n: '1 万以上', v: '10000' }, { n: '5 千以上', v: '5000' },
            { n: '1 千以上', v: '1000' }, { n: '1 百以上', v: '100' },
        ] },
        { key: 'trange', name: '时间', init: '', value: [
            { n: '全部', v: '' }, { n: '7 天内', v: '7' }, { n: '30 天内', v: '30' },
            { n: '60 天内', v: '60' }, { n: '120 天内', v: '120' },
        ] },
        { key: 'timetype', name: '时间依据', init: '', value: [
            { n: '添加时间', v: '' }, { n: '更新时间', v: 'uptime' },
            { n: isMovie ? '上映时间' : '首播时间', v: 'date' },
        ] },
    ];
    // 热门榜（hits_*）走的是 /hits/{dir}/day 固定榜单，不支持筛选，不下发 filters
    return { mv: mk(GENRE_MV, true), tv: mk(GENRE_MV, false), ac: mk(GENRE_AC, false) };
}
// 2026-12-20：客户端截图里这 7 行筛选（画质/状态/资源/IMDB/评分/评分人数/时间）实际很少用且占满筛选面板，去掉。
// 排序保留；类型/年代/地区/语言仍在，筛选请求参数也兼容旧值。
const HIDDEN_FILTER_KEYS = new Set(['quality', 'status', 'res', 'imdb', 'rrange', 'srange', 'trange', 'timetype']);

const FILTERS = Object.fromEntries(
    Object.entries(buildFilters()).map(([typeId, list]) => [typeId, list.filter((f) => !HIDDEN_FILTER_KEYS.has(f.key))]),
);

/** 客户端 filters → /res 查询串（值沿用站点参数名，多个用 _ 连接） */
function filterQuery(filters) {
    if (!filters || typeof filters !== 'object') return '';
    const qs = new URLSearchParams();
    const keys = ['genre', 'year', 'region', 'lang', 'sort', 'quality', 'status', 'res', 'imdb', 'rrange', 'srange', 'trange', 'timetype'];
    for (const k of keys) {
        const v = filters[k];
        if (v === undefined || v === null || v === '') continue;
        const s = Array.isArray(v) ? v.filter(Boolean).join('_') : String(v).trim();
        if (s) qs.set(k, s);
    }
    // 类型多选：站点靠 genres=1 开关才接受多个 genre（否则只取第一个）
    if (Array.isArray(filters.genre) && filters.genre.filter(Boolean).length > 1) qs.set('genres', '1');
    return qs.toString();
}

const enc = (tag, obj) => tag + Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const dec = (tag, id) => {
    const s = String(id || '');
    if (!s.startsWith(tag)) return null;
    try {
        return JSON.parse(Buffer.from(s.slice(tag.length), 'base64url').toString('utf8'));
    } catch (e) {
        return null;
    }
};

/** 站点把 <b> 之类的标签也塞在片名里，统一剥掉 */
const clean = (t) => String(t ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

/**
 * 没配账号也没缓存 cookie 时，站点所有列表都是「访问受限」，
 * 这时候如果还去跑 PoW（2~3s）纯属白耗——直接返回空列表。
 */
async function ready(server) {
    const account = await getAccount(server);
    if (String(account.username || '').trim() && String(account.password || '').trim()) return true;
    const ck = await getCk(server);
    return Object.keys(ck || {}).length > 0;
}

const panList = () => getPanInfos();

const panByUrl = (url) => panList().find((p) => {
    try {
        return p.validator(url);
    } catch (e) {
        return false;
    }
});

const panByKey = (key) => panList().find((p) => p.key === key) || (key ? { key, name: key, pic: '' } : null);

const panName = (key) => {
    try {
        return (globalThis.getPanName && globalThis.getPanName(key)) || panByKey(key)?.name || key || '网盘';
    } catch (e) {
        return key || '网盘';
    }
};

// ---------------- 会话复用 ----------------

let cached = null;
let opening = null;

const SESSION_TTL = 10 * 60 * 1000;

/** 进程内复用一个会话：PoW 要算几秒、登录还要多一次往返，不能每个请求都重来 */
async function sessionOf(server) {
    const account = await getAccount(server);
    if (cached && cached.username === account.username && Date.now() - cached.at < SESSION_TTL) {
        return cached.session;
    }
    // 单飞：init 预热和用户真正的第一个请求可能并发，别各跑一次 PoW
    if (!opening) {
        opening = (async () => {
            try {
                const session = await openSession(server);
                cached = { session, username: account.username, at: Date.now() };
                return session;
            } finally {
                opening = null;
            }
        })();
    }
    return opening;
}

/** 登录态可能中途失效，登录成功（或失败）后刷新缓存时间并把 cookie 落库 */
async function touch(server, session) {
    cached = { session, username: session.username, at: Date.now() };
    await persistSession(server, session);
    return session;
}

// ---------------- 页面解析 ----------------

/**
 * 从 `_obj.<name> =` 后面取出配平的 JSON（同上游的 z0e/o7i）。
 * 比正则可靠：站点 JSON 里有嵌套对象、字符串里还有 `};`，正则会被截断。
 */
function extractObj(text, name) {
    const src = String(text || '');
    const needle = `_obj.${name}=`;
    let at = src.indexOf(needle);
    if (at < 0) at = src.indexOf(`_obj.${name} =`);
    if (at < 0) return null;
    let i = at + needle.length;
    while (i < src.length && /\s/.test(src[i])) i++;
    const open = src[i];
    if (open !== '{' && open !== '[') return null;
    const stack = [];
    let inStr = false;
    let esc = false;
    for (let c = i; c < src.length; c++) {
        const ch = src[c];
        if (inStr) {
            if (esc) esc = false;
            else if (ch === '\\') esc = true;
            else if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === '{' || ch === '[') { stack.push(ch); continue; }
        if (ch === '}' || ch === ']') {
            const want = stack[stack.length - 1] === '{' ? '}' : ']';
            if (ch !== want) return null;
            stack.pop();
            if (!stack.length) {
                try {
                    return JSON.parse(src.slice(i, c + 1));
                } catch (e) {
                    return null;
                }
            }
        }
    }
    return null;
}

/** 站点把「地区/类型」存成字典下标，第 0 位是年份，后面是下面这张表的索引 */
const WORD_DICT = ['美国', '大陆', '日本', '剧情', '科幻', '动作', '喜剧', '爱情', '冒险', '犯罪', '悬疑', '儿童', '歌舞', '音乐', '奇幻', '动画', '恐怖', '惊悚', '丧尸', '战争', '传记', '纪录', '西部', '灾难', '古装', '武侠', '家庭', '短片', '校园', '文艺', '运动', '青春', '同性', '励志', '人性', '美食', '女性', '治愈', '历史', '真人秀', '脱口秀', '萌系', '日常', '热血', '机战', '游戏', '情色', '搞笑', '恋爱', '后宫', '百合', '基腐', '致郁', '异世界', '泡面', '战斗', '加拿大', '香港', '台湾', '韩国', '印度', '德国', '法国', '英国', '意大利', '巴西', '泰国', '澳大利亚', '荷兰', '西班牙', '墨西哥'];

const PREVIEW_WORDS = ['预告', '高清', '标清', '低清', '抢先版'];

function mapWords(arr) {
    if (!Array.isArray(arr)) return [];
    return arr
        .map((v, i) => (i === 0 ? v : (WORD_DICT[v] || v)))
        .filter((v) => v != null && v !== '' && v !== 0)
        .map((v) => String(v));
}

/** `g` 字段：电影是 0/1~4（预告/高清/…），剧集是集数（负数=更新至） */
function epText(raw, dir) {
    if (raw == null || raw === '') return '';
    if (Number.isNaN(Number(raw))) return String(raw);
    const n = Number(raw);
    if (dir === 'mv' || n === 0) return PREVIEW_WORDS[n] || String(raw);
    return n < 1 ? `更至${Math.abs(n)}集` : `${n}集全`;
}

/** `b/w/z` 是 磁/盘/播 的数量表，键是下标 */
function resText(inlist, idx) {
    return [
        inlist?.b?.[idx] ? `磁${inlist.b[idx]}` : '',
        inlist?.w?.[idx] ? `盘${inlist.w[idx]}` : '',
        inlist?.z?.[idx] ? `播${inlist.z[idx]}` : '',
    ].filter(Boolean).join(' ');
}

const joinText = (arr) => (Array.isArray(arr) ? arr : []).filter(Boolean).join(' / ');

/** 分类页 _obj.inlist → vod 列表（字段同站点：t/i/ty/a/g/q/b/w/z） */
function inlistToVods(inlist) {
    if (!inlist || !Array.isArray(inlist.i)) return [];
    return inlist.i.map((id, idx) => {
        const dir = Array.isArray(inlist.ty)
            ? (['mv', 'tv', 'ac'][Number(inlist.ty[idx]) - 1] || 'mv')
            : (inlist.ty || 'mv');
        const words = mapWords(inlist.a?.[idx]);
        const eps = epText(inlist.g?.[idx], dir);
        const quality = Array.isArray(inlist.q?.[idx]) ? inlist.q[idx].join(' ') : '';
        const counts = resText(inlist, idx);
        const name = clean(inlist.t?.[idx]);
        const remarkAll = joinText(words);
        const lines = [quality, eps, counts].filter(Boolean).join(' · ');
        return {
            dir,
            id: String(id),
            name,
            pic: img(dir, id),
            year: words[0] || '',
            // 电影看地区/类型，剧集看集数 + 清晰度（同上游：电影用 a[]、剧集用集数）
            remarks: dir === 'mv'
                ? (remarkAll || lines)
                : ([eps, quality].filter(Boolean).join(' · ') || joinText(words.slice(1)) || lines),
            tag: words.slice(1).join('/'),
        };
    }).filter((v) => v.id && v.name);
}

/** 搜索结果 _obj.search.l → vod 列表（字段：i/d/title/year/pf/im/info） */
function searchToVods(payload) {
    const l = payload?.l || {};
    if (!Array.isArray(l.i)) return [];
    return l.i.map((id, idx) => {
        const dir = l.d?.[idx] || 'mv';
        const name = clean(l.title?.[idx]);
        const year = l.year?.[idx] || '';
        const score = l.pf?.db?.s?.[idx] || l.pf?.im?.s?.[idx] || '';
        const typeName = DIRS.find((d) => d.type_id === dir)?.type_name || '';
        return {
            dir,
            id: String(id),
            name,
            pic: img(dir, id),
            year: String(year),
            remarks: [typeName, year, score ? `评分 ${score}` : ''].filter(Boolean).join(' · '),
            content: clean(l.info?.[idx]),
            tag: '',
        };
    }).filter((v) => v.id && v.name);
}

// ---------------- vod 编码 ----------------

/** 影片 → folder（点进去是网盘分组） */
const videoVod = (v) => {
    const id = enc(TAGS.video, {
        dir: v.dir,
        id: v.id,
        name: v.name,
        pic: v.pic,
        remarks: v.remarks,
        year: v.year,
        tag: v.tag,
    });
    return {
        vod_id: id,
        vod_name: v.name,
        vod_pic: v.pic,
        vod_remarks: v.remarks,
        vod_tag: 'folder',
        type_id: 'guanying_pan_video',
        type_name: '网盘分组',
        cate: { id, name: v.name },
    };
};

const readVideo = (rawId) => {
    const v = dec(TAGS.video, rawId);
    if (!v || !DIR_SET.has(String(v.dir)) || !/^[A-Za-z0-9]+$/.test(String(v.id))) return null;
    return v;
};

const readGroup = (rawId) => {
    const g = dec(TAGS.group, rawId);
    if (!g || !DIR_SET.has(String(g.dir)) || !/^[A-Za-z0-9]+$/.test(String(g.id))) return null;
    if (!String(g.panKey || '').trim()) return null;
    return g;
};

const readLink = (rawId) => {
    const l = dec(TAGS.link, rawId) || (() => {
        const p = parsePanItemVodId(rawId);
        return p ? {url: p.url, title: p.title || p.name, type: p.pan || '', password: p.password || p.pwd || ''} : null;
    })();
    if (!l || !/^https?:\/\//i.test(String(l.url || ''))) return null;
    return l;
};

const readNone = (rawId) => {
    const v = dec(TAGS.none, rawId);
    if (!v || !v.name) return null;
    return v;
};

// ---------------- 网盘分组（带缓存） ----------------

/** /res/downurl/{dir}/{id} —— 拿某个资源的网盘分享列表 */
async function downUrl(session, dir, id) {
    const raw = await fetchText(session, `/res/downurl/${dir}/${id}`);
    if (!raw) return null;
    try {
        const j = JSON.parse(raw);
        if (j?.code && Number(j.code) !== 200) return null;
        return j;
    } catch (e) {
        return null;
    }
}

/**
 * panlist 归一成 [{url,title}]。
 * 站点现在用的是「列式对象」：{id:[],name:[],p:[],url:[],gid:[],type:[],...}，
 * gid===6 表示该条已失效（页面会把它划掉）。没有网盘链接时整个字段是空数组。
 */
function panItems(pl) {
    const out = [];
    const seen = new Set();
    const push = (url, title, pwd) => {
        let u = String(url || '').trim().replace(/&amp;/g, '&');
        if (!u || !/^https?:\/\//i.test(u)) return;
        u = u.replace(/[)\]）】,，。；;\s]+$/, '');
        if (pwd && !/[?&]pwd=/.test(u)) u += (u.includes('?') ? '&' : '?') + 'pwd=' + encodeURIComponent(pwd);
        if (seen.has(u)) return;
        seen.add(u);
        out.push({ url: u, title: clean(title) });
    };

    if (Array.isArray(pl)) {
        for (const it of pl) {
            if (typeof it === 'string') push(it);
            else if (it?.url) push(it.url, it.title || it.name, it.pwd || it.p);
        }
        return out;
    }
    if (!pl || typeof pl !== 'object') return out;

    const urls = Array.isArray(pl.url) ? pl.url : [];
    const names = Array.isArray(pl.name) ? pl.name : [];
    const pwds = Array.isArray(pl.p) ? pl.p : (Array.isArray(pl.pwd) ? pl.pwd : []);
    const gids = Array.isArray(pl.gid) ? pl.gid : [];
    for (let i = 0; i < urls.length; i++) {
        if (Number(gids[i]) === 6) continue; // 已失效
        const it = urls[i];
        if (typeof it === 'string') push(it, names[i], pwds[i]);
        else if (it?.url) push(it.url, it.title || it.name || names[i], it.pwd || pwds[i]);
    }
    // 兼容 {list:[{url,title,pwd}]}
    if (Array.isArray(pl.list)) {
        for (const it of pl.list) {
            push(it?.url || it?.u || it?.link || it?.share_url || it?.shareUrl, it?.title || it?.name || it?.t, it?.pwd || it?.p);
        }
    }
    return out;
}

/** 按网盘分组：[{panKey, pan, links:[{url,type,title}]}] */
function groupByPan(items) {
    const map = new Map();
    for (const it of items) {
        const pan = panByUrl(it.url);
        if (!pan?.key) continue;
        if (!map.has(pan.key)) map.set(pan.key, { panKey: pan.key, pan, links: [] });
        const bucket = map.get(pan.key);
        bucket.links.push({ url: it.url, type: pan.key, title: it.title || `链接${bucket.links.length + 1}` });
    }
    return [...map.values()];
}

/** 分组结果缓存 5 分钟（同上游 K2 表）：来回进出同一部片子不必重复请求 downurl */
const groupCache = new Map();
const GROUP_TTL = 5 * 60 * 1000;
const GROUP_MAX = 30;

const groupKey = (session, dir, id) => {
    const ck = Object.entries(session.cookies || {})
        .filter(([k]) => k !== 'browser_pow' && k !== 'browser_verified')
        .map(([k, v]) => `${k}=${v}`)
        .join(';');
    return `${session.base}|${ck}|${dir}|${id}`;
};

function readGroupCache(key) {
    const hit = groupCache.get(key);
    if (!hit) return null;
    if (hit.exp <= Date.now()) {
        groupCache.delete(key);
        return null;
    }
    groupCache.delete(key);
    groupCache.set(key, hit);
    return hit.groups;
}

function writeGroupCache(key, groups) {
    groupCache.delete(key);
    groupCache.set(key, { groups, exp: Date.now() + GROUP_TTL });
    while (groupCache.size > GROUP_MAX) groupCache.delete(groupCache.keys().next().value);
}

async function groupsOf(server, session, v) {
    const key = groupKey(session, v.dir, v.id);
    let groups = readGroupCache(key);
    if (!groups) {
        const down = await downUrl(session, v.dir, v.id);
        if (!down) {
            // 资源接口失败（登录态过期 / 资源被删）：刷新会话，下次请求会重新登录
            await touch(server, session);
            return [];
        }
        groups = groupByPan(panItems(down.panlist));
        writeGroupCache(key, groups);
    }
    return groups;
}

// ---------------- spider ----------------

let warmed = null;

async function init(inReq, _outResp) {
    // 客户端打开源时会先 init 再 home/category：这里先偷偷把 PoW + 登录做掉，
    // 让紧接着的分类页请求直接命中已就绪的会话（否则第一屏要等 5~8 秒）
    if (!warmed) {
        warmed = (async () => {
            try {
                if (!await ready(inReq.server)) return;
                const session = await sessionOf(inReq.server);
                await fetchText(session, '/');
            } catch (e) { /* 预热失败不影响正常流程 */ }
        })();
    }
    return {};
}

async function home(inReq, _outResp) {
    return { class: [...HOT_DIRS, ...DIRS], filters: FILTERS };
}

async function category(inReq, _outResp) {
    const rawId = String(inReq.body?.id || inReq.body?.type_id || '');
    const page = Math.max(1, Number.parseInt(inReq.body?.page, 10) || 1);
    if (!await ready(inReq.server)) {
        return { page, pagecount: 1, total: 0, limit: 0, list: [] };
    }
    const session = await sessionOf(inReq.server);

    // 第 2 层：影片 → 网盘分组
    const video = readVideo(rawId);
    if (video) {
        const groups = await groupsOf(inReq.server, session, video);
        if (!groups.length) {
            // 站点上不少片子只有磁力/种子，没有网盘分享；给一条说明，别让用户对着空列表
            return {
                page: 1,
                pagecount: 1,
                limit: PAGE_LIMIT,
                total: 1,
                list: [{
                    vod_id: enc(TAGS.none, {
                        dir: video.dir,
                        id: video.id,
                        name: video.name,
                        pic: video.pic || '',
                        remarks: video.remarks || '',
                    }),
                    vod_name: `${video.name} · 暂无网盘线路`,
                    vod_pic: video.pic || '',
                    vod_remarks: '只有磁力/种子',
                }],
            };
        }
        // 文件夹统一排序：网盘分组按名称自然排序
        const list = sortFolders(groups.map((g) => {
            const id = enc(TAGS.group, {
                dir: video.dir,
                id: video.id,
                name: video.name,
                panKey: g.panKey,
            });
            const name = g.pan.name || panName(g.panKey);
            return {
                vod_id: id,
                vod_name: name,
                vod_pic: g.pan.pic || '',
                vod_remarks: `${g.links.length}条资源`,
                vod_tag: 'folder',
                type_id: 'guanying_pan_category',
                type_name: '网盘分组',
                panType: g.panKey,
                cate: { id, name },
            };
        }));
        return { page: 1, pagecount: 1, limit: PAGE_LIMIT, total: list.length, list };
    }

    // 第 3 层：网盘分组 → 该网盘下的分享链接
    const group = readGroup(rawId);
    if (group) {
        const groups = await groupsOf(inReq.server, session, group);
        const hit = groups.find((g) => g.panKey === group.panKey);
        const links = hit?.links || [];
        const pan = hit?.pan || panByKey(group.panKey) || { name: panName(group.panKey), pic: '' };
        const pagecount = Math.max(1, Math.ceil(links.length / PAGE_LIMIT));
        const start = (page - 1) * PAGE_LIMIT;
        const slice = page <= pagecount ? links.slice(start, start + PAGE_LIMIT) : [];
        const list = slice.map((it, i) => {
            const no = start + i + 1;
            const title = it.title || `${pan.name || '网盘'} 链接${no}`;
            // Arcane 原生列表页盘检（_FolderPage）直接从卡片本身提取分享链接：
            // 认 panitem:///pan115:// vod_id（base64 JSON 内的 url）或 vod_links，
            // 不会逐卡片调 detail（与神秘源列表卡片同构）。
            // vod_id 改用 panItemVodId 后，detail 仍通过 readLink 兼容解析并走原播放链路。
            const vodLinks = buildVodLinks([{url: it.url, name: pan.name || '', password: it.password || ''}]);
            const entry = {
                vod_id: panItemVodId({url: it.url, title, name: title, pan: pan.key || group.panKey || it.type || ''}),
                vod_name: title,
                vod_pic: pan.pic || '',
                vod_remarks: pan.name || '',
                type_name: pan.name || '',
            };
            if (vodLinks.length) entry.vod_links = vodLinks;
            return entry;
        });
        return { page, pagecount, limit: PAGE_LIMIT, total: links.length, list };
    }

    // 第 1 层：分类页（/mv、/tv、/ac，站点只认 page 参数）
    // 其它 guanying_* 的 id（说明条目 / 解错的自定义 id）一律当空，别掉进下面按 mv 兜底的分支
    // ——否则会莫名其妙返回电影第一页，看起来像「点进去变成别的片」。
    if (/^guanying_/.test(rawId)) {
        return { page, pagecount: 1, total: 0, limit: 0, list: [] };
    }
    const hit = /^hits_(mv|tv|ac)$/.exec(rawId);
    if (hit) {
        const text = await fetchText(session, `/hits/${hit[1]}/day`);
        const inlist = extractObj(text, 'inlist');
        const list = inlistToVods(inlist).map(videoVod);
        if (!list.length) {
            await touch(inReq.server, session);
            return { page: 1, pagecount: 1, total: 0, limit: 0, list: [] };
        }
        return { page: 1, pagecount: 1, total: list.length, limit: list.length, list };
    }
    const dir = DIR_SET.has(rawId) ? rawId : DIRS[0].type_id;
    // 走站点筛选接口 /res/{dir}?...（返回 JSON {inlist,page,footer}），而不是 HTML 首页壳；
    // 这样筛选参数（genre/year/region/...）才能真正作用到列表。
    const fq = filterQuery(inReq.body?.filters);
    const params = [fq, page > 1 ? `page=${page}` : ''].filter(Boolean).join('&');
    const text = await fetchText(session, `/res/${dir}${params ? '?' + params : ''}`);
    let inlist = null;
    let pageObj = {};
    try {
        const json = JSON.parse(text);
        inlist = json?.inlist || null;
        pageObj = json?.page || {};
    } catch (e) {
        // 兜底：老接口返回 HTML _obj 壳
        inlist = extractObj(text, 'inlist');
        pageObj = extractObj(text, 'page') || {};
    }
    const list = inlistToVods(inlist).map(videoVod);
    if (!list.length) {
        await touch(inReq.server, session);
        return { page, pagecount: 1, total: 0, limit: 0, list: [] };
    }
    return {
        page,
        pagecount: Number(pageObj.pages) || page,
        total: list.length,
        limit: LIST_LIMIT,
        list,
    };
}

/** 解析一条网盘链接 → 播放线路 */
async function parseOne(url, inReq) {
    const pan = panByUrl(url);
    if (!pan?.key) return null;
    try {
        const parsed = await panDetail([url], inReq);
        if (parsed && parsed.froms && parsed.urls) return parsed;
    } catch (e) {
        console.warn('[gying] 网盘解析失败:', url, e?.message || e);
    }
    return null;
}

async function detail(inReq, _outResp) {
    const ids = !Array.isArray(inReq.body?.id) ? [inReq.body?.id] : inReq.body.id;
    if (!await ready(inReq.server)) return { list: [] };
    const session = await sessionOf(inReq.server);
    const list = [];

    for (const rawId of ids) {
        // 「暂无网盘线路」的说明条目，直接回一条空线路的详情，避免走 base64 兜底解析出乱码
        const noline = readNone(rawId);
        if (noline) {
            list.push({
                vod_id: rawId,
                vod_name: noline.name,
                vod_pic: noline.pic || '',
                vod_remarks: noline.remarks || '',
                vod_content: '该片在站点上只有磁力/种子分享，没有可在线解析的网盘线路。',
            });
            continue;
        }

        // 正常路径：链接（只解析这一条，所以快）
        const link = readLink(rawId);
        if (link) {
            const pan = panByKey(link.type) || panByUrl(link.url);
            const vod = {
                vod_id: rawId,
                vod_name: clean(link.title) || pan?.name || '网盘资源',
                vod_pic: pan?.pic || '',
                vod_remarks: pan?.name || '',
                vod_content: '观影资源（网盘分享，播放时自动转存解析）',
                type_name: pan?.name || '',
            };
            const linkVodLinks = buildVodLinks([{url: link.url, name: pan?.name || '', password: link.password || ''}]);
            if (linkVodLinks.length) vod.vod_links = linkVodLinks;
            const parsed = await parseOne(link.url, inReq);
            if (parsed && parsed.froms && parsed.urls) {
                vod.vod_play_from = parsed.froms;
                vod.vod_play_url = parsed.urls;
            } else {
                // 分享失效 / 对应网盘没登录，站点这边是看不出区别的，给个明确提示
                vod.vod_content = `这条${pan?.name || '网盘'}分享暂时解析不出线路（可能已失效，或对应网盘未登录）。`;
            }
            list.push(vod);
            continue;
        }

        // 兼容旧收藏：老版本 vod_id 是 base64(`片名###dir/id`)，仍能解析，只是慢
        let decoded = '';
        try {
            decoded = Buffer.from(String(rawId || ''), 'base64').toString('utf-8');
        } catch (e) {
            decoded = '';
        }
        if (!decoded) continue;
        let name = '';
        let payload = decoded;
        const sep = decoded.indexOf('###');
        if (sep >= 0) {
            name = decoded.slice(0, sep);
            payload = decoded.slice(sep + 3);
        }
        let urls = [];
        if (/^https?:\/\//i.test(payload)) {
            urls = payload.split('@@').map((s) => String(s || '').trim()).filter(Boolean);
        } else if (payload.includes('/')) {
            const slash = payload.indexOf('/');
            const down = await downUrl(session, payload.slice(0, slash), payload.slice(slash + 1));
            urls = panItems(down?.panlist).map((it) => it.url);
        }
        const vod = {
            vod_id: rawId,
            vod_name: name || '观影资源',
            vod_pic: '',
            vod_content: '观影资源（网盘分享，播放时自动转存解析）',
        };
        if (urls.length) {
            const legacyVodLinks = buildVodLinks(urls);
            if (legacyVodLinks.length) vod.vod_links = legacyVodLinks;
            try {
                const parsed = await panDetail(urls, inReq);
                if (parsed && parsed.froms && parsed.urls) {
                    vod.vod_play_from = parsed.froms;
                    vod.vod_play_url = parsed.urls;
                }
            } catch (e) { /* 单条失败不影响整体 */ }
        }
        list.push(vod);
    }
    return { list };
}

async function play(inReq, outResp) {
    return await panPlay(inReq, outResp);
}

async function search(inReq, _outResp) {
    const wd = String(inReq.body?.wd || inReq.body?.keyword || '').trim();
    const page = Math.max(1, Number.parseInt(inReq.body?.page, 10) || 1);
    if (!wd) return { page, pagecount: 1, limit: 0, total: 0, list: [] };
    if (!await ready(inReq.server)) return { page, pagecount: 1, limit: 0, total: 0, list: [] };
    const session = await sessionOf(inReq.server);
    const qs = new URLSearchParams({ q: wd, type: '', mode: '1' });
    if (page > 1) qs.set('page', String(page));
    const text = await fetchText(session, `/search?${qs.toString()}`);
    const payload = extractObj(text, 'search');
    if (!payload) {
        await touch(inReq.server, session);
        return { page, pagecount: 1, limit: 0, total: 0, list: [] };
    }
    const pageObj = extractObj(text, 'page') || {};
    const list = searchToVods(payload).map(videoVod);
    return { page, pagecount: Number(pageObj.pages) || 1, total: list.length, limit: LIST_LIMIT, list };
}

export default {
    meta: {
        key: 'gying',
        name: '观影',
        type: 3,
    },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.post('/search', search);
    },
};
