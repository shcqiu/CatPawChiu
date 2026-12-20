/**
 * 上游源网盘资源站的配置中心
 * （盘链 2026-12-19 移除：登录需图片验证码；123臻藏阁、鸭社 2026-12-19 移除）
 *
 *   jying       聚影      www.jying.top       账号密码（JWT）
 *
 * 统一 DB：/pan-sites/{key} = {urls, cookie, username, password, agg}
 * 验证：优先用 Cookie 探测源有效性，无需账号密码与验证码（对齐上游源「优先使用 Cookie 检测源有效性」）。
 */
import req from '../util/req.js';
import {TIMEOUT_NORMAL} from '../util/timeouts.js';
import {backupCredentialsFile} from './credentials.js';

const DEFS = {
    jying: {
        name: '聚影', urls: ['https://www.jying.top'],
        mode: 'account', hint: '聚影账号密码；接口需要 CSRF，登录态自动缓存',
    },
};

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const DB = '/pan-sites';

const norm = (s) => String(s || '').trim().replace(/\/+$/, '');

export const getDef = (key) => DEFS[key] || null;

export async function getConfig(server, key) {
    const def = getDef(key);
    if (!def) return null;
    const saved = await server.db.getObjectDefault(`${DB}/${key}`, {});
    const urls = Array.isArray(saved?.urls) && saved.urls.length
        ? saved.urls.map(norm).filter(Boolean)
        : def.urls;
    return {
        key,
        name: def.name,
        mode: def.mode,
        hint: def.hint,
        urls,
        base: urls[0] || def.urls[0],
        cookie: String(saved?.cookie || ''),
        // 聚影 2026-12 起改为 JWT 登录（POST /api/app/login/ 返回 token），不再用 Cookie 会话
        token: String(saved?.token || ''),
        username: String(saved?.username || ''),
        password: String(saved?.password || ''),
        agg: saved?.agg !== false,
        state: {
            valid: Boolean(saved?.state?.valid ?? saved?.valid),
            checkedAt: Number(saved?.state?.checkedAt || saved?.checkedAt || 0),
            message: String(saved?.state?.message || saved?.message || ''),
        },
    };
}

export async function setConfig(server, key, body) {
    const cfg = await getConfig(server, key);
    if (!cfg) return null;
    const b = body || {};
    const urls = Array.isArray(b.urls)
        ? [...new Set(b.urls.map(norm).filter(Boolean))]
        : cfg.urls;
    const patch = {
        urls: urls.length ? urls : cfg.urls,
        cookie: b.cookie === undefined ? cfg.cookie : String(b.cookie || '').trim(),
        username: b.username === undefined ? cfg.username : String(b.username || '').trim(),
        // 与 cookie 保持一致：传空串表示主动清空已保存密码
        password: b.password === undefined ? cfg.password : String(b.password || ''),
        agg: b.agg === undefined ? cfg.agg : Boolean(b.agg),
    };
    for (const [k, v] of Object.entries(patch)) {
        await server.db.push(`${DB}/${key}/${k}`, v);
    }
    return getConfig(server, key);
}

const cookieHeader = (cfg) => ({
    'User-Agent': UA,
    'Accept-Language': 'zh-CN,zh;q=0.9',
    ...(cfg.cookie ? { Cookie: cfg.cookie, Referer: cfg.base + '/' } : {}),
});

/** 轻量探测：只请求 1 条，判断凭证是否还有效 */
async function probe(server, key, cfg) {
    const path = '/api/app/movies/?page=1&page_size=1';
    try {
        const headers = cookieHeader(cfg);
        // 聚影 v2 接口用 Authorization: Bearer <JWT>，Cookie 已不再作为登录态
        if (cfg.token) headers.Authorization = `Bearer ${cfg.token}`;
        const r = await req.get(cfg.base + path, {
            headers, timeout: TIMEOUT_NORMAL, proxy: false,
            validateStatus: () => true, transformResponse: [(x) => x],
        });
        const text = String(r.data || '');
        if (r.status === 200 && !/^<html/i.test(text)) {
            return { valid: true, message: cfg.token ? '登录有效' : '接口可达（未登录，详情需账号密码）' };
        }
        if (r.status === 401 || r.status === 403) return { valid: false, message: '登录态失效，请重新验证账号密码' };
        return { valid: false, message: `HTTP ${r.status}` };
    } catch (e) {
        return { valid: false, message: e?.code || e?.message || '连接失败' };
    }
}

/** 聚影：v2 接口 POST /api/app/login/ 返回 JWT，存到 /pan-sites/jying/token */
async function loginJying(server, cfg) {
    if (!cfg.username || !cfg.password) return { ok: false, message: '请先填写账号密码' };
    try {
        const r = await req.post(cfg.base + '/api/app/login/',
            { username: cfg.username, password: cfg.password },
            {
                headers: {
                    'User-Agent': UA,
                    'Accept-Language': 'zh-CN,zh;q=0.9',
                    'Content-Type': 'application/json',
                    Referer: cfg.base + '/',
                },
                timeout: TIMEOUT_NORMAL, proxy: false, validateStatus: () => true,
            });
        const body = r?.data || {};
        const token = body.token || body.access || body.data?.token || '';
        if (r.status >= 200 && r.status < 300 && token) {
            await server.db.push(`${DB}/jying/token`, String(token));
            // 旧版 Cookie 会话已不适用，清掉避免干扰
            if (cfg.cookie) await server.db.push(`${DB}/jying/cookie`, '');
            return { ok: true, message: '登录成功' };
        }
        return { ok: false, message: body.message || body.detail || `登录失败：HTTP ${r.status}` };
    } catch (e) {
        return { ok: false, message: e?.message || '登录异常' };
    }
}

export default async function panSites(fastify) {
    // 一次性迁移：鸭社站源已删除，清掉遗留的 /pan-sites/guangyaqsxy 配置对象，
    // 并立即刷新凭证备份文件，避免下次启动被 restoreCredentialsIfMissing 重新补回来。
    fastify.addHook('onReady', async () => {
        try { await fastify.db.delete(`${DB}/guangyaqsxy`); } catch (_) { /* 不存在则忽略 */ }
        try { await backupCredentialsFile(fastify); } catch (_) { /* 备份失败不影响服务 */ }
    });

    fastify.get('/defs', async (req, res) => {
        res.send({ code: 0, data: Object.entries(DEFS).map(([key, d]) => ({ key, name: d.name, mode: d.mode, hint: d.hint })) });
    });

    fastify.get('/:key/config', async (req, res) => {
        const cfg = await getConfig(req.server, req.params.key);
        if (!cfg) return res.send({ code: 404, message: '未知站源' });
        res.send({ code: 0, data: cfg });
    });

    fastify.put('/:key/config', async (req, res) => {
        const cfg = await setConfig(req.server, req.params.key, req.body);
        if (!cfg) return res.send({ code: 404, message: '未知站源' });
        res.send({ code: 0, data: cfg });
    });

    fastify.delete('/:key/config', async (req, res) => {
        const key = String(req.params.key || '');
        if (!/^[a-z0-9_-]+$/i.test(key)) return res.send({ code: -1, message: '非法站源 key' });
        try { await req.server.db.delete(`${DB}/${key}`); } catch (_) { /* 不存在则忽略 */ }
        res.send({ code: 0 });
    });

    fastify.post('/:key/check', async (req, res) => {
        const key = req.params.key;
        let cfg = await getConfig(req.server, key);
        if (!cfg) return res.send({ code: 404, message: '未知站源' });
        if (key === 'jying' && req.body?.username && req.body?.password) {
            cfg = await setConfig(req.server, key, req.body);
            const login = await loginJying(req.server, cfg);
            if (!login.ok) {
                await req.server.db.push(`${DB}/${key}/state`, { valid: false, checkedAt: Date.now(), message: login.message });
                return res.send({ code: 0, data: { valid: false, message: login.message } });
            }
            cfg = await getConfig(req.server, key);
        }
        const r = await probe(req.server, key, cfg);
        await req.server.db.push(`${DB}/${key}/state`, { valid: r.valid, checkedAt: Date.now(), message: r.message });
        res.send({ code: 0, data: r });
    });

    fastify.get('/agg/:key', async (req, res) => {
        const cfg = await getConfig(req.server, req.params.key);
        res.send({ code: 0, data: { agg: cfg?.agg !== false } });
    });

    fastify.put('/agg/:key', async (req, res) => {
        const cfg = await setConfig(req.server, req.params.key, { agg: Boolean(req.body?.agg) });
        res.send({ code: 0, data: { agg: cfg?.agg !== false } });
    });
}
