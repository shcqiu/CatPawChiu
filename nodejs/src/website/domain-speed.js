import {forgetUrl} from '../util/fastest-url.js';
import {getSmart} from '../util/smart-url.js';
import {getCache as getWogg} from './wogg.js';
import {getCache as getMuou} from './muou.js';
import {getCache as getDuoduo} from './duoduo.js';
import {getCache as getOuge} from './ouge.js';
import {getCache as getHuajuan} from './huajuan.js';
import {getCache as getHuban} from './huban.js';
import {getCache as getXiaoban} from './xiaoban.js';
import {getUrls as getGying, forgetBase as forgetGying} from './gying.js';
import {getCache as getMizhi} from './mizhi.js';
import {getCache as getJku88} from './jku88-domains.js';
import monitorSeed, {start as startMonitorSeed} from './monitor-seed.js';

export const DOMAIN_SOURCES = {
  wogg: { key: '玩偶', getUrls: getWogg, dbPath: '/domainSpeed/wogg' },
  muou: { key: '木偶', getUrls: getMuou, dbPath: '/domainSpeed/muou' },
  duoduo: { key: '多多', getUrls: getDuoduo, dbPath: '/domainSpeed/duoduo' },
  ouge: { key: '欧歌', getUrls: getOuge, dbPath: '/domainSpeed/ouge' },
  huajuan: { key: '花卷', getUrls: getHuajuan, dbPath: '/domainSpeed/huajuan' },
  huban: { key: '虎斑', getUrls: getHuban, dbPath: '/domainSpeed/huban' },
  xiaoban: { key: '小班', getUrls: getXiaoban, dbPath: '/domainSpeed/xiaoban' },
  // 观影：4 个同源镜像，择优逻辑自成一派（GET 首页 + 内容校验，不信 HEAD）
  gying: { key: '观影', getUrls: getGying, dbPath: '/gying/base', forget: (server) => forgetGying(server) },
  mizhi: { key: '蜜汁影视', getUrls: getMizhi, dbPath: '/domainSpeed/mizhi' },
  wz91: { key: '91网址', getUrls: getJku88('wz91'), dbPath: '/domainSpeed/wz91' },
  ai91: { key: '91爱视频', getUrls: getJku88('ai91'), dbPath: '/domainSpeed/ai91' },
  nai11: { key: '11奶', getUrls: getJku88('nai11'), dbPath: '/domainSpeed/nai11' },
};

/** 除观影外的 9 个源都在 smart-url 里注册了实例；观影保留自己的 forgetBase */
const smartOf = (id) => getSmart(id);

/** 恢复自动择优：优先走新模块（同时清内存缓存 + DB 记忆） */
const clearMemory = async (id, server) => {
  const smart = smartOf(id);
  if (smart) return smart.forget(server);
  const src = DOMAIN_SOURCES[id];
  if (src?.forget) return src.forget(server);
  if (src) return forgetUrl(src.key, server, src.dbPath);
};

export default async function domainSpeed(fastify) {
  // 后台每小时同步一次公共监控域名种子；失败静默，不影响任何现有源
  startMonitorSeed(fastify.server);
  fastify.register(monitorSeed, {prefix: '/monitor'});

  // 查看当前记忆的各源域名状态
  fastify.get('/list', async (req, res) => {
    const out = {};
    for (const [id, src] of Object.entries(DOMAIN_SOURCES)) {
      try {
        out[id] = {
          name: src.key,
          urls: await src.getUrls(req.server),
          memory: await req.server.db.getObjectDefault(src.dbPath, null),
        };
      } catch (e) {
        out[id] = { name: src.key, error: e.message };
      }
    }
    res.send({ code: 0, data: out });
  });

  // 配置端「域名设置」面板：当前线路 + 各线路实测延迟（所有源通用）
  // speedApi 形如 /domain-speed/wogg/base，前端会 GET 它、POST 它的 /probe
  fastify.get('/:id/base', async (req, res) => {
    const smart = smartOf(req.params.id);
    if (!smart) return res.send({code: 400, message: `源 ${req.params.id} 未接入择优模块`});
    res.send({code: 0, data: await smart.state(req.server)});
  });

  // 立即重新测速并切换（不看缓存）
  fastify.post('/:id/base/probe', async (req, res) => {
    const smart = smartOf(req.params.id);
    if (!smart) return res.send({code: 400, message: `源 ${req.params.id} 未接入择优模块`});
    res.send({code: 0, data: await smart.probe(req.server)});
  });

  // 手动指定某个源固定使用某个域名；url 传空或 auto 表示恢复自动测速择优
  fastify.post('/prefer', async (req, res) => {
    const {source, url} = req.body || {};
    const src = DOMAIN_SOURCES[source];
    if (!src) return res.send({code: 400, message: `未知源：${source}`});
    if (!url || url === 'auto') {
      await clearMemory(source, req.server);
      return res.send({code: 0, data: {source, url: null, auto: true}});
    }
    let urls = [];
    try { urls = await src.getUrls(req.server); } catch (_) { /* 忽略 */ }
    if (!Array.isArray(urls) || !urls.includes(url)) {
      return res.send({code: 400, message: '域名不在该源域名列表中'});
    }
    const smart = smartOf(source);
    if (smart) await smart.pin(req.server, url);   // 同步更新内存，固定立即生效
    else await req.server.db.push(src.dbPath, {url, latency: 0, at: Date.now()}, true);
    res.send({code: 0, data: {source, url, auto: false}});
  });

  // 清除记忆（下次请求该源时自动重新测速择优）。可传 ?source=wogg 清单个，不传清全部
  fastify.delete('/forget', async (req, res) => {
    const source = req.query?.source;
    const targets = source ? [source] : Object.keys(DOMAIN_SOURCES);
    for (const id of targets) {
      if (!DOMAIN_SOURCES[id]) continue;
      await clearMemory(id, req.server);
    }
    res.send({ code: 0, data: { cleared: targets } });
  });
}
