"use strict";
/**
 * 短剧|小猫（duanjuqimiao）— 从牛二包 App 私有协议源移植，2026-12-08 实测上游有效
 *
 * 上游是「点众/七猫」系短剧 App（application-id=com.duoduo.read）的私有接口：
 *   1) GET https://neptune.qmplaylet.com/playlet-domain-android.json
 *      域名下发：data.bc = 列表/分类锚点，data.ks = 播放/详情锚点
 *   2) GET {bc}/api/v1/playlet/index?<带签名的参数>        首页分类 + 分类列表
 *   3) GET {bc}/api/v1/playlet/search?<带签名的参数>       搜索
 *   4) GET {ks}/player/api/v1/playlet/info?playlet_id=<id> 详情 + 全集直链（m3u8）
 *
 * 签名：所有参数按键名字典序拼成 `k=v` 串（不编码），末尾接固定 app key 再 md5。
 * 请求头里还带 qm-params（设备串：JSON → base64 → 字符表替换），sign 覆盖整串模板。
 * 无登录、无会员，直链为 cdn-vod-playlet.wtzw.com 的 m3u8，可直接播放（m3u8 需带 Referer）。
 */

const crypto = require("node:crypto");
const https = require("node:https");

const HOST = "https://neptune.qmplaylet.com";
const APP_KEY = "d3dGiJc651gSQ8w1";
const SITE_FALLBACK = "https://api-store.qmplaylet.com";
const PLAY_FALLBACK = "https://api-read.qmplaylet.com";
const UA_APP = "webviewversion/0";
const UA_PLAY =
  "Dalvik/2.1.0 (Linux; U; Android 11; M2012K10C Build/RP1A.200720.011)";
const REFERER_PLAY = "https://www.wtzw.com/";
const PER_PAGE = 96;
const DM_TTL = 6 * 60 * 60 * 1000;

/* ---------------- 设备身份（进程内稳定，不落盘、不外泄） ---------------- */

const rand = (n) =>
  crypto
    .randomBytes(Math.ceil(n / 2))
    .toString("hex")
    .slice(0, n);

const stamp = String(Date.now());
const DEVICE = {
  uuid: `00000000-${rand(4)}-${rand(4)}-${rand(4)}-${rand(12)}`,
  deviceId: `20${stamp.slice(-12)}${rand(40)}`,
  clientId: rand(16),
  sourceUid: rand(16),
  model: "M2012K10C",
  brand: "Redmi",
  sysVer: "11",
};

/* ---------------- 签名与请求头 ---------------- */

const md5 = (s) => crypto.createHash("md5").update(s, "utf8").digest("hex");

/** 参数字典序拼串 + 固定 app key → md5 */
const signOf = (params) =>
  md5(
    Object.keys(params)
      .sort()
      .map((k) => `${k}=${params[k] ?? ""}`)
      .join("") + APP_KEY,
  );

/** 给参数加上 sign 字段（不改原对象） */
const signParams = (params) => {
  const t = { ...params };
  t.sign = signOf(t);
  return t;
};

const B64_MAP = {
  n: ["M", "U", "l", "E", "r", "Y", "W", "b", "d", "J"],
  o: "9saI0oy_HGitgNA8Fk3hfRqC4p",
  c: "mBOuc6Kx5T-2zSZ1VvjQ7DwnLe",
};

/** 设备串：JSON → base64 → 按字符表替换（与上游一致） */
const qmParams = () => {
  const raw = {
    static_score: "0.8",
    uuid: DEVICE.uuid,
    "device-id": DEVICE.deviceId,
    mac: "",
    sourceuid: DEVICE.sourceUid,
    "refresh-type": "0",
    model: DEVICE.model,
    "wlb-imei": "",
    "client-id": DEVICE.clientId,
    brand: DEVICE.brand,
    oaid: "",
    "oaid-no-cache": "",
    "sys-ver": DEVICE.sysVer,
    "trusted-id": "",
    "phone-level": "H",
    imei: "",
    "wlb-uid": DEVICE.clientId,
    "session-id": String(Date.now()),
  };
  const b64 = Buffer.from(JSON.stringify(raw), "utf8").toString("base64");
  let out = "";
  for (const ch of b64) {
    const c = ch.charCodeAt(0);
    if (c === 43) out += "P";
    else if (c === 47) out += "X";
    else if (c >= 48 && c <= 57) out += B64_MAP.n[c - 48];
    else if (c >= 65 && c <= 90) out += B64_MAP.o[c - 65];
    else if (c >= 97 && c <= 122) out += B64_MAP.c[c - 97];
    else out += ch;
  }
  return out;
};

const qs = (params) => new URLSearchParams(params).toString();

/** 上游 header 模板：qm-params 串进模板，sign = md5(模板 + app key) */
const appHeaders = () => {
  const qm = qmParams();
  const base =
    "AUTHORIZATION=" +
    "app-version=10001" +
    "application-id=com.duoduo.read" +
    "channel=va-vivo_lf" +
    "is-white=" +
    "net-env=1" +
    "platform=android" +
    `qm-params=${qm}` +
    "reg=";
  return {
    authorization: "",
    reg: "",
    "is-white": "",
    "user-agent": UA_APP,
    "net-env": "1",
    channel: "va-vivo_lf",
    platform: "android",
    "application-id": "com.duoduo.read",
    "app-version": "10001",
    "qm-params": qm,
    "no-permiss": "3",
    sign: md5(base + APP_KEY),
  };
};

/* ---------------- 网络层 ---------------- */

const get = (url, headers, timeout = 15000) =>
  new Promise((resolve, reject) => {
    const req = https.request(
      new URL(url),
      { method: "GET", headers, timeout },
      (res) => {
        const chunks = [];
        res.on("data", (d) => chunks.push(d));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });

const getJson = async (url, headers) => {
  const r = await get(url, headers || appHeaders());
  if (r.status !== 200)
    throw new Error(`${new URL(url).pathname} -> HTTP ${r.status}`);
  return JSON.parse(r.body);
};

/* ---------------- 域名下发（6 小时缓存） ---------------- */

let dm = { siteUrl: "", playUrl: "", at: 0 };

const ensureDomain = async () => {
  if (dm.siteUrl && dm.playUrl && Date.now() - dm.at < DM_TTL) return dm;
  const j = await getJson(`${HOST}/playlet-domain-android.json`);
  const siteUrl = j?.data?.bc || SITE_FALLBACK;
  const playUrl = j?.data?.ks || PLAY_FALLBACK;
  dm = { siteUrl, playUrl, at: Date.now() };
  return dm;
};

/* ---------------- 数据整形 ---------------- */

const pageOf = (body) => {
  const n = Number(body?.page ?? body?.pg ?? 1);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
};

const stripHtml = (s) => String(s || "").replace(/<[^>]*>/g, "").trim();

const mapItem = (it) => ({
  vod_id: String(it.playlet_id ?? it.id ?? ""),
  vod_name: stripHtml(it.title ?? it.name ?? ""),
  vod_pic: it.image_link ?? it.pic ?? "",
  vod_remarks: it.total_episode_num ? `${it.total_episode_num}集` : "",
  vod_tag: it.tags ?? "",
  type_name: it.tags ?? "",
});

/* ---------------- 站点逻辑 ---------------- */

/** 首页：全部短剧分类标签 */
const home = async () => {
  await ensureDomain();
  const q = signParams({ tag_id: "0", playlet_privacy: "1", operation: "1" });
  const j = await getJson(`${dm.siteUrl}/api/v1/playlet/index?${qs(q)}`);
  const cls = (j?.data?.tag_items || [])
    .map((t) => ({
      type_id: String(t.tag_id ?? ""),
      type_name: stripHtml(t.tag_name ?? ""),
    }))
    .filter((t) => t.type_id && t.type_name);
  return { class: cls, filters: {}, list: [] };
};

/** 分类：tag_id 即分类 id，翻页沿用上游的 next_id 参数 */
const category = async (body) => {
  await ensureDomain();
  const b = body || {};
  const id = String(b.cateId ?? b.id ?? b.tid ?? "0");
  const page = pageOf(b);
  const q = signParams({
    tag_id: id,
    playlet_privacy: "1",
    operation: "1",
    next_id: String(page),
  });
  const j = await getJson(`${dm.siteUrl}/api/v1/playlet/index?${qs(q)}`);
  const list = (j?.data?.list || []).map(mapItem).filter((x) => x.vod_id);
  return {
    page,
    pagecount: Number.MAX_SAFE_INTEGER,
    limit: PER_PAGE,
    total: Number.MAX_SAFE_INTEGER,
    list,
  };
};

/** 详情：逐集拿播放直链，塞进 vod_play_url */
const detail = async (body) => {
  await ensureDomain();
  const b = body || {};
  const ids = Array.isArray(b.id) ? b.id : [b.id ?? b.vod_id];
  const out = [];
  for (const id of ids.filter(Boolean)) {
    const pid = String(id).replace(/^\$/, "");
    if (!pid) continue;
    const q = signParams({ playlet_id: pid });
    const j = await getJson(
      `${dm.playUrl}/player/api/v1/playlet/info?${qs(q)}`,
    );
    const d = j?.data || {};
    const eps = [];
    for (const ep of d.play_list || []) {
      if (!ep?.video_url) continue;
      eps.push(`${ep.sort ?? eps.length + 1}$${ep.video_url}`);
    }
    out.push({
      vod_id: pid,
      vod_name: stripHtml(d.title) || pid,
      vod_pic: d.image_link || "",
      vod_content: stripHtml(d.intro),
      vod_remarks: eps.length ? `${eps.length}集` : "",
      vod_play_from: "小猫",
      vod_play_url: eps.join("#"),
      vod_director: "",
      vod_actor: "",
    });
  }
  return out;
};

/** 播放：直链已在详情里，这里原样交回给客户端 */
const play = async (body) => {
  const url = String(body?.id ?? body?.url ?? "").trim();
  if (!/^https?:\/\//i.test(url))
    throw new Error("小猫短剧：播放需要详情返回的直链");
  return {
    parse: 0,
    url,
    header: {
      "User-Agent": UA_PLAY,
      Referer: REFERER_PLAY,
    },
  };
};

/** 搜索：命中则返回精简列表（信息量有限，不解析成详情） */
const search = async (body) => {
  await ensureDomain();
  const b = body || {};
  const wd = String(b.wd ?? b.keyword ?? b.key ?? "").trim();
  const page = pageOf(b);
  const empty = { page, pagecount: 1, limit: PER_PAGE, total: 0, list: [] };
  if (!wd) return empty;
  const q = signParams({
    extend: "",
    page: String(page),
    wd,
    read_preference: "0",
    track_id: `${DEVICE.clientId}${Date.now()}`,
  });
  const j = await getJson(`${dm.siteUrl}/api/v1/playlet/search?${qs(q)}`);
  const list = (j?.data?.list || [])
    .map((it) => ({
      vod_id: String(it.id ?? ""),
      vod_name: stripHtml(it.title ?? ""),
      vod_pic: it.image_link ?? "",
      vod_remarks: it.total_num ? `${it.total_num}集` : "",
    }))
    .filter((x) => x.vod_id);
  return { ...empty, list };
};

const meta = {
  key: "duanjuqimiao",
  name: "短剧|小猫",
  type: 3,
  searchable: 1,
  quickSearch: 1,
  filterable: 1,
};

module.exports = {
  meta,
  hosts: [HOST],
  api: async (fastify) => {
    // 客户端把 5xx 渲染成「加载失败」，所以每个路由兜异常，失败时返回结构完整的空结果。
    const guard = (tag, fallback, fn) => async (req, res) => {
      try {
        return await fn(req, res);
      } catch (e) {
        try {
          console.error(
            `[duanjuqimiao] ${tag} 失败: ${e && e.message ? e.message : e}`,
          );
        } catch {
          /* 忽略 */
        }
        return typeof fallback === "function" ? fallback(req) : fallback;
      }
    };
    fastify.post("/init", async () => {
      await ensureDomain();
      return {};
    });
    fastify.post(
      "/home",
      guard("home", () => ({ class: [], filters: {}, list: [] }), () => home()),
    );
    fastify.post(
      "/category",
      guard(
        "category",
        (req) => ({
          page: pageOf(req?.body),
          pagecount: 1,
          limit: PER_PAGE,
          total: 0,
          list: [],
        }),
        (req) => category(req.body),
      ),
    );
    fastify.post(
      "/search",
      guard(
        "search",
        () => ({ page: 1, pagecount: 1, limit: PER_PAGE, total: 0, list: [] }),
        (req) => search(req.body),
      ),
    );
    fastify.post(
      "/detail",
      guard("detail", [], (req) => detail(req.body)),
    );
    fastify.post(
      "/play",
      guard("play", () => ({ parse: 0, url: "", header: {} }), (req) =>
        play(req.body),
      ),
    );
  },
};