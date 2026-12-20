/**
 * 盘搜配置
 *
 * 沿用 merged_by_type 协议：
 *   - url         API 地址（默认 https://so.111651.xyz/）
 *   - channels    TG 频道列表（111 个，逗号分隔存库）
 *   - plugins     搜索插件列表（65 个）
 *   - cloudTypes  网盘类型列表（12 种）
 * 留空时站源侧用 pansou.js 里的 DEFAULT_* 常量兜底。
 *
 * 配置落在 /pansou，兼容旧字段 url 与上游源字段 pansou_url。
 */
import {normalizeUrl, getConfig} from '../spider/video/pansou.js';

const normalizeList = (v) => {
    const arr = Array.isArray(v) ? v : String(v || '').split(',');
    return arr.map((x) => String(x || '').trim()).filter(Boolean);
};

export async function getCache(server) {
    return await getConfig(server);
}

export default async function pansou(fastify) {
    fastify.get('/config', async (req, res) => {
        res.send({code: 0, data: await getCache(req.server)});
    });

    fastify.put('/config', async (req, res) => {
        const body = req.body || {};
        const url = normalizeUrl(body.url);
        const patch = {
            url,
            pansou_url: url,
            channels: normalizeList(body.channels),
            plugins: normalizeList(body.plugins),
            cloudTypes: normalizeList(body.cloudTypes),
        };
        let cfg = {};
        try {
            cfg = (await req.server.db.getObjectDefault('/pansou', {})) || {};
        } catch (_) {}
        await req.server.db.push('/pansou', {...cfg, ...patch});
        res.send({code: 0, data: patch});
    });

    fastify.delete('/config', async (req, res) => {
        try {
            await req.server.db.delete('/pansou');
        } catch (_) {}
        res.send({code: 0});
    });
}
