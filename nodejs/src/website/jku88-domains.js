/**
 * 91网址 / 91爱视频 / 11奶 多域名自动择优
 *
 * 三站均为同一套镜像域名（2026-12-23 实测多个子域返回完全相同页面），
 * 页面仅 Karing 3066 出口可达，因此 smart-url 显式指定 proxy:3066。
 * 走通用 smart-url：GET 分类页 + 内容校验 + 30min DB 记忆 + 慢了对冲 + 故障切换，
 * 配置端「域名设置」可增删域名 / 重测 / 手动固定（与蜜汁影视同款面板）。
 */
import {createSmartUrl, looksReal} from '../util/smart-url.js';

const PROXY_3066 = {host: '127.0.0.1', port: 3066, protocol: 'http'};
const UA =
  'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

const DEFS = {
  wz91: {
    label: '91网址',
    defaultUrls: [
      'https://91wz4.life', 'https://91wz.life', 'https://91wz1.life',
      'https://91wz2.life', 'https://91wz3.life', 'https://www.91wz.life',
    ],
    probePaths: ['/video/filtering/11-.html', '/'],
    validate: (body, resp) => looksReal(body, resp)
      && /\/video\/play\/\d+-1-1\.html|\/video\/detail\/\d+\.html/.test(String(body)),
  },
  ai91: {
    label: '91爱视频',
    defaultUrls: [
      'https://a2d.91aimf.fun', 'https://a1d.91aimf.fun', 'https://a3d.91aimf.fun',
      'https://a4d.91aimf.fun', 'https://a5d.91aimf.fun', 'https://91aimf.fun',
      'https://a2.91aimf.fun', 'https://b2d.91aimf.fun',
    ],
    probePaths: ['/type/1-.html', '/'],
    validate: (body, resp) => looksReal(body, resp)
      && /\/play\/\d+-1-1\.html|player_aaaa/.test(String(body)),
  },
  nai11: {
    label: '11奶',
    defaultUrls: [
      'https://hc2.34nai.sbs', 'https://hc1.34nai.sbs', 'https://hc3.34nai.sbs',
      'https://hc4.34nai.sbs', 'https://hc5.34nai.sbs', 'https://www.34nai.sbs',
    ],
    probePaths: ['/f/5/1/', '/'],
    validate: (body, resp) => looksReal(body, resp) && /\/vod\/\d+\//.test(String(body)),
  },
};

export const JKU88_DOMAIN_IDS = Object.keys(DEFS);

const MODULES = {};
for (const [id, def] of Object.entries(DEFS)) {
  const getCache = async (server) => {
    const obj = await server.db.getObjectDefault(`/${id}`, {});
    return obj?.urls || def.defaultUrls;
  };
  const smart = createSmartUrl({
    id,
    label: def.label,
    dbPath: `/domainSpeed/${id}`,
    getUrls: getCache,
    probePaths: def.probePaths,
    validate: def.validate,
    proxy: PROXY_3066,
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
    timeout: 12000,
    hedgeAfter: 1500,
  });
  const setCache = async (server, value) => {
    await server.db.push(`/${id}/urls`, value);
    await smart.urlsChanged(server);
  };
  const removeCache = async (server) => {
    await server.db.delete(`/${id}/urls`);
    await smart.urlsChanged(server);
  };
  MODULES[id] = {id, label: def.label, getCache, setCache, removeCache, smart};
}

export const getCache = (id) => MODULES[id]?.getCache;
export const getSmart = (id) => MODULES[id]?.smart;
export const getUrls = (id) => MODULES[id]?.getCache;

/** 配置端「域名设置」路由：/website/{id}/urls（GET / PUT / DELETE） */
export default async function jku88Domains(fastify) {
  for (const id of JKU88_DOMAIN_IDS) {
    const mod = MODULES[id];
    fastify.register(async (f) => {
      f.get('/urls', async (req, res) => {
        res.send({code: 0, data: await mod.getCache(req.server)});
      });
      f.put('/urls', async (req, res) => {
        await mod.setCache(req.server, req.body);
        res.send({code: 0});
      });
      f.delete('/urls', async (req, res) => {
        await mod.removeCache(req.server);
        res.send({code: 0});
      });
    }, {prefix: `/${id}`});
  }
}
