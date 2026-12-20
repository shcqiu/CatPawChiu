import {
    configureP3,
    getP3Config,
    getSpiderHealthSnapshot,
    runAllSpiderTests,
} from '../util/spider-health.js';

/**
 * P3 配置中心接口：
 * - 默认只读观察：/health 看健康分、耗时、趋势
 * - /check-all 批量体检：并发调用各源 /test（没有 test 的源用 /home 兜底）
 * - /config 控制自动模式，默认关闭；保存到 DB /p3，重启后仍生效
 */
export default async function p3(fastify) {
    fastify.get('/config', async (req, res) => {
        res.send({code: 0, data: getP3Config()});
    });

    fastify.post('/config', async (req, res) => {
        const next = configureP3(req.body || {});
        try {
            await req.server.db.push('/p3', next, true);
        } catch (e) {
            return res.send({code: -1, message: `保存 P3 配置失败：${e?.message || e}`});
        }
        res.send({code: 0, data: next});
    });

    fastify.get('/health', async (req, res) => {
        res.send({code: 0, data: getSpiderHealthSnapshot()});
    });

    fastify.post('/check-all', async (req, res) => {
        try {
            const data = await runAllSpiderTests(req.body?.keys, req, {
                concurrency: req.body?.concurrency,
                timeoutMs: req.body?.timeoutMs,
            });
            res.send({code: 0, data});
        } catch (e) {
            res.send({code: -1, message: `批量体检失败：${e?.message || e}`});
        }
    });
}
