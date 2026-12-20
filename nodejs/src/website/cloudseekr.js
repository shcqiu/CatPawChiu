/**
 * CLOUDSEEK 配置（配置中心「站点设置」里的域名项）
 *
 * 上游域名由 spider/cloudseekr.js 的 U4() 读取同一份 /cloudseekr 的 url。
 * 留空则回退默认 https://vidsite.cloudseekr.com。
 * 2026-12-09：给这个源补上可修改入口，上游搬家时不用改代码。
 */
const DEFAULT_URL = 'https://vidsite.cloudseekr.com';

function normalize(raw) {
    const s = String(raw || '').trim().replace(/\/+$/, '');
    if (!s) return DEFAULT_URL;
    const withScheme = /^https?:\/\//i.test(s) ? s : `https://${s}`;
    try {
        const u = new URL(withScheme);
        if (!['http:', 'https:'].includes(u.protocol)) return DEFAULT_URL;
        return u.origin;
    } catch (_) {
        return DEFAULT_URL;
    }
}

const getCfg = async (server) => {
    const cfg = await server.db.getObjectDefault('/cloudseekr', {}) || {};
    return {url: normalize(cfg.url)};
};

export default async function cloudseekr(fastify) {
    fastify.get('/config', async (req, res) => {
        res.send({code: 0, data: await getCfg(req.server)});
    });
    fastify.put('/config', async (req, res) => {
        const url = normalize(req.body?.url);
        await req.server.db.push('/cloudseekr', {...(await req.server.db.getObjectDefault('/cloudseekr', {}) || {}), url});
        res.send({code: 0, data: {url}});
    });
    fastify.delete('/config', async (req, res) => {
        try { await req.server.db.delete('/cloudseekr'); } catch (_) {}
        res.send({code: 0});
    });
}
