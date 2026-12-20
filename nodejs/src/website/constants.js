/**
 * 配置中心前端共享常量。
 *
 * 这里只放纯数据/纯函数，不含 JSX，便于 App.jsx 按域继续拆分时直接复用。
 */

/** 盘搜可选频道 / 插件 / 网盘类型（配置端可勾选） */
export const PANSOU_CHANNELS = "tgsearchers7,Aliyun_4K_Movies,yunpanx,yp123pan,yunpanxunlei,tianyifc,peccxinpd,gotopan,PanjClub,baicaoZY,MCPH02,MCPH03,bdwpzhpd,Q66Share,ucwpzy,shareAliyun,Quark_Movies,XiangxiuNBB,ucquark,xx123pan,yingshifenxiang123,zyfb123,Lsp115,taoxgzy,Channel_Shares_115,vip115hot,wp123zy,yunpan139,yunpan189,yunpanuc,yydf_hzl,leoziyuan,yoyokuakeduanju,TG654TG,QukanMovie,yeqingjie_GJG666,movielover8888_film3,Baidu_netdisk,D_wusun,FLMdongtianfudi,KaiPanshare,rjyxfx,PikPak_Share_Channel,newproductsourcing,QuarkFree,yunpanNB,kkdj001,xxzlzn,pxyunpanxunlei,jxwpzy,kuakedongman,xiangnikanj,solidsexydoll,guoman4K,zdqxm,kduanju,cilidianying,CBduanju,SharePanFilms,dzsgx,BooksRealm,douerpan,Netdisk_Movies,yunpanquark,ciliziyuanku,jzmm_123pan,wpan8,mqte5,regengguangya,regeng115,regeng123,yy80986098,pan_guangya,guangyapan_episode,guangya_hdhive,guangyapindao,quark_res,domgmingapk,dianying4k,tgbokee,ucshare,gokuapan,WFYSFX03,gimy100,gimy115iso,fcij5,xvth5,xuexiziliaobaibaoku,phzvip,jdbigdiscount,youxigs,zhoulanziyuan,seedhub_pro,jnjy_5,xxziliao,wpzyk,ruanjianfenxiang77,jpnd5,XunLeiPinDao,a123fxme,WPpindao,kuyupan,djya5,zh_vip,gdsharing,guangyaya2026,alyp_17362,baidyunpan,yunpans,rbzhwpzy,Panzi88com".split(',');
export const PANSOU_PLUGINS = "diduan,jutoushe,labi,libvio,lou1,susu,wanou,zhizhen,aipan,clxiong,djgou,duoduo,dyyj,dyyjpro,haitunsou,hdmoli,huban,jsnoteclub,lingjisp,meitizy,miosou,muou,nsgame,ouge,quarkres,quarktv,shandian,ting77,xiaokupan,yunsou,5266ys,btbtlb,cldi,clmao,cyg,duanjuw,dy4k,dygang,feikuai,gaoqing888,gying,hunhepan,ikantv,kkv,leso,melost,nyaa,panlian,pansearch,qqpd,quark4k,quarksoo,sousou,thepiratebay,weibo,xb6v,xiaoyu,xiaozhang,yingso,yulinshufa,yunso,zlxapp,zxzj,rrbt,u3c3".split(',');
export const PANSOU_CLOUD_TYPES = "quark,uc,aliyun,baidu,xunlei,tianyi,mobile,123,115,pikpak,magnet,ed2k".split(',');
export const psoOpts = (arr) => arr.map(x => ({label: x, value: x}));

/** 需要登录才有内容的站源 / 网盘站 / TG 系入口 */
export const LOGIN_SITE_KEYS = ['gying'];
export const PAN_SITE_KEYS = ['jying'];
export const PAN_LOGIN_KEYS = [];
export const LOGIN_TAG_KEYS = [...LOGIN_SITE_KEYS, ...PAN_LOGIN_KEYS];
export const TG_SITE_KEYS = ['tgchannel', 'tgsou', 'pansou'];

/** 「+ 添加」菜单项：CMS/T4/Emby 写采集站与服务器配置，其余走自定义源 */
export const ADD_KINDS = [
  {key: 'cms',          label: 'CMS',        icon: 'cms', desc: '苹果CMS 采集接口'},
  {key: 't4',           label: 'T4',         icon: 't4', desc: 'T4 采集接口'},
  {key: 'emby',         label: 'Emby',       icon: 'emby', desc: 'Emby 媒体服务器'},
  {key: 'alist',        label: 'Alist',      icon: 'alist', desc: 'Alist v3 网盘'},
  {key: 'js-local',     label: '本地JS',      icon: 'js-local', desc: '上传/粘贴 JS，保存到本地目录即可播放'},
  {key: 'js-external',  label: '外部JS',      icon: 'js-external', desc: '从 URL 导入 JS 并保存为本地站源'},
];

/** 「外部猫源」已从添加菜单下线，但历史条目的类型仍在库里，列表展示沿用旧名 */
export const KIND_LABELS = {...Object.fromEntries(ADD_KINDS.map(x => [x.key, x.label])), 'cat-external': '外部猫源'};
