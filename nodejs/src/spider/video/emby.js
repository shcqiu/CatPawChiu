/**
 * Emby 源：把 Emby 服务器上的媒体库直接当成影视源
 *
 * 拆源：配置端每台服务器对应一个独立站源（key = `emby_<服务器id>`，名字取服务器名），
 * 归到「EMBY」分类。之前是一个 `emby` 源统管所有服务器，客户端只能看到一个入口。
 *
 * vod_id 编码：`serverId|itemId`
 * 分类 type_id 编码：`serverId|libraryId|collectionType`
 *
 * 稳定性约定（客户端会把任何 5xx 直接渲染成「加载目录失败」红页）：
 * 所有路由都必须兜住异常，失败时返回 200 + 空列表 + msg，绝不把异常抛给 fastify。
 * 出错原因同时写进日志，方便在配置端「日志」里定位是 token 过期、库被删还是网络问题。
 */
import fs from 'fs';
import os from 'os';
import path from 'path';
import {getCache, embyGet, loginServer} from '../../website/emby.js';

const IMG = (host, id) => `${host}/Items/${id}/Images/Primary?maxWidth=400`;

const LOG_FILE = path.join(os.tmpdir(), 'catpaw-emby.log');
const LOG_MAX = 64 * 1024;

/** 出错留痕：控制台 + 临时文件（控制台在桌面端常常看不到，文件便于事后排查） */
export function embyLog(tag, err, extra) {
    const line = `[${new Date().toISOString()}] [emby] ${tag} ${extra ? JSON.stringify(extra) + ' ' : ''}${err?.stack || err?.message || err}\n`;
    try {
        process.stderr.write(line);
    } catch (e) {
        // ignore
    }
    // 异步写文件：同步 IO 会阻塞正在处理的播放/详情请求
    try {
        fs.promises.stat(LOG_FILE).then((st) => {
            if (st.size <= LOG_MAX) return null;
            return fs.promises.readFile(LOG_FILE, 'utf8').then((text) => {
                const tail = text.split('\n').slice(-300).join('\n');
                return fs.promises.writeFile(LOG_FILE, tail, 'utf8');
            });
        }).catch(() => {}).finally(() => {
            fs.promises.appendFile(LOG_FILE, line, 'utf8').catch(() => {});
        });
    } catch (e) {
        // 日志失败不能影响业务
    }
}

/**
 * 解析 vod_id。
 * 兼容客户端可能的几种写法，避免因为 id 形状不符直接抛「服务器不存在」：
 *   `serverId|itemId`（标准）
 *   `itemId`（丢掉服务器段时退化成本源自己的服务器）
 *   `emby_serverId|itemId` / URL 编码过的 `serverId%7CitemId`
 */
function splitId(raw, fallbackServerId) {
    let s = String(raw || '').trim();
    if (!s) return {serverId: '', itemId: ''};
    try {
        if (s.includes('%7C') || s.includes('%7c')) s = decodeURIComponent(s);
    } catch (e) {
        // 非法百分号编码按原样处理
    }
    if (/^emby_/i.test(s)) s = s.slice(5);
    const cut = s.indexOf('|');
    if (cut < 0) return {serverId: String(fallbackServerId || ''), itemId: s};
    return {serverId: s.slice(0, cut), itemId: s.slice(cut + 1)};
}

/**
 * 取服务器配置。serverId 对不上时（客户端换了 id 写法、或配置里删过又加过）
 * 退化成「只有一台服务器就用它」，而不是直接抛错变成 500。
 */
async function getServer(server, serverId, fallbackServerId) {
    const list = await getCache(server);
    const wanted = String(serverId || fallbackServerId || '');
    const cfg = list.find(s => String(s.id) === wanted);
    if (cfg) return cfg;
    if (list.length === 1) return list[0];
    const err = new Error(`Emby 服务器不存在：${wanted || '(空)'}`);
    err.embyNoServer = true;
    throw err;
}

/**
 * 取条目真正的 MediaSourceId（与 itemId 是两个不同 GUID）
 * 上游源就是靠 /Users/{uid}/Items/{id}?Fields=Path 里的 MediaSources[0].Id 拿的
 */
async function getMediaSourceId(server, cfg, itemId) {
    const item = await api(server, cfg, `/Users/${cfg.userId}/Items/${encodeURIComponent(itemId)}`, {
        Fields: 'Path,MediaSources',
    });
    const list = Array.isArray(item?.MediaSources) ? item.MediaSources : [];
    const hit = list.find(m => String(m?.Id || '').trim());
    return String(hit?.Id || '').trim();
}

/** 带 token 失效自愈的 GET */
async function api(server, cfg, reqPath, params) {
    try {
        return await embyGet(cfg.host, reqPath, cfg.token, params);
    } catch (e) {
        const code = e?.response?.status;
        if (code === 401 || code === 403) {
            const fresh = await loginServer(cfg.host, cfg.username, cfg.password);
            const list = await getCache(server);
            const idx = list.findIndex(s => s.id === cfg.id);
            if (idx >= 0) {
                list[idx] = {...list[idx], token: fresh.token, userId: fresh.userId, libraries: fresh.libraries};
                await server.db.push('/emby/servers', list);
            }
            cfg.token = fresh.token;
            cfg.userId = fresh.userId;
            return await embyGet(cfg.host, reqPath, cfg.token, params);
        }
        throw e;
    }
}

function toVod(cfg, item) {
    const isSeries = item.Type === 'Series';
    const remarks = isSeries
        ? (item.RecursiveItemCount ? `${item.RecursiveItemCount}集` : '剧集')
        : (item.Type === 'Episode' ? '单集' : '电影');
    return {
        vod_id: `${cfg.id}|${item.Id}`,
        vod_name: item.Name,
        vod_pic: item.ImageTags?.Primary ? IMG(cfg.host, item.Id) : '',
        vod_remarks: remarks,
        vod_year: String(item.ProductionYear || ''),
        vod_area: cfg.name,
        vod_content: item.Overview || '',
        // 不能给 Series 塞 cate：客户端把 cate 当成「点进去看目录」的入口，
        // 会拿 cate.id 去调 /category，而这里放的是**条目 id** 不是媒体库 id，
        // 结果服务端解析不出服务器直接 500 → 客户端「加载目录失败」红页。
        // 剧集列表由 /detail 的 vod_play_url 提供，不需要 cate。
    };
}

/**
 * 为一台 Emby 服务器生成站源
 * @param {{id:string,name:string,host:string,userId:string,token:string,libraries?:Array}} serverCfg
 */
export function createEmbySpider(serverCfg) {
    const ownId = String(serverCfg?.id || '');

    /** 统一兜底：任何异常都降级成 200 + 空数据，附 msg 供客户端/配置页提示 */
    const guard = (tag, fallback, handler) => async (req, res) => {
        try {
            return await handler(req, res);
        } catch (e) {
            embyLog(tag, e, {body: req.body, url: req.url});
            try {
                return res.send({...fallback, msg: e?.message || String(e)});
            } catch (e2) {
                // res 已经发过了，忽略
                return undefined;
            }
        }
    };

    return {
        meta: {
            key: 'emby_' + ownId,
            name: String(serverCfg?.name || 'Emby'),
            type: 3,
            searchable: true,
            // 配置中心行内删除按钮识别用（「+ 添加」→ Emby 自建源）
            deletable: true,
            deleteKind: 'emby',
        },
        api: async (fastify) => {
            fastify.post('/init', async () => ({}));

            fastify.post('/home', guard('home', {class: [], list: []}, async (req, res) => {
                // 每次请求现取配置：改了服务器名 / 媒体库后不用重启
                const cfg = await getServer(req.server, ownId).catch(() => null);
                if (!cfg) return res.send({class: [], list: []});
                const classList = [];
                const latest = [];
                for (const lib of (cfg.libraries || [])) {
                    classList.push({
                        type_id: `${cfg.id}|${lib.id}|${lib.collectionType || ''}`,
                        type_name: `${cfg.name} · ${lib.name}`,
                    });
                }
                try {
                    const data = await api(req.server, cfg, `/Users/${cfg.userId}/Items`, {
                        Recursive: true,
                        IncludeItemTypes: 'Movie,Series',
                        SortBy: 'DateCreated',
                        SortOrder: 'Descending',
                        Limit: 12,
                        Fields: 'ProductionYear,Overview,PrimaryImageAspectRatio',
                    });
                    (data?.Items || []).forEach(it => latest.push(toVod(cfg, it)));
                } catch (e) {
                    embyLog('home/list', e, {server: cfg.name});
                }
                return res.send({class: classList, list: latest.slice(0, 40)});
            }));

            fastify.post('/category', guard('category', {page: 1, pagecount: 1, limit: 0, total: 0, list: []}, async (req, res) => {
                const page = Number(req.body?.page) || 1;
                const limit = 60;
                // id 既可能是 `serverId|libId|collectionType`，也可能是客户端塞回来的裸 libId / itemId
                let [serverId, libId, collectionType] = String(req.body?.id || '').split('|');
                if (libId === undefined) {
                    libId = serverId;
                    serverId = ownId;
                }
                if (!libId) {
                    return res.send({page, pagecount: 1, limit, total: 0, list: [], msg: '缺少分类 id'});
                }
                const cfg = await getServer(req.server, serverId, ownId);
                // libId 不是已知媒体库 → 客户端把某个条目（剧集/合集）当成目录点进来了。
                // 这时按「列出该条目的子项」处理，而不是当成媒体库去查（查出来必然为空）。
                const isLibrary = (cfg.libraries || []).some(l => String(l.id) === String(libId));
                if (!isLibrary) {
                    const kids = await api(req.server, cfg, `/Users/${cfg.userId}/Items`, {
                        ParentId: libId,
                        Recursive: true,
                        IncludeItemTypes: 'Episode,Movie,Series',
                        SortBy: 'ParentIndexNumber,IndexNumber,SortName',
                        SortOrder: 'Ascending',
                        Limit: 2000,
                        Fields: 'ProductionYear,Overview,PrimaryImageAspectRatio',
                    });
                    const list = (kids?.Items || []).map(it => toVod(cfg, it));
                    return res.send({page: 1, pagecount: 1, limit: list.length, total: list.length, list});
                }
                const types = collectionType === 'tvshows' ? 'Series' : (collectionType === 'movies' ? 'Movie' : 'Movie,Series');
                const data = await api(req.server, cfg, `/Users/${cfg.userId}/Items`, {
                    ParentId: libId,
                    Recursive: true,
                    IncludeItemTypes: types,
                    SortBy: req.body?.sort === 'latest' ? 'DateCreated' : 'SortName',
                    SortOrder: req.body?.sort === 'latest' ? 'Descending' : 'Ascending',
                    StartIndex: (page - 1) * limit,
                    Limit: limit,
                    Fields: 'ProductionYear,Overview,PrimaryImageAspectRatio',
                });
                const total = Number(data?.TotalRecordCount || 0);
                return res.send({
                    page,
                    pagecount: Math.max(1, Math.ceil(total / limit)),
                    limit,
                    total,
                    list: (data?.Items || []).map(it => toVod(cfg, it)),
                });
            }));

            fastify.post('/detail', guard('detail', {list: []}, async (req, res) => {
                const {serverId, itemId} = splitId(req.body?.id, ownId);
                if (!itemId) return res.send({list: [], msg: '缺少条目 id'});
                const cfg = await getServer(req.server, serverId, ownId);

                const item = await api(req.server, cfg, `/Users/${cfg.userId}/Items/${encodeURIComponent(itemId)}`, {
                    Fields: 'Overview,ProductionYear,People,Genres,PrimaryImageAspectRatio',
                });
                if (!item?.Id) {
                    return res.send({list: [], msg: 'Emby 未返回该条目'});
                }
                const vod = toVod(cfg, item);

                if (item.Type === 'Series') {
                    // 主路径：/Shows/{id}/Episodes（带 UserId 才会带观看进度）
                    let items = [];
                    try {
                        const eps = await api(req.server, cfg, `/Shows/${encodeURIComponent(itemId)}/Episodes`, {
                            UserId: cfg.userId,
                            Fields: 'Overview',
                            Limit: 2000,
                        });
                        items = eps?.Items || [];
                    } catch (e) {
                        embyLog('detail/episodes', e, {server: cfg.name, itemId});
                    }
                    // 兜底路径：某些版本 /Shows 接口对非标准库（合集、播放列表）不可用，直接按 ParentId 查
                    if (!items.length) {
                        try {
                            const data = await api(req.server, cfg, `/Users/${cfg.userId}/Items`, {
                                ParentId: itemId,
                                Recursive: true,
                                IncludeItemTypes: 'Episode',
                                SortBy: 'ParentIndexNumber,IndexNumber,SortName',
                                SortOrder: 'Ascending',
                                Limit: 2000,
                                Fields: 'Overview',
                            });
                            items = data?.Items || [];
                        } catch (e) {
                            embyLog('detail/episodes-fallback', e, {server: cfg.name, itemId});
                        }
                    }
                    vod.vod_play_from = 'Emby';
                    vod.vod_play_url = items.map((e, i) => {
                        const no = e.IndexNumber ?? (i + 1);
                        const label = `第${no}集${e.Name && e.Name !== item.Name ? ' ' + e.Name : ''}`;
                        return `${label}$${cfg.id}|${e.Id}`;
                    }).join('#');
                    vod.vod_total = items.length;
                    if (!items.length) vod.vod_remarks = vod.vod_remarks || '暂无剧集';
                } else if (item.Type === 'Episode') {
                    // 客户端可能直接把某一集当条目打开
                    vod.vod_play_from = 'Emby';
                    vod.vod_play_url = `正片$${cfg.id}|${itemId}`;
                } else {
                    vod.vod_play_from = 'Emby';
                    vod.vod_play_url = `正片$${cfg.id}|${itemId}`;
                }

                const people = (item.People || []).map(p => p.Name).filter(Boolean).slice(0, 8);
                if (people.length) vod.vod_actor = people.join(',');
                if (item.Genres?.length) vod.vod_class = item.Genres.join(',');
                return res.send({list: [vod]});
            }));

            fastify.post('/play', guard('play', {parse: 0, url: '', header: {}}, async (req, res) => {
                const {serverId, itemId} = splitId(req.body?.id, ownId);
                // 完全对齐上游源（同一台服务器在上游里能播）：
                //   ① url 返回**字符串**，不是数组（数组会被客户端当成多条线路解析，首条 "Emby直连" 被当 URL → loading failed）
                //   ② 路径用 /emby/Videos/{id}/stream.mkv?static=true（带扩展名，服务端才按原容器直出）
                //   ③ 只要 static + api_key + MediaSourceId，不需要 PlaySessionId / DeviceId
                if (!itemId) return res.send({parse: 0, url: '', header: {}, msg: '缺少条目 id'});
                const cfg = await getServer(req.server, serverId, ownId);
                const base = String(cfg.host || '').replace(/\/+$/, '');
                const params = new URLSearchParams({static: 'true', api_key: cfg.token});
                // MediaSource.Id 是另一个 GUID，不能用 itemId 顶替（填错 → 404 Media source not found）
                const msId = await getMediaSourceId(req.server, cfg, itemId).catch(() => '');
                if (msId) params.set('MediaSourceId', msId);
                return res.send({
                    parse: 0,
                    url: `${base}/emby/Videos/${encodeURIComponent(itemId)}/stream.mkv?${params.toString()}`,
                    header: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
                    },
                });
            }));

            // 每个源只搜自己这台服务器
            fastify.post('/search', guard('search', {page: 1, pagecount: 1, list: []}, async (req, res) => {
                const wd = String(req.body?.wd || '').trim();
                if (!wd) return res.send({page: 1, pagecount: 1, list: []});
                const cfg = await getServer(req.server, ownId).catch(() => null);
                if (!cfg) return res.send({page: 1, pagecount: 1, list: []});
                const data = await api(req.server, cfg, `/Users/${cfg.userId}/Items`, {
                    SearchTerm: wd,
                    Recursive: true,
                    IncludeItemTypes: 'Movie,Series',
                    Limit: 30,
                    Fields: 'ProductionYear,Overview,PrimaryImageAspectRatio',
                });
                const out = (data?.Items || []).map(it => toVod(cfg, it));
                return res.send({page: 1, pagecount: 1, limit: out.length, total: out.length, list: out});
            }));
        },
    };
}

export default createEmbySpider;
