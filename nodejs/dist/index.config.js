var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.config.js
var index_config_exports = {};
__export(index_config_exports, {
  default: () => index_config_default
});
module.exports = __toCommonJS(index_config_exports);

// src/util/site-seed.js
var DEFAULT_SITE_ORDER = [
  { key: "nodejs_douban" },
  { key: "nodejs_muou" },
  { key: "nodejs_huajuan" },
  { key: "nodejs_xiaoban" },
  { key: "nodejs_huban" },
  { key: "nodejs_duoduo" },
  { key: "nodejs_ouge" },
  { key: "nodejs_wogg" },
  { key: "nodejs_woniu" },
  { key: "nodejs_jying" },
  { key: "nodejs_gying" },
  { key: "nodejs_jutou", customName: "剧透" },
  { key: "nodejs_pianku", customName: "片库" },
  { key: "nodejs_qwmkv", customName: "七味" },
  { key: "nodejs_yidong_4k", customName: "移动" },
  { key: "nodejs_pomo_pan", customName: "原盘" },
  { key: "nodejs_libvio", customName: "立播" },
  { key: "nodejs_resou" },
  { key: "nodejs_123ypzysq" },
  { key: "nodejs_anich", customName: "AniCh", group: "动漫" },
  { key: "nodejs_doubi" },
  { key: "nodejs_guazi" },
  { key: "nodejs_juzhi" },
  { key: "nodejs_jinpai" },
  { key: "nodejs_czzy" },
  { key: "nodejs_jianpian" },
  { key: "nodejs_xifannext", customName: "稀饭", group: "动漫" },
  { key: "nodejs_hongguo" },
  { key: "nodejs_xingya" },
  { key: "nodejs_baoduanju", customName: "好看" },
  { key: "nodejs_hanju" },
  { key: "nodejs_rebo" },
  { key: "nodejs_ikanbot" },
  { key: "nodejs_zhuiju" },
  { key: "nodejs_tiantian_4k", customName: "天天" },
  { key: "nodejs_dbku", customName: "独播" },
  { key: "nodejs_dashixiong", customName: "师兄" },
  { key: "nodejs_fenzhu", customName: "粉猪" },
  { key: "nodejs_mengtaiqi", customName: "太奇" },
  { key: "nodejs_xiaopingguo", customName: "苹果" },
  { key: "nodejs_gulu", customName: "咕噜" },
  { key: "nodejs_yueyue", customName: "悦悦" },
  { key: "nodejs_bobo", customName: "波波" },
  { key: "nodejs_juxiafan", customName: "下饭" },
  { key: "nodejs_fengye4k", customName: "枫叶" },
  { key: "nodejs_hanxiaoquan", customName: "韩圈" },
  { key: "nodejs_girigiri", customName: "爱漫", group: "动漫" },
  { key: "nodejs_ciyuancheng", customName: "次元", group: "动漫" },
  { key: "nodejs_dmghg", customName: "共和", group: "动漫" },
  { key: "nodejs_haopian", customName: "好片" },
  { key: "nodejs_dongpian", customName: "片帝" },
  { key: "nodejs_douyu" },
  { key: "nodejs_huya" },
  { key: "nodejs_jjsou" },
  { key: "nodejs_mipan" },
  { key: "nodejs_wanpan" },
  { key: "nodejs_gyweb", customName: "视界", group: "搜索" },
  { key: "nodejs_quanpansou", customName: "全盘" },
  { key: "nodejs_pansou", customName: "盘搜" },
  { key: "nodejs_tingyoufm", customName: "听友", group: "音乐" },
  { key: "nodejs_tgsou" },
  { key: "nodejs_tgchannel" },
  { key: "nodejs_dudb", customName: "本地DB", group: "其他" },
  { key: "nodejs_localjs", customName: "本地JS", group: "其他" },
  { key: "nodejs_emby_e0c270532f", customName: "步兵营", group: "其他" },
  { key: "nodejs_mycloud", group: "其他" },
  { key: "nodejs_push" },
  { key: "nodejs_baseset", customName: "配置" },
  { key: "nodejs_douyinlive" },
  { key: "nodejs_BiliLive" },
  { key: "nodejs_weishi" },
  { key: "nodejs_kafei" },
  { key: "nodejs_duanjuqimiao", customName: "小猫" },
  { key: "nodejs_manjuhuolong", customName: "小龙" },
  { key: "nodejs_nai11" },
  { key: "nodejs_jinguoduanju", customName: "禁果" },
  { key: "nodejs_huangdou", customName: "黄豆" },
  { key: "nodejs_chengguo", customName: "橙果" },
  { key: "nodejs_mizhi", customName: "蜜汁" },
  { key: "nodejs_prshinezenx", customName: "心动" },
  { key: "nodejs_xingmengasmr", customName: "星梦" },
  { key: "nodejs_manko" },
  { key: "nodejs_getav" },
  { key: "nodejs_wz91" },
  { key: "nodejs_binafuren" },
  { key: "nodejs_ai91" },
  { key: "nodejs_javrate" },
  { key: "nodejs_xiaotang", customName: "小唐", group: "短剧" },
  { key: "nodejs_yitingshu", customName: "易听", group: "音乐" },
  { key: "nodejs_yuetingba", customName: "悦听", group: "音乐" },
  { key: "nodejs_qingting", customName: "蜻蜓FM", group: "音乐" },
  { key: "nodejs_ximalaya", customName: "喜马拉雅", group: "音乐" },
  { key: "nodejs_labi" }
];

// src/util/network.js
var import_os = __toESM(require("os"), 1);
var VIRTUAL_PATTERNS = [
  /virtual/i,
  /vmware/i,
  /virtualbox/i,
  /hyper-?v/i,
  /vethernet/i,
  /docker/i,
  /wsl/i,
  /loopback/i,
  /bluetooth/i,
  /\btap\b/i,
  /\btun\b/i,
  /zerotier/i,
  /tailscale/i,
  /hamachi/i,
  /npcap/i,
  /vboxnet/i,
  /\butun\b/i,
  /ppp/i,
  // 代理/加速类虚拟网卡：这类地址（常见 10.x）不是局域网，电视盒根本连不上
  /karing/i,
  /clash/i,
  /mihomo/i,
  /wireguard/i,
  /openvpn/i,
  /\bvpn\b/i,
  /surge/i,
  /sing-?box/i
];
var PHYSICAL_PATTERNS = [
  /^以太网/i,
  /^本地连接/i,
  /^无线局域网/i,
  /^无线网络/i,
  /^wi-?fi/i,
  /wireless/i,
  /^ethernet/i,
  /^eth\d/i,
  /^wlan\d/i,
  /^en[0-9]$/i,
  /^enp/i
];
var isUsableIPv4 = (info) => {
  if (!info)
    return false;
  if (info.internal)
    return false;
  if (!(info.family === "IPv4" || info.family === 4))
    return false;
  if (typeof info.address !== "string")
    return false;
  if (/^169\.254\./.test(info.address))
    return false;
  return true;
};
var listIPv4 = () => {
  const interfaces = import_os.default.networkInterfaces() || {};
  const result = [];
  for (const [name, infos] of Object.entries(interfaces)) {
    for (const info of infos || []) {
      if (!isUsableIPv4(info))
        continue;
      result.push({
        name,
        address: info.address,
        virtual: VIRTUAL_PATTERNS.some((pattern) => pattern.test(name)),
        physical: PHYSICAL_PATTERNS.some((pattern) => pattern.test(name))
      });
    }
  }
  const score = (item) => item.physical ? 0 : item.virtual ? 2 : 1;
  return result.sort((a, b) => score(a) - score(b));
};
var getIPAddress = function(preferred) {
  const candidates = listIPv4();
  const override = String(preferred || "").trim();
  if (override) {
    const hit = candidates.find((item) => item.address === override);
    return hit ? hit.address : override;
  }
  if (!candidates.length)
    return "127.0.0.1";
  return candidates[0].address;
};

// src/index.config.js
var danmuService = {
  enabled: true,
  // Arcane 播放器的自动弹幕匹配硬编码连 http://127.0.0.1:9321/87654321，
  // 猫源额外监听 9321 接管这条链路（与自带内置弹幕二选一，需先关闭 Arcane 自带服务释放 9321）
  port: 9321,
  host: "",
  token: "87654321",
  otherServer: "https://api.danmu.icu",
  sourceOrder: "douban,360,renren,hanjutv",
  searchCacheMinutes: 3,
  commentCacheMinutes: 3,
  localCacheEnabled: true,
  cacheDir: ""
};
var danmuHost = danmuService.host || getIPAddress();
var danmuPort = Number(danmuService.port) > 0 ? Number(danmuService.port) : 9988;
var index_config_default = {
  ali: {
    token: "",
    token280: "token280"
  },
  quark: {
    cookie: ""
  },
  uc: {
    cookie: "cookie",
    token: "token",
    ut: "ut"
  },
  y115: {
    cookie: ""
  },
  baidu: {
    cookie: ""
  },
  muou: {
    url: ""
  },
  wogg: {
    url: ""
  },
  // 观影：账号密码登录型资源站（其余状态如 cookie/昵称落 DB /gying/ck）
  gying: { username: "", password: "" },
  labi: { url: "" },
  duoduo: { url: "" },
  ouge: { url: "" },
  huajuan: { url: "" },
  huban: { url: "" },
  xiaoban: { url: "" },
  tgsou: {
    tgPic: false,
    count: 0,
    url: "",
    channelUsername: "",
    // 代理：false/留空 = 直连（默认，与原行为一致）；true = 走环境变量 HTTP(S)_PROXY；也可填 'http://127.0.0.1:7890'
    proxy: false
  },
  tgchannel: {
    // 同上：false/留空 = 直连，需要走代理时再打开
    proxy: false
  },
  sites: {
    // 默认顺序与自定义名（新装 / 重置时生效；用户在配置端保存过就以 DB 的 /sites/list 为准）
    list: DEFAULT_SITE_ORDER
  },
  pans: {
    list: []
  },
  danmu: {
    // 默认只有内置源：地址按本机网卡 + 实际端口算，跨设备（电视盒/手机）也能直接用。
    // builtin 标记让运行时知道这条是「自己的服务」，端口被占自动换端口时会跟着改（见 src/danmu/service.js）
    urls: [{ address: `http://${danmuHost}:${danmuPort}`, name: "内置", builtin: true }],
    autoPush: true,
    // 直播源不推弹幕（直播有自己的弹幕通道）
    excludeSites: ["live"],
    service: danmuService
  },
  t4: {
    list: []
  },
  cms: {
    list: []
  },
  color: [
    {
      light: {
        bg: "https://i2.100024.xyz/2024/01/13/pptcej.webp",
        bgMask: "0x50ffffff",
        primary: "0xff446732",
        onPrimary: "0xffffffff",
        primaryContainer: "0xffc5efab",
        onPrimaryContainer: "0xff072100",
        secondary: "0xff55624c",
        onSecondary: "0xffffffff",
        secondaryContainer: "0xffd9e7cb",
        onSecondaryContainer: "0xff131f0d",
        tertiary: "0xff386666",
        onTertiary: "0xffffffff",
        tertiaryContainer: "0xffbbebec",
        onTertiaryContainer: "0xff002020",
        error: "0xffba1a1a",
        onError: "0xffffffff",
        errorContainer: "0xffffdad6",
        onErrorContainer: "0xff410002",
        background: "0xfff8faf0",
        onBackground: "0xff191d16",
        surface: "0xfff8faf0",
        onSurface: "0xff191d16",
        surfaceVariant: "0xffe0e4d6",
        onSurfaceVariant: "0xff191d16",
        inverseSurface: "0xff2e312b",
        inverseOnSurface: "0xfff0f2e7",
        outline: "0xff74796d",
        outlineVariant: "0xffc3c8bb",
        shadow: "0xff000000",
        scrim: "0xff000000",
        inversePrimary: "0xffaad291",
        surfaceTint: "0xff446732"
      },
      dark: {
        bg: "https://i2.100024.xyz/2024/01/13/pptg3z.webp",
        bgMask: "0x50000000",
        primary: "0xffaad291",
        onPrimary: "0xff173807",
        primaryContainer: "0xff2d4f1c",
        onPrimaryContainer: "0xffc5efab",
        secondary: "0xffbdcbb0",
        onSecondary: "0xff283420",
        secondaryContainer: "0xff3e4a35",
        onSecondaryContainer: "0xffd9e7cb",
        tertiary: "0xffa0cfcf",
        onTertiary: "0xff003738",
        tertiaryContainer: "0xff1e4e4e",
        onTertiaryContainer: "0xffbbebec",
        error: "0xffffb4ab",
        onError: "0xff690005",
        errorContainer: "0xff93000a",
        onErrorContainer: "0xffffdad6",
        background: "0xff11140e",
        onBackground: "0xffe1e4d9",
        surface: "0xff11140e",
        onSurface: "0xffe1e4d9",
        surfaceVariant: "0xff43483e",
        onSurfaceVariant: "0xffe1e4d9",
        inverseSurface: "0xffe1e4d9",
        inverseOnSurface: "0xff2e312b",
        outline: "0xff8d9286",
        outlineVariant: "0xff43483e",
        shadow: "0xff000000",
        scrim: "0xff000000",
        inversePrimary: "0xff446732",
        surfaceTint: "0xffaad291"
      }
    },
    {
      light: {
        bg: "https://i2.100024.xyz/2024/01/13/pi2rpw.webp",
        bgMask: "0x50ffffff",
        primary: "0xff666014",
        onPrimary: "0xffffffff",
        primaryContainer: "0xffeee58c",
        onPrimaryContainer: "0xff1f1c00",
        secondary: "0xff625f42",
        onSecondary: "0xffffffff",
        secondaryContainer: "0xffe9e4be",
        onSecondaryContainer: "0xff1e1c05",
        tertiary: "0xff3f6654",
        onTertiary: "0xffffffff",
        tertiaryContainer: "0xffc1ecd5",
        onTertiaryContainer: "0xff002114",
        error: "0xffba1a1a",
        onError: "0xffffffff",
        errorContainer: "0xffffdad6",
        onErrorContainer: "0xff410002",
        background: "0xfffef9eb",
        onBackground: "0xff1d1c14",
        surface: "0xfffef9eb",
        onSurface: "0xff1d1c14",
        surfaceVariant: "0xffe7e3d0",
        onSurfaceVariant: "0xff1d1c14",
        inverseSurface: "0xff323128",
        inverseOnSurface: "0xfff5f1e3",
        outline: "0xff7a7768",
        outlineVariant: "0xffcbc7b5",
        shadow: "0xff000000",
        scrim: "0xff000000",
        inversePrimary: "0xffd1c973",
        surfaceTint: "0xff666014"
      },
      dark: {
        bg: "https://i2.100024.xyz/2024/01/13/pi2reo.webp",
        bgMask: "0x50000000",
        primary: "0xffd1c973",
        onPrimary: "0xff353100",
        primaryContainer: "0xff4d4800",
        onPrimaryContainer: "0xffeee58c",
        secondary: "0xffcdc8a3",
        onSecondary: "0xff333117",
        secondaryContainer: "0xff4a482c",
        onSecondaryContainer: "0xffe9e4be",
        tertiary: "0xffa6d0b9",
        onTertiary: "0xff0e3727",
        tertiaryContainer: "0xff274e3d",
        onTertiaryContainer: "0xffc1ecd5",
        error: "0xffffb4ab",
        onError: "0xff690005",
        errorContainer: "0xff93000a",
        onErrorContainer: "0xffffdad6",
        background: "0xff14140c",
        onBackground: "0xffe7e2d5",
        surface: "0xff14140c",
        onSurface: "0xffe7e2d5",
        surfaceVariant: "0xff49473a",
        onSurfaceVariant: "0xffe7e2d5",
        inverseSurface: "0xffe7e2d5",
        inverseOnSurface: "0xff323128",
        outline: "0xff949181",
        outlineVariant: "0xff49473a",
        shadow: "0xff000000",
        scrim: "0xff000000",
        inversePrimary: "0xff666014",
        surfaceTint: "0xffd1c973"
      }
    },
    {
      light: {
        bg: "https://i2.100024.xyz/2024/01/13/qrnuwt.webp",
        bgMask: "0x50ffffff",
        primary: "0xFF2B6C00",
        onPrimary: "0xFFFFFFFF",
        primaryContainer: "0xFFA6F779",
        onPrimaryContainer: "0xFF082100",
        secondary: "0xFF55624C",
        onSecondary: "0xFFFFFFFF",
        secondaryContainer: "0xFFD9E7CA",
        onSecondaryContainer: "0xFF131F0D",
        tertiary: "0xFF386666",
        onTertiary: "0xFFFFFFFF",
        tertiaryContainer: "0xFFBBEBEB",
        onTertiaryContainer: "0xFF002020",
        error: "0xFFBA1A1A",
        onError: "0xFFFFFFFF",
        errorContainer: "0xFFFFDAD6",
        onErrorContainer: "0xFF410002",
        background: "0xFFFDFDF5",
        onBackground: "0xFF1A1C18",
        surface: "0xFFFDFDF5",
        onSurface: "0xFF1A1C18",
        surfaceVariant: "0xFFE0E4D6",
        onSurfaceVariant: "0xFF1A1C18",
        inverseSurface: "0xFF2F312C",
        onInverseSurface: "0xFFF1F1EA",
        outline: "0xFF74796D",
        outlineVariant: "0xFFC3C8BB",
        shadow: "0xFF000000",
        scrim: "0xFF000000",
        inversePrimary: "0xFF8CDA60",
        surfaceTint: "0xFF2B6C00"
      },
      dark: {
        bg: "https://i2.100024.xyz/2024/01/13/qrc37o.webp",
        bgMask: "0x50000000",
        primary: "0xFF8CDA60",
        onPrimary: "0xFF133800",
        primaryContainer: "0xFF1F5100",
        onPrimaryContainer: "0xFFA6F779",
        secondary: "0xFFBDCBAF",
        onSecondary: "0xFF283420",
        secondaryContainer: "0xFF3E4A35",
        onSecondaryContainer: "0xFFD9E7CA",
        tertiary: "0xFFA0CFCF",
        onTertiary: "0xFF003737",
        tertiaryContainer: "0xFF1E4E4E",
        onTertiaryContainer: "0xFFBBEBEB",
        error: "0xFFFFB4AB",
        errorContainer: "0xFF93000A",
        onError: "0xFF690005",
        onErrorContainer: "0xFFFFDAD6",
        background: "0xFF1A1C18",
        onBackground: "0xFFE3E3DC",
        outline: "0xFF8D9286",
        onInverseSurface: "0xFF1A1C18",
        inverseSurface: "0xFFE3E3DC",
        inversePrimary: "0xFF2B6C00",
        shadow: "0xFF000000",
        surfaceTint: "0xFF8CDA60",
        outlineVariant: "0xFF43483E",
        scrim: "0xFF000000",
        surface: "0xFF1A1C18",
        onSurface: "0xFFC7C7C0",
        surfaceVariant: "0xFF43483E",
        onSurfaceVariant: "0xFFC7C7C0"
      }
    }
  ]
};
