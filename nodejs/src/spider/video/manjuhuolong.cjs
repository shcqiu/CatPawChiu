"use strict";
/**
 * 漫剧|小龙（manjuhuolong）— 从牛二包 App 私有协议源移植，2026-12-08
 *
 * 上游是「漫剧」系 App（application-id=com.duoduo.read 家族）的私有接口：
 *   1) POST {RELAY}/sign/v1/huolong/{action}  取「信封」（真正要发的请求），
 *      请求头带 X-Huolong-Client/Time/Nonce/Sign；
 *   2) 按信封请求站点，response 再用 {RELAY}/decode/v1/huolong 解包成明文 JSON。
 *
 * 端点：/home 分类、/category 分类列表、/search 搜索、/detail 详情+剧集、
 *       /play 播放直链（m3u8，含画质回退 fhd→shd→hd→sd）。
 * 无登录、无会员。
 */

const {
  PER_PAGE,
  MAX_PAGE,
  w2,
  ua,
  et,
  _i,
  Ga,
  buildVod,
  buildPage,
  buildTypes,
  wrapList,
  playResult,
  qualityList,
  qualityUrls,
} = require("./manju-kit.cjs");

const t = w2({}, "huolong");
const contexts = new Map();

const TYPES = [
  ["manju", "漫剧"],
  ["rank_hot_play_comics", "漫剧热播"],
  ["rank_hot_play_drama", "短剧热播"],
  ["rank_hot_search", "热搜漫剧"],
];

const UA_PLAY =
  "Mozilla/5.0 (Linux; Android 12; Redmi K30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const REFERER_PLAY = "https://m.manju.v.qq.com/";

/* ---------------- 小工具 ---------------- */

function trimOf(e) {
  return _i(e).trim();
}

function decodeId(e) {
  const s = trimOf(e);
  if (!s) return {};
  try {
    return s.startsWith("{") ? JSON.parse(s) : JSON.parse(Buffer.from(s, "base64").toString("utf8"));
  } catch {
    return {};
  }
}

function contextOf(key, page) {
  if (page <= 1) {
    contexts.delete(`${key}|2`);
    return {};
  }
  return contexts.get(`${key}|${page}`) || {};
}

function saveContext(key, page, ctx) {
  if (ctx && Object.keys(ctx).length) contexts.set(`${key}|${page + 1}`, ctx);
}

function mergeMissing(target, source) {
  for (const k of ["cid", "vid", "title", "pic", "remark", "content", "tags", "episode"])
    if (!et(target, k) && et(source, k)) target[k] = source[k];
}

function itemOf(e) {
  return (Array.isArray(e) ? e : [])
    .map((it) => {
      const name = et(it, "title");
      if (!name) return null;
      return {
        vod_id: JSON.stringify(it),
        vod_name: name,
        vod_pic: et(it, "pic"),
        vod_remarks: et(it, "tags", "remark", "episode"),
      };
    })
    .filter(Boolean);
}

/* ---------------- 分类 / 搜索 ---------------- */

async function categoryInner(body = {}) {
  const tid = _i(body.id || body.tid, "manju");
  const page = Ga(body.page || body.pg, 1);
  const filters = {};
  for (const [k, v] of Object.entries(body.extend || body.filters || {}))
    if (v !== "" && v != null) filters[k] = v;
  const key = `category|${tid}|${JSON.stringify(filters)}`;
  const resp = await ua(t, "category", {
    category: tid,
    page,
    filters,
    page_context: contextOf(key, page),
  });
  saveContext(key, page, resp?.page_context);
  const list = itemOf(resp?.items);
  return buildPage({
    page,
    pagecount: MAX_PAGE,
    limit: Math.max(1, list.length),
    total: MAX_PAGE,
    list,
  });
}

async function home() {
  return buildTypes(TYPES.map(([type_id, type_name]) => ({ type_id, type_name })));
}

async function homeVideo() {
  return categoryInner({ id: "manju", page: 1 });
}

async function category(req) {
  return categoryInner(req.body || {});
}

async function search(req) {
  const body = req.body || {};
  const keyword = trimOf(body.wd || body.key);
  const page = Ga(body.page || body.pg, 1);
  if (!keyword)
    return buildPage({ page, pagecount: 1, limit: PER_PAGE, total: 0, list: [] });
  const key = `search|${keyword}`;
  const resp = await ua(t, "search", {
    keyword,
    page,
    page_context: contextOf(key, page),
  });
  saveContext(key, page, resp?.page_context);
  const list = itemOf(resp?.items);
  return buildPage({
    page,
    pagecount: MAX_PAGE,
    limit: Math.max(1, list.length),
    total: MAX_PAGE,
    list,
  });
}

/* ---------------- 详情 ---------------- */

async function detailOne(id) {
  const head = decodeId(id);
  let cid = et(head, "cid");
  let vid = et(head, "vid");
  const items = [];
  let ctx = {};
  for (let page = 1; page <= 12; page++) {
    const resp = await ua(t, "detail", { cid, vid, page, page_context: ctx });
    const list = Array.isArray(resp?.items) ? resp.items : [];
    if (!list.length) break;
    for (const it of list) {
      items.push(it);
      if (!cid) cid = et(it, "cid");
      if (!vid) vid = et(it, "vid");
      mergeMissing(head, it);
    }
    ctx = resp?.page_context || {};
    if (!ctx || !Object.keys(ctx).length) break;
  }

  const seen = new Set();
  const episodes = [];
  for (const it of items) {
    const v = et(it, "vid");
    if (!v || seen.has(v)) continue;
    seen.add(v);
    if (!et(it, "cid") && cid) it.cid = cid;
    episodes.push(
      `第${episodes.length + 1}集$$${Buffer.from(JSON.stringify(it), "utf8").toString("base64")}`,
    );
  }

  const vod = buildVod({
    id: _i(id),
    name: et(head, "title"),
    pic: et(head, "pic"),
    content: et(head, "content"),
    vod_remarks: et(head, "tags", "remark", "episode"),
    vod_play_from: "播放",
    vod_play_url: episodes.join("#"),
  });
  vod.type_name = et(head, "tags");
  return vod;
}

async function detail(req) {
  const ids = Array.isArray(req.body?.id) ? req.body.id : [req.body?.id];
  const out = [];
  for (const id of ids.filter(Boolean)) out.push(await detailOne(String(id)));
  return wrapList(out);
}

/* ---------------- 播放 ---------------- */

async function playOne(cid, vid, definition) {
  const resp = await t.signer.execute("huolong", "play", { cid, vid, definition });
  const text = resp.text();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("漫剧播放响应无效");
  return JSON.parse(text.slice(start, end + 1));
}

async function play(req) {
  const input = decodeId(req.body?.id);
  const direct = et(input, "url");
  if (/^https?:/i.test(direct))
    return playResult({ url: direct, parse: 0, extra: { nodanmu: true } });

  const cid = et(input, "cid");
  const vid = et(input, "vid");
  if (!vid) throw new Error("漫剧播放参数为空");

  const first = await playOne(cid, vid, "fhd");
  const qualities = qualityList(first);
  if (!qualities.length)
    qualities.push(
      ["fhd", "1080P", 1080, 0],
      ["shd", "720P", 720, 0],
      ["hd", "480P", 480, 0],
      ["sd", "360P", 360, 0],
    );

  const urls = [];
  const seen = new Set();
  for (const [i, q] of qualities.entries()) {
    if (i >= 6) break;
    if (q[2] > 0 && seen.has(q[2])) continue;
    seen.add(q[2]);
    const info = q[0] === "fhd" ? first : await playOne(cid, vid, q[0]);
    qualityUrls(urls, q[1], info);
  }
  if (!urls.length) throw new Error("漫剧播放直链为空");

  return playResult({
    url: urls,
    parse: 0,
    header: { "User-Agent": UA_PLAY, Referer: REFERER_PLAY },
    extra: { nodanmu: true },
  });
}

/* ---------------- 导出 ---------------- */

module.exports = {
  meta: {
    key: "manjuhuolong",
    name: "漫剧|小龙",
    type: 3,
    searchable: 1,
    quickSearch: 1,
    filterable: 1,
  },
  hosts: ["https://m.manju.v.qq.com"],
  api: async (fastify) => {
    const guard = (tag, fallback, fn) => async (req, res) => {
      try {
        return await fn(req, res);
      } catch (e) {
        try {
          console.error(`[manjuhuolong] ${tag} 失败: ${e && e.message ? e.message : e}`);
        } catch {
          /* 忽略 */
        }
        return typeof fallback === "function" ? fallback(req) : fallback;
      }
    };
    fastify.post("/init", async () => ({}));
    fastify.post(
      "/home",
      guard("home", () => ({ class: [], filters: {}, list: [] }), () => home()),
    );
    fastify.post(
      "/homeVideo",
      guard(
        "homeVideo",
        () => ({ page: 1, pagecount: 1, limit: PER_PAGE, total: 0, list: [] }),
        () => homeVideo(),
      ),
    );
    fastify.post(
      "/category",
      guard(
        "category",
        (req) => ({
          page: Ga(req?.body?.page || req?.body?.pg, 1),
          pagecount: 1,
          limit: PER_PAGE,
          total: 0,
          list: [],
        }),
        (req) => category(req),
      ),
    );
    fastify.post(
      "/search",
      guard(
        "search",
        () => ({ page: 1, pagecount: 1, limit: PER_PAGE, total: 0, list: [] }),
        (req) => search(req),
      ),
    );
    fastify.post("/detail", guard("detail", [], (req) => detail(req)));
    fastify.post(
      "/play",
      guard("play", () => ({ parse: 0, url: "", header: {} }), (req) => play(req)),
    );
  },
};