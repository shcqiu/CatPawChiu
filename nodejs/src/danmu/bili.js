import {TIMEOUT_NORMAL, TIMEOUT_SHORT} from '../util/timeouts.js';
import zlib from 'zlib'
import axios from 'axios'
import { getCache as getDanmuSetting } from '../website/danmu.js'
import { transformDanmu } from '../util/danmu-transform.js'
import { extractTitle, findEpisodeNumber } from '../util/danmu-utils.js'

/**
 * B 站弹幕直取（对应原上游包里的 /bili-danmu）。
 *
 * B 站源播放的是 bilibili 页面地址，播放器只认弹幕 XML，所以这里负责：
 *   url / bvid / av号 → 分P的 cid → comment.bilibili.com 的 XML → 走一遍统一后处理。
 * 拿不到就返回空 XML（播放器不会挂住），HTTP 状态仍为 200。
 */

const EMPTY_XML = '<?xml version="1.0" encoding="UTF-8"?><i/>'
const BILI_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
    Referer: 'https://www.bilibili.com/',
}

const cleanControl = (text) => String(text || '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')

/** 从各种 B 站地址里抠出 bvid / av 号 */
const parseBiliTarget = (input) => {
    const text = String(input || '').trim()
    if (!text) return {}
    const bvid = text.match(/BV[0-9A-Za-z]{10}/)
    if (bvid) return {bvid: bvid[0]}
    const avid = text.match(/\/av(\d+)/i) || text.match(/^av(\d+)$/i)
    if (avid) return {aid: avid[1]}
    if (/^\d{3,}$/.test(text)) return {aid: text}
    return {}
}

const resolveCid = async ({bvid, aid, page}) => {
    const params = bvid ? {bvid} : {aid}
    const {data} = await axios.get('https://api.bilibili.com/x/web-interface/view', {
        params,
        headers: BILI_HEADERS,
        timeout: TIMEOUT_SHORT,
    })
    if (!data || data.code !== 0 || !data.data) {
        throw new Error(data?.message || 'B 站视频信息获取失败')
    }
    const pages = Array.isArray(data.data.pages) ? data.data.pages : []
    const index = Math.max(0, Number(page || 1) - 1)
    const target = pages[index] || pages[0]
    const cid = target?.cid || data.data.cid
    if (!cid) throw new Error('B 站视频没有可用的分P')
    return {cid, pageTitle: target?.part || ''}
}

/**
 * comment.bilibili.com 返回的是裸 deflate，不带 content-encoding，
 * 所以按二进制取回来自己解，解不出来再当纯文本用。
 */
const fetchDanmuXml = async (cid) => {
    const {data} = await axios.get(`https://comment.bilibili.com/${cid}.xml`, {
        headers: BILI_HEADERS,
        responseType: 'arraybuffer',
        timeout: TIMEOUT_NORMAL,
    })
    let buffer = Buffer.from(data)
    if (buffer[0] !== 0x3c) {
        for (const inflate of [zlib.inflateRawSync, zlib.inflateSync, zlib.gunzipSync, zlib.brotliDecompressSync]) {
            try {
                const next = inflate(buffer)
                if (next && next[0] === 0x3c) {
                    buffer = next
                    break
                }
            } catch (e) {
                // 换下一种解压方式
            }
        }
    }
    return buffer.toString('utf8')
}

export const biliDanmuHandler = async (request, reply) => {
    const setting = await getDanmuSetting(request.server)
    const xmlHeaders = () => reply.header('Content-Type', 'application/xml; charset=utf-8')
    try {
        const query = request.query || {}
        let cid = query.cid ? String(query.cid).replace(/\D/g, '') : ''
        let pageTitle = ''
        if (!cid) {
            const target = parseBiliTarget(query.url || query.bvid || query.av || query.id)
            if (!target.bvid && !target.aid) {
                xmlHeaders()
                return reply.send(EMPTY_XML)
            }
            const resolved = await resolveCid({...target, page: query.p || query.page})
            cid = String(resolved.cid)
            pageTitle = resolved.pageTitle
        }
        const raw = cleanControl(await fetchDanmuXml(cid))
        if (!/<i[\s>]/.test(raw)) {
            xmlHeaders()
            return reply.send(EMPTY_XML)
        }
        const name = String(query.name || '')
        const result = transformDanmu(raw, setting, {
            title: extractTitle(name),
            fullTitle: name,
            season: null,
            episode: Number(findEpisodeNumber(query.episodeNumber ?? pageTitle)) || null,
            episodeTitle: pageTitle,
            source: 'bilibili',
        })
        reply.header('Content-Type', result.format === 'json' ? 'application/json; charset=utf-8' : 'application/xml; charset=utf-8')
        return reply.send(result.text)
    } catch (e) {
        console.error('[danmu] /bili-danmu 失败:', e?.message || e)
        xmlHeaders()
        return reply.send(EMPTY_XML)
    }
}
