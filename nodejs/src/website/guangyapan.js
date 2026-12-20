/**
 * 光鸭云盘扫码登录（OAuth Device Code）
 * 逆向自上游源：account.guangyapan.com
 */
import axios from 'axios';
import qrcode from 'qrcode';
import crypto from 'crypto';
import {spaceText} from './pan-info.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36';
const CLIENT_ID = 'aMe-8VSlkrbQXpUR';
const SCOPE = 'user';
const GRANT_DEVICE = 'urn:ietf:params:oauth:grant-type:device_code';
const API = 'https://account.guangyapan.com';

let deviceId = null;
let deviceCode = null;

function newDeviceId() {
  try {
    return crypto.randomBytes(16).toString('hex');
  } catch {
    return '0123456789abcdef0123456789abcdef';
  }
}

function headers(devId) {
  return {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Client-Id': CLIENT_ID,
    'X-Client-Version': '0.0.1',
    'X-Device-Id': devId,
    'X-Device-Model': 'chrome%2F147.0.0.0',
    'X-Device-Name': 'PC-Chrome',
    'X-Device-Sign': `wdi10.${devId}xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`,
    'X-Net-Work-Type': 'NONE',
    'X-OS-Version': 'Win32',
    'X-Platform-Version': '1',
    'X-Protocol-Version': '301',
    'X-Provider-Name': 'NONE',
    'X-SDK-Version': '9.0.2'
  };
}

async function getCache(server) {
  const obj = await server.db.getObjectDefault('/guangyapan', {});
  return obj.cookie || '';
}

async function setCache(server, value) {
  await server.db.push('/guangyapan/cookie', value);
}

export default async function guangyapan(fastify) {
  fastify.get('/qrcode', async (req, res) => {
    try {
      deviceId = newDeviceId();
      const r = await axios.post(`${API}/v1/auth/device/code`,
        { scope: SCOPE, client_id: CLIENT_ID },
        { headers: headers(deviceId), validateStatus: () => true });
      const data = r.data || {};
      const code = data.device_code;
      const url = data.verification_uri_complete || data.verification_url;
      if (!code || !url) {
        throw new Error(data.error_description || data.message || `status=${r.status}`);
      }
      deviceCode = code;
      res.send(await qrcode.toBuffer(url, { width: 300, height: 300 }));
    } catch (e) {
      res.status(500).send({ code: -1, message: '生成二维码失败: ' + e.message });
    }
  });

  fastify.post('/cookie', async (req, res) => {
    try {
      const dev = deviceId;
      const code = deviceCode;
      if (!dev || !code) {
        return res.send({ code: -1, message: '会话已过期，请重新生成二维码' });
      }
      const r = await axios.post(`${API}/v1/auth/token`,
        { grant_type: GRANT_DEVICE, device_code: code, client_id: CLIENT_ID },
        { headers: headers(dev), validateStatus: () => true });
      const data = r.data || {};
      if (r.status >= 400) {
        const err = String(data.error || '').toLowerCase();
        if (['authorization_pending', 'slow_down'].includes(err)) {
          return res.send({ code: 1, message: '等待扫码...' });
        }
        if (err === 'access_denied') {
          return res.send({ code: -1, message: '用户取消扫码' });
        }
        if (err.includes('expired') || err === 'invalid_grant') {
          return res.send({ code: -1, message: '二维码已过期' });
        }
        return res.send({ code: 1, message: '等待扫码...' });
      }
      const refresh = String(data.refresh_token || data.refreshToken || '').trim();
      const access = String(data.access_token || data.accessToken || '').trim();
      if (!refresh && !access) {
        return res.send({ code: -1, message: '获取 token 失败' });
      }
      const token = refresh || access;
      await setCache(req.server, token);
      res.send({ code: 0, data: token });
    } catch (e) {
      res.send({ code: -1, message: e?.message || '扫码登录失败' });
    }
  });

  fastify.get('/cookie', async (req, res) => {
    res.send({ code: 0, data: await getCache(req.server) });
  });

  fastify.put('/cookie', async (req, res) => {
    await setCache(req.server, req.body.cookie);
    res.send({ code: 0 });
  });

  fastify.post('/check', async (req, res) => {
    const cookie = String(req.body?.cookie || '').trim() || (await getCache(req.server));
    if (!cookie) return res.send({ code: 0, data: { valid: false, nickname: '', vip: '', space: '' } });
    try {
      const dev = newDeviceId();
      const r = await axios.post(`${API}/v1/auth/token`,
        { grant_type: 'refresh_token', refresh_token: cookie, client_id: CLIENT_ID },
        { headers: headers(dev), validateStatus: () => true, timeout: 10000 });
      const data = r.data || {};
      const access = String(data.access_token || data.accessToken || '').trim();
      if (!access) return res.send({ code: 0, data: { valid: false, nickname: '', vip: '', space: '', error: '登录已失效，请重新扫码' } });
      const h = headers(dev);
      h.Authorization = `Bearer ${access}`;
      const me = await axios.get(`${API}/v1/user/me`, { headers: h, timeout: 10000, validateStatus: () => true });
      const u = me.data?.data || me.data || {};
      // refresh_token 能换到 access_token 不等于账号可用：/user/me 401 或空壳时必须判失效
      const okUser = me.status === 200 && !!(u && (u.id || u.uid || u.name || u.nickname));
      if (!okUser) return res.send({ code: 0, data: { valid: false, nickname: '', vip: '', space: '', error: '登录已失效，请重新扫码' } });
      const mt = String(u.member_type || u.vip_type || u.memberType || '').toUpperCase();
      let vip = '非会员';
      if (mt && !['NONE', '0', 'FREE', 'NORMAL'].includes(mt)) vip = mt.includes('SVIP') ? 'SVIP' : 'VIP';
      const space = spaceText(u.use_capacity ?? u.used_capacity ?? u.used_space,
        u.total_capacity ?? u.total_space ?? u.capacity);
      res.send({ code: 0, data: { valid: true, nickname: u.name || u.nickname || '', vip, space } });
    } catch (e) {
      res.send({ code: 0, data: { valid: false, nickname: '', vip: '', space: '', error: e?.message || '验证失败' } });
    }
  });
}
