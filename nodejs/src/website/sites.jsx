import React, {useEffect, useMemo, useRef, useState} from 'react';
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
import { SOURCE_GROUPS, EIGHTEEN_KEYS } from './source-groups.js';
import {http} from './http.js';
import {StatusTags, QrcodeCard, AliQrcodeCard, YunCard, XunleiCard, Pan123Card} from './pan-cards.jsx';
import {SiteDomainSetting, CfgFooter, EmbySetting, JsonListSetting, KeyValueSetting, TgChannelSetting, TgSouSetting, TgVideoSetting} from './settings-forms.jsx';
import {WebDavSync, AddKindIcon, AddBuiltinDialog, AddCustomDialog, PanSiteSetting, PanSouSetting, DudbSetting, JsFilesSetting} from './more-settings.jsx';
import {SourceCfgForm, AccountInfo, TGSou, TGChannel, bareKey, stripGroupSuffix, normalizeGroupOrder} from './source-tg.jsx';
import {GripIcon, Chevron, UcModeSetting, PanLogin, PanPlaySetting, PanManager, gotoAccountTab, accountTabOf, siteDisplayName} from './pan-manager.jsx';
import {SiteAccounts, AccountCfgList, LoginCenter} from './accounts.jsx';
import {DanmuSetting} from './danmu-setting.jsx';
import {T4, CMS} from './t4-cms.jsx';
import {typeGroupKey, typeGroupLabel, typeFromApi} from './site-type.js';
import {
  PANSOU_CHANNELS, PANSOU_PLUGINS, PANSOU_CLOUD_TYPES, psoOpts,
  LOGIN_SITE_KEYS, PAN_SITE_KEYS, PAN_LOGIN_KEYS, LOGIN_TAG_KEYS, TG_SITE_KEYS,
  ADD_KINDS, KIND_LABELS,
} from './constants.js';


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
 * 「陌上尘」按钮一键隐藏的站源：整个「十八」分类（含原 13 个 key 兜底）。
 * 仅控制配置中心站源列表的展示，不改动 dataSource / 不写 /sites/list，
 * 因此不影响客户端实际可用性与真实启用状态。
 */
const HIDE_SITE_KEYS = EIGHTEEN_KEYS
const isHiddenSite = (s) => HIDE_SITE_KEYS.has(s?.key) || String(s?.group || '').trim() === '十八'

export function Sites({hideSensitive = false}) {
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

  /** 展示用数据源：隐藏开关打开时剔掉「十八」分类站源；dataSource 本身不动，批量启停/保存仍用全集 */
  const displayDataSource = useMemo(
    () => (hideSensitive ? dataSource.filter(s => !isHiddenSite(s)) : dataSource),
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





// 配色方案：点顶栏「配色」按钮直接选，localStorage 持久化
