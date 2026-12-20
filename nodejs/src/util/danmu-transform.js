/**
 * 弹幕数据后处理（移植自上游/上游 runtime 的 danmu 处理链）
 *
 * 原始弹幕可能是：
 *   - 标准 XML：  <i><d p="time,mode,size,color,...">文本</d></i>
 *   - 弹幕 API JSON：{comments:[{p, m, like}]} / {danmuku:[[time,type,color,?,text]]}
 *   - B 站 JSON：  [{progress, mode, content}]
 *   - 裸数组：     [{timepoint, ct, color, content}]
 *
 * 统一解析成内部结构后依次执行：
 *   屏蔽词 → 按分钟合并去重 → 点赞数显示 → 数量上限 → 顶/底转滚动 → 颜色转换 → 时间偏移
 * 最后按时间排序并输出 xml / json。
 */

/** 规则默认值：与配置面板字段一一对应 */
export const DEFAULT_DANMU_RULES = {
  blockedWords: '',
  groupMinute: 1,
  danmuLimit: 0,
  convertTopBottomToScroll: false,
  convertColor: 'default',
  colorPool: '',
  gradientChance: 0,
  gradientColors: 'bilibili',
  likeSwitch: true,
  danmuOffset: '',
  danmuOutputFormat: 'xml',
}

const WHITE = 16777215
const MAX_COLOR = 16777215

/** 渐变皮肤，颜色值用 0xRRGGBB；不认识的皮肤回退 bilibili */
const GRADIENT_SKINS = {
  bilibili: [0xfb7299, 0x23ade5, 0xa0d8ef],
  sweet: [0xff9a9e, 0xfecfef, 0xffd9a0],
  cyber: [0x00f0ff, 0x8a2be2, 0xff2fd0],
  sunset: [0xff7e5f, 0xfeb47b, 0xffd56b],
  ocean: [0x2e3192, 0x1bffff, 0x74ebd5],
  mint: [0x43e97b, 0x38f9d7, 0xa8ff78],
  rainbow: [0xff5e5b, 0xffb400, 0x42e695, 0x3bb2b8, 0x7f7fd5],
}

/** 把任意输入统一成 p 属性里的段数组；返回 null 表示这条不合法 */
function normalizeItem(item, index, defaultSource) {
  if (!item) return null

  let time
  let mode = 1
  let color = WHITE
  let text = ''
  let parts = null
  let like = 0
  let colorV2

  if (typeof item === 'string') {
    return null
  }

  if (typeof item.p === 'string') {
    // 标准 xml / dandanplay json：p = "time,mode,size,color,..."
    parts = item.p.split(',')
    time = parseFloat(parts[0])
    mode = parseInt(parts[1], 10)
    if (parts.length === 4) {
      color = parseInt(parts[2], 10)
    } else if (parts.length >= 8) {
      color = parseInt(parts[3], 10)
    } else {
      color = parseInt(parts[3], 10) || parseInt(parts[2], 10)
    }
    text = item.m
    like = Number(item.like) || 0
    colorV2 = item.color_v2
  } else if (item.progress !== undefined && item.content !== undefined) {
    // B 站 json
    time = Number(item.progress) / 1000
    mode = Number(item.mode) || 1
    color = Number(item.color) || WHITE
    text = item.content
    like = Number(item.like) || 0
  } else if (item.timepoint !== undefined && item.content !== undefined) {
    // 弹弹play danmuku 数组转出来的对象
    time = parseFloat(item.timepoint)
    const MODE_MAP = {right: 1, top: 4, bottom: 5}
    mode = MODE_MAP[item.ct] !== undefined ? MODE_MAP[item.ct] : Number(item.ct) || 0
    color = Number(item.color) || WHITE
    text = item.content
  } else {
    return null
  }

  if (!Number.isFinite(time) || time < 0) return null
  if (typeof text !== 'string') text = String(text == null ? '' : text)
  if (!text.trim()) return null
  if (!Number.isFinite(mode) || mode <= 0) mode = 1
  if (!Number.isFinite(color) || color < 0 || color > MAX_COLOR) color = WHITE

  return {
    cid: index + 1,
    time,
    mode,
    color,
    text,
    like,
    colorV2,
    source: item._sourceLabel || defaultSource || '',
    parts,
  }
}

/** 把一条内部结构写回 p 属性字符串（只改时间/模式/颜色，其余段原样保留） */
function buildP(item) {
  const time = Number(item.time).toFixed(2)
  const parts = Array.isArray(item.parts) ? item.parts.slice() : null

  if (parts && parts.length > 0) {
    parts[0] = time
    if (parts.length > 1) parts[1] = String(item.mode)
    const colorIndex = parts.length === 4 ? 2 : parts.length >= 8 ? 3 : (parts[3] !== undefined ? 3 : 2)
    if (parts[colorIndex] !== undefined) parts[colorIndex] = String(item.color)
    return parts.join(',')
  }
  return [time, item.mode, item.color].join(',')
}

/** 解析任意弹幕数据，返回内部结构数组 */
export function parseDanmu(raw, {source = ''} = {}) {
  if (!raw) return []
  let list = raw

  if (typeof raw === 'string') {
    const text = raw.trim()
    // 弹幕 API 也能直接给 JSON 字符串
    if (text.startsWith('{') || text.startsWith('[')) {
      try {
        return parseDanmu(JSON.parse(text), {source})
      } catch (e) {
        // 解析失败按 XML 处理
      }
    }
    // XML：宽松匹配 p 属性与文本
    const items = []
    const re = /<d\b[^>]*\bp="([^"]*)"[^>]*>([\s\S]*?)<\/d>/g
    let m
    while ((m = re.exec(raw)) !== null) {
      items.push({p: m[1], m: decodeXml(m[2])})
    }
    list = items
  } else if (raw && Array.isArray(raw.comments)) {
    list = raw.comments
  } else if (raw && Array.isArray(raw.danmuku)) {
    const MODE_MAP = {right: 1, top: 4, bottom: 5}
    list = raw.danmuku.map((it) => ({
      timepoint: it[0],
      ct: MODE_MAP[it[1]] !== undefined ? MODE_MAP[it[1]] : 1,
      color: it[2] ? parseInt(String(it[2]).replace('#', ''), 16) : WHITE,
      content: it[4],
    }))
  } else if (!Array.isArray(list)) {
    return []
  }

  const out = []
  for (let i = 0; i < list.length; i++) {
    const item = normalizeItem(list[i], i, source)
    if (item) out.push(item)
  }
  return out
}

function decodeXml(text) {
  if (!text) return ''
  return String(text)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&')
}

function escapeXmlText(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeXmlAttr(text) {
  return escapeXmlText(text).replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

/** 屏蔽词：英文逗号 / 中文逗号分隔，支持 /正则/flags，其余按字面量 */
export function parseBlockedWords(input) {
  if (!input || typeof input !== 'string') return []
  const raw = input.replace(/，/g, ',')
  const tokens = []
  let buf = ''
  let i = 0
  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '/') {
      // 试着从当前位置读一个 /regex/flags
      let j = i + 1
      let end = -1
      while (j < raw.length) {
        if (raw[j] === '\\') {
          j += 2
          continue
        }
        if (raw[j] === '/') {
          end = j
          break
        }
        j++
      }
      if (end > i + 1) {
        let flags = ''
        let k = end + 1
        while (k < raw.length && /[a-z]/i.test(raw[k])) {
          flags += raw[k]
          k++
        }
        const nextChar = raw[k]
        if (nextChar === undefined || nextChar === ',' || nextChar === ' ') {
          buf += raw.slice(i, k)
          i = k
          continue
        }
      }
    }
    if (ch === ',') {
      if (buf.trim()) tokens.push(buf.trim())
      buf = ''
      i++
      continue
    }
    buf += ch
    i++
  }
  if (buf.trim()) tokens.push(buf.trim())

  return tokens.map((token) => {
    const m = token.match(/^\/([\s\S]+)\/([a-z]*)$/)
    if (m) {
      try {
        return new RegExp(m[1], m[2].replace(/[gy]/g, ''))
      } catch (e) {
        // 无效正则按字面量处理
      }
    }
    return new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  })
}

/** 按 N 分钟合并同一时间窗内的重复文本：保留最早一条，重复次数追加 “ xN” */
export function dedupeByMinute(list, groupMinute) {
  const minute = Number(groupMinute) || 0
  if (minute <= 0) {
    return list.slice().sort((a, b) => a.time - b.time)
  }
  const buckets = new Map()
  for (const item of list) {
    const key = Math.floor(item.time / (minute * 60))
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key).push(item)
  }
  const out = []
  for (const items of buckets.values()) {
    const merged = new Map()
    for (const item of items) {
      const text = String(item.text || '').replace(/\s+[xX]\s*\d+$/, '').trim()
      if (!merged.has(text)) {
        merged.set(text, {...item, count: 0, sources: new Set()})
      }
      const cur = merged.get(text)
      cur.count += 1
      cur.time = Math.min(cur.time, item.time)
      cur.like += Number(item.like) || 0
      if (item.source) {
        String(item.source)
          .split(/[&＆]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((s) => cur.sources.add(s))
      }
    }
    for (const [text, item] of merged) {
      const sources = Array.from(item.sources)
      const divisor = Math.max(1, sources.length)
      const count = Math.max(1, Math.round(item.count / divisor))
      const label = sources.join('＆')
      let p = buildP(item)
      // 只有多源合并时才有必要把来源写进 p 的第 4 段，单源保留原样（dandanplay 的第 4 段是用户标识）
      if (label && sources.length > 1 && Array.isArray(item.parts) && item.parts.length === 4) {
        p = item.parts.slice(0, 3).join(',') + `,[${label}]`
      }
      out.push({
        ...item,
        text: count > 1 ? `${text}\u200Ax\u200A${count}` : text,
        p,
        parts: p.split(','),
      })
    }
  }
  return out.sort((a, b) => a.time - b.time)
}

/** 点赞数：≥5 才显示，1k / 1w 缩写，带 🔥 / ♡ */
export function applyLikeBadge(list) {
  const LOW_BASE = new Set(['[hanjutv]', '[sohu]', '[bilibili1]', '[migu]'])
  return list.map((item) => {
    const like = Number(item.like) || 0
    if (like < 5) return item
    const tag = (String(item.source || '').match(/[[［]([^\]］]+)[\]］]/) || [])[1] || ''
    const tagText = `[${tag}]`
    const base = tagText.includes('韩小圈') || tagText.includes('极速版') || LOW_BASE.has(tagText) ? 100 : 1000
    const icon = like >= base ? '🔥' : '️♡'
    let num
    if (like >= 10000) num = (like / 10000).toFixed(1) + 'w'
    else if (like >= 1000) num = (like / 1000).toFixed(1) + 'k'
    else num = String(like)
    return {...item, text: `${item.text}\u200A${icon}${num}`, like: 0}
  })
}

/** 数量上限：按 k 计，超过时按时间均匀抽样，保留整体分布 */
export function limitCount(list, limitK) {
  const limit = Math.max(0, Number(limitK) || 0) * 1000
  if (!limit || list.length <= limit) return list
  const step = list.length / limit
  const out = []
  for (let i = 0; i < limit; i++) {
    out.push(list[Math.floor(i * step)])
  }
  return out
}

/** 颜色池解析：十进制，逗号分隔 */
export function parseColorPool(input) {
  const list = String(input || '')
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= MAX_COLOR)
  return list.length > 0 ? list : [WHITE]
}

/** 渐变色带：支持皮肤名或十进制颜色列表 */
export function parseGradientColors(input) {
  const raw = String(input || '').trim()
  if (!raw) return GRADIENT_SKINS.bilibili
  const key = raw.toLowerCase()
  if (GRADIENT_SKINS[key]) return GRADIENT_SKINS[key]
  const nums = raw
    .split(',')
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isFinite(n) && n >= 0 && n <= MAX_COLOR)
  return nums.length >= 2 ? nums : GRADIENT_SKINS.bilibili
}

function lerpColor(from, to, ratio) {
  const ch = (shift) => {
    const a = (from >> shift) & 0xff
    const b = (to >> shift) & 0xff
    return Math.round(a + (b - a) * ratio)
  }
  return (ch(16) << 16) | (ch(8) << 8) | ch(0)
}

/** 用 0~1 的进度在色带上取色 */
function sampleGradient(colors, ratio) {
  if (!colors || colors.length === 0) return WHITE
  if (colors.length === 1) return colors[0]
  const pos = Math.min(Math.max(ratio, 0), 1) * (colors.length - 1)
  const idx = Math.min(Math.floor(pos), colors.length - 2)
  return lerpColor(colors[idx], colors[idx + 1], pos - idx)
}

/** 顶/底弹幕转滚动、颜色统一 / 上色 */
export function convertStyle(list, rules) {
  const toScroll = !!rules.convertTopBottomToScroll
  const mode = String(rules.convertColor || 'default')
  if (!toScroll && mode !== 'white' && mode !== 'color') return list

  const pool = parseColorPool(rules.colorPool)
  const gradient = parseGradientColors(rules.gradientColors)
  const gradientChance = Math.min(Math.max(Number(rules.gradientChance) || 0, 0), 100) / 100
  let scrollCount = 0
  let colorCount = 0
  let gradientCount = 0

  const out = list.map((item) => {
    let touched = false
    let nextMode = item.mode
    let nextColor = item.color

    if (toScroll && (item.mode === 4 || item.mode === 5)) {
      nextMode = 1
      scrollCount++
      touched = true
    }
    if (mode === 'white' && nextColor !== WHITE) {
      nextColor = WHITE
      colorCount++
      touched = true
    }
    if (mode === 'color' && nextColor === WHITE && item.colorV2 === undefined) {
      let picked = pool[Math.floor(Math.random() * pool.length)]
      if (gradientChance > 0 && Math.random() < gradientChance) {
        picked = sampleGradient(gradient, (item.time % 60) / 60)
        gradientCount++
      }
      if (picked !== nextColor) {
        nextColor = picked
        colorCount++
        touched = true
      }
    }
    if (!touched) return item
    const next = {...item, mode: nextMode, color: nextColor}
    next.parts = buildP(next).split(',')
    return next
  })

  out.stats = {scrollCount, colorCount, gradientCount}
  return out
}

/** 标题归一：去空白、标点、全角符号，小写，便于偏移规则匹配 */
function normalizeTitle(text) {
  return String(text || '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[·・:：\-—_.,，。!！?？'"“”‘’()（）[\]【】<>《》\/\\|]/g, '')
}

/** 解析时间偏移配置 */
export function parseOffsetRules(input) {
  if (!input || typeof input !== 'string') return []
  return input
    .replace(/，/g, ',')
    .split(',')
    .map((chunk) => {
      const raw = chunk.trim()
      if (!raw) return null
      const colon = raw.lastIndexOf(':')
      if (colon === -1) return null
      const head = raw.slice(0, colon).trim()
      const tail = raw.slice(colon + 1).trim()
      if (!head || tail === '') return null
      const offset = parseFloat(tail)
      if (!Number.isFinite(offset)) return null

      let usePercent = false
      let body = head
      if (body.endsWith('%')) {
        usePercent = true
        body = body.slice(0, -1).trim()
      }

      let sources = null
      let matchAll = false
      const at = body.lastIndexOf('@')
      if (at !== -1) {
        const srcRaw = body.slice(at + 1).trim().toLowerCase()
        body = body.slice(0, at).trim()
        if (srcRaw === 'all' || srcRaw === '*') {
          matchAll = true
        } else {
          sources = srcRaw
            .split('&')
            .map((s) => s.trim())
            .filter(Boolean)
          if (sources.length === 0) return null
        }
      }

      const m = body.match(/^(.*?)\/([SE]\d+)(?:\/([SE]\d+))?$/i)
      const anime = m ? m[1].trim() : body.trim()
      if (!anime) return null
      const season = m ? parseInt(m[2].slice(1), 10) : null
      const episode = m && m[3] ? parseInt(m[3].slice(1), 10) : null

      return {anime, season, episode, sources, matchAll, offset, usePercent, raw}
    })
    .filter(Boolean)
}

/** 按剧名/季/集/来源挑一条偏移规则 */
export function pickOffsetRule(rules, ctx = {}) {
  if (!Array.isArray(rules) || rules.length === 0) return null
  const anime = normalizeTitle(ctx.title)
  const fullTitle = normalizeTitle(ctx.fullTitle)
  if (!anime) return null

  const ctxSources = new Set()
  if (ctx.source) {
    String(ctx.source)
      .split('&')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .forEach((s) => ctxSources.add(s))
  }

  const stages = [
    {season: true, episode: true},
    {season: true, episode: false},
    {season: false, episode: false},
  ]

  for (const stage of stages) {
    let bySource = null
    let byAll = null
    let byPlain = null
    for (const rule of rules) {
      const ruleTitle = normalizeTitle(rule.anime)
      if (ruleTitle !== anime && !(fullTitle && ruleTitle === fullTitle)) continue
      if (stage.episode) {
        if (!rule.season || !rule.episode) continue
        if (rule.season !== Number(ctx.season) || rule.episode !== Number(ctx.episode)) continue
      } else if (stage.season) {
        if (!rule.season || rule.episode) continue
        if (rule.season !== Number(ctx.season)) continue
      } else if (rule.season || rule.episode) {
        continue
      }
      if (rule.sources) {
        if (ctxSources.size > 0 && rule.sources.some((s) => ctxSources.has(s))) {
          if (!bySource) bySource = rule
        }
      } else if (rule.matchAll) {
        byAll = rule
      } else {
        byPlain = rule
      }
    }
    if (bySource) return bySource
    if (byAll) return byAll
    if (byPlain) return byPlain
  }
  return null
}

/** 应用时间偏移；正数延后、负数提前，% 模式按时长缩放 */
export function applyOffset(list, rule, ctx = {}) {
  if (!rule || !Array.isArray(list) || list.length === 0) return list
  const usePercent = rule.usePercent === true
  const duration = Number(ctx.videoDuration) || 0
  const scale = usePercent && duration > 0 ? (duration + rule.offset) / duration : null
  if (usePercent && scale === null) return list

  return list.map((item) => {
    let time = scale !== null ? item.time * scale : item.time + rule.offset
    time = Math.max(0, time)
    time = Number(time.toFixed(2))
    const next = {...item, time}
    next.parts = buildP(next).split(',')
    return next
  })
}

function toXml(list) {
  const rows = list.map((item) => {
    const p = buildP(item)
    return `    <d p="${escapeXmlAttr(p)}">${escapeXmlText(item.text)}</d>`
  })
  return `<?xml version="1.0" encoding="UTF-8"?>\n<i>\n${rows.join('\n')}\n</i>`
}

function toJson(list, meta = {}) {
  return JSON.stringify({
    code: 0,
    success: true,
    count: list.length,
    title: meta.title || '',
    episodeTitle: meta.episodeTitle || '',
    comments: list.map((item) => ({cid: item.cid, p: buildP(item), m: item.text})),
  })
}

function toJsonList(list, meta = {}) {
  return {
    code: 0,
    success: true,
    count: list.length,
    title: meta.title || '',
    episodeTitle: meta.episodeTitle || '',
    comments: list.map((item) => ({cid: item.cid, p: buildP(item), m: item.text})),
  }
}

/**
 * 一次性完成全部处理
 * @param {string|object|array} raw 原始弹幕
 * @param {object} rules 规则（缺省字段走默认值）
 * @param {object} ctx {title, fullTitle, season, episode, source, videoDuration, episodeTitle}
 * @returns {{text:string, count:number, stats:object}} text 按 format 输出（xml 或 json 字符串）
 */
export function transformDanmu(raw, rules = {}, ctx = {}) {
  const cfg = {...DEFAULT_DANMU_RULES, ...(rules || {})}
  let list = parseDanmu(raw, {source: ctx.source || ''})
  const stats = {original: list.length, filtered: 0, deduped: 0, limited: 0, color: 0, scroll: 0, gradient: 0}

  const blockers = parseBlockedWords(cfg.blockedWords)
  if (blockers.length > 0) {
    const before = list.length
    list = list.filter((item) => !blockers.some((re) => re.test(item.text)))
    stats.filtered = before - list.length
  }

  const beforeDedupe = list.length
  list = dedupeByMinute(list, cfg.groupMinute)
  stats.deduped = beforeDedupe - list.length

  if (cfg.likeSwitch) list = applyLikeBadge(list)

  const beforeLimit = list.length
  list = limitCount(list, cfg.danmuLimit)
  stats.limited = beforeLimit - list.length

  list = convertStyle(list, cfg)
  if (list.stats) {
    stats.color = list.stats.colorCount
    stats.scroll = list.stats.scrollCount
    stats.gradient = list.stats.gradientCount
  }

  const offsetRule = pickOffsetRule(parseOffsetRules(cfg.danmuOffset), ctx)
  if (offsetRule) list = applyOffset(list, offsetRule, ctx)

  list.sort((a, b) => a.time - b.time)
  stats.count = list.length
  stats.offset = offsetRule ? {rule: offsetRule.raw, seconds: offsetRule.offset, percent: offsetRule.usePercent} : null

  const format = String(cfg.danmuOutputFormat || 'xml').toLowerCase()
  const text = format === 'json' ? toJson(list, ctx) : toXml(list)
  return {text, list, count: list.length, stats, format}
}

export {toJsonList, toXml}
