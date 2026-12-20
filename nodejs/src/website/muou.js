import {createSmartUrl, cmsClassValidate} from '../util/smart-url.js';
import {withSeeds} from './monitor-seed.js';

const defaultUrls = [
  "https://123.666291.xyz",
  "https://333.333291.xyz",
  "https://www.muoua.top",
  "https://666.666291.xyz"
]

export const getCache = async (server) => {
  const obj = await server.db.getObjectDefault(`/muou`, {})
  // 优先级：缓存->配置文件->兜底域名
  return obj?.urls || server.config.muou?.urls || withSeeds('muou', defaultUrls)
}

/** 多域名择优：GET 分类页 + 内容校验，不信 HEAD */
export const smart = createSmartUrl({
  id: 'muou',
  label: '木偶',
  dbPath: '/domainSpeed/muou',
  getUrls: getCache,
  probePaths: ['/index.php/vod/show/id/1.html', '/'],
  validate: cmsClassValidate,
})

export const setCache = async (server, value) => {
  await server.db.push(`/muou/urls`, value);
  await smart.urlsChanged(server);
}

export const removeCache = async (server) => {
  await server.db.delete(`/muou/urls`);
  await smart.urlsChanged(server);
}

export default async function muou(fastify) {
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
