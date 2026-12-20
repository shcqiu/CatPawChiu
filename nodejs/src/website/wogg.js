import {createSmartUrl, cmsShowValidate} from '../util/smart-url.js';
import {withSeeds} from './monitor-seed.js';

const defaultUrls = [
  "https://woggpan.888484.xyz",
  "https://www.wogg.net"
]

export const getCache = async (server) => {
  const obj = await server.db.getObjectDefault(`/wogg`, {})
  // 优先级：缓存->配置文件->兜底域名
  return obj?.urls || server.config.wogg?.urls || withSeeds('wogg', defaultUrls)
}

/** 多域名择优：GET 分类页 + 内容校验，不信 HEAD（301 壳页会伪装成 200 且更快） */
export const smart = createSmartUrl({
  id: 'wogg',
  label: '玩偶',
  dbPath: '/domainSpeed/wogg',
  getUrls: getCache,
  probePaths: ['/index.php/vodshow/1-----------.html', '/'],
  validate: cmsShowValidate,
})

export const setCache = async (server, value) => {
  await server.db.push(`/wogg/urls`, value);
  await smart.urlsChanged(server);
}

export const removeCache = async (server) => {
  await server.db.delete(`/wogg/urls`);
  await smart.urlsChanged(server);
}

export default async function wogg(fastify) {
  fastify.get('/urls', async (req, res) => {
    res.send({
      code: 0,
      data: await getCache(req.server)
    })
  })

  fastify.put('/urls', async (req, res) => {
    await setCache(req.server, req.body)
    res.send({
      code: 0,
    })
  })

  fastify.delete('/urls', async (req, res) => {
    await removeCache(req.server)
    res.send({
      code: 0,
    })
  })
}
