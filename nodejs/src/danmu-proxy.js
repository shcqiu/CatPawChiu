// /danmu-proxy 路由与弹幕源挑选/缓存逻辑（自 router.js 机械抽出，行为不变）。
// 与 danmu-status.js 的 lastDanmu 共享同一对象；结果/空结果缓存为模块级单例。
import {getCache as getDanmuSetting} from "./website/danmu.js";
import {lastDanmu} from "./danmu-status.js";
import httpReq from "./util/req.js";
import {extractTitle, findEpisodeNumber, findSeasonNumber} from './util/danmu-utils.js';
import {transformDanmu} from './util/danmu-transform.js';
import {TIMEOUT_NORMAL, TIMEOUT_SHORT} from './util/timeouts.js';

/**
 * 处理结果缓存：热门剧一集弹幕 4 万条、原始 xml 4MB，
 * 每次播放都重新拉取 + 解析会把起播拖慢，同一集 10 分钟内直接复用。
 * 规则变化会改变签名，缓存自然失效。
 */
const DANMU_RESULT_TTL = 10 * 60 * 1000;
const DANMU_RESULT_MAX = 20;
const danmuResultCache = new Map();

/**
 * /danmu-proxy 的总时间预算。
 *
 * 客户端播放器是**同步等**这个响应的，而原实现没有任何总时限：
 *   搜索阶段最坏 TIMEOUT_SHORT(12s) × 全部源，
 *   候选阶段最多 4 个候选各 TIMEOUT_NORMAL(15s) 串行，
 *   加起来最坏 72s —— 播放器转圈一分钟，用户以为卡死。
 * 这里给一个硬预算，到点就把已经拿到的结果交回去（没有就返回空 xml）。
 */
const DANMU_BUDGET = 10000;

/**
 * 「确实没有弹幕」的短缓存。
 *
 * 原实现只缓存 count > 0 的结果，理由是「空结果下次还允许重试」。
 * 但没弹幕的剧集占大多数，等于每次播放都要重新搜一遍（十几秒）才返回空 xml。
 * 用一张独立的小表记空结果，5 分钟内不再重复搜；不占用 danmuResultCache
 * （那张表存的是几 MB 的正文，容量只有 20）。
 */
const DANMU_EMPTY_TTL = 5 * 60 * 1000;
const DANMU_EMPTY_MAX = 200;
const danmuEmptyCache = new Map();
const danmuEmptyHit = (key) => {
    const until = danmuEmptyCache.get(key);
    if (!until) return false;
    if (until <= Date.now()) { danmuEmptyCache.delete(key); return false; }
    return true;
};
const danmuEmptyMark = (key) => {
    while (danmuEmptyCache.size >= DANMU_EMPTY_MAX) {
        danmuEmptyCache.delete(danmuEmptyCache.keys().next().value);
    }
    danmuEmptyCache.set(key, Date.now() + DANMU_EMPTY_TTL);
};
const danmuRuleSignature = (setting) => [
    setting.danmuLimit, setting.groupMinute, setting.blockedWords,
    setting.convertColor, setting.convertTopBottomToScroll,
    setting.colorPool, setting.gradientChance, setting.gradientColors,
    setting.danmuOffset, setting.danmuOutputFormat, setting.likeSwitch,
    (Array.isArray(setting.urls) ? setting.urls : []).map(u => `${u?.address || ''}:${u?.enabled === false ? 0 : 1}`).join(','),
].join('|');

/** 剧名归一：去掉标注（年份）/【电影】等尾巴后比较 */
const bareAnimeTitle = (title) => String(title || '').split('(')[0].split('（')[0].trim();

/** 判断某个搜索结果是否是「电影」条目（没有分集概念） */
const isMovieAnime = (anime) => {
    if (!anime) return false;
    const type = String(anime.type || '');
    const title = String(anime.animeTitle || '');
    return type === '电影' || title.includes('【电影】');
};

/** 电影条目里挑「正片」，退化为第一个不是预告/花絮的分集 */
const pickMovieEpisode = (anime) => {
    const episodes = Array.isArray(anime?.episodes) ? anime.episodes : [];
    if (!episodes.length) return null;
    return episodes.find(item => /正片/.test(String(item.episodeTitle || '')))
        || episodes.find(item => !/预告|花絮|彩蛋|特辑|片段|MV/i.test(String(item.episodeTitle || '')))
        || episodes[0];
};

/**
 * 从弹幕源里挑出「这部剧这一集」对应的分集。
 *
 * 与原来的「取 animes[0] + episodes.find(集号) || episodes[0]」相比：
 *   1. 剧名要精确对上（去掉 (2024) 这类尾巴），否则宁可换下一个源；
 *   2. 集号必须严格等于当前播放的集，匹配不上时只有电影才退化取正片；
 *   3. 支持 preferAnimeId —— 用户在弹幕搜索页手动选过哪部剧，下次优先用它。
 * 多个源并发，第一个成功的结果直接用。
 */
const pickDanmuSource = ({name, episodeNumber, preferAnimeId, movie, urls, deadline, httpClient = httpReq}) => {
    const wantedTitle = bareAnimeTitle(name);
    const wantedEpisode = String(episodeNumber ?? '').trim();
    const movieMode = String(movie || '') === '1';

    return new Promise(resolve => {
        let finished = false;
        let pending = urls.length;
        if (!pending) return resolve(null);

        // 到点强制收工：宁可少一个源，也不能把播放器吊在这里
        let timer = null;
        const done = (value) => {
            if (finished) return;
            finished = true;
            if (timer) clearTimeout(timer);
            resolve(value);
        };
        if (deadline) {
            const left = Number(deadline) - Date.now();
            timer = setTimeout(() => done(null), Math.max(0, left));
            if (typeof timer.unref === 'function') timer.unref();
        }

        for (const item of urls) {
            // 内置源自带 loopback：服务端取自己的弹幕走 127.0.0.1，
            // 免得防火墙/多网卡时「自己连不上自己」；对外地址仍用 address
            const address = String(item.loopback || item.address || '').replace(/\/+$/, '');
            const sourceName = item.name || (() => {
                try {
                    return new URL(address).hostname;
                } catch (e) {
                    return address;
                }
            })();

            httpClient.get(`${address}/api/v2/search/episodes`, {
                params: {anime: name},
                // 不超过总预算：到点 done(null) 已经返回了，请求再挂着只是白占 socket
                timeout: deadline
                    ? Math.max(1000, Math.min(TIMEOUT_SHORT, Number(deadline) - Date.now()))
                    : TIMEOUT_SHORT,
            })
                .then(res => {
                    const animes = Array.isArray(res.data?.animes) ? res.data.animes : [];
                    if (!animes.length) return;

                    const candidates = [];
                    const seen = new Set();
                    const collect = (anime, episode) => {
                        if (!anime || !episode) return;
                        let url;
                        if (typeof episode.url === 'string' && /^https?:/i.test(episode.url)) {
                            url = `${address}/api/v2/comment?url=${encodeURIComponent(episode.url)}&format=xml`;
                        } else if (episode.episodeId !== undefined && episode.episodeId !== null) {
                            url = `${address}/api/v2/comment/${episode.episodeId}?format=xml`;
                        } else {
                            return;
                        }
                        if (seen.has(url)) return;
                        seen.add(url);
                        candidates.push({
                            url,
                            animeTitle: anime.animeTitle || '',
                            episodeTitle: episode.episodeTitle || '',
                            sourceName,
                        });
                    };

                    if (movieMode) {
                        const movies = animes.filter(isMovieAnime);
                        const exact = movies.find(a => bareAnimeTitle(a.animeTitle) === wantedTitle);
                        const prefix = movies.slice()
                            .sort((a, b) => String(a.animeTitle || '').length - String(b.animeTitle || '').length)
                            .find(a => String(a.animeTitle || '').startsWith(wantedTitle));
                        [exact, prefix, ...movies].forEach(a => collect(a, pickMovieEpisode(a)));
                    } else {
                        const withEpisodes = animes.filter(a => Array.isArray(a.episodes));
                        const episodeHit = (a) => a.episodes.find(e => String(findEpisodeNumber(e.episodeTitle)) === wantedEpisode);
                        // 1) 用户手动指定过 animeId，且这部剧里确实有当前集
                        if (preferAnimeId) {
                            const preferred = animes.find(a => String(a.animeId) === String(preferAnimeId));
                            collect(preferred, episodeHit(preferred));
                        }
                        // 2) 剧名精确 + 有当前集
                        withEpisodes
                            .filter(a => bareAnimeTitle(a.animeTitle) === wantedTitle)
                            .forEach(a => collect(a, episodeHit(a)));
                        // 3) 只要当前集对得上
                        withEpisodes.forEach(a => collect(a, episodeHit(a)));
                        // 4) 电影条目：取正片
                        withEpisodes.filter(isMovieAnime).forEach(a => collect(a, pickMovieEpisode(a)));
                    }

                    if (!candidates.length) return;
                    done(candidates.slice(0, 4));
                })
                .catch(e => {
                    console.error('danmu search failed:', address, e?.message || e);
                })
                .finally(() => {
                    pending -= 1;
                    if (pending === 0) done(null);
                });
        }
    });
};

/** 组装弹幕后处理上下文（剧名 / 季 / 集 / 来源 / 时长） */
const buildDanmuCtx = ({vodName, episodeNumber, episodeTitle, source, videoDuration}) => ({
    title: extractTitle(vodName || ''),
    fullTitle: String(vodName || ''),
    season: findSeasonNumber(String(vodName || '')) || findSeasonNumber(String(episodeTitle || '')) || null,
    episode: Number(findEpisodeNumber(episodeNumber ?? episodeTitle) ?? episodeNumber) || null,
    episodeTitle: episodeTitle || '',
    source: source || '',
    videoDuration: Number(videoDuration) || 0,
});

export function registerDanmuProxy(fastify, deps = {}) {
    const getSetting = deps.getSetting || getDanmuSetting;
    const httpClient = deps.httpClient || httpReq;
    fastify.get('/danmu-proxy', async (request, reply) => {
        const EMPTY_DANMU = '<?xml version="1.0" encoding="UTF-8"?><i/>'
        const xmlHeaders = () => reply.header('Content-Type', 'application/xml')
        try {
            const {name, episodeNumber, preferAnimeId, movie, url: exactUrl} = request.query
            if (name || episodeNumber) {
                lastDanmu.at = Date.now()
                lastDanmu.name = name || ''
                lastDanmu.episodeNumber = episodeNumber || ''
                lastDanmu.matched = ''
                lastDanmu.count = 0
                lastDanmu.error = ''
                globalThis.lastDanmuProxyName = name || ''
            }
            const danmuSetting = await getSetting(request.server)
            const danmuUrls = (Array.isArray(danmuSetting?.urls) ? danmuSetting.urls : [])
                .filter(item => item && item.address && item.enabled !== false)
            // 没配弹幕源时必须直接返回空 xml：否则客户端会一直挂着
            if (!danmuUrls.length) {
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            const cacheKey = [
                name || '', episodeNumber || '', preferAnimeId || '', movie || '', exactUrl || '',
                danmuRuleSignature(danmuSetting),
            ].join('¦')
            const cached = danmuResultCache.get(cacheKey)
            if (cached && cached.expires > Date.now()) {
                lastDanmu.sourceName = cached.sourceName
                lastDanmu.matched = cached.matched
                lastDanmu.count = cached.count
                reply.header('Content-Type', cached.format === 'json' ? 'application/json' : 'application/xml')
                return reply.send(cached.text)
            }
            // 5 分钟内已经确认过「这部剧这一集没有弹幕」，别再搜一遍白等十几秒
            if (danmuEmptyHit(cacheKey)) {
                lastDanmu.matched = ''
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            // 整条链路共用一个截止时间：搜索 + 候选抓取都算在里面
            // 精确直连（红果等站源自带 player URL）不经过搜索，且客户端起播时同步等弹幕，
            // 给更紧的 3s 硬预算：超时立即降级空 XML，绝不拖垮起播导致 loading failed。
            const deadline = Date.now() + (exactUrl ? 3000 : DANMU_BUDGET)
            // 精确直连：站源自己给出可定位弹幕的 URL 时（如红果 player 链接），
            // 直接走内置弹幕服务的 /api/v2/comment?url=...，绕开「按剧名搜索」链路
            // （红果短剧在 douban/360/renren/hanjutv 里搜不到，且红果 source 的 search 已失效）。
            let candidates = []
            if (exactUrl && /^https?:\/\//i.test(exactUrl)) {
                const builtin = danmuUrls.find((item) => item.builtin) || danmuUrls[0]
                const base = String(builtin?.loopback || builtin?.address || '').replace(/\/+$/, '')
                candidates = [{
                    url: `${base}/api/v2/comment?url=${encodeURIComponent(exactUrl)}&format=xml`,
                    animeTitle: name || '',
                    episodeTitle: `第${episodeNumber || 1}集`,
                    sourceName: 'hongguo',
                }]
            } else {
                candidates = await pickDanmuSource({
                    name,
                    episodeNumber,
                    preferAnimeId,
                    movie,
                    urls: danmuUrls,
                    deadline,
                    httpClient,
                })
            }
            if (!candidates || !candidates.length) {
                // 静默跳过：首页/搜索直达等没有剧集映射的场景不应反复弹 toast
                lastDanmu.matched = ''
                danmuEmptyMark(cacheKey)
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            // 逐个候选试：有的条目存在但一条弹幕都没有，这种情况换下一个
            let result = null
            let used = null
            for (const candidate of candidates) {
                const left = deadline - Date.now()
                // 预算已经用光就别再开新请求了；剩多少时间就只给多少超时，
                // 否则最后一个候选能跑到 15s，总耗时直接顶穿预算
                if (left <= 500) break
                try {
                    const response = await httpClient.get(candidate.url, {
                        responseType: 'text',
                        timeout: Math.min(TIMEOUT_NORMAL, left),
                    })
                    let raw = response.data
                    if (typeof raw !== 'string') continue
                    // 部分源会带不可见控制字符，播放器解析会报错
                    raw = raw.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
                    const ctx = buildDanmuCtx({
                        vodName: name,
                        episodeNumber,
                        episodeTitle: candidate.episodeTitle,
                        source: candidate.sourceName,
                    })
                    const current = transformDanmu(raw, danmuSetting, ctx)
                    if (current.count > 0) {
                        result = current
                        used = candidate
                        break
                    }
                    // 全都为空时，至少留一个空结果给客户端
                    if (!result) {
                        result = current
                        used = candidate
                    }
                } catch (e) {
                    console.error('danmu fetch failed:', candidate.url, e?.message || e)
                }
            }

            if (!result || !used) {
                danmuEmptyMark(cacheKey)
                xmlHeaders()
                return reply.send(EMPTY_DANMU)
            }

            lastDanmu.sourceName = used.sourceName
            lastDanmu.matched = `${used.animeTitle} · ${used.episodeTitle}`
            lastDanmu.count = result.count

            if (result.count > 0) {
                if (danmuResultCache.size >= DANMU_RESULT_MAX) {
                    danmuResultCache.delete(danmuResultCache.keys().next().value)
                }
                danmuResultCache.set(cacheKey, {
                    text: result.text,
                    format: result.format,
                    count: result.count,
                    sourceName: used.sourceName,
                    matched: lastDanmu.matched,
                    expires: Date.now() + DANMU_RESULT_TTL,
                })
            } else {
                // 有候选条目但一条弹幕都没有：同样记进空结果表，别每次播放都重试
                danmuEmptyMark(cacheKey)
            }
            reply.header('Content-Type', result.format === 'json' ? 'application/json' : 'application/xml')
            return reply.send(result.text)
        } catch (e) {
            console.error('Danmu proxy error:', e)
            lastDanmu.error = e?.message || String(e)
            // 弹幕是旁路能力：出错也只降级成「没有弹幕」，不能给播放器一个 500
            // （客户端按 xml 解析，500 + JSON 会让它把整条播放链路判成失败）
            xmlHeaders()
            return reply.send(EMPTY_DANMU)
        }
    });
}
