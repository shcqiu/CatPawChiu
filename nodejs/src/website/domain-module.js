/**
 * 域名配置模块工厂：给每个多域名站源生成 getCache/setCache/removeCache 和 Fastify 路由。
 *
 * 域名择优统一走 util/smart-url.js（GET 内容校验 + 两轮择优 + DB 记忆 + 后台续测 + 故障切换），
 * 不再用 fastest-url.js 的 HEAD 测状态码 —— 301 跳转壳页会把真实域名挤掉（虎斑 xhban.xyz）。
 *
 * @param {string} id 源标识（同时作为 DB 路径和路由前缀）
 * @param {string[]} defaultUrls 默认域名列表
 */
import {createSmartUrl, cmsClassValidate} from '../util/smart-url.js';
import {withSeeds} from './monitor-seed.js';

const LABELS = {
  duoduo: '多多', ouge: '欧歌',
  huajuan: '花卷', huban: '虎斑', xiaoban: '小班',
};

export default function DomainModule(id, defaultUrls, extra = {}) {
  const getCache = async (server) => {
    const obj = await server.db.getObjectDefault(`/${id}`, {});
    // 手填 > 配置文件 > 监控种子补充的默认池（种子只补默认池，不覆盖手填）
    return obj?.urls || server.config[id]?.urls || withSeeds(id, defaultUrls);
  };

  const smart = createSmartUrl({
    id,
    label: extra.label || LABELS[id] || id,
    dbPath: `/domainSpeed/${id}`,
    getUrls: getCache,
    // show 路径优先，个别站只开 type 路径（小班），两者都探过才算不可用
    probePaths: extra.probePaths || ['/index.php/vod/show/id/1.html', '/index.php/vod/type/id/1.html'],
    validate: extra.validate || cmsClassValidate,
  });

  const setCache = async (server, value) => {
    await server.db.push(`/${id}/urls`, value);
    await smart.urlsChanged(server);   // 域名改了，旧择优记忆立刻作废
  };
  const removeCache = async (server) => {
    await server.db.delete(`/${id}/urls`);
    await smart.urlsChanged(server);
  };

  const plugin = async (fastify) => {
    fastify.get('/urls', async (req, res) => {
      res.send({code: 0, data: await getCache(req.server)});
    });
    fastify.put('/urls', async (req, res) => {
      await setCache(req.server, req.body);
      res.send({code: 0});
    });
    fastify.delete('/urls', async (req, res) => {
      await removeCache(req.server);
      res.send({code: 0});
    });
  };

  return {getCache, setCache, removeCache, smart, plugin};
}
