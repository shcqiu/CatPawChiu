import React, {useEffect, useMemo, useRef, useState} from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import {
  Button,
  Form,
  Input,
  Tabs,
  message,
  Divider,
  Space,
  InputNumber,
  Row,
  Col,
  Switch,
  Alert,
  Table,
  Upload,
  Tag,
  ConfigProvider,
  Modal,
  Select,
  theme as antdTheme
} from 'antd';
import axios from 'axios'
import dayjs from 'dayjs'
import copy from 'copy-to-clipboard';
import { MinusCircleOutlined, PlusOutlined, UpOutlined, DownOutlined, FormOutlined, SettingOutlined, ThunderboltOutlined, RightOutlined, SearchOutlined, CheckCircleFilled, CloudOutlined, AppstoreOutlined, MessageOutlined, SyncOutlined, SunOutlined, MoonOutlined, BgColorsOutlined, DeleteOutlined } from '@ant-design/icons';
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, useDroppable, closestCenter } from '@dnd-kit/core';
import { restrictToVerticalAxis } from '@dnd-kit/modifiers';
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { SOURCE_GROUPS } from './source-groups.js';
import './App.less'
import refreshImg from './assets/qrcode_refresh.jpg'
import {typeGroupKey, typeGroupLabel, typeFromApi} from './site-type.js';
import {
  PANSOU_CHANNELS, PANSOU_PLUGINS, PANSOU_CLOUD_TYPES, psoOpts,
  LOGIN_SITE_KEYS, PAN_SITE_KEYS, PAN_LOGIN_KEYS, LOGIN_TAG_KEYS, TG_SITE_KEYS,
  ADD_KINDS, KIND_LABELS,
} from './constants.js';

const { TabPane } = Tabs;

const http = axios.create({
  baseURL: '/website',
})

http.interceptors.response.use(function (response) {
  if (response.data?.code !== 0) {
    if (!response.config?.skipErrorToast) message.error(response.data?.message || '请求失败');
    const err = new Error(response.data?.message || '请求失败');
    err.payload = response.data;
    throw err;
  } else {
    return response.data.data;
  }
}, function (error) {
  return Promise.reject(error);
});

message.config({
  top: 24,
});

/** 会员标签配色：超级会员金色、普通会员蓝色、非会员橙色（对齐上游源） */
const vipTagColor = (vip = '') => /SVIP|年度大会员|永久VIP/i.test(vip) ? 'gold'
  : vip === '非会员' ? 'orange'
    : vip ? 'blue' : 'default';

/**
 * 登录状态标签组：有效 · 昵称 · 会员 · 容量 · 到期
 * 网盘列表行和登录卡片共用同一套，避免两处文案对不上。
 */
function StatusTags({r, extra}) {
  if (!r) return null;
  if (r.checking) return <span className="status-tags"><Tag className="pan-badge">检测中</Tag></span>;
  if (!r.valid) {
    const err = String(r.error || '');
    const label = err ? (/失效|过期/.test(err) ? '登录已失效' : (err.length > 10 ? '验证失败' : err)) : '未登录';
    return (
      <span className="status-tags">
        <Tag color={err ? 'error' : undefined} title={err}>{label}</Tag>
      </span>
    );
  }
  const name = r.nickname || r.account || '';
  return (
    <span className="status-tags">
      <Tag color="success">有效</Tag>
      {name && <Tag color="purple">{name}</Tag>}
      {r.vip && <Tag color={vipTagColor(r.vip)}>{r.vip}</Tag>}
      {r.space && <Tag color="blue">{r.space}</Tag>}
      {r.expiresAtText && <Tag color="cyan">到期 {r.expiresAtText}</Tag>}
      {extra}
    </span>
  );
}

function QrcodeImage({src, onInit, onRefresh, auto, hideRefresh}) {
  const [inited, setInited] = React.useState(false);
  React.useEffect(() => {
    if (!auto) return;
    setInited(true);
    onInit && onInit();
  }, [auto]);
  return (
    <div className="qrcode-img-wrap">
      <img src={inited ? src : refreshImg}
           onClick={() => { if (!inited) { setInited(true); onInit && onInit(); } }}
           title={inited ? '点击无效' : '点击加载二维码'}/>
      {inited && !hideRefresh && <Button className="qrcode-refresh" type="text" size="small" onClick={() => {
        onRefresh && onRefresh();
      }} icon={<span>⟳</span>}>刷新二维码</Button>}
    </div>
  )
}

/**
 * 纯扫码卡片：二维码加载完就开始自动轮询，扫码确认后自动入库并显示状态标签。
 * 只有需要手动粘 Cookie / 凭证时才展开输入框（默认收起，保持界面干净）。
 */
function QrcodeCard({qrcodeUrl, cacheUrl, pollUrl, panKey, checkUrl, onChecked, ttlSeconds = 115}) {
  const [data, setData] = React.useState('');
  const [checking, setChecking] = React.useState(false);
  const [checkResult, setCheckResult] = React.useState(null);
  const [imgKey, setImgKey] = React.useState(0);
  const [manual, setManual] = React.useState(false);
  const [waiting, setWaiting] = React.useState(false);
  const polling = React.useRef(false);
  // 刷新二维码会重建组件，旧轮询必须作废，否则两个循环同时 POST，扫码成功会重复入库
  const pollGen = React.useRef(0);
  const check = checkUrl || (panKey ? `/${panKey}/check` : null);

  useEffect(() => {
    http.get(cacheUrl).then(d => setData(typeof d === 'string' ? d : (d?.cookie || ''))).catch(() => {});
  }, [cacheUrl]);

  useEffect(() => () => { polling.current = false; }, []);

  const applyResult = (r) => {
    setCheckResult(r || null);
    if (onChecked) onChecked(r || {valid: false});
  };

  const doCheck = async (cookie) => {
    if (!check) return;
    const c = (cookie ?? data) || '';
    if (!c.trim()) { applyResult({valid: false}); return; }
    setChecking(true);
    try {
      applyResult(await http.post(check, {cookie: c}, {skipErrorToast: true}));
    } catch (e) {
      applyResult({valid: false, error: e?.message || '验证失败'});
    } finally { setChecking(false); }
  };

  // 自动轮询：二维码一加载就开始，扫到即入库 + 立即拉一次账号状态
  const startPolling = async () => {
    if (polling.current) return;
    polling.current = true;
    const gen = ++pollGen.current;
    setWaiting(true);
    let timer = null;
    // 设备码一般 120 秒过期，超时就停轮询，别一直打 token 接口
    const deadline = Date.now() + (ttlSeconds || 115) * 1000;
    const tick = async () => {
      if (!polling.current || pollGen.current !== gen) return;
      if (Date.now() > deadline) {
        polling.current = false;
        setWaiting(false);
        message.warning('二维码已过期，请点「刷新二维码」重新扫码');
        return;
      }
      try {
        const v = await http.post(pollUrl || cacheUrl, {}, {skipErrorToast: true});
        if (v && polling.current && pollGen.current === gen) {
          polling.current = false;
          setWaiting(false);
          setData(v);
          try { await http.put(cacheUrl, {cookie: v}); } catch {}
          message.success('扫码登录成功，已自动入库保存！');
          doCheck(v);
          return;
        }
      } catch (e) { /* 还没扫到，继续轮询 */ }
      if (polling.current) timer = setTimeout(tick, 2000);
    };
    timer = setTimeout(tick, 800);
    return () => { polling.current = false; setWaiting(false); if (timer) clearTimeout(timer); };
  };

  const refreshQr = () => {
    polling.current = false;
    pollGen.current += 1;
    setWaiting(false);
    setManual(false);
    setCheckResult(null);
    setImgKey(k => k + 1);
  };

  const storeData = async () => {
    await http.put(cacheUrl, {cookie: data});
    message.success('入库成功');
    doCheck(data);
  };

  return (
    <div className="qrcodeCard">
      <QrcodeImage key={imgKey} src={qrcodeUrl} auto hideRefresh onInit={startPolling} onRefresh={refreshQr}/>
      <div className="qc-main">
        <div className="qc-head">
          <span className="qc-title">{waiting ? '等待扫码确认…' : '扫码登录'}</span>
          <span className="qc-hint">用对应网盘 App 扫左侧二维码，确认后自动入库</span>
        </div>
        {(checking || checkResult) && (
          <div className="qc-status">
            {checking ? <span className="status-tags"><Tag className="pan-badge">验证中…</Tag></span>
              : <StatusTags r={checkResult}/>}
          </div>
        )}
        <div className="qc-links">
          <button className="qc-link" onClick={refreshQr}>刷新二维码</button>
          <button className="qc-link" onClick={() => setManual(m => !m)}>
            {manual ? '收起手动填写' : '手动填写凭证'}
          </button>
        </div>
        {manual && <>
          <Input.TextArea value={data} onChange={e => setData(e.target.value)} rows={3}
                          placeholder="扫码成功后会自动填在这里；也可以手动粘贴 Cookie / Token"/>
          <div className="btns">
            <Button onClick={() => { copy(data); message.success('复制成功'); }} size="small">复制</Button>
            {check && <Button onClick={() => doCheck()} loading={checking} size="small">验证</Button>}
            <Button onClick={storeData} type="primary" size="small">入库</Button>
          </div>
        </>}
      </div>
    </div>
  )
}

function AliQrcodeCard({onChecked}) {
  const [data, setData] = React.useState({
    token: '',
    token280: ''
  });
  const cacheUrl = '/ali/token'

  const doCheck = async (t) => {
    const token = t || data.token;
    if (!token) return;
    try { onChecked && onChecked(await http.post('/ali/check', {cookie: token}, {skipErrorToast: true})); } catch {}
  }

  const generateData = async () => {
    const data = await http.post(cacheUrl)
    setData(data)
  }

  const storeData = async () => {
    await http.put(cacheUrl, {
      data,
    })
    message.success('入库成功')
    doCheck(data.token)
  }

  useEffect(() => {
    http.get(cacheUrl)
      .then(data => {
        setData(data);
        if (data?.token) doCheck(data.token);
      })
  }, [])

  return (
    <div className={'qrcodeCard wide'}>
      <QrcodeImage src={'/website/ali/qrcode'}/>
      <div className="qc-main">
        <div className="qc-head">
          <Button size="small" onClick={generateData}>扫码后点我</Button>
          <span className="qc-hint">扫码成功后自动填入下面两个 Token</span>
        </div>
        <Row gutter={12}>
          <Col span={12}>
            <p className="qc-label">Token</p>
            <Input.TextArea
              value={data.token}
              onChange={e => setData({token: e.target.value, token280: data.token280})}
              rows={3}
            />
          </Col>
          <Col span={12}>
            <p className="qc-label">OpenToken</p>
            <Input.TextArea
              value={data.token280}
              onChange={e => setData({token: data.token, token280: e.target.value})}
              rows={3}
            />
          </Col>
        </Row>
        <div className={'btns'}>
          <Button onClick={storeData} disabled={!data} type={'primary'} size="small">入库</Button>
        </div>
      </div>
    </div>
  )
}

/** 移动云盘：cookie 入库 + 有效期校验 + 一键续期 */
function YunCard({onChecked}) {
  const [data, setData] = React.useState('');
  const [info, setInfo] = React.useState(null);
  const [busy, setBusy] = React.useState(false);
  const [phone, setPhone] = React.useState('');
  const [code, setCode] = React.useState('');
  const [sent, setSent] = React.useState(false);
  const [captcha, setCaptcha] = React.useState(null);

  useEffect(() => {
    http.get('/yun/cookie').then(d => {
      setData(d || '');
      if (d) doCheck(d);
    }).catch(() => {});
  }, []);

  const doCheck = async (cookie) => {
    const c = cookie ?? data;
    if (!c || !c.trim()) { message.warning('请先填写 Cookie'); return; }
    setBusy(true);
    try {
      const r = await http.post('/yun/check', { cookie: c }, { skipErrorToast: true });
      setInfo(r);
      onChecked && onChecked(r);
      return r;
    } catch (e) {
      const r = { valid: false, error: e?.message || '验证失败' };
      setInfo(r);
      onChecked && onChecked(r);
    } finally { setBusy(false); }
  };

  const doSave = async () => {
    setBusy(true);
    try { await http.put('/yun/cookie', { cookie: data }); message.success('Cookie 已入库'); }
    finally { setBusy(false); }
  };

  const doRefresh = async () => {
    setBusy(true);
    try {
      const r = await http.post('/yun/refresh', { cookie: data }, { skipErrorToast: true });
      if (r?.cookie) setData(r.cookie);
      setInfo(r);
      message.success('续期成功，已自动入库');
    } catch (e) {
      message.error(e?.message || '续期失败');
    } finally { setBusy(false); }
  };

  const sendSms = async (puzzleVerfycode = '') => {
    setBusy(true);
    try {
      const r = await http.post(puzzleVerfycode ? '/yun/send-code-captcha' : '/yun/send-code',
        {phone, puzzleVerfycode}, {skipErrorToast: true});
      if (r?.captchaRequired) {
        setCaptcha({type: r.captchaType || 2});
        message.warning('移动要求滑块验证，请完成滑块后填入验证参数');
      } else {
        setCaptcha(null); setSent(true); message.success('验证码已发送');
      }
    } catch (e) { message.error(e?.message || '发送失败'); }
    finally { setBusy(false); }
  };
  const verifySms = async () => {
    if (!code.trim()) { message.warning('请输入短信验证码'); return; }
    setBusy(true);
    try {
      const r = await http.post('/yun/verify-code', {phone, code}, {skipErrorToast: true});
      if (r?.authorization) setData(r.authorization);
      setInfo(r); setSent(false); setCode(''); onChecked && onChecked(r);
      message.success('登录成功，授权已自动入库');
    } catch (e) { message.error(e?.message || '登录失败'); }
    finally { setBusy(false); }
  };

  const cookiePane = (
    <div className="pan-form-card compact">
      <Alert type="info" showIcon style={{marginBottom: 12}}
             message="移动云盘 authorization 登录"
             description="粘贴含 authorization=Basic ... 的 Cookie，保存后自动解析账号与到期时间；到期前 24 小时可一键续期。"/>
      {info && (
        <div className="check-result" style={{marginBottom: 10}}>
          <StatusTags r={info}/>
        </div>
      )}
      <Input.TextArea value={data} onChange={e => { setData(e.target.value); setInfo(null); }} rows={3}
                      placeholder="Cookie 或 authorization=Basic ..."/>
      <div className="btns">
        <Button onClick={() => doCheck()} loading={busy} size="small">验证</Button>
        <Button onClick={doRefresh} loading={busy} size="small">一键续期</Button>
        <Button onClick={doSave} loading={busy} type="primary" size="small">入库</Button>
      </div>
    </div>
  );

  return (
    <Tabs size="small" items={[
      {key: 'sms', label: '手机号登录', children: (
        <div className="pan-form-card compact">
          <Alert type="info" showIcon style={{marginBottom: 12}} message="移动云盘手机号登录"
                 description="与上游一致：短信验证后自动生成并保存 authorization，不用再手动找 Cookie。"/>
          <div className="pan-field">
            <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="中国大陆手机号"
                   style={{flex: 1, marginRight: 10}}/>
            <Button onClick={() => sendSms()} loading={busy} disabled={sent}>{sent ? '已发送' : '获取验证码'}</Button>
          </div>
          <div className="pan-field" style={{marginTop: 10}}>
            <Input value={code} onChange={e => setCode(e.target.value)} placeholder="短信验证码"
                   style={{flex: 1, marginRight: 10}}/>
            <Button onClick={verifySms} loading={busy} type="primary">登录</Button>
          </div>
          {captcha && <div style={{marginTop: 10}}>
            <Alert type="warning" showIcon message="需要滑块验证" description={`captchaType=${captcha.type}；完成滑块后把 puzzleVerfycode 填入下方重试。`}/>
            <Input value={captcha.value || ''} onChange={e => setCaptcha({...captcha, value: e.target.value})}
                   placeholder="puzzleVerfycode" style={{marginTop: 8}}/>
            <Button size="small" style={{marginTop: 8}} onClick={() => sendSms(captcha.value)}>重新发送</Button>
          </div>}
          {info && <div className="check-result" style={{marginTop: 10}}><StatusTags r={info}/></div>}
        </div>
      )},
      {key: 'cookie', label: 'Cookie', children: cookiePane},
    ]}/>
  );
}

/** 迅雷：手机号短信登录 */
function XunleiCard({onChecked}) {
  const [phone, setPhone] = React.useState('');
  const [code, setCode] = React.useState('');
  const [verifyKey, setVerifyKey] = React.useState('');
  const [account, setAccount] = React.useState(null);
  const [sent, setSent] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const loadAccount = () => {
    http.get('/xunlei/account', { skipErrorToast: true }).then(d => setAccount(d)).catch(() => {});
    if (onChecked) {
      http.post('/xunlei/check', {}, { skipErrorToast: true })
        .then(r => onChecked(r)).catch(() => {});
    }
  };
  useEffect(() => { loadAccount(); }, []);

  const sendSms = async () => {
    if (!/^1\d{10}$/.test(phone.replace(/\s/g, '').replace(/^\+?86/, ''))) {
      message.warning('请输入正确的手机号'); return;
    }
    setBusy(true);
    try {
      const r = await http.post('/xunlei/login-sms', { phone }, { skipErrorToast: true });
      setVerifyKey(r?.verifyKey || '');
      setSent(true);
      message.success('验证码已发送');
    } catch (e) { message.error(e?.message || '发送失败'); }
    finally { setBusy(false); }
  };

  const doLogin = async () => {
    if (!code.trim()) { message.warning('请输入验证码'); return; }
    setBusy(true);
    try {
      const r = await http.post('/xunlei/login-code', { phone, smsCode: code, verifyKey }, { skipErrorToast: true });
      message.success('登录成功');
      setSent(false); setCode('');
      loadAccount();
    } catch (e) { message.error(e?.message || '登录失败'); }
    finally { setBusy(false); }
  };

  const doLogout = async () => {
    setBusy(true);
    try { await http.post('/xunlei/logout'); message.success('已退出登录'); loadAccount(); }
    finally { setBusy(false); }
  };

  const exp = account?.tokenExpiresAt ? new Date(account.tokenExpiresAt).toLocaleString('zh-CN') : '';

  return (
    <div className="pan-form-card compact">
      {account?.loggedIn ? (
        <>
          <Alert type="success" showIcon style={{marginBottom: 12}}
                 message="已登录" description={`手机号 ${account.username || '—'} · 令牌到期 ${exp}`}/>
          <Button danger onClick={doLogout} loading={busy}>退出登录</Button>
        </>
      ) : (
        <>
          <Alert type="info" showIcon style={{marginBottom: 12}}
                 message="迅雷手机号短信登录" description="输入手机号获取验证码，验证后自动保存登录令牌并入库。"/>
          <div className="pan-field">
            <Input value={phone} onChange={e => setPhone(e.target.value)} placeholder="手机号"
                   style={{flex: 1, marginRight: 10}}/>
            <Button onClick={sendSms} loading={busy} disabled={sent}>
              {sent ? '已发送' : '获取验证码'}
            </Button>
          </div>
          <div className="pan-field" style={{marginTop: 10}}>
            <Input value={code} onChange={e => setCode(e.target.value)} placeholder="短信验证码"
                   style={{flex: 1, marginRight: 10}}/>
            <Button onClick={doLogin} loading={busy} type="primary">登录</Button>
          </div>
        </>
      )}
    </div>
  )
}

/** 123：账号密码 + 上游同款 OpenList / LitePan OAuth */
function Pan123Card({onChecked}) {
  const [tab, setTab] = React.useState('account');
  const [status, setStatus] = React.useState(null);
  const [polling, setPolling] = React.useState(false);
  const load = () => http.get('/pan123/account', {skipErrorToast: true}).catch(() => ({}));
  const check = async () => {
    try { const r = await http.post('/pan123/check', {}, {skipErrorToast: true}); onChecked && onChecked(r); return r; }
    catch (e) { onChecked && onChecked({valid: false, error: e?.message}); }
  };
  const refresh = async provider => {
    try {
      await http.post(`/pan123/oauth/${provider}/refresh`, {}, {skipErrorToast: true});
      message.success('Token 已刷新并保存');
      const d = await load(); window.dispatchEvent(new CustomEvent('catpaw:site-account-changed'));
      return d;
    } catch (e) { message.error(e?.message || '刷新失败'); }
  };
  const poll = async () => {
    setPolling(true);
    try {
      for (let i = 0; i < 75; i++) {
        const r = await http.get('/pan123/oauth/litepan/status/latest', {skipErrorToast: true});
        setStatus(r);
        if (r?.status === 'success') { message.success('授权成功，Token 已自动入库'); check(); window.dispatchEvent(new CustomEvent('catpaw:site-account-changed')); break; }
        if (r?.status === 'error' || r?.status === 'expired' || r?.status === 'cancelled') { message.error(r.error || '授权失败'); break; }
        if (i < 74) await new Promise(resolve => setTimeout(resolve, 2000));
      }
    } catch (e) { message.error(e?.message || '查询授权状态失败'); }
    finally { setPolling(false); }
  };
  return <Tabs size="small" activeKey={tab} onChange={setTab} items={[
    {key: 'account', label: '账号密码', children: <AccountInfo api="/pan123/account" checkUrl="/pan123/check" onChecked={onChecked}/>},
    {key: 'oauth', label: 'OAuth 授权', children: <div className="pan-form-card compact">
      <Alert type="info" showIcon style={{marginBottom: 12}} message="123 云盘 Open 授权"
             description="授权地址由 OpenList / LitePan 提供；LitePan 授权完成后点下方按钮自动接收 Token。"/>
      <div className="btns" style={{flexWrap: 'wrap', gap: 8}}>
        <Button size="small" onClick={() => window.open('/website/pan123/oauth/openlist/redirect', '_blank', 'noopener')}>OpenList 授权</Button>
        <Button size="small" onClick={() => { window.open('/website/pan123/oauth/litepan/redirect', '_blank', 'noopener'); poll(); }}>LitePan 授权</Button>
        <Button size="small" loading={polling} onClick={poll}>接收 LitePan Token</Button>
        <Button size="small" onClick={() => refresh('openlist')}>刷新 OpenList Token</Button>
        <Button size="small" onClick={() => refresh('litepan')}>刷新 LitePan Token</Button>
        <Button size="small" onClick={check}>验证账号</Button>
      </div>
      {status && <div className="qc-status">授权状态：{status.status === 'success' ? '成功' : (status.status || '等待中')} {status.error || ''}</div>}
    </div>},
  ]}/>;
}

function SiteDomainSetting({api, name, speedApi, hint, siteKey, accountTab, onSaved, onCancel}) {
  const [form] = Form.useForm();
  const [speed, setSpeed] = useState(null);
  const [probing, setProbing] = useState(false);

  const loadSpeed = async () => {
    if (!speedApi) return;
    try { setSpeed(await http.get(speedApi)) } catch (e) { console.error(e) }
  }

  const init = async () => {
    const data = await http.get(api)
    form.setFieldsValue({urls: data})
    loadSpeed()
  }

  const reprobe = async () => {
    if (!speedApi) return;
    setProbing(true)
    try {
      const data = await http.post(`${speedApi}/probe`)
      setSpeed(data)
      message.success(`已切换到 ${String(data?.base || '').replace(/^https?:\/\//, '')}`)
    } catch (e) {
      console.error(e)
      message.error('测速失败，请检查网络')
    } finally { setProbing(false) }
  }

  const submit = async () => {
    const data = await form.validateFields()
    try {
      await http.put(api, data.urls)
      message.success('入库成功')
      onSaved && onSaved()
    } catch (e) {
      console.error(e)
      message.error(`入库失败：${e?.message}`)
    }
  }

  const reset = async () => {
    try {
      await http.delete(api)
      init()
      message.success('重置成功')
    } catch (e) {
      console.error(e);
      message.error(`重置失败：${e?.message}`)
    }
  }

  useEffect(() => {
    init()
  }, [])

  return (
    <Form form={form} className="domain-form">
      <Alert className="domain-hint" message={hint || '启动时将自动选择速度最快的域名'} type="info"/>
      {speedApi && (
        <div className="domain-speed">
          <div className="ds-head">
            <span className="ds-current">
              当前线路：<b>{String(speed?.base || '检测中…').replace(/^https?:\/\/(www\.)?/, '')}</b>
              {speed?.latency > 0 ? <em> {speed.latency}ms</em> : null}
            </span>
            <Button size="small" type="link" loading={probing} onClick={reprobe}>重新测速</Button>
          </div>
          {Array.isArray(speed?.list) && speed.list.length > 0 && (
            <div className="ds-list">
              {speed.list.map(x => (
                <span key={x.url}
                      className={`ds-item${x.ok ? '' : ' bad'}${speed.base === x.url ? ' on' : ''}`}
                      title={x.error || ''}>
                  {String(x.url).replace(/^https?:\/\/(www\.)?/, '')}
                  {x.ok ? <i>{x.ms}ms</i> : <i>不可用</i>}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      <Form.List
        name="urls"
        rules={[
          {
            required: true,
            message: '请添加域名'
          },
        ]}
      >
        {(fields, { add, remove }, { errors }) => (
          <>
            <div className="domain-list">
              {fields.map((field, index) => (
                <div className="domain-item" key={field.key}>
                  <span className="domain-label">{index === 0 ? '域名列表：' : ''}</span>
                  <Form.Item
                    {...field}
                    className="domain-input-item"
                    validateTrigger={['onChange', 'onBlur']}
                    rules={[
                      {
                        required: true,
                        whitespace: true,
                        message: `请输入${name}域名`,
                      },
                    ]}
                  >
                    <Input placeholder={`请输入${name}域名`}/>
                  </Form.Item>
                  {fields.length > 1
                    ? <MinusCircleOutlined className="dynamic-delete-button" onClick={() => remove(field.name)}/>
                    : <span className="domain-del-ph"/>}
                </div>
              ))}
              <div className="domain-item">
                <span className="domain-label"/>
                <Button type="dashed" className="domain-add" onClick={() => add()} icon={<PlusOutlined/>}>
                  添加域名
                </Button>
                <span className="domain-del-ph"/>
              </div>
              <Form.ErrorList errors={errors}/>
            </div>
          </>
        )}
      </Form.List>
      <div className="domain-footer">
        <div className="domain-footer-left">
          <Button danger type="text" size="small" onClick={reset}>恢复默认</Button>
          {accountTab && siteKey && (
            <Button type="link" size="small" onClick={() => { onCancel && onCancel(); gotoAccountTab(accountTab, siteKey); }}>
              配置账号密码
            </Button>
          )}
        </div>
        <div className="domain-footer-main">
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" onClick={submit}>保存</Button>
        </div>
      </div>
    </Form>
  )
}

/** 配置弹窗通用底部 */
function CfgFooter({onReset, onCancel, onSave, saving, extra}) {
  return (
    <div className="domain-footer">
      {extra || (onReset
        ? <Button danger type="text" size="small" onClick={onReset}>恢复默认</Button>
        : <span/>)}
      <div className="domain-footer-main">
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" loading={saving} onClick={onSave}>保存</Button>
      </div>
    </div>
  )
}

/** schema: server-list —— Emby 服务器列表 */
function EmbySetting({api, onCancel}) {
  const [form] = Form.useForm()
  const [list, setList] = useState([])
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try { setList(await http.get(api) || []) } catch (e) { console.error(e) }
  }
  useEffect(() => { load() }, [])

  const add = async () => {
    const v = await form.validateFields()
    setBusy(true)
    try {
      await http.post('/emby/login', v)
      message.success('已添加，媒体库已同步')
      form.resetFields()
      await load()
    } catch (e) {
      message.error(e?.message || '添加失败')
    } finally { setBusy(false) }
  }

  const del = async (id) => {
    try {
      await http.put(api, list.filter(s => s.id !== id))
      await load()
      message.success('已删除')
    } catch (e) { message.error(e?.message || '删除失败') }
  }

  const refresh = async (id) => {
    setBusy(true)
    try {
      await http.post('/emby/refresh', {id})
      await load()
      message.success('已刷新媒体库')
    } catch (e) { message.error(e?.message || '刷新失败') } finally { setBusy(false) }
  }

  return (
    <div className="cfg-wrap">
      <div className="cfg-list">
        {list.length === 0 && <div className="cfg-empty">还没有 Emby 服务器</div>}
        {list.map(s => (
          <div className="cfg-row" key={s.id}>
            <div className="cfg-main">
              <div className="cfg-name">{s.name}</div>
              <div className="cfg-sub">{s.host} · {(s.libraries || []).length} 个媒体库</div>
            </div>
            <button className="cfg-btn" onClick={() => refresh(s.id)}>刷新</button>
            <button className="cfg-btn danger" onClick={() => del(s.id)}>删除</button>
          </div>
        ))}
      </div>
      <Form form={form} layout="vertical" className="cfg-form">
        <div className="cfg-form-title">添加服务器</div>
        <div className="cfg-form-grid">
          <Form.Item label="地址" name="host" rules={[{required: true, message: '请输入服务器地址'}]}>
            <Input placeholder="https://emby.example.com:8096"/>
          </Form.Item>
          <Form.Item label="用户名" name="username" rules={[{required: true, message: '请输入用户名'}]}>
            <Input/>
          </Form.Item>
          <Form.Item label="密码" name="password">
            <Input.Password/>
          </Form.Item>
          <Form.Item label="显示名称" name="name">
            <Input placeholder="可留空"/>
          </Form.Item>
        </div>
      </Form>
      <div className="domain-footer">
        <span/>
        <div className="domain-footer-main">
          <Button onClick={onCancel}>关闭</Button>
          <Button type="primary" loading={busy} onClick={add}>添加</Button>
        </div>
      </div>
    </div>
  )
}

/** schema: json-list —— T4 / CMS 采集站 */
function JsonListSetting({api, fields, onCancel}) {
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(false)
  const [importUrl, setImportUrl] = useState('')
  const [importing, setImporting] = useState(false)

  const load = async () => {
    try { setRows(await http.get(api) || []) } catch (e) { console.error(e) }
  }
  useEffect(() => { load() }, [])

  // 原「CMS接口」页签的 XPTV 批量识别，页签删掉后并进这个配置弹窗
  const importSites = async () => {
    if (!importUrl.trim()) { message.error('请输入 XPTV CMS 接口地址'); return }
    setImporting(true)
    try {
      const {data} = await axios.get(importUrl.trim())
      const sites = Array.isArray(data?.sites) ? data.sites : []
      if (!sites.length) { message.warning('接口里没有 sites 列表'); return }
      setRows(prev => {
        const next = [...prev]
        sites.forEach(item => {
          const row = {name: item.name, address: item.api}
          if (!next.some(r => r.address === row.address)) next.push(row)
        })
        return next
      })
      message.success(`识别到 ${sites.length} 个接口，点保存后生效`)
    } catch (e) {
      message.error('接口解析失败')
    } finally { setImporting(false) }
  }

  const setCell = (i, k, v) => setRows(prev => prev.map((r, idx) => idx === i ? {...r, [k]: v} : r))
  const addRow = () => setRows(prev => [...prev, Object.fromEntries((fields || []).map(f => [f.name, '']))])
  const delRow = (i) => setRows(prev => prev.filter((_, idx) => idx !== i))

  const save = async () => {
    setBusy(true)
    try {
      await http.put(api, rows)
      message.success('入库成功')
    } catch (e) { message.error(e?.message || '入库失败') } finally { setBusy(false) }
  }

  const reset = async () => {
    try {
      await http.delete(api)
      await load()
      message.success('重置成功')
    } catch (e) { message.error(e?.message || '重置失败') }
  }

  return (
    <div className="cfg-wrap">
      {api === '/cms/list' ? (
        <Space.Compact style={{width: '100%', marginBottom: 12}}>
          <Input value={importUrl} onChange={e => setImportUrl(e.target.value)} placeholder="输入 XPTV CMS 接口地址"/>
          <Button type="primary" loading={importing} onClick={importSites}>识别</Button>
        </Space.Compact>
      ) : null}
      <div className="cfg-list">
        {rows.length === 0 && <div className="cfg-empty">列表为空，点下方「添加」新增一条</div>}
        {rows.map((row, i) => (
          <div className="cfg-row" key={i}>
            {(fields || []).map(f => (
              <Input
                key={f.name}
                className="cfg-cell"
                value={row[f.name] || ''}
                placeholder={f.label}
                onChange={e => setCell(i, f.name, e.target.value)}
              />
            ))}
            <button className="cfg-btn danger" onClick={() => delRow(i)}>删除</button>
          </div>
        ))}
      </div>
      <Button type="dashed" className="cfg-add" onClick={addRow} icon={<PlusOutlined/>}>添加</Button>
      <CfgFooter onReset={reset} onCancel={onCancel} onSave={save} saving={busy}/>
    </div>
  )
}

/** schema: key-value —— TG 频道 / 搜索 */
function KeyValueSetting({api, fields, onCancel}) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    http.get(api).then(data => form.setFieldsValue(data || {})).catch(() => {})
  }, [])

  const save = async () => {
    setBusy(true)
    try {
      await http.put(api, await form.validateFields())
      message.success('入库成功')
    } catch (e) { message.error(e?.message || '入库失败') } finally { setBusy(false) }
  }

  return (
    <Form form={form} layout="vertical" className="cfg-form">
      {(fields || []).map(f => (
        <Form.Item key={f.name} label={f.label} name={f.name}>
          <Input placeholder={f.placeholder || ''} type={f.type === 'password' ? 'password' : 'text'}/>
        </Form.Item>
      ))}
      <CfgFooter onCancel={onCancel} onSave={save} saving={busy}/>
    </Form>
  )
}

/**
 * schema: tg-sou —— TG 频道搜索
 * 直接抓 t.me/s/<频道>?q=关键词 的网页版搜索页，解析帖子里的网盘分享链接，不依赖第三方服务。
 */
/**
 * schema: tg-channel —— TG频道（首页频道 / 搜索频道）
 * 后端 PUT 要求两个频道字段都是数组，旧的两字段 key-value 表单保存必炸。
 */
function TgChannelSetting({api, cfg, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const [pic, setPic] = useState(true)

  useEffect(() => {
    http.get(api).then(c => {
      const d = c || {}
      const arr = v => Array.isArray(v) ? v : String(v || '').split(',').map(s => s.trim()).filter(Boolean)
      const names = d.channelNameMap || {}
      const row = x => ({ref: String(x).trim(), name: names[x] || ''})
      form.setFieldsValue({
        url: d.url || 'https://t.me',
        count: d.count === '' || d.count === undefined || d.count === null ? '' : String(d.count),
        homeRows: arr(d.homeChannelUsername).map(row),
        rows: arr(d.channelUsername).map(row),
      })
      setPic(d.pic !== false)
    }).catch(() => {})
  }, [])

  const save = async () => {
    setBusy(true)
    try {
      const v = await form.validateFields()
      const refs = list => (list || []).map(r => String(r?.ref || '').trim()).filter(Boolean)
      // 上游 jst 的 channelNameMap 同时给首页分类名和搜索备注用，两组频道都合并进去
      const nameMap = {}
      ;[...(v.rows || []), ...(v.homeRows || [])].forEach(r => {
        const ref = String(r?.ref || '').trim()
        const name = String(r?.name || '').trim()
        if (ref && name) nameMap[ref] = name
      })
      await http.put(api, {
        url: String(v.url || 'https://t.me').trim().replace(/\/+$/, ''),
        count: String(v.count ?? '').trim(),
        channelUsername: refs(v.rows),
        homeChannelUsername: refs(v.homeRows),
        pic,
        channelNameMap: nameMap,
      })
      message.success('已保存')
      onSaved && onSaved()
    } catch (e) {
      if (!e?.errorFields) message.error(e?.message || '保存失败')
    } finally { setBusy(false) }
  }

  const reset = async () => {
    setBusy(true)
    try {
      await http.delete(api)
      form.setFieldsValue({url: 'https://t.me', count: '', rows: [], homeRows: []})
      setPic(true)
      message.success('已恢复默认')
      onSaved && onSaved()
    } catch (e) { message.error(e?.message || '重置失败') } finally { setBusy(false) }
  }

  const channelList = (name, label) => (
    <Form.Item label={label} className="tg-channel-label">
      <Form.List name={name}>
        {(fields, {add, remove}) => (
          <div className="domain-list tg-channels">
            {fields.map(field => (
              <div className="domain-item tg-channel-item" key={field.key}>
                <Form.Item {...field} name={[field.name, 'name']} className="tg-ch-name">
                  <Input placeholder="显示名称（可选）"/>
                </Form.Item>
                <Form.Item {...field} name={[field.name, 'ref']} className="tg-ch-user">
                  <Input placeholder="频道用户名，如 alyp_TV"/>
                </Form.Item>
                <MinusCircleOutlined className="dynamic-delete-button" onClick={() => remove(field.name)}/>
              </div>
            ))}
            <div className="domain-item">
              <span className="domain-label"/>
              <Button type="dashed" className="domain-add" onClick={() => add()} icon={<PlusOutlined/>}>添加频道</Button>
              <span className="domain-del-ph"/>
            </div>
          </div>
        )}
      </Form.List>
    </Form.Item>
  )

  return (
    <Form form={form} layout="vertical" className="cfg-form domain-form login-form">
      {cfg?.hint ? <Alert className="domain-hint" type="info" message={cfg.hint}/> : null}
      <Form.Item label="TG域名" name="url">
        <Input placeholder="https://t.me"/>
      </Form.Item>
      <Form.Item label="单频道资源数量" name="count">
        <Input placeholder="留空表示不限制"/>
      </Form.Item>
      {channelList('homeRows', '首页频道列表')}
      {channelList('rows', '搜索频道列表')}
      <Form.Item label="显示图片">
        <Switch checked={pic} onChange={setPic}/>
      </Form.Item>
      <div className="domain-footer">
        <span/>
        <div className="domain-footer-main">
          <Button onClick={reset} loading={busy}>恢复默认</Button>
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" loading={busy} onClick={save}>保存</Button>
        </div>
      </div>
    </Form>
  )
}

function TgSouSetting({api, cfg, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const [pic, setPic] = useState(false)

  useEffect(() => {
    http.get(`${api}/config`).then(d => {
      const c = d || {}
      const names = c.channelNameMap || {}
      const list = Array.isArray(c.channelUsername)
        ? c.channelUsername
        : String(c.channelUsername || '').split(',').map(s => s.trim()).filter(Boolean)
      form.setFieldsValue({
        url: c.url || 'https://t.me',
        count: c.count === '' || c.count === undefined || c.count === null ? '' : String(c.count),
        rows: list.map(u => ({name: names[u] || '', ref: String(u).trim()})),
      })
      setPic(Boolean(c.pic))
    }).catch(() => {})
  }, [])

  const save = async () => {
    setBusy(true)
    try {
      const v = await form.validateFields()
      const rows = (v.rows || []).filter(r => r && String(r.ref || '').trim())
      await http.put(`${api}/config`, {
        url: String(v.url || 'https://t.me').trim().replace(/\/+$/, ''),
        count: String(v.count ?? '').trim(),
        // 注意：上游插件对 channelUsername 只认数组（字符串会被 join 成空），必须传数组
        channelUsername: rows.map(r => String(r.ref).trim()),
        pic,
        channelNameMap: Object.fromEntries(
          rows.filter(r => String(r.name || '').trim())
            .map(r => [String(r.ref).trim(), String(r.name).trim()])
        ),
      })
      message.success('已保存')
      onSaved && onSaved()
    } catch (e) {
      if (!e?.errorFields) message.error(e?.message || '保存失败')
    } finally { setBusy(false) }
  }

  const reset = () => {
    form.setFieldsValue({url: 'https://t.me', count: '', rows: []})
    setPic(false)
    message.info('已恢复默认，点保存后生效')
  }

  return (
    <Form form={form} layout="vertical" className="cfg-form domain-form login-form">
      {cfg?.hint ? <Alert className="domain-hint" type="info" message={cfg.hint}/> : null}
      <Form.Item label="TG域名" name="url">
        <Input placeholder="https://t.me"/>
      </Form.Item>
      <Form.Item label="单频道资源数量" name="count">
        <Input placeholder="留空表示不限制"/>
      </Form.Item>
      <Form.Item label="频道列表" className="tg-channel-label">
        <Form.List name="rows">
          {(fields, {add, remove}) => (
            <div className="domain-list tg-channels">
              {fields.map((field) => (
                <div className="domain-item tg-channel-item" key={field.key}>
                  <Form.Item {...field} name={[field.name, 'name']} className="tg-ch-name">
                    <Input placeholder="名称（可选）"/>
                  </Form.Item>
                  <Form.Item {...field} name={[field.name, 'ref']} className="tg-ch-user">
                    <Input placeholder="频道用户名，如 douerpan"/>
                  </Form.Item>
                  <MinusCircleOutlined className="dynamic-delete-button" onClick={() => remove(field.name)}/>
                </div>
              ))}
              <div className="domain-item">
                <span className="domain-label"/>
                <Button type="dashed" className="domain-add" onClick={() => add()} icon={<PlusOutlined/>}>
                  添加频道
                </Button>
                <span className="domain-del-ph"/>
              </div>
            </div>
          )}
        </Form.List>
      </Form.Item>
      <Form.Item label="显示图片">
        <Switch checked={pic} onChange={setPic}/>
      </Form.Item>
      <div className="domain-footer">
        <span/>
        <div className="domain-footer-main">
          <Button onClick={reset}>重置</Button>
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" loading={busy} onClick={save}>保存</Button>
        </div>
      </div>
    </Form>
  )
}

/**
 * schema: tg-video —— TG 频道视频直连（MTProto）
 * 填 API ID / API Hash，用手机号或扫码登录一次；登录态（session）自动存库，之后按频道拉视频。
 */
function TgVideoSetting({api, cfg, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const [st, setSt] = useState({authorized: false, account: null, authStatus: 'idle', apiHashSet: false})
  const [loginOpen, setLoginOpen] = useState(false)
  const [mode, setMode] = useState('qr')
  const [phone, setPhone] = useState('')
  const [auth, setAuth] = useState(null)
  const [code, setCode] = useState('')
  const [loadingCh, setLoadingCh] = useState(false)
  const timer = useRef(null)

  const stopPoll = () => {
    if (timer.current) { clearInterval(timer.current); timer.current = null }
  }

  const load = () => {
    http.get(`${api}/config`).then(d => {
      const c = d || {}
      setSt({
        authorized: Boolean(c.authorized),
        account: c.account || null,
        authStatus: c.authStatus || 'idle',
        apiHashSet: Boolean(c.apiHashSet),
      })
      form.setFieldsValue({
        apiId: c.apiId || '',
        apiHash: c.apiHashSet ? '' : (c.apiHash || ''),
        session: '',
        rows: (c.channels || []).map(x => ({name: x.name || '', ref: String(x.ref || '')})),
      })
    }).catch(() => {})
  }
  useEffect(() => { load(); return stopPoll }, [])

  const pollStatus = (id) => {
    stopPoll()
    timer.current = setInterval(async () => {
      try {
        const d = (await http.get(`${api}/login/status`, {params: {id}, skipErrorToast: true})) || {}
        setAuth(prev => ({...prev, ...d}))
        if (d.status === 'authorized') {
          stopPoll()
          message.success(d.account?.name ? `登录成功：${d.account.name}` : '登录成功')
          setSt({authorized: true, account: d.account || null, authStatus: 'authorized'})
          setLoginOpen(false)
          load()
        } else if (['failed', 'cancelled', 'expired'].includes(d.status)) {
          stopPoll()
          if (d.status === 'failed') message.error(d.error || '登录失败')
        }
      } catch (e) {
        stopPoll()
      }
    }, 2000)
  }

  const startLogin = async () => {
    try {
      const v = await form.validateFields(['apiId', 'apiHash']).catch(() => ({}))
      const body = {mode, apiId: v.apiId || undefined, apiHash: v.apiHash || undefined}
      if (mode === 'phone') {
        if (!/^\+\d{6,16}$/.test(phone.trim())) return message.warning('手机号要带国家区号，例如 +8613800000000')
        body.phone = phone.trim()
      }
      const d = (await http.post(`${api}/login`, body)) || {}
      setAuth(d)
      pollStatus(d.id)
    } catch (e) { /* 拦截器已提示 */ }
  }

  const submitLogin = async () => {
    if (!auth?.id) return
    const step = auth.status
    if (!['code', 'password', 'email', 'emailCode'].includes(step)) return
    try {
      const d = (await http.post(`${api}/login/input`, {id: auth.id, step, value: code.trim()})) || {}
      setAuth(prev => ({...prev, ...d}))
      setCode('')
      pollStatus(auth.id)
    } catch (e) { /* 拦截器已提示 */ }
  }

  const cancelLogin = async () => {
    try { if (auth?.id) await http.post(`${api}/login/cancel`, {id: auth.id}) } catch (e) {}
    stopPoll()
    setAuth(null)
    setCode('')
    setLoginOpen(false)
  }

  const logout = async () => {
    Modal.confirm({
      title: '退出 Telegram 登录？',
      content: '会清空已保存的会话（Token），需要重新登录才能拉视频。',
      okText: '退出登录',
      okButtonProps: {danger: true},
      onOk: async () => {
        await http.post(`${api}/logout`, {})
        message.success('已退出登录')
        setSt({authorized: false, account: null, authStatus: 'idle'})
        load()
      },
    })
  }

  const pullChannels = async () => {
    setLoadingCh(true)
    try {
      const list = (await http.get(`${api}/channels`)) || []
      const cur = form.getFieldValue('rows') || []
      const have = new Set(cur.map(r => String(r?.ref || '')))
      const add = list
        .filter(x => x && !have.has(String(x.ref)))
        .map(x => ({name: x.name || '', ref: String(x.ref)}))
      form.setFieldsValue({rows: [...cur, ...add]})
      message.success(add.length ? `已导入 ${add.length} 个频道` : '没有新频道可导入')
    } catch (e) { /* 拦截器已提示 */ } finally { setLoadingCh(false) }
  }

  const save = async () => {
    setBusy(true)
    try {
      const v = await form.validateFields()
      const rows = (v.rows || []).filter(r => r && String(r.ref || '').trim())
      const body = {
        apiId: String(v.apiId || '').trim(),
        channels: rows.map(r => ({ref: String(r.ref).trim(), name: String(r.name || '').trim()})),
      }
      // 留空表示沿用已保存的 API Hash（传空会被后端判定为未填）
      if (String(v.apiHash || '').trim()) body.apiHash = String(v.apiHash).trim()
      if (String(v.session || '').trim()) body.session = String(v.session).trim()
      await http.put(`${api}/config`, body)
      message.success('已保存')
      onSaved && onSaved()
      load()
    } catch (e) {
      if (!e?.errorFields) message.error(e?.message || '保存失败')
    } finally { setBusy(false) }
  }

  const reset = async () => {
    Modal.confirm({
      title: '重置 TG视频 配置？',
      content: '会清空 API ID / API Hash / Token / 频道列表，登录态一并失效。',
      okText: '重置',
      okButtonProps: {danger: true},
      onOk: async () => {
        await http.delete(`${api}/config`)
        message.success('已重置')
        load()
      },
    })
  }

  const statusTag = st.authorized
    ? <><Tag color="success">已登录</Tag>{st.account?.name ? <Tag color="blue">{st.account.name}</Tag> : null}{st.account?.username ? <Tag>@{st.account.username}</Tag> : null}</>
    : <span className="login-state-tip">未登录</span>

  const needStep = auth && ['code', 'password', 'email', 'emailCode'].includes(auth.status)
  const stepLabel = {code: '验证码', password: '两步验证密码', email: '邮箱地址', emailCode: '邮箱验证码'}

  return (
    <Form form={form} layout="vertical" className="cfg-form domain-form login-form">
      <div className="login-top">
        <div className="login-state">{statusTag}</div>
        <div className="login-actions">
          {st.authorized
            ? <Button size="small" danger onClick={logout}>退出登录</Button>
            : <Button className="login-verify" onClick={() => { setAuth(null); setCode(''); setLoginOpen(true) }}>登录 Telegram</Button>}
        </div>
      </div>
      {cfg?.hint ? <Alert className="domain-hint" type="info" message={cfg.hint}/> : null}
      <Form.Item label="API ID" name="apiId" rules={[{required: true, message: '请填写 API ID'}]}>
        <Input placeholder="从 my.telegram.org 获取，如 6627460"/>
      </Form.Item>
      <Form.Item
        label="API Hash"
        name="apiHash"
        extra={st.apiHashSet ? '已保存，留空表示不修改' : ''}
        rules={[st.apiHashSet ? {} : {required: true, message: '请填写 API Hash'}]}
      >
        <Input placeholder={st.apiHashSet ? '已保存，留空不修改' : '32 位十六进制'}/>
      </Form.Item>
      <Form.Item label="Token（登录会话，留空表示不修改）" name="session">
        <Input.TextArea rows={2} placeholder="扫码/手机号登录后自动写入；也可粘贴现成 session"/>
      </Form.Item>
      <Form.Item label="频道列表" className="tg-channel-label">
        <Form.List name="rows">
          {(fields, {add, remove}) => (
            <div className="domain-list tg-channels">
              {fields.map((field) => (
                <div className="domain-item tg-channel-item" key={field.key}>
                  <Form.Item {...field} name={[field.name, 'name']} className="tg-ch-name">
                    <Input placeholder="名称"/>
                  </Form.Item>
                  <Form.Item {...field} name={[field.name, 'ref']} className="tg-ch-user">
                    <Input placeholder="频道用户名或 ID，如 cjsyww"/>
                  </Form.Item>
                  <MinusCircleOutlined className="dynamic-delete-button" onClick={() => remove(field.name)}/>
                </div>
              ))}
              <div className="domain-item tg-ch-actions">
                <Button type="dashed" className="domain-add" onClick={() => add()} icon={<PlusOutlined/>}>添加频道</Button>
                <Button size="small" loading={loadingCh} disabled={!st.authorized} onClick={pullChannels}>
                  从账号导入
                </Button>
              </div>
            </div>
          )}
        </Form.List>
      </Form.Item>
      <div className="domain-footer">
        <span/>
        <div className="domain-footer-main">
          <Button onClick={reset}>重置</Button>
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" loading={busy} onClick={save}>保存</Button>
        </div>
      </div>

      <Modal
        title="登录 Telegram"
        open={loginOpen}
        onCancel={cancelLogin}
        footer={null}
        width={380}
      >
        {!auth ? (
          <div className="tg-login">
            <Tabs size="small" activeKey={mode} onChange={setMode}>
              <TabPane tab="扫码登录" key="qr"/>
              <TabPane tab="手机号" key="phone"/>
            </Tabs>
            {mode === 'phone' ? (
              <Input
                value={phone}
                onChange={e => setPhone(e.target.value)}
                placeholder="+8613800000000"
                className="tg-phone"
              />
            ) : (
              <div className="tg-qr-tip">点下面的按钮生成二维码，用 Telegram 手机端「设置 → 设备 → 扫描二维码」扫一下即可</div>
            )}
            <Button type="primary" block onClick={startLogin}>
              {mode === 'phone' ? '发送验证码' : '生成二维码'}
            </Button>
          </div>
        ) : (
          <div className="tg-login">
            {auth.status === 'qr' && auth.qr
              ? <img className="tg-qr" src={auth.qr} alt="Telegram 登录二维码"/>
              : null}
            {auth.status === 'qr'
              ? <div className="tg-qr-tip">等待扫码确认…（二维码会自动刷新）</div>
              : null}
            {auth.status === 'connecting' ? <div className="tg-qr-tip">正在连接 Telegram…</div> : null}
            {needStep ? (
              <>
                <div className="tg-qr-tip">
                  请输入{stepLabel[auth.status] || auth.status}
                  {auth.delivery ? `（已发送到 ${auth.delivery}）` : ''}
                  {auth.hint ? `：${auth.hint}` : ''}
                </div>
                <Input.Password
                  value={code}
                  onChange={e => setCode(e.target.value)}
                  placeholder={stepLabel[auth.status] || '输入内容'}
                  onPressEnter={submitLogin}
                />
                <Button type="primary" block onClick={submitLogin} style={{marginTop: 10}}>提交</Button>
              </>
            ) : null}
            {auth.error ? <div className="login-msg">{auth.error}</div> : null}
            <Button block onClick={cancelLogin} style={{marginTop: 8}}>取消登录</Button>
          </div>
        )}
      </Modal>
    </Form>
  )
}

/** WebDAV 配置同步：备份 / 恢复 / 双向同步 */
function WebDavSync() {
  const [form] = Form.useForm()
  const [cfg, setCfg] = useState({})
  const [busy, setBusy] = useState('')
  const load = async () => {
    try {
      const d = await http.get('/webdav/config')
      setCfg(d || {})
      form.setFieldsValue(d || {})
    } catch (e) { console.error(e) }
  }
  useEffect(() => { load() }, [])

  const save = async () => {
    const v = await form.validateFields()
    setBusy('save')
    try { await http.put('/webdav/config', v); message.success('配置已保存'); load() }
    catch (e) { message.error(e?.message || '保存失败') }
    finally { setBusy('') }
  }
  const run = async (action, label) => {
    setBusy(action)
    try {
      const d = await http.post(`/webdav/${action}`)
      const act = d?.action === 'pull' ? '已从远端恢复' : d?.action === 'push' ? '已备份到远端' : (d?.message || label)
      message.success(`${act}${d?.size ? `（${(d.size / 1024).toFixed(1)} KB）` : ''}`)
      load()
    } catch (e) { message.error(e?.message || `${label}失败`) }
    finally { setBusy('') }
  }
  const pull = () => Modal.confirm({
    title: '从 WebDAV 恢复',
    content: '会用远端备份覆盖本机全部配置（当前配置会先存一份本地快照）。确定继续？',
    okText: '覆盖恢复', okButtonProps: {danger: true}, cancelText: '取消',
    onOk: () => run('pull', '恢复'),
  })
  const time = (t) => t ? dayjs(t).format('YYYY-MM-DD HH:mm:ss') : '—'
  // 远端报错常带一整段 XML，标签里只显示可读的一行，完整内容放 title
  const shortErr = (t) => {
    const s = String(t || '')
    const m = s.match(/<s:message>([\s\S]*?)<\/s:message>/i) || s.match(/<s:exception>([\s\S]*?)<\/s:exception>/i)
    const plain = (m ? m[1] : s.replace(/<[^>]+>/g, ' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
    return plain.length > 60 ? plain.slice(0, 60) + '…' : plain
  }

  return (
    <div className="cfg-wrap">
      <div className="pan-form-card">
        <Alert type="info" showIcon style={{marginBottom: 14}}
               message="把配置库整体备份到 WebDAV（NAS / 坚果云 / Nextcloud 等）"
               description="远端文件为带时间戳的 JSON 信封；「双向同步」会比较时间戳，远端更新则拉取，否则上传本机配置。WebDAV 自身的连接信息不参与备份。"/>
        <div className="cfg-form-grid">
          <Form form={form} layout="vertical" size="small">
            <Form.Item name="url" label="WebDAV 地址"
                       rules={[{required: true, message: '如 https://dav.example.com/dav/'}]}>
              <Input placeholder="https://dav.example.com/dav/"/>
            </Form.Item>
            <Form.Item name="path" label="远程文件名">
              <Input placeholder="/catpaw-config.json"/>
            </Form.Item>
            <Form.Item name="username" label="账号">
              <Input placeholder="WebDAV 用户名" autoComplete="off"/>
            </Form.Item>
            <Form.Item name="password" label="密码 / 应用口令">
              <Input.Password placeholder="应用专用口令" autoComplete="new-password"/>
            </Form.Item>
            <Form.Item name="auto" label="自动同步" valuePropName="checked">
              <Switch size="small"/>
            </Form.Item>
          </Form>
          <div className="wd-status">
            <div>上次备份：<b>{time(cfg.lastPushAt)}</b></div>
            <div>上次恢复：<b>{time(cfg.lastPullAt)}</b></div>
            <div>状态：{cfg.lastError
              ? <Tag color="error" title={cfg.lastError}>{shortErr(cfg.lastError)}</Tag>
              : <Tag color="success">正常</Tag>}</div>
            <div className="wd-tip">提示：坚果云请使用「应用口令」而不是登录密码；自签证书的 NAS 也可直连。</div>
          </div>
        </div>
        <Space wrap style={{marginTop: 8}}>
          <Button type="primary" size="small" loading={busy === 'save'} onClick={save}>保存配置</Button>
          <Button size="small" loading={busy === 'test'} onClick={() => run('test', '连接测试')}>测试连接</Button>
          <Button size="small" loading={busy === 'sync'} onClick={() => run('sync', '同步')}>双向同步</Button>
          <Button size="small" loading={busy === 'push'} onClick={() => run('push', '备份')}>备份到远端</Button>
          <Button size="small" danger loading={busy === 'pull'} onClick={pull}>从远端恢复</Button>
        </Space>
      </div>
    </div>
  )
}

/** 「+ 添加」彩色图标：统一 18px 视口，替代原来的字符符号 */
const ADD_ICON_BODY = {
  cms: <><circle cx="12" cy="12" r="9" fill="#f5222d"/><circle cx="12" cy="12" r="3.6" fill="#fff"/></>,
  t4: <path d="M12 2.5 21.5 12 12 21.5 2.5 12z" fill="#1677ff"/>,
  emby: <><rect x="2.5" y="4.5" width="19" height="15" rx="3" fill="#52c41a"/><path d="M10 8.8v6.4l5.4-3.2z" fill="#fff"/></>,
  alist: <><rect x="3" y="4" width="18" height="4" rx="1.4" fill="#722ed1"/><rect x="3" y="10" width="18" height="4" rx="1.4" fill="#9254de"/><rect x="3" y="16" width="18" height="4" rx="1.4" fill="#b37feb"/></>,
  'js-local': <><path d="M6 2h7l5 5v15H6z" fill="#fa8c16"/><path d="M13 2l5 5h-5z" fill="#ffd591"/><path d="M9.6 13h1.4v4.1c0 1.1-.7 1.7-1.8 1.7-.5 0-1-.1-1.4-.4l.6-1.2c.2.1.5.2.7.2.3 0 .5-.2.5-.4z" fill="#fff"/></>,
  'js-external': <><path d="M13.5 3.5h7v7h-2v-3.6l-6.7 6.7-1.4-1.4 6.7-6.7h-3.6z" fill="#13c2c2"/><path d="M4 6h6v2H6v10h10v-4h2v6H4z" fill="#13c2c2"/></>,
}

function AddKindIcon({kind}) {
  const body = ADD_ICON_BODY[kind]
  if (!body) return null
  return <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">{body}</svg>
}

/** 「+ 添加」→ CMS / T4 / Emby：独立新增表单，直接写各自的采集站 / 服务器配置 */
function AddBuiltinDialog({kind, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const info = ADD_KINDS.find(x => x.key === kind) || ADD_KINDS[0]
  const isEmby = kind === 'emby'
  const api = kind === 't4' ? '/t4/list' : '/cms/list'

  const add = async () => {
    const v = await form.validateFields()
    setBusy(true)
    try {
      if (isEmby) {
        await http.post('/emby/login', {
          host: String(v.host || '').trim(),
          username: String(v.username || '').trim(),
          password: String(v.password || ''),
          name: String(v.name || '').trim(),
        })
      } else {
        const list = await http.get(api, {skipErrorToast: true}) || []
        const row = {name: String(v.name || '').trim(), address: String(v.address || '').trim()}
        if (list.some(r => String(r?.address || '').trim() === row.address)) {
          message.warning('该接口地址已存在，换个地址再试')
          return
        }
        await http.put(api, [...list, row])
      }
      message.success('已添加，站源列表正在刷新')
      form.resetFields()
      onSaved && onSaved()
    } catch (e) {
      message.error(e?.message || '添加失败')
    } finally { setBusy(false) }
  }

  return (
    <div className="cfg-wrap">
      <Alert type="info" showIcon style={{marginBottom: 12}}
             message={`${info.label} · ${info.desc}`}
             description={isEmby
               ? '填写地址 / 用户名 / 密码，保存时自动登录并拉取媒体库，成功后作为独立站源注册。'
               : '保存后写入采集站列表，约 5 秒内作为独立站源出现在站源列表里。'}/>
      <Form form={form} layout="vertical" size="small">
        {isEmby ? (
          <>
            <Form.Item name="host" label="服务器地址" rules={[{required: true, message: '请填写服务器地址'}]}>
              <Input placeholder="https://emby.example.com:8096"/>
            </Form.Item>
            <Form.Item name="username" label="用户名" rules={[{required: true, message: '请填写用户名'}]}>
              <Input/>
            </Form.Item>
            <Form.Item name="password" label="密码"><Input.Password/></Form.Item>
            <Form.Item name="name" label="显示名称">
              <Input placeholder="可留空"/>
            </Form.Item>
          </>
        ) : (
          <>
            <Form.Item name="name" label="名称" rules={[{required: true, message: '请填写名称'}]}>
              <Input placeholder={kind === 't4' ? '例如：我的 T4 源' : '例如：我的 CMS 源'}/>
            </Form.Item>
            <Form.Item name="address" label="接口地址" rules={[{required: true, message: '请填写接口地址'}]}>
              <Input placeholder="http://xxx/api.php/provide/vod"/>
            </Form.Item>
          </>
        )}
      </Form>
      <div className="domain-footer" style={{marginTop: 10}}>
        <span/>
        <div className="domain-footer-main">
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" loading={busy} onClick={add}>添加</Button>
        </div>
      </div>
    </div>
  )
}

function AddCustomDialog({kind, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState('')
  const info = ADD_KINDS.find(x => x.key === kind) || ADD_KINDS[0]

  const load = async () => {
    try { setRows(await http.get('/custom-sources/list', {skipErrorToast: true}) || []) }
    catch (e) { console.error(e) }
  }
  useEffect(() => { load(); form.setFieldsValue({kind, path: '/', url: ''}) }, [kind])

  const add = async () => {
    const v = await form.validateFields()
    setBusy('add')
    try {
      await http.post('/custom-sources/add', {...v, kind, enabled: true})
      message.success('已添加，站源列表正在刷新')
      form.resetFields()
      form.setFieldsValue({kind, path: '/', url: ''})
      load()
      onSaved && onSaved()
    } catch (e) { message.error(e?.message || '添加失败') }
    finally { setBusy('') }
  }
  const test = async () => {
    const v = await form.getFieldsValue(true)
    setBusy('test')
    try {
      const d = await http.post('/custom-sources/test', {...v, kind})
      message.success(d?.message || '连接成功')
    } catch (e) { message.error(e?.message || '连接失败') }
    finally { setBusy('') }
  }
  const remove = async (key) => {
    try { await http.delete(`/custom-sources/${encodeURIComponent(key)}`); load(); onSaved && onSaved() }
    catch (e) { message.error(e?.message || '删除失败') }
  }

  const isLocal = kind === 'js-local'
  const isAlist = kind === 'alist'
  return (
    <div className="cfg-wrap">
      <Alert type={isLocal || kind === 'js-external' ? 'warning' : 'info'} showIcon style={{marginBottom: 12}}
             message={`${info.label} · ${info.desc}`}
             description={kind.startsWith('js-')
               ? '脚本在服务端沙箱里运行，只能使用 __CAT_UTIL__.req 发请求，不能读写本机文件。请只添加可信来源的脚本。'
               : '保存后会作为独立站源注册，约 5 秒后生效。'}/>
      <Form form={form} layout="vertical" size="small">
        <Form.Item name="name" label="名称" rules={[{required: true, message: '请填写站源名称'}]}>
          <Input placeholder="例如：我的 Alist"/>
        </Form.Item>
        {isLocal ? (
          <Form.Item name="path" label="JS 文件绝对路径" rules={[{required: true, message: '请填写文件路径'}]}>
            <Input placeholder="D:/catpaw/js/my-source.js"/>
          </Form.Item>
        ) : (
          <Form.Item name="url" label={kind === 'cat-external' ? '配置清单 URL' : (isAlist ? 'Alist 地址' : '脚本 URL')}
                     rules={[{required: true, message: '请填写地址'}]}>
            <Input placeholder={isAlist ? 'https://alist.example.com' : 'https://example.com/source.js'}/>
          </Form.Item>
        )}
        {isAlist && <>
          <Form.Item name="path" label="根目录">
            <Input placeholder="/"/>
          </Form.Item>
          <Form.Item name="token" label="令牌（或留空用账号密码）">
            <Input placeholder="Alist 管理令牌"/>
          </Form.Item>
          <Form.Item name="username" label="账号（可选）"><Input/></Form.Item>
          <Form.Item name="password" label="密码（可选）"><Input.Password/></Form.Item>
        </>}
      </Form>
      <Space wrap style={{marginBottom: 12}}>
        <Button type="primary" size="small" loading={busy === 'add'} onClick={add}>添加</Button>
        <Button size="small" loading={busy === 'test'} onClick={test}>测试连接</Button>
      </Space>
      {rows.length > 0 && (
        <div className="cs-list">
          <div className="cfg-form-title">已添加的自定义源</div>
          {rows.map(r => (
            <div className="cs-row" key={r.key}>
              <span className="cs-kind">{KIND_LABELS[r.kind] || r.kind}</span>
              <span className="cs-name">{r.name}</span>
              <span className="cs-url">{r.url || r.path}</span>
              <Button danger type="text" size="small" onClick={() => remove(r.key)}>删除</Button>
            </div>
          ))}
        </div>
      )}
      <div className="domain-footer" style={{marginTop: 10}}>
        <span/>
        <div className="domain-footer-main"><Button onClick={onCancel}>关闭</Button></div>
      </div>
    </div>
  )
}

/** 上游源网盘站：域名 / Cookie / 账号密码 / 验证 / 聚合解析 */
function PanSiteSetting({api, checkApi, aggApi, cfg: def, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [state, setState] = useState(null)
  const [busy, setBusy] = useState('')
  const [agg, setAgg] = useState(true)
  const load = async () => {
    try {
      const d = await http.get(api, {skipErrorToast: true}) || {}
      form.setFieldsValue({
        name: d.name, urls: (d.urls || []).join('\n'),
        cookie: d.cookie, username: d.username, password: d.password,
      })
      setState(d.state || null)
      const a = await http.get(aggApi, {skipErrorToast: true})
      setAgg(a?.agg !== false)
    } catch (e) { console.error(e) }
  }
  useEffect(() => { load() }, [api])
  const collect = async () => {
    const v = await form.validateFields()
    return {
      urls: String(v.urls || '').split(/[\n,，]+/).map(x => x.trim()).filter(Boolean),
      cookie: String(v.cookie || '').trim(),
      username: String(v.username || '').trim(),
      password: String(v.password || ''),
      agg,
    }
  }
  const save = async () => {
    setBusy('save')
    try { await http.put(api, await collect()); message.success('入库成功'); load(); onSaved && onSaved() }
    catch (e) { message.error(e?.message || '入库失败') }
    finally { setBusy('') }
  }
  const check = async () => {
    setBusy('check')
    try {
      await http.put(api, await collect())
      const r = await http.post(checkApi, await collect(), {skipErrorToast: true})
      message[r?.valid ? 'success' : 'warning'](r?.message || '验证完成')
      load()
    } catch (e) { message.error(e?.message || '验证失败') }
    finally { setBusy('') }
  }
  const toggleAgg = async (v) => {
    setAgg(v)
    try { await http.put(aggApi, {agg: v}) } catch (e) { message.error(e?.message || '保存失败'); setAgg(!v) }
  }
  const showAccount = def?.key === 'jying'

  return (
    <Form form={form} layout="vertical" size="small" className="domain-form">
      <Alert className="domain-hint" type={state?.valid ? 'success' : 'info'} showIcon
             message={`${def?.name || '网盘站'} · ${def?.hint || ''}`}
             description={state?.message
               ? `上次验证：${state.message}${state.checkedAt ? `（${dayjs(state.checkedAt).format('MM-DD HH:mm')}）` : ''}`
               : '点「验证」用 Cookie 或账号密码检测源有效性。'}/>
      <Form.Item label="站源名称"><Input value={`${def?.name || ''} [网盘]`} readOnly/></Form.Item>
      <Form.Item name="urls" label="域名列表（每行一个，使用第一个）">
        <Input.TextArea rows={2} placeholder="https://…"/>
      </Form.Item>
      <Form.Item name="cookie" label="Cookie">
        <Input.TextArea rows={3} placeholder="粘贴完整 Cookie，如 skip_go_warning=1;admin_session=…"/>
      </Form.Item>
      {showAccount && <>
        <Form.Item name="username" label="账号"><Input/></Form.Item>
        <Form.Item name="password" label="密码"><Input.Password/></Form.Item>
      </>}
      <Form.Item label="聚合解析">
        <Switch size="small" checked={agg} onChange={toggleAgg}/>
        <span style={{fontSize: 11, color: 'var(--theme-muted)', marginLeft: 8}}>
          开启时一次解析全部网盘线路；关闭只取第一条
        </span>
      </Form.Item>
      <div className="domain-footer">
        <Button size="small" loading={busy === 'check'} onClick={check}>验证</Button>
        <div className="domain-footer-main">
          <Button onClick={onCancel}>取消</Button>
          <Button type="primary" loading={busy === 'save'} onClick={save}>保存</Button>
        </div>
      </div>
    </Form>
  )
}

/** 盘搜：merged_by_type 架构，可选 TG 频道 / 搜索插件 / 网盘类型 */
function PanSouSetting({api, onCancel, onSaved}) {
  const [form] = Form.useForm()
  const [busy, setBusy] = useState(false)
  const arr = v => Array.isArray(v) ? v : String(v || '').split(',').map(s => s.trim()).filter(Boolean)
  const load = async () => {
    try {
      const d = await http.get(api, {skipErrorToast: true}) || {}
      form.setFieldsValue({
        url: d.url || 'https://so.111651.xyz/',
        channels: arr(d.channels),
        plugins: arr(d.plugins),
        cloudTypes: arr(d.cloudTypes),
      })
    } catch (e) { console.error(e) }
  }
  useEffect(() => { load() }, [])
  const save = async () => {
    const v = await form.validateFields()
    setBusy(true)
    try {
      await http.put(api, {
        url: String(v.url || '').trim(),
        channels: arr(v.channels),
        plugins: arr(v.plugins),
        cloudTypes: arr(v.cloudTypes),
      })
      message.success('入库成功')
      onSaved && onSaved()
    } catch (e) { message.error(e?.message || '入库失败') }
    finally { setBusy(false) }
  }
  const reset = async () => {
    try { await http.delete(api); message.success('已重置'); load(); onSaved && onSaved() }
    catch (e) { message.error(e?.message || '重置失败') }
  }
  return (
    <Form form={form} layout="vertical" size="small" className="domain-form">
      <Alert className="domain-hint" type="info" showIcon
             message="盘搜已优化"
             description="POST /api/search 带 channels/plugins/cloud_types，读 data.merged_by_type（服务端按网盘分组去重）；搜索结果用短 token 缓存，不再把链接塞进 ID。默认 https://so.111651.xyz/。"/>
      <Form.Item label="名称">
        <Input value="盘搜" readOnly/>
        <span style={{fontSize: 11, color: 'var(--theme-muted)'}}>改名请用站源列表里的铅笔按钮</span>
      </Form.Item>
      <Form.Item name="url" label="API 地址" rules={[{required: true, message: '请填写 API 地址'}]}>
        <Input placeholder="https://so.111651.xyz/"/>
      </Form.Item>
      <Form.Item name="channels" label="TG 频道" extra={`共 ${PANSOU_CHANNELS.length} 个可选，留空则用默认全部`}>
        <Select mode="multiple" allowClear showSearch placeholder="选择参与搜索的频道"
                options={psoOpts(PANSOU_CHANNELS)} maxTagCount={3} filterOption={(input, o) => o.value.toLowerCase().includes(input.toLowerCase())}/>
      </Form.Item>
      <Form.Item name="plugins" label="搜索插件" extra={`共 ${PANSOU_PLUGINS.length} 个可选，留空则用默认全部`}>
        <Select mode="multiple" allowClear showSearch placeholder="选择参与搜索的插件"
                options={psoOpts(PANSOU_PLUGINS)} maxTagCount={3} filterOption={(input, o) => o.value.toLowerCase().includes(input.toLowerCase())}/>
      </Form.Item>
      <Form.Item name="cloudTypes" label="网盘类型" extra="留空则用默认全部 12 种">
        <Select mode="multiple" allowClear showSearch placeholder="选择要搜索的网盘类型"
                options={psoOpts(PANSOU_CLOUD_TYPES)} maxTagCount={4}/>
      </Form.Item>
      <CfgFooter onReset={reset} onCancel={onCancel} onSave={save} saving={busy}/>
    </Form>
  )
}

/** 本地DB：管理 <NODE_PATH>/dudb 下的 SQLite 文件 */
function DudbSetting({api, onCancel}) {
  const [files, setFiles] = useState([])
  const [dir, setDir] = useState('')
  const [limit, setLimit] = useState(3)
  const [proxyPlay, setProxyPlay] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)

  function load() {
    return Promise.all([http.get(`${api}/list`), http.get(`${api}/settings`)]).then(([list, settings]) => {
      setFiles(list?.files || [])
      setDir(list?.dir || '')
      setLimit(Number(settings?.searchDbLimit) || 3)
      setProxyPlay(settings?.proxyPlay === true)
      setDirty(false)
    }).catch(() => {})
  }
  useEffect(() => { load() }, [api])

  function move(index, delta) {
    const target = index + delta
    if (target < 0 || target >= files.length) return
    setFiles(prev => {
      const next = [...prev]
      ;[next[index], next[target]] = [next[target], next[index]]
      return next
    })
    setDirty(true)
  }

  async function saveOrder() {
    try {
      setBusy(true)
      await http.put(`${api}/order`, {order: files.map(f => f.name)})
      message.success('排序已保存')
      await load()
    } finally { setBusy(false) }
  }

  async function saveSettings() {
    try {
      setBusy(true)
      const next = await http.post(`${api}/settings`, {searchDbLimit: Number(limit) || 3, proxyPlay})
      setLimit(Number(next?.searchDbLimit) || 3)
      setProxyPlay(next?.proxyPlay === true)
      setDirty(false)
      message.success('设置已保存')
    } finally { setBusy(false) }
  }

  function doUpload(file, overwrite) {
    const form = new FormData()
    form.append('file', file)
    setUploading(true)
    return http.post(`${api}/upload${overwrite ? '?overwrite=1' : ''}`, form)
      .then(() => { message.success(`${overwrite ? '覆盖' : '上传'}成功: ${file.name}`); return load() })
      .catch(err => {
        if (err?.payload?.data?.exists) {
          return new Promise(resolve => {
            Modal.confirm({
              title: `覆盖已有文件 ${file.name}？`,
              content: '同名 .db 文件已存在，继续上传会替换磁盘上的原文件。',
              okText: '覆盖', okType: 'danger', cancelText: '取消',
              onOk: () => doUpload(file, true).then(resolve, resolve),
              onCancel: () => resolve(),
            })
          })
        }
      })
      .finally(() => setUploading(false))
  }

  function remove(name) {
    Modal.confirm({
      title: `删除 ${name}？`,
      content: '会立即从磁盘移除，且不可恢复。',
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        try { await http.delete(`${api}/file/${encodeURIComponent(name)}`); message.success(`已删除 ${name}`); await load() }
        catch (e) {}
      },
    })
  }

  const columns = [
    {title: '文件', dataIndex: 'name', ellipsis: true},
    {title: '大小', dataIndex: 'size_str', width: 80},
    {
      title: '修改时间', dataIndex: 'mtime', width: 150,
      render: v => v ? dayjs(v).format('YYYY-MM-DD HH:mm') : '-',
    },
    {
      title: '操作', key: 'op', width: 150,
      render: (_, row, index) => (
        <Space size={4}>
          <Button size="small" disabled={index === 0} onClick={() => move(index, -1)}>↑</Button>
          <Button size="small" disabled={index === files.length - 1} onClick={() => move(index, 1)}>↓</Button>
          <Button size="small" danger onClick={() => remove(row.name)}>删除</Button>
        </Space>
      ),
    },
  ]

  return (
    <div className="dudb-setting">
      <Alert type="info" showIcon style={{marginBottom: 12}}
        message="本地 DB 文件管理"
        description={<div>
          <div>上传固定目录：<code>{dir || '读取中…'}</code></div>
          <div>1. 仅识别 .db 文件，且文件大小 ≥ 1KB</div>
          <div>2. 排序通过 ↑↓ 调整，调整后点「保存排序」持久化</div>
          <div>3. 当前搜索范围：前 {Math.max(1, Number(limit) || 1)} 个（{files.slice(0, Math.max(1, Number(limit) || 1)).map(f => f.name).join('、') || '无'}）；每个库最多 50 条</div>
          <div>4. 删除会立即从磁盘移除，不可恢复</div>
        </div>}/>
      <Space wrap style={{marginBottom: 12}}>
        <Upload accept=".db" showUploadList={false} beforeUpload={file => {
          if (!/\.db$/i.test(file.name)) { message.error('只能上传 .db 文件'); return false }
          doUpload(file, false)
          return false
        }}>
          <Button type="primary" loading={uploading}>上传 DB</Button>
        </Upload>
        <Button onClick={load} loading={uploading}>刷新</Button>
        <Button onClick={saveOrder} loading={busy} disabled={!dirty}>保存排序</Button>
      </Space>
      {files.length === 0
        ? <div className="cfg-empty">还没有 DB 文件，点上传开始</div>
        : <Table size="small" rowKey="name" pagination={false} dataSource={files} columns={columns}/>}
      <Divider style={{margin: '16px 0'}}/>
      <Space wrap align="center">
        <span>搜索设置：</span>
        <span>只搜索索引前</span>
        <InputNumber min={1} max={99} value={limit} onChange={v => { setLimit(v); setDirty(true) }}/>
        <span>个 DB 文件</span>
        <Button type="primary" onClick={saveSettings} loading={busy}>保存设置</Button>
        <Button onClick={onCancel}>关闭</Button>
      </Space>
      <div style={{marginTop: 12, color: 'var(--text-secondary, #888)'}}>
        <Space wrap align="center">
          <span>播放模式：</span>
          <Switch checked={proxyPlay} onChange={setProxyPlay}/>
          <span>走本地 m3u8 代理（旧模式）</span>
        </Space>
        <div style={{marginTop: 4, fontSize: 12}}>
          默认关闭＝播放器直连源站（推荐）；开启则把 m3u8 交给服务端代理清洗，切换后点「保存设置」生效。
        </div>
      </div>
    </div>
  )
}

/** 本地JS：管理 <NODE_PATH>/js 下的 JS 猫源；保存后每个 .js 自动成为可播放站源 */
function JsFilesSetting({api, onCancel, onRefresh}) {
  const [files, setFiles] = useState([])
  const [dir, setDir] = useState('')
  const [maxMb, setMaxMb] = useState(5)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [fileName, setFileName] = useState('')
  const [code, setCode] = useState('')
  const [remoteUrl, setRemoteUrl] = useState({name: '', url: ''})

  function load() {
    return http.get(`${api}/list`).then(data => {
      setFiles(data?.files || [])
      setDir(data?.dir || '')
      setMaxMb(Number(data?.maxMb) || 5)
      setDirty(false)
    }).catch(() => {})
  }
  useEffect(() => { load() }, [api])

  const changed = async (fn, okText) => {
    try { setBusy(true); await fn(); message.success(okText); await load(); onRefresh && onRefresh() }
    finally { setBusy(false) }
  }

  function move(index, delta) {
    const target = index + delta
    if (target < 0 || target >= files.length) return
    setFiles(prev => { const next = [...prev]; ;[next[index], next[target]] = [next[target], next[index]]; return next })
    setDirty(true)
  }

  function doUpload(file, overwrite) {
    const form = new FormData()
    form.append('file', file)
    setUploading(true)
    return http.post(`${api}/upload${overwrite ? '?overwrite=1' : ''}`, form)
      .then(() => { message.success(`${overwrite ? '覆盖' : '上传'}成功: ${file.name}`); return load().then(() => onRefresh && onRefresh()) })
      .catch(err => {
        if (err?.payload?.data?.exists) {
          return new Promise(resolve => {
            Modal.confirm({
              title: `覆盖已有文件 ${file.name}？`,
              content: '同名 .js 已存在，继续会替换磁盘上的原文件并立刻生效。',
              okText: '覆盖', okType: 'danger', cancelText: '取消',
              onOk: () => doUpload(file, true).then(resolve, resolve),
              onCancel: () => resolve(),
            })
          })
        }
      })
      .finally(() => setUploading(false))
  }

  function saveCode(overwrite) {
    if (!fileName.trim()) { message.error('请填写文件名'); return }
    if (!code.trim()) { message.error('请粘贴 JS 代码'); return }
    setBusy(true)
    return http.post(`${api}/save`, {name: fileName, code, overwrite})
      .then(() => { message.success(`已保存 ${fileName}`); return load().then(() => onRefresh && onRefresh()) })
      .catch(err => {
        if (err?.payload?.data?.exists) {
          return new Promise(resolve => {
            Modal.confirm({
              title: `覆盖已有文件 ${fileName}？`,
              content: '同名 .js 会被替换并立即重新加载。',
              okText: '覆盖', okType: 'danger', cancelText: '取消',
              onOk: () => saveCode(true).then(resolve, resolve),
              onCancel: () => resolve(),
            })
          })
        }
      })
      .finally(() => setBusy(false))
  }

  function importUrl(overwrite) {
    if (!remoteUrl?.name || !remoteUrl?.url) { message.error('请填写文件名和 URL'); return }
    setBusy(true)
    return http.post(`${api}/import`, {name: remoteUrl.name, url: remoteUrl.url, overwrite})
      .then(() => { message.success(`已导入 ${remoteUrl.name}`); return load().then(() => onRefresh && onRefresh()) })
      .catch(err => {
        if (err?.payload?.data?.exists) {
          return new Promise(resolve => {
            Modal.confirm({
              title: `覆盖已有文件 ${remoteUrl.name}？`,
              content: '同名 .js 会被替换并立即重新加载。',
              okText: '覆盖', okType: 'danger', cancelText: '取消',
              onOk: () => importUrl(true).then(resolve, resolve),
              onCancel: () => resolve(),
            })
          })
        }
      })
      .finally(() => setBusy(false))
  }

  function remove(name) {
    Modal.confirm({
      title: `删除 ${name}？`,
      content: '会立即从磁盘移除并从站源列表消失，不可恢复。',
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: () => changed(() => http.delete(`${api}/file/${encodeURIComponent(name)}`), `已删除 ${name}`),
    })
  }

  const columns = [
    {title: '文件（站源 key）', dataIndex: 'name', ellipsis: true},
    {title: '大小', dataIndex: 'size_str', width: 80},
    {title: '修改时间', dataIndex: 'mtime', width: 150, render: v => v ? dayjs(v).format('YYYY-MM-DD HH:mm') : '-'},
    {title: '操作', key: 'op', width: 150, render: (_, row, index) => (
      <Space size={4}>
        <Button size="small" disabled={index === 0} onClick={() => move(index, -1)}>↑</Button>
        <Button size="small" disabled={index === files.length - 1} onClick={() => move(index, 1)}>↓</Button>
        <Button size="small" danger onClick={() => remove(row.name)}>删除</Button>
      </Space>
    )},
  ]

  return (
    <div className="dudb-setting">
      <Alert type="info" showIcon style={{marginBottom: 12}}
        message="本地 JS 站源管理"
        description={<div>
          <div>保存目录：<code>{dir || '读取中…'}</code></div>
          <div>1. 每个 .js 文件自动成为独立站源，文件名就是站源 key（可用 ↑↓ 调整顺序）</div>
          <div>2. 支持神秘包 ESM 写法（import / export default），保存后即可在客户端播放</div>
          <div>3. 同一文件名再次保存会覆盖原脚本；删除不可恢复（单个文件上限 {maxMb}MB）</div>
        </div>}/>
      <Space wrap style={{marginBottom: 12}}>
        <Upload accept=".js" showUploadList={false} beforeUpload={file => {
          if (!/\.js$/i.test(file.name)) { message.error('只能上传 .js 文件'); return false }
          doUpload(file, false); return false
        }}>
          <Button type="primary" loading={uploading}>上传 JS</Button>
        </Upload>
        <Button onClick={load} loading={busy}>刷新</Button>
        <Button onClick={() => changed(() => http.put(`${api}/order`, {order: files.map(f => f.name)}), '排序已保存')}
                loading={busy} disabled={!dirty}>保存排序</Button>
      </Space>
      {files.length === 0
        ? <div className="cfg-empty">还没有 JS 文件，上传或在下面粘贴代码保存</div>
        : <Table size="small" rowKey="name" pagination={false} dataSource={files} columns={columns}/>}
      <Divider style={{margin: '16px 0'}}/>
      <div className="cfg-form-title">粘贴代码保存</div>
      <Space wrap style={{marginBottom: 8}}>
        <Input style={{width: 220}} placeholder="文件名，例如：我的源.js" value={fileName} onChange={e => setFileName(e.target.value)}/>
        <Button type="primary" loading={busy} onClick={() => saveCode(false)}>保存为站源</Button>
      </Space>
      <Input.TextArea rows={7} placeholder="粘贴神秘包 / 猫源 JS 脚本全文（export default {meta, api}）" value={code} onChange={e => setCode(e.target.value)}/>
      <Divider style={{margin: '16px 0'}}/>
      <div className="cfg-form-title">从 URL 导入并保存</div>
      <Space wrap>
        <Input style={{width: 220}} placeholder="文件名，例如：远程源.js" value={remoteUrl.name || ''} onChange={e => setRemoteUrl(v => ({...v, name: e.target.value}))}/>
        <Input style={{width: 320}} placeholder="https://example.com/source.js" value={remoteUrl.url || ''} onChange={e => setRemoteUrl(v => ({...v, url: e.target.value}))}/>
        <Button loading={busy} onClick={() => importUrl(false)}>导入保存</Button>
      </Space>
      <div className="domain-footer" style={{marginTop: 12}}><span/><div className="domain-footer-main"><Button onClick={onCancel}>关闭</Button></div></div>
    </div>
  )
}

/** 按后端 schema 分派渲染 */
function SourceCfgForm({cfg, siteName, onSaved, onCancel, afterChange, onRefresh}) {
  if (!cfg) return null
  const name = siteName.replace(/\[.*?\]/g, '').trim()
  switch (cfg.form) {
    case 'domain-list':
      return <SiteDomainSetting api={cfg.api} name={name} speedApi={cfg.speedApi} hint={cfg.hint}
                                siteKey={cfg.key} accountTab={cfg.accountTab}
                                onSaved={onSaved} onCancel={onCancel}/>
    case 'dudb':
      return <DudbSetting api={cfg.api} onCancel={onCancel}/>
    case 'js-files':
      return <JsFilesSetting api={cfg.api} onCancel={onCancel} onRefresh={onRefresh}/>
    case 'server-list':
      return <EmbySetting api={cfg.api} onCancel={onCancel}/>
    case 'json-list':
      return <JsonListSetting api={cfg.api} fields={cfg.fields} onCancel={onCancel}/>
    case 'key-value':
      return <KeyValueSetting api={cfg.api} fields={cfg.fields} onCancel={onCancel}/>
    case 'tg-channel':
      return <TgChannelSetting api={cfg.api} cfg={cfg} onCancel={onCancel} onSaved={onSaved}/>
    case 'tg-sou':
      return <TgSouSetting api={cfg.api} cfg={cfg} onCancel={onCancel} onSaved={onSaved}/>
    case 'tg-video':
      return <TgVideoSetting api={cfg.api} cfg={cfg} onCancel={onCancel} onSaved={onSaved}/>
    case 'pan-sou':
      return <PanSouSetting api={cfg.api} cfg={cfg} onCancel={onCancel} onSaved={onSaved}/>
    case 'pan-site':
      return <PanSiteSetting api={cfg.api} checkApi={cfg.checkApi} aggApi={cfg.aggApi}
                             cfg={cfg} onCancel={onCancel} onSaved={onSaved}/>
    default:
      return <div className="cfg-empty">不支持的配置类型：{cfg.form}</div>
  }
}

function AccountInfo({api, checkUrl, onChecked}) {
  const [form] = Form.useForm();
  const [result, setResult] = useState(null);
  const [checking, setChecking] = useState(false);

  const submit = async () => {
    try {
      const data = await form.validateFields()
      await http.put(api, data)
      message.success('入库成功')
      doCheck()
    } catch (e) {
      console.error(e)
      message.error(`入库失败：${e?.message}`)
    }
  }

  const doCheck = async () => {
    if (!checkUrl) return;
    setChecking(true);
    try {
      const r = await http.post(checkUrl, {}, {skipErrorToast: true});
      setResult(r);
      onChecked && onChecked(r);
    } catch (e) {
      const r = {valid: false, error: e?.message || '验证失败'};
      setResult(r);
      onChecked && onChecked(r);
    } finally { setChecking(false); }
  }

  useEffect(() => {
    http.get(api)
      .then(data => {
        form.setFieldsValue(data)
      })
  }, [])

  return (
    <Form form={form}>
      <Form.Item label={"账号"} name="username">
        <Input/>
      </Form.Item>
      <Form.Item label={"密码"} name="password">
        <Input.Password/>
      </Form.Item>
      <Form.Item label={null}>
        <div className="btns">
          <Button type="primary" onClick={submit}>保存</Button>
          {checkUrl && <Button onClick={doCheck} loading={checking}>验证</Button>}
        </div>
        {result && <div className="qc-status"><StatusTags r={result}/></div>}
      </Form.Item>
    </Form>
  )
}

function TGSou() {
  const [form] = Form.useForm();
  const formItemLayout = {
    labelCol: { span: 6 },
    wrapperCol: { span: 18 },
  };
  const formItemLayoutWithOutLabel = {
    wrapperCol: { span: 18, offset: 6 },
  };

  const submit = async () => {
    const data = await form.validateFields()
    console.log('data', data)
    try {
      await http.put('/tgsou/config', data)
      message.success('入库成功')
    } catch (e) {
      console.error(e)
      message.error(`入库失败：${e?.message}`)
    }
  }

  useEffect(() => {
    http.get('/tgsou/config')
      .then(data => {
        form.setFieldsValue(data)
      })
  }, [])

  return (
    <Form form={form} {...formItemLayout}>
      <Form.Item label={"服务器地址"} name="url">
        <Input/>
      </Form.Item>
      <Form.List
        name="channelUsername"
        rules={[
          {
            required: true,
            message: '请添加频道'
          },
        ]}
      >
        {(fields, { add, remove }, { errors }) => (
          <>
            {fields.map((field, index) => (
              <Form.Item
                label={index === 0 ? '频道列表' : ''}
                required={false}
                key={field.key}
                {...(index === 0 ? formItemLayout : formItemLayoutWithOutLabel)}
                style={{marginBottom: 12}}
              >
                <Form.Item
                  {...field}
                  validateTrigger={['onChange', 'onBlur']}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: "请输入频道名",
                    },
                  ]}
                  noStyle
                >
                  <Input placeholder="请输入频道名" style={{ width: '60%' }}/>
                </Form.Item>
                {fields.length > 1 ? (
                  <MinusCircleOutlined
                    className="dynamic-delete-button"
                    onClick={() => remove(field.name)}
                  />
                ) : null}
              </Form.Item>
            ))}
            <Form.Item label={''} {...formItemLayoutWithOutLabel}>
              <Button
                type="dashed"
                onClick={() => add()}
                style={{ width: '60%' }}
                icon={<PlusOutlined />}
              >
                添加频道
              </Button>
              <Form.ErrorList errors={errors} />
            </Form.Item>
          </>
        )}
      </Form.List>
      <Form.Item label={"单频道资源数量"} name="count">
        <InputNumber min={1}/>
      </Form.Item>
      <Form.Item label={"显示图片"} name="pic">
        <Switch />
      </Form.Item>
      <Form.Item label={null}>
        <Button type="primary" onClick={submit}>
          保存
        </Button>
      </Form.Item>
    </Form>
  )
}

function TGChannel() {
  const [form] = Form.useForm();
  const formItemLayout = {
    labelCol: { span: 6 },
    wrapperCol: { span: 18 },
  };
  const formItemLayoutWithOutLabel = {
    wrapperCol: { span: 18, offset: 6 },
  };
  const api = '/tgchannel/config'

  const submit = async () => {
    const data = await form.validateFields()
    console.log('data', data)
    try {
      await http.put(api, data)
      message.success('入库成功')
    } catch (e) {
      console.error(e)
      message.error(`入库失败：${e?.message}`)
    }
  }

  useEffect(() => {
    http.get(api)
      .then(data => {
        form.setFieldsValue(data)
      })
  }, [])

  return (
    <Form form={form} {...formItemLayout}>
      <Form.Item
        label={"TG域名"}
        name="url"
        rules={[
          {required: true, message: "请输入TG域名"}
        ]}
        extra={
        <div>
          需完整代理t.me域名，至少需要支持以下链接
          <p style={{margin: 0}}>1. 频道页面：https://t.me/s/xx，并且会带分页参数before=yy、搜索参数q=zz</p>
          <p style={{margin: 0}}>2. 消息详情页：https://t.me/xx/yy</p>
        </div>
        }
      >
        <Input style={{ width: '60%' }}/>
      </Form.Item>
      <h3>首页</h3>
      <Form.List
        name="homeChannelUsername"
        rules={[
          {
            required: true,
            message: '请添加频道'
          },
        ]}
      >
        {(fields, { add, remove }, { errors }) => (
          <>
            {fields.map((field, index) => (
              <Form.Item
                label={index === 0 ? '频道列表' : ''}
                required={false}
                key={field.key}
                {...(index === 0 ? formItemLayout : formItemLayoutWithOutLabel)}
                style={{marginBottom: 12}}
              >
                <Form.Item
                  {...field}
                  validateTrigger={['onChange', 'onBlur']}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: "请输入频道名",
                    },
                  ]}
                  noStyle
                >
                  <Input placeholder="请输入频道名" style={{ width: '60%' }}/>
                </Form.Item>
                {fields.length > 1 ? (
                  <MinusCircleOutlined
                    className="dynamic-delete-button"
                    onClick={() => remove(field.name)}
                  />
                ) : null}
              </Form.Item>
            ))}
            <Form.Item label={''} {...formItemLayoutWithOutLabel}>
              <Button
                type="dashed"
                onClick={() => add()}
                style={{ width: '60%' }}
                icon={<PlusOutlined />}
              >
                添加频道
              </Button>
              <Form.ErrorList errors={errors} />
            </Form.Item>
          </>
        )}
      </Form.List>
      <h3>搜索</h3>
      <Form.Item label={"单频道资源数量"} name="count">
        <InputNumber min={1}/>
      </Form.Item>
      <Form.List
        name="channelUsername"
        rules={[
          {
            required: true,
            message: '请添加频道'
          },
        ]}
      >
        {(fields, { add, remove }, { errors }) => (
          <>
            {fields.map((field, index) => (
              <Form.Item
                label={index === 0 ? '频道列表' : ''}
                required={false}
                key={field.key}
                {...(index === 0 ? formItemLayout : formItemLayoutWithOutLabel)}
                style={{marginBottom: 12}}
              >
                <Form.Item
                  {...field}
                  validateTrigger={['onChange', 'onBlur']}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: "请输入频道名",
                    },
                  ]}
                  noStyle
                >
                  <Input placeholder="请输入频道名" style={{ width: '60%' }}/>
                </Form.Item>
                {fields.length > 1 ? (
                  <MinusCircleOutlined
                    className="dynamic-delete-button"
                    onClick={() => remove(field.name)}
                  />
                ) : null}
              </Form.Item>
            ))}
            <Form.Item label={''} {...formItemLayoutWithOutLabel}>
              <Button
                type="dashed"
                onClick={() => add()}
                style={{ width: '60%' }}
                icon={<PlusOutlined />}
              >
                添加频道
              </Button>
              <Form.ErrorList errors={errors} />
            </Form.Item>
          </>
        )}
      </Form.List>
      <Form.Item label={null}>
        <Button type="primary" onClick={submit}>
          保存
        </Button>
      </Form.Item>
    </Form>
  )
}

const TableRow = (props) => {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props['data-row-key'],
  });

  const style = {
    ...props.style,
    transform: CSS.Translate.toString(transform),
    transition,
    cursor: 'move',
    ...(isDragging ? { position: 'relative', zIndex: 9999 } : {}),
  };

  return <tr {...props} ref={setNodeRef} style={style} {...attributes} {...listeners} />;
};

/** 站源配置能力由后端 /website/sources 声明（schema 驱动），此处不再硬编码映射 */

/** 配置里站源 key 带 nodejs_ 前缀，域名相关接口用裸 key */
const bareKey = (key) => (key || '').replace(/^nodejs_/, '');

/** 站源名结尾的分类后缀（`花卷 [网盘]`），与后端 router.js 的正则保持一致 */
const GROUP_SUFFIX_RE = /\s*[\[〖][^\[\]〖〗]{1,8}[\]〗]\s*$/;
const stripGroupSuffix = (name) => String(name || '').replace(GROUP_SUFFIX_RE, '').trim();

/** 与后端 site-order.js 一致：传入的去重前置，SOURCE_GROUPS 里没提到的按默认顺序补齐 */
const normalizeGroupOrder = (order) => {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(order) ? order : []) {
    const g = String(item || '').trim()
    if (!g || seen.has(g)) continue
    seen.add(g)
    out.push(g)
  }
  for (const g of SOURCE_GROUPS) {
    if (!seen.has(g)) { seen.add(g); out.push(g) }
  }
  return out
}

/** 拖拽手柄图标（2 列 × 3 行圆点） */
function GripIcon() {
  // 24×24 可点击区域（WCAG 2.5.8），图标本身仍是 12×18
  return (
    <span className="grip-handle" aria-hidden="true">
      <svg className="grip-dots" width="12" height="18" viewBox="0 0 12 18">
        {[3, 9].map(x => [3, 9, 15].map(y => <circle key={`${x}-${y}`} cx={x} cy={y} r="1.6" fill="currentColor"/>))}
      </svg>
    </span>
  );
}

/** 展开/收起箭头 */
function Chevron({up}) {
  return (
    <svg className={`chevron ${up ? 'up' : ''}`} width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8.6h16L12 17.2z" fill="currentColor"/>
    </svg>
  );
}

const gotoAccountTab = (tab, key) =>
  window.dispatchEvent(new CustomEvent('catpaw:goto-login', {detail: {tab, key}}))
const accountTabOf = (key) =>
  TG_SITE_KEYS.includes(key) ? 'tg'
    : (LOGIN_SITE_KEYS.includes(key) || PAN_SITE_KEYS.includes(key)) ? 'site' : ''

/** 站源显示名：<基础名> [分类]，基础名优先用自定义名 */
const siteDisplayName = (site) => {
  const base = site.customName || site.defaultName || stripGroupSuffix(site.name);
  return `${base} [${site.group || '影视'}]`;
};

/**
 * 「按类型」视图的分组名。
 *
 * type 来自站源声明的 meta.type（index.config.js 里每个源都有），
 * 数值含义沿用 CatVod 约定：0~9 影视，10~19 阅读，20~29 漫画，30~39 音乐，40~49 网盘。
 * 只给常见值配中文说明，其余直接显示 `type <n>`。
 */
// 「按类型」视图的分组键与显示名统一在 site-type.js（与静态核对脚本共用一份）

/** 分类标签自定义排序弹窗里的一行：拖拽手柄 + 上移/下移按钮 */
function SortableGroupRow({group, count, index, total, onMove}) {
  const {attributes, listeners, setNodeRef, transform, transition, isDragging} = useSortable({id: group});
  const style = {transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 2 : undefined};
  return (
    <div ref={setNodeRef} style={style} className={`group-order-row ${isDragging ? 'dragging' : ''}`}>
      <span className="gor-handle" {...attributes} {...listeners}><GripIcon/></span>
      <span className="gor-name">{group}</span>
      <span className="gor-count">{count || 0} 个源</span>
      <span className="gor-ops">
        <button disabled={index === 0} onClick={() => onMove(index, index - 1)} title="上移"><UpOutlined/></button>
        <button disabled={index === total - 1} onClick={() => onMove(index, index + 1)} title="下移"><DownOutlined/></button>
      </span>
    </div>
  )
}

/** 上游风格 · 可拖拽站源行 */
function SortableSiteRow({site, status, testing, testResult, draggable = true, onTest, onEnable, onEdit, onRename, onDelete}) {
  // 「按类型」视图下拖拽没有意义（拖过去会改分类而不是类型），直接禁用
  const {attributes, listeners, setNodeRef, transform, transition, isDragging} = useSortable({id: site.key, disabled: !draggable});
  const style = {transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 2 : undefined};
  const health = site.health
  // 健康等级：服务端给 level 就用它；老数据只有 lastOk 时按上次结果退化
  const healthLevel = health?.level || (health?.lastOk === false ? 'down' : health?.lastOk ? 'healthy' : 'unknown')
  // 低分源在左侧竖条上单独标色（slow=橙、down=红），不影响"已配置/待配置/已停用"三态
  const healthBar = healthLevel === 'slow' ? 'hb-slow' : healthLevel === 'down' ? 'hb-down' : ''
  // 左侧竖条：已配置=绿、待配置=橙、已停用=红。不用整行染色，扫一列就能分辨
  const stateClass = site.enable === false ? 'st-off' : status === 'ok' ? 'st-ok' : status === 'unset' ? 'st-unset' : '';
  return (
    <div ref={setNodeRef} style={style} className={`site-row ${stateClass} ${healthBar} ${isDragging ? 'dragging' : ''}`}>
      {draggable
        ? <span className="site-handle" {...attributes} {...listeners}><GripIcon/></span>
        : <span className="site-handle site-handle-off" aria-hidden="true"/>}
      <div className="site-name">
        <span className="site-title">{siteDisplayName(site)}</span>
        {/* 标识：搜索框按「名称 / 标识」都能命中，展示出来方便对照配置与日志 */}
        <span className="site-key" title={`站源标识：${site.key}`}>{site.key}</span>
      </div>
      {/* 所有标签放同一列：名字长短 / 有无自定义标签不再影响「需登录」「已配置」的横向位置 */}
      <div className="site-badges">
        {site.customName && <Tag className="site-tag site-tag-custom">自定义</Tag>}
        {site.t4 && <Tag className="site-tag" color="blue">T4</Tag>}
        {site.cms && <Tag className="site-tag" color="blue">CMS</Tag>}
        {LOGIN_TAG_KEYS.includes(bareKey(site.key)) && (
          <Tag className="site-tag site-tag-login" color="orange"
               title="登录入口在「账号 → 站源账号」，点这里直达"
               onClick={(e) => {
                 e.stopPropagation()
                 gotoAccountTab('site', bareKey(site.key))
               }}>需登录</Tag>
        )}
        {status === 'checking' && <Tag className="site-status" color="processing">验证中</Tag>}
        {status === 'ok' && <Tag className="site-status" color="success">已配置</Tag>}
      </div>
      {/* 右侧信息与操作：健康分/体检结果在左，图标按钮与开关成组在右，中间用细线隔开 */}
      <div className="site-side">
        {testResult && (() => {
          const err = String(testResult.err || '')
          // 超时 ≠ 源坏了：进程刚重启时 /test 内部要做域名探测，20s 内跑不完很常见，
          // 之前一律标红，看着像源全挂了。超时用橙色单独一档。
          const slow = !testResult.ok && /超时|timeout|ETIMEDOUT|ECONNABORTED/i.test(err)
          return (
            <span className={`site-test-res ${testResult.ok ? 'ok' : slow ? 'slow' : 'bad'}`}
                  title={testResult.ok
                    ? (testResult.count > 0 ? `${testResult.count} 条结果` : `${testResult.cls || 0} 个分类`)
                    : slow
                      ? `${err}：源可能只是刚重启、域名记忆还没建立好，稍后再点一次即可，不影响正常播放`
                      : err}>
              {testResult.ok
                ? <><CheckCircleFilled/> {testResult.ms}ms · {testResult.count > 0 ? `${testResult.count}条` : `${testResult.cls || 0}个分类`}</>
                : slow ? <><SyncOutlined spin={false}/> {err}</> : err}
            </span>
          )
        })()}
        {health?.lastMs != null && !testResult && (
          <span className={`site-health lv-${healthLevel}`}
                title={`${health.score != null ? `健康分 ${health.score}（${health.level || 'unknown'}） · ` : ''}上次${health.lastAction || '请求'}：${health.lastOk ? '正常' : '异常'}${health.lastErr ? ` · ${health.lastErr}` : ''}${health.lastAt ? ` · ${new Date(health.lastAt).toLocaleString()}` : ''}`}>
            {/* 行内只留最短信号：状态点 + 分数 + 耗时，完整原因放 title，避免挤得站源名折行 */}
            <span className="site-health-dot"/>
            {health.score != null && <b className="site-health-score">{health.score}</b>}
            <span className="site-health-ms">{health.lastMs}ms</span>
          </span>
        )}
        {/* 域名选择统一放到「配置站点」里，行内不再显示：不同源网址数量不同，会把右侧挤成参差不齐 */}
        <span className="site-ops">
          {onTest && (
            <button className={`site-test ${testing ? 'busy' : ''}`} onClick={onTest} disabled={testing}
                    title="单源体检：与「批量体检」同一接口，结果计入健康分">
              <ThunderboltOutlined/>
            </button>
          )}
          {onRename && (
            <button className="site-edit site-rename" onClick={onRename} title="自定义名称">
              <FormOutlined/>
            </button>
          )}
          {onEdit && <button className="site-edit site-cfg" onClick={onEdit} title="配置站点"><SettingOutlined/></button>}
          {onDelete && (
            <button className="site-edit site-del" onClick={onDelete} title="删除这个自建站源">
              <DeleteOutlined/>
            </button>
          )}
          {/* 启用开关固定放最右侧，方便整列对齐快速扫视 / 操作 */}
          <Switch className="site-switch" size="small" checked={site.enable !== false} onChange={onEnable}/>
        </span>
      </div>
    </div>
  )
}

/** 分类区块：整块都是拖放目标，空分类也能接收站源（拖进来即改分类） */
function SiteGroupZone({group, children, droppable = true}) {
  const {setNodeRef, isOver} = useDroppable({id: `zone:${group}`, disabled: !droppable});
  return (
    <div ref={setNodeRef} className={`site-group ${isOver ? 'drop-over' : ''}`}>
      {children}
    </div>
  )
}

/**
 * 「陌上尘」按钮一键隐藏的站源：仅控制配置中心站源列表的展示，
 * 不改动 dataSource / 不写 /sites/list，因此不影响客户端实际可用性与真实启用状态。
 */
const HIDE_SITE_KEYS = new Set([
  'nodejs_getav', 'nodejs_manko', 'nodejs_huangdou', 'nodejs_chengguo', 'nodejs_jinguoduanju',
  'nodejs_xingmengasmr', 'nodejs_mizhi', 'nodejs_prshinezenx',
  'nodejs_binafuren', 'nodejs_wz91', 'nodejs_ai91', 'nodejs_nai11',
])

function Sites({hideSensitive = false}) {
  const [dataSource, setDataSource] = useState([])
  const [editSite, setEditSite] = useState(null)
  const [domainInfo, setDomainInfo] = useState({})
  const [domainBusy, setDomainBusy] = useState(null)
  const [cfgSourceList, setCfgSourceList] = useState([])
  const [cfgCheck, setCfgCheck] = useState({})
  // 网盘类（type 41）里的第三方资源站：不在 video.sites 里，单独列一段
  const [panSites, setPanSites] = useState([])
  // 分类筛选：all = 所有站源
  const [groupFilter, setGroupFilter] = useState('all')
  // 分组方式：group = 按分类（默认，网盘/影视/直播…）；type = 按站源声明的 type 字段
  const [groupMode, setGroupMode] = useState('group')
  // 自定义分类标签顺序：配置中心标签栏 / 分区顺序 / 客户端 /config 顺序共用
  const [groupOrder, setGroupOrder] = useState(() => SOURCE_GROUPS.slice())
  const [groupOrderOpen, setGroupOrderOpen] = useState(false)
  const [groupOrderDraft, setGroupOrderDraft] = useState([])
  const [groupOrderSaving, setGroupOrderSaving] = useState(false)
  // 自定义名称弹窗：renameSite = 正在编辑的站源，renameVal = 名称（不含分类后缀），renameGroup = 分类
  const [renameSite, setRenameSite] = useState(null)
  const [syncingClient, setSyncingClient] = useState(false)
  const [renameVal, setRenameVal] = useState('')
  const [renameGroup, setRenameGroup] = useState('')
  // 正在拖拽的站源（渲染 DragOverlay 跟随指针，跨分类拖动时不会被目标分组盖住）
  const [activeSite, setActiveSite] = useState(null)
  // 「+ 添加」下拉：addMenu 控制展开；addKind 非空时打开对应表单
  const [addMenu, setAddMenu] = useState(false)
  const [addKind, setAddKind] = useState('')
  // 「+ 添加」弹窗改用 fixed 定位：父级滚动容器有 overflow，absolute 会被裁掉
  const addWrapRef = useRef(null)
  const addMenuRef = useRef(null)
  const [addPos, setAddPos] = useState(null)
  // 菜单按可用空间决定向上/向下展开，始终显式算出 top，避免 CSS 类的 top 残留
  const placeAddMenu = () => {
    const btn = addWrapRef.current?.getBoundingClientRect()
    if (!btn) return
    const GAP = 6
    const EDGE = 8
    const MENU_W = 232                 // App.less 里 .site-add-menu 的固定宽度
    const vh = window.innerHeight
    const vw = window.innerWidth
    const estH = Math.min(330, Math.max(200, ADD_KINDS.length * 44 + 24))
    const below = vh - btn.bottom - GAP - EDGE
    const above = btn.top - GAP - EDGE
    const up = below < estH && above > below
    const maxH = Math.max(140, Math.min(estH, up ? above : below))
    const top = up ? Math.max(EDGE, Math.round(btn.top - GAP - maxH)) : Math.round(btn.bottom + GAP)
    // 水平方向：默认右对齐按钮；窄窗时按钮贴左边，只夹 right 会把整块推到视口外，
    // 所以再按菜单实际宽度把 left 夹进 [EDGE, vw - EDGE - 宽度]
    const maxW = Math.max(120, vw - EDGE * 2)
    const menuW = Math.min(addMenuRef.current?.offsetWidth || MENU_W, maxW)
    const left = Math.min(
      Math.max(EDGE, Math.round(btn.right - menuW)),
      Math.max(EDGE, Math.round(vw - EDGE - menuW)),
    )
    setAddPos({
      top,
      left,
      maxWidth: maxW,
      maxHeight: maxH,
    })
  }
  // 窗口尺寸变化 / 滚动时重新定位，避免菜单停在旧坐标上
  useEffect(() => {
    if (!addMenu) return
    placeAddMenu()   // 菜单刚挂载：用真实宽度再校准一次，修正首帧估计偏差
    const onMove = () => placeAddMenu()
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      window.removeEventListener('resize', onMove)
      window.removeEventListener('scroll', onMove, true)
    }
  }, [addMenu])

  // ── 站源列表美化：搜索 / 分组折叠 / 单源测速 / 改动即保存 ──
  const [search, setSearch] = useState('')
  // 默认只展开「影视」，其余分组折叠；点分组标题或搜索时自动展开
  const [expanded, setExpanded] = useState(() => new Set(['影视']))
  const [testBusy, setTestBusy] = useState(null)   // 正在测速的站源 key
  const [testRes, setTestRes] = useState({})        // key -> {ms, count, ok, err}
  const [p3Cfg, setP3Cfg] = useState({auto: false, cacheHome: false, preheat: false})
  const [p3Busy, setP3Busy] = useState(false)
  const [healthSort, setHealthSort] = useState(false) // 问题优先：低分/异常排前面
  const [savedToast, setSavedToast] = useState(false)
  const toastTimerRef = useRef(null)
  const touchedRef = useRef(false)                  // 首次加载不触发自动保存
  const saveTimerRef = useRef(null)

  const cfgMap = useMemo(() => {
    const m = {}
    cfgSourceList.forEach(s => { m[s.key] = s })
    return m
  }, [cfgSourceList])

  const loadConfigSchema = async () => {
    try {
      setCfgSourceList(await http.get('/sources', {skipErrorToast: true}) || [])
      setCfgCheck(await http.get('/sources/check', {skipErrorToast: true}) || {})
    } catch (e) {
      console.warn('sources schema failed', e)
    }
  }

  const loadDomains = async () => {
    try { setDomainInfo(await http.get('/domain-speed/list', {skipErrorToast: true}) || {}); } catch {}
  }

  const loadP3 = async () => {
    try { setP3Cfg(await http.get('/p3/config', {skipErrorToast: true}) || {auto: false}); } catch {}
  }

  useEffect(() => { loadDomains(); loadConfigSchema(); loadP3() }, [])

  // 在「账号 → 站源账号」里保存/清除凭证后，重新拉一次配置状态，徽章立即跟着变
  useEffect(() => {
    const h = () => loadConfigSchema()
    window.addEventListener('catpaw:site-account-changed', h)
    return () => window.removeEventListener('catpaw:site-account-changed', h)
  }, [])

  /** 手动切换某站源使用的域名（auto = 恢复自动测速择优） */
  const pickDomain = async (site, url) => {
    const k = bareKey(site.key)
    setDomainBusy(k)
    try {
      await http.post('/domain-speed/prefer', {source: k, url}, {skipErrorToast: true})
      message.success(url === 'auto' ? '已恢复自动测速' : `已固定使用 ${url}`)
      await loadDomains()
    } catch (e) {
      message.error(e?.message || '切换域名失败')
    } finally {
      setDomainBusy(null)
    }
  }
  const columns = useMemo(() => {
    return [
      {
        title: '站源',
        dataIndex: 'key',
        render(value, record) {
          return (
            <>
              {record.name}
              {record.t4 && <Tag style={{marginLeft: 4}} color="blue">T4</Tag>}
              {record.cms && <Tag style={{marginLeft: 4}} color="blue">CMS</Tag>}
            </>
          )
        }
      },
      {
        title: '是否启用',
        dataIndex: 'enable',
        render(value, record, index) {
          return (
            <Switch
              value={value}
              onChange={(checked) => {
                dataSource[index].enable = checked
                setDataSource([
                  ...dataSource
                ])
              }}
            />
          )
        },
        width: 120
      },
      {
        title: '操作',
        dataIndex: 'op',
        render(value, record, index) {
          return (
            <>
              <Button
                icon={<UpOutlined />}
                style={{marginRight: 8}}
                onClick={() => {
                  setDataSource((prev) => {
                    return arrayMove(prev, index, index - 1);
                  });
                }}
              />
              <Button
                icon={<DownOutlined />}
                onClick={() => {
                  setDataSource((prev) => {
                    return arrayMove(prev, index, index + 1);
                  });
                }}
              />
            </>
          )
        },
        width: 120
      },
    ]
  }, [dataSource]);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        // https://docs.dndkit.com/api-documentation/sensors/pointer#activation-constraints
        distance: 1,
      },
    }),
  );

  /**
   * 拖拽结束：既支持组内排序，也支持「拖到别的分类」= 改变该站源的分类。
   *
   * 落点可能是某个站源行（over.id = key），也可能是分类区块本身
   * （over.id = `zone:分类`，空分类或区块空白处）。跨分类时改掉 group，
   * 并把它插到目标分类里对应的位置；保存后 group 会随 /sites/list 落库。
   */
  const onDragEnd = ({ active, over }) => {
    if (!over || active.id === over.id) return;
    touchedRef.current = true;
    setDataSource((prev) => {
      const from = prev.findIndex((i) => i.key === active.id);
      if (from < 0) return prev;
      const item = prev[from];
      const rest = prev.filter((_, i) => i !== from);

      let toGroup;
      let insertAt;
      const overId = String(over.id);
      if (overId.startsWith('zone:')) {
        // 落在分类区块上：追加到该分类末尾
        toGroup = overId.slice(5);
        let last = -1;
        rest.forEach((x, i) => { if ((x.group || '影视') === toGroup) last = i; });
        insertAt = last >= 0 ? last + 1 : rest.length;
      } else {
        // 落在某个站源上：跟随它在列表里的分类与位置
        const oi = rest.findIndex((x) => x.key === over.id);
        if (oi < 0) return prev;
        toGroup = rest[oi].group || '影视';
        insertAt = oi;
      }

      const sameGroup = (item.group || '影视') === toGroup;
      // 组内只换位置，跨组才改 group；改名等其它字段一并保留
      const moved = sameGroup ? item : { ...item, group: toGroup };
      rest.splice(insertAt, 0, moved);
      return rest;
    });
  };

  const init = async () => {
    const fullConfig = await axios.get('/full-config')
    const allSites = fullConfig.data.video.sites
    setPanSites((fullConfig.data.pan?.sites) || [])

    // 分类标签顺序保存在服务端（/sites/groupOrder），换浏览器也能跟着走
    try {
      const savedOrder = await http.get('/sites/group-order', {skipErrorToast: true})
      if (Array.isArray(savedOrder?.order) && savedOrder.order.length) {
        setGroupOrder(normalizeGroupOrder(savedOrder.order))
      }
    } catch (e) {
      console.warn('group order failed', e)
    }

    const sites = await http.get('/sites/list')

    const visitedMap = {}
    const allSitesMap = {}
    allSites.forEach(site => {
      allSitesMap[site.key] = site
    })
    // 旧的取出来 过滤掉已失效的，name / 分类一律用后端最新下发的（name 里带 `[分类]` 后缀，
    // 后端每次都会剥掉旧后缀重拼，所以 DB 里存的旧名字不会累积）
    const rs = sites.filter(site => {
      visitedMap[site.key] = true
      return allSitesMap[site.key]
    }).map(site => {
      const latest = allSitesMap[site.key]
      const defaultName = latest.defaultName || stripGroupSuffix(latest.name) || stripGroupSuffix(site.name)
      return {
        ...site,
        name: latest.name || site.name,
        group: latest.group || '影视',
        // 单源测速要用到后端接口地址（/spider/<key>/<type>），从 /full-config 带下来
        api: latest.api || site.api,
        // 「按类型」视图要用真实 type，保存落库时会被白名单过滤掉
        // type 以 /full-config 的 meta.type 为准；拿不到就用 api 末段（/spider/<key>/<type>）兜底
        type: latest.type ?? typeFromApi(latest.api) ?? typeFromApi(site.api) ?? site.type,
        health: latest.health || site.health,
        // 自建源删除标记来自 /full-config 的 meta（/sites/list 里没有），必须显式补回
        deletable: latest.deletable || site.deletable,
        deleteKind: latest.deleteKind || site.deleteKind,
        defaultName,
        defaultGroup: latest.defaultGroup || latest.group || '影视',
      }
    })
    // 如果有新的站源 则追加到后面 默认启用
    allSites.forEach(site => {
      if (!visitedMap[site.key]) {
        rs.push({
          key: site.key,
          name: site.name,
          enable: true,
          t4: site.t4,
          cms: site.cms,
          deletable: site.deletable,
          deleteKind: site.deleteKind,
          api: site.api,
          type: site.type ?? typeFromApi(site.api),
          health: site.health,
          group: site.group || '影视',
          defaultName: site.defaultName || stripGroupSuffix(site.name),
          defaultGroup: site.defaultGroup || site.group || '影视',
        })
      }
    })
    console.log('dataSource', rs, sites, allSites)
    setDataSource(rs)
  }

  /** 打开编辑弹窗（名称 + 分类） */
  const openRename = (site) => {
    setRenameSite(site)
    setRenameVal(site.customName || site.defaultName || stripGroupSuffix(site.name))
    setRenameGroup(site.group || site.defaultGroup || '影视')
  }

  /**
   * 应用改名 / 改分类：customName 只存「基础名」，分类后缀由后端下发时统一拼。
   * 分类写入 group 字段，buildList 仅在 group≠默认归类时落库，选回默认归类会自动清掉覆盖。
   */
  const applyRename = () => {
    if (!renameSite) return
    const g = renameGroup || renameSite.defaultGroup || '影视'
    const val = stripGroupSuffix(renameVal).slice(0, 24).trim()
    const base = val || renameSite.defaultName || stripGroupSuffix(renameSite.name)
    setDataSource(prev => prev.map(x => x.key === renameSite.key
      ? {...x, customName: val, group: g, name: `${base} [${g}]`}
      : x))
    touchedRef.current = true
    setRenameSite(null)
    message.success('已保存，站源列表自动更新中')
  }

  /** 恢复后端默认名 + 默认分类 */
  const resetRename = () => {
    if (!renameSite) return
    const g = renameSite.defaultGroup || '影视'
    const base = renameSite.defaultName || stripGroupSuffix(renameSite.name)
    setRenameVal('')
    setRenameGroup(g)
    message.success('已填回默认值，点确定生效')
  }

  /**
   * 删除「+ 添加」创建自建站源（CMS / T4 / Emby / Alist / 本地JS / 外部JS / 外部猫源）。
   * 各类型来源不同，删除分派如下：
   *   - cms / t4          ：读 /cms/list 或 /t4/list，按 name 过滤后 PUT 写回（后端自动 invalidateSpiders）
   *   - emby              ：读 /emby/servers，按 id 过滤后 PUT 写回
   *   - custom-source     ：DELETE /custom-sources/<key>（Alist / 本地JS / 外部JS / 外部猫源统一走这条）
   * 删除后本地 dataSource 同步移除，触发 /sites/list 自动保存，清掉改名 / 分组 / 顺序残留。
   * 内置站源没有 deletable 标记，不会出现删除按钮。
   */
  const deleteSite = (site) => {
    const kind = site.deleteKind || (site.t4 ? 't4' : site.cms ? 'cms' : '')
    if (!kind) return
    const bare = bareKey(site.key)
    const label = site.customName || site.defaultName || stripGroupSuffix(site.name)
    Modal.confirm({
      title: `删除「${label}」？`,
      content: '会移除这个自建站源，站源列表随即刷新；此操作不可恢复。',
      okText: '删除', okType: 'danger', cancelText: '取消',
      onOk: async () => {
        try {
          if (kind === 'custom-source') {
            await http.delete(`/custom-sources/${encodeURIComponent(bare)}`)
          } else if (kind === 'emby') {
            const id = bare.startsWith('emby_') ? bare.slice(5) : bare
            const list = await http.get('/emby/servers', {skipErrorToast: true}) || []
            const next = list.filter(r => String(r?.id || '') !== id)
            await http.put('/emby/servers', next)
          } else {
            const api = kind === 't4' ? '/t4/list' : '/cms/list'
            const list = await http.get(api, {skipErrorToast: true}) || []
            const next = list.filter(r => String(r?.name || '').trim() !== bare)
            await http.put(api, next)
          }
          touchedRef.current = true
          setDataSource(prev => prev.filter(x => x.key !== site.key))
          message.success(`已删除「${label}」，站源正在刷新`)
        } catch (e) {
          message.error(e?.message || '删除失败')
        }
      },
    })
  }

  /**
   * 落库用的精简列表：group 与默认归类相同就不写，
   * 否则点一次保存就把全部默认分类「固化」，以后改 source-groups.js 对老库不再生效
   */
  const buildList = (list) => list.map(({ defaultName, defaultGroup, api, type, ...rest }) => {
    if (rest.group && rest.group === defaultGroup) delete rest.group
    return rest
  })

  /** 顶部浮出「已保存」，2 秒淡出 */
  const flashSaved = () => {
    setSavedToast(true)
    clearTimeout(toastTimerRef.current)
    toastTimerRef.current = setTimeout(() => setSavedToast(false), 2000)
  }

  /** 改动即保存（静默版），失败才提示 */
  const autoPersist = async (list) => {
    try {
      await http.put('/sites/list', { list: buildList(list) })
      flashSaved()
    } catch (e) {
      message.error(`自动保存失败：${e?.message || e}`)
    }
  }

  // 用户动过列表才自动保存：首屏加载、点「重置」拉回来的数据不写库
  useEffect(() => {
    if (!touchedRef.current) return
    clearTimeout(saveTimerRef.current)
    saveTimerRef.current = setTimeout(() => { autoPersist(dataSource) }, 700)
    return () => clearTimeout(saveTimerRef.current)
  }, [dataSource])

  /**
   * 服务端体检：传一个 key 就是单源体检，传多个就是批量体检。
   * 两者必须走同一个接口，否则会出现「行内闪电说正常、批量体检说失败」的口径分裂；
   * 服务端会把结果计入健康分，行内徽标和体检面板读到的才是同一份数据。
   */
  const checkSites = async (keys) => {
    // 并发 3 / 超时 20s：单源冷启动要做域名探测，12s 会被误判成超时。
    // 这里和服务端默认值保持一致，否则前端覆盖服务端配置。
    const res = await http.post('/p3/check-all', {keys, concurrency: 3, timeoutMs: 20000},
      {timeout: 300000, skipErrorToast: true})
    const results = res?.results || {}
    const next = {}
    for (const [k, r] of Object.entries(results)) {
      next[k] = {
        ms: r?.ms ?? 0, count: r?.count ?? 0, cls: r?.cls ?? 0,
        ok: Boolean(r?.ok), err: r?.ok ? '' : (r?.message || r?.err || '体检失败'),
      }
    }
    setTestRes(prev => ({...prev, ...next}))
    // 健康分也一起刷新：单源体检后行内徽标与顶部体检面板应当同步
    const snap = await http.get('/p3/health', {skipErrorToast: true})
    const sites = snap?.sites || {}
    setDataSource(prev => prev.map(s => {
      const h = sites[bareKey(s.key)]
      return h ? {...s, health: h} : s
    }))
    return results
  }

  /** 行内闪电按钮：单源体检，走的是和「批量体检」完全相同的接口与健康分 */
  const testSite = async (site) => {
    const k = bareKey(site.key)
    if (Number(site.type) !== 3) { message.info('该类型站源不支持体检'); return }
    setTestBusy(k)
    setTestRes(prev => { const n = { ...prev }; delete n[k]; return n })
    try {
      await checkSites([k])
    } catch (e) {
      setTestRes(prev => ({...prev, [k]: {ms: 0, count: 0, cls: 0, ok: false, err: e?.message || '体检失败'}}))
    } finally {
      setTestBusy(null)
    }
  }

  /** 批量体检：只测当前筛选下的影视源，完成后把服务端健康分合并回列表 */
  const runBatchTest = async () => {
    const targets = (visibleSites.length ? visibleSites : dataSource)
      .filter(s => Number(s.type) === 3 && s.enable !== false)
    if (!targets.length) { message.info('当前筛选下没有可体检的影视源'); return }
    setP3Busy(true)
    try {
      const results = await checkSites(targets.map(s => bareKey(s.key)))
      const ok = Object.values(results).filter(x => x?.ok).length
      message.success(`体检完成：${ok}/${Object.keys(results).length} 个正常`)
    } catch (e) {
      message.error(e?.message || '批量体检失败')
    } finally {
      setP3Busy(false)
    }
  }

  /** 自动优化开关：默认关闭；打开后由服务端做低分源隔离与首页缓存 */
  const toggleAuto = async () => {
    const next = {...p3Cfg, auto: !p3Cfg.auto}
    setP3Busy(true)
    try {
      const d = await http.post('/p3/config', next)
      setP3Cfg(d || next)
      message.success(d?.auto ? '自动优化已开启' : '已回到观察模式')
    } catch (e) {
      message.error(e?.message || '切换失败')
    } finally {
      setP3Busy(false)
    }
  }

  const save = async () => {
    try {
      // group 与默认归类相同就不落库：否则点一次保存就把全部默认分类「固化」，
      // 以后改 source-groups.js 的默认归类对老库不再生效
      await http.put('/sites/list', {
        list: buildList(dataSource)
      })
      message.success({
        content: (
          <>
            设置成功<br/>
            需重新加载源！<br/>
            需重新加载源！<br/>
            需重新加载源！<br/>
          </>
        ),
        duration: 5
      })
    } catch (e) {
      console.error(e);
      message.error(`设置失败：${e?.message}`)
    }
  }

  const reset = async () => {
    try {
      await http.delete('/sites/list')
      // 重置后拉回来的是默认数据，不能触发自动保存覆盖掉
      touchedRef.current = false
      clearTimeout(saveTimerRef.current)
      init()
      message.success('重置成功')
    } catch (e) {
      console.error(e);
      message.error(`重置失败：${e?.message}`)
    }
  }

  /**
   * 客户端「选择视频源」的列表顺序= /config 的数组顺序 = /sites/list 顺序，
   * 而配置页是分区展示的。这里把顺序整理成 网盘→影视→短剧→直播→搜索→音乐→EMBY→TG，
   * 让两边看到的排列一致；组内保留拖拽出来的相对位置。
   */
  const syncClientOrder = async () => {
    setSyncingClient(true)
    try {
      const list = dataSource.map(({ defaultName, defaultGroup, type, ...rest }) => {
        if (rest.group && rest.group === defaultGroup) delete rest.group
        return rest
      })
      await http.put('/sites/list', { list })
      const r = await http.post('/sites/sort-by-group', {}, { skipErrorToast: true })
      if (Array.isArray(r?.list) && r.list.length) {
        setDataSource(prev => {
          const byKey = new Map(prev.map(x => [x.key, x]))
          return r.list.map(s => ({ ...(byKey.get(s.key) || {}), ...s }))
        })
      }
      message.success({content: r?.message || '已按分类整理并保存', duration: 6})
    } catch (e) {
      message.error(`整理失败：${e?.message || e}`)
    } finally {
      setSyncingClient(false)
    }
  }

  /** 保存自定义分类顺序：服务端落库后，配置页标签栏与客户端 /config 顺序一起生效 */
  const saveGroupOrder = async (order) => {
    const next = normalizeGroupOrder(order)
    setGroupOrderSaving(true)
    try {
      const saved = await http.put('/sites/group-order', {order: next})
      setGroupOrder(Array.isArray(saved?.order) ? normalizeGroupOrder(saved.order) : next)
      setGroupOrderOpen(false)
      message.success('分类顺序已保存')
    } catch (e) {
      message.error(e?.message || '分类顺序保存失败')
    } finally {
      setGroupOrderSaving(false)
    }
  }

  useEffect(() => {
    init()
  }, []);

  const siteStatus = (key) => {
    const k = bareKey(key)
    if (domainInfo[k]?.urls?.length) return 'ok';
    if (cfgCheck[k]) return 'ok';
    // 只在「账号 → 站源账号」里配置的源（蜗牛/迷你影视/123社区/豆哔）没有独立配置面板，
    // 之前一直不显示任何徽章；这里按账号是否填齐给出明确状态
    if (LOGIN_SITE_KEYS.includes(k)) return (k in cfgCheck) ? 'unset' : '';
    if (cfgMap[k]) return 'unset';
    return '';
  };

  /** 当前分组的键：按分类用 group，按类型用 `type <n>` */
  const groupKeyOf = (site) => (groupMode === 'type' ? typeGroupKey(site) : (site.group || '影视'))

  /** 分类标签 / 分区的展示顺序：默认 SOURCE_GROUPS，用户自定义后按保存的顺序 */
  const effectiveOrder = useMemo(() => normalizeGroupOrder(groupOrder), [groupOrder])

  /** 展示用数据源：隐藏开关打开时剔掉指定站源；dataSource 本身不动，批量启停/保存仍用全集 */
  const displayDataSource = useMemo(
    () => (hideSensitive ? dataSource.filter(s => !HIDE_SITE_KEYS.has(s.key)) : dataSource),
    [dataSource, hideSensitive],
  )

  /**
   * 分区：按分类 = 网盘 / 影视 / 短剧 / 直播 / 搜索 / 音乐 / EMBY / 其他（顺序可在标签栏自定义）；
   * 按类型 = type 字段升序。组内保持用户保存的顺序。
   */
  const groupedSites = useMemo(() => {
    const buckets = new Map(effectiveOrder.map(g => [g, []]))
    displayDataSource.forEach(site => {
      const g = groupMode === 'type' ? typeGroupKey(site) : (site.group || '影视')
      if (!buckets.has(g)) buckets.set(g, [])
      buckets.get(g).push(site)
    })
    // 空分类（比如没有音乐源）不占版面；标签顺序按 effectiveOrder，
    // 不受用户拖拽出来的站源顺序影响（否则短剧源靠后时标签会跑到直播后面）
    const rank = (g) => {
      if (groupMode === 'type') {
        const n = Number(String(g).replace(/^type\s+/, ''))
        return Number.isFinite(n) ? n : 1000
      }
      const i = effectiveOrder.indexOf(g)
      return i < 0 ? effectiveOrder.length : i
    }
    return [...buckets.entries()]
      .filter(([, items]) => items.length)
      .sort((a, b) => rank(a[0]) - rank(b[0]))
  }, [displayDataSource, groupMode, effectiveOrder])

  /** 分组标签的数量统计 */
  const groupCounts = useMemo(() => {
    const m = {}
    displayDataSource.forEach(site => {
      const g = groupMode === 'type' ? typeGroupKey(site) : (site.group || '影视')
      m[g] = (m[g] || 0) + 1
    })
    return m
  }, [displayDataSource, groupMode])

  const kw = search.trim().toLowerCase()
  const hitSite = (s) => !kw
    || String(s.name || '').toLowerCase().includes(kw)
    || String(s.customName || '').toLowerCase().includes(kw)
    || String(s.key || '').toLowerCase().includes(kw)

  /** 问题优先：健康分低的排前面，未体检的排最后；只影响展示，不改保存顺序 */
  const sortByHealth = (items) => {
    const rank = (s) => {
      const h = s.health
      if (!h || h.score == null) return {known: false, score: 101}
      return {known: true, score: h.level === 'down' ? Math.min(h.score, 20) : h.score}
    }
    return [...items].sort((a, b) => {
      const x = rank(a)
      const y = rank(b)
      if (!x.known && !y.known) return 0
      if (!x.known) return 1
      if (!y.known) return -1
      return x.score - y.score
    })
  }

  const shownGroups = (groupFilter === 'all'
    ? groupedSites
    : groupedSites.filter(([g]) => g === groupFilter))
    .map(([g, items]) => {
      const matched = kw ? items.filter(hitSite) : items
      return [g, healthSort ? sortByHealth(matched) : matched]
    })
    .filter(([, items]) => items.length || !kw)

  // 搜索时强制展开，否则会搜到东西却看不见；单选分类时也全展开
  const isOpenGroup = (g) => Boolean(kw) || groupFilter !== 'all' || expanded.has(g)
  const toggleGroup = (g) => setExpanded(prev => {
    const next = new Set(prev)
    if (next.has(g)) next.delete(g)
    else next.add(g)
    return next
  })
  const matchCount = kw ? shownGroups.reduce((n, [, items]) => n + items.length, 0) : 0

  /** 切换分组方式：筛选条件跟着重置，避免停留在已不存在的分组里 */
  const changeMode = (mode) => {
    setGroupMode(mode)
    setGroupFilter('all')
  }

  /** 当前筛选 + 搜索命中的站源（批量启停的作用范围） */
  const visibleSites = shownGroups.reduce((acc, [, items]) => acc.concat(items), [])

  /**
   * 批量启停：只改传入这组站源的 enable，改动交给已有的「改动即保存」写回 /sites/list。
   * 停用的源不会出现在 /config 里（客户端「选择视频源」看不到），重新打开就再点全开。
   */
  const batchEnable = (sites, value) => {
    const keys = new Set((Array.isArray(sites) ? sites : []).map(s => s.key))
    if (!keys.size) { message.info('当前没有可操作的站源'); return }
    touchedRef.current = true
    setDataSource(prev => prev.map(x => keys.has(x.key) ? {...x, enable: value} : x))
    message.success(`${value ? '已启用' : '已停用'} ${keys.size} 个源，自动保存中`)
  }

  /** 「全部停用」影响面大，先确认再改 */
  const confirmDisableVisible = () => {
    const n = visibleSites.length
    if (!n) { message.info('当前没有可操作的站源'); return }
    const scope = groupFilter === 'all'
      ? (groupMode === 'type' ? '全部分组' : '所有分类')
      : (groupMode === 'type' ? typeGroupLabel(groupFilter) : `「${groupFilter}」`)
    Modal.confirm({
      title: '停用当前筛选下的全部源？',
      content: `将停用 ${scope}${kw ? '（含搜索条件）' : ''}下的 ${n} 个源，改动自动保存；随时可以用「全部启用」恢复。`,
      okText: '停用',
      cancelText: '取消',
      okButtonProps: {danger: true},
      onOk: () => batchEnable(visibleSites, false),
    })
  }

  /** 七类都打开独立的新增弹窗；CMS/T4/Emby 写各自的采集站与服务器配置 */
  const openAdd = (k) => {
    setAddMenu(false)
    setAddKind(k)
  }

  return (
    <div className="site-manager">
      {/* 改动即保存：顶部浮出 2 秒淡出，替代原来那个「保存排序」大按钮 */}
      <div className={`autosave-toast ${savedToast ? 'show' : ''}`}>
        <CheckCircleFilled/> 已保存
      </div>
      <div className="site-bar">
        <div className="site-bar-top">
          <div className="site-mode" role="group" aria-label="分组方式">
            <button className={`sf-tab ${groupMode === 'group' ? 'active' : ''}`}
                    onClick={() => changeMode('group')}>按分类</button>
            <button className={`sf-tab ${groupMode === 'type' ? 'active' : ''}`}
                    onClick={() => changeMode('type')}
                    title="按站源声明的 type 字段分组">按类型</button>
          </div>
          <div className="site-filter">
            {['all', ...(groupMode === 'type' ? groupedSites.map(([g]) => g) : effectiveOrder.filter(g => groupCounts[g]))].map(g => {
              const n = g === 'all' ? displayDataSource.length : (groupCounts[g] || 0)
              return (
                <button key={g}
                        className={`sf-tab ${groupFilter === g ? 'active' : ''}`}
                        onClick={() => setGroupFilter(g)}>
                  {g === 'all' ? '所有站源' : (groupMode === 'type' ? typeGroupLabel(g) : g)}
                  <span className="sf-num">{n}</span>
                </button>
              )
            })}
            {groupMode === 'group' && (
              <button className="sf-tab sf-order-btn" onClick={() => {
                setGroupOrderDraft(effectiveOrder.slice())
                setGroupOrderOpen(true)
              }} title="自定义分类标签顺序（同时影响客户端站源顺序）">
                <GripIcon/> 排序
              </button>
            )}
          </div>
          <div className="site-search">
            <SearchOutlined className="ss-icon"/>
            <input
              className="ss-input"
              value={search}
              placeholder="搜索站源名称 / 标识"
              onChange={e => setSearch(e.target.value)}
            />
            {search && (
              <button className="ss-clear" onClick={() => setSearch('')} title="清空">×</button>
            )}
            {kw && <span className="ss-count">命中 {matchCount}</span>}
          </div>
        </div>
        <div className="site-bar-actions">
          <div className="sba-group">
            <div className="site-add-wrap" ref={addWrapRef}>
              <Button size="small" onClick={() => {
                if (addMenu) { setAddMenu(false); return }
                placeAddMenu()
                setAddMenu(true)
              }}>+ 添加</Button>
              {/* 菜单挂到 body：祖先容器的 overflow 会裁掉 absolute/fixed 子元素，
                  只有脱离这棵 DOM 树才能真正不被切掉 */}
              {addMenu && createPortal(
                <>
                  <div className="site-add-mask" onClick={() => setAddMenu(false)}/>
                  <div className="site-add-menu"
                       ref={addMenuRef}
                       style={addPos ? {
                         position: 'fixed',
                         top: addPos.top + 'px',
                         bottom: 'auto',
                         left: addPos.left + 'px',
                         right: 'auto',
                         maxWidth: addPos.maxWidth + 'px',
                         maxHeight: addPos.maxHeight + 'px',
                         overflowY: 'auto',
                       } : { position: 'fixed', top: '-9999px', right: 0 }}>
                    {ADD_KINDS.map(x => (
                      <button key={x.key} className="sam-item" onClick={() => openAdd(x.key)}>
                        <span className="sam-icon"><AddKindIcon kind={x.icon}/></span>
                        <span className="sam-text"><b>{x.label}</b><i>{x.desc}</i></span>
                      </button>
                    ))}
                  </div>
                </>,
                document.body
              )}
            </div>
            <Button size="small" onClick={() => batchEnable(visibleSites, true)}
                    title={`启用当前筛选下的 ${visibleSites.length} 个源`}>全部启用</Button>
            <Button size="small" danger onClick={confirmDisableVisible}
                    title="停用当前筛选下的全部源（改动自动保存）">全部停用</Button>
          </div>
          <div className="sba-group sba-tools">
            <Button size="small" loading={syncingClient}
                    onClick={syncClientOrder}
                    title="按 网盘→影视→直播→TG→搜索→音乐 整理顺序，与客户端「选择视频源」一致">按分类排序</Button>
            <Button size="small" loading={p3Busy} onClick={runBatchTest}
                    title="批量测试当前筛选下的影视源，按健康分和耗时生成体检结果">批量体检</Button>
            <Button size="small" type={healthSort ? 'primary' : 'default'}
                    onClick={() => setHealthSort(v => !v)}
                    title="按健康分从低到高排列，问题源优先显示；只影响当前展示">问题优先</Button>
            <Button size="small" type={p3Cfg.auto ? 'primary' : 'default'}
                    loading={p3Busy} onClick={toggleAuto}
                    title="默认观察模式；开启后由服务端自动隔离低分源并缓存影视首页">自动优化 {p3Cfg.auto ? '开' : '关'}</Button>
            <Button danger size="small" onClick={reset}>重置</Button>
          </div>
        </div>
      </div>
      <DndContext sensors={sensors} collisionDetection={closestCenter}
                  modifiers={[restrictToVerticalAxis]}
                  onDragStart={({active}) => setActiveSite(dataSource.find(s => s.key === active.id) || null)}
                  onDragCancel={() => setActiveSite(null)}
                  onDragEnd={(e) => { onDragEnd(e); setActiveSite(null); }}>
        {shownGroups.map(([group, items]) => {
          const open = isOpenGroup(group)
          return (
          <SiteGroupZone group={group} key={group} droppable={groupMode === 'group'}>
            {/* 分组标题可点击折叠；「所有站源」视图下才显示（单选分类时标签已表明分类） */}
            {(groupFilter === 'all' || groupMode === 'type') ? (
              <div className="site-group-head">
                <button className={`sgh-toggle ${open ? 'open' : ''}`} onClick={() => toggleGroup(group)}
                        title={open ? '收起该分组' : '展开该分组'}>
                  <RightOutlined className="sgh-arrow"/>
                  <span className="sgh-title">{groupMode === 'type' ? typeGroupLabel(group) : group}</span>
                  <span className="site-group-count">{items.length} 个源</span>
                </button>
                {/* 批量启停：只作用于该分组（搜索时只作用于命中的源） */}
                <span className="sgh-batch">
                  <button className="sgh-btn" onClick={() => batchEnable(items, true)}
                          title={`启用「${group}」下的 ${items.length} 个源`}>全开</button>
                  <button className="sgh-btn" onClick={() => batchEnable(items, false)}
                          title={`停用「${group}」下的 ${items.length} 个源`}>全关</button>
                </span>
              </div>
            ) : null}
            {open && (
            <>
            <SortableContext items={items.map(i => i.key)} strategy={verticalListSortingStrategy}>
              {items.map(site => {
                const k = bareKey(site.key)
                return (
                  <SortableSiteRow
                    key={site.key} site={site} status={siteStatus(k)}
                    draggable={groupMode === 'group'}
                    testing={testBusy === k}
                    testResult={testRes[k]}
                    onTest={() => testSite(site)}
                    onEnable={(v) => {
                      touchedRef.current = true
                      setDataSource(prev => prev.map(x => x.key === site.key ? {...x, enable: v} : x))
                    }}
                    onRename={() => openRename(site)}
                    onEdit={cfgMap[k]
                      ? (cfgMap[k].form === 'domain-list'
                          ? () => setEditSite(site)   // 有多网址面板（含观影）：齿轮打开域名增删面板
                          : (accountTabOf(k) ? () => gotoAccountTab(accountTabOf(k), k) : () => setEditSite(site)))
                      : (accountTabOf(k) ? () => gotoAccountTab(accountTabOf(k), k) : null)}
                    onDelete={(site.deletable || site.t4 || site.cms) ? () => deleteSite(site) : undefined}
                  />
                )
              })}
            </SortableContext>
            {!items.length && (
              <div className="site-group-empty">
                {groupMode === 'type'
                  ? `「${typeGroupLabel(group)}」下暂无站源`
                  : (groupFilter === 'all'
                      ? `把站源拖到这里，就归入「${group}」`
                      : `「${group}」分类下暂无站源，可从「所有站源」把站源拖进来`)}
              </div>
            )}
            </>
            )}
          </SiteGroupZone>
          )
        })}
        {/* 拖动中的行浮在页面最上层，跨分类拖也看得见手里拿的是什么 */}
        <DragOverlay dropAnimation={null}>
          {activeSite ? (
            <div className="site-row site-row-overlay">
              <span className="site-handle"><GripIcon/></span>
              <div className="site-name">{siteDisplayName(activeSite)}</div>
              <div className="site-badges"/>
              <Switch size="small" checked={activeSite.enable !== false} disabled/>
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
      {!shownGroups.length && (
        <div className="site-empty">
          {groupFilter === 'all' ? '暂无站源' : `「${groupFilter}」分类下暂无站源`}
        </div>
      )}
      {(() => {
        // 只列出配置端有 schema 的网盘资源站（无 schema 的纯搜索源无需配置，不占版面）
        const items = panSites.filter(s => cfgMap[bareKey(s.key)])
        if (!items.length) return null
        return (
          <div className="site-extra">
            <div className="site-extra-head">
              <h2>网盘资源站</h2>
              <span>需要 Cookie 或账号密码；点齿轮去「账号 → 站源账号」配置</span>
            </div>
            {items.map(site => {
              const k = bareKey(site.key)
              const ok = !!cfgCheck[k]
              return (
                <div className="site-row" key={site.key}>
                  <div className="site-name">{site.name}</div>
                  <div className="site-badges">
                    <Tag className="site-status" color={ok ? 'success' : undefined}>{ok ? '已配置' : '未配置'}</Tag>
                  </div>
                  <button className="site-edit" onClick={() => gotoAccountTab('site', k)} title="去账号页配置">
                    <SettingOutlined/>
                  </button>
                </div>
              )
            })}
          </div>
        )
      })()}
      <Modal
        open={!!renameSite}
        title="编辑站源（名称 / 分类）"
        onCancel={() => setRenameSite(null)}
        onOk={applyRename}
        okText="确定"
        cancelText="取消"
        destroyOnHidden
      >
        <div className="rename-tip">
          客户端显示格式是「名称 [分类]」。名称可自定义；分类随时可改，改完站源会立即移到对应分类区块，不必再拖拽。
        </div>
        <div className="rename-field">
          <span className="rename-label">名称</span>
          <Input
            value={renameVal}
            maxLength={24}
            showCount
            placeholder={renameSite ? (renameSite.defaultName || '站源名称') : '站源名称'}
            onChange={(e) => setRenameVal(e.target.value)}
            onPressEnter={applyRename}
          />
        </div>
        <div className="rename-field">
          <span className="rename-label">分类</span>
          {/* 用原生 select：antd Select 的下拉渲染到 body，在 Arcane webview 里会被 Modal 层级/滚动容器裁剪而点不开 */}
          <select
            className="rename-select"
            value={renameGroup || ''}
            onChange={(e) => setRenameGroup(e.target.value)}
          >
            {SOURCE_GROUPS.map(g => <option key={g} value={g}>{g}</option>)}
          </select>
        </div>
        <div className="rename-foot">
          <span>默认：{renameSite?.defaultName || '—'} · {renameSite?.defaultGroup || '影视'}</span>
          <button className="rename-reset" onClick={resetRename}>恢复默认</button>
        </div>
      </Modal>
      <Modal
        className="site-cfg-modal"
        open={!!editSite}
        title={editSite && cfgMap[bareKey(editSite.key)]?.title
          ? `${editSite.name} · ${cfgMap[bareKey(editSite.key)].title}`
          : '编辑站源'}
        onCancel={() => setEditSite(null)}
        footer={null}
        width={editSite && cfgMap[bareKey(editSite.key)]?.form === 'server-list' ? 560
          : editSite && ['dudb', 'js-files'].includes(cfgMap[bareKey(editSite.key)]?.form) ? 720 : 480}
        destroyOnHidden
      >
        {editSite && <>
          <div className="edit-site-name">
            <span className="esn-label">站源名称</span>
            <Input value={editSite.name} readOnly/>
          </div>
          <SourceCfgForm
            cfg={cfgMap[bareKey(editSite.key)]}
            siteName={editSite.name}
            onSaved={() => { setEditSite(null); loadDomains(); loadConfigSchema() }}
            onCancel={() => setEditSite(null)}
            onRefresh={() => { loadDomains(); loadConfigSchema(); init && init() }}
          />
        </>}
      </Modal>
      {/* 「+ 添加」：CMS/T4/Emby 走内置新增表单；JS 走本地文件管理（保存即可播放）；其余走自定义源 */}
      <Modal open={!!addKind} title="添加站源" footer={null}
             width={addKind && addKind.startsWith('js-') ? 760 : 520}
             onCancel={() => setAddKind('')} destroyOnHidden>
        {addKind && (['cms', 't4', 'emby'].includes(addKind)
          ? <AddBuiltinDialog kind={addKind}
                              onCancel={() => setAddKind('')}
                              onSaved={() => { setAddKind(''); loadConfigSchema(); init() }}/>
          : addKind.startsWith('js-')
            ? <JsFilesSetting api="/js-files"
                              onCancel={() => setAddKind('')}
                              onRefresh={() => { loadConfigSchema(); init && init() }}/>
            : <AddCustomDialog kind={addKind}
                               onCancel={() => setAddKind('')}
                               onSaved={() => { loadConfigSchema(); init() }}/>)}
      </Modal>
      {/* 自定义分类标签顺序：拖拽 / 上下箭头调整；保存后配置页与客户端一起生效 */}
      <Modal
        open={groupOrderOpen}
        title="自定义分类标签顺序"
        width={440}
        onCancel={() => setGroupOrderOpen(false)}
        destroyOnHidden
        footer={
          <div className="group-order-footer">
            <Button onClick={() => saveGroupOrder(SOURCE_GROUPS)} loading={groupOrderSaving}>恢复默认</Button>
            <span className="gof-spacer"/>
            <Button onClick={() => setGroupOrderOpen(false)} disabled={groupOrderSaving}>取消</Button>
            <Button type="primary" onClick={() => saveGroupOrder(groupOrderDraft)}
                    loading={groupOrderSaving}>保存</Button>
          </div>
        }
      >
        <div className="group-order-tip">
          拖动或用箭头调整顺序；标签栏、分区列表以及客户端「选择视频源」的站源顺序都会跟着变。
        </div>
        <DndContext sensors={sensors} collisionDetection={closestCenter}
                    modifiers={[restrictToVerticalAxis]}
                    onDragEnd={({active, over}) => {
                      if (!over || active.id === over.id) return
                      setGroupOrderDraft(prev => {
                        const from = prev.indexOf(active.id)
                        const to = prev.indexOf(over.id)
                        return from < 0 || to < 0 ? prev : arrayMove(prev, from, to)
                      })
                    }}>
          <SortableContext items={groupOrderDraft} strategy={verticalListSortingStrategy}>
            {groupOrderDraft.map((g, i) => (
              <SortableGroupRow key={g} group={g} count={groupCounts[g] || 0}
                                index={i} total={groupOrderDraft.length}
                                onMove={(from, to) => setGroupOrderDraft(prev => arrayMove(prev, from, to))}/>
            ))}
          </SortableContext>
        </DndContext>
      </Modal>
    </div>
  )
}

// ============ 上游风格 · 网盘管理（可展开列表）============

const PAN_DEFS = [
  {key: 'baidu',      name: '百度',  login: 'qr',      qr: '/website/baidu/qrcode',    cache: '/baidu/cookie',    check: '/baidu/check', play: true},
  {key: 'quark',      name: '夸克',  login: 'qr',      qr: '/website/quark/qrcode',    cache: '/quark/cookie',    check: '/quark/check', play: true},
  {key: 'uc',         name: '优夕',  login: 'uc',      check: '/uc/check', play: true},
  {key: '115',        name: '115',   login: 'qr',      qr: '/website/115/qrcode',      cache: '/115/cookie',      check: '/115/check'},
  {key: '123',        name: '123',   login: 'pan123',                              check: '/pan123/check'},
  {key: 'tianyi',     name: '天翼',  login: 'account', api: '/tianyi/account',         check: '/tianyi/check'},
  {key: 'yidong',     name: '移动',  login: 'yun',     cache: '/yun/cookie',           check: '/yun/check', play: true},
  {key: 'guangyapan', name: '光鸭',  login: 'qr',      qr: '/website/guangyapan/qrcode', cache: '/guangyapan/cookie', check: '/guangyapan/check', panKey: 'guangyapan'},
  {key: 'xunlei',     name: '迅雷',  login: 'xunlei',  api: '/xunlei/account',         check: '/xunlei/check'},
  {key: 'ali',        name: '阿里',  login: 'ali',     check: '/ali/check'},
];

/** UC 免登录 / 免转存开关（对齐上游 noLoginMode / shareNoSaveMode） */
function UcModeSetting() {
  const [cfg, setCfg] = useState({noLoginMode: true, shareNoSaveMode: true})
  const [busy, setBusy] = useState(false)
  const load = async () => {
    try { setCfg(await http.get('/pans/uc-mode', {skipErrorToast: true}) || cfg) }
    catch (e) { console.error(e) }
  }
  useEffect(() => { load() }, [])
  const update = async (key, val) => {
    const next = {...cfg, [key]: val}
    setCfg(next)
    setBusy(true)
    try {
      await http.put('/pans/uc-mode', next)
      message.success('已保存，下次播放生效')
    } catch (e) { message.error(e?.message || '保存失败'); load() }
    finally { setBusy(false) }
  }
  return (
    <div className="pan-form-card compact" style={{marginTop: 12}}>
      <Alert type="info" showIcon style={{marginBottom: 10}}
             message="UC 取链方式（「优夕无限 / 优夕极速」模式生效）"
             description="免登录只对未扫码的访客生效；登录后会自动按账号取链。免转存：跳过「转存到自己网盘」直接取原画直链，若分享方禁止直链，会自动回退转存 + 转码保证能播。「优夕免扫」固定走游客通道（不登录、不转存），不受这两项影响；选「优夕原画」时直接走转存 + 官方转码。"/>
      <div className="uc-mode-row">
        <div className="uc-mode-text"><b>免登录</b><span>未登录时用公共通道；已扫码登录会自动改用账号</span></div>
        <Switch size="small" checked={cfg.noLoginMode} loading={busy}
                onChange={v => update('noLoginMode', v)}/>
      </div>
      <div className="uc-mode-row">
        <div className="uc-mode-text"><b>免转存</b><span>不写进自己网盘，直接拿原画直链</span></div>
        <Switch size="small" checked={cfg.shareNoSaveMode} loading={busy}
                onChange={v => update('shareNoSaveMode', v)}/>
      </div>
    </div>
  )
}

/** 网盘账号登录区（复用已有登录卡片） */
function PanLogin({pan, onChecked}) {
  switch (pan.login) {
    case 'qr':
      return <QrcodeCard qrcodeUrl={pan.qr} cacheUrl={pan.cache} panKey={pan.panKey}
                         checkUrl={pan.check} onChecked={onChecked}/>;
    case 'uc':
      return (
        <>
          <Tabs size="small">
            <TabPane tab="UC Cookie" key="ucc">
              <QrcodeCard qrcodeUrl="/website/uc/qrcode" cacheUrl="/uc/cookie"
                          checkUrl="/uc/check" onChecked={onChecked}/>
            </TabPane>
            <TabPane tab="UC Token" key="uct">
              <QrcodeCard qrcodeUrl="/website/uc-tv/qrcode" cacheUrl="/uc-tv/token"/>
            </TabPane>
          </Tabs>
          <UcModeSetting/>
        </>
      );
    case 'account':
      return <AccountInfo api={pan.api} checkUrl={pan.check} onChecked={onChecked}/>;
    case 'pan123':
      return <Pan123Card onChecked={onChecked}/>;
    case 'yun':
      return <YunCard onChecked={onChecked}/>;
    case 'xunlei':
      return <XunleiCard onChecked={onChecked}/>;
    case 'ali':
      return <AliQrcodeCard onChecked={onChecked}/>;
    default:
      return null;
  }
}

const PLAY_MODE_LABELS = {free: '免扫', infinite: '无限', raw: '原画', fast: '极速'};
const PLAY_MODE_HINTS = {
  free: '免扫：游客/匿名直链，不登录、不转存、不占网盘空间，直接取分享文件地址（夸克免扫已自动拉高并发）',
  infinite: '无限：换不限速直链 + 本地分段并发代理，速度快、不写自己网盘；偶发取链失败会自动回退转码',
  raw: '原画：不走直链接口，转存后取官方原画/转码线路，最稳但速度受账号与分享方限制',
  fast: '极速：移动原文件直链，支持 Range 预读与拖动',
};

/**
 * 网盘播放模式（多选：免扫 / 无限 / 原画 / 极速）+ 分片大小 + 并发数
 * 存在后端 /pans/list 对应网盘项上（playModes / chunkKB / pool），play() 每次实时读取，改完下一集生效。
 * 选中的模式会各生成一条详情页线路，例如只选「夸克免扫」只显示「夸克免扫」，
 * 同时选「夸克免扫 + 夸克无限」则两条都显示。
 */
function PanPlaySetting({panKey, panName}) {
  const [cfg, setCfg] = useState({modes: ['infinite'], options: ['infinite', 'raw'], chunkKB: 1024, pool: 10});
  const [draft, setDraft] = useState({chunkKB: 1024, pool: 10});
  const [busy, setBusy] = useState(false);
  const name = panName || '网盘';
  const load = async () => {
    try {
      const d = await http.get('/pans/play-mode', {params: {key: panKey}, skipErrorToast: true});
      if (d) {
        setCfg(d);
        setDraft({chunkKB: d.chunkKB, pool: d.pool});
      }
    } catch (e) { console.error(e) }
  };
  useEffect(() => { load() }, [panKey]);
  const save = async (next) => {
    const v = {...cfg, ...next};
    setBusy(true);
    try {
      const d = await http.put('/pans/play-mode', {key: panKey, ...v});
      if (d) {
        setCfg(d);
        setDraft({chunkKB: d.chunkKB, pool: d.pool});
      }
      message.success('已保存，下一集播放生效');
    } catch (e) {
      message.error(e?.message || '保存失败');
      load();
    } finally { setBusy(false) }
  };
  const commitNum = (key) => {
    const v = draft[key];
    if (v && v !== cfg[key]) save({[key]: v});
    else setDraft({chunkKB: cfg.chunkKB, pool: cfg.pool});
  };
  const modes = Array.isArray(cfg.modes) && cfg.modes.length ? cfg.modes : ['infinite'];
  const options = Array.isArray(cfg.options) && cfg.options.length ? cfg.options : ['infinite', 'raw'];
  const rampUp = cfg.rampUp !== false;
  const toggle = (m) => {
    const has = modes.includes(m);
    if (has && modes.length <= 1) {
      message.warning('至少保留一种播放模式');
      return;
    }
    const next = has ? modes.filter(x => x !== m) : [...modes, m];
    save({modes: next});
  };
  const lineNames = modes.map(m => `${name}${PLAY_MODE_LABELS[m] || m}`).join('、');
  const useChunk = panKey !== 'yidong';
  return (
    <div className="pan-play-setting">
      <div className="pps-row">
        <span className="pps-label">播放模式（可多选）：</span>
        <div className="pps-modes">
          {options.map(m => (
            <button key={m}
                    className={`pps-mode ${modes.includes(m) ? 'active' : ''} ${m === 'free' ? 'free' : ''}`}
                    disabled={busy}
                    onClick={() => toggle(m)}>
              {name}{PLAY_MODE_LABELS[m] || m}
            </button>
          ))}
        </div>
      </div>
      <div className="pps-hint">
        <div>详情页线路：{lineNames}（选中的模式各显示一条，可单选可多选）</div>
        {modes.map(m => <div key={m}>· {PLAY_MODE_HINTS[m]}</div>)}
      </div>
      {useChunk && (
        <>
          <div className="pps-row">
            <span className="pps-label">分片大小(KB)：</span>
            <InputNumber min={16} max={10240} step={64} size="small" value={draft.chunkKB}
                         onChange={v => setDraft(d => ({...d, chunkKB: v}))}
                         onBlur={() => commitNum('chunkKB')}
                         onPressEnter={() => commitNum('chunkKB')}/>
            <span className="pps-label">并发数：</span>
            <InputNumber min={1} max={128} size="small" value={draft.pool}
                         onChange={v => setDraft(d => ({...d, pool: v}))}
                         onBlur={() => commitNum('pool')}
                         onPressEnter={() => commitNum('pool')}/>
          </div>
          <div className="pps-row">
            <span className="pps-label">起播预热：</span>
            <Switch size="small" checked={rampUp} disabled={busy}
                    onChange={v => save({rampUp: v})}/>
            <span className="pps-hint" style={{marginLeft: 8}}>
              {rampUp ? '先发 256~512KB 小片抢首帧，4MB 后升到正常分片，起播更快' : '全程使用固定分片大小'}
            </span>
          </div>
        </>
      )}
    </div>
  )
}

/** 单个可拖拽网盘行 */
function SortablePanRow({pan, expanded, status, onToggle, onEnable, onRecheck, children}) {
  const {attributes, listeners, setNodeRef, transform, transition, isDragging} = useSortable({id: pan.key});
  const style = {transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 2 : undefined};
  return (
    <div ref={setNodeRef} style={style} className={`pan-row ${expanded ? 'expanded' : ''} ${isDragging ? 'dragging' : ''}`}>
      <div className="pan-row-head">
        <span className="pan-handle" {...attributes} {...listeners} title="拖拽排序"><GripIcon/></span>
        <div className="pan-title">
          <span className="pan-name">{pan.name}</span>
          <button className={`pan-toggle ${expanded ? 'open' : ''}`} onClick={onToggle} title={expanded ? '收起' : '展开'}>
            <Chevron up={expanded}/>
          </button>
          {status?.sub && <span className="pan-sub">{status.sub}</span>}
        </div>
        <div className="pan-badges"><StatusTags r={status}/></div>
        <div className="pan-actions">
          <button className="pan-recheck" onClick={onRecheck} title="重新检测登录状态"
                  disabled={status?.checking}>{status?.checking ? '…' : '⟳'}</button>
          <Switch size="small" checked={pan.enable !== false} onChange={onEnable}/>
        </div>
      </div>
      {expanded && <div className="pan-row-body">{children}</div>}
    </div>
  )
}

/** 后端 /check 的返回统一成行内标签要用的结构 */
const normStatus = (r) => ({
  valid: !!r?.valid,
  nickname: r?.nickname || r?.account || '',
  vip: r?.vip || '',
  space: r?.space || '',
  expiresAtText: r?.expiresAtText || '',
  error: r?.error || '',
});

function PanManager() {
  const [list, setList] = useState(() => PAN_DEFS.map(p => ({...p, enable: true})));
  const [expanded, setExpanded] = useState(null);
  const [statuses, setStatuses] = useState({});
  const [saving, setSaving] = useState(false);

  const sensors = useSensors(useSensor(PointerSensor, {activationConstraint: {distance: 4}}));

  useEffect(() => {
    (async () => {
      try {
        const saved = await http.get('/pans/list');
        if (Array.isArray(saved) && saved.length) {
          setList(prev => prev.map(p => {
            const hit = saved.find(s => s.key === p.key);
            return hit
              ? {...p, enable: hit.enable !== false, name: hit.name || p.name}
              : p;
          }));
        }
      } catch {}
    })();
  }, []);

  // 探测单个网盘登录态；进场与手动「重新检测」共用，避免两处判定逻辑漂移
  const checkPan = async (pan) => {
    setStatuses(prev => ({...prev, [pan.key]: {checking: true}}));
    let st = {checked: true, valid: false};
    try {
      if (pan.check) {
        st = {...normStatus(await http.post(pan.check, {}, {skipErrorToast: true})), checked: true};
      } else if (pan.cache) {
        st = {checked: true, valid: !!(await http.get(pan.cache, {skipErrorToast: true}))};
      } else if (pan.api) {
        const v = await http.get(pan.api, {skipErrorToast: true});
        st = {checked: true, valid: !!(v?.loggedIn || v?.username), nickname: v?.username || ''};
      }
    } catch (e) {
      st = {checked: true, valid: false, error: e?.message || ''};
    }
    setStatuses(prev => ({...prev, [pan.key]: st}));
  };

  // 进场时并发探测每个网盘的登录态（后端 /check 回昵称/会员/容量）
  useEffect(() => {
    let alive = true;
    PAN_DEFS.forEach(pan => {
      if (alive) checkPan(pan);
    });
    return () => { alive = false; };
  }, []);

  const onChecked = (key) => (r) => setStatuses(prev => ({...prev, [key]: {...normStatus(r), checked: true}}));

  const onDragEnd = ({active, over}) => {
    if (active.id !== over?.id) {
      setList(prev => {
        const a = prev.findIndex(i => i.key === active.id);
        const b = prev.findIndex(i => i.key === over?.id);
        return a < 0 || b < 0 ? prev : arrayMove(prev, a, b);
      });
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      // 只改 name/enable，其它字段（UC 免登录开关等）原样带回，避免被覆盖掉
      const saved = await http.get('/pans/list', {skipErrorToast: true}).catch(() => [])
      const byKey = new Map((Array.isArray(saved) ? saved : []).map(s => [s.key, s]))
      await http.put('/pans/list', {
        list: list.map(p => ({...(byKey.get(p.key) || {}), key: p.key, name: p.name, enable: p.enable})),
      });
      message.success('网盘设置已保存');
    } catch (e) { message.error(e?.message || '保存失败'); }
    finally { setSaving(false); }
  };

  return (
    <div className="pan-manager">
      <div className="pm-header">
        <h2>网盘管理</h2>
        <Button type="primary" size="small" loading={saving} onClick={save}>保存</Button>
      </div>
      {/* 精简入口：一眼看全各网盘开关 + 改名；排序仍用下面列表拖拽 */}
      <div className="pan-quick">
        <div className="pq-title">开关 / 重命名<span>改完点右上角「保存」</span></div>
        <div className="pq-list">
          {list.map(pan => (
            <div className={`pq-item ${pan.enable === false ? 'off' : ''}`} key={pan.key}>
              <Switch size="small" checked={pan.enable !== false}
                      onChange={v => setList(prev => prev.map(x => x.key === pan.key ? {...x, enable: v} : x))}/>
              <Input size="small" className="pq-name" value={pan.name} maxLength={8}
                     placeholder="显示名"
                     onChange={e => {
                       const v = e.target.value;
                       setList(prev => prev.map(x => x.key === pan.key ? {...x, name: v} : x));
                     }}/>
            </div>
          ))}
        </div>
      </div>
      <DndContext sensors={sensors} modifiers={[restrictToVerticalAxis]} onDragEnd={onDragEnd}>
        <SortableContext items={list.map(i => i.key)} strategy={verticalListSortingStrategy}>
          {list.map(pan => (
            <SortablePanRow
              key={pan.key} pan={pan} status={statuses[pan.key]}
              expanded={expanded === pan.key}
              onToggle={() => setExpanded(expanded === pan.key ? null : pan.key)}
              onEnable={(v) => setList(prev => prev.map(x => x.key === pan.key ? {...x, enable: v} : x))}
              onRecheck={() => checkPan(pan)}>
              <PanLogin pan={pan} onChecked={onChecked(pan.key)}/>
              {pan.play && <PanPlaySetting panKey={pan.key} panName={pan.name}/>}
            </SortablePanRow>
          ))}
        </SortableContext>
      </DndContext>
    </div>
  )
}

// ============ 站源账号（登录型站源 + 网盘资源站，统一收在这里）============

function SiteAccounts() {
  const [list, setList] = useState([])
  const [expanded, setExpanded] = useState('')
  const [forms, setForms] = useState({})
  const [busy, setBusy] = useState('')
  const [loading, setLoading] = useState(true)

  const load = async () => {
    try {
      const d = await http.get('/site-accounts', {skipErrorToast: true})
      setList(Array.isArray(d) ? d : [])
    } catch (e) {
      message.error(e?.message || '读取站源账号失败')
    } finally { setLoading(false) }
  }

  useEffect(() => { load() }, [])

  // 站源列表点「需登录」→ 跳到这里并自动展开对应源
  useEffect(() => {
    const h = (e) => {
      const key = e?.detail?.key
      if (key && list.some(r => r.key === key)) openRow(key)
    }
    window.addEventListener('catpaw:goto-login', h)
    return () => window.removeEventListener('catpaw:goto-login', h)
  }, [list])

  const openRow = async (key) => {
    if (expanded === key) { setExpanded(''); return }
    setExpanded(key)
    // 每次展开都重新取一次：表单缓存可能是扫码前的旧快照（cookie 为空），
    // 再点「保存并登录」会把刚存的 Cookie 覆盖掉
    try {
      const v = await http.get(`/site-accounts/${key}`, {skipErrorToast: true})
      setForms(prev => ({...prev, [key]: v || {}}))
    } catch (e) { /* 首次配置 DB 为空，忽略 */ }
  }

  /** 扫码成功后刷新行标题与表单里的 Cookie，避免表单里的旧空值把新 Cookie 冲掉 */
  const refreshRow = async (key) => {
    try {
      const v = await http.get(`/site-accounts/${key}`, {skipErrorToast: true})
      setForms(prev => ({...prev, [key]: v || {}}))
    } catch (e) { /* 忽略 */ }
    await load()
    window.dispatchEvent(new CustomEvent('catpaw:site-account-changed'))
  }

  const patch = (key, name, value) =>
    setForms(prev => ({...prev, [key]: {...(prev[key] || {}), [name]: value}}))

  // 用已入库凭证重新校验登录态：不传表单 body，避免旧快照覆盖刚存的凭证；
  // 后端 verify 会真实登录/请求一次，拿到的是当前状态而非上次缓存的快照。
  const recheck = async (row) => {
    setBusy(row.key + ':recheck')
    try {
      const r = await http.post(`/site-accounts/${row.key}/check`, {})
      if (r?.valid) message.success(r.message || '登录有效')
      else message.error(r?.message || '登录已失效')
    } catch (e) {
      message.error(e?.message || '检测失败')
    } finally {
      setBusy('')
      await load()
    }
  }

  const submit = async (row, verify) => {
    setBusy(row.key + (verify ? ':check' : ':save'))
    try {
      const body = forms[row.key] || {}
      if (verify) {
        const r = await http.post(`/site-accounts/${row.key}/check`, body)
        if (r?.valid) message.success(r.message || '登录成功')
        else message.error(r?.message || '登录失败')
      } else {
        await http.put(`/site-accounts/${row.key}`, body)
        message.success('已保存')
      }
      await load()
      // 通知站源列表刷新「已配置」徽章，切回站源页不用手动刷新
      window.dispatchEvent(new CustomEvent('catpaw:site-account-changed'))
    } catch (e) {
      message.error(e?.message || '操作失败')
    } finally { setBusy('') }
  }

  const clear = async (row) => {
    setBusy(row.key + ':clear')
    try {
      await http.delete(`/site-accounts/${row.key}`)
      setForms(prev => ({...prev, [row.key]: {}}))
      message.success('已清除')
      await load()
      window.dispatchEvent(new CustomEvent('catpaw:site-account-changed'))
    } catch (e) {
      message.error(e?.message || '清除失败')
    } finally { setBusy('') }
  }

  const verifyText = (row) => row.kind === 'Cookie' ? '保存并校验' : '保存并登录'

  return (
    <div className="pan-manager site-accounts">
      <div className="pm-header pm-header-stacked">
        <h2>站源账号</h2>
        <span className="sa-tip">需要登录才有内容的站源，登录入口都在这里</span>
      </div>
      {loading && <div className="cfg-empty">读取中…</div>}
      {!loading && list.length === 0 && <div className="cfg-empty">没有需要登录的站源</div>}
      {list.map(row => {
        const v = forms[row.key] || {}
        const isOpen = expanded === row.key
        return (
          <div className={`pan-row ${isOpen ? 'expanded' : ''}`} key={row.key}>
            <div className="pan-row-head">
              <div className="pan-title">
                <span className="pan-name">{row.name}</span>
                <button className={`pan-toggle ${isOpen ? 'open' : ''}`}
                        onClick={() => openRow(row.key)} title={isOpen ? '收起' : '展开'}>
                  <Chevron up={isOpen}/>
                </button>
                <span className="pan-sub">{row.kind}</span>
                <div className="pan-badges">
                  {row.configured
                    ? <Tag color="success" className="pan-badge">已配置</Tag>
                    : <Tag className="pan-badge">未配置</Tag>}
                  {row.nickname && <Tag color="processing" className="pan-badge">{row.nickname}</Tag>}
                  {row.lastError && <Tag color="error" className="pan-badge">{row.lastError}</Tag>}
                  {!row.lastError && row.lastCheck > 0 &&
                    <Tag color="cyan" className="pan-badge">{dayjs(row.lastCheck).format('MM-DD HH:mm')}</Tag>}
                </div>
              </div>
              <div className="pan-actions">
                <button className="pan-recheck" onClick={() => recheck(row)}
                        title="用已保存的凭证重新检测登录状态" disabled={busy === row.key + ':recheck'}>
                  {busy === row.key + ':recheck' ? '…' : '⟳'}
                </button>
              </div>
            </div>
            {isOpen && (
              <div className="pan-row-body">
                {row.hint && <div className="sa-hint">{row.hint}</div>}
                {row.qrcode && <QrcodeCard qrcodeUrl={row.qrcode}
                  cacheUrl={`/site-accounts/${row.key}`} pollUrl={`/site-accounts/${row.key}/qrcode`} panKey={row.key}
                  ttlSeconds={row.key === 'doubi' ? 170 : 115}
                  checkUrl={`/site-accounts/${row.key}/check`}
                  onChecked={() => { refreshRow(row.key); }}/>} 
                {row.urlField && (
                  <div className="sa-field">
                    <span className="sa-label">{row.urlLabel || '站点地址'}</span>
                    <Input value={v[row.urlField] || ''}
                           placeholder={row.defaultUrl}
                           onChange={e => patch(row.key, row.urlField, e.target.value)}/>
                  </div>
                )}
                {row.fields.map(f => (
                  <div className="sa-field" key={f.name}>
                    <span className="sa-label">{f.label}</span>
                    <div className="sa-control">
                      {f.type === 'textarea'
                        ? <Input.TextArea rows={f.rows || 3} value={v[f.name] || ''}
                                          placeholder={f.placeholder}
                                          onChange={e => patch(row.key, f.name, e.target.value)}/>
                        : f.type === 'password'
                          ? <Input.Password value={v[f.name] || ''} placeholder={f.placeholder}
                                            onChange={e => patch(row.key, f.name, e.target.value)}/>
                          : <Input value={v[f.name] || ''} placeholder={f.placeholder}
                                   onChange={e => patch(row.key, f.name, e.target.value)}/>}
                      {f.hint && <div className="sa-field-hint">{f.hint}</div>}
                    </div>
                  </div>
                ))}
                <div className="sa-btns">
                  <Button size="small" loading={busy === row.key + ':save'}
                          onClick={() => submit(row, false)}>保存</Button>
                  <Button size="small" type="primary" loading={busy === row.key + ':check'}
                          onClick={() => submit(row, true)}>{verifyText(row)}</Button>
                  <Button size="small" type="text" danger loading={busy === row.key + ':clear'}
                          onClick={() => clear(row)}>清除</Button>
                </div>
              </div>
            )}
          </div>
        )
      })}
      {/* 网盘资源站条目并入同一个「站源账号」列表，不再单独分组 */}
      <AccountCfgList keys={PAN_SITE_KEYS} embedded />
    </div>
  )
}

/**
 * 账号页里的 schema 型配置列表：网盘资源站（Cookie/账号密码）、TG 三家。
 * 复用站源齿轮的 SourceCfgForm，避免两套表单；保存后即时刷新站源列表的「已配置」徽章。
 * embedded=true 时只输出条目，由调用方合并进「站源账号」同一个列表。
 */
function AccountCfgList({keys, title, tip, embedded = false}) {
  const [cfgs, setCfgs] = useState([])
  const [check, setCheck] = useState({})
  const [expanded, setExpanded] = useState('')
  const [loading, setLoading] = useState(true)

  const load = async () => {
    try {
      const [all, st] = await Promise.all([
        http.get('/sources', {skipErrorToast: true}),
        http.get('/sources/check', {skipErrorToast: true}),
      ])
      const m = {}
      ;(all || []).forEach(s => { m[s.key] = s })
      setCfgs(keys.map(k => m[k]).filter(Boolean))
      setCheck(st || {})
    } catch (e) { console.error(e) }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  // 站源列表点齿轮 /「需登录」→ 跳到账号页并自动展开对应源
  useEffect(() => {
    const h = (e) => {
      const key = e?.detail?.key
      if (key && keys.includes(key)) setExpanded(key)
    }
    window.addEventListener('catpaw:goto-login', h)
    return () => window.removeEventListener('catpaw:goto-login', h)
  }, [])

  const afterSave = () => {
    load()
    window.dispatchEvent(new CustomEvent('catpaw:site-account-changed'))
  }

  const rows = (
    <>
      {loading && <div className="cfg-empty">读取中…</div>}
      {!loading && cfgs.map(cfg => {
        const isOpen = expanded === cfg.key
        const ok = !!check[cfg.key]
        return (
          <div className={`pan-row ${isOpen ? 'expanded' : ''}`} key={cfg.key}>
            <div className="pan-row-head">
              <div className="pan-title">
                <span className="pan-name">{cfg.name}</span>
                <button className={`pan-toggle ${isOpen ? 'open' : ''}`}
                        onClick={() => setExpanded(isOpen ? '' : cfg.key)}
                        title={isOpen ? '收起' : '展开'}>
                  <Chevron up={isOpen}/>
                </button>
                <div className="pan-badges">
                  {ok ? <Tag color="success" className="pan-badge">已配置</Tag>
                      : <Tag className="pan-badge">未配置</Tag>}
                </div>
              </div>
            </div>
            {isOpen && (
              <div className="pan-row-body">
                <SourceCfgForm cfg={cfg} siteName={cfg.name}
                               onSaved={afterSave}
                               onCancel={() => setExpanded('')}/>
              </div>
            )}
          </div>
        )
      })}
    </>
  )
  if (embedded) return rows
  return (
    <div className="pan-manager site-accounts">
      <div className="pm-header pm-header-stacked">
        <h2>{title}</h2>
        <span className="sa-tip">{tip}</span>
      </div>
      {rows}
    </div>
  )
}

/** 账号页：网盘账号 + 站源账号（含网盘资源站） + TG */
function LoginCenter() {
  const [tab, setTab] = useState(() => localStorage.getItem('catpaw_login_tab') || 'pan')
  const change = (k) => { setTab(k); localStorage.setItem('catpaw_login_tab', k) }
  // 站源列表点「需登录」/ 齿轮 → 跳到对应分类，带 key 时自动展开那一行
  useEffect(() => {
    const h = (e) => change(e?.detail?.tab || 'site')
    window.addEventListener('catpaw:goto-login', h)
    return () => window.removeEventListener('catpaw:goto-login', h)
  }, [])
  return (
    <Tabs className="main-tabs login-tabs" activeKey={tab} onChange={change}>
      <TabPane tab="网盘账号" key="pan"><PanManager/></TabPane>
      <TabPane tab="站源账号" key="site">
        <SiteAccounts/>
      </TabPane>
      <TabPane tab="其他" key="tg">
        <AccountCfgList keys={['tgchannel', 'tgsou', 'pansou']}
                        title="其他配置"
                        tip="TG频道 / TG搜 / 盘搜 的配置都在这里；填好后回到站源列表会显示「已配置」"/>
      </TabPane>
    </Tabs>
  )
}

/**
 * 弹幕配置页：卡片分组 + 常驻保存条。
 * 字段名与接口（GET / PUT / DELETE /danmu/setting）保持原样，只调整信息架构与样式：
 *   ① 弹幕服务（总开关、内置服务状态、诊断入口）
 *   ② 弹幕 API 列表（一行一个源）
 *   ③ 弹幕处理（常用参数）
 *   ④ 颜色规则（可展开二级面板）
 *   ⑤ 高级设置（默认收起）
 */
/** 内置弹幕服务的「配置意图」：后端要重启才真正生效，期间用本地记录保留用户的选择 */
const SVC_INTENT_KEY = 'catpaw_danmu_service_intent'
const readSvcIntent = () => {
  try {
    const raw = JSON.parse(localStorage.getItem(SVC_INTENT_KEY) || 'null')
    return raw && typeof raw.enabled === 'boolean' ? raw : null
  } catch (e) {
    return null
  }
}
const writeSvcIntent = (value) => {
  try {
    if (value === null) localStorage.removeItem(SVC_INTENT_KEY)
    else localStorage.setItem(SVC_INTENT_KEY, JSON.stringify({enabled: Boolean(value), at: Date.now()}))
  } catch (e) {
    // 隐私模式下写不了 localStorage，退化成仅当前页面的内存态
  }
}

function DanmuSetting() {
  const [form] = Form.useForm()
  const api = '/danmu/setting'
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [colorOpen, setColorOpen] = useState(false)
  const [advOpen, setAdvOpen] = useState(false)
  const [diagOpen, setDiagOpen] = useState(false)
  const [svc, setSvc] = useState(null)
  const [svcBusy, setSvcBusy] = useState(false)
  const [svcIntent, setSvcIntent] = useState(null)
  const [svcHealth, setSvcHealth] = useState(null)
  const [lastMatch, setLastMatch] = useState(null)
  const [probe, setProbe] = useState({})
  const [probeFail, setProbeFail] = useState({})
  const [probing, setProbing] = useState(false)

  const DEFAULT_RULES = {
    danmuOutputFormat: 'xml',
    danmuLimit: 0,
    blockedWords: '',
    groupMinute: 1,
    convertTopBottomToScroll: false,
    convertColor: 'default',
    colorPool: '',
    gradientChance: 0,
    gradientColors: 'bilibili',
    danmuOffset: '',
    likeSwitch: true,
    autoPush: false,
    autoSearch: true,
  }

  const init = async () => {
    try {
      const data = await http.get(api)
      form.setFieldsValue({...DEFAULT_RULES, ...(data || {})})
      setDirty(false)
      return data || {}
    } catch (e) {
      console.error(e)
      return null
    }
  }

  const submit = async () => {
    let data
    try {
      data = await form.validateFields()
    } catch (e) {
      message.warning('还有必填项没填完，检查一下 API 地址')
      return
    }
    setSaving(true)
    try {
      await http.put(api, data)
      setDirty(false)
      setSavedAt(Date.now())
      message.success('入库成功')
    } catch (e) {
      console.error(e)
      message.error(`入库失败：${e?.message}`)
    } finally {
      setSaving(false)
    }
  }

  const reset = async () => {
    try {
      await http.delete(api)
      await init()
      setSavedAt(0)
      message.success('重置成功')
    } catch (e) {
      console.error(e)
      message.error(`重置失败：${e?.message}`)
    }
  }

  /** 健康探测：路由真的挂上了才会返回 200，用它判断「服务是不是真在跑」 */
  const probeHealth = async () => {
    try {
      const res = await axios.get('/danmu/service/health', {timeout: 4000})
      const ok = res.data?.code === 0 && Boolean(res.data?.data?.ok)
      setSvcHealth({ok, at: Date.now(), error: ''})
      return ok
    } catch (e) {
      const status = e?.response?.status
      setSvcHealth({ok: false, at: Date.now(), error: status ? `HTTP ${status}` : (e?.message || '请求失败')})
      return false
    }
  }

  /** 内置弹幕服务状态：走根路径 /danmu/service（不在 /website 前缀下） */
  const loadSvc = async () => {
    try {
      const res = await axios.get('/danmu/service')
      if (res.data?.code !== 0) return
      const data = res.data.data || null
      setSvc(data)
      // 后端的 configured 是启动时的快照，重启前不会变。
      // 有本地意图就以本地为准；等重启后 configured 与我们写入的一致了，再清掉本地记录。
      const pending = readSvcIntent()
      const configured = Boolean(data?.configured)
      if (pending && pending.enabled === configured) {
        writeSvcIntent(null)
        setSvcIntent(configured)
      } else if (pending) {
        setSvcIntent(pending.enabled)
      } else {
        setSvcIntent(configured)
      }
      // 服务确实在跑、又没有待生效的意图时，以运行状态为准
      const healthy = await probeHealth()
      if (healthy && !readSvcIntent()) setSvcIntent(true)
    } catch (e) {
      console.error('读取内置弹幕服务状态失败', e)
    }
  }

  const loadLast = async () => {
    try {
      const res = await axios.get('/danmu/last')
      if (res.data?.code === 0) setLastMatch(res.data.data || null)
    } catch (e) {
      // 老版本没有这个接口，诊断面板里留空即可
    }
  }

  const toggleService = async (next) => {
    const prev = svcIntent
    // 开关代表配置意图：先乐观切换，写入失败再回滚；回读不覆盖这个意图
    setSvcIntent(next)
    writeSvcIntent(next)
    setSvcBusy(true)
    try {
      const res = await axios.post('/danmu/service', {enabled: next})
      if (res.data?.code !== 0) throw new Error(res.data?.message || '接口返回异常')
      await loadSvc()
      message.success(next ? '已开启内置弹幕服务，重启 App 后生效' : '已关闭内置弹幕服务，重启 App 后生效')
    } catch (e) {
      console.error(e)
      setSvcIntent(prev)
      writeSvcIntent(prev)
      message.error(`设置失败：${e?.message || '请检查 /danmu/service 接口'}`)
    } finally {
      setSvcBusy(false)
    }
  }

  /**
   * 单源探测：no-cors 只取首字节时间，不读响应体，避开跨域限制。
   * 超时与失败分开返回，两者都不算「耗时」，不写进耗时缓存。
   */
  const probeOne = async (address, timeoutMs = 5000) => {
    const base = String(address || '').trim().replace(/\/+$/, '')
    if (!base) return {state: 'empty'}
    const started = performance.now()
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      await fetch(`${base}/api/v2/search/episodes?anime=ping`, {
        mode: 'no-cors',
        cache: 'no-store',
        signal: ctrl.signal,
      })
      return {state: 'ok', ms: Math.round(performance.now() - started)}
    } catch (e) {
      // 自己 abort 的才算超时；DNS/连接被拒/被浏览器拦下都算失败
      return {state: e?.name === 'AbortError' ? 'timeout' : 'error'}
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * 按队列测速，最多 2 个并发。
   * 页面加载时不自动跑：一次并发打所有源会把面板自己的请求也拖到超时。
   */
  const runProbe = async (targets) => {
    const queue = (targets || []).map(v => String(v || '').trim()).filter(Boolean)
    if (!queue.length || probing) return
    setProbing(true)
    const okMs = {}
    const fail = {}
    const worker = async () => {
      while (queue.length) {
        const address = queue.shift()
        const r = await probeOne(address)
        if (r.state === 'ok') okMs[address] = r.ms
        else if (r.state === 'timeout') fail[address] = 'timeout'
        else if (r.state === 'error') fail[address] = 'error'
      }
    }
    // 两个 worker 交替取队列里的地址，天然限流
    await Promise.all([worker(), worker()])
    setProbe(prev => ({...prev, ...okMs}))
    setProbeFail(fail)
    setProbing(false)
  }

  const probeAll = () => runProbe((form.getFieldValue('urls') || []).map(item => item?.address))
  const probeRow = (address) => runProbe([address])

  useEffect(() => {
    // 只读配置和状态；测速交给用户点「测速」或点某一行的徽标
    init()
    loadSvc()
    loadLast()
  }, [])

  useEffect(() => {
    if (!savedAt) return
    const t = setTimeout(() => setSavedAt(0), 2600)
    return () => clearTimeout(t)
  }, [savedAt])

  const openDiag = () => {
    setDiagOpen(true)
    loadSvc()
    loadLast()
  }

  // 运行状态以健康探测为准（/danmu/service 的 enabled 是启动快照，可能和真实情况对不上）
  const svcRunning = svcHealth ? Boolean(svcHealth.ok) : Boolean(svc?.enabled)
  // 开关只表示「配置意图」，运行状态单独用徽标表达
  const svcDesired = svcIntent === null ? Boolean(svc?.configured) : Boolean(svcIntent)
  // 关掉就是停止：只有「开」这个方向才需要「待重启生效 → 运行中」的过渡
  const svcBadge = !svcDesired ? '已停止'
    : svcRunning ? '运行中'
      : svc?.error ? '启动失败'
        : '待重启生效'
  const svcText = !svcDesired ? '已停止，不再作为弹幕源参与匹配'
    : svcRunning ? `运行中 · ${svc?.baseUrl || ''}`
      : svc?.error ? `启动失败：${svc.error}`
        : '已开启，重启 App 后生效'
  const justSaved = Boolean(savedAt)
  const rowText = (v, unit) => (v === undefined || v === null || v === '' ? '—' : `${v}${unit || ''}`)

  const probeBadge = (address) => {
    const key = String(address || '').trim()
    const ms = probe[key]
    if (ms !== undefined) {
      const cls = ms < 300 ? 'fast' : ms < 900 ? 'mid' : 'slow'
      return <button type="button" className={`dm-ms ${cls}`} title="点击只测这一个源"
                     onClick={() => probeRow(key)}>{ms}ms</button>
    }
    const state = probeFail[key]
    if (state === 'timeout') {
      return <button type="button" className="dm-ms warn" title="请求超时，不计入耗时，可重点一次"
                     onClick={() => probeRow(key)}>超时</button>
    }
    if (state === 'error') {
      return <button type="button" className="dm-ms bad" title="请求失败，不计入耗时，可重点一次"
                     onClick={() => probeRow(key)}>失败</button>
    }
    return <button type="button" className="dm-ms" disabled={probing} title="点击只测这一个源"
                   onClick={() => probeRow(key)}>未测速</button>
  }

  return (
    <Form form={form} layout="vertical" initialValues={DEFAULT_RULES} className="dm-form"
          onValuesChange={() => { if (!dirty) setDirty(true) }}>

      {/* ① 弹幕服务 */}
      <section className="dm-card">
        <header className="dm-card-head">
          <div className="dm-card-title">
            <h3>弹幕服务</h3>
            <span className="dm-card-sub">内置聚合服务的总开关，以及播放时的自动化行为</span>
          </div>
          <div className="dm-card-tools">
            <Button size="small" icon={<SettingOutlined/>} onClick={openDiag}>诊断</Button>
          </div>
        </header>
        <div className="dm-rows">
          <div className="dm-row">
            <div className="dm-row-text">
              <b>本地弹幕服务</b>
              <span>{svcText}</span>
              {svcDesired && !svcRunning ? <em>改动需重启 App 后生效</em> : null}
            </div>
            <div className="dm-row-ctrl">
              <Tag color={svcBadge === '运行中' ? 'green' : svcBadge === '启动失败' ? 'red' : svcBadge === '已停止' ? 'default' : 'blue'}>{svcBadge}</Tag>
              <Switch checked={svcDesired} loading={svcBusy} onChange={toggleService}/>
            </div>
          </div>
          <div className="dm-row">
            <div className="dm-row-text">
              <b>自动推送</b>
              <span>播放时自动匹配对应剧集的弹幕并注入播放器</span>
            </div>
            <div className="dm-row-ctrl">
              <Form.Item name="autoPush" valuePropName="checked" noStyle><Switch/></Form.Item>
            </div>
          </div>
          <div className="dm-row">
            <div className="dm-row-text">
              <b>自动搜索</b>
              <span>打开弹幕搜索页时自动带上当前剧名并搜索</span>
            </div>
            <div className="dm-row-ctrl">
              <Form.Item name="autoSearch" valuePropName="checked" noStyle><Switch/></Form.Item>
            </div>
          </div>
        </div>
      </section>

      {/* ② 弹幕 API 列表 */}
      <Form.List
        name="urls"
        rules={[{required: true, message: '请添加API地址'}]}
      >
        {(fields, { add, remove }, { errors }) => (
          <section className="dm-card">
            <header className="dm-card-head">
              <div className="dm-card-title">
                <h3>弹幕 API 列表</h3>
                <span className="dm-card-sub">{fields.length} 个源 · 自动推送时并发匹配，先返回的先用</span>
              </div>
              <div className="dm-card-tools">
                <Button size="small" icon={<ThunderboltOutlined/>} loading={probing} onClick={probeAll}
                        title="手动测速：每次最多 2 个源，超时不算失败">测速</Button>
                <Button size="small" type="primary" ghost icon={<PlusOutlined/>}
                        onClick={() => add({address: '', name: ''})}>添加 API</Button>
              </div>
            </header>
            <div className="dm-api-list">
              {fields.map((field) => {
                const item = form.getFieldValue(['urls', field.name]) || {}
                return (
                  <div className="dm-api-row" key={field.key}>
                    <Form.Item
                      {...field}
                      name={[field.name, 'address']}
                      validateTrigger={['onChange', 'onBlur']}
                      rules={[{required: true, whitespace: true, message: '请输入API地址'}]}
                      noStyle
                    >
                      <Input className="dm-api-addr" readOnly={Boolean(item.builtin)}
                             placeholder="http://192.168.1.10:9321"
                             suffix={item.builtin ? <Tag color="blue">内置</Tag> : null}/>
                    </Form.Item>
                    <Form.Item {...field} name={[field.name, 'name']} validateTrigger={['onChange', 'onBlur']} noStyle>
                      <Input className="dm-api-name" placeholder={item.builtin ? '内置' : '别名'}/>
                    </Form.Item>
                    {probeBadge(item.address)}
                    {item.builtin ? (
                      <span className="dm-api-lock">地址自动生成</span>
                    ) : (
                      <Button type="text" size="small" className="dm-api-del"
                              icon={<MinusCircleOutlined/>} onClick={() => remove(field.name)}/>
                    )}
                  </div>
                )
              })}
              {!fields.length && (
                <div className="dm-api-empty">还没有弹幕源，点右上角「添加 API」加一个，或开启上面的本地弹幕服务。</div>
              )}
            </div>
            <Form.ErrorList errors={errors}/>
          </section>
        )}
      </Form.List>

      {/* ③ 弹幕处理（常用） */}
      <section className="dm-card">
        <header className="dm-card-head">
          <div className="dm-card-title">
            <h3>弹幕处理</h3>
            <span className="dm-card-sub">取到弹幕后统一走一遍：屏蔽词 → 去重 → 点赞 → 数量上限 → 顶底转滚动 → 颜色 → 偏移</span>
          </div>
        </header>
        <div className="dm-grid">
          <Form.Item label="数量上限" name="danmuLimit"
                     extra="单位千条，0 表示不限制。热门剧一集几千条会拖慢低配设备，建议 2~5">
            <InputNumber min={0} max={100} style={{width: '100%'}} addonAfter="千条"/>
          </Form.Item>
          <Form.Item label="同时刻去重" name="groupMinute"
                     extra="同一句话在 N 分钟内重复出现时合并成一条并标注 xN，0 表示关闭">
            <InputNumber min={0} max={30} style={{width: '100%'}} addonAfter="分钟"/>
          </Form.Item>
          <Form.Item className="dm-span-2" label="屏蔽词" name="blockedWords"
                     extra="英文逗号分隔，支持 /正则/i 写法，命中的弹幕直接丢弃">
            <Input.TextArea rows={2} placeholder="剧透,/^[0-9]+$/,广告"/>
          </Form.Item>
          <div className="dm-row dm-span-2">
            <div className="dm-row-text">
              <b>顶/底转滚动</b>
              <span>顶部/底部弹幕会挡住字幕，开启后全部改成滚动弹幕</span>
            </div>
            <div className="dm-row-ctrl">
              <Form.Item name="convertTopBottomToScroll" valuePropName="checked" noStyle><Switch/></Form.Item>
            </div>
          </div>
        </div>
      </section>

      {/* ④ 颜色规则（二级面板，默认收起） */}
      <section className="dm-card">
        <header className="dm-card-head">
          <div className="dm-card-title">
            <h3>颜色规则</h3>
            <Form.Item noStyle shouldUpdate>
              {() => {
                const v = form.getFieldsValue(true) || {}
                const mode = {default: '不转换', white: '统一白色', color: '白色上色'}[v.convertColor] || '不转换'
                const pool = String(v.colorPool || '').split(',').map(s => s.trim()).filter(Boolean).length
                const chance = Number(v.gradientChance) || 0
                return (
                  <span className="dm-card-sub">
                    {`${mode} · ${pool ? `${pool} 色` : '仅白色'} · 渐变 ${chance}%`}
                  </span>
                )
              }}
            </Form.Item>
          </div>
          <div className="dm-card-tools">
            <Button size="small" type="text" onClick={() => setColorOpen(v => !v)}>
              {colorOpen ? <>收起 <UpOutlined/></> : <>展开 <DownOutlined/></>}
            </Button>
          </div>
        </header>
        {colorOpen && (
          <div className="dm-grid">
            <Form.Item label="颜色转换" name="convertColor" extra="统一白色适合看剧；白色上色会从颜色池里随机取色">
              <Select options={[
                {value: 'default', label: '不转换'},
                {value: 'white', label: '统一白色'},
                {value: 'color', label: '白色上色'},
              ]}/>
            </Form.Item>
            <Form.Item label="渐变概率" name="gradientChance" extra="按此概率从渐变色带取色，0 关闭">
              <InputNumber min={0} max={100} style={{width: '100%'}} addonAfter="%"/>
            </Form.Item>
            <Form.Item className="dm-span-2" label="颜色池" name="colorPool"
                       extra="十进制颜色值，逗号分隔；留空只用白色（仅「白色上色」时生效）">
              <Input placeholder="16777215,16744192,16776960"/>
            </Form.Item>
            <Form.Item className="dm-span-2" label="渐变色带" name="gradientColors"
                       extra="可选皮肤：bilibili / sweet / cyber / sunset / ocean / mint / rainbow，也可填十进制颜色列表">
              <Input placeholder="bilibili"/>
            </Form.Item>
          </div>
        )}
      </section>

      {/* ⑤ 高级设置（默认收起） */}
      <section className="dm-card">
        <header className="dm-card-head">
          <div className="dm-card-title">
            <h3>高级设置</h3>
            <span className="dm-card-sub">时间偏移、点赞数、输出格式，平时不用动</span>
          </div>
          <div className="dm-card-tools">
            <Button size="small" type="text" onClick={() => setAdvOpen(v => !v)}>
              {advOpen ? <>收起 <UpOutlined/></> : <>展开 <DownOutlined/></>}
            </Button>
          </div>
        </header>
        {advOpen && (
          <div className="dm-grid">
            <Form.Item className="dm-span-2" label="时间偏移" name="danmuOffset"
                       extra="格式：剧名:秒、剧名/S02/E01:秒、剧名@来源:秒；正数延后、负数提前，末尾加 % 则按时长比例缩放">
              <Input.TextArea rows={2} placeholder="庆余年/S02/E01:11.5, 狐妖小红娘:-3"/>
            </Form.Item>
            <div className="dm-row">
              <div className="dm-row-text">
                <b>点赞数</b>
                <span>弹幕源带点赞数据时在文本后显示 🔥1.2k</span>
              </div>
              <div className="dm-row-ctrl">
                <Form.Item name="likeSwitch" valuePropName="checked" noStyle><Switch/></Form.Item>
              </div>
            </div>
            <Form.Item label="输出格式" name="danmuOutputFormat" extra="播放器一般只认 XML，JSON 仅用于调试">
              <Select options={[
                {value: 'xml', label: 'XML（默认）'},
                {value: 'json', label: 'JSON'},
              ]}/>
            </Form.Item>
          </div>
        )}
      </section>

      {/* 常驻操作条 */}
      <div className="dm-actions">
        <span className={`dm-actions-state ${justSaved ? 'saved' : dirty ? 'dirty' : ''}`}>
          {saving ? '保存中…'
            : justSaved ? <><CheckCircleFilled/> 已保存</>
              : dirty ? '有未保存的修改'
                : '已同步'}
        </span>
        <Button onClick={reset} disabled={saving} danger>重置</Button>
        <Button type="primary" loading={saving} onClick={submit}>保存</Button>
      </div>

      <Modal
        open={diagOpen}
        onCancel={() => setDiagOpen(false)}
        width={620}
        title="弹幕服务诊断"
        footer={<Button onClick={() => { loadSvc(); loadLast() }}>刷新</Button>}
      >
        {svc ? (
          <div className="dm-diag">
            <dl>
              <dt>运行状态</dt>
              <dd className={svcRunning ? 'ok' : 'bad'}>{svcRunning ? '运行中' : '未运行'}</dd>
              <dt>健康探测</dt>
              <dd className={svcHealth ? (svcHealth.ok ? 'ok' : 'bad') : ''}>
                {svcHealth
                  ? `${svcHealth.ok ? '正常' : '失败'}${svcHealth.error ? `（${svcHealth.error}）` : ''} · ${dayjs(svcHealth.at).format('HH:mm:ss')}`
                  : '未探测'}
              </dd>
              <dt>配置意图</dt>
              <dd>{svcDesired ? '已开启' : '已关闭'}{svcDesired !== Boolean(svc.configured) ? '（重启后生效）' : ''}</dd>
              <dt>启动时读取</dt>
              <dd>{svc.configEnabled === null || svc.configEnabled === undefined ? '—' : (svc.configEnabled ? 'enabled=true' : 'enabled=false')}</dd>
              <dt>服务自报</dt>
              <dd>{svc.enabled ? 'enabled=true' : 'enabled=false'}</dd>
              <dt>对外地址</dt>
              <dd>{svc.baseUrl || '—'}</dd>
              <dt>回环地址</dt>
              <dd>{svc.loopbackUrl || '—'}</dd>
              <dt>主服务端口</dt>
              <dd>{rowText(svc.mainPort)}</dd>
              <dt>独立端口</dt>
              <dd>{svc.standalonePort ? `${svc.standalonePort}${svc.standaloneRunning ? '（已监听）' : '（未监听）'}` : '未启用（只挂主服务）'}</dd>
              <dt>令牌</dt>
              <dd>{svc.token || '—'}</dd>
              <dt>上游</dt>
              <dd>{svc.upstream || '—'}</dd>
              <dt>源顺序</dt>
              <dd>{Array.isArray(svc.sourceOrder) && svc.sourceOrder.length ? svc.sourceOrder.join(' → ') : '默认'}</dd>
              <dt>缓存目录</dt>
              <dd>{svc.cacheDir || '—'}</dd>
              <dt>路由</dt>
              <dd>{Array.isArray(svc.routes) ? svc.routes.join('  ') : '—'}</dd>
              {svc.error ? <><dt>失败原因</dt><dd className="bad">{svc.error}{svc.errorAt ? `（${dayjs(svc.errorAt).format('MM-DD HH:mm:ss')}）` : ''}</dd></> : null}
              <dt>最近匹配</dt>
              <dd>
                {lastMatch
                  ? `${lastMatch.name || '—'}${lastMatch.matched ? ` → ${lastMatch.matched}` : ''} · ${lastMatch.count || 0} 条${lastMatch.sourceName ? ` · 来自 ${lastMatch.sourceName}` : ''}${lastMatch.at ? ` · ${dayjs(lastMatch.at).format('MM-DD HH:mm')}` : ''}`
                  : '本次启动后还没有自动匹配记录'}
              </dd>
            </dl>
          </div>
        ) : (
          <Alert type="warning" showIcon message="拿不到 /danmu/service 状态"
                 description="内置弹幕服务可能没启用，或运行的是没有该接口的旧包。"/>
        )}
      </Modal>
    </Form>
  )
}

function T4() {
  const [form] = Form.useForm();
  const formItemLayout = {
    labelCol: { span: 0 },
    wrapperCol: { span: 24 },
  };
  const formItemLayoutWithOutLabel = {
    wrapperCol: { span: 24, offset: 0 },
  };
  const api = '/t4/list'

  const init = async () => {
    const list = await http.get(api)
    form.setFieldsValue({list})
  }

  const submit = async () => {
    const data = await form.validateFields()
    try {
      await http.put(api, data.list)
      message.success({
        content: (
          <>
            保存成功<br/>
            需重新加载源！<br/>
            需重新加载源！<br/>
            需重新加载源！<br/>
          </>
        ),
        duration: 5
      })
    } catch (e) {
      console.error(e)
      message.error(`保存失败：${e?.message}`)
    }
  }

  const reset = async () => {
    try {
      await http.delete(api)
      init()
      message.success('清空成功')
    } catch (e) {
      console.error(e);
      message.error(`清空失败：${e?.message}`)
    }
  }

  useEffect(() => {
    init()
  }, [])

  return (
    <Form form={form} {...formItemLayout}>
      <Form.List name="list">
        {(fields, { add, remove }, { errors }) => (
          <>
            {fields.map((field, index) => (
              <Form.Item
                required={false}
                key={field.key}
                {...formItemLayout}
                style={{marginBottom: 12}}
              >
                <Form.Item
                  {...field}
                  name={[field.name, 'address']}
                  validateTrigger={['onChange', 'onBlur']}
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: `请输入T4接口地址`,
                    },
                  ]}
                  noStyle
                >
                  <Input placeholder={`请输入T4接口地址`} style={{ width: '65%' }}/>
                </Form.Item>
                <Form.Item
                  {...field}
                  name={[field.name, 'name']}
                  validateTrigger={['onChange', 'onBlur']}
                  noStyle
                  rules={[
                    {
                      required: true,
                      whitespace: true,
                      message: `请输入名称`,
                    },
                  ]}
                >
                  <Input placeholder={`名称`} style={{ width: '25%', marginLeft: 8 }}/>
                </Form.Item>
                <MinusCircleOutlined
                  className="dynamic-delete-button"
                  onClick={() => remove(field.name)}
                />
              </Form.Item>
            ))}
            <Form.Item label={''} {...formItemLayoutWithOutLabel}>
              <Button
                type="dashed"
                onClick={() => add()}
                style={{ width: '60%' }}
                icon={<PlusOutlined />}
              >
                添加T4接口
              </Button>
              <Form.ErrorList errors={errors} />
            </Form.Item>
          </>
        )}
      </Form.List>
      <Form.Item label={null}>
        <Button type="primary" onClick={submit}>
          保存
        </Button>
        <Button danger style={{marginLeft: 16}} onClick={reset}>清空</Button>
      </Form.Item>
    </Form>
  )
}

function CMS() {
  const api = '/cms/list'
  const [url, setUrl] = useState('')
  const [data, setData] = useState([])
  const [getDataLoading, setGetDataLoading] = useState(false)
  const columns = [
    {
      title: '名称',
      dataIndex: 'name',
      key: 'name',
    },
    {
      title: 'API',
      dataIndex: 'address',
      key: 'address',
    },
  ]

  const init = async () => {
    const list = await http.get(api)
    setData(list)
  }

  const getData = async () => {
    if (!url) {
      message.error("请输入CMS接口地址")
      return
    }
    setGetDataLoading(true)
    try {
      const {data} = await axios.get(url.trim())
      if (data.sites.length) {
        setData(
          data.sites.map(item => {
            return {
              name: item.name,
              address: item.api,
            }
          })
        )
      }
    } catch (e) {
      console.error(e)
      message.error("接口解析失败")
    }
    setGetDataLoading(false)
  }

  const save = async () => {
    try {
      await http.put(api, data)
      message.success({
        content: (
          <>
            保存成功<br/>
            需重新加载源！<br/>
            需重新加载源！<br/>
            需重新加载源！<br/>
          </>
        ),
        duration: 5
      })
    } catch (e) {
      console.error(e)
      message.error(`保存失败：${e?.message}`)
    }
  }

  const reset = async () => {
    try {
      await http.delete(api)
      init()
      message.success('清空成功')
    } catch (e) {
      console.error(e);
      message.error(`清空失败：${e?.message}`)
    }
  }

  useEffect(() => {
    init()
  }, [])

  return (
    <Form>
      <Space.Compact style={{ width: '100%', marginBottom: 12 }}>
        <Input defaultValue="输入XPTV CMS接口地址" value={url} onChange={(e) => setUrl(e.target.value)} />
        <Button type="primary" onClick={getData} loading={getDataLoading}>识别</Button>
      </Space.Compact>
      <Table columns={columns} dataSource={data} pagination={false}/>
      <Form.Item label={null} style={{marginTop: 16}}>
        <Button type="primary" onClick={save}>
          保存
        </Button>
        <Button danger style={{marginLeft: 16}} onClick={reset}>清空</Button>
      </Form.Item>
    </Form>
  )
}

// 配色方案：点顶栏「配色」按钮直接选，localStorage 持久化
// 前六套为原配色，后五套为侧栏清单式的浅色新配色
const SCHEMES = [
  {key: 'light',     label: '暖灰 · 琥珀',  color: '#9a5d10', icon: <BgColorsOutlined/>, dark: false},
  {key: 'paper',     label: '米纸 · 朱红',  color: '#b23a2b', icon: <BgColorsOutlined/>, dark: false},
  {key: 'cream',     label: '奶油 · 陶土',  color: '#b4553f', icon: <BgColorsOutlined/>, dark: false},
  {key: 'white',     label: '雪白 · 电蓝',  color: '#1748ff', icon: <BgColorsOutlined/>, dark: false},
  {key: 'aurora',    label: '青瓷 · 墨绿',  color: '#1f4a42', icon: <BgColorsOutlined/>, dark: false},
  {key: 'cloudblue', label: '云雾 · 亮蓝',  color: '#185fa5', icon: <BgColorsOutlined/>, dark: false},
  {key: 'celadon',   label: '青瓷 · 浅绿',  color: '#0f6e56', icon: <BgColorsOutlined/>, dark: false},
  {key: 'lotus',     label: '藕荷 · 淡紫',  color: '#534ab7', icon: <BgColorsOutlined/>, dark: false},
  {key: 'coral',     label: '珊瑚 · 豆沙',  color: '#993c1d', icon: <BgColorsOutlined/>, dark: false},
  {key: 'graphite',  label: '石墨 · 蓝灰',  color: '#5f5e5a', icon: <BgColorsOutlined/>, dark: false},
  {key: 'dark',      label: '深色 · 琥珀',  color: '#d99a3e', icon: <MoonOutlined/>, dark: true},
];

function App() {
  // 主题状态：localStorage 持久化 + body[data-color-scheme] 驱动 CSS 变量
  const [scheme, setScheme] = useState(() => {
    const saved = localStorage.getItem('catpaw_color_scheme');
    return SCHEMES.some(s => s.key === saved) ? saved : 'light';
  });
  useEffect(() => {
    document.body.dataset.colorScheme = scheme;
    localStorage.setItem('catpaw_color_scheme', scheme);
  }, [scheme]);
  // 运行日志：只记录真实发生的操作（切页签 / 换主题），不是装饰性假数据
  const [runLog, setRunLog] = useState(() => [
    `[${new Date().toLocaleTimeString('zh-CN', {hour12: false})}] daemon ready · sources loaded`,
  ]);
  const pushLog = (msg) => {
    const t = new Date().toLocaleTimeString('zh-CN', {hour12: false});
    setRunLog(prev => [`[${t}] ${msg}`, ...prev].slice(0, 3));
  };

  const applyScheme = (key) => {
    if (key === scheme) return;
    const next = SCHEMES.find(s => s.key === key);
    if (!next) return;
    setScheme(key);
    pushLog(`theme → ${next.label}`);
  };
  const cur = SCHEMES.find(s => s.key === scheme) || SCHEMES[0];

  // 主题菜单自己实现：不依赖 antd Dropdown 的 portal，
  // 宿主 webview 里 portal 弹层 sometimes 点不到；fixed 定位也不受顶栏 overflow 裁切。
  const [themeOpen, setThemeOpen] = useState(false);
  const [themePos, setThemePos] = useState({top: 0, left: 0});
  const themeBtnRef = useRef(null);
  const toggleThemeMenu = () => {
    if (themeOpen) { setThemeOpen(false); return; }
    const r = themeBtnRef.current?.getBoundingClientRect();
    if (r) {
      setThemePos({
        top: r.bottom + 6,
        left: Math.max(8, Math.min(r.left, window.innerWidth - 186)),
      });
    }
    setThemeOpen(true);
  };
  useEffect(() => {
    if (!themeOpen) return;
    const close = (e) => {
      if (themeBtnRef.current?.contains(e.target)) return;
      if (e.target?.closest?.('.theme-pop')) return;
      setThemeOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [themeOpen]);
  const antdThemeConfig = useMemo(() => ({
    token: {
      colorPrimary: cur.color,
      borderRadius: 8,
      borderRadiusLG: 20,
      paddingLG: 24,
      paddingContentLG: 28,
    },
    components: {
      Modal: {titleColor: cur.dark ? '#ecedf1' : '#1f2328', contentBg: cur.dark ? '#24262f' : '#ffffff', headerBg: 'transparent', footerBg: 'transparent', titleFontSize: 18},
      Button: {primaryShadow: `0 2px 8px ${cur.color}38`},
      Input: {activeBorderColor: cur.color, activeShadow: `0 0 0 3px ${cur.color}1a`},
      Table: {headerBg: 'var(--theme-panel-strong)', headerColor: cur.color, rowHoverBg: 'var(--theme-panel-bg)', colorBgContainer: 'transparent'},
      Tabs: {inkBarColor: cur.color, itemSelectedColor: cur.color, itemActiveColor: cur.color},
    },
    algorithm: cur.dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
  }), [cur]);

  // 站源体检：汇总 smart-url 线路状态 + detail 形状告警。只读面板，不改站源线路
  const HEALTH_STATUS = {
    ok: {color: 'success', label: '正常'},
    degraded: {color: 'warning', label: '降级'},
    switched: {color: 'processing', label: '已切换'},
    unknown: {color: 'default', label: '未知'},
    empty: {color: 'error', label: '无域名'},
  };
  const [healthOpen, setHealthOpen] = useState(false);
  const [healthData, setHealthData] = useState(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const loadHealth = async (refresh = false) => {
    setHealthLoading(true);
    try {
      if (refresh) await http.post('/health/check', {});
      setHealthData(await http.get('/health/'));
    } catch (err) {
      message.error(err?.message || '站源体检失败');
    } finally {
      setHealthLoading(false);
    }
  };
  useEffect(() => {
    if (healthOpen) loadHealth(false);
  }, [healthOpen]);

  // 底部胶囊导航（登录→账号、订阅→同步；内部 key 保持不变，兼容已保存的选中项）
  const NAV = [
    {key: 'account', label: '账号', icon: <CloudOutlined/>},
    {key: 'site',    label: '站源', icon: <AppstoreOutlined/>},
    {key: 'danmu',   label: '弹幕', icon: <MessageOutlined/>},
    {key: 'sub',     label: '同步', icon: <SyncOutlined/>},
  ];
  const [activeGroup, setActiveGroup] = useState(() => {
    const saved = localStorage.getItem('catpaw_active_group');
    return NAV.some(n => n.key === saved) ? saved : 'account';
  });
  // 只有访问过的分组才挂载，避免四个页面首帧同时发请求（UI 审计 P0-2）
  const [visitedGroups, setVisitedGroups] = useState(() => new Set([activeGroup]));
  const gotoGroup = (k) => {
    if (k !== activeGroup) pushLog(`view → ${NAV.find(n => n.key === k)?.label || k}`);
    setActiveGroup(k);
    setVisitedGroups(prev => prev.has(k) ? prev : new Set(prev).add(k));
  };
  useEffect(() => { localStorage.setItem('catpaw_active_group', activeGroup); }, [activeGroup]);

  // 「陌上尘」按钮：隐藏/恢复 getav/manko/黄豆/橙果/禁果。
  // 开关存服务端 /sites/hideSensitive（配置中心展示 + 客户端 /config 下发同步隐藏）；localStorage 仅做首屏即时回显。
  const [hideSensitive, setHideSensitive] = useState(() => localStorage.getItem('catpaw_hide_sensitive') !== '0');
  useEffect(() => {
    let alive = true
    http.get('/sites/hide-sensitive', {skipErrorToast: true})
      .then(r => {
        if (!alive || typeof r?.hideSensitive !== 'boolean') return
        setHideSensitive(r.hideSensitive)
        localStorage.setItem('catpaw_hide_sensitive', r.hideSensitive ? '1' : '0')
      })
      .catch(() => {})
    return () => { alive = false }
  }, []);
  const toggleHideSensitive = async () => {
    const next = !hideSensitive;
    setHideSensitive(next);
    localStorage.setItem('catpaw_hide_sensitive', next ? '1' : '0');
    pushLog(next ? '站源展示：已隐藏 5 个指定源（含客户端）' : '站源展示：已恢复全部站源（含客户端）');
    try {
      await http.put('/sites/hide-sensitive', {hideSensitive: next})
    } catch (e) {
      message.error('隐藏开关保存失败，刷新后可能恢复');
    }
  };

  // 站源列表里点「需登录」→ 切到账号页（LoginCenter 自己会把页签切到「站源账号」）
  useEffect(() => {
    const h = () => setActiveGroup('account')
    window.addEventListener('catpaw:goto-login', h)
    return () => window.removeEventListener('catpaw:goto-login', h)
  }, []);

  const importFile = async (file, json) => {
    try {
      const r = await http.put('/backup', json);
      message.success(`${file.name}导入成功${r?.keys ? `（${r.keys} 个配置分组）` : ''}`);
      window.dispatchEvent(new CustomEvent('catpaw:site-account-changed'));
    } catch (err) {
      message.error(`${file.name}导入失败: ${err.message}`);
    }
  };
  const props = {
    accept: ".json",
    showUploadList: false,
    beforeUpload(file) {
      const reader = new FileReader();
      reader.onload = (e) => {
        let json;
        try {
          json = JSON.parse(e.target.result);
        } catch (err) {
          message.error(`${file.name}不是有效的 JSON 备份文件`);
          return;
        }
        Modal.confirm({
          title: '确认导入配置？',
          content: '将用备份中的完整配置覆盖当前配置。系统会自动保留一份导入前快照，误导入后可恢复。',
          okText: '确认导入',
          cancelText: '取消',
          onOk: () => importFile(file, json),
        });
      };
      reader.readAsText(file);
      return false;
    }
  };

  // 导出与导入保持完全一致的按钮样式，用临时 a[download] 触发浏览器下载
  const exportConfig = () => {
    const link = document.createElement('a');
    link.href = '/website/backup';
    link.download = '';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  return (
    <ConfigProvider theme={antdThemeConfig}>
    <div className={'container'}>
      <div className="app-header">
        <div className="brand-mark">
          <button type="button"
                  className={`brand-toggle ${hideSensitive ? 'off' : ''}`}
                  onClick={toggleHideSensitive}
                  title={hideSensitive ? undefined : '点击隐藏 getav / manko / 黄豆 / 橙果 / 禁果 / 星梦ASMR / 蜜汁影视 / 怦然心动 / 碧娜夫人 / 91网址 / 91爱视频 / 11奶'}
                  aria-pressed={hideSensitive}>陌上尘</button>//CONFIG
        </div>
        <div className="brand-path">/ control / {activeGroup}</div>
        <div className="header-actions">
          <Button size="small" icon={<SyncOutlined/>}
                  onClick={() => setHealthOpen(true)}
                  title="站源线路体检" aria-label="站源线路体检"/>
          {/* 配色选择入口：带文字的按钮，点开在菜单里挑配色；手机上也不会被悬浮球压住 */}
          <button ref={themeBtnRef}
                  className={`theme-inline theme-inline-labeled ${themeOpen ? 'open' : ''}`}
                  onClick={toggleThemeMenu}
                  aria-label="选择背景配色"
                  aria-expanded={themeOpen}
                  title={`当前：${cur.label}`}>
            <span className="theme-inline-swatch" style={{background: cur.color}}/>
            <span className="theme-inline-text">配色</span>
          </button>
          <Upload {...props}><Button size="small">导入</Button></Upload>
          <Button size="small" onClick={exportConfig} title="导出全部配置，文件名自动使用导出时间">导出</Button>
        </div>
        <div className="header-stat">
          <span><i className="sys-led"/>DAEMON <b>ONLINE</b></span>
          <span>GROUPS 16</span>
          <span>SOURCES 68</span>
        </div>
      </div>
      <aside className="side-nav" aria-label="主导航">
        {NAV.map((n, i) => (
          <button key={n.key}
                  className={`side-nav-item ${activeGroup === n.key ? 'active' : ''}`}
                  aria-current={activeGroup === n.key ? 'page' : undefined}
                  onClick={() => gotoGroup(n.key)}>
            <span className="sn-no">{String(i + 1).padStart(2, '0')}</span>
            <span className="sn-icon" aria-hidden="true">{n.icon}</span>
            <span className="sn-label">{n.label}</span>
          </button>
        ))}
        <div className="side-sys">
          SYSTEM<br/>
          <b>engine</b> fastify<br/>
          <b>sources</b> 68 loaded<br/>
          <b>theme</b> {cur.label}
        </div>
      </aside>
      <div className="dashboard">
        <div className="dashboard-content">
          {visitedGroups.has('account') && (
            <div style={{display: activeGroup === 'account' ? 'block' : 'none'}}>
              <h2 className="sr-only">账号</h2>
              <LoginCenter/>
            </div>
          )}
          {visitedGroups.has('site') && (
            <div style={{display: activeGroup === 'site' ? 'block' : 'none'}}>
              <h2 className="sr-only">站源</h2>
              <Sites hideSensitive={hideSensitive}/>
            </div>
          )}
          {visitedGroups.has('danmu') && (
            <div style={{display: activeGroup === 'danmu' ? 'block' : 'none'}}>
              <h2 className="sr-only">弹幕</h2>
              <DanmuSetting/>
            </div>
          )}
          {visitedGroups.has('sub') && (
            <div style={{display: activeGroup === 'sub' ? 'block' : 'none'}}>
              <h2 className="sr-only">同步</h2>
              <WebDavSync/>
            </div>
          )}
        </div>
      </div>
      <div className="run-log" aria-live="polite">
        {runLog.map((line, i) => <div key={`${i}-${line}`}>{line}</div>)}
      </div>
      <nav className="bottom-nav">
        {NAV.map(n => (
          <button key={n.key}
                  className={`bottom-nav-item ${activeGroup === n.key ? 'active' : ''}`}
                  aria-current={activeGroup === n.key ? 'page' : undefined}
                  onClick={() => gotoGroup(n.key)}>
            <span className="bn-icon" aria-hidden="true">{n.icon}</span>
            <span className="bn-label">{n.label}</span>
          </button>
        ))}
      </nav>
      <Modal title="站源线路体检" open={healthOpen}
             onCancel={() => setHealthOpen(false)}
             footer={null} width={760} className="health-modal" destroyOnClose>
        <Space style={{marginBottom: 12}} wrap>
          <Button size="small" loading={healthLoading} onClick={() => loadHealth(true)}>刷新状态</Button>
          <span className="health-meta">
            最近汇总：{healthData?.at ? dayjs(healthData.at).format('HH:mm:ss') : '加载中…'}
            {healthData ? ` · ${healthData.sources} 个多域名源` : ''}
          </span>
        </Space>
        <Alert type="info" showIcon className="health-tip"
               message="这里只显示线路状态，不会修改域名；需要立即重新测速请到「站源 → 域名设置」。"
               description="「降级」表示最近有连续失败，「已切换」表示记忆里的域名已被拉黑。"/>
        <Table size="small" pagination={false} className="health-table"
               loading={healthLoading && !healthData}
               dataSource={(healthData?.items || []).map((x) => ({...x, key: x.id}))}
               columns={[
                 {title: '源', dataIndex: 'name', width: 100},
                 {title: '状态', dataIndex: 'status', width: 90, render: (v) => {
                   const m = HEALTH_STATUS[v] || HEALTH_STATUS.unknown;
                   return <Tag color={m.color}>{m.label}</Tag>;
                 }},
                 {title: '当前线路', dataIndex: 'current', render: (v) => v
                   ? <span title={v}>{String(v).replace(/^https?:\/\//, '')}</span>
                   : <span className="health-muted">—</span>},
                 {title: '延迟', dataIndex: 'latency', width: 86,
                  render: (v, x) => x.pinned ? '固定' : (v === null || v === undefined ? '—' : `${v}ms`)},
                 {title: '域名', dataIndex: 'urls', width: 86, render: (v, x) => `${x.alive || 0}/${v || 0}`},
                 {title: '连续失败', dataIndex: 'fail', width: 86,
                  render: (v) => v ? <Tag color="warning">{v}</Tag> : '0'},
                 {title: '拉黑', dataIndex: 'blacklisted', width: 80,
                  render: (v) => v?.length ? <span title={v.join('\n')}>{v.length} 个</span> : '—'},
               ]}
        />
        {healthData?.vodShape?.length > 0 && (
          <div className="health-shape">
            <b>detail 形状告警（最近 {healthData.vodShape.length} 条）</b>
            {healthData.vodShape.slice(0, 8).map((x, i) => (
              <div key={`${x.at}-${i}`}>[{dayjs(x.at).format('HH:mm:ss')}] {x.key || '(未知源)'}：{x.issues.join('；')}</div>
            ))}
          </div>
        )}
      </Modal>
      {themeOpen && (
        <div className="theme-pop" style={{top: themePos.top, left: themePos.left}} role="menu">
          {SCHEMES.map(s => (
            <button key={s.key} role="menuitem"
                    className={`theme-pop-item ${s.key === scheme ? 'active' : ''}`}
                    onClick={() => { applyScheme(s.key); setThemeOpen(false); }}>
              <i className="theme-swatch" style={{background: s.color}}/>
              <span>{s.label}</span>
              {s.key === scheme && <CheckCircleFilled className="theme-check"/>}
            </button>
          ))}
        </div>
      )}
    </div>
    </ConfigProvider>
  )
}

export function renderClient() {
  const root = createRoot(document.getElementById('app'));
  root.render(<App/>);
}
