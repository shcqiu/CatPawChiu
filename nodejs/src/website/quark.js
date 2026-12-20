import axios from "axios";
import qrcode from "qrcode";
import CryptoJS from "crypto-js";
import {getCookieArray} from "../util/misc.js";
import {emptyStatus, memberText, pickCookie, spaceText, staleStatus} from './pan-info.js';
import {findLegacyCookie, getCredential, legacyValue, setCredential} from '../util/credential-store.js';

const UA = "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/72.0.3626.81 Safari/537.36 SE 2.X MetaSr 1.0"

/** 用 member 下发的 __puus 续期（与播放链路一致），避免把「可续期」Cookie 误判为失效 */
const mergePuus = (cookie, setCookie) => {
  if (!setCookie) return cookie
  const joined = (Array.isArray(setCookie) ? setCookie : [setCookie]).join(';;;')
  const m = joined.match(/__puus=([^;]+)/)
  if (!m) return cookie
  const str = String(cookie || '')
  return /__puus=[^;]+/.test(str)
    ? str.replace(/__puus=[^;]+/, `__puus=${m[1]}`)
    : str.replace(/;?\s*$/, '') + `;__puus=${m[1]};`
}

let cookies = []
let token = null

export const getCache = async (server) => {
  // 固定键 + 旧 MD5 键自动迁移，避免升级/默认配置变化后 Cookie “消失”
  return await getCredential(server, 'pan/quark/cookie', async () => {
    const oldKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(server.config.quark.cookie)).toString()
    return (await legacyValue(server, 'quark', oldKey)) || (await findLegacyCookie(server, 'quark'))
  })
}

export const setCache = async (server, value) => {
  await setCredential(server, 'pan/quark/cookie', value)
  const oldKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(server.config.quark.cookie)).toString()
  await server.db.push(`/quark/${oldKey}`, value);
}

export default async function quark(fastify) {
  fastify.get('/qrcode', async (req, res) => {
    let qrcodeData = await axios.get("https://uop.quark.cn/cas/ajax/getTokenForQrcodeLogin?client_id=532&v=1.2", {
      headers: {
        'User-Agent': UA,
      },
      proxy: false,
    });
    cookies = getCookieArray(qrcodeData.headers["set-cookie"]);
    token = qrcodeData.data.data.members.token;

    const qrcodeUrl = "https://su.quark.cn/4_eMHBJ?token=" + token + "&client_id=532&ssb=weblogin&uc_param_str=&uc_biz_str=S%3Acustom%7COPT%3ASAREA%400%7COPT%3AIMMERSIVE%401%7COPT%3ABACK_BTN_STYLE%400";
    const qrcodeImageBuffer = await qrcode.toBuffer(qrcodeUrl, {width: 300, height: 300})
    res.send(qrcodeImageBuffer)
  })

  fastify.post('/cookie', (req, res) => {
    axios.get(`https://uop.quark.cn/cas/ajax/getServiceTicketByQrcodeToken?client_id=532&v=1.2&token=${token}`, { proxy: false })
      .then((response) => {
        if (response.data.status === 2000000) {
          return {
            data: response.data.data,
            cookies,
          }
        } else {
          return Promise.reject(new Error(`service_ticket获取失败: ${response.data.message}`));
        }
      })
      .then(async ({data, cookies}) => {
        const response = await axios.get(`https://pan.quark.cn/account/info?st=${data.members.service_ticket}&fr=pc&platform=pc`,{
          headers: {
            "User-Agent": UA,
            Cookie: cookies.join('')
          },
          proxy: false,
        })
        if (response.headers["set-cookie"]) {
          return cookies.concat(getCookieArray(response.headers["set-cookie"]))
        } else {
          return Promise.reject(new Error(`个人Pus获取失败：${response.data.message}`))
        }
      })
      .then(async (cookies) => {
        const response = await axios.get("https://drive-pc.quark.cn/1/clouddrive/share/sharepage/dir?pr=ucpro&fr=pc&uc_param_str=&aver=1", {
          headers: {
            "User-Agent": UA,
            Cookie: cookies.join('')
          },
          proxy: false,
        })
        if (response.headers["set-cookie"]) {
          res.send({
            code: 0,
            data: cookies.concat(getCookieArray(response.headers["set-cookie"])).join(''),
          })
        } else {
          return Promise.reject(new Error(`个人Puus获取失败：${response.data.message}`))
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

  // 账号状态：昵称 / 会员 / 容量（对齐上游源）
  fastify.post('/check', async (req, res) => {
    const cookie = pickCookie(req.body, await getCache(req.server))
    if (!cookie) return res.send({code: 0, data: emptyStatus()})
    const headers = {
      'User-Agent': `${UA} QuarkPC/6.9.1.868`,
      Referer: 'https://pan.quark.cn/',
      Cookie: cookie,
    }
    try {
      // 1) member 只用来取会员/容量，并通过 set-cookie 拿续期后的 __puus。
      //    注意：member 有 __puus 自动续期机制，Cookie 已失效时它仍可能返回 200 + 有效 data（假活），
      //    所以它绝不能作为登录判据，只提供展示信息。
      let memberData = null
      let liveCookie = cookie
      try {
        const r = await axios.get('https://drive-pc.quark.cn/1/clouddrive/member?pr=ucpro&fr=pc&uc_param_str=&fetch_subscribe=true&_ch=home&fetch_identity=true', {
          headers, timeout: 10000, validateStatus: () => true, proxy: false,
        })
        const d = r.data?.data
        const apiCode = Number(r.data?.code ?? r.data?.status ?? 0)
        if (r.status === 200 && d && (!apiCode || apiCode === 0 || apiCode === 200)
            && (d.member_type !== undefined || d.total_capacity !== undefined || d.nickname)) {
          memberData = d
          liveCookie = mergePuus(cookie, r.headers?.['set-cookie'])
        }
      } catch {}
      // 2) file/sort 是实际播放列目录用的接口，必须真登录才能拿到数据 —— 作为权威判据。
      //    失效时明确返回 HTTP 401 / code 31001。
      let fileOk = false
      let fileDenied = false
      try {
        const f = await axios.get('https://drive-pc.quark.cn/1/clouddrive/file/sort', {
          headers: {...headers, Cookie: liveCookie},
          params: {pr: 'ucpro', fr: 'pc', pdir_fid: '0', _page: 1, _size: 1,
                   _fetch_total: 1, _sort: 'file_type:asc,updated_at:desc'},
          timeout: 10000, validateStatus: () => true, proxy: false,
        })
        const st = Number(f.data?.status ?? f.data?.code ?? 0)
        // file/sort 必须真登录才能访问：没明确拒绝 + HTTP 200 即视为登录态通
        if (f.status === 401 || st === 401 || st === 31001) fileDenied = true
        else if (f.status === 200 && (!st || st === 200)) fileOk = true
      } catch {}
      // 续期后的 cookie 写回，和播放链路保持一致
      if (liveCookie !== cookie) { try { await setCache(req.server, liveCookie) } catch {} }
      // 3) 判定：file/sort 明确拒绝 -> 失效；成功 -> 有效；网络异常拿不到结论时退回 member 结果。
      const valid = fileOk || (!fileDenied && !!memberData)
      if (!valid) return res.send({code: 0, data: staleStatus()})
      const d = memberData || {}
      const out = {
        valid: true,
        nickname: '',
        vip: memberText(d.member_type, d.exp_at),
        space: spaceText(d.use_capacity, d.total_capacity),
      }
      try {
        const info = await axios.get('https://pan.quark.cn/account/info?fr=pc&platform=pc', {
          headers: {...headers, Cookie: liveCookie}, timeout: 10000, validateStatus: () => true, proxy: false,
        })
        const nick = info.data?.data?.nickname
        if (nick) out.nickname = nick
      } catch {}
      res.send({code: 0, data: out})
    } catch (e) {
      res.send({code: 0, data: emptyStatus(e?.message || '验证失败')})
    }
  })
}