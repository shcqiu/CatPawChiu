/**
 * 好片严选配置：站点地址 + 可选 HTTP/HTTPS 代理
 *
 * 站点本身有效，但国内部分网络到 Cloudflare 节点的 TLS 握手会被重置。
 * 代理留空时站源会自动探测直连与本机可用代理（karing 3066 等）；
 * 探测不到再在这里手动指定 HTTP/HTTPS 代理地址。
 */
const DEFAULT = {url: 'https://haopianwang.com', proxy: ''};

const clean = (v) => String(v || '').trim();

function normalize(raw, def) {
    const s = clean(raw);
    if (!s) return def;
    if (/^https?:\/\//i.test(s)) return s.replace(/\/+$/, '');
    if (def === DEFAULT.url && !/[/]/.test(s)) return `https://${s}`.replace(/\/+$/, '');
    return s;
}

export const getCache = async (server) => {
    let cfg = {};
    try {
        cfg = (await server.db.getObjectDefault('/haopian', {})) || {};
    } catch (_) {}
    return {
        url: normalize(cfg.url || server.config?.haopian?.url, DEFAULT.url),
        proxy: clean(cfg.proxy || server.config?.haopian?.proxy),
    };
};

export default async function haopian(fastify) {
    fastify.get('/config', async (req, res) => {
        res.send({code: 0, data: await getCache(req.server)});
    });

    fastify.put('/config', async (req, res) => {
        const url = normalize(req.body?.url, DEFAULT.url);
        let parsed;
        try {
            parsed = new URL(url);
        } catch (_) {
            return res.code(400).send({code: 400, msg: '站点地址不是合法 URL'});
        }
        if (!['http:', 'https:'].includes(parsed.protocol)) {
            return res.code(400).send({code: 400, msg: '站点地址只支持 http/https'});
        }
        const proxy = clean(req.body?.proxy);
        if (proxy) {
            try {
                const p = new URL(proxy.includes('://') ? proxy : `http://${proxy}`);
                if (!['http:', 'https:'].includes(p.protocol)) throw new Error('bad protocol');
            } catch (_) {
                return res.code(400).send({code: 400, msg: '代理地址不是合法 URL'});
            }
        }
        await req.server.db.push('/haopian', {url, proxy});
        res.send({code: 0, data: {url, proxy}});
    });

    fastify.delete('/config', async (req, res) => {
        try {
            await req.server.db.delete('/haopian');
        } catch (_) {}
        res.send({code: 0});
    });
}
