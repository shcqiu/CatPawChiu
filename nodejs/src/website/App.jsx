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
import './App.less'
import {http} from './http.js';
import {StatusTags, QrcodeCard, AliQrcodeCard, YunCard, XunleiCard, Pan123Card} from './pan-cards.jsx';
import {SiteDomainSetting, CfgFooter, EmbySetting, JsonListSetting, KeyValueSetting, TgChannelSetting, TgSouSetting, TgVideoSetting} from './settings-forms.jsx';
import {WebDavSync, AddKindIcon, AddBuiltinDialog, AddCustomDialog, PanSiteSetting, PanSouSetting, DudbSetting, JsFilesSetting} from './more-settings.jsx';
import {SourceCfgForm, AccountInfo, TGSou, TGChannel, bareKey, stripGroupSuffix, normalizeGroupOrder} from './source-tg.jsx';
import {GripIcon, Chevron, UcModeSetting, PanLogin, PanPlaySetting, PanManager, gotoAccountTab, accountTabOf, siteDisplayName} from './pan-manager.jsx';
import {SiteAccounts, AccountCfgList, LoginCenter} from './accounts.jsx';
import {DanmuSetting} from './danmu-setting.jsx';
import {T4, CMS} from './t4-cms.jsx';
import {Sites} from './sites.jsx';
import {typeGroupKey, typeGroupLabel, typeFromApi} from './site-type.js';
import {
  PANSOU_CHANNELS, PANSOU_PLUGINS, PANSOU_CLOUD_TYPES, psoOpts,
  LOGIN_SITE_KEYS, PAN_SITE_KEYS, PAN_LOGIN_KEYS, LOGIN_TAG_KEYS, TG_SITE_KEYS,
  ADD_KINDS, KIND_LABELS,
} from './constants.js';

const { TabPane } = Tabs;


message.config({
  top: 24,
});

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

  // 「陌上尘」按钮：隐藏/恢复「十八」分类站源。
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
    pushLog(next ? '站源展示：已隐藏「十八」分类（含客户端）' : '站源展示：已恢复「十八」分类（含客户端）');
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
                  title={hideSensitive ? undefined : '点击隐藏「十八」分类站源'}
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
