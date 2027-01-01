/**
 * 站源分类（配置中心「站源列表」按分类分区展示）
 *
 * 分类只影响配置页的视觉分组与名字后缀，不参与客户端排序。
 * 用户在配置端把站源拖到别的分类时，会以 `group` 字段存进 `/sites/list`，
 * 后端优先读这个覆盖值，没有覆盖才用这里的默认归类。
 *
 * 归类依据
 *   网盘 —— 靠网盘分享链接取资源
 *   影视 —— 站点直连 / CMS / T4 采集接口（用户自填名称的动态源也走这里）
 *   短剧 —— 专门的竖屏短剧源（红果短剧、小唐短剧）；带短剧频道的综合站仍留在影视
 *   直播 —— 直播聚合
 *   搜索 —— 网盘搜索引擎（含观影视界）
 *   音乐 —— 有声书 / 音乐 / 播客（听友 FM、蜻蜓FM、喜马拉雅）
 *   EMBY —— 媒体服务器（配置端「+ 添加 → Emby」，服务器都挂在这一个源下）
 *   十八 —— 受配置中心「陌上尘」按钮统一控制隐藏的站源（整类随开关显隐）
 *   其他 —— Telegram 频道 / 群组类、站内配置与推送、本地 DB/JS、我的网盘等杂项
 *
 * 分类顺序按 2027-01-01 用户在「陌上尘」配置中心自定义标签顺序同步
 * （「音乐」在「直播」之后、「动漫」在「音乐」之后、「十八」在「动漫」之后、「EMBY」在「十八」之后、「其他」最后）。
 * 未登记的 key 一律落到「影视」（T4 / CMS 这类用户自填名称的动态源没有固定 key，
 * 也正好走这条兜底）。
 */
export const SOURCE_GROUPS = ['网盘', '影视', '短剧', '搜索', '直播', '音乐', '动漫', '十八', 'EMBY', '其他'];

const PAN = [
    // 本项目自建 / 网盘相关
    'muou', 'mogg', 'wogg', 'mycloud',
    // 豆瓣推荐：配置端已把它拖进「网盘」区，跟随部署库
    'douban',
    // 账号密码登录型资源索引站
    'gying',
    // 上游「盘」类站源
    'woniu', 'libvio', '4kzn', 'guanying', 'jutoushe',
    '123ypzysq', 'miniyingshi', 'resou',
    // 本项目 DYXS2 六站（同属网盘搜索站）；蜡笔 2026-12-13 移除后于 2026-12-28 上游恢复重新加入，闪电仍移除
    'labi', 'duoduo', 'ouge', 'huajuan', 'huban', 'xiaoban',
    // 上游源网盘资源站（Cookie / 账号密码型）；盘链、123臻藏阁、鸭社已于 2026-12-19 移除
    'jying',
    // 配置端把这两个 4K 源拖进「网盘」区（2026-12-06，显示名后缀随之变 [网盘]）
    'yidong_4k', 'pomo_pan',
    // 2026-12-18 从牛二包移植的 4K 网盘聚合源（快映4K、多多4K 已移除）
    'qwmkv', 'pianku', 'jutou',
];

/** Telegram 频道 / 群组 / 视频（归类名为「其他」） */
const TG = ['tgchannel', 'tgsou', 'tgvideo'];

/**
 * 「其他」区的非 TG 站源：配置入口、推送、本地 DB / 本地 JS、我的网盘。
 * 跟随 2026-12-23 陌上尘 /sites/list（听友 FM 已移入「音乐」区）。
 */
const OTHER = ['baseset', 'push', 'dudb', 'localjs', 'mycloud'];

/** 竖屏短剧站：只收专门做短剧的源；红果短剧在上游 runtime 里的 key 就是 hongguo（禁果/黄豆/橙果已归「十八」） */
const SHORT_DRAMA = ['hongguo', 'xingya', 'baoduanju', 'duanjuqimiao', 'manjuhuolong', 'xiaotang'];

/** 媒体服务器（Emby）：添加的服务器都挂在这一个源下，单独成一类 */
const EMBY = ['emby'];

/** 动漫专栏：2027-01-01 用户在配置端把 anich/xifannext/girigiri/ciyuancheng/dmghg 归入「动漫」 */
const ANIME = ['anich', 'xifannext', 'girigiri', 'ciyuancheng', 'dmghg'];

/** 网盘搜索引擎 */
// mipan = 从上游包移植的觅盘（mipan.so 搜索），爱看 ikanbot 属影视直连走默认分组
// wanpan = 万盘，跟随 2026-12-06 部署库归到「搜索」
// gyweb = 观影视界，2026-12-23 配置端拖入「搜索」区
const SEARCH = ['jjsou', 'quanpansou', 'pansou', 'mipan', 'wanpan', 'gyweb'];

// kafei（咖啡）在配置端归到「直播」区，跟随部署库
const LIVE = ['kafei', 'live', 'douyu', 'huya', 'douyinlive', 'BiliLive', 'weishi'];

/** 有声 / 音乐区：2026-12-23 用户在配置端把听友、蜻蜓FM、喜马拉雅归入「音乐」；2026-12-24 新增悦听吧、易听书网；2027-01-01 改名为悦听、易听 */
const MUSIC = ['tingyoufm', 'qingting', 'ximalaya', 'yuetingba', 'yitingshu'];

/**
 * 「十八」分类：整类受配置中心「陌上尘」按钮控制。
 * 隐藏开关打开时，这个分类下的所有站源在配置页与客户端 /config 同步隐藏。
 * 同时导出带 nodejs_ 前缀的 key 集合，供前后端隐藏逻辑复用（单一数据源）。
 */
const EIGHTEEN = [
    'getav', 'manko', 'huangdou', 'chengguo', 'jinguoduanju',
    'xingmengasmr', 'mizhi', 'prshinezenx',
    'binafuren', 'wz91', 'ai91', 'nai11', 'javrate', 'fycr', 'ppp', 'xieyuzhongxin',
];
export const EIGHTEEN_KEYS = new Set(EIGHTEEN.map((k) => 'nodejs_' + k));

const GROUP_MAP = {};
for (const k of PAN) GROUP_MAP[k] = '网盘';
for (const k of TG) GROUP_MAP[k] = '其他';
for (const k of OTHER) GROUP_MAP[k] = '其他';
for (const k of SEARCH) GROUP_MAP[k] = '搜索';
for (const k of LIVE) GROUP_MAP[k] = '直播';
for (const k of SHORT_DRAMA) GROUP_MAP[k] = '短剧';
for (const k of MUSIC) GROUP_MAP[k] = '音乐';
for (const k of EMBY) GROUP_MAP[k] = 'EMBY';
for (const k of ANIME) GROUP_MAP[k] = '动漫';
for (const k of EIGHTEEN) GROUP_MAP[k] = '十八';

/** 裸 key（去掉 nodejs_ 前缀）对应的分类 */
export function groupOf(key) {
    const k = String(key || '').replace(/^nodejs_/, '');
    // Emby 现在是一个源统管所有服务器；将来若按服务器拆源（emby_xxx），也归到 EMBY
    if (/^emby(_|$)/.test(k)) return 'EMBY';
    return GROUP_MAP[k] || '影视';
}

export default SOURCE_GROUPS;
