/**
 * TG搜（/spider-cfg/tgsou）配置面板
 *
 * 原来由上游 runtime 的 __tgCfg.tgsou 插件提供；2026-12-07 上游 runtime 从构建下线后，
 * 这里按同一个契约重建：前端「站源配置 → TG搜」表单（App.jsx 的 TgSouSetting）
 * 只用 GET /config 和 PUT /config，字段与站源实现（src/spider/video/tgsou.js）读的完全一致：
 *
 *   url              TG 域名
 *   count            单频道资源数量，空 / 0 表示不限
 *   channelUsername  频道用户名，DB 里存逗号分隔字符串，接口按数组收发
 *   pic              详情是否显示帖子配图
 *   channelNameMap   {用户名: 显示名}
 *
 * 读写位置：DB /tgsou（与旧的 /tgsou/config 接口同一份数据），缺字段再回落 server.config.tgsou。
 */

const DEFAULTS = {
    url: 'https://t.me',
    count: '',
    channelUsername: '',
    pic: true,
    channelNameMap: {},
};

const has = (obj, key) => Boolean(obj) && Object.prototype.hasOwnProperty.call(obj, key);

const asList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(','))
    .map(s => String(s || '').trim()).filter(Boolean);

async function readCfg(server) {
    let dbObj = {};
    try {
        dbObj = (await server.db.getObjectDefault('/tgsou', {})) || {};
    } catch (e) {
        dbObj = {};
    }
    const fileObj = server.config?.tgsou || {};
    const pick = (key) => (has(dbObj, key) ? dbObj[key] : has(fileObj, key) ? fileObj[key] : DEFAULTS[key]);
    const count = Number(pick('count'));
    const nameMap = pick('channelNameMap');
    return {
        url: String(pick('url') || '').trim().replace(/\/+$/, '') || DEFAULTS.url,
        count: Number.isFinite(count) && count > 0 ? String(Math.floor(count)) : '',
        channelUsername: asList(pick('channelUsername')),
        pic: pick('pic') !== false,
        channelNameMap: nameMap && typeof nameMap === 'object' && !Array.isArray(nameMap) ? nameMap : {},
    };
}

const write = (server, key, value) => server.db.push(`/tgsou/${key}`, value);

export default async function tgsouSpiderCfg(fastify) {
    fastify.get('/config', async (req, res) => {
        // 前端 http 拦截器要求所有响应都是 {code:0,data}，裸对象会被判成「请求失败」
        res.send({code: 0, data: await readCfg(req.server)});
    });

    fastify.put('/config', async (req, res) => {
        const body = req.body || {};
        if (body.url !== undefined) {
            await write(req.server, 'url', String(body.url || '').trim().replace(/\/+$/, ''));
        }
        if (body.count !== undefined) {
            await write(req.server, 'count', String(body.count ?? '').trim());
        }
        if (body.channelUsername !== undefined) {
            await write(req.server, 'channelUsername', asList(body.channelUsername).join(','));
        }
        if (body.pic !== undefined) {
            await write(req.server, 'pic', body.pic === true);
        }
        if (body.channelNameMap !== undefined) {
            const m = body.channelNameMap && typeof body.channelNameMap === 'object' ? body.channelNameMap : {};
            await write(req.server, 'channelNameMap', m);
        }
        res.send({code: 0, data: await readCfg(req.server)});
    });
}
