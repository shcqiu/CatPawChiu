/**
 * MACCMS 站点的「子分类」（class 二级）+ 地区/年份/排序筛选。
 *
 * 设计参考上游同名源（muou/huajuan/labi/ouge/huban/xiaoban/shandian）：
 * 上游是**全量硬编码词表**——每个主类都配齐 class/area/year/by 四组，
 * 不依赖页面抓取，所以任何站点改版都不会丢子分类。
 *
 * 本项目之前的动态抓取（只解析页面 /vod/show/class/x/id/n.html 链接）有两个坑：
 *   1. 很多主类的分类页根本没有 class 链接（花卷动漫/4K、木偶动漫/纪录片/综艺/少儿），
 *      抓取结果为空 → 那些主类就只剩「排序」，看起来像"没有子分类"。
 *   2. 页面拿到的词表与站点实际可筛的词表可能对不上（花卷动漫"热血"只 1 条）。
 *
 * 因此改为「硬编码词表兜底 + 页面动态补充」：
 *   - 先用各频道标准词表（与上游一致）直接下发，保证 UI 一定有子分类；
 *   - 再抓页面，把页面里多出来的词（站点新增的子类）追加进去；
 *   - 抓取失败/超时完全不影响主流程，词表照常下发。
 */

const cache = new Map();
const pending = new Set();   // 后台精修中的缓存 key，防同一域名重复起任务
const DEFAULT_TTL = 30 * 60 * 1000;
const MAX_CACHE = 60;

/* ------------------------------------------------------------------ *
 * 一、标准词表（与上游同名源一致，MACCMS 通用）
 * ------------------------------------------------------------------ */

/** 影视类型（电影，各站略有出入，取并集最稳） */
const MOVIE_CLASS = [
    '喜剧', '爱情', '恐怖', '动作', '科幻', '剧情', '战争', '警匪', '犯罪', '动画',
    '奇幻', '武侠', '冒险', '枪战', '悬疑', '惊悚', '经典', '青春', '文艺', '微电影',
    '古装', '历史', '运动', '农村', '儿童', '网络电影',
];

/** 剧集类型 */
const TV_CLASS = [
    '古装', '战争', '青春偶像', '喜剧', '家庭', '犯罪', '动作', '奇幻', '剧情', '历史',
    '经典', '乡村', '情景', '商战', '网剧', '其他',
];

/** 动漫类型 */
const ANIME_CLASS = [
    '情感', '科幻', '热血', '推理', '搞笑', '冒险', '萝莉', '校园', '动作', '机战',
    '运动', '战争', '少年', '少女', '社会', '原创', '亲子', '益智', '励志', '其他',
];

/** 综艺类型 */
const SHOW_CLASS = [
    '真人秀', '访谈', '情感', '选秀', '旅游', '美食', '口秀', '曲艺', '搞笑', '游戏',
    '歌舞', '生活', '音乐', '时尚', '益智', '职场', '少儿', '纪实', '盛会',
];

/** 短剧类型 */
const SHORT_CLASS = [
    '男频', '女频', '都市', '甜宠', '年代', '穿越', '古装', '亲情', '奇幻', '萌宝',
    '重生', '冒险', '逆袭', '虐恋', '鉴宝', '复仇', '修仙',
];

/** 纪录片类型 */
const DOC_CLASS = [
    '历史', '人文', '自然', '科技', '美食', '旅行', '军事', '社会', '动物',
    '探险', '宇宙', '文化', '纪实', '纪录', '人物', '生活',
];

/** 地区（影视通用） */
const AREA = [
    '大陆', '香港', '台湾', '美国', '法国', '英国', '日本', '韩国', '德国',
    '泰国', '印度', '意大利', '西班牙', '加拿大', '其他',
];

/** 年份（近 17 年） */
const YEAR = (() => {
    const y = new Date().getFullYear();
    const out = [];
    for (let i = y; i >= y - 16; i--) out.push(String(i));
    return out;
})();

/** 排序（时间/人气/评分） */
const BY = [{n: '时间', v: 'time'}, {n: '人气', v: 'hits'}, {n: '评分', v: 'score'}];

/* ------------------------------------------------------------------ *
 * 二、把词表转成 CatVod filters 的分组
 * ------------------------------------------------------------------ */

const opt = (list) => [{n: '全部', v: ''}, ...list.map((n) => ({n, v: n}))];

/** 子分类组（class） */
export function classFilter(names) {
    const value = [{n: '全部', v: ''}];
    for (const n of Array.isArray(names) ? names : []) {
        if (n && !value.some((x) => x.v === n)) value.push({n, v: n});
    }
    if (value.length <= 1) return [];
    return [{key: 'class', name: '类型', init: '', value}];
}

/** 地区组 */
export function areaFilter() {
    return [{key: 'area', name: '地区', init: '', value: opt(AREA)}];
}

/** 年份组 */
export function yearFilter() {
    return [{key: 'year', name: '年份', init: '', value: opt(YEAR)}];
}

/** 排序组 */
export function byFilter(init = '') {
    return [{key: 'by', name: '排序', init, value: [{n: '默认', v: ''}, ...BY]}];
}

/**
 * 按主类名（中文）猜它该配哪套子分类词表。
 * 主类名不同站点叫法不同（电影/片库/高清/风/花…），所以用关键词匹配 + 兜底。
 * @param {string} name 主类名
 * @param {string} [fallback] 猜不出时用哪套（'movie'|'tv'|'anime'|'show'|'short'|'none'）
 */
export function guessClassTable(name, fallback = 'movie') {
    const n = String(name || '');
    if (/纪录|记录|纪实|专题/.test(n)) return DOC_CLASS;
    if (/短|微短/.test(n)) return SHORT_CLASS;
    if (/动漫|动画|番|卡通/.test(n)) return ANIME_CLASS;
    if (/综艺|娱乐|真人/.test(n)) return SHOW_CLASS;
    if (/剧|电视|连续/.test(n)) return TV_CLASS;
    if (/电影|片|高清|影视|4k|蓝光/i.test(n)) return MOVIE_CLASS;
    const tables = {movie: MOVIE_CLASS, tv: TV_CLASS, anime: ANIME_CLASS, show: SHOW_CLASS, short: SHORT_CLASS, doc: DOC_CLASS, none: []};
    return tables[fallback] || MOVIE_CLASS;
}

/**
 * 生成一个主类的完整筛选组（class + area + year + by），与上游一致。
 * @param {string[]} classNames 子分类词表（空数组则只下发 area/year/by）
 * @param {object} [o]
 * @param {boolean} [o.area=true]   是否带地区组
 * @param {boolean} [o.year=true]   是否带年份组
 * @param {boolean} [o.by=true]     是否带排序组
 * @param {string}  [o.byInit='']   排序默认值（上游剧集默认 time）
 */
export function buildFilters(classNames, o = {}) {
    const {area = true, year = true, by = true, byInit = ''} = o;
    const out = [];
    out.push(...classFilter(classNames));
    if (area) out.push(...areaFilter());
    if (year) out.push(...yearFilter());
    if (by) out.push(...byFilter(byInit));
    return out;
}

/* ------------------------------------------------------------------ *
 * 三、页面动态补充（可选，失败不影响主流程）
 * ------------------------------------------------------------------ */

const dec = (s) => {
    try { return decodeURIComponent(s); } catch (e) { return s; }
};

/** 从分类页 HTML 解析该主类的子类名 */
export function parseSubClasses(html, typeId) {
    const text = typeof html === 'string' ? html : '';
    const id = String(typeId ?? '');
    const re = new RegExp(`/vod/show/class/([^/"'?#]+)/id/${id}(?:\\.html|[/?#])`, 'gi');
    const out = [];
    const seen = new Set();
    for (const m of text.matchAll(re)) {
        const name = dec(m[1]).trim();
        if (!name || name === '全部' || name.length > 12) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        out.push(name);
    }
    return out;
}

/**
 * 批量抓页面补充子类，带 TTL 缓存。**任何异常都返回空对象**，调用方忽略即可。
 * @returns {Promise<Record<string,string[]>>}
 */
export async function fetchSubClasses({base, classes, fetchHtml, ttl = DEFAULT_TTL, force = false}) {
    const ids = (Array.isArray(classes) ? classes : [])
        .map((c) => String(c?.type_id ?? '')).filter(Boolean);
    const key = String(base || '') + '|' + ids.join(',');
    const now = Date.now();
    const hit = cache.get(key);
    if (!force && hit && now - hit.at < ttl) return hit.subs;

    const subs = {};
    await Promise.all(ids.map(async (id) => {
        try {
            const html = await fetchHtml(`${base}/index.php/vod/show/id/${id}.html`);
            subs[id] = parseSubClasses(html, id);
        } catch (e) {
            subs[id] = [];
        }
    }));

    if (cache.size >= MAX_CACHE) {
        const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) cache.delete(oldest[0]);
    }
    cache.set(key, {at: now, subs});
    return subs;
}

/**
 * 给每个主类算出**最终可用**的子分类词表（抓页面 → 校验 → 剔除 0 条 → 缓存）。
 *
 * 这是给 spider 用的主入口：返回 {type_id: [可用子类...]}。
 * 整个流程带 TTL 缓存，home 被频繁调用时只有第一次会真的抓+探测。
 *
 * @param {object} o
 * @param {string} o.base 当前站点域名
 * @param {Array<{type_id,type_name}>} o.classes 主类列表
 * @param {(url:string)=>Promise<string>} o.fetchHtml 抓 HTML
 * @param {number} [o.ttl] 缓存毫秒
 * @param {boolean} [o.force] 强制刷新
 * @param {number} [o.min] 子类至少多少条才算有效（默认 1，0 条的词必须剔除）
 * @param {boolean} [o.dropFull=true] 剔除条数等于全量的假命中
 * @returns {Promise<Record<string,string[]>>}
 */
export async function resolveSubClasses({base, classes, fetchHtml, ttl = DEFAULT_TTL, force = false, min = 1, dropFull = true, quick = true}) {
    const ids = (Array.isArray(classes) ? classes : [])
        .map((c) => String(c?.type_id ?? '')).filter(Boolean);
    const key = 'v6|' + String(base || '') + '|' + ids.join(',');
    const now = Date.now();
    const hit = cache.get(key);
    if (!force && hit && now - hit.at < ttl) return hit.subs;

    const byId = new Map((Array.isArray(classes) ? classes : []).map((c) => [String(c?.type_id ?? ''), c]));

    /** 只按主类名套硬编码词表，零网络请求 */
    const buildQuick = () => {
        const out = {};
        for (const id of ids) {
            const name = String((byId.get(id) || {}).type_name || '');
            out[id] = pickClassNames([], guessClassTable(name, 'movie'), isGuessable(name)).names;
        }
        return out;
    };

    /** 完整流程：抓页面词表 + 逐词探测校验（慢，只在后台跑） */
    const runFull = async () => {
        const subs = {};
        await Promise.all(ids.map(async (id) => {
            const cls = byId.get(id) || {};
            const name = String(cls.type_name || '');
            let pageNames = [];
            try {
                const html = await fetchHtml(`${base}/index.php/vod/show/id/${id}.html`);
                pageNames = parseSubClasses(html, id);
            } catch (e) {
                pageNames = [];
            }
            // 页面抓不到（或抓到的词很少）时，用硬编码词表兜底——但只在主类名能明确判定类型时
            const picked = pickClassNames(pageNames, guessClassTable(name, 'movie'), isGuessable(name));
            // 关键一步：探测每个词能否真的筛出内容，剔除 0 条与「等于全量」的假命中
            try {
                subs[id] = await validateClassNames(base, id, picked.names, fetchHtml, {min, dropFull});
            } catch (e) {
                subs[id] = picked.names;
            }
        }));
        if (cache.size >= MAX_CACHE) {
            const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
            if (oldest) cache.delete(oldest[0]);
        }
        cache.set(key, {at: Date.now(), subs});
        return subs;
    };

    /**
     * 首次命中缓存为空时**不再同步等完整流程**。
     *
     * 旧实现：8 个主类 × (1 次分类页 + 1 次全量基线 + 每个词 1~2 次探测)，
     * 电影 26 词 + 剧集 16 + 动漫 20 … 合计 70~120 个请求、并发只有 3，
     * 站点单页 2~4s → 木偶首屏 11s、花卷直接 60s 超时。
     *
     * 现在：先用硬编码词表秒回（上游就是这个策略，0 请求），
     * 完整校验放后台跑完再覆盖缓存，下次打开就是精修后的词表。
     */
    if (quick) {
        const quickSubs = buildQuick();
        // 占位 60s：后台失败的话 60s 后会重新触发，不会永久卡在粗词表上
        cache.set(key, {at: now - ttl + 60 * 1000, subs: quickSubs});
        if (!pending.has(key)) {
            pending.add(key);
            // 延迟 8s 再起后台任务：先让首屏 home/category 把带宽拿走，
            // 否则 70~120 个校验请求会和首屏抢连接，反而更慢
            const timer = setTimeout(() => {
                runFull()
                    .catch(() => { /* 后台失败不影响已下发的词表 */ })
                    .finally(() => pending.delete(key));
            }, 8000);
            if (typeof timer.unref === 'function') timer.unref();
        }
        return quickSubs;
    }

    return runFull();
}

/** 清缓存（域名切换 / 配置改动时调用） */
export function clearSubClassCache() {
    cache.clear();
}

/** 把页面补充的词并入标准词表（页面多出来的追加到末尾，去重） */
export function mergeClassNames(base, extra) {
    const out = [...(Array.isArray(base) ? base : [])];
    for (const n of Array.isArray(extra) ? extra : []) {
        if (n && !out.includes(n)) out.push(n);
    }
    return out;
}

/**
 * 决定某个主类最终下发哪套子分类词表。
 *
 * 优先级：**页面解析结果 > 硬编码词表 > 不下发**
 *   - 页面能解析出子类时，站点在该主类下确实有这些筛选项，页面词表最准确
 *     （虎斑「小虎斑雪」这种雅称主类靠名字猜不出是综艺，只能靠页面）；
 *   - 页面解析不到时，只在「主类名能明确判定类型」的情况下用硬编码词表兜底
 *     （电影/剧集/动漫/综艺/短剧——这些站点的页面常把筛选做成 JS 渲染，抓不到）；
 *   - 既抓不到、名字也判不出类型（如「纪录片」「少儿」「臻彩」），**不下发子分类**，
 *     因为乱塞词表会筛出 1~2 条牛头不对马嘴的结果，比没有更糟。
 *
 * @param {string[]} pageNames 页面解析出的子类
 * @param {string[]} tableNames 硬编码词表
 * @param {boolean} [guessable] 主类名能否明确判定类型
 * @returns {{names: string[], source: 'page'|'table'|'none'}}
 */
export function pickClassNames(pageNames, tableNames, guessable = true) {
    const page = (Array.isArray(pageNames) ? pageNames : []).filter(Boolean);
    if (page.length >= 3) return {names: page, source: 'page'};
    if (!guessable) return {names: page, source: page.length ? 'page' : 'none'};
    const table = (Array.isArray(tableNames) ? tableNames : []).filter(Boolean);
    if (table.length) return {names: mergeClassNames(table, page), source: 'table'};
    return {names: page, source: 'page'};
}

/**
 * 主类名能否明确判定类型（决定抓不到子类时要不要用硬编码词表兜底）。
 * 只认最明确的几类，避免把「纪录片」硬当电影。
 *
 * 注意「短剧」要放行：`guessClassTable` 有独立的 SHORT_CLASS 词表，
 * 早前把它一起排除会让多多/小班这类有「短剧」主类的站丢掉整个子分类。
 */
export function isGuessable(name) {
    const n = String(name || '');
    if (/115|臻享|直播|臻彩|4k|原盘|高码|画质/i.test(n)) return false;
    return /电影|片库|影视|高清|蓝光|^片$|剧|电视|连续|动漫|动画|番|综艺|娱乐|真人|短|纪录|记录|纪实|专题/i.test(n);
}

/**
 * 校验子类词表：并发探测每个词在该主类下能否筛出内容，剔除 0 条的。
 *
 * 为什么必须校验：部分站的分类页会把**别的频道的词表**贴过来
 * （花卷「综艺」主类页面上给的是动漫词表：情感/热血/萝莉/机战…），
 * 这些词在该频道下全是 0 条，直接下发会让用户点一个空一个。
 *
 * 为什么不能只看条数：多多/蜡笔/闪电这类站会**随机 ECONNRESET / 超时**（成功率
 * 有时只有 20~40%），单次请求失败会被误判成「这个词没内容」。所以：
 *   - 每个词最多试 `tries` 次，任一次拿到有效页就认定有效；
 *   - 全部尝试都失败（网络层错误）时**保守保留**，宁可多一个词也不要少；
 *   - 只有「请求成功但页面里确实没有详情链接」才判定为 0 条。
 *
 * @param {string} base 站点域名
 * @param {string} typeId 主类 id
 * @param {string[]} names 候选词
 * @param {(url:string)=>Promise<string>} fetchHtml
 * @param {object} [o]
 * @param {number} [o.concurrency=3] 并发数（站点普遍脆弱，压太高会被限流/断连）
 * @param {number} [o.min=1] 至少多少条才算有效（0 条的词点进去是空的，必须剔掉）
 * @param {number} [o.tries=2] 每个词最多试几次
 * @param {boolean} [o.dropFull=false] 剔除「条数等于全量」的假命中（站点忽略该筛选时会出现）
 * @returns {Promise<string[]>} 过滤后的词表（保持原顺序）
 */
export async function validateClassNames(base, typeId, names, fetchHtml, o = {}) {
    const {concurrency = 3, min = 1, tries = 2, dropFull = false} = o;
    const list = (Array.isArray(names) ? names : []).filter(Boolean);
    if (!list.length) return [];

    // 全量基线：用来识别「站点根本没应用这个筛选」的假命中
    // （多多短剧 古装/悬疑 都返回 72 = 全量，点进去等于没筛）
    // 基线抓不到（多多/蜡笔/闪电常 ECONNRESET）就不做这项剔除，见下方占比判定。
    let fullCount = -1;
    if (dropFull) {
        for (let t = 0; t < tries; t++) {
            try {
                const html = await fetchHtml(`${base}/index.php/vod/show/id/${typeId}.html`);
                fullCount = (String(html).match(/\/vod\/detail\/id\/\d+/g) || []).length;
                break;
            } catch (e) {
                await new Promise((r) => setTimeout(r, 250 * (t + 1)));
            }
        }
        if (fullCount <= 0) fullCount = -1;   // 基线不可信，禁用剔除
    }

    const results = new Array(list.length).fill(true);
    const counts = new Array(list.length).fill(-1);   // 每个词实测条数（-1 = 全部失败）
    let cursor = 0;

    const worker = async () => {
        while (cursor < list.length) {
            const i = cursor++;
            const name = list[i];
            // 与 spider 的 category 用**同一条** show 路径，保证「探测说有」=「点进去有」
            const url = `${base}/index.php/vod/show/class/${encodeURIComponent(name)}/id/${typeId}.html`;
            let gotPage = false;   // 是否至少成功拿到过一次页面
            let count = 0;
            for (let t = 0; t < tries; t++) {
                try {
                    const html = await fetchHtml(url);
                    gotPage = true;
                    count = (String(html).match(/\/vod\/detail\/id\/\d+/g) || []).length;
                    if (count >= min) break;    // 有内容就不用再试
                } catch (e) {
                    // 网络抖动：等一下再试，别立刻判死刑
                    await new Promise((r) => setTimeout(r, 250 * (t + 1)));
                }
            }
            if (!gotPage) {
                results[i] = true;              // 全部网络失败：保守保留
                counts[i] = -1;
            } else {
                results[i] = count >= min;      // 页面确实空：剔除
                counts[i] = count;
            }
        }
    };

    await Promise.all(Array.from({length: Math.min(concurrency, list.length)}, worker));

    // 「等于全量」的假命中判定。
    //
    // 坑：很多站的第一页就是**分页上限**（花卷 40、多多/木偶 72、欧歌 216），
    // 全量采样拿到的往往也是这个上限值，于是所有「首页塞满」的真实子类
    // 都会被判成「等于全量」而误删（花卷电影曾因此从 21 个掉到 5 个）。
    //
    // 所以只有当「等于全量的词」占比不高时，才认为这是筛选失效而非分页上限：
    // 真失效的词通常是少数几个（多多短剧就 2 个），占比很低；
    // 分页上限则会让大部分词都等于同一个数。
    if (dropFull && fullCount > 0) {
        const hit = counts.filter((c) => c === fullCount).length;
        const live = counts.filter((c) => c >= min).length;
        const tooMany = live > 0 && hit / live > 0.5;   // 超过一半都「等于全量」→ 是分页上限，不是失效
        if (!tooMany) {
            for (let i = 0; i < counts.length; i++) {
                if (results[i] && counts[i] === fullCount) results[i] = false;
            }
        }
    }

    return list.filter((_, i) => results[i]);
}
