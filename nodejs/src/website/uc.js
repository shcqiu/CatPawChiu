import axios from "axios";
import qrcode from "qrcode";
import CryptoJS from "crypto-js";
import {getCookieArray} from "../util/misc.js";
import {emptyStatus, memberText, pickCookie, spaceText, staleStatus} from './pan-info.js';
import {findLegacyCookie, getCredential, legacyValue, setCredential} from '../util/credential-store.js';
import {TIMEOUT_NORMAL} from '../util/timeouts.js';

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
  // 稳定键优先；旧版本用 config.uc.cookie 的 MD5 当 key，配置默认值一变就找不到
  return await getCredential(server, 'pan/uc/cookie', async () => {
    const oldKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(server.config.uc.cookie)).toString()
    return (await legacyValue(server, 'uc', oldKey)) || (await findLegacyCookie(server, 'uc'))
  })
}

export const setCache = async (server, value) => {
  await setCredential(server, 'pan/uc/cookie', value)
  // 双写旧键，回退旧版本也不丢
  const oldKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(server.config.uc.cookie)).toString()
  await server.db.push(`/uc/${oldKey}`, value);
}

export const getUtCache = async (server) => {
  const utObj = await server.db.getObjectDefault(`/uc`, {})
  if (utObj.ut) return utObj.ut
  // 旧版本按 config.uc.ut 的 MD5 存的，读一次兼容
  const legacyKey = CryptoJS.enc.Hex.stringify(CryptoJS.MD5(String(server.config?.uc?.ut || 'ut'))).toString()
  return utObj[legacyKey] ?? ''
}

/** ut 固定落在 /uc/ut（与上游一致），不再依赖用户在配置里填的占位值 */
export const setUtCache = async (server, value) => {
  await server.db.push(`/uc/ut`, value);
}

/** UC 的 ut 是一串 base64 风格的短令牌，请求 /file 时由服务端直接回在响应体里 */
const pickUt = (text) => {
  const str = String(text || '').trim()
  if (/^[A-Za-z0-9+/_-]{32,2048}={0,2}$/.test(str)) return str
  const hit = str.match(/["']([A-Za-z0-9+/_-]{32,2048}={0,2})["']/)
  return hit ? hit[1] : ''
}

/**
 * 上游的做法：ut 不需要用户手填（也不买机器码），
 * 拿当前 cookie 请求一次 /file，把响应体里的令牌取出来落库即可。
 */
export const refreshUt = async (server, cookieText) => {
  const cookie = cookieText || await getCache(server)
  try {
    const resp = await axios.get(`https://pc-api.uc.cn/1/clouddrive/file`, {
      headers: {
        'User-Agent': UA,
        Cookie: cookie,
        referer: 'https://drive.uc.cn',
      },
      responseType: 'text',
      validateStatus: () => true,
      timeout: TIMEOUT_NORMAL,
      // 本机代理会把 UC 请求重定向成死循环，必须直连
      proxy: false,
    })
    const ut = pickUt(resp.data)
    if (ut) {
      await setUtCache(server, ut)
      return ut
    }
  } catch (e) {
    console.error('UC ut 自动获取失败:', e?.message)
  }
  return ''
}

export default async function uc(fastify) {
  fastify.get('/qrcode', async (req, res) => {
    let qrcodeData = await axios.get(`https://api.open.uc.cn/cas/ajax/getTokenForQrcodeLogin?client_id=381&v=1.2&request_id=${Date.now()}`, {
      headers: {
        'User-Agent': UA,
        "referer": 'https://drive.uc.cn',
      },
      proxy: false,
    });
    cookies = getCookieArray(qrcodeData.headers["set-cookie"]);
    token = qrcodeData.data.data.members.token;

    const qrcodeUrl = `https://su.uc.cn/1_n0ZCv?uc_param_str=dsdnfrpfbivesscpgimibtbmnijblauputogpintnwktprchmt&token=${token}&client_id=381&uc_biz_str=S%3Acustom%7CC%3Atitlebar_fix`;
    const qrcodeImageBuffer = await qrcode.toBuffer(qrcodeUrl, {width: 300, height: 300})
    res.send(qrcodeImageBuffer)
  })

  fastify.post('/cookie', (req, res) => {
    axios.get(`https://api.open.uc.cn/cas/ajax/getServiceTicketByQrcodeToken?__t=${Date.now()}&token=${token}&client_id=381&v=1.2&request_id=${Date.now()}`, { proxy: false })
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
        const response = await axios.get(`https://drive.uc.cn/account/info?st=${data.members.service_ticket}&fr=pc&platform=pc`,{
          headers: {
            "User-Agent": UA,
            Cookie: cookies.join(''),
            "referer": 'https://drive.uc.cn',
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
        const response = await axios.post("https://pc-api.uc.cn/1/clouddrive/transfer/upload/pdir?pr=UCBrowser&fr=pc", {}, {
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
    // 保存 cookie 后立刻用 cookie 自动换一次 ut，省得等到播放时才补
    const ut = await refreshUt(req.server, req.body.cookie)
    res.send({
      code: 0,
      utAuto: !!ut,
    })
  })

  fastify.get('/ut', async (req, res) => {
    res.send({
      code: 0,
      data: await getUtCache(req.server)
    })
  })

  // 账号状态：昵称 / 会员 / 容量（UC 与夸克同源接口，走 pc-api.uc.cn）
  fastify.post('/check', async (req, res) => {
    const cookie = pickCookie(req.body, await getCache(req.server))
    if (!cookie) return res.send({code: 0, data: emptyStatus()})
    const headers = {
      'User-Agent': UA,
      Cookie: cookie,
      referer: 'https://drive.uc.cn',
    }
    try {
      // 1) member 只取会员/容量并拿 __puus 续期；它有自动续期假活现象，不作登录判据
      let memberData = null
      let liveCookie = cookie
      try {
        const r = await axios.get('https://pc-api.uc.cn/1/clouddrive/member?pr=UCBrowser&fr=pc&uc_param_str=&fetch_subscribe=true&_ch=home&fetch_identity=true', {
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
      // 2) file/sort 是实际列目录接口，必须真登录 —— 权威判据（失效返回 401/31001）
      let fileOk = false
      let fileDenied = false
      try {
        const f = await axios.get('https://pc-api.uc.cn/1/clouddrive/file/sort', {
          headers: {...headers, Cookie: liveCookie},
          params: {pr: 'UCBrowser', fr: 'pc', pdir_fid: '0', _page: 1, _size: 1,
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
      // 3) 判定：file/sort 明确拒绝 -> 失效；成功 -> 有效；网络异常时退回 member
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
        const info = await axios.get('https://pc-api.uc.cn/1/clouddrive/account/info?pr=UCBrowser&fr=pc&uc_param_str=', {
          headers: {...headers, Cookie: liveCookie}, timeout: 10000, validateStatus: () => true, proxy: false,
        })
        const nick = info.data?.data?.nickname
        if (nick) out.nickname = nick
      } catch {}
      // 顺便把 ut 补一次，登录后第一次播放不用再等
      try { await refreshUt(req.server, cookie) } catch {}
      res.send({code: 0, data: out})
    } catch (e) {
      res.send({code: 0, data: emptyStatus(e?.message || '验证失败')})
    }
  })
}
