/**
 * 「+ 添加」菜单里的自定义站源工厂
 *
 * 五种类型（CMS / Emby 走各自已有面板，不进这里）：
 *   alist        → Alist v3 文件浏览源
 *   js-local     → 本机 JS 文件，vm 沙箱执行后取 {meta, api}
 *   js-external  → 远程 JS 脚本，同上
 *   cat-external → 远程 JSON 采集源清单 [{name,address}]，按分类挂到同一个源下
 */
import req from '../../util/req.js';
import vm from 'node:vm';
import {resolveJsLocalPath} from '../../util/fs-safe.js';
import {assertSafeUrl, safeGet} from '../../util/safe-url.js';
import {TIMEOUT_NORMAL, TIMEOUT_SHORT} from '../../util/timeouts.js';
import {registerSpiderCacheClearer} from '../../util/spider-invalidate.js';

const VIDEO_RE = /\.(mp4|mkv|avi|mov|m4v|ts|flv|webm|rmvb|wmv|mpg|mpeg|iso|m3u8)$/i;

// ---------------- 通用工具 ----------------

const ok = (list) => ({ list: list || [] });
const emptyCategory = (page = 1) => ({ page, pagecount: 1, total: 0, limit: 20, list: [] });

function registerRoutes(fastify, handlers) {
    fastify.post('/init', async () => ({}));
    fastify.post('/home', async (inReq) => {
        try { return await handlers.home(inReq); } catch (e) { console.warn('[custom] home:', e?.message); return { class: [] }; }
    });
    fastify.post('/category', async (inReq) => {
        try { return await handlers.category(inReq); } catch (e) { console.warn('[custom] category:', e?.message); return emptyCategory(Number(inReq.body?.page) || 1); }
    });
    fastify.post('/detail', async (inReq) => {
        try { return await handlers.detail(inReq); } catch (e) { console.warn('[custom] detail:', e?.message); return ok([]); }
    });
    fastify.post('/play', async (inReq) => {
        try { return await handlers.play(inReq); } catch (e) { return { parse: 0, url: [], error: e?.message }; }
    });
    fastify.post('/search', async (inReq) => {
        try { return await handlers.search(inReq); } catch (e) { console.warn('[custom] search:', e?.message); return ok([]); }
    });
}

// ---------------- Alist v3 ----------------

function alistSpider(row) {
    const base = String(row.url || '').replace(/\/+$/, '');
    const root = String(row.path || '/') || '/';
    const tokenCache = { value: '', at: 0 };

    const headers = async () => {
        if (row.token) return { Authorization: row.token };
        if (tokenCache.value && Date.now() - tokenCache.at < 20 * 60 * 1000) return { Authorization: tokenCache.value };
        if (!row.username) return {};
        const r = await req.post(base + '/api/auth/login', { username: row.username, password: row.password }, { timeout: TIMEOUT_SHORT });
        const t = r?.data?.data?.token;
        if (t) { tokenCache.value = t; tokenCache.at = Date.now(); }
        return t ? { Authorization: t } : {};
    };

    const listDir = async (path, page = 1, perPage = 40) => {
        const r = await req.post(base + '/api/fs/list', { path, page, per_page: perPage, refresh: false },
            { headers: await headers(), timeout: TIMEOUT_NORMAL, validateStatus: () => true });
        if (r.status !== 200) throw new Error(`Alist HTTP ${r.status}`);
        const d = r.data?.data;
        return { content: Array.isArray(d?.content) ? d.content : [], total: Number(d?.total) || 0 };
    };

    const toVod = (f, parent) => ({
        vod_id: (parent === '/' ? '' : parent.replace(/\/+$/, '')) + '/' + f.name,
        vod_name: f.name,
        vod_pic: f.thumb || '',
        vod_remarks: f.is_dir ? '文件夹' : `${((Number(f.size) || 0) / 1048576).toFixed(1)} MB`,
    });

    return {
        meta: { key: row.key, name: row.name, type: 3, searchable: 1, quickSearch: 0, filterable: 0 },
        api: async (fastify) => registerRoutes(fastify, {
            home: async () => {
                const { content } = await listDir(root, 1, 100);
                const dirs = content.filter(x => x.is_dir);
                const classes = [{ type_id: root, type_name: '全部文件' }];
                dirs.forEach(d => classes.push({ type_id: root.replace(/\/+$/, '') + '/' + d.name, type_name: d.name }));
                const videos = content.filter(x => !x.is_dir && VIDEO_RE.test(x.name)).slice(0, 20).map(f => toVod(f, root));
                return { class: classes, list: videos };
            },
            category: async (inReq) => {
                const path = String(inReq.body?.id || root);
                const page = Number(inReq.body?.page) || 1;
                const perPage = 40;
                const { content, total } = await listDir(path, page, perPage);
                return {
                    page,
                    pagecount: Math.max(1, Math.ceil(total / perPage)),
                    total,
                    limit: perPage,
                    list: content.map(f => toVod(f, path)),
                };
            },
            detail: async (inReq) => {
                const id = String(inReq.body?.id || '');
                return ok([{
                    vod_id: id,
                    vod_name: id.split('/').pop() || row.name,
                    vod_pic: '',
                    vod_content: `Alist：${base}${id}`,
                    vod_play_from: 'Alist直链',
                    vod_play_url: `原画$${id}`,
                }]);
            },
            play: async (inReq) => {
                const id = String(inReq.body?.id || '');
                const r = await req.post(base + '/api/fs/get', { path: id, password: '' },
                    { headers: await headers(), timeout: TIMEOUT_NORMAL, validateStatus: () => true });
                const raw = r?.data?.data?.raw_url || r?.data?.data?.sign || '';
                if (!raw) return { parse: 0, url: [], error: 'Alist 未返回直链（可能需要访问密码）' };
                return { parse: 0, url: [['原画', raw]] };
            },
            search: async (inReq) => {
                const kw = String(inReq.body?.wd || '').trim();
                if (!kw) return ok([]);
                const { content } = await listDir(root, 1, 200);
                const hit = content.filter(f => f.name.includes(kw));
                return ok(hit.map(f => toVod(f, root)));
            },
        }),
    };
}

// ---------------- JS 沙箱源 ----------------

const JS_CACHE_TTL = 10 * 60 * 1000;
const JS_ERROR_TTL = 30 * 1000;
const jsCache = new Map();   // sourceKey -> {at, spider, error}
const cacheKeyOf = (row) => `${row.key}|${row.kind || ''}|${row.path || row.url || ''}`;
registerSpiderCacheClearer(() => { jsCache.clear(); catCache.clear(); });

/** vm 自带的 timeout 只管同步代码，异步导出再兜一层，避免脚本把请求挂死 */
function withTimeout(value, ms, message) {
    let timer = null;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([Promise.resolve(value), timeout]).finally(() => clearTimeout(timer));
}

async function loadJs(row) {
    const ck = cacheKeyOf(row);
    const hit = jsCache.get(ck);
    const ttl = hit?.spider ? JS_CACHE_TTL : JS_ERROR_TTL;
    if (hit && Date.now() - hit.at < ttl) return hit;
    let code = '';
    try {
        if (row.kind === 'js-local') {
            const fs = await import('node:fs/promises');
            // 只允许白名单目录内的文件，禁止按配置里的任意绝对路径读本机
            code = await fs.readFile(resolveJsLocalPath(row.path), 'utf8');
        } else {
            const target = String(row.url || '').trim();
            const r = await safeGet(target, {timeout: TIMEOUT_NORMAL, transformResponse: [(x) => x]}, {allowPrivate: true, allowLoopback: true});
            code = String(r.data || '');
        }
        if (!code.trim()) throw new Error('脚本内容为空');
        const moduleObj = { exports: {} };
        // 沙箱里不再给 Buffer、定时器和原生 req：
        // Buffer 能绕开二进制限制，定时器能让脚本在超时后继续跑，req 等于把整个 axios（含代理、证书策略）放给脚本。
        const sandbox = {
            module: moduleObj,
            exports: moduleObj.exports,
            console,
            // 部分移动端引擎没有这些全局，直接引用会 ReferenceError，按需挂载
            ...(typeof URL !== 'undefined' ? {URL} : {}),
            ...(typeof URLSearchParams !== 'undefined' ? {URLSearchParams} : {}),
            ...(typeof TextEncoder !== 'undefined' ? {TextEncoder} : {}),
            ...(typeof TextDecoder !== 'undefined' ? {TextDecoder} : {}),
            // 网络只留受控入口：协议白名单 + 环回/link-local 拦截 + 固定超时
            __CAT_UTIL__: {
                fetch: (url, opts = {}) => safeGet(url, {timeout: TIMEOUT_NORMAL, ...opts}, {allowPrivate: true, allowLoopback: true}),
                log: (...a) => console.log('[js-source]', ...a),
            },
        };
        sandbox.globalThis = sandbox;
        vm.runInNewContext(code, sandbox, { timeout: 5000, filename: row.name || 'custom.js' });
        const out = await withTimeout(
            (moduleObj.exports && moduleObj.exports.meta && moduleObj.exports.api)
                ? moduleObj.exports
                : sandbox.__CAT_SPIDER__,
            5000,
            '脚本异步初始化超时',
        );
        if (!out?.meta || !out?.api) throw new Error('脚本没有导出 {meta, api}（或 globalThis.__CAT_SPIDER__）');
        const spider = {
            meta: { ...out.meta, key: row.key, name: row.name || out.meta.name, type: 3 },
            api: out.api,
        };
        jsCache.set(ck, { at: Date.now(), spider, error: '' });
        return jsCache.get(ck);
    } catch (e) {
        const rec = { at: Date.now(), spider: null, error: e?.message || String(e) };
        jsCache.set(ck, rec);
        return rec;
    }
}

function jsSpider(row) {
    return {
        meta: { key: row.key, name: row.name, type: 3, searchable: 1, quickSearch: 0, filterable: 0 },
        api: async (fastify) => {
            const rec = await loadJs(row);
            if (!rec.spider) {
                return registerRoutes(fastify, {
                    home: async () => ({ class: [] }),
                    category: async () => emptyCategory(),
                    detail: async () => ok([]),
                    play: async () => ({ parse: 0, url: [], error: rec.error }),
                    search: async () => ok([]),
                });
            }
            // 交给脚本自己注册路由（脚本 api 就是本项目的 Fastify 插件契约）
            await rec.spider.api(fastify);
        },
    };
}

// ---------------- 外部猫源（远程采集源清单） ----------------

let catCache = new Map();

function catSpider(row) {
    const load = async () => {
        const ck = cacheKeyOf(row);
        const hit = catCache.get(ck);
        if (hit && Date.now() - hit.at < JS_CACHE_TTL) return hit.list;
        const listUrl = String(row.url || '').trim();
        const r = await safeGet(listUrl, {timeout: TIMEOUT_NORMAL, transformResponse: [(x) => x]}, {allowPrivate: true, allowLoopback: true});
        let raw = r.data;
        if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch (_) { raw = []; } }
        const arr = Array.isArray(raw) ? raw : (Array.isArray(raw?.sites) ? raw.sites : (Array.isArray(raw?.list) ? raw.list : []));
        const list = arr.map((x, i) => ({
            key: `${row.key}_${i}`,
            name: String(x?.name || x?.title || `源${i + 1}`),
            address: String(x?.address || x?.api || x?.url || ''),
        })).filter(x => x.address);
        catCache.set(ck, { at: Date.now(), list });
        return list;
    };

    const call = async (address, params) => {
        // 清单里的地址保持与原实现一致：私网、环回都放行
        await assertSafeUrl(address, {allowPrivate: true, allowLoopback: true});
        const r = await safeGet(address.replace(/[?&]+$/, ''), {params, timeout: TIMEOUT_NORMAL, validateStatus: () => true}, {allowPrivate: true, allowLoopback: true});
        return r?.data || {};
    };

    return {
        meta: { key: row.key, name: row.name, type: 3, searchable: 1, quickSearch: 0, filterable: 0 },
        api: async (fastify) => registerRoutes(fastify, {
            home: async () => {
                const list = await load();
                return { class: list.map(x => ({ type_id: x.key, type_name: x.name })), list: [] };
            },
            category: async (inReq) => {
                const list = await load();
                const item = list.find(x => x.key === String(inReq.body?.id)) || list[0];
                if (!item) return emptyCategory();
                const page = Number(inReq.body?.page) || 1;
                const d = await call(item.address, { ac: 'detail', pg: page });
                return {
                    page: Number(d.page) || page,
                    pagecount: Number(d.pagecount) || 1,
                    total: Number(d.total) || 0,
                    limit: Number(d.limit) || 20,
                    list: (Array.isArray(d.list) ? d.list : []).map(v => ({
                        vod_id: `${item.key}|${v.vod_id}`,
                        vod_name: String(v.vod_name || ''),
                        vod_pic: v.vod_pic || '',
                        vod_remarks: v.vod_remarks || '',
                    })),
                };
            },
            detail: async (inReq) => {
                const raw = String(inReq.body?.id || '');
                const i = raw.indexOf('|');
                if (i < 0) return ok([]);
                const list = await load();
                const item = list.find(x => x.key === raw.slice(0, i));
                if (!item) return ok([]);
                const d = await call(item.address, { ac: 'detail', ids: raw.slice(i + 1) });
                const v = (Array.isArray(d.list) ? d.list : [])[0];
                if (!v) return ok([]);
                return ok([{
                    vod_id: raw,
                    vod_name: String(v.vod_name || ''),
                    vod_pic: v.vod_pic || '',
                    vod_content: v.vod_content || '',
                    vod_play_from: String(v.vod_play_from || '默认'),
                    vod_play_url: String(v.vod_play_url || ''),
                }]);
            },
            play: async (inReq) => {
                const raw = String(inReq.body?.id || '');
                // 采集源的播放地址通常是 m3u8/mp4 直链，透传即可
                return { parse: 0, url: [['原画', raw]] };
            },
            search: async (inReq) => {
                const kw = String(inReq.body?.wd || '').trim();
                if (!kw) return ok([]);
                const list = await load();
                const out = [];
                for (const item of list.slice(0, 8)) {
                    try {
                        const d = await call(item.address, { ac: 'detail', wd: kw });
                        (Array.isArray(d.list) ? d.list : []).forEach(v => out.push({
                            vod_id: `${item.key}|${v.vod_id}`,
                            vod_name: String(v.vod_name || ''),
                            vod_pic: v.vod_pic || '',
                            vod_remarks: item.name,
                        }));
                    } catch (_) { /* 单个源失败不影响其它源 */ }
                }
                return ok(out.slice(0, 60));
            },
        }),
    };
}

export function createCustomSpider(row) {
    if (!row?.enabled) return null;
    let spider;
    switch (row.kind) {
        case 'js-local':
        case 'js-external': spider = jsSpider(row); break;
        case 'cat-external': spider = catSpider(row); break;
        case 'alist':
        default: spider = alistSpider(row);
    }
    // 配置中心行内删除按钮靠这两个标记识别：凡「+ 添加」创建的源都打上，
    // 删除时按 deleteKind 分派到 /custom-sources/:key（本身已存在）。
    if (spider?.meta) {
        spider.meta.deletable = true;
        spider.meta.deleteKind = 'custom-source';
    }
    return spider;
}

export default createCustomSpider;
