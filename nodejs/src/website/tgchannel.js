/**
 * TG频道配置（对齐上游 jst 插件的 /tgchannel/config）
 *
 * DB /tgchannel 逐字段保存：
 *   url                  TG 域名，默认 https://t.me
 *   count                单频道搜索最多取几条，空表示不限
 *   channelUsername      搜索频道列表（DB 里逗号串，接口下发数组）
 *   homeChannelUsername  首页频道列表（同上）
 *   pic                  是否显示帖子配图
 *   channelNameMap       {用户名: 显示名}
 *   proxy                代理：false/空=直连（默认）；true=用环境变量代理；字符串/对象=指定代理
 *
 * 注意：上游 jst 用 hasOwnProperty 判断，count=0 / pic=false 是有效值，
 * 不能用 `obj[key] || default`——否则用户关掉图片、填 0 都会被默认值吞掉。
 */
const DB = '/tgchannel';

const DEFAULT_CHANNELS = 'Q66Share,alyp_TV,ucpanpan,ucquark,tianyirigeng,hao115,guaguale115,ydypzyfx,tgsearchers,NewQuark,dianyingshare,XiangxiuNB,yunpanpan,kuakeyun,Quark_Movies,qixingzhenren,longzbija,alyp_4K_Movies,yunpanshare,shareAliyun,alyp_1,xx123pan';
const DEFAULT_HOME = 'alyp_TV,ucquark,tianyirigeng,ydypzyfx';

const DEFAULTS = {
  url: 'https://t.me',
  count: '',
  channelUsername: DEFAULT_CHANNELS,
  homeChannelUsername: DEFAULT_HOME,
  pic: true,
  channelNameMap: {},
  proxy: false,
};

const arr = (v) => (Array.isArray(v) ? v : String(v ?? '').split(','))
  .map(x => String(x || '').trim()).filter(Boolean);

const nameMap = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out = {};
  for (const [k, val] of Object.entries(v)) {
    const s = String(val ?? '').trim();
    if (k && s) out[k] = s;
  }
  return out;
};

async function readField(server, key) {
  const obj = (await server.db.getObjectDefault(DB, {})) || {};
  if (Object.prototype.hasOwnProperty.call(obj, key)) return obj[key];
  const cfg = server.config?.tgchannel || {};
  if (Object.prototype.hasOwnProperty.call(cfg, key)) return cfg[key];
  return DEFAULTS[key];
}

export const getUrlCache = async (server) => String(await readField(server, 'url') || DEFAULTS.url).trim().replace(/\/+$/, '');
export const getCountCache = async (server) => {
  const raw = await readField(server, 'count');
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};
export const getChannelUsernameCache = async (server) => arr(await readField(server, 'channelUsername'));
export const getHomeChannelUsernameCache = async (server) => arr(await readField(server, 'homeChannelUsername'));
export const getPicCache = async (server) => (await readField(server, 'pic')) !== false;
/** 代理：false/空=直连（默认，与原实现一致）；true=用环境变量代理；字符串/对象=指定代理 */
export const getProxyCache = async (server) => {
  const raw = await readField(server, 'proxy');
  return raw === undefined || raw === null ? false : raw;
};
export const getNameMapCache = async (server) => nameMap(await readField(server, 'channelNameMap'));

export const setCache = async (server, key, value) => {
  await server.db.push(`${DB}/${key}`, value);
};

export default async function tgchannel(fastify) {
  fastify.get('/config', async (req, res) => {
    const [
      url, count, channelUsername, homeChannelUsername, pic, channelNames, proxy,
    ] = await Promise.all([
      getUrlCache(req.server), getCountCache(req.server),
      getChannelUsernameCache(req.server), getHomeChannelUsernameCache(req.server),
      getPicCache(req.server), getNameMapCache(req.server), getProxyCache(req.server),
    ]);
    res.send({
      code: 0,
      data: {
        url,
        count: count || '',
        channelUsername,
        homeChannelUsername,
        pic,
        channelNameMap: channelNames,
        proxy,
      },
    });
  });

  fastify.put('/config', async (req, res) => {
    const b = req.body || {};
    await setCache(req.server, 'url', String(b.url || DEFAULTS.url).trim().replace(/\/+$/, ''));
    await setCache(req.server, 'count', b.count === undefined || b.count === null ? '' : b.count);
    await setCache(req.server, 'channelUsername', arr(b.channelUsername).join(','));
    await setCache(req.server, 'homeChannelUsername', arr(b.homeChannelUsername).join(','));
    await setCache(req.server, 'pic', b.pic !== false);
    await setCache(req.server, 'channelNameMap', nameMap(b.channelNameMap));
    // proxy 只在显式传入时落库，避免旧版前端保存一次就把代理设置清掉
    if (Object.prototype.hasOwnProperty.call(b, 'proxy')) {
      await setCache(req.server, 'proxy', b.proxy === undefined || b.proxy === null ? false : b.proxy);
    }
    res.send({code: 0});
  });

  // 上游 jst 有 DELETE /config，本项目旧模块没有——补上，前端「重置」才生效
  fastify.delete('/config', async (req, res) => {
    await req.server.db.delete(DB);
    res.send({code: 0});
  });
}
