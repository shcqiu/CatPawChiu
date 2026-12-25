/**
 * 源配置清单（schema 驱动）
 *
 * 前端不再硬编码“哪个站源有域名配置”，而是拉本接口按 form 类型渲染表单。
 * form 取值：
 *   domain-list  多域名列表（可增删，保存后 next 次请求择优）
 *   server-list  Emby 服务器列表（登录探测媒体库）
 *   json-list    结构化的 JSON 列表（T4 / CMS 采集站）
 *   key-value    键值对配置（TG 频道 / TG 搜）
 *   tg-sou       TG搜（频道列表 + 单频道数量）
 *   tg-video     TG视频（API ID/Hash + MTProto 登录）
 */
import {DOMAIN_SOURCES} from './domain-speed.js';
import {configuredMap as siteAccountConfigured} from './site-accounts.js';
import {listFiles as listDudbFiles} from '../spider/video/dudb-kit.js';
import {listJsFiles} from '../util/js-dir-sources.js';

const DOMAIN = (key, name, extra = {}) => ({
    key,
    name,
    form: 'domain-list',
    api: `/${key}/urls`,
    title: '域名设置',
    // 所有多域名源共用 domain-speed 的通用测速状态接口（前端据此渲染线路延迟 + 重新测速）
    speedApi: `/domain-speed/${key}/base`,
    hint: '自动 GET 探测内容并择优（两轮测速 + 30 分钟记忆），连不通会自动切换；可手动固定，或点「重新测速」立即换',
    ...extra,
});

const SOURCES = [
    DOMAIN('muou', '木偶'),
    DOMAIN('wogg', 'Wogg'),
    DOMAIN('duoduo', '多多'),
    DOMAIN('ouge', '欧歌'),
    DOMAIN('huajuan', '花卷'),
    DOMAIN('huban', '虎斑'),
    DOMAIN('xiaoban', '小班'),
    DOMAIN('mizhi', '蜜汁影视'),
    DOMAIN('wz91', '91网址'),
    DOMAIN('ai91', '91爱视频'),
    DOMAIN('nai11', '11奶'),
    {
        key: 'haopian',
        name: '好片严选',
        form: 'key-value',
        api: '/haopian/config',
        title: '好片严选设置',
        hint: '站点内置 6 个频道 + 子类/地区/年份/排序筛选。代理留空会自动探测直连与本机可用代理（karing 3066 等），一般不用填；探测不到再手动指定',
        fields: [
            {name: 'url', label: '站点地址', type: 'text', placeholder: 'https://haopianwang.com'},
            {name: 'proxy', label: '代理地址', type: 'text', placeholder: 'http://127.0.0.1:3066（留空自动探测）'},
        ],
    },
    {
        key: 'dudb',
        name: '本地DB',
        form: 'dudb',
        api: '/dudb',
        title: '本地 DB 文件管理',
        hint: '上传 SQLite .db 文件后，站源列表会出现「📁 本地DB」。仅识别 >=1KB 的 .db；排序用 ↑↓ 调整后点保存',
        fields: [],
    },
    {
        key: 'localjs',
        name: '本地JS',
        form: 'js-files',
        api: '/js-files',
        title: '本地 JS 文件管理',
        hint: '上传/粘贴/URL 导入 .js 后，每个文件自动成为独立站源；文件名即站源 key，保存后即可播放。↑↓ 调整顺序后点保存',
        fields: [],
    },
    {
        key: 'tgchannel',
        name: 'TG频道',
        form: 'tg-channel',
        api: '/tgchannel/config',
        title: 'TG 频道配置',
        hint: '对齐上游：TG域名 + 首页/搜索频道（可填显示名）+ 配图开关；数量留空即不限，「恢复默认」清空配置',
        fields: [],
    },
    {
        key: 'tgsou',
        name: 'TG搜',
        form: 'tg-sou',
        api: '/spider-cfg/tgsou',
        title: 'TG搜 设置',
        hint: '直接抓 t.me/s/<频道>?q=关键词 的网页版搜索结果，解析帖子里的网盘分享链接，不依赖第三方搜索服务',
        fields: [
            {name: 'url', label: 'TG域名', type: 'text', placeholder: 'https://t.me'},
            {name: 'count', label: '单频道资源数量', type: 'text', placeholder: '留空表示不限制'},
        ],
    },
    {
        key: 'emby',
        name: 'Emby',
        form: 'server-list',
        api: '/emby/servers',
        title: 'Emby 服务器',
        hint: '填写地址 / 用户名 / 密码，保存时自动登录并拉取媒体库',
        fields: [
            {name: 'host', label: '服务器地址', type: 'text', placeholder: 'https://emby.example.com:8096'},
            {name: 'username', label: '用户名', type: 'text'},
            {name: 'password', label: '密码', type: 'password'},
            {name: 'name', label: '显示名称', type: 'text', placeholder: '可留空'},
        ],
    },
    {
        key: 't4',
        name: 'T4',
        form: 'json-list',
        api: '/t4/list',
        title: 'T4 采集站',
        fields: [
            {name: 'name', label: '名称', type: 'text'},
            {name: 'address', label: '接口地址', type: 'text', placeholder: 'http://xxx/api.php/provide/vod'},
        ],
    },
    {
        key: 'cms',
        name: 'CMS',
        form: 'json-list',
        api: '/cms/list',
        title: 'CMS 采集站',
        fields: [
            {name: 'name', label: '名称', type: 'text'},
            {name: 'address', label: '接口地址', type: 'text'},
        ],
    },
    // 观影：域名面板与账号密码是两个独立入口。
    // 域名列表（内置多个同源镜像，可自助增删，测速择优；speedApi 展示各线路实测延迟）；
    // 账号密码仍在「账号 → 站源账号」，面板里放「配置账号密码」按钮跳过去（accountTab）。
    DOMAIN('gying', '观影', {
        speedApi: '/gying/base',
        accountTab: 'site',
        hint: '内置 8 个官方镜像（教父/星际穿越/盗梦空间/黑客帝国/肖申克的救赎 + hgeme 三个），自动选择最快线路并每 30 分钟复测，连不通自动切换。账号密码请点下方「配置账号密码」',
    }),
    {
        key: 'pansou',
        name: '盘搜',
        form: 'pan-sou',
        api: '/spider-cfg/pansou/config',
        title: '盘搜设置',
        hint: 'POST /api/search 带 channels/plugins/cloud_types，读 merged_by_type；可选频道与插件',
        fields: [],
    },
    // 上游源网盘资源站（Cookie / 账号密码 + 域名 + 验证 + 聚合解析）；盘链、123臻藏阁、鸭社已于 2026-12-19 移除
    ...[
        ['jying', '聚影'],
    ].map(([key, name]) => ({
        key, name, form: 'pan-site',
        api: `/pan-sites/${key}/config`,
        checkApi: `/pan-sites/${key}/check`,
        aggApi: `/pan-sites/agg/${key}`,
        title: '编辑站源',
        hint: '优先用 Cookie 检测源有效性；正文加密的站点需要较新的登录 Cookie',
        fields: [],
    })),
];

const PAN_ACCOUNT = [
    {key: 'quark', name: '夸克'},
    {key: 'uc', name: '优夕'},
    {key: '115', name: '115'},
    {key: 'ali', name: '阿里'},
    {key: 'baidu', name: '百度'},
    {key: 'tianyi', name: '天翼'},
    {key: 'pan123', name: '123'},
    {key: 'guangyapan', name: '光鸭'},
    {key: 'yun', name: '移动'},
    {key: 'xunlei', name: '迅雷'},
];

/** 各源是否已配置（用于列表上显示徽章） */
async function checkConfigured(server) {
    const out = {};
    const read = async (path, def = {}) => {
        try {
            return await server.db.getObjectDefault(path, def);
        } catch (e) {
            return def;
        }
    };
    // 原来是几十次串行 await，配置页首次打开要等所有 DB 读依次返回；这里一次性并发发起。
    // 每个任务只写自己的 key（或最后统一 Object.assign），不会互相覆盖。
    const readSafe = async (fn, fallback) => {
        try { return await fn(); } catch (e) { return fallback; }
    };
    const [
        domainResults, kvResults, tgchannel, tgsou, tgvideo, emby, ps, psites,
        dudbFiles, jsFiles, t4, cms, gying, accountConfigured,
    ] = await Promise.all([
        Promise.all(Object.entries(DOMAIN_SOURCES).map(async ([id, src]) => (
            [id, await readSafe(() => src.getUrls(server), [])]
        ))),
        Promise.all(SOURCES.filter((s) => s.form === 'key-value').map(async (s) => (
            [s.key, await read(`/${s.key}`, {})]
        ))),
        read('/tgchannel', {}),
        read('/tgsou', {}),
        read('/tgvideo', {}),
        read('/emby', {}),
        read('/pansou', {}),
        read('/pan-sites', {}),
        readSafe(() => listDudbFiles(server), []),
        readSafe(() => listJsFiles(server), []),
        read('/t4', {}),
        read('/cms', {}),
        read('/gying', {}),
        readSafe(() => siteAccountConfigured(server), {}),
    ]);

    // 多域名源：真实域名来自各模块自身（代码内置默认 + DB 覆盖），不能只读 /{key}
    for (const [id, urls] of domainResults) {
        out[id] = Array.isArray(urls) && urls.length > 0;
    }
    for (const [key, obj] of kvResults) {
        out[key] = Object.keys(obj || {}).length > 0;
    }
    // TG 系：TG搜 会并上 TG频道的频道池，所以任一边有频道就算已配置（否则误报「未配置」）
    const tgchannelReady = Boolean(String(tgchannel?.homeChannelUsername || '').trim()
        || String(tgchannel?.channelUsername || '').trim());
    out.tgsou = Boolean(String(tgsou?.channelUsername || '').trim()) || tgchannelReady;
    out.tgchannel = tgchannelReady;
    out.tgvideo = Boolean(String(tgvideo?.session || '').trim());
    out.emby = Array.isArray(emby?.servers) && emby.servers.length > 0;
    // 盘搜：兼容 pansou_url / url，配置后算已设置（频道插件留空走默认）
    out.pansou = Boolean(String(ps?.pansou_url || ps?.url || '').trim());
    // 网盘站：有 Cookie 或账号密码即算已配置（jying 聚影仍在用）
    for (const k of ['jying']) {
        const c = psites?.[k] || {};
        out[k] = Boolean(String(c.cookie || '').trim()
            || (String(c.username || '').trim() && String(c.password || '').trim()));
    }
    out.dudb = Array.isArray(dudbFiles) && dudbFiles.length > 0;
    out.localjs = Array.isArray(jsFiles) && jsFiles.length > 0;
    out.t4 = Array.isArray(t4?.list) && t4.list.length > 0;
    out.cms = Array.isArray(cms?.list) && cms.list.length > 0;
    out.gying = Boolean(String(gying?.username || '').trim() && String(gying?.password || '').trim());
    // 「账号 → 站源账号」里的蜗牛 / 迷你影视 / 123社区 / 豆哔：口径与账号页一致
    Object.assign(out, accountConfigured || {});
    return out;
}

export default async function sources(fastify) {
    fastify.get('/', async (req, res) => {
        res.send({code: 0, data: SOURCES});
    });

    fastify.get('/pan-account', async (req, res) => {
        res.send({code: 0, data: PAN_ACCOUNT});
    });

    fastify.get('/check', async (req, res) => {
        res.send({code: 0, data: await checkConfigured(req.server)});
    });
}

export {SOURCES, PAN_ACCOUNT};
