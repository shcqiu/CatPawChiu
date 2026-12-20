import axios from 'axios';
import {emptyStatus, spaceText, staleStatus} from './pan-info.js';
import {TIMEOUT_FAST, TIMEOUT_NORMAL} from '../util/timeouts.js';
import {safeJsonForScript, escapeHtml} from '../util/html-escape.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

export const getCache = async (server, key) => {
  const obj = await server.db.getObjectDefault(`/pan123`, {})
  return obj?.[key] || ''
}

export const setCache = async (server, key, value) => {
  await server.db.push(`/pan123/${key}`, value);
}

/** 取有效登录态：先看已存的 JWT 有没有过期，过期或没有就用账号密码重新登 */
async function getAuth(server, force = false) {
  const saved = String(await getCache(server, 'pan_auth') || '')
  if (!force && saved) {
    try {
      const payload = JSON.parse(Buffer.from(saved.split('.')[1], 'base64').toString('utf8'))
      if (Number(payload.exp) * 1000 > Date.now() + 60 * 1000) return saved
    } catch {}
  }
  const passport = await getCache(server, 'pan_passport')
  const password = await getCache(server, 'pan_password')
  if (!passport || !password) return ''
  const r = await axios.post('https://login.123pan.com/api/user/sign_in', {
    passport, password, remember: true,
  }, {
    headers: {
      'User-Agent': UA,
      'Content-Type': 'application/json',
      'App-Version': '43',
      Referer: 'https://login.123pan.com/centerlogin?redirect_url=https%3A%2F%2Fwww.123684.com&source_page=website',
    },
    timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false,
  })
  if (r.status >= 400 || Number(r.data?.code) !== 200 || !r.data?.data?.token) {
    throw new Error(r.data?.message || `123 登录服务返回异常（HTTP ${r.status}）`)
  }
  const token = String(r.data.data.token)
  await setCache(server, 'pan_auth', token)
  return token
}

const OPENLIST_API = 'https://api.oplist.org.cn';
const LITEPAN_API = 'https://oauth.litepan.top';
const tokenData = data => {
  const d = data?.data?.token_data || data?.token_data || data?.data || data || {};
  return {
    accessToken: String(d.access_token || d.accessToken || d.accessTokenStr || '').trim(),
    refreshToken: String(d.refresh_token || d.refreshToken || '').trim(),
    expiresIn: d.expires_in || d.expiresIn || '',
  };
};
const remoteError = (data, fallback) => data?.message || data?.detail || data?.error_description || data?.error || data?.text || fallback;
const normalizeOAuthUrl = value => {
  const url = String(value || '').trim();
  try {
    const parsed = new URL(url);
    // 与上游一致：旧授权域名统一转到当前 yun.123pan.com，避免部分网络下 410。
    if (parsed.hostname === 'www.123pan.com' && parsed.pathname === '/auth') parsed.hostname = 'yun.123pan.com';
    return parsed.toString();
  } catch { return url; }
};
const saveOpenToken = async (server, data) => {
  const token = tokenData(data);
  if (token.accessToken) await setCache(server, 'open_access_token', token.accessToken);
  if (token.refreshToken) await setCache(server, 'open_refresh_token', token.refreshToken);
  if (token.expiresIn) await setCache(server, 'open_expires_in', String(token.expiresIn));
  return token;
};

export default async function pan123(fastify) {
  fastify.get('/account', async (req, res) => {
    const username = await getCache(req.server, 'pan_passport')
    const password = await getCache(req.server, 'pan_password')
    const accessToken = await getCache(req.server, 'open_access_token')
    const refreshToken = await getCache(req.server, 'open_refresh_token')
    res.send({
      code: 0,
      data: {username, password, accessToken, refreshToken}
    })
  })

  fastify.put('/account', async (req, res) => {
    await setCache(req.server, 'pan_passport', req.body.username)
    await setCache(req.server, 'pan_password', req.body.password)
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'accessToken')) await setCache(req.server, 'open_access_token', String(req.body.accessToken || '').trim())
    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'refreshToken')) await setCache(req.server, 'open_refresh_token', String(req.body.refreshToken || '').trim())
    // 账号变了，旧的 JWT 不能再用
    await setCache(req.server, 'pan_auth', '')
    res.send({
      code: 0,
    })
  })

  // 上游同款 OAuth：授权页由第三方托管，令牌回写本项目。
  fastify.get('/oauth/openlist/redirect', async (req, res) => {
    try {
      const r = await axios.get(`${OPENLIST_API}/123cloud/requests`, {params: {server_use: 'true'}, timeout: TIMEOUT_NORMAL,
        validateStatus: () => true, proxy: false, headers: {Accept: 'application/json'}});
      const url = normalizeOAuthUrl(r.data?.text || r.data?.data?.oauth_url || r.data?.oauth_url);
      if (r.status >= 400 || !url) throw new Error(remoteError(r.data, `OpenList 授权请求失败：${r.status}`));
      res.type('text/html; charset=utf-8').send(`<!doctype html><meta charset="utf-8"><title>正在连接授权服务</title><p>正在跳转到 123 云盘授权页…</p><script>location.replace(${safeJsonForScript(url)});</script><p><a href="${escapeHtml(url)}">点此继续</a></p>`);
    } catch (e) { res.code(500).type('text/html; charset=utf-8').send(`授权启动失败：${String(e?.message || e).replace(/[<>&]/g, '')}`); }
  });
  fastify.post('/oauth/openlist/refresh', async (req, res) => {
    const refreshToken = await getCache(req.server, 'open_refresh_token');
    if (!refreshToken) return res.send({code: 1, message: '请先填写或获取 123 Open refresh_token'});
    try {
      const r = await axios.get(`${OPENLIST_API}/123cloud/renewapi`, {params: {apps_types: '123cloud_oa', refresh_ui: 'true', server_use: 'true'},
        timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false, headers: {Accept: 'application/json'}});
      if (r.status >= 400) throw new Error(remoteError(r.data, `OpenList 刷新 Token 失败：${r.status}`));
      const token = await saveOpenToken(req.server, r.data);
      if (!token.accessToken) throw new Error(remoteError(r.data, 'OpenList 未返回 access_token'));
      res.send({code: 0, data: {hasAccessToken: true, hasRefreshToken: !!token.refreshToken, expiresIn: token.expiresIn}});
    } catch (e) { res.send({code: 1, message: e?.message || '刷新失败'}); }
  });
  fastify.get('/oauth/litepan/redirect', async (req, res) => {
    try {
      const r = await axios.post(`${LITEPAN_API}/api/oauth/start`, {driver_type: '123云盘Open', server_use: true, callback_url: `${LITEPAN_API}/callback-popup`},
        {timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false, headers: {'Content-Type': 'application/json', Accept: 'application/json'}});
      const d = r.data?.data || {};
      const sessionId = String(d.session_id || d.sessionId || '').trim();
      const url = normalizeOAuthUrl(d.oauth_url || d.oauthUrl);
      if (r.status >= 400 || r.data?.success === false || !sessionId || !url) throw new Error(remoteError(r.data, 'LitePan 授权启动失败'));
      await setCache(req.server, 'litepan_oauth_session_id', sessionId);
      res.type('text/html; charset=utf-8').send(`<!doctype html><meta charset="utf-8"><title>正在连接授权服务</title><p>正在跳转到 123 云盘授权页…</p><script>location.replace(${safeJsonForScript(url)});</script><p><a href="${escapeHtml(url)}">点此继续</a></p>`);
    } catch (e) { res.code(500).type('text/html; charset=utf-8').send(`授权启动失败：${String(e?.message || e).replace(/[<>&]/g, '')}`); }
  });
  fastify.get('/oauth/litepan/status/latest', async (req, res) => {
    const sessionId = await getCache(req.server, 'litepan_oauth_session_id');
    if (!sessionId) return res.send({code: 0, data: {status: 'idle', error: ''}});
    try {
      const r = await axios.get(`${LITEPAN_API}/api/oauth/status/${encodeURIComponent(sessionId)}`, {timeout: 10000,
        validateStatus: () => true, proxy: false, headers: {Accept: 'application/json'}});
      if (r.status >= 400 || r.data?.success === false) throw new Error(remoteError(r.data, 'LitePan 状态查询失败'));
      const d = r.data?.data || {};
      if (d.status !== 'success') return res.send({code: 0, data: {status: d.status || 'pending', error: d.error || d.message || ''}});
      const token = await saveOpenToken(req.server, d);
      if (!token.accessToken) throw new Error('LitePan 授权成功但未返回 access_token');
      try {
        await axios.post(`${LITEPAN_API}/api/oauth/confirm-received/${encodeURIComponent(sessionId)}`, null,
          {timeout: TIMEOUT_FAST, validateStatus: () => true, proxy: false, headers: {Accept: 'application/json'}});
      } catch {}
      await setCache(req.server, 'litepan_oauth_session_id', '');
      res.send({code: 0, data: {status: 'success', hasAccessToken: true, hasRefreshToken: !!token.refreshToken, expiresIn: token.expiresIn}});
    } catch (e) { res.send({code: 0, data: {status: 'error', error: e?.message || '授权失败'}}); }
  });
  fastify.post('/oauth/litepan/refresh', async (req, res) => {
    const refreshToken = await getCache(req.server, 'open_refresh_token');
    if (!refreshToken) return res.send({code: 1, message: '请先填写或获取 123 Open refresh_token'});
    try {
      const r = await axios.post(`${LITEPAN_API}/api/oauth/refresh`, {driver_type: '123云盘Open', refresh_token: refreshToken},
        {timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false, headers: {'Content-Type': 'application/json', Accept: 'application/json'}});
      if (r.status >= 400 || r.data?.success === false) throw new Error(remoteError(r.data, 'LitePan 刷新 Token 失败'));
      const token = await saveOpenToken(req.server, r.data);
      if (!token.accessToken) throw new Error('LitePan 未返回 access_token');
      res.send({code: 0, data: {hasAccessToken: true, hasRefreshToken: !!token.refreshToken, expiresIn: token.expiresIn}});
    } catch (e) { res.send({code: 1, message: e?.message || '刷新失败'}); }
  });

  // 账号状态：昵称 / 会员 / 容量（账号密码登录后查 user/info）
  fastify.post('/check', async (req, res) => {
    try {
      const auth = await getAuth(req.server)
      if (!auth) return res.send({code: 0, data: emptyStatus()})
      const r = await axios.get('https://www.123684.com/api/user/info', {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json, text/plain, */*',
          platform: 'web',
          'App-Version': '3',
          Authorization: `Bearer ${auth}`,
        },
        timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false,
      })
      const d = r.data?.data
      if (r.status !== 200 || Number(r.data?.code) !== 0 || !d) {
        // 旧 JWT 被服务端撤销时自动用账号密码重登一次，再验证，避免用户反复手动保存。
        if (await getCache(req.server, 'pan_passport') && await getCache(req.server, 'pan_password')) {
          const fresh = await getAuth(req.server, true)
          if (fresh) {
            const retry = await axios.get('https://www.123684.com/api/user/info', {
              headers: {
                'User-Agent': UA, Accept: 'application/json, text/plain, */*', platform: 'web',
                'App-Version': '3', Authorization: `Bearer ${fresh}`,
              },
              timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false,
            })
            if (retry.status === 200 && Number(retry.data?.code) === 0 && retry.data?.data) {
              const x = retry.data.data
              const total = Number(x.SpacePermanent ?? x.space_permanent ?? 0) + Number(x.SpaceTemp ?? x.space_temp ?? 0)
              const vipLevel = Number(x.VipLevel ?? x.vip_level ?? (x.Vip ? 1 : 0))
              return res.send({code: 0, data: {
                valid: true, nickname: x.Nickname || x.nickname || x.Passport || x.passport || '',
                vip: vipLevel > 0 ? (vipLevel >= 2 ? 'SVIP' : 'VIP') : '非会员',
                space: spaceText(x.SpaceUsed ?? x.space_used, total || x.SpaceTotal || x.space_total),
              }})
            }
          }
        }
        return res.send({code: 0, data: staleStatus('123 登录已失效，请重新保存账号密码')})
      }
      const total = Number(d.SpacePermanent ?? d.space_permanent ?? 0) + Number(d.SpaceTemp ?? d.space_temp ?? 0)
      const vipLevel = Number(d.VipLevel ?? d.vip_level ?? (d.Vip ? 1 : 0))
      res.send({
        code: 0,
        data: {
          valid: true,
          nickname: d.Nickname || d.nickname || d.Passport || d.passport || '',
          vip: vipLevel > 0 ? (vipLevel >= 2 ? 'SVIP' : 'VIP') : '非会员',
          space: spaceText(d.SpaceUsed ?? d.space_used, total || d.SpaceTotal || d.space_total),
        },
      })
    } catch (e) {
      res.send({code: 0, data: emptyStatus(e?.message || '验证失败')})
    }
  })
}