/**
 * 迅雷网盘短信登录（逆向自上游源）
 * 接口：/website/xunlei/{account,login-sms,login-code,logout}
 */
import axios from 'axios';
import crypto from 'crypto';
import {spaceText} from './pan-info.js';
import {TIMEOUT_NORMAL} from '../util/timeouts.js';

const ZN = {
  clientId: 'Xp6vsxz_7IYVw2BB',
  clientSecret: 'Xp6vsy4tN9toTVdMSpomVdXpRmES',
  authVersion: 'downloadprovider-25.0.6.30',
  appId: '40',
  appName: 'ANDROID-com.xunlei.downloadprovider',
  packageName: 'com.xunlei.downloadprovider',
  clientVersion: '25.0.6.30',
  sdkVersion: '513006',
  protocolVersion: '301',
  platformVersion: '10',
  deviceSignAppKey: '34a062aaa22f906fca4fefe9fb3a3021'
};
const HOST = 'xluser-ssl.xunlei.com';
const UA_SMS = `android-ok-http-client/xl-acc-sdk-3.${ZN.sdkVersion}`;
const UA_TOKEN = `${ZN.appName}/${ZN.clientVersion} netWorkType/WIFI appid/${ZN.appId} deviceName/Android_Android deviceModel/Android OSVersion/10 protocolVersion/${ZN.protocolVersion} platformVersion/${ZN.platformVersion} sdkVersion/${ZN.sdkVersion} Oauth2Client/0.9 (Linux 4_14_186-g844fd19c60e0) (JAVA 0)`;
const TOKEN_TTL = 7200;
const REFRESH_AHEAD = 300;

const md5 = s => crypto.createHash('md5').update(String(s || '')).digest('hex');
const sha1 = s => crypto.createHash('sha1').update(String(s || '')).digest('hex');
const rand = n => {
  let t = '';
  while (t.length < n) t += crypto.randomUUID().replace(/-/g, '');
  return t.slice(0, n).toLowerCase();
};
const deviceSign = id => `div101.${id}${md5(sha1(`${id}${ZN.packageName}${ZN.appId}${ZN.deviceSignAppKey}`))}`;
const errCode = (data, label) => {
  const code = Number(data?.errorCode ?? data?.error_code ?? 0);
  if (code !== 0) throw new Error(data?.errorDesc || data?.errorMessage || data?.error || `${label}：${code}`);
};

async function getState(server) {
  return await server.db.getObjectDefault('/xunlei', {});
}
async function setState(server, state) {
  await server.db.push('/xunlei', state);
}
const matchesAuth = s => s?.authVersion === ZN.authVersion && s?.authPackage === ZN.packageName && s?.authClientId === ZN.clientId;

async function ensureDevice(server) {
  const s = await getState(server);
  if (!s.deviceId || !s.deviceSign || !matchesAuth(s)) {
    s.accessToken = ''; s.refreshToken = ''; s.tokenType = ''; s.userId = '';
    s.expireTime = 0; s.smsCreditKey = ''; s.smsToken = ''; s.smsDeviceId = ''; s.smsTime = 0;
    s.deviceId = rand(32);
    s.deviceSign = deviceSign(s.deviceId);
    s.peerId = rand(32);
    s.authVersion = ZN.authVersion;
    s.authPackage = ZN.packageName;
    s.authClientId = ZN.clientId;
    await setState(server, s);
  } else if (!s.peerId) {
    s.peerId = rand(32);
    await setState(server, s);
  }
  return s;
}

function smsBody(dev, seq) {
  return {
    protocolVersion: ZN.protocolVersion, sequenceNo: seq, platformVersion: ZN.platformVersion,
    isCompressed: '0', appid: ZN.appId, clientVersion: ZN.clientVersion, peerID: dev.peerId || '',
    appName: ZN.appName, sdkVersion: ZN.sdkVersion, devicesign: dev.deviceSign || '',
    netWorkType: 'WIFI', providerName: 'NONE', deviceModel: 'Android', deviceName: 'Android_Android',
    OSVersion: '10', hl: 'zh-CN', creditkey: ''
  };
}
const smsHeaders = () => ({ 'content-type': 'application/json;charset=utf-8', 'user-agent': UA_SMS });
const tokenHeaders = dev => ({ 'content-type': 'application/json;charset=utf-8', 'user-agent': UA_TOKEN, 'x-device-id': dev?.deviceId || '', 'x-client-id': ZN.clientId });

async function saveToken(server, data) {
  if (data?.error) throw new Error(data.error_description || data.error || '迅雷登录失败');
  const s = await ensureDevice(server);
  s.accessToken = data.access_token || '';
  s.refreshToken = data.refresh_token || s.refreshToken || '';
  s.tokenType = data.token_type || s.tokenType || '';
  s.userId = data.user_id || data.sub || s.userId || '';
  s.expireTime = Date.now() + Number(data.expires_in || TOKEN_TTL) * 1000;
  await setState(server, s);
  return { user_id: s.userId, expire_at: s.expireTime };
}

async function refreshToken(server, force = false, post = axios.post) {
  const s = await getState(server);
  if (!s.accessToken) return false;
  if (!force && Number(s.expireTime || 0) - REFRESH_AHEAD * 1000 > Date.now()) return true;
  if (!s.refreshToken) return false;
  try {
    const r = await post(`https://${HOST}/v1/auth/token`, {
      client_id: ZN.clientId, client_secret: ZN.clientSecret,
      grant_type: 'refresh_token', refresh_token: s.refreshToken
    }, { headers: tokenHeaders(s), timeout: TIMEOUT_NORMAL, validateStatus: () => true });
    if (r.status < 200 || r.status >= 300 || r.data?.error) return false;
    await saveToken(server, r.data);
    return true;
  } catch { return false; }
}

async function accountInfo(server) {
  await refreshToken(server, false);
  const s = await getState(server);
  const loggedIn = !!(s.accessToken && Number(s.expireTime || 0) > Date.now() + REFRESH_AHEAD * 1000 && matchesAuth(s));
  return {
    username: s.mobile || '', password: '', loggedIn, needsVerification: false,
    userId: s.userId || '', tokenExpiresAt: Number(s.expireTime || 0)
  };
}

async function sendSms(server, phoneRaw) {
  const dev = await ensureDevice(server);
  const mobile = String(phoneRaw || '').replace(/\s+/g, '').replace(/^\+?86/, '');
  if (!/^1\d{10}$/.test(mobile)) throw new Error('请输入正确的迅雷手机号');
  dev.mobile = mobile;
  const body = smsBody(dev, '1000003');
  body.mobile = mobile;
  body.register = '0';
  const r = await axios.post(`https://${HOST}/xluser.core.login/v3/sendsms`, body, {
    headers: smsHeaders(), timeout: TIMEOUT_NORMAL, validateStatus: () => true
  });
  errCode(r.data, '迅雷验证码发送失败');
  dev.smsCreditKey = r.data?.creditkey || '';
  dev.smsToken = r.data?.token || '';
  dev.smsDeviceId = r.data?.deviceid || r.data?.deviceId || '';
  dev.smsTime = Date.now();
  await setState(server, dev);
  return { mobile, token: dev.smsToken };
}

async function loginCode(server, phoneRaw, code) {
  const s = await getState(server);
  const smsCode = String(code || '').trim();
  // 上游源 gLn 的手机号取自服务端 storage（发短信时保存），不以请求 body 为准
  const mobile = s.mobile || String(phoneRaw || '').replace(/\s+/g, '').replace(/^\+?86/, '');
  if (!mobile) throw new Error('请输入手机号');
  if (!s.mobile) throw new Error('请先发送迅雷短信验证码');
  if (!smsCode) throw new Error('请输入迅雷短信验证码');
  const body = smsBody(s, '1000004');
  body.mobile = mobile;
  body.creditkey = s.smsCreditKey || '';
  body.token = s.smsToken || '';
  body.smsCode = smsCode;
  body.register = '0';
  if (s.smsDeviceId) body.devicesign = s.smsDeviceId;
  const r = await axios.post(`https://${HOST}/xluser.core.login/v3/smslogin`, body, {
    headers: smsHeaders(), timeout: TIMEOUT_NORMAL, validateStatus: () => true
  });
  errCode(r.data, '迅雷短信登录失败');
  const sessionId = r.data?.sessionID || r.data?.session_id || '';
  if (!sessionId) throw new Error('迅雷短信登录失败：没有返回登录令牌');
  const dev = await ensureDevice(server);
  const tokenRes = await axios.post(`https://${HOST}/v1/auth/signin/token`, {
    client_id: ZN.clientId, client_secret: ZN.clientSecret,
    provider: 'access_end_point_token', signin_token: sessionId
  }, { headers: tokenHeaders(dev), timeout: TIMEOUT_NORMAL, validateStatus: () => true });
  if (tokenRes.status < 200 || tokenRes.status >= 300 || tokenRes.data?.error) {
    throw new Error(tokenRes.data?.error_description || tokenRes.data?.error || '迅雷登录令牌换取失败');
  }
  return await saveToken(server, tokenRes.data);
}

export default async function xunlei(fastify) {
  fastify.get('/account', async (req, res) => {
    try { res.send({ code: 0, data: await accountInfo(req.server) }); }
    catch (e) { res.status(500).send({ code: -1, message: e?.message || '查询失败' }); }
  });

  // 账号状态：昵称（手机号）/ 会员 / 容量
  fastify.post('/check', async (req, res) => {
    const empty = {valid: false, nickname: '', vip: '', space: ''};
    try {
      const info = await accountInfo(req.server);
      if (!info.loggedIn) return res.send({code: 0, data: empty});
      const s = await getState(req.server);
      const out = {valid: true, nickname: info.username || '', vip: '', space: ''};
      // 本地 accessToken 只是「没到自然过期时间」，不代表服务端还认。
      // 迅雷吊销令牌后 /about 返回 401 + error_code:16，必须据此判失效，
      // 否则令牌未到过期时间却被吊销时会一直显示「已登录」。
      try {
        const r = await axios.get('https://api-pan.xunlei.com/drive/v1/about', {
          headers: {'User-Agent': UA_TOKEN, Authorization: `Bearer ${s.accessToken}`},
          timeout: 10000, validateStatus: () => true,
        });
        const d = r.data || {};
        const denied = r.status === 401 || r.status === 403 || d.error_code === 16 || d.errorCode === 16;
        if (denied) {
          return res.send({code: 0, data: {...empty, error: '登录已失效，请重新登录'}});
        }
        if (r.status === 200) {
          const vipInfo = d.vip_info || d.vipInfo || {};
          if (vipInfo && (vipInfo.is_vip || vipInfo.isVip)) out.vip = 'VIP';
          const cap = d.quota || d.capacity || {};
          out.space = spaceText(cap.used ?? cap.use, cap.limit ?? cap.total ?? cap.size);
        }
      } catch (e) {
        // 联网探活自身异常（超时/网络抖动）不算失效，保留本地判定，避免误伤
      }
      res.send({code: 0, data: out});
    } catch (e) {
      res.send({code: 0, data: {...empty, error: e?.message || '验证失败'}});
    }
  });

  fastify.post('/login-sms', async (req, res) => {
    try {
      const phone = String(req.body?.phone || req.body?.username || '').trim();
      if (!phone) return res.send({ code: -1, message: '请输入手机号' });
      const info = await sendSms(req.server, phone);
      res.send({ code: 0, data: { sent: true, verifyKey: info.token } });
    } catch (e) { res.status(500).send({ code: -1, message: e?.message || '发送失败' }); }
  });

  fastify.post('/login-code', async (req, res) => {
    try {
      const phone = String(req.body?.phone || req.body?.username || '').trim();
      const smsCode = String(req.body?.smsCode || '').trim();
      const verifyKey = String(req.body?.verifyKey || '').trim();
      if (!phone) return res.send({ code: -1, message: '请输入手机号' });
      if (!smsCode) return res.send({ code: -1, message: '请输入验证码' });
      if (!verifyKey) return res.send({ code: -1, message: '验证码已失效，请重新发送' });
      const data = await loginCode(req.server, phone, smsCode);
      res.send({ code: 0, data: { loggedIn: true, userId: data.user_id, tokenExpiresAt: data.expire_at } });
    } catch (e) { res.status(500).send({ code: -1, message: e?.message || '登录失败' }); }
  });

  fastify.post('/logout', async (req, res) => {
    try {
      // 上游源 _sr：只清 token，保留设备信息（deviceId/deviceSign/peerId），下次登录免重新生成设备签名
      const s = await getState(req.server);
      s.accessToken = ''; s.refreshToken = ''; s.tokenType = ''; s.userId = '';
      s.expireTime = 0; s.captchaToken = ''; s.smsCreditKey = '';
      s.smsToken = ''; s.smsDeviceId = ''; s.smsTime = 0;
      await setState(req.server, s);
      res.send({ code: 0, message: '已退出登录' });
    } catch (e) { res.status(500).send({ code: -1, message: e?.message || '退出失败' }); }
  });
}
