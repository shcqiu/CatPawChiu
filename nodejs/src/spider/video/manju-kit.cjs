"use strict";
/**
 * 漫剧家族私有协议公共件（从牛二包 App 私有协议源移植，2026-12-08）
 *
 * 上游是「漫剧」系 App（application-id=com.duoduo.read 家族）的私有接口。
 * 取数分两跳：
 *   1) 签名中继：POST {RELAY}/sign/v1/{provider}/{action}
 *      body = 业务参数 JSON；请求头带 X-Huolong-Client/Time/Nonce/Sign。
 *      返回「信封」= 真正要发的请求（method/url/headers/body_base64/expires_at_ms）。
 *   2) 按信封实际请求站点；response 再用 /decode/v1/huolong 解包（base64 → 明文 JSON）。
 *
 * 本文件只放公共件：签名、信封执行、解包、通用条目/分页映射。
 * 不落盘、不打印凭据；deviceId 等身份在进程内随机生成。
 */

const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const zlib = require("node:zlib");

/* ---------------- 上游固定参数（私有协议，勿外泄） ---------------- */

const RELAY = "http://211.101.237.42:8788";
const CLIENT = "java-client";
const SECRET =
  "7683cfa39c6fc5e700b34ffc022eea016a85c6ff641b70cc1c9f1bd09b0b6f92";
const PER_PAGE = 24;
const MAX_PAGE = 2147483647;

/* ---------------- 基础工具 ---------------- */

const et = function (e, ...t) {
  if (!e || typeof e !== "object") return "";
  for (const n of t) {
    const o = e[n];
    if (o == null) continue;
    const c = String(o).trim();
    if (c && c.toLowerCase() !== "null") return c;
  }
  return "";
};

const _i = function (e, t = "") {
  return e == null || e === "" ? String(t) : String(e);
};

const Ga = function (e, t = 1) {
  const n = Number.parseInt(e, 10);
  return Number.isFinite(n) && n > 0 ? n : t;
};

const SD = function (e, ...t) {
  for (const n of t) if (Array.isArray(e?.[n])) return e[n];
  return [];
};

const unwrap = function (e) {
  return e?.data && typeof e.data === "object" && !Array.isArray(e.data)
    ? e.data
    : e || {};
};

const sha256 = (buf) =>
  crypto.createHash("sha256").update(buf).digest("hex");
const hmac = (text, key) =>
  crypto.createHmac("sha256", key).update(text, "utf8").digest("hex");

/* ---------------- HTTP 请求 ---------------- */

function request(url, { method = "GET", headers = {}, body = null, timeout = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return reject(e);
    }
    const mod = u.protocol === "https:" ? https : http;
    const req = mod.request(
      {
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        method,
        headers,
        timeout,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

/* ---------------- 响应对象（等价上游 Btr） ---------------- */

function headerOf(headers, name) {
  const want = String(name || "").toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === want) return String(v || "");
  }
  return "";
}

function makeResponse(status, headers, bytes) {
  const resp = {
    code: status,
    headers,
    bytes,
    isSuccessful: () => status >= 200 && status < 300,
    header: (n) => headerOf(headers, n),
    decodedBytes() {
      const ce = String(this.header("content-encoding") || "").toLowerCase();
      try {
        if (ce.includes("br")) return zlib.brotliDecompressSync(bytes);
        if (ce.includes("gzip")) return zlib.gunzipSync(bytes);
        if (ce.includes("deflate")) return zlib.inflateSync(bytes);
      } catch {
        /* 保留原始字节 */
      }
      if (bytes.length >= 2 && bytes[0] === 31 && bytes[1] === 139) {
        try {
          return zlib.gunzipSync(bytes);
        } catch {
          /* 忽略 */
        }
      }
      return bytes;
    },
    text() {
      return this.decodedBytes().toString("utf8");
    },
  };
  return resp;
}

/* ---------------- 签名器（等价上游 FQ） ---------------- */

function envelopeOf(data) {
  const method = String(data.method || "GET").toUpperCase();
  if (!data.url) throw new Error("签名失败：缺少请求地址");
  if (method !== "GET" && method !== "POST")
    throw new Error("签名失败：请求方法不支持");
  return {
    method,
    url: data.url,
    headers: data.headers && typeof data.headers === "object" ? { ...data.headers } : {},
    body: data.body_base64
      ? Buffer.from(String(data.body_base64), "base64")
      : Buffer.from(String(data.body || ""), "utf8"),
    expiresAtMs: Number(data.expires_at_ms || 0),
  };
}

async function executeEnvelope(env) {
  const started = Date.now();
  const res = await request(env.url, {
    method: env.method,
    headers: env.headers,
    body: env.method === "POST" ? env.body : null,
  });
  return makeResponse(res.status, res.headers, res.body);
}

function ensureFresh(env) {
  if (env.expiresAtMs > 0 && env.expiresAtMs <= Date.now() + 500) {
    const e = new Error("签名已过期");
    e.code = "EXPIRED_ENVELOPE";
    throw e;
  }
}

async function relaySign(path, payload) {
  const body = Buffer.from(JSON.stringify(payload || {}), "utf8");
  const time = String(Date.now());
  const nonce = crypto.randomBytes(16).toString("hex");
  const sig = hmac(
    `POST\n${path}\n\n${sha256(body)}\n${time}\n${nonce}\n${CLIENT}`,
    SECRET,
  );
  const res = await request(`${RELAY}${path}`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Huolong-Client": CLIENT,
      "X-Huolong-Time": time,
      "X-Huolong-Nonce": nonce,
      "X-Huolong-Sign": sig,
    },
  });
  const text = res.body.toString("utf8");
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`签名失败 HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`签名失败：响应不是 JSON（${text.slice(0, 120)}）`);
  }
  if (Number(parsed?.code ?? -1) !== 0) {
    throw new Error(`签名失败：${parsed?.msg || parsed?.message || "未知"} (${parsed?.code})`);
  }
  return parsed;
}

class Signer {
  constructor() {
    this.xifanDevice = "";
  }

  async sign(provider, action, params = {}) {
    const payload = { ...(params || {}) };
    const data = await relaySign(`/sign/v1/${provider}/${action}`, payload);
    if (!data?.data) throw new Error("签名失败：中继未返回信封");
    return envelopeOf(data.data);
  }

  async execute(provider, action, params = {}) {
    let last;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const env = await this.sign(provider, action, params);
        ensureFresh(env);
        const resp = await executeEnvelope(env);
        if (
          (resp.code === 401 || resp.code === 403) &&
          attempt === 0 &&
          provider !== "hongguo"
        )
          continue;
        if (provider === "hongguo" && resp.code === 401 && attempt === 0) continue;
        return resp;
      } catch (e) {
        last = e;
        if (e?.code === "EXPIRED_ENVELOPE" && attempt === 0) continue;
        throw e;
      }
    }
    throw last || new Error("签名请求失败");
  }

  async prepare(provider, action, params = {}) {
    const env = await this.sign(provider, action, params);
    ensureFresh(env);
    return env;
  }

  async decodeHuolong(bytes) {
    const buf = Buffer.from(bytes || []);
    if (buf.length > 2 * 1024 * 1024)
      throw new Error("漫剧解包失败：响应过大");
    const data = await relaySign("/decode/v1/huolong", {
      response_base64: buf.toString("base64"),
    });
    return data;
  }

  async decodeXifan(text) {
    const str = String(text || "");
    if (Buffer.byteLength(str, "utf8") > 2 * 1024 * 1024)
      throw new Error("稀饭解包失败：响应过大");
    const data = await relaySign("/decode/v1/xifan", { response: str });
    return data;
  }

  async xifanDeviceId() {
    if (/^[0-9a-f]{16}$/.test(this.xifanDevice)) return this.xifanDevice;
    this.xifanDevice = crypto.randomBytes(8).toString("hex");
    return this.xifanDevice;
  }
}

function createSigner() {
  return new Signer();
}

function w2(e = {}, provider = "") {
  return { provider, signer: createSigner(), db: e.db || null };
}

/* ---------------- 统一取数（等价上游 ua） ---------------- */

async function ua(e, action, params = {}) {
  const resp = await e.signer.execute(e.provider, action, params);
  if (!resp.isSuccessful())
    throw new Error(`${e.provider} 响应 HTTP ${resp.code}`);
  if (e.provider === "xifan") return unwrap(await e.signer.decodeXifan(resp.text()));
  if (e.provider === "huolong" && action !== "play")
    return unwrap(await e.signer.decodeHuolong(resp.bytes));
  try {
    return JSON.parse(resp.text());
  } catch {
    return {};
  }
}

/* ---------------- 通用条目 / 分页映射 ---------------- */

function buildItem(e = {}) {
  return {
    vod_id: e.id ?? e.vod_id,
    vod_name: e.name ?? e.vod_name,
    vod_pic: e.pic ?? e.vod_pic,
    vod_remarks: e.remarks ?? e.vod_remarks,
    type_name: e.typeName ?? e.type_name,
    vod_tag: e.tag ?? e.vod_tag,
  };
}

function buildVod(e = {}) {
  const out = buildItem({
    id: e.id ?? e.vod_id,
    name: e.name ?? e.vod_name,
    pic: e.pic ?? e.vod_pic,
    remarks: e.remarks ?? e.vod_remarks,
  });
  if (e.year != null) out.vod_year = e.year;
  if (e.area != null) out.vod_area = e.area;
  if (e.actor != null) out.vod_actor = e.actor;
  if (e.director != null) out.vod_director = e.director;
  if (e.content != null) out.vod_content = e.content;
  if (e.typeName != null) out.type_name = e.typeName;
  if (e.vod_play_from != null) out.vod_play_from = e.vod_play_from;
  if (e.vod_play_url != null) out.vod_play_url = e.vod_play_url;
  return out;
}

function buildPage({ page = 1, pagecount = 1, limit, total, list = [] } = {}) {
  const out = { page: Ga(page, 1), pagecount: Ga(pagecount, 1), list };
  if (limit !== undefined) out.limit = Math.max(0, Number(limit) || 0);
  if (total !== undefined) out.total = Math.max(0, Number(total) || 0);
  return out;
}

function buildTypes(list) {
  return { class: list, filters: {} };
}

function wrapList(list = []) {
  return { list };
}

function playResult({ url = "", parse = 0, header, format, jx, extra } = {}) {
  const out = { parse, url };
  if (header !== undefined) out.header = header;
  if (format !== undefined) out.format = format;
  if (jx !== undefined) out.jx = jx;
  if (extra !== undefined) out.extra = extra;
  return out;
}

/* 画质排序 / 直链拼装（等价上游 rrr / nrr / Lg0 / irr） */

function qualityOf(label) {
  const table = { fhd: 1080, shd: 720, hd: 480, sd: 360 };
  if (table[label] != null) return table[label];
  let best = 0;
  for (const m of _i(label).matchAll(/(\d{3,4})/g)) {
    const n = Number(m[1]);
    if (n >= 240 && (!best || n < best)) best = n;
  }
  return best;
}

function qualityList(e) {
  const out = [];
  const list = Array.isArray(e?.fl?.fi) ? e.fl.fi : [];
  for (const item of list) {
    const name = et(item, "name");
    const cname = ["name", "cname", "desc", "profile", "codec", "video_codec", "format"]
      .map((k) => _i(item?.[k]).toLowerCase())
      .join(" ");
    if (!name || /vvc|h266|h\.266/.test(cname)) continue;
    let q = qualityOf(et(item, "resolution", "cname", "desc"));
    if (!q) {
      const w = Number(item.width || 0);
      const h = Number(item.height || 0);
      q = w > 0 && h > 0 ? Math.min(w, h) : h || qualityOf(name);
    }
    out.push([name, q > 0 ? `${q}P` : name.toUpperCase(), q, Number(item.br || 0)]);
  }
  return out.sort((a, b) => b[2] - a[2] || b[3] - a[3]);
}

function qualityUrls(e, quality, info) {
  const first = info?.vl?.vi?.[0];
  if (!first) return;
  const fn = et(first, "fn");
  const fvkey = et(first, "fvkey");
  let base = "";
  const ui = Array.isArray(first?.ul?.ui) ? first.ul.ui : [];
  for (const u of ui) {
    const url = et(u, "url");
    if (url.includes(".m3u8")) {
      e.push(quality, url);
      return;
    }
    base = base || url;
  }
  if (!base || !fn) return;
  let full = `${base}${base.endsWith("/") ? "" : "/"}${fn}`;
  if (fvkey) full += `?vkey=${encodeURIComponent(fvkey)}`;
  e.push(quality, full);
}

module.exports = {
  RELAY,
  PER_PAGE,
  MAX_PAGE,
  createSigner,
  w2,
  ua,
  et,
  _i,
  Ga,
  SD,
  unwrap,
  buildItem,
  buildVod,
  buildPage,
  buildTypes,
  wrapList,
  playResult,
  qualityOf,
  qualityList,
  qualityUrls,
};