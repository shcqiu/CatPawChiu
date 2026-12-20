/**
 * 配置中心「体检」接口（只读为主）
 *
 * 目标：把之前只在日志里能看到的东西——smart-url 当前线路、EWMA 延迟、
 * 连续失败、拉黑名单、detail 形状告警——汇总给配置中心，
 * 用户不用再问「这个源怎么没结果」，也不用翻控制台。
 *
 * 安全约束：
 *   - 不接收任意 URL，只接受 DOMAIN_SOURCES 里已知 id；
 *   - 不回显 Cookie / token / 凭证文件内容；
 *   - 刷新状态走 smart.state()（不写 DB、不改线路），
 *     真正的「立即测速并切换」仍由原有 /domain-speed/:id/base/probe 负责。
 */
import {DOMAIN_SOURCES} from './domain-speed.js';
import {getSmart} from '../util/smart-url.js';
import {getVodShapeReport} from '../util/vod-shape.js';

const SOURCE_IDS = Object.keys(DOMAIN_SOURCES);
const KNOWN = new Set(SOURCE_IDS);
const CHECK_TIMEOUT = 8000;

const withTimeout = (promise, ms, label) => new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, value) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        fn(value);
    };
    const timer = setTimeout(() => finish(reject, new Error(`${label} 检查超时（${ms}ms）`)), ms);
    if (typeof timer.unref === 'function') timer.unref();
    Promise.resolve(promise)
        .then((v) => finish(resolve, v))
        .catch((e) => finish(reject, e));
});

const numOrNull = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

/** 汇总 smart-url 的当前状态；不做任何网络请求，响应很快 */
export async function healthSnapshot(server) {
    const items = [];
    for (const id of SOURCE_IDS) {
        const src = DOMAIN_SOURCES[id];
        if (!src) continue;
        const smart = getSmart(id);
        let urls = [];
        try { urls = await src.getUrls(server); } catch (_) { /* 配置读取失败就当没有 */ }
        let memory = null;
        try { memory = await server.db?.getObjectDefault(src.dbPath, null) ?? null; } catch (_) { /* 忽略 */ }

        const alive = smart ? smart.aliveOf(urls) : urls.slice();
        const rank = smart ? smart.rankState(urls) : [];
        const current = memory?.url || null;
        const row = rank.find((r) => r && r.url === current) || {};
        const blacklisted = urls.filter((u) => !alive.includes(u));
        const fail = Math.max(0, Number(row.fail) || 0);

        let status = 'unknown';
        if (!urls.length) status = 'empty';
        else if (!current) status = 'unknown';
        else if (!alive.includes(current)) status = 'switched';
        else if (fail > 0) status = 'degraded';
        else status = 'ok';

        items.push({
            id,
            name: src.key || id,
            status,
            current,
            latency: numOrNull(memory?.latency),
            pinned: Number(memory?.latency) === 0,
            fail,
            samples: Number(row.n) || 0,
            urls: urls.length,
            alive: alive.length,
            blacklisted,
            checkedAt: numOrNull(memory?.at),
        });
    }
    return {
        at: Date.now(),
        sources: items.length,
        items,
        vodShape: getVodShapeReport(),
    };
}

/** 刷新各源状态：只调 state()（无记忆时最多跑一轮探测），不改线路、不写 DB */
async function refreshState(server, ids) {
    const startedAt = Date.now();
    const results = await Promise.all(ids.map(async (id) => {
        const src = DOMAIN_SOURCES[id];
        const smart = getSmart(id);
        if (!smart) {
            return {id, name: src?.key || id, ok: false, error: '未接入择优模块'};
        }
        try {
            const st = await withTimeout(smart.state(server), CHECK_TIMEOUT, src.key || id);
            return {
                id,
                name: src.key || id,
                ok: true,
                base: st?.base || null,
                latency: numOrNull(st?.latency),
                domains: Array.isArray(st?.urls) ? st.urls.length : 0,
                list: (Array.isArray(st?.list) ? st.list : []).slice(0, 8),
            };
        } catch (e) {
            return {id, name: src.key || id, ok: false, error: String(e?.message || e).slice(0, 160)};
        }
    }));
    return {at: Date.now(), durationMs: Date.now() - startedAt, items: results};
}

export default async function health(fastify) {
    const snapshot = async (req, res) => {
        res.send({code: 0, data: await healthSnapshot(req.server)});
    };
    // 前端 axios 带不带尾斜杠都可能（/website/health 与 /website/health/），两条都注册
    fastify.get('/health', snapshot);
    fastify.get('/health/', snapshot);

    fastify.post('/health/check', async (req, res) => {
        const body = req.body || {};
        const wanted = Array.isArray(body.ids) && body.ids.length ? body.ids : SOURCE_IDS;
        // 只接受已知 id，杜绝用体检接口探测任意地址
        const ids = wanted.map(String).filter((id) => KNOWN.has(id));
        const data = await refreshState(req.server, ids.length ? ids : SOURCE_IDS);
        res.send({code: 0, data});
    });
}
