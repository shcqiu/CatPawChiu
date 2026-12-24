import React, {useEffect, useRef, useState} from 'react';
import {Alert, Button, Col, Input, Row, Tabs, Tag, message} from 'antd';
import copy from 'copy-to-clipboard';
import refreshImg from './assets/qrcode_refresh.jpg'
import {http} from './http.js';

/** 会员标签配色：超级会员金色、普通会员蓝色、非会员橙色（对齐上游源） */
const vipTagColor = (vip = '') => /SVIP|年度大会员|永久VIP/i.test(vip) ? 'gold'
  : vip === '非会员' ? 'orange'
    : vip ? 'blue' : 'default';

/**
 * 登录状态标签组：有效 · 昵称 · 会员 · 容量 · 到期
 * 网盘列表行和登录卡片共用同一套，避免两处文案对不上。
 */
export function StatusTags({r, extra}) {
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

export function QrcodeImage({src, onInit, onRefresh, auto, hideRefresh}) {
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
export function QrcodeCard({qrcodeUrl, cacheUrl, pollUrl, panKey, checkUrl, onChecked, ttlSeconds = 115}) {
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

export function AliQrcodeCard({onChecked}) {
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
export function YunCard({onChecked}) {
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
export function XunleiCard({onChecked}) {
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
export function Pan123Card({onChecked}) {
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

