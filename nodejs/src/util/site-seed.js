/**
 * 站源默认顺序、自定义名与分类
 *
 * 作用：新装 / 重置配置时，/sites/list 为空就按这个顺序生成，
 *       并把 customName / group 一并作为初始值。
 * 用户之后在配置端拖拽、改名、启停，会写进 DB 的 /sites/list，优先级高于这里。
 * 新增站源时不需要改这个文件——router 会把没列到的源追加到末尾。
 *
 * 2026-12-11：从「陌上尘」部署库实际生效的 /sites/list 反向同步，共 75 条。
 * 2026-12-17：再次从用户在「陌上尘」包里实际改好的 /sites/list 反向同步，共 80 条
 *             （含顺序重排、改名/改分类，删除两个 emby、新增 localjs）。
 * 2026-12-18：再次从「陌上尘」运行库 /sites/list 反向同步，共 79 条
 *             （含删除七五/多多影视/Pomo/CLOUDSEEK/MiNO/文采，新增懂片帝、视界、七味/片库/剧透4K）。
 * 2026-12-23（二）：再次从「陌上尘」运行库 /sites/list 反向同步，共 91 条
 *             （含 dmghg 改名「共和」、dongpian 改名「片帝」、听友/蜻蜓FM/喜马拉雅 归「音乐」、
 *              小唐 归「短剧」、localjs 与 步兵营 顺序对调，新增蜻蜓FM/喜马拉雅/小唐）。
 * 2026-12-24：追加悦听吧、易听书网（均归「音乐」），共 93 条。
 * 2026-12-28：恢复蜡笔 nodejs_labi（2026-12-13 上游挂掉时移除，现上游已恢复），共 94 条。
 * 2027-01-01：再次从「陌上尘」运行库 /sites/list 反向同步
 *             （anich 改名「AniCh」、xifannext 改名「稀饭」、悦听吧→悦听、易听书网→易听；
 *              anich/xifannext/girigiri/ciyuancheng/dmghg 归「动漫」；音乐区顺序调整为 易听/悦听/蜻蜓FM/喜马拉雅）。
 * 同步范围：顺序 + customName + group。
 * enable（启停）不写进种子：空库时种子会被当成已保存列表参与启用过滤，带 enable 会导致 /config 下发 0 个源；
 *       用户当前的启停状态已在 DB 的 /sites/list 里，运行时优先，不受影响。
 * name（如「豆瓣 [网盘]」）是运行时按 group + customName 重拼的显示名，不写进种子。
 */
export const DEFAULT_SITE_ORDER = [
    {key: 'nodejs_douban'},
    {key: 'nodejs_muou'},
    {key: 'nodejs_huajuan'},
    {key: 'nodejs_xiaoban'},
    {key: 'nodejs_huban'},
    {key: 'nodejs_duoduo'},
    {key: 'nodejs_ouge'},
    {key: 'nodejs_wogg'},
    {key: 'nodejs_woniu'},
    {key: 'nodejs_jying'},
    {key: 'nodejs_gying'},
    {key: 'nodejs_jutou', customName: '剧透'},
    {key: 'nodejs_pianku', customName: '片库'},
    {key: 'nodejs_qwmkv', customName: '七味'},
    {key: 'nodejs_yidong_4k', customName: '移动'},
    {key: 'nodejs_pomo_pan', customName: '原盘'},
    {key: 'nodejs_libvio', customName: '立播'},
    {key: 'nodejs_resou'},
    {key: 'nodejs_123ypzysq'},
    {key: 'nodejs_anich', customName: 'AniCh', group: '动漫'},
    {key: 'nodejs_doubi'},
    {key: 'nodejs_guazi'},
    {key: 'nodejs_juzhi'},
    {key: 'nodejs_jinpai'},
    {key: 'nodejs_czzy'},
    {key: 'nodejs_jianpian'},
    {key: 'nodejs_xifannext', customName: '稀饭', group: '动漫'},
    {key: 'nodejs_hongguo'},
    {key: 'nodejs_xingya'},
    {key: 'nodejs_baoduanju', customName: '好看'},
    {key: 'nodejs_hanju'},
    {key: 'nodejs_rebo'},
    {key: 'nodejs_ikanbot'},
    {key: 'nodejs_zhuiju'},
    {key: 'nodejs_tiantian_4k', customName: '天天'},
    {key: 'nodejs_dbku', customName: '独播'},
    {key: 'nodejs_dashixiong', customName: '师兄'},
    {key: 'nodejs_fenzhu', customName: '粉猪'},
    {key: 'nodejs_mengtaiqi', customName: '太奇'},
    {key: 'nodejs_xiaopingguo', customName: '苹果'},
    {key: 'nodejs_gulu', customName: '咕噜'},
    {key: 'nodejs_yueyue', customName: '悦悦'},
    {key: 'nodejs_bobo', customName: '波波'},
    {key: 'nodejs_juxiafan', customName: '下饭'},
    {key: 'nodejs_fengye4k', customName: '枫叶'},
    {key: 'nodejs_hanxiaoquan', customName: '韩圈'},
    {key: 'nodejs_girigiri', customName: '爱漫', group: '动漫'},
    {key: 'nodejs_ciyuancheng', customName: '次元', group: '动漫'},
    {key: 'nodejs_dmghg', customName: '共和', group: '动漫'},
    {key: 'nodejs_haopian', customName: '好片'},
    {key: 'nodejs_dongpian', customName: '片帝'},
    {key: 'nodejs_douyu'},
    {key: 'nodejs_huya'},
    {key: 'nodejs_jjsou'},
    {key: 'nodejs_mipan'},
    {key: 'nodejs_wanpan'},
    {key: 'nodejs_gyweb', customName: '视界', group: '搜索'},
    {key: 'nodejs_quanpansou', customName: '全盘'},
    {key: 'nodejs_pansou', customName: '盘搜'},
    {key: 'nodejs_tingyoufm', customName: '听友', group: '音乐'},
    {key: 'nodejs_tgsou'},
    {key: 'nodejs_tgchannel'},
    {key: 'nodejs_dudb', customName: '本地DB', group: '其他'},
    {key: 'nodejs_localjs', customName: '本地JS', group: '其他'},
    {key: 'nodejs_emby_e0c270532f', customName: '步兵营', group: '其他'},
    {key: 'nodejs_mycloud', group: '其他'},
    {key: 'nodejs_push'},
    {key: 'nodejs_baseset', customName: '配置'},
    {key: 'nodejs_douyinlive'},
    {key: 'nodejs_BiliLive'},
    {key: 'nodejs_weishi'},
    {key: 'nodejs_kafei'},
    {key: 'nodejs_duanjuqimiao', customName: '小猫'},
    {key: 'nodejs_manjuhuolong', customName: '小龙'},
    {key: 'nodejs_nai11'},
    {key: 'nodejs_jinguoduanju', customName: '禁果'},
    {key: 'nodejs_huangdou', customName: '黄豆'},
    {key: 'nodejs_chengguo', customName: '橙果'},
    {key: 'nodejs_mizhi', customName: '蜜汁'},
    {key: 'nodejs_prshinezenx', customName: '心动'},
    {key: 'nodejs_xingmengasmr', customName: '星梦'},
    {key: 'nodejs_manko'},
    {key: 'nodejs_getav'},
    {key: 'nodejs_wz91'},
    {key: 'nodejs_binafuren'},
    {key: 'nodejs_ai91'},
    {key: 'nodejs_javrate'},
    {key: 'nodejs_xiaotang', customName: '小唐', group: '短剧'},
    {key: 'nodejs_yitingshu', customName: '易听', group: '音乐'},
    {key: 'nodejs_yuetingba', customName: '悦听', group: '音乐'},
    {key: 'nodejs_qingting', customName: '蜻蜓FM', group: '音乐'},
    {key: 'nodejs_ximalaya', customName: '喜马拉雅', group: '音乐'},
    {key: 'nodejs_labi'},
];
