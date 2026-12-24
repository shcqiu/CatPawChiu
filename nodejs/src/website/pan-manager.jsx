import React, {useEffect, useState} from 'react';
import {Alert, Button, Input, InputNumber, Switch, Tabs, message} from 'antd';
import {DndContext, PointerSensor, useSensor, useSensors} from '@dnd-kit/core';
import {restrictToVerticalAxis} from '@dnd-kit/modifiers';
import {arrayMove, SortableContext, useSortable, verticalListSortingStrategy} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {http} from './http.js';
import {stripGroupSuffix} from './source-tg.jsx';
import {TG_SITE_KEYS, LOGIN_SITE_KEYS, PAN_SITE_KEYS} from './constants.js';
import {StatusTags, QrcodeCard, AliQrcodeCard, YunCard, XunleiCard, Pan123Card} from './pan-cards.jsx';

const { TabPane } = Tabs;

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

/** 拖拽手柄图标（2 列 × 3 行圆点） */
export function GripIcon() {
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
export function Chevron({up}) {
  return (
    <svg className={`chevron ${up ? 'up' : ''}`} width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 8.6h16L12 17.2z" fill="currentColor"/>
    </svg>
  );
}

export const gotoAccountTab = (tab, key) =>
  window.dispatchEvent(new CustomEvent('catpaw:goto-login', {detail: {tab, key}}))
export const accountTabOf = (key) =>
  TG_SITE_KEYS.includes(key) ? 'tg'
    : (LOGIN_SITE_KEYS.includes(key) || PAN_SITE_KEYS.includes(key)) ? 'site' : ''

/** 站源显示名：<基础名> [分类]，基础名优先用自定义名 */
export const siteDisplayName = (site) => {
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


/** UC 免登录 / 免转存开关（对齐上游 noLoginMode / shareNoSaveMode） */
export function UcModeSetting() {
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
export function PanLogin({pan, onChecked}) {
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
export function PanPlaySetting({panKey, panName}) {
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
export function SortablePanRow({pan, expanded, status, onToggle, onEnable, onRecheck, children}) {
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

export function PanManager() {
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













