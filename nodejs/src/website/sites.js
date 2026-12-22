import {normalizeGroupOrder, sortSitesByGroup} from '../util/site-order.js';

export const getCache = async (server) => {
  const obj = await server.db.getObjectDefault(`/sites`, {})
  return obj?.list || server.config.sites.list
}

export const setCache = async (server, value) => {
  await server.db.push(`/sites/list`, value);
}

export const removeCache = async (server) => {
  await server.db.delete(`/sites/list`);
}

/**
 * 用户在配置中心自定义的「分类标签顺序」。
 * 存进 /sites 对象的 groupOrder 字段（与 list 平级），重置时删掉这个字段即可回到默认顺序。
 */
export const getGroupOrder = async (server) => {
  try {
    const obj = await server.db.getObjectDefault(`/sites`, {})
    return normalizeGroupOrder(obj?.groupOrder)
  } catch (e) {
    return normalizeGroupOrder()
  }
}

export const setGroupOrder = async (server, order) => {
  await server.db.push(`/sites/groupOrder`, normalizeGroupOrder(order))
}

/**
 * 「陌上尘」按钮的隐藏开关：存 /sites/hideSensitive，影响配置中心展示 + 客户端 /config 下发。
 * 与 groupOrder 一样放在 /sites 对象里，随备份一起走。
 */
export const getHideSensitive = async (server) => {
  try {
    const obj = await server.db.getObjectDefault(`/sites`, {})
    return obj?.hideSensitive !== false
  } catch (e) {
    return true
  }
}

export const setHideSensitive = async (server, value) => {
  await server.db.push(`/sites/hideSensitive`, value === true)
}

export const removeGroupOrder = async (server) => {
  await server.db.delete(`/sites/groupOrder`)
}

export default async function sites(fastify) {
  fastify.get('/list', async (req, res) => {
    res.send({
      code: 0,
      data: await getCache(req.server)
    })
  })

  fastify.put('/list', async (req, res) => {
    await setCache(req.server, req.body.list)
    res.send({
      code: 0,
    })
  })

  fastify.delete('/list', async (req, res) => {
    await removeCache(req.server)
    res.send({
      code: 0,
    })
  })

  /** 分类标签的自定义顺序：配置中心标签栏、分区展示、客户端 /config 顺序都读它 */
  fastify.get('/group-order', async (req, res) => {
    res.send({code: 0, data: {order: await getGroupOrder(req.server)}})
  })

  fastify.put('/group-order', async (req, res) => {
    const order = normalizeGroupOrder(req.body?.order)
    if (!order.length) return res.send({code: -1, message: '分类顺序不能为空'})
    await setGroupOrder(req.server, order)
    res.send({code: 0, data: {order}})
  })

  fastify.delete('/group-order', async (req, res) => {
    await removeGroupOrder(req.server)
    res.send({code: 0, data: {order: normalizeGroupOrder()}})
  })

  /** 隐藏开关：配置中心读写，客户端 /config 下发时同步过滤 */
  fastify.get('/hide-sensitive', async (req, res) => {
    res.send({code: 0, data: {hideSensitive: await getHideSensitive(req.server)}})
  })

  fastify.put('/hide-sensitive', async (req, res) => {
    const value = req.body?.hideSensitive === true
    await setHideSensitive(req.server, value)
    res.send({code: 0, data: {hideSensitive: value}})
  })

  // 客户端「选择视频源」的顺序 = /config 的数组顺序 = /sites/list 顺序。
  // 这里把列表按分类整理成 网盘 → 影视 → 短剧 → 直播 → 搜索 → 音乐 → EMBY → TG，
  // 与配置页「所有站源」的分区顺序一致；组内保持用户拖出来的相对顺序。
  fastify.post('/sort-by-group', async (req, res) => {
    try {
      const current = await getCache(req.server)
      const sorted = sortSitesByGroup(current, await getGroupOrder(req.server))
      if (!sorted.length) return res.send({code: -1, message: '站源列表为空'})
      await setCache(req.server, sorted)
      res.send({
        code: 0,
        data: {
          list: sorted,
          count: sorted.length,
          message: '已按分类整理并保存，重新打开客户端「选择视频源」即可看到',
        },
      })
    } catch (e) {
      res.send({code: -1, message: `整理失败：${e?.message || e}`})
    }
  })
}
