import React, {useEffect, useRef, useState} from 'react';
import {Alert, Button, Form, Input, Modal, Space, Switch, Tabs, Tag, message} from 'antd';
import {MinusCircleOutlined, PlusOutlined} from '@ant-design/icons';
import axios from 'axios'
import {http} from './http.js';
import {gotoAccountTab} from './pan-manager.jsx';

const { TabPane } = Tabs;

export function SiteDomainSetting({api, name, speedApi, hint, siteKey, accountTab, onSaved, onCancel}) {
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
              当前线路：<b>{speed?.baseName || String(speed?.base || '检测中…').replace(/^https?:\/\/(www\.)?/, '')}</b>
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
                  {x.name || String(x.url).replace(/^https?:\/\/(www\.)?/, '')}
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
export function CfgFooter({onReset, onCancel, onSave, saving, extra}) {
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
export function EmbySetting({api, onCancel}) {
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
export function JsonListSetting({api, fields, onCancel}) {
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
export function KeyValueSetting({api, fields, onCancel}) {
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
export function TgChannelSetting({api, cfg, onCancel, onSaved}) {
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

export function TgSouSetting({api, cfg, onCancel, onSaved}) {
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
export function TgVideoSetting({api, cfg, onCancel, onSaved}) {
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
