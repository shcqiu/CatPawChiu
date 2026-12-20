/**
 * 站源运行健康统计 + 统一 /test 兜底 + P3 观察/自动模式。
 *
 * 观察模式（默认）：
 *   - 每次真实请求记录耗时、成功/失败、EWMA、失败连击；
 *   - 计算 0-100 健康分和等级，供配置中心排序、体检面板展示；
 *   - 不自动禁用、不自动切源。
 *
 * 自动模式（默认关闭，可用 CATPAW_P3_AUTO=1 或 /website/p3/config 打开）：
 *   - 低分源在首页请求上临时隔离，按 probeIntervalMs 低频探活；
 *   - 可选首页缓存/预热，减少首屏等待。
 *
 * 全程不吞异常：原站源报错仍交给 router 的站源错误兜底处理，这里只做观测与可开关的快速降级。
 */
const HEALTH_MAX = 200;
const HISTORY_MAX = 12;
const health = new Map();
const testHandlers = new Map();
const homeHandlers = new Map();

const DEFAULT_P3 = {
    auto: process.env.CATPAW_P3_AUTO === '1',
    cacheHome: process.env.CATPAW_P3_CACHE === '1',
    preheat: process.env.CATPAW_P3_PREHEAT === '1',
    isolateScore: 25,
    isolateAfter: 3,
    probeIntervalMs: 120000,
    homeTtlMs: 60000,
    homeStaleMs: 600000,
    // 并发别开高：这些源的 /home 内部还要并发探测多个域名，
    // 4 个体检 worker 同时跑会把连接和上游配额一起打满，本来 1s 的源能拖到 12s+。
    testConcurrency: 3,
    // 20s 覆盖「进程刚重启、域名记忆还没建立」的首次冷探测（实测 wogg/qiwu 冷启动 30~42s，
    // 但那是极端值；20s 能放过绝大多数正常源，又不至于让体检界面卡太久）。
    testTimeoutMs: 20000,
};
let p3Config = {...DEFAULT_P3};

const bool = (v) => v === true || v === 1 || v === '1' || v === 'true';
const int = (v, fallback) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const text = (v, max = 200) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

export function configureP3(patch = {}) {
    if (!patch || typeof patch !== 'object') return {...p3Config};
    const next = {...p3Config};
    if (Object.prototype.hasOwnProperty.call(patch, 'auto')) next.auto = bool(patch.auto);
    if (Object.prototype.hasOwnProperty.call(patch, 'cacheHome')) next.cacheHome = bool(patch.cacheHome);
    if (Object.prototype.hasOwnProperty.call(patch, 'preheat')) next.preheat = bool(patch.preheat);
    if (Object.prototype.hasOwnProperty.call(patch, 'isolateScore')) next.isolateScore = clamp(int(patch.isolateScore, next.isolateScore), 0, 100);
    if (Object.prototype.hasOwnProperty.call(patch, 'isolateAfter')) next.isolateAfter = clamp(int(patch.isolateAfter, next.isolateAfter), 1, 20);
    if (Object.prototype.hasOwnProperty.call(patch, 'probeIntervalMs')) next.probeIntervalMs = clamp(int(patch.probeIntervalMs, next.probeIntervalMs), 10000, 3600000);
    if (Object.prototype.hasOwnProperty.call(patch, 'homeTtlMs')) next.homeTtlMs = clamp(int(patch.homeTtlMs, next.homeTtlMs), 5000, 3600000);
    if (Object.prototype.hasOwnProperty.call(patch, 'homeStaleMs')) next.homeStaleMs = clamp(int(patch.homeStaleMs, next.homeStaleMs), next.homeTtlMs, 86400000);
    if (Object.prototype.hasOwnProperty.call(patch, 'testConcurrency')) next.testConcurrency = clamp(int(patch.testConcurrency, next.testConcurrency), 1, 12);
    if (Object.prototype.hasOwnProperty.call(patch, 'testTimeoutMs')) next.testTimeoutMs = clamp(int(patch.testTimeoutMs, next.testTimeoutMs), 3000, 60000);
    p3Config = next;
    return {...p3Config};
}

export function getP3Config() {
    return {...p3Config};
}

function shapeOf(result) {
    const list = Array.isArray(result?.list) ? result.list
        : Array.isArray(result?.data?.list) ? result.data.list
            : Array.isArray(result?.results) ? result.results
                : Array.isArray(result?.items) ? result.items : [];
    const cls = Array.isArray(result?.class) ? result.class : [];
    return {count: list.length, cls: cls.length};
}

/**
 * 把站源 /test 的返回值归一成 {ok, ms, count, cls, message}。
 *
 * 有些源（dyxs2 系列、wogg、kunyu77、push 等）的 /test 是上游留下的**调试接口**：
 * 它把 init/home/category/detail/play 的原始返回一层层塞进对象里，压根没有 ok 字段。
 * 旧代码直接 `Boolean(out.ok)` 判定，于是这些源永远显示「体检失败」——
 * 实际它们 home 拿得到分类，是好的（木偶走兜底 /home 探活，所以只有它显示正常）。
 *
 * 这里按「有 ok 就用 ok，没有就看 home 的形状」兼容，原始嵌套结构不回传：
 * 里面可能带着播放直链，既没必要也太大。
 */
function normalizeTestOut(out, ms) {
    if (!out || typeof out !== 'object') {
        return {ok: false, ms, message: '测试接口没有返回结果'};
    }
    if (typeof out.ok === 'boolean') {
        return {...out, ms: out.ms ?? ms};
    }
    if (out.err) return {ok: false, ms, message: text(out.err)};
    const home = out.home;
    if (home && typeof home === 'object') {
        const shape = shapeOf(home);
        const failed = home.msg || home.error;
        const ok = !failed && (shape.count > 0 || shape.cls > 0);
        return {
            ok,
            ms,
            count: shape.count,
            cls: shape.cls,
            ...(ok ? {} : {message: text(failed) || '首页没有解析出分类或列表'}),
        };
    }
    return {ok: false, ms, message: '测试接口未返回 ok 字段'};
}

function scoreOf(cur, now = Date.now()) {
    const total = (cur.success || 0) + (cur.failure || 0);
    if (!total) return {score: null, level: 'unknown', successRate: null, latencyScore: null};
    const successRate = cur.success / total;
    const ewma = cur.ewmaMs || cur.avgMs || 0;
    // 冷启动（第一次请求）通常包含域名探测 + TLS 握手，耗时动辄 30s 以上，
    // 完全不能代表稳态速度。之前直接拿它算延迟分，一次冷启动就把源打成 slow，
    // 配置中心满屏「55分 slow」其实源本身没问题。冷启动给中性分。
    const cold = total <= 1;
    const latencyScore = cold ? 50
        : ewma <= 2000 ? 100
            // 2s 内满分，之后每多 100ms 扣 1 分，下限 20：慢要能被识别，但不能一次异常就归零
            : Math.max(20, Math.round(100 - (ewma - 2000) / 100));
    const streakPenalty = Math.min(45, (cur.failStreak || 0) * 10);
    const staleMin = Math.max(0, (now - (cur.lastAt || now)) / 60000);
    const stalePenalty = Math.min(15, Math.floor(staleMin / 10) * 3);
    let score = Math.round(successRate * 100 * 0.55 + latencyScore * 0.45 - streakPenalty - stalePenalty);
    score = clamp(score, 0, 100);
    let level = 'healthy';
    if (successRate < 0.5 || (cur.failStreak || 0) >= 3 || score < 40) level = 'down';
    else if (score < 65 || (!cold && ewma > 8000)) level = 'slow';
    else if (score < 80) level = 'fair';
    return {
        score,
        level,
        successRate: Math.round(successRate * 100),
        latencyScore,
        ewmaMs: Math.round(ewma),
    };
}

function decorate(cur) {
    return {...cur, history: [...(cur.history || [])], ...scoreOf(cur)};
}

function record(key, action, ok, ms, err, result) {
    if (!key || action === 'init') return;
    const now = Date.now();
    const cur = health.get(key) || {
        success: 0, failure: 0, totalMs: 0,
        ewmaMs: null, failStreak: 0, successStreak: 0,
        lastOk: null, lastMs: null, lastAt: 0, lastAction: '', lastErr: '',
        lastCount: 0, lastCls: 0, isolated: false, isolatedAt: 0, probeAt: 0,
        history: [],
    };
    const shape = ok ? shapeOf(result) : {count: 0, cls: 0};
    cur.totalMs += ms;
    if (ok) {
        cur.success += 1;
        cur.successStreak += 1;
        cur.failStreak = 0;
        cur.isolated = false;
        cur.ewmaMs = cur.ewmaMs == null ? ms : Math.round(cur.ewmaMs * 0.7 + ms * 0.3);
    } else {
        cur.failure += 1;
        cur.failStreak += 1;
        cur.successStreak = 0;
    }
    cur.lastOk = ok;
    cur.lastMs = ms;
    cur.lastAt = now;
    cur.lastAction = action;
    cur.lastErr = ok ? '' : text(err);
    if (shape.count || shape.cls) {
        cur.lastCount = shape.count;
        cur.lastCls = shape.cls;
    }
    cur.avgMs = Math.round(cur.totalMs / Math.max(1, cur.success + cur.failure));
    cur.score = scoreOf(cur, now).score;
    cur.level = scoreOf(cur, now).level;
    cur.history.unshift({at: now, action, ok, ms, err: cur.lastErr});
    if (cur.history.length > HISTORY_MAX) cur.history.length = HISTORY_MAX;
    health.set(key, cur);
    if (health.size > HEALTH_MAX) {
        const oldest = [...health.entries()].sort((a, b) => (a[1]?.lastAt || 0) - (b[1]?.lastAt || 0))[0];
        if (oldest) health.delete(oldest[0]);
    }
}

export function getSpiderHealth(key) {
    const h = health.get(String(key || ''));
    return h ? decorate(h) : null;
}

export function getSpiderHealthSnapshot() {
    const out = {};
    for (const [key, h] of health) out[key] = decorate(h);
    return {at: Date.now(), config: getP3Config(), sites: out};
}

function normalizeRouteArgs(method, args) {
    const list = [...args];
    let handler = typeof list[list.length - 1] === 'function' ? list.pop() : null;
    if (!handler) {
        const idx = list.findIndex((x) => typeof x === 'function');
        if (idx >= 0) handler = list.splice(idx, 1)[0];
    }
    const path = String(list[0] || '');
    const opts = list[1];
    return {method: String(method || 'POST').toUpperCase(), path, opts, handler};
}

function goodHome(result) {
    if (!result || typeof result !== 'object' || result.msg || result.error) return false;
    const shape = shapeOf(result);
    return shape.count > 0 || shape.cls > 0;
}

function shouldIsolate(key) {
    if (!p3Config.auto) return false;
    const h = health.get(key);
    if (!h) return false;
    const now = Date.now();
    const low = (h.failStreak || 0) >= p3Config.isolateAfter
        || (h.score != null && h.score < p3Config.isolateScore);
    if (!low) {
        h.isolated = false;
        return false;
    }
    if (!h.isolated) {
        h.isolated = true;
        h.isolatedAt = now;
        h.probeAt = now;
        return true;
    }
    if (now - (h.probeAt || 0) >= p3Config.probeIntervalMs) {
        h.probeAt = now;
        return false;
    }
    return true;
}

function makeReply() {
    let reply;
    reply = new Proxy({}, {get: () => () => reply});
    return reply;
}

function fakeRequest(req, key, server) {
    return {
        body: {},
        params: {action: 'test'},
        query: {},
        headers: {},
        url: '/test',
        // 用站源插件实例（带 prefix）而不是根实例：
        // dyxs2 / wogg 这类源的 /test 内部靠 inReq.server.prefix + inject() 回调自己的接口，
        // 给根实例的话 prefix 是空串，inject 会打到 /init 而不是 /spider/xxx/3/init，全部 404。
        server: server || req?.server || null,
        // 体检/预热只关心「这个源现在能不能用」，让支持轻量的源跳过 category/detail/search，
        // 否则像多多那样 init+home+分类+详情+搜索跑一遍要 12s，正好卡在默认超时线上。
        light: true,
        key,
    };
}

export async function runAllSpiderTests(keys, req, opts = {}) {
    const list = (Array.isArray(keys) && keys.length ? keys : [...testHandlers.keys()])
        .map((k) => String(k || '').replace(/^nodejs_/, ''))
        .filter(Boolean);
    const unique = [...new Set(list)];
    const concurrency = clamp(int(opts.concurrency, p3Config.testConcurrency), 1, 12);
    const timeoutMs = clamp(int(opts.timeoutMs, p3Config.testTimeoutMs), 3000, 60000);
    const results = {};
    let cursor = 0;
    const worker = async () => {
        while (cursor < unique.length) {
            const key = unique[cursor++];
            const entry = testHandlers.get(key);
            const handler = typeof entry === 'function' ? entry : entry?.handler;
            if (!handler) {
                results[key] = {ok: false, ms: 0, message: '该源没有测试接口'};
                continue;
            }
            const plugin = typeof entry === 'function' ? null : entry?.server;
            const t0 = Date.now();
            let timer;
            try {
                const out = await Promise.race([
                    handler(fakeRequest(req, key, plugin), makeReply()),
                    new Promise((_, reject) => {
                        timer = setTimeout(() => reject(new Error('体检超时')), timeoutMs);
                    }),
                ]);
                results[key] = normalizeTestOut(out, Date.now() - t0);
            } catch (e) {
                results[key] = {ok: false, ms: Date.now() - t0, message: text(e?.message || e)};
            } finally {
                if (timer) clearTimeout(timer);
            }
        }
    };
    await Promise.all(Array.from({length: Math.min(concurrency, unique.length)}, worker));
    return {at: Date.now(), config: getP3Config(), total: unique.length, results};
}

export async function preheatSpiderHealth(keys, req, opts = {}) {
    if (!p3Config.auto || !p3Config.preheat) return {skipped: true, reason: 'auto/preheat 未开启'};
    const list = (Array.isArray(keys) && keys.length ? keys : [...homeHandlers.keys()])
        .map((k) => String(k || '').replace(/^nodejs_/, ''))
        .filter(Boolean);
    const concurrency = clamp(int(opts.concurrency, 2), 1, 6);
    const results = {};
    let cursor = 0;
    const worker = async () => {
        while (cursor < list.length) {
            const key = list[cursor++];
            const handler = homeHandlers.get(key);
            if (!handler) continue;
            try {
                const out = await handler(fakeRequest(req, key), makeReply());
                results[key] = {ok: goodHome(out), ms: 0};
            } catch (e) {
                results[key] = {ok: false, message: text(e?.message || e)};
            }
        }
    };
    await Promise.all(Array.from({length: Math.min(concurrency, list.length)}, worker));
    return {at: Date.now(), total: list.length, results};
}

/**
 * 给一个 spider.api 包一层健康观测。
 * 原 api 保持不变；只拦截路由注册，并补一个 /test。
 */
export function createSpiderHealthApi(key, originalApi, meta = {}) {
    const spiderKey = String(key || 'unknown');
    const isVideo = Number(meta?.type) === 3;
    return async function healthApi(fastify) {
        if (typeof originalApi !== 'function') return {};
        const target = fastify;
        const handlers = new Map();
        const homeCache = {value: null, at: 0, refreshing: false};
        let hasTest = false;
        let proxy;

        const wrap = (route, handler) => {
            const action = route.path.replace(/^\//, '') || 'unknown';
            if (action === 'test') hasTest = true;
            const wrapped = async (req, reply) => {
                if (action === 'home' && isVideo && p3Config.auto) {
                    if (p3Config.cacheHome && homeCache.value && Date.now() - homeCache.at < p3Config.homeTtlMs) {
                        return homeCache.value;
                    }
                    if (p3Config.cacheHome && homeCache.value && Date.now() - homeCache.at < p3Config.homeStaleMs) {
                        if (!homeCache.refreshing) {
                            homeCache.refreshing = true;
                            Promise.resolve()
                                .then(() => handler.call(target, req, reply))
                                .then((v) => {
                                    if (goodHome(v)) {
                                        homeCache.value = v;
                                        homeCache.at = Date.now();
                                    }
                                })
                                .catch(() => {})
                                .finally(() => { homeCache.refreshing = false; });
                        }
                        return homeCache.value;
                    }
                    if (shouldIsolate(spiderKey)) {
                        if (homeCache.value) return homeCache.value;
                        return {class: [], filters: {}, list: [], msg: '源健康分过低，已临时跳过请求'};
                    }
                }
                const t0 = Date.now();
                let ok = true;
                let err = '';
                let out;
                try {
                    out = await handler.call(target, req, reply);
                    return out;
                } catch (e) {
                    ok = false;
                    err = e?.message || String(e);
                    throw e;
                } finally {
                    const ms = Date.now() - t0;
                    if (action === 'test' && out && typeof out === 'object' && out.ms == null) out.ms = ms;
                    record(spiderKey, action, ok, ms, err, out);
                    if (action === 'home' && isVideo && ok && p3Config.auto && p3Config.cacheHome && goodHome(out)) {
                        homeCache.value = out;
                        homeCache.at = Date.now();
                    }
                }
            };
            handlers.set(`${route.method} ${route.path}`, wrapped);
            return wrapped;
        };

        const register = (method, args) => {
            const route = normalizeRouteArgs(method, args);
            if (!route.handler) return undefined;
            const wrapped = wrap(route, route.handler);
            const nativeArgs = route.opts === undefined ? [route.path, wrapped] : [route.path, route.opts, wrapped];
            const native = Reflect.get(target, method, target);
            const ret = Reflect.apply(native, target, nativeArgs);
            return ret === target ? proxy : ret;
        };

        proxy = new Proxy(target, {
            get(t, prop) {
                const m = String(prop || '').toLowerCase();
                if (['post', 'get', 'put', 'delete'].includes(m)) {
                    return (...args) => register(m, args);
                }
                const value = Reflect.get(t, prop, t);
                return typeof value === 'function' ? value.bind(t) : value;
            },
        });

        await originalApi(proxy);

        const home = handlers.get('POST /home') || handlers.get('GET /home');
        if (home) homeHandlers.set(spiderKey, home);

        // 没写 /test 的源统一兜底：用 /home 探活，最多 10 秒，不让测试按钮卡死。
        if (!hasTest) {
            const test = async (_req, reply) => {
                if (!home) return {ok: false, message: '该源没有 /test 或 /home，无法探活', ms: 0};
                const t0 = Date.now();
                let timer;
                try {
                    // 注意不能只写 {..._req}：fastify 的 request.server 是不可枚举的原型属性，
                    // 展开后就没了，站源里 req.server.db 会直接抛 "Cannot read properties of undefined"。
                    const innerReq = {
                        ..._req,
                        server: _req?.server,
                        params: {...(_req?.params || {}), action: 'home'},
                    };
                    const result = await Promise.race([
                        home(innerReq, reply),
                        new Promise((_, reject) => {
                            timer = setTimeout(() => reject(new Error('探活超时')), 20000);
                        }),
                    ]);
                    const shape = shapeOf(result);
                    const failed = result?.msg || result?.error;
                    return {
                        ok: !failed,
                        ms: Date.now() - t0,
                        count: shape.count,
                        cls: shape.cls,
                        ...(failed ? {message: text(failed)} : {}),
                    };
                } catch (e) {
                    return {ok: false, ms: Date.now() - t0, message: text(e?.message || e)};
                } finally {
                    if (timer) clearTimeout(timer);
                }
            };
            register('post', ['/test', test]);
            register('get', ['/test', test]);
        }
        const test = handlers.get('POST /test') || handlers.get('GET /test');
        if (test) testHandlers.set(spiderKey, {handler: test, server: fastify});
        return {};
    };
}
