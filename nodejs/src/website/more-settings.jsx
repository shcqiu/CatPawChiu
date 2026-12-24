import React, {useEffect, useState} from 'react';
import {Alert, Button, Divider, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Upload, message} from 'antd';
import dayjs from 'dayjs'
import {http} from './http.js';
import {CfgFooter} from './settings-forms.jsx';
import {PANSOU_CHANNELS, PANSOU_PLUGINS, PANSOU_CLOUD_TYPES, psoOpts, ADD_KINDS, KIND_LABELS} from './constants.js';


export function WebDavSync() {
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

export function AddKindIcon({kind}) {
  const body = ADD_ICON_BODY[kind]
  if (!body) return null
  return <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">{body}</svg>
}

/** 「+ 添加」→ CMS / T4 / Emby：独立新增表单，直接写各自的采集站 / 服务器配置 */
export function AddBuiltinDialog({kind, onCancel, onSaved}) {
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

export function AddCustomDialog({kind, onCancel, onSaved}) {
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
export function PanSiteSetting({api, checkApi, aggApi, cfg: def, onCancel, onSaved}) {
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
export function PanSouSetting({api, onCancel, onSaved}) {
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
export function DudbSetting({api, onCancel}) {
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
export function JsFilesSetting({api, onCancel, onRefresh}) {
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
