

// tgsou 已重写为自主抓取版：直接抓 t.me/s/<频道>?q= 解析网盘，不再依赖已失效的第三方搜索服务

// 以下两个需在配置端填地址后才有内容，空配置时各接口返回空列表、不影响其它源
// kunyu77 已于 2026-12-05 移除：上游搜索接口降级为固定推荐位（换域名亦然），服务端下线
// 观影：账号密码登录型资源索引站（PoW 验证 + 登录态，配置在 /gying/*）

// 直播：斗鱼 / 虎牙（详情与播放走第三方中转 + AES，弹幕票据直下客户端）

import {getCache, getGroupOrder, getHideSensitive} from "./website/sites.js";
import {getAnimePref} from "./website/danmu.js";
// 内置弹幕服务（移植 huangxd-/danmu_api）：/danmaku、/api/v2/*、/bili-danmu 都由这里挂上
import {registerDanmuService, withBuiltinDanmuUrls} from "./danmu/service.js";
import {registerDanmuStatus, resetLastDanmu} from "./danmu-status.js";
import {registerDanmuProxy} from "./danmu-proxy.js";
import {biliDanmuHandler} from "./danmu/bili.js";
import {registerKyHot} from "./ky-hot.js";
import {SITE_GROUP_SUFFIX, danmuInfo, pruneDanmu, spiderKeyOf, danmuExcluded, danmuInjectBase} from "./danmu-inject.js";
import {extractTitle, findSeasonNumber, findEpisodeNumber} from './util/danmu-utils.js';
// 弹幕自动推送：跨设备可用的对外地址 + 主服务端口（danmu-proxy 挂在主服务上）

import {getServiceConfig} from './danmu/config.js';

import {clearJsDirCache} from "./util/js-dir-sources.js";

// 从上游包补进来的两个源：爱看（m3u8 直连）+ 觅盘（网盘搜索）

// 盘搜已按上游源 pansou 协议重写，替换 runtime 里的旧 merged_by_type 实现

// 好片严选：2026-12-05 按需求恢复（内置 6 频道 + 子类/地区/年份/排序筛选）

// 万盘：IP 站聚合搜索（一个接口完成首页/搜索/目录/真实地址）

// 热播（rebo）从上游包移植，2026-12-05 实测有效

// 短剧|好看（baoduanju）从上游包移植百度好看官方 API，2026-12-05 实测有效

// 短剧：禁果 / 黄豆 / 橙果，从「聚合影视库」页面实现移植（禁果全链路实测可用）
// 野果（yeguo）已于 2026-12-13 按需求移除（上游 yeguodj.com 长期不稳定）

// JJ搜：站点 2026-12-05 改版，runtime 旧接口已挂，按 wpso.jjsou.com/api/search 重写

// girigiri：站点 2026-12-05 改版为 SPA，按 m3u8.girigirilove.com/api.php/Vod/get_list 重写

// 红果短剧：上游 runtime 里那版签名已失效（播放回 HTTP 200 空体），改用上游新版整段移植

// 听友FM：有声小说 / 评书（上游是 MV-Next T4 插件，已按本项目 spider 契约重写）

// 蜻蜓FM / 喜马拉雅 / 小唐短剧：从 TVBox Python 插件按本项目 spider 契约重写

// 悦听吧 / 易听书网：有声书站源，从 TVBox Python 插件按本项目 spider 契约重写

import {groupOf} from './website/source-groups.js';
import {buildVideoSiteList} from './util/site-list.js';
import {recordVodShape} from './util/vod-shape.js';
import {configureP3, getP3Config, getSpiderHealth, getSpiderHealthSnapshot, preheatSpiderHealth} from './util/spider-health.js';
// 上游风格站源的插件包装：只保留 .server 语义与 detail/play 归一，不引入上游 runtime

// 潇洒包移植的 4K 源（pomo_pan / tiantian_4k / yidong_4k；mino / fourkmp 已移除）

// 牛二包 4K 网盘源（七味/片库/剧透；快映4K、多多4K 已移除）

// 网盘型站源（原盘·4K 等）要调宿主解析能力
import {detail as panDetail, play as panPlay, proxy as panProxy, getPanInfos, normalizeDetailVodLinks} from './util/pan.js';

// AppV7 系（2026-12-13 从「豆儿」包移植）：粉猪 / 蒙太奇 走同一套引导 + AES/RSA 协议

// 秒播系（2026-12-13 从「牛二」包移植）：悦悦 / 波波 / 枫叶 / 下饭（文采已移除）

// 本地DB：把 <NODE_PATH>/dudb 下的 SQLite 文件当视频库（从 Lmentor 包移植）

// 上游包移植（2026-12-07）：按 src/spider/video 契约重写，不引上游 runtime

// 上游包移植（2026-12-08）：短剧|小猫，App 私有协议（签名 + qm-params）

import {getSpiders, getSpiderCacheAt, dynamicRoutes, collectHandlers, spiderPrefix, getDanmuSettingCached, resetSpiderCaches} from "./spider-registry.js";




/**
 * 重置模块级缓存。宿主 stop() 后再 start() 会新建 fastify 实例与 JsonDB，
 * 但模块级缓存仍指向旧实例，必须在每次 start 时清掉。
 */
export const resetRouterCaches = () => {
    resetSpiderCaches();
    danmuInfo.clear();
    resetLastDanmu();
    clearJsDirCache();
};

/**
 * A function to initialize the router.
 *
 * @param {Object} fastify - The Fastify instance
 * @return {Promise<void>} - A Promise that resolves when the router is initialized
 */
export default async function router(fastify, {db, config: serverConfig}) {
    // 内置弹幕服务先挂：站源构建再慢、再有源挂掉，也不影响弹幕能力
    await registerDanmuService(fastify, fastify);
    // 根路径网页端入口：直接打开 http://<host>:<port>/ 给出猫源网页端导航，
    // 不再返回 404；默认短暂后进入配置中心，并列出弹幕搜索网页端等直达入口。
    fastify.get('/', async (request, reply) => {
        const page = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<title>猫源网页端</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
    font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;
    background:linear-gradient(145deg,#f5f7fa,#e8edf5);color:#1f2937;padding:24px}
  .card{width:100%;max-width:440px;background:#fff;border-radius:18px;padding:32px 28px;
    box-shadow:0 12px 40px rgba(31,41,55,.10);text-align:center}
  .logo{width:56px;height:56px;line-height:56px;margin:0 auto 14px;border-radius:16px;
    font-size:28px;font-weight:700;color:#fff;background:linear-gradient(135deg,#2563eb,#3b82f6);
    box-shadow:0 6px 18px rgba(37,99,235,.28)}
  h1{font-size:22px;margin:0 0 6px;font-weight:700}
  .sub{font-size:13px;color:#6b7280;margin:0 0 24px}
  .btn{display:block;width:100%;padding:14px 18px;margin:10px 0;border-radius:12px;
    text-decoration:none;font-size:15px;font-weight:600;transition:transform .15s}
  .btn:hover{transform:translateY(-1px)}
  .btn.primary{background:linear-gradient(135deg,#2563eb,#3b82f6);color:#fff;
    box-shadow:0 6px 18px rgba(37,99,235,.28)}
  .btn.secondary{background:#f3f4f6;color:#1f2937}
  .btn small{display:block;font-weight:400;font-size:12px;opacity:.8;margin-top:3px}
  .tip{font-size:12px;color:#9ca3af;margin-top:18px}
  @media (prefers-color-scheme:dark){
    body{background:linear-gradient(145deg,#111827,#1f2937);color:#e5e7eb}
    .card{background:#1f2937;box-shadow:0 12px 40px rgba(0,0,0,.35)}
    .btn.secondary{background:#374151;color:#e5e7eb}
    .sub{color:#9ca3af}
  }
</style>
</head>
<body>
  <div class="card">
    <div class="logo">猫</div>
    <h1>猫源网页端</h1>
    <p class="sub" id="hint">正在进入配置中心…</p>
    <a class="btn primary" href="/website/" id="goConfig">猫源配置中心<small>站源 / 网盘 / 弹幕 / 账号设置</small></a>
    <a class="btn secondary" href="/website/danmu/fe">弹幕搜索网页端<small>按剧名查找并预览弹幕</small></a>
    <p class="tip">点任意入口即停止自动跳转</p>
  </div>
<script>
  var timer=setTimeout(function(){location.replace('/website/')},1800);
  document.addEventListener('click',function(){clearTimeout(timer)},true);
</script>
</body>
</html>`;
        return reply.type('text/html; charset=utf-8').send(page);
    });
    // P3：默认观察模式；DB 里保存过配置时以 DB 为准，自动模式仍需显式打开。
    try {
        configureP3(await db.getObjectDefault('/p3', {}));
    } catch (e) {
        console.warn('[p3] 读取配置失败，沿用观察模式:', e?.message || e);
    }
    // register all spider router
    const spiders = await getSpiders({db, config: serverConfig});
    // 「原盘·4K」类网盘站源调宿主解析：把 util/pan 的 detail/play 暴露成 fastify.pan
    if (!fastify.hasDecorator('pan')) {
        fastify.decorate('pan', {
            // 潇洒包契约：pan.detail(片名, [分享链接], opts) → {vod_play_from, vod_play_url, notes}
            async detail(_name, links, opts) {
                const list = (Array.isArray(links) ? links : [links]).filter(Boolean);
                if (!list.length) return {vod_play_from: '', vod_play_url: '', notes: []};
                try {
                    const out = await panDetail(list, {server: opts?.server || fastify});
                    return {vod_play_from: out?.froms || '', vod_play_url: out?.urls || '', vod_links: out?.links || [], notes: []};
                } catch (e) {
                    return {vod_play_from: '', vod_play_url: '', notes: [String(e?.message || e)]};
                }
            },
            // 夸克/UC 等网盘直链与转码线路都要走本地分段代理：站源侧注册 /proxy 后转到这里
            async proxy(req, reply) {
                return panProxy(req, reply);
            },
            // 潇洒包契约：pan.play(播放串) → {parse, url, header}；本项目 play 要 {flag, id}
            async play(id, req) {
                const raw = String(id || '');
                if (!raw) return {parse: 0, url: ''};
                const cut = raw.indexOf('$');
                const head = cut > 0 ? raw.slice(0, cut) : '';
                const rest = cut > 0 ? raw.slice(cut + 1) : raw;
                const flag = head || (getPanInfos().find((p) => p.validator?.(rest))?.key ?? '');
                try {
                    const out = await panPlay({body: {flag, id: rest}, server: req?.server || fastify}, {});
                    return out && typeof out === 'object' ? out : {parse: 0, url: ''};
                } catch (e) {
                    return {parse: 0, url: ''};
                }
            },
        });
    }
    /**
     * 站源错误兜底。
     *
     * 客户端把任何 5xx 直接渲染成「加载目录失败 / 播放失败」红页（DioException bad response），
     * 用户完全看不到是哪一步错了。而站源里抛错的原因往往是可预期的：
     * token 过期、站点改版、条目被删、某个上游 502……这些都不该以 500 的形式怼到脸上。
     *
     * 这里按动作返回**结构完整的空结果**，客户端会显示「暂无内容」而不是报错页，
     * 具体原因写进日志（控制台 + 客户端日志里都能看到）。
     */
    const EMPTY_BY_ACTION = {
        init: {},
        home: {class: [], filters: {}, list: []},
        category: {page: 1, pagecount: 1, limit: 0, total: 0, list: []},
        detail: {list: []},
        play: {parse: 0, url: '', header: {}},
        search: {page: 1, pagecount: 1, limit: 0, total: 0, list: []},
    };
    const actionOf = (req) => String(
        (req.params && req.params.action) || String(req.url || '').split('?')[0].replace(/\/+$/, '').split('/').pop() || ''
    );
    const attachSpiderErrorHandler = (f) => {
        f.setErrorHandler((err, req, reply) => {
            const action = actionOf(req);
            const empty = EMPTY_BY_ACTION[action];
            console.error(`[spider] ${req.method} ${req.url} 处理失败（${action || '未知动作'}）:`, err?.stack || err?.message || err);
            // 未知动作不猜结构，保持 500 让问题暴露出来
            if (!empty) return reply.code(500).send({message: err?.message || 'internal error'});
            const msg = String(err?.message || err || '').slice(0, 200);
            return reply.code(200).send({...empty, msg});
        });
    };

    spiders.forEach((spider) => {
        const path = spiderPrefix + '/' + spider.meta.key + '/' + spider.meta.type;
        // 包一层作用域，只为挂 errorHandler；路由方法/路径/顺序都不变
        fastify.register(async (f) => {
            attachSpiderErrorHandler(f);
            await spider.api(f);
        }, { prefix: path });
        spider.check?.(fastify)
        if (process.env.CATPAW_VERBOSE === '1') console.log('Register spider: ' + path);
    });
    // P3 自动模式可选预热：只预热影视源首页，不阻塞启动；观察模式不会执行。
    const p3Now = getP3Config();
    if (p3Now.auto && p3Now.preheat) {
        const keys = spiders
            .filter((s) => Number(s?.meta?.type) === 3)
            .map((s) => String(s.meta.key || ''))
            .filter(Boolean);
        setImmediate(() => {
            preheatSpiderHealth(keys, {server: fastify}, {concurrency: 2})
                .then((r) => console.log(`[p3] 首页预热完成：${r.total} 个影视源`))
                .catch((e) => console.warn('[p3] 首页预热失败:', e?.message || e));
        });
    }
    // 兜底：配置端后加的源没有静态路由，按 key 现取现调
    fastify.register(async (f) => {
        attachSpiderErrorHandler(f);
        const handleDynamic = async (req, reply) => {
            const {key, type, action} = req.params;
            const ctx = {db, config: serverConfig};
            const all = await getSpiders(ctx);
            const spider = all.find(s => s.meta.key === key && String(s.meta.type) === String(type));
            if (!spider) return reply.code(404).send({message: `站源不存在：${key}`});
            const routeKey = `${key}/${type}`;
            let rec = dynamicRoutes.get(routeKey);
            if (!rec || rec.at !== getSpiderCacheAt()) {
                try {
                    rec = {at: getSpiderCacheAt(), handlers: await collectHandlers(spider)};
                    dynamicRoutes.set(routeKey, rec);
                } catch (e) {
                    // 站源加载失败同样降级成空结果：客户端看到「无内容」比看到红页好
                    console.error(`[spider] 站源加载失败 ${key}:`, e?.stack || e?.message || e);
                    const empty = EMPTY_BY_ACTION[action];
                    if (!empty) return reply.code(500).send({message: `站源加载失败：${e?.message || e}`});
                    return reply.code(200).send({...empty, msg: `站源加载失败：${e?.message || e}`});
                }
            }
            const method = String(req.method || 'POST').toUpperCase();
            const handler = rec.handlers.get(`${method} ${action}`) || rec.handlers.get(`POST ${action}`);
            if (!handler) return reply.code(404).send({message: `接口不存在：${action}`});
            return handler(req, reply);
        };
        f.post('/:key/:type/:action', handleDynamic);
        f.get('/:key/:type/:action', handleDynamic);
    }, {prefix: spiderPrefix});
    /**
     * @api {get} /check 检查
     */
    fastify.register(
        /**
         *
         * @param {import('fastify').FastifyInstance} fastify
         */
        async (fastify) => {
            fastify.get(
                '/check',
                /**
                 * check api alive or not
                 * @param {import('fastify').FastifyRequest} _request
                 * @param {import('fastify').FastifyReply} reply
                 */
                async function (_request, reply) {
                    reply.send({ run: !fastify.stop });
                }
            );
            const buildConfig = async () => {
                const config = {
                    video: {
                        sites: [],
                    },
                    read: {
                        sites: [],
                    },
                    comic: {
                        sites: [],
                    },
                    music: {
                        sites: [],
                    },
                    pan: {
                        sites: [],
                    },
                    color: fastify.config.color || [],
                };
                const allSpiders = await getSpiders({db, config: serverConfig});
                // 配置中心保存的站源名、分类和总顺序（/sites/list）
                let savedSites = [];
                try {
                    savedSites = await getCache({db, config: serverConfig});
                } catch (e) {
                    // 读不到自定义配置不影响默认名和默认排序下发
                    console.error('[router] 读取站源自定义配置失败，按默认名与默认排序下发:', e?.message || e);
                }
                const customNames = {};
                const customGroups = {};
                for (const s of savedSites) {
                    if (!s?.key) continue;
                    if (s.customName) customNames[s.key] = s.customName;
                    if (s.group) customGroups[s.key] = s.group;
                }
                allSpiders.forEach((spider) => {
                    const meta = Object.assign({}, spider.meta);
                    // 最近一次真实请求的运行健康信息；配置中心用它显示「上次正常/异常 + 耗时」
                    const health = getSpiderHealth(String(spider.meta?.key || ''));
                    if (health) meta.health = health;
                    // 分类优先级：用户在配置端拖拽划分的 > source-groups.js 里的默认归类
                    meta.defaultGroup = groupOf(meta.key);
                    meta.group = customGroups['nodejs_' + meta.key] || customGroups[meta.key] || meta.defaultGroup;
                    // 客户端「选择视频源」只认 name，分类要拼进名字里（与上游源一致的 `名称 [分类]`）：
                    // 客户端会提取方括号里的词做成筛选标签。这里先剥掉可能残留的旧后缀，保证幂等
                    const defaultName = String(meta.name || '').replace(SITE_GROUP_SUFFIX, '').trim();
                    // 用户自定义名优先；同样剥掉结尾的旧分类后缀，再统一按当前分类重拼
                    const custom = String(
                        customNames['nodejs_' + meta.key] || customNames[meta.key] || ''
                    ).replace(SITE_GROUP_SUFFIX, '').trim();
                    meta.name = (custom || defaultName) + ' [' + meta.group + ']';
                    // 默认名单独下发一份，配置端「恢复默认名称」要用
                    meta.defaultName = defaultName;
                    meta.api = spiderPrefix + '/' + meta.key + '/' + meta.type;
                    meta.key = 'nodejs_' + meta.key;
                    const stype = spider.meta.type;
                    if (stype < 10) {
                        config.video.sites.push(meta);
                    } else if (stype >= 10 && stype < 20) {
                        config.read.sites.push(meta);
                    } else if (stype >= 20 && stype < 30) {
                        config.comic.sites.push(meta);
                    } else if (stype >= 30 && stype < 40) {
                        config.music.sites.push(meta);
                    } else if (stype >= 40 && stype < 50) {
                        config.pan.sites.push(meta);
                    }
                });
                // 用户在配置中心自定义的「分类标签顺序」；客户端 /config 的顺序也跟着变
                const groupOrder = await getGroupOrder({db, config: serverConfig});
                // 保存顺序 / 新源追加 / 分类重排都收敛到 site-list.js：
                // full-config 不下发 enable 过滤，但顺序与 /config 完全一致。
                config.video.sites = buildVideoSiteList(config.video.sites, savedSites, {respectEnable: false, groupOrder});
                // 弹幕源跟着下发：内置那条的地址要按实际监听端口/网卡改写，
                // 配置端与播放器看到的必须一致（index.config.js 里的静态地址只是兜底）
                if (fastify.config && fastify.config.danmu) {
                    config.danmu = withBuiltinDanmuUrls(fastify.config.danmu, fastify)
                }
                return {config, savedSites, groupOrder}
            }
            const getConfig = async () => (await buildConfig()).config
            // 站源健康快照：配置中心可单独刷新，不必重新拉全量配置
            fastify.get('/site-health', async () => getSpiderHealthSnapshot())
            fastify.get(
                '/config',
                /**
                 * get catopen format config
                 * @param {import('fastify').FastifyRequest} _request
                 * @param {import('fastify').FastifyReply} reply
                 */
                async function (_request, reply) {
                    const {config, savedSites, groupOrder} = await buildConfig()
                    // 同一套逻辑，只是按保存列表里的 enable 过滤（停用的源不下发客户端）；
                    // hideSensitive 由配置中心「陌上尘」按钮控制，同步隐藏「十八」分类（不改 enable）。
                    const hideSensitive = await getHideSensitive(_request.server)
                    config.video.sites = buildVideoSiteList(config.video.sites, savedSites, {respectEnable: true, hideSensitive, groupOrder})
                    // 用跨设备可达的对外地址，而不是写死 127.0.0.1（电视盒/手机上 127 指向设备自身）
                    const svcCfg = await getServiceConfig(_request.server).catch(() => ({}));
                    config.video.danmuSearchUrl = `${danmuInjectBase({service: svcCfg}, _request.server)}/website/danmu/fe`

                    reply.send(config);
                }
            );
            fastify.get('/full-config', getConfig)
        }
    );

    registerKyHot(fastify)

    registerDanmuStatus(fastify)

    // B 站弹幕直取：B 站源播放时由播放器带 url 过来
    fastify.get('/bili-danmu', biliDanmuHandler)

    registerDanmuProxy(fastify)

    // 注册统一的钩子
    fastify.addHook('onSend', async (request, reply, payload) => {
        // 只有 detail / play 需要弹幕注入，其它路由直接放行：
        // 原实现每个响应都会读一次弹幕配置并尝试 JSON.parse，属于无谓开销
        const url = String(request.url || '')
        if (!url.endsWith('/detail') && !url.endsWith('/play')) return payload
        // 路由里用 res.send() 没 return 时，fastify 会以 undefined payload 再走一遍钩子，
        // 这里必须放行，否则 JSON.parse(undefined) 会抛错并让进程崩在 writeHead
        if (typeof payload !== 'string') return payload
        // 一次解析贯穿 vod_links 规范化、形状巡检与弹幕注入，避免同一段 JSON 解析多遍
        let parsed = null;
        try { parsed = JSON.parse(payload) } catch (_) { /* 非 JSON / 空壳降级响应 */ }
        // Arcane 原生盘检兜底：原生详情页从 vod_links 读取原始网盘分享链接做有效性检测，
        // 不会用 vod_play_url 里的内部播放 token。这里只补/规范化 vod_links，绝不改播放线路字段。
        // 注意：必须合并进这唯一的 onSend 钩子，不能再另加一个 async onSend 钩子——
        // 否则多一跳 microtask 会让「async 路由里裸 reply.send() 未 return」的接口（如 /check、/config）
        // 在响应结束前先被 Fastify wrapThenable 再 send 一次，进程直接崩在 ERR_HTTP_HEADERS_SENT。
        if (url.split('?')[0].endsWith('/detail') && parsed && Array.isArray(parsed.list)) {
            try {
                if (normalizeDetailVodLinks(parsed)) payload = JSON.stringify(parsed)
            } catch (_) { /* vod_links 规范化失败不影响原响应 */ }
        }
        // detail 形状巡检：只记录异常，绝不改写响应。
        // 站源形态差异很大（网盘 token / 自定义协议 / 空壳降级都合法），
        // 一旦在这里动 payload，很容易把本来能播的源改成不能播。
        if (url.endsWith('/detail') && parsed) {
            try {
                recordVodShape(actionOf(request), parsed)
            } catch (_) { /* 非 JSON 或空壳降级响应不记录 */ }
        }
        try {
            // 这里做弹幕自动推送
            const danmuSetting = await getDanmuSettingCached(request.server)
            if (danmuSetting?.autoPush) {
                // 直播等站点不注入「剧集弹幕」：直播没有分集概念，拿直播间名去匹配剧集只会空跑一轮搜索。
                // excludeSites 同时支持中文分组名、英文别名和裸 key（见 danmuExcluded）。
                const bareKey = spiderKeyOf(request)
                const siteGroup = groupOf(bareKey)
                const excluded = danmuExcluded(bareKey, siteGroup, danmuSetting?.excludeSites)
                if (excluded && process.env.CATPAW_VERBOSE === '1') {
                    console.log(`[danmu] 站点 ${bareKey}[${siteGroup}] 在 excludeSites 内，跳过自动推送`)
                }

                if (url.endsWith('/detail')) {
                    // 调用detail接口时先把剧集信息存下来（被排除的站点不必建映射）
                    if (excluded || !parsed) return payload
                    const data = parsed
                    const vodInfo = data?.list?.[0]
                    if (!vodInfo?.vod_play_from || !vodInfo?.vod_play_url) return payload
                    pruneDanmu()
                    const lines = vodInfo.vod_play_from.split('$$$') || []
                    vodInfo.vod_play_url.split('$$$').filter(Boolean).forEach((vods, lineIndex) => {
                        // 兜底：播放列表项可能是「集名$播放ID」，也可能是纯 URL（无 $）。
                        // 纯 URL 时 split('$') 拿不到 id，改用整段做 id，保证 /play 时能命中映射。
                        const firstHalf = String(vods).split('#')[0]
                        vods.split('#').forEach((vod) => {
                            const pieces = String(vod).split('$')
                            const name = pieces.length > 1 ? pieces[0] : ''
                            const id = pieces.length > 1 ? pieces.slice(1).join('$') : firstHalf
                            if (!id) return
                            danmuInfo.set(`${lines[lineIndex]}_${id}`, {
                                name: extractTitle(vodInfo.vod_name),
                                fullTitle: vodInfo.vod_name,
                                season: findSeasonNumber(vodInfo.vod_name),
                                episodeNumber: findEpisodeNumber(name || vod) ?? '',
                                // 红果短剧用「剧集ID + 视频ID」直取弹幕，需记住 seriesId（vod_id）
                                ...(bareKey === 'hongguo' && String(vodInfo.vod_id || '').match(/^\d+$/)
                                    ? {seriesId: String(vodInfo.vod_id)} : {}),
                                at: Date.now(),
                            });
                        })
                    })
                }
                if (url.endsWith('/play')) {
                    if (excluded || !parsed) return payload
                    const data = parsed
                    if ((data.url || data.url?.length || data.urls?.length) && !data?.extra?.danmaku) {
                        const reqBody = request.body || {};
                        const key = `${reqBody.flag}_${reqBody.id}`
                        let episodeInfo = danmuInfo.get(key)
                        if (!episodeInfo && process.env.CATPAW_VERBOSE === '1') {
                            // 失配诊断：detail 建档与 play 查询的 key 必须字符串一致
                            console.log(`[danmu] 映射未命中 key=${key}（站点 ${bareKey}）`)
                        }
                        if (episodeInfo && !episodeInfo?.name) {
                            const playInfo = await messageToDart({
                                action: 'getPlayInfo',
                            })
                            if (playInfo) {
                                console.log('playInfo', playInfo)
                                episodeInfo.name = playInfo?.title
                            }
                        }
                        if (episodeInfo) {
                            if (!data.extra) {
                                data.extra = {}
                            }
                            const params = new URLSearchParams()
                            params.set('name', episodeInfo.name || episodeInfo.fullTitle || '')
                            params.set('episodeNumber', String(episodeInfo.episodeNumber ?? ''))
                            // 红果：用「剧集ID + 视频ID」拼官方 player 链接，让 /danmu-proxy 直取红果弹幕，
                            // 避免按剧名在 douban/360 等源里搜索（短剧名根本搜不到）
                            const playId = String(reqBody.id || '')
                            if (bareKey === 'hongguo' && episodeInfo.seriesId && /^\d{10,}$/.test(playId)) {
                                params.set('url', `https://hongguoduanju.com/player/${episodeInfo.seriesId}/${playId}`)
                            }
                            // 没有集号说明是电影：让匹配端允许退化取「正片」
                            if (episodeInfo.episodeNumber === '' || episodeInfo.episodeNumber === null) {
                                params.set('movie', '1')
                            }
                            // 用户在弹幕搜索页手动选过条目的话，下次优先用同一个
                            try {
                                const pref = await getAnimePref(request.server, episodeInfo.name)
                                if (pref?.animeId) params.set('preferAnimeId', pref.animeId)
                            } catch (e) {
                                // 读不到偏好不影响注入
                                console.error('[danmu] 读取剧集偏好失败，按无偏好注入:', e?.message || e);
                            }
                            // 用跨设备可达的对外地址，而不是写死 127.0.0.1（播放器在电视盒/手机上时 127 指向设备自身）
                            data.extra.danmaku = `${danmuInjectBase(danmuSetting, request.server)}/danmu-proxy?${params.toString()}`
                            return JSON.stringify(data)
                        } else {
                            // 找不到映射就静默跳过：原实现每次播放都弹「没有匹配的弹幕」，
                            // 首页热门/搜索直达等没走过 detail 的场景会被反复打扰
                            console.log('[danmu] 无剧集映射，跳过自动注入:', key)
                        }
                    }
                }
            }
        } catch (err) {
            console.error(err)
        }
        return payload
    })
}
