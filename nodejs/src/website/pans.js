import { PAN_PLAY_DEFAULTS, PAN_MODES, normalizePlayModes } from '../util/play-mode.js'

export const ALL_PANS = [
  {
    "key": "quark",
    "name": "夸克",
    "enable": true
  },
  {
    "key": "tianyi",
    "name": "天意",
    "enable": true
  },
  {
    "key": "yidong",
    "name": "移动",
    "enable": true
  },
  {
    "key": "123",
    "name": "Pan123",
    "enable": true
  },
  {
    "key": "115",
    "name": "Pan115",
    "enable": true
  },
  {
    "key": "uc",
    "name": "优夕",
    "enable": true
  },
  {
    "key": "baidu",
    "name": "百度",
    "enable": true
  },
  {
    "key": "ali",
    "name": "阿狸",
    "enable": true
  },
]

export const getCache = async (server) => {
  const obj = await server.db.getObjectDefault(`/pans`, {})
  // 宿主未注入 pans 配置时用内置清单兜底，避免启动阶段 undefined.filter 崩溃
  const cacheList = Array.isArray(obj?.list) ? obj.list
    : (Array.isArray(server.config?.pans?.list) ? server.config.pans.list : [])
  // 旧配置里存的是 夸父 / UC，读取时迁移成 夸克 / 优夕，避免旧 DB 盖掉新名称
  const LEGACY_NAMES = {quark: '夸父', uc: 'UC'}
  return cacheList
    // 过滤掉已失效的
    .filter((item) => ALL_PANS.some(pan => pan.key === item.key))
    .map((item) => {
      const canonical = ALL_PANS.find(pan => pan.key === item.key)
      return LEGACY_NAMES[item.key] === item.name && canonical
        ? {...item, name: canonical.name}
        : item
    })
    // 添加新增的
    .concat(ALL_PANS.filter(pan => !cacheList.some(item => item.key === pan.key))
  )
}

export const setCache = async (server, value) => {
  await server.db.push(`/pans/list`, value);
  // 重新走一遍 getCache 规范化（过滤非法 key、迁移旧名称、补齐新增网盘），
  // 否则 PUT 传入不完整列表时 getPanName 等运行时读到的是未规范化数据
  globalThis.Pans = await getCache(server);
}

export const removeCache = async (server) => {
  await server.db.delete(`/pans/list`);
  globalThis.Pans = ALL_PANS
}

export default async function pans(fastify) {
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

  /** UC 免登录 / 免转存（上游同款，默认都开；存在 /pans/list 的 uc 项上） */
  fastify.get('/uc-mode', async (req, res) => {
    const list = await getCache(req.server)
    const pan = list.find(x => x?.key === 'uc') || {}
    res.send({code: 0, data: {
      noLoginMode: pan.noLoginMode !== false,
      shareNoSaveMode: pan.shareNoSaveMode !== false,
    }})
  })

  fastify.put('/uc-mode', async (req, res) => {
    const b = req.body || {}
    const noLoginMode = b.noLoginMode !== false
    const shareNoSaveMode = b.shareNoSaveMode !== false
    const list = await getCache(req.server)
    let found = false
    const next = list.map(x => {
      if (x?.key === 'uc') { found = true; return {...x, noLoginMode, shareNoSaveMode} }
      return x
    })
    if (!found) next.push({key: 'uc', name: '优夕', enable: true, noLoginMode, shareNoSaveMode})
    await setCache(req.server, next)
    res.send({code: 0, data: {noLoginMode, shareNoSaveMode}})
  })

  /**
   * 播放模式：无限 / 原画（对齐上游 quark_setting.infinite 等）
   * 存在 /pans/list 对应网盘项上，play() 每次实时读取，改完下一集就生效
   */
  const PLAY_KEYS = ['quark', 'uc', 'baidu', 'guangyapan', 'yidong']
  const playView = (pan, key) => {
    const dft = PAN_PLAY_DEFAULTS[key] || {chunkKB: 512, pool: 10}
    const n = (v, min, max, d) => {
      const x = Number(v)
      return Number.isFinite(x) && x > 0 ? Math.max(min, Math.min(max, Math.round(x))) : d
    }
    const modes = normalizePlayModes(key, pan)
    return {
      key,
      modes,
      options: PAN_MODES[key] || ['infinite', 'raw'],
      // 旧字段兼容：有 infinite 就算 infinite，否则有 raw 算 raw
      playMode: modes.includes('infinite') ? 'infinite' : (modes.includes('raw') ? 'raw' : 'infinite'),
      chunkKB: n(pan?.chunkKB, 16, 10240, dft.chunkKB),
      pool: n(pan?.pool, 1, 128, dft.pool),
      // 起播预热：缺省开，显式 false 才关
      rampUp: pan?.rampUp !== false,
    }
  }

  fastify.get('/play-mode', async (req, res) => {
    const key = String(req.query?.key || '')
    const list = await getCache(req.server)
    if (key) {
      if (!PLAY_KEYS.includes(key)) return res.code(400).send({code: 400, msg: '该网盘不支持播放模式设置'})
      const pan = list.find(x => x?.key === key)
      return res.send({code: 0, data: playView(pan, key)})
    }
    res.send({
      code: 0,
      data: PLAY_KEYS.map(k => playView(list.find(x => x?.key === k), k)),
    })
  })

  fastify.put('/play-mode', async (req, res) => {
    const b = req.body || {}
    const key = String(b.key || '')
    if (!PLAY_KEYS.includes(key)) return res.code(400).send({code: 400, msg: '该网盘不支持播放模式设置'})
    const list = await getCache(req.server)
    const cur = list.find(x => x?.key === key) || {}
    const allowed = PAN_MODES[key] || ['infinite', 'raw']
    let modes
    if (Array.isArray(b.modes)) {
      modes = allowed.filter(m => b.modes.includes(m))
      if (!modes.length) modes = normalizePlayModes(key, cur)
    } else if (b.playMode !== undefined) {
      // 兼容旧客户端只传单个 playMode
      const legacy = String(b.playMode || '').toLowerCase() === 'raw' ? 'raw' : 'infinite'
      modes = allowed.includes(legacy) ? [legacy] : normalizePlayModes(key, cur)
    } else {
      modes = normalizePlayModes(key, cur)
    }
    const patch = {
      playModes: modes,
      playMode: modes.includes('infinite') ? 'infinite' : (modes.includes('raw') ? 'raw' : 'infinite'),
      chunkKB: playView({...cur, chunkKB: b.chunkKB ?? cur.chunkKB}, key).chunkKB,
      pool: playView({...cur, pool: b.pool ?? cur.pool}, key).pool,
      rampUp: b.rampUp === undefined ? (cur.rampUp !== false) : !!b.rampUp,
    }
    let found = false
    const next = list.map(x => {
      if (x?.key === key) { found = true; return {...x, ...patch} }
      return x
    })
    if (!found) next.push({key, name: ALL_PANS.find(p => p.key === key)?.name || key, enable: true, ...patch})
    await setCache(req.server, next)
    res.send({code: 0, data: playView(next.find(x => x?.key === key), key)})
  })
}
