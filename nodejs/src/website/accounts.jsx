import React, {useEffect, useState} from 'react';
import {Button, Input, Tabs, Tag, message} from 'antd';
import dayjs from 'dayjs'
import {http} from './http.js';
import {QrcodeCard} from './pan-cards.jsx';
import {Chevron, PanManager} from './pan-manager.jsx';
import {PAN_SITE_KEYS} from './constants.js';

const { TabPane } = Tabs;

export function SiteAccounts() {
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
export function AccountCfgList({keys, title, tip, embedded = false}) {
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
export function LoginCenter() {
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
