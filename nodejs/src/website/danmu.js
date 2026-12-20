import axios from 'axios';
import { transformDanmu, DEFAULT_DANMU_RULES } from '../util/danmu-transform.js';
import { findEpisodeNumber } from '../util/danmu-utils.js';
// 内置弹幕服务的地址在运行时才算得准（端口/网卡），这里统一改写「内置」那一条
import { withBuiltinDanmuUrls } from '../danmu/service.js';
import {TIMEOUT_SHORT} from '../util/timeouts.js';
import {safeJsonForScript, escapeInlineScript} from '../util/html-escape.js';
import {getServiceConfig, getServiceBaseUrl} from '../danmu/config.js';
import {CDN_TAGS} from './cdn.js';

/** 弹幕配置兜底：宿主未注入 danmu、或配置里缺字段时不能让调用方拿到 undefined */
const EMPTY_DANMU = {urls: [], autoPush: false}

export const getCache = async (server) => {
  const obj = await server.db.getObjectDefault(`/danmu`, null)
  // 优先级：缓存->配置文件
  const cfg = obj || server.config?.danmu || {}
  return withBuiltinDanmuUrls({
    ...EMPTY_DANMU,
    ...DEFAULT_DANMU_RULES,
    ...cfg,
    urls: Array.isArray(cfg.urls) ? cfg.urls : [],
  }, server)
}

export const setCache = async (server, value) => {
  await server.db.push(`/danmu`, value);
}

export const removeCache = async (server) => {
  await server.db.delete(`/danmu`);
}

/** 剧名 → 手动选过的 animeId，自动匹配时优先复用（与上游源同一套做法） */
const ANIME_PREF_TTL = 30 * 24 * 60 * 60 * 1000
// node-json-db 以 / 分层，剧名里的 /（如「1/2次元」）会被拆成嵌套节点，必须编码成单段 key
const animePrefKey = (name) => encodeURIComponent(String(name))

export const getAnimePref = async (server, name) => {
  if (!name) return null
  try {
    const obj = await server.db.getObjectDefault(`/danmu/animePref/${animePrefKey(name)}`, {})
    if (!obj?.animeId || !obj?.ts) return null
    if (Date.now() - obj.ts > ANIME_PREF_TTL) return null
    return obj
  } catch (e) {
    return null
  }
}

export const setAnimePref = async (server, name, animeId) => {
  if (!name || !animeId) return
  await server.db.push(`/danmu/animePref/${animePrefKey(name)}`, {
    animeId: String(animeId),
    ts: Date.now(),
  })
}

/** 手动推送的弹幕先落在内存里：播放器随后拉本地地址时不必再去源站取一遍 */
const PUSH_TTL = 60 * 1000
const PUSH_MAX = 16
const pushCache = new Map()
let pushSeq = 0

const rememberPush = (xml) => {
  const now = Date.now()
  for (const [key, value] of pushCache) {
    if (value.expires <= now) pushCache.delete(key)
  }
  while (pushCache.size >= PUSH_MAX) {
    pushCache.delete(pushCache.keys().next().value)
  }
  const ticket = `${now}-${++pushSeq}`
  pushCache.set(ticket, {xml, expires: now + PUSH_TTL})
  return ticket
}

const takePush = (ticket) => {
  if (!ticket) return null
  const hit = pushCache.get(ticket)
  if (!hit) return null
  if (hit.expires <= Date.now()) {
    pushCache.delete(ticket)
    return null
  }
  return hit.xml
}

const EMPTY_XML = '<?xml version="1.0" encoding="UTF-8"?><i/>'
const isDanmuXml = (text) => typeof text === 'string' && /<i[\s>]/.test(text) && /<\/i\s*>/.test(text)
const cleanControl = (text) => String(text).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')

const originOfUrl = (raw) => {
  try {
    const u = new URL(String(raw || '').trim())
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.origin
  } catch (_) {
    return ''
  }
}

/**
 * 弹幕推送/代理只允许访问「配置里启用的弹幕源」域名。
 * 这两个接口对播放器/弹幕搜索页公开，如果不做白名单，任何人都能拿它当 SSRF 跳板。
 */
const isAllowedDanmuUrl = (raw, setting) => {
  const origin = originOfUrl(raw)
  if (!origin) return false
  for (const item of (Array.isArray(setting?.urls) ? setting.urls : [])) {
    if (!item || item.enabled === false) continue
    if (originOfUrl(item.address) === origin || originOfUrl(item.loopback) === origin) return true
  }
  return false
}

/** 请求弹幕源并校验跳转后的最终地址仍在白名单内 */
async function fetchDanmuSource(url, setting) {
  if (!isAllowedDanmuUrl(url, setting)) throw new Error('弹幕地址不在已配置的弹幕源列表中')
  const resp = await axios.get(url, {responseType: 'text', timeout: TIMEOUT_SHORT, maxRedirects: 3})
  const finalUrl = resp.request?.res?.responseUrl || url
  if (!isAllowedDanmuUrl(finalUrl, setting)) throw new Error('弹幕源跳转到了未授权地址')
  return resp
}

export default async function danmu(fastify) {
  fastify.get('/setting', async (req, res) => {
    res.send({
      code: 0,
      data: await getCache(req.server)
    })
  })

  fastify.put('/setting', async (req, res) => {
    await setCache(req.server, req.body)
    res.send({
      code: 0,
    })
  })

  fastify.delete('/setting', async (req, res) => {
    await removeCache(req.server)
    res.send({
      code: 0,
    })
  })

  // 记录「这部剧我选了哪个弹幕条目」，下次自动匹配优先用它
  fastify.post('/anime-pref', async (req, res) => {
    const {name, animeId} = req.body || {}
    if (!name || !animeId) {
      return res.send({code: 1, msg: '缺少 name 或 animeId'})
    }
    await setAnimePref(req.server, name, animeId)
    res.send({code: 0})
  })

  /**
   * 手动推送：先取一遍 xml 做校验，再让播放器拉本地地址。
   * 这样坏数据在推送阶段就报错，播放器不会拿到半截 xml；后处理也只走一个入口。
   */
  fastify.post('/push', async (req, res) => {
    try {
      const url = String(req.body?.url || '')
      if (!url) {
        return res.send({code: 1, message: '缺少 url'})
      }
      const setting = await getCache(req.server)
      const resp = await fetchDanmuSource(url, setting)
      const xml = cleanControl(resp.data || '')
      if (!isDanmuXml(xml)) {
        throw new Error('弹幕数据格式无效')
      }
      const count = (xml.match(/<d\b[^>]*>/g) || []).length
      if (!count) {
        throw new Error('该分集没有弹幕')
      }
      const ticket = rememberPush(xml)
      const episodeNumber = req.body?.episodeNumber !== undefined
        ? Number(req.body.episodeNumber)
        : findEpisodeNumber(String(req.body?.episodeTitle || ''))
      // 播放器可能在电视盒/手机上：推送地址必须用跨设备可达的地址，不能写死 127.0.0.1
      const local = new URL(`${getServiceBaseUrl(await getServiceConfig(req.server), req.server)}/website/danmu/proxy`)
      local.searchParams.set('url', url)
      local.searchParams.set('ticket', ticket)
      if (req.body?.name) local.searchParams.set('name', req.body.name)
      if (episodeNumber !== undefined && episodeNumber !== null && Number.isFinite(episodeNumber)) {
        local.searchParams.set('episodeNumber', String(episodeNumber))
      }

      // 记住这次选的条目，后续自动匹配优先
      if (req.body?.animeId && req.body?.name) {
        await setAnimePref(req.server, req.body.name, req.body.animeId)
      }

      messageToDart({
        action: 'danmuPush',
        opt: {url: local.toString()}
      })
      messageToDart({
        action: 'toast',
        opt: {message: `已推送 ${count} 条弹幕到播放器`, duration: 3}
      })
      res.send({code: 0, danmuCount: count})
    } catch (e) {
      messageToDart({
        action: 'toast',
        opt: {message: '弹幕推送失败，请重试', duration: 3}
      })
      res.code(502).send({code: -1, message: e?.message || '弹幕推送失败'})
    }
  })

  /** 播放器拉取的本地弹幕地址：命中 ticket 用缓存，否则现取，最后统一走一遍后处理 */
  fastify.get('/proxy', async (req, res) => {
    res.header('Content-Type', 'application/xml')
    try {
      const url = String(req.query?.url || '')
      if (!url) return res.send(EMPTY_XML)

      const setting = await getCache(req.server)
      let raw = takePush(req.query?.ticket)
      if (!raw) {
        try {
          const resp = await fetchDanmuSource(url, setting)
          raw = resp.data
        } catch (e) {
          return res.send(EMPTY_XML)
        }
      }
      if (typeof raw !== 'string') return res.send(EMPTY_XML)
      raw = cleanControl(raw)

      const name = String(req.query?.name || '')
      const ctx = {
        title: name,
        fullTitle: name,
        season: null,
        episode: req.query?.episodeNumber !== undefined ? Number(req.query.episodeNumber) : null,
        source: '',
      }
      const result = transformDanmu(raw, setting, ctx)
      res.header('Content-Type', result.format === 'json' ? 'application/json' : 'application/xml')
      res.send(result.text)
    } catch (e) {
      res.send(EMPTY_XML)
    }
  })

  fastify.get('/fe', (req, res) => {
    // 从播放页打开时自动带上当前剧名，省得手动输入
    const keyword = String(req.query?.keyword || globalThis.lastDanmuProxyName || '')
    res.type('text/html').send(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <title>弹幕搜索</title>
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        ${CDN_TAGS}
      </head>
      <body>
        <div id="app"></div>
        <script>window.__INITIAL_KEYWORD__=${safeJsonForScript(keyword)};</script>
        <script>${escapeInlineScript(globalThis.danmuBundle || '')}</script>
      </body>
    </html>
    `)
  })
}
