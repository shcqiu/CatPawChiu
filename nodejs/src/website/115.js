import axios from "axios";
import qrcode from "qrcode";
import CryptoJS from "crypto-js";
import {getCookieArray} from "../util/misc.js";
import {emptyStatus, pickCookie, spaceText, staleStatus} from './pan-info.js';
import {findLegacyCookie, getCredential, legacyValue, setCredential} from '../util/credential-store.js';

const UA = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/72.0.3626.81 Safari/537.36 SE 2.X MetaSr 1.0"

let qrData = {}

export const getCache = async (server) => {
  return await getCredential(server, 'pan/115/cookie', async () => {
    const oldKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(server.config.y115.cookie)).toString()
    return (await legacyValue(server, 'y115', oldKey)) || (await findLegacyCookie(server, 'y115'))
  })
}

export const setCache = async (server, value) => {
  await setCredential(server, 'pan/115/cookie', value)
  const oldKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(server.config.y115.cookie)).toString()
  await server.db.push(`/y115/${oldKey}`, value);
}

export default async function y115(fastify) {
  fastify.get('/qrcode', async (req, res) => {
    const response = await axios.get(`https://qrcodeapi.115.com/api/1.0/web/1.0/token`, {
      "User-Agent": UA,
      "referer": 'https://115.com/',
    });
    qrData = response.data.data;

    const qrcodeImageBuffer = await qrcode.toBuffer(qrData.qrcode, {width: 300, height: 300})
    res.send(qrcodeImageBuffer)
  })

  fastify.post('/cookie', (req, res) => {
    axios.get(`https://qrcodeapi.115.com/get/status/?_=${parseInt(Date.now() / 1000)}&sign=${qrData.sign}&time=${qrData.time}&uid=${qrData.uid}`, {
      "User-Agent": UA,
      "referer": 'https://115.com/'
    })
      .then((response) => {
        if (response.data.data.status === 2) {
          return Promise.resolve()
        } else {
          return Promise.reject(new Error(`扫码状态检测失败: ${response.data.message}`));
        }
      })
      .then(async () => {
        const params = new URLSearchParams({
          account: qrData.uid,
          app: 'android'
        });
        const response = await axios.post(`https://passportapi.115.com/app/1.0/android/1.0/login/qrcode`, params, {
          headers: {
            "User-Agent": UA,
            "referer": 'https://115.com/',
          }
        })
        if (response.data.state === 1) {
          res.send({
            code: 0,
            data: getCookieArray(response.headers["set-cookie"]).join('')
          })
        } else {
          return Promise.reject(new Error(`登录失败：${response.data.message}`))
        }
      })
      .catch(e => {
        console.error(e)
        res.send({
          code: -1,
          message: e?.message || '扫码登录失败'
        })
      })
  })

  fastify.get('/cookie', async (req, res) => {
    res.send({
      code: 0,
      data: await getCache(req.server)
    })
  })

  fastify.put('/cookie', async (req, res) => {
    await setCache(req.server, req.body.cookie)
    res.send({
      code: 0,
    })
  })

  // 账号状态：昵称 / 会员 / 容量（对齐上游源：my.115.com nav + files/index_info）
  fastify.post('/check', async (req, res) => {
    const cookie = pickCookie(req.body, await getCache(req.server))
    if (!cookie) return res.send({code: 0, data: emptyStatus()})
    const headers = {'User-Agent': UA, Referer: 'https://115.com/', Cookie: cookie}
    try {
      const r = await axios.get(`https://my.115.com/?ct=ajax&ac=nav&_=${parseInt(Date.now() / 1000)}`, {
        headers, timeout: 10000, validateStatus: () => true,
      })
      const d = r.data || {}
      if (!(r.status === 200 && d.state === true && d.data)) {
        return res.send({code: 0, data: staleStatus()})
      }
      const u = d.data
      let vip = '非会员'
      if (u.vip === 1) {
        if (u.forever === 1) vip = '永久VIP'
        else if (u.expire) {
          const dt = new Date(Number(u.expire) * 1000)
          vip = `VIP·${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}到期`
        } else vip = 'VIP'
      }
      const out = {valid: true, nickname: u.user_name || '', vip, space: ''}
      try {
        const s = await axios.get('https://webapi.115.com/files/index_info', {
          headers, timeout: 10000, validateStatus: () => true,
        })
        const si = s.data?.data?.space_info
        if (s.status === 200 && si) {
          out.space = spaceText(si.all_use?.size, si.all_total?.size)
            || `${si.all_use?.size_format || '?'}/${si.all_total?.size_format || '?'}`
        }
      } catch {}
      res.send({code: 0, data: out})
    } catch (e) {
      res.send({code: 0, data: emptyStatus(e?.message || '验证失败')})
    }
  })
}