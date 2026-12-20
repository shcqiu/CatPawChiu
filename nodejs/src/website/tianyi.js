import axios from 'axios';
import {Cloud, initCloud} from '../util/cloud.js';
import {emptyStatus, spaceText, staleStatus} from './pan-info.js';
import {TIMEOUT_NORMAL} from '../util/timeouts.js';

const UA = 'Mozilla/5.0 (Linux; U; Android 11; KB2000 Build/RP1A.201005.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.136 Mobile Safari/537.36 Ecloud/9.0.6 Android/30 clientId/538135150693412 clientModel/KB2000 clientChannelId/qq proVersion/1.0.6';

export const getCache = async (server, key) => {
  const obj = await server.db.getObjectDefault(`/tyi`, {})
  return obj?.[key] || ''
}

export const setCache = async (server, key, value) => {
  await server.db.push(`/tyi/${key}`, value);
}

/** 拿可用 cookie：优先已存的，没有就用账号密码登一次 */
async function ensureCookie(server) {
  await initCloud({server})
  let cookie = String(await getCache(server, 'cloud_cookie') || '')
  if (cookie) return cookie
  if (!(await getCache(server, 'cloud_account')) || !(await getCache(server, 'cloud_password'))) return ''
  await Cloud.init()
  return String(await getCache(server, 'cloud_cookie') || '')
}

export default async function tianyi(fastify) {
  fastify.get('/account', async (req, res) => {
    const username = await getCache(req.server, 'cloud_account')
    const password = await getCache(req.server, 'cloud_password')
    res.send({
      code: 0,
      data: {
        username,
        password,
      }
    })
  })

  fastify.put('/account', async (req, res) => {
    await setCache(req.server, 'cloud_account', req.body.username)
    await setCache(req.server, 'cloud_password', req.body.password)
    // 账号换了要重新登，清掉旧 cookie
    await setCache(req.server, 'cloud_cookie', '')
    res.send({
      code: 0,
    })
  })

  // 账号状态：昵称 / 容量（天翼没有稳定的会员标识，会员字段留空）
  fastify.post('/check', async (req, res) => {
    try {
      let cookie = await ensureCookie(req.server)
      if (!cookie) return res.send({code: 0, data: emptyStatus()})
      const headers = {Cookie: cookie, 'User-Agent': UA, Accept: 'application/json;charset=UTF-8'}
      let size = await axios.get('https://cloud.189.cn/api/portal/getUserSizeInfo.action', {
        headers, timeout: TIMEOUT_NORMAL, validateStatus: () => true,
      })
      let cap = size.data?.cloudCapacityInfo
      if ((size.status !== 200 || !cap) && (await getCache(req.server, 'cloud_account'))) {
        // Cookie 失效时自动重登一次，不再把旧 Cookie 当有效配置。
        await setCache(req.server, 'cloud_cookie', '')
        await initCloud({server: req.server})
        await Cloud.init()
        cookie = String(await getCache(req.server, 'cloud_cookie') || '')
        if (cookie) {
          size = await axios.get('https://cloud.189.cn/api/portal/getUserSizeInfo.action', {
            headers: {...headers, Cookie: cookie}, timeout: TIMEOUT_NORMAL, validateStatus: () => true,
          })
          cap = size.data?.cloudCapacityInfo
        }
      }
      if (!cookie || size.status !== 200 || !cap) return res.send({code: 0, data: staleStatus('登录态已失效，请重新保存账号密码')})
      let nickname = ''
      try {
        const u = await axios.get('https://cloud.189.cn/api/portal/v2/getUserBriefInfo.action', {
          headers, timeout: 10000, validateStatus: () => true,
        })
        const d = u.data || {}
        nickname = d.nickName || d.nickname || d.loginName || ''
      } catch {}
      res.send({
        code: 0,
        data: {
          valid: true,
          nickname,
          vip: '',
          space: spaceText(cap.usedSize, cap.totalSize),
        },
      })
    } catch (e) {
      res.send({code: 0, data: emptyStatus(e?.message || '验证失败')})
    }
  })
}