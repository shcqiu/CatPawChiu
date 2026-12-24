import React, {useEffect, useState} from 'react';
import {Button, Form, Input, InputNumber, Switch, message} from 'antd';
import {MinusCircleOutlined, PlusOutlined} from '@ant-design/icons';
import {http} from './http.js';
import {useSortable} from '@dnd-kit/sortable';
import {CSS} from '@dnd-kit/utilities';
import {SOURCE_GROUPS} from './source-groups.js';
import {StatusTags} from './pan-cards.jsx';
import {SiteDomainSetting, EmbySetting, JsonListSetting, KeyValueSetting, TgChannelSetting, TgSouSetting, TgVideoSetting} from './settings-forms.jsx';
import {PanSiteSetting, PanSouSetting, DudbSetting, JsFilesSetting} from './more-settings.jsx';

/** 按后端 schema 分派渲染 */
export function SourceCfgForm({cfg, siteName, onSaved, onCancel, afterChange, onRefresh}) {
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

export function AccountInfo({api, checkUrl, onChecked}) {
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

export function TGSou() {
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

export function TGChannel() {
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
export const bareKey = (key) => (key || '').replace(/^nodejs_/, '');

/** 站源名结尾的分类后缀（`花卷 [网盘]`），与后端 router.js 的正则保持一致 */
const GROUP_SUFFIX_RE = /\s*[\[〖][^\[\]〖〗]{1,8}[\]〗]\s*$/;
export const stripGroupSuffix = (name) => String(name || '').replace(GROUP_SUFFIX_RE, '').trim();

/** 与后端 site-order.js 一致：传入的去重前置，SOURCE_GROUPS 里没提到的按默认顺序补齐 */
export const normalizeGroupOrder = (order) => {
  const out = []
  const seen = new Set()
  for (const item of Array.isArray(order) ? order : []) {
    const g = String(item || '').trim()
    if (!g || seen.has(g)) continue
    seen.add(g)
    out.push(g)
  }
  for (const g of SOURCE_GROUPS) {
    if (seen.has(g)) continue
    seen.add(g)
    // 新增分类（如「十八」）插在「其他」之前，与后端 site-order.js 一致
    const tail = out.indexOf('其他')
    if (tail >= 0) out.splice(tail, 0, g)
    else out.push(g)
  }
  return out
}
