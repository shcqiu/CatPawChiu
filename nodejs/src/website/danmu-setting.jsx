import React, {useEffect, useState} from 'react';
import {Alert, Button, Form, Input, InputNumber, Modal, Select, Switch, Tag, message} from 'antd';
import {CheckCircleFilled, DownOutlined, MinusCircleOutlined, PlusOutlined, SettingOutlined, ThunderboltOutlined, UpOutlined} from '@ant-design/icons';
import axios from 'axios';
import dayjs from 'dayjs'
import {http} from './http.js';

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

export function DanmuSetting() {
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
