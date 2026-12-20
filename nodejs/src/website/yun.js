/**
 * 移动云盘登录管理（逆向自上游源）
 * 支持 authorization 本地解析、有效期校验、自动续期
 * 接口：/website/yun/{cookie,check,refresh}
 */
import axios from 'axios';
import crypto from 'crypto';
import {TIMEOUT_NORMAL, TIMEOUT_SLOW} from '../util/timeouts.js';

const SMS_BASE = 'https://user-njs.yun.139.com/user';
const SMS_VERSION = '7.17.4';
const SMS_CLIENT_TYPE = 670;
const SMS_CPID = 292;
const SMS_APP_VERSION = 'mCloud_4.3.0_536';
const SMS_DEVICE = `||9|${SMS_VERSION}|chrome||0||windows 10||zh-CN|||`;
const SMS_AES_KEY = Buffer.from('h7DLzCTAjn+altjy2a9E9FSt7AC6pmx1', 'utf8');
const md5 = s => crypto.createHash('md5').update(String(s)).digest('hex');
const sha1 = s => crypto.createHash('sha1').update(String(s)).digest('hex');
const clean = s => String(s || '').trim();
const apiError = (data, fallback = '移动云盘接口请求失败') => {
  const code = String(data?.code ?? data?.status ?? data?.resultCode ?? data?.resultcode ?? '');
  const text = data?.message || data?.msg || data?.desc || data?.resultDesc || data?.errorMessage || fallback;
  const err = new Error(code ? `${text}（${code}）` : text);
  err.yidongCode = code;
  err.yidongData = data?.data;
  return err;
};
const parseResult = data => {
  const code = String(data?.code ?? data?.status ?? data?.resultCode ?? data?.resultcode ?? '');
  if (data?.success === false || (code && code !== '0' && code !== '0000')) throw apiError(data);
  return data;
};
const smsSign = body => {
  const at = String(Date.now());
  const nonce = Array.from({length: 16}, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
  const canonical = encodeURIComponent(JSON.stringify(body || {})).split('').sort().join('');
  const a = md5(Buffer.from(canonical).toString('base64'));
  const b = md5(`${at}:${nonce}`);
  return `${at},${nonce},${md5(a + b).toUpperCase()}`;
};
const smsHeaders = (body, extra = {}) => ({
  caller: 'web', 'Content-Type': 'application/json;charset=UTF-8', 'CMS-DEVICE': 'default',
  'X-Deviceinfo': SMS_DEVICE, 'x-yun-channel-source': '10000034', 'x-huawei-channelSrc': '10000034',
  'x-yun-svc-type': '1', 'x-SvcType': '1', 'x-m4c-caller': 'PC', 'x-m4c-src': '10002',
  'x-inner-ntwk': '2', 'mcloud-route': '001', 'mcloud-version': SMS_VERSION,
  'mcloud-channel': '1000101', 'mcloud-client': '10701', 'mcloud-sign': smsSign(body),
  'mcloud-skey': '', 'INNER-HCY-ROUTER-HTTPS': '1', ...extra,
});
const coolEncrypt = value => {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-128-cbc', SMS_AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(typeof value === 'string' ? value : JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, encrypted]).toString('base64');
};
const coolDecrypt = value => {
  if (value && typeof value === 'object') return value;
  const raw = Buffer.from(String(value || ''), 'base64');
  if (raw.length <= 16 || raw.length % 16) throw apiError({message: '移动云盘返回的加密数据格式错误'});
  const decipher = crypto.createDecipheriv('aes-128-cbc', SMS_AES_KEY, raw.subarray(0, 16));
  const text = Buffer.concat([decipher.update(raw.subarray(16)), decipher.final()]).toString('utf8');
  try { return JSON.parse(text); } catch { throw apiError({message: '移动云盘加密响应解析失败'}); }
};
const decryptThirdLogin = value => {
  if (value && typeof value === 'object') return value;
  try {
    const decipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from('qPqDw263XgFgL3u8', 'utf8'), null);
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(value, 'hex')), decipher.final()]).toString('utf8'));
  } catch { return JSON.parse(value); }
};

const REFRESH_URL = 'https://aas.caiyun.feixin.10086.cn:443/tellin/authTokenRefresh.do';
const AHEAD_MS = 24 * 60 * 60 * 1000; // 到期前 24 小时才续期

const escapeXml = s => String(s).replace(/[<>&"']/g, c => ({
  '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;'
}[c]));
const tagValue = (xml, tag) => String(xml || '').match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))?.[1]
  ?.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();

/** 从 cookie / authorization 中解析 Basic base64 令牌 */
function parseAuth(input) {
  let t = String(input || '').trim();
  const m = t.match(/(?:^|;\s*)authorization\s*=\s*([^;]+)/i);
  if (m) t = m[1].trim();
  try { t = decodeURIComponent(t); } catch {}
  const b64 = t.replace(/^Basic\s+/i, '').trim();
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('无法识别移动云盘 authorization');
  const parts = Buffer.from(b64, 'base64').toString('utf8').match(/^([^:]+):(\d{7,15}):(.+)$/);
  if (!parts) throw new Error('authorization 格式错误，无法解析账号');
  const expRaw = parts[3].split('|')[3];
  const expiresAt = Number(expRaw);
  // 短信登录返回 pc:手机号:token，没有过期字段；Cookie 登录才带 |...|expiresAt。
  if (expRaw && (!/^\d{13}$/.test(expRaw) || !Number.isFinite(new Date(expiresAt).getTime()))) {
    throw new Error('无法解析令牌到期时间，请重新获取 authorization');
  }
  return {
    authorization: `Basic ${b64}`, client: parts[1], account: parts[2],
    token: parts[3], expiresAt: expiresAt || 0
  };
}

/** 校验有效期 */
function checkAuth(input, now = Date.now()) {
  try {
    const { account, expiresAt } = parseAuth(input);
    const expired = expiresAt > 0 && expiresAt <= now;
    const expText = expiresAt ? new Date(expiresAt + 480 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ') : '';
    return {
      valid: !expired, expired,
      account: `${account.slice(0, 3)}****${account.slice(-4)}`,
      expiresAt, expiresAtText: expText, timeZone: 'Asia/Shanghai', checkedAt: now,
      error: expired ? '登录令牌已过期，请重新登录' : undefined
    };
  } catch (e) {
    return { valid: false, expired: false, account: '', checkedAt: now, error: e.message };
  }
}

/** 自动续期：用当前令牌换取新令牌 */
async function renew(server, cookie, now = Date.now()) {
  const cur = parseAuth(cookie);
  if (!cur.expiresAt) throw new Error('短信登录令牌不支持续期，过期后请重新获取验证码');
  if (cur.expiresAt <= now) throw new Error('登录令牌已过期，无法自动续期，请重新登录');
  const xml = `<root><token>${escapeXml(cur.token)}</token><account>${escapeXml(cur.account)}</account><clienttype>656</clienttype></root>`;
  let r;
  try {
    r = await axios.post(REFRESH_URL, xml, {
      headers: { 'Content-Type': 'application/xml' },
      responseType: 'text', transformResponse: [d => d],
      timeout: TIMEOUT_NORMAL, maxContentLength: 65536, maxBodyLength: 65536, proxy: false
    });
  } catch { throw new Error('移动云盘续期请求失败，请稍后重试'); }
  const code = tagValue(r.data, 'return');
  if (r.status !== 200 || code !== '0') {
    throw new Error(code === '4006' ? '移动登录态已失效，请重新登录' : '移动云盘拒绝续期，请重新登录或稍后重试');
  }
  const newToken = tagValue(r.data, 'token');
  if (!newToken) throw new Error('移动续期接口未返回令牌');
  const authorization = `Basic ${Buffer.from(`${cur.client}:${cur.account}:${newToken}`).toString('base64')}`;
  const renewed = parseAuth(authorization);
  if (renewed.expiresAt <= now || renewed.expiresAt <= cur.expiresAt) {
    throw new Error('续期未延长有效期，请稍后重试');
  }
  return { authorization, account: renewed.account, yun_cookie: authorization };
}

const getStore = async server => await server.db.getObjectDefault('/yun', {});

/**
 * 139 个人云：只有登录态才通的资料接口（qryUserExternInfo）。
 * 实测：真实令牌 → {success:true, code:'0'}；伪造/吊销令牌 → {success:false, code:'1010010015', message:'鉴权失效'}。
 * 用于短信登录令牌（无 expiresAt）的兜底判定，正常空响应仍判有效。
 */
const PERSONAL_API = 'https://yun.139.com/orchestration/personalCloud/user/v1.0/qryUserExternInfo';
const CHECK_TTL = 5 * 60 * 1000; // 5 分钟内同一令牌不重复打源站

/** mcloud-sign：等价于 alist 139 驱动的 calSign(body, ts, rand) */
const mcloudSign = (body, ts, rand) => {
  const sorted = encodeURIComponent(body).split('').sort().join('');
  const b64 = Buffer.from(sorted, 'utf8').toString('base64');
  const a = md5(b64);
  const b = md5(`${ts}:${rand}`);
  return md5(a + b).toUpperCase();
};

/**
 * 联网探活一次登录态。
 * - {valid:true}：服务端承认这个令牌（空响应也算）
 * - {valid:false}：HTTP 401/403，或业务 code 非 0（如 1010010015 鉴权失效）
 * - null：网络/签名等无法下结论，不改本地判定、不写缓存
 * 结果按令牌缓存 5 分钟，避免账号页反复刷新打爆源站。
 */
const probeOnline = async (server, cookie, now = Date.now()) => {
  const cur = parseAuth(cookie);
  const cache = await server.db.getObjectDefault('/yun/checkCache', {});
  if (cache && cache.authorization === cur.authorization && now - Number(cache.checkedAt || 0) < CHECK_TTL) {
    return { valid: cache.valid === true, cached: true };
  }
  const ts = new Date(now).toISOString().replace('T', ' ').slice(0, 19);
  const rand = Array.from({ length: 16 }, () => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[Math.floor(Math.random() * 62)]).join('');
  const body = JSON.stringify({ qryUserExternInfoReq: { commonAccountInfo: { account: cur.account, accountType: 1 } } });
  let r;
  try {
    r = await axios.post(PERSONAL_API, body, {
      timeout: TIMEOUT_NORMAL, validateStatus: () => true, proxy: false,
      headers: {
        Authorization: cur.authorization, 'Content-Type': 'application/json;charset=UTF-8',
        Accept: 'application/json, text/plain, */*',
        'mcloud-sign': `${ts},${rand},${mcloudSign(body, ts, rand)}`,
        'mcloud-channel': '1000101', 'mcloud-client': '10701', 'mcloud-version': '7.14.0',
        'x-yun-api-version': 'v1', 'x-yun-app-channel': '10000034', 'x-SvcType': '1', caller: 'web',
        'CMS-DEVICE': 'default', Origin: 'https://yun.139.com', Referer: 'https://yun.139.com/w/',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      },
    });
  } catch (e) {
    return null;
  }
  const d = r.data || {};
  const code = String(d.code ?? '');
  const message = String(d.message || d.msg || '');
  const denied = r.status === 401 || r.status === 403
    || (d.success === false && /鉴权|登录|失效|token|expired/i.test(message));
  if (denied) {
    await server.db.push('/yun/checkCache', { authorization: cur.authorization, valid: false, checkedAt: now });
    return { valid: false };
  }
  if (d.success === true && (code === '0' || code === '0000')) {
    await server.db.push('/yun/checkCache', { authorization: cur.authorization, valid: true, checkedAt: now });
    return { valid: true };
  }
  return null;
};

/**
 * 登录 / 续期成功后把裸 token 同步到 globalThis，
 * 让播放链路（src/util/yun.js getAuthorizationToken）不用再读库就能拿到登录态。
 */
const syncRuntimeAuth = authorization => {
  const token = String(authorization || '').replace(/^Basic\s+/i, '').trim();
  globalThis.YidongAuthorization = token;
  return token;
};

export default async function yun(fastify) {
  fastify.get('/cookie', async (req, res) => {
    const s = await getStore(req.server);
    res.send({ code: 0, data: s.yun_cookie || s.authorization || '' });
  });

  fastify.put('/cookie', async (req, res) => {
    const cookie = String(req.body?.cookie || '').trim();
    const s = await getStore(req.server);
    if (!cookie) {
      await req.server.db.push('/yun', { ...s, yun_cookie: '', authorization: '', account: '' });
      syncRuntimeAuth('');
      return res.send({ code: 0, message: 'Cookie 已清空' });
    }
    const check = checkAuth(cookie);
    if (!check.valid) return res.send({ code: -1, message: check.error, data: check });
    const { authorization, account } = parseAuth(cookie);
    await req.server.db.push('/yun', { ...s, yun_cookie: cookie, authorization, account,
      expiresAt: check.expiresAt || 0, expiresAtText: check.expiresAtText || '' });
    syncRuntimeAuth(authorization);
    res.send({ code: 0, message: 'Cookie 已保存', data: check });
  });

  // 与上游对齐的 authorization 接口（供旧面板/外部调用兼容）。
  fastify.get('/authorization', async (req, res) => {
    const s = await getStore(req.server);
    res.send({code: 0, data: {authorization: s.authorization || s.yun_cookie || '', phone: s.account || '', hasAuth: !!(s.authorization || s.yun_cookie)}});
  });
  fastify.put('/authorization', async (req, res) => {
    const input = clean(req.body?.authorization);
    const check = checkAuth(input);
    if (!check.valid) return res.send({code: -1, message: check.error, data: check});
    const parsed = parseAuth(input);
    const s = await getStore(req.server);
    await req.server.db.push('/yun', {...s, authorization: parsed.authorization, yun_cookie: parsed.authorization, account: parsed.account,
      expiresAt: check.expiresAt || 0, expiresAtText: check.expiresAtText || ''});
    syncRuntimeAuth(parsed.authorization);
    res.send({code: 0, data: check});
  });

  const sendCode = async (req, res, withCaptcha = false) => {
    const phone = clean(req.body?.phone);
    if (!/^1[3456789]\d{9}$/.test(phone)) return res.send({code: 1, message: '请输入正确的中国大陆手机号'});
    const loginRandom = withCaptcha
      ? Number(clean(await req.server.db.getObjectDefault('/yun/smsLoginRandom', ''))) || Math.random()
      : Math.random();
    try {
      let data;
      if (withCaptcha) {
        const verify = clean(req.body?.puzzleVerfycode ?? req.body?.puzzleVerfyCode);
        if (!verify) return res.send({code: 1, message: '请先完成滑块验证'});
        const payload = {phoneNumber: phone, reqType: 3, random: loginRandom, nationCode: '+86', clientType: SMS_CLIENT_TYPE,
          captchaType: Number(req.body?.captchaType || 2), puzzleVerfycode: verify};
        const clientInfo = clean(req.body?.clientInfo);
        const r = await axios.post(`${SMS_BASE}/sms/getSmsCode`, coolEncrypt(payload), {timeout: TIMEOUT_SLOW, validateStatus: () => true, proxy: false,
          headers: {'Content-Type': 'application/json;charset=UTF-8', 'hcy-cool-flag': '1', 'x-Nationcode': '+86',
            'x-deviceinfo': clientInfo || SMS_DEVICE, 'x-yun-client-info': clientInfo || SMS_DEVICE, 'x-yun-app-channel': '10000034'}});
        data = coolDecrypt(r.data);
      } else {
        const payload = {phoneNumber: phone, reqType: 3, random: loginRandom, nationCode: '+86', clientType: SMS_CLIENT_TYPE};
        const r = await axios.post(`${SMS_BASE}/sms/getSmsCode`, payload, {timeout: TIMEOUT_SLOW, validateStatus: () => true, proxy: false,
          headers: smsHeaders(payload, {'x-NationCode': '+86'})});
        data = r.data?.data || r.data;
      }
      data = parseResult(data);
      await req.server.db.push('/yun/phone', phone);
      await req.server.db.push('/yun/smsLoginRandom', String(loginRandom));
      await req.server.db.push('/yun/smsRandom', clean(data?.random || loginRandom));
      res.send({code: 0, data: {sent: true}});
    } catch (e) {
      const err = e?.response?.data ? (() => { try { return withCaptcha ? coolDecrypt(e.response.data) : (e.response.data.data || e.response.data); } catch { return {}; } })() : e;
      const code = clean(err?.code ?? err?.status ?? err?.resultCode ?? err?.resultcode);
      if (code === '200059554') {
        const captchaType = Number(err?.data?.captchaType || err?.result?.data?.captchaType || 2);
        await req.server.db.push('/yun/phone', phone);
        await req.server.db.push('/yun/smsLoginRandom', String(loginRandom));
        return res.send({code: 0, data: {captchaRequired: true, captchaType}});
      }
      res.send({code: 1, message: err instanceof Error ? err.message : apiError(err, '发送验证码失败').message});
    }
  };
  fastify.post('/send-code', async (req, res) => sendCode(req, res, false));
  fastify.post('/send-code-captcha', async (req, res) => sendCode(req, res, true));

  fastify.post('/verify-code', async (req, res) => {
    const phone = clean(req.body?.phone);
    const code = clean(req.body?.code);
    if (!/^1[3456789]\d{9}$/.test(phone)) return res.send({code: 1, message: '请输入正确的中国大陆手机号'});
    if (!code) return res.send({code: 1, message: '验证码不能为空'});
    try {
      const payload = {msisdn: phone, random: '', dycpwd: code, cpid: SMS_CPID, clienttype: SMS_CLIENT_TYPE,
        version: SMS_APP_VERSION, pintype: 5, secinfo: sha1(`fetion.com.cn:${code}`).toUpperCase(),
        verType: 2, loginMode: '0', extInfo: {ifOpenAccount: '1'}};
      const r = await axios.post(`${SMS_BASE}/thirdlogin`, payload, {timeout: TIMEOUT_SLOW, validateStatus: () => true, proxy: false,
        headers: smsHeaders(payload, {'x-NationCode': '+86'})});
      const result = decryptThirdLogin(r.data?.data ?? r.data);
      const account = clean(result?.account || phone);
      const token = clean(result?.token || result?.authToken);
      if (!token) throw new Error('移动云盘登录成功但未返回有效 token');
      const authorization = `Basic ${Buffer.from(`pc:${account}:${token}`, 'utf8').toString('base64')}`;
      const s = await getStore(req.server);
      await req.server.db.push('/yun', {...s, phone, account, authorization, yun_cookie: authorization, smsRandom: ''});
      syncRuntimeAuth(authorization);
      res.send({code: 0, message: '登录成功', data: {hasAuth: true, authorization, ...checkAuth(authorization)}});
    } catch (e) {
      res.send({code: 1, message: e?.response?.data ? `验证码登录失败（HTTP ${e.response.status}）` : (e?.message || '验证码登录失败')});
    }
  });

  fastify.post('/check', async (req, res) => {
    // 没凭证直接回空状态，别把「无法识别 authorization」当成错误标签挂到列表上
    const cookie = String(req.body?.cookie || '').trim()
      || String((await getStore(req.server)).yun_cookie || '').trim();
    if (!cookie) return res.send({code: 0, data: {valid: false, nickname: '', vip: '', space: ''}});
    let data = checkAuth(cookie);
    // 本地到期时间先判（自然过期立即失效）；仍存活才联网探活，
    // 兜住「短信登录令牌没有到期字段、被服务端吊销却永远显示有效」。
    if (data.valid) {
      try {
        const online = await probeOnline(req.server, cookie);
        if (online && online.valid === false) {
          data = { ...data, valid: false, error: '登录已失效，请重新登录' };
        }
      } catch (e) {
        // 联网校验自身出错不算失效，保留本地判定
      }
    }
    res.send({ code: 0, data });
  });

  fastify.post('/refresh', async (req, res) => {
    try {
      const input = String(req.body?.cookie || '').trim();
      const s = await getStore(req.server);
      const current = s.yun_cookie || s.authorization || '';
      if (input && parseAuth(input).authorization !== parseAuth(current || input).authorization) {
        return res.send({ code: -1, message: '请先入库保存当前 Cookie，再续期' });
      }
      const updated = await renew(req.server, input || current);
      await req.server.db.push('/yun', { ...s, ...updated });
      syncRuntimeAuth(updated.authorization);
      res.send({ code: 0, data: { ...checkAuth(updated.authorization), cookie: updated.yun_cookie } });
    } catch (e) {
      res.send({ code: -1, message: e?.message || '续期失败' });
    }
  });
}
