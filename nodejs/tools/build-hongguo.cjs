/**
 * 从豆儿包 index.js 抽取 hongguo 模块，生成 src/spider/video/hongguo.cjs。
 *
 * 上游 bundle 里的红果模块会随豆儿更新（签名/接口），本脚本负责整段搬运。
 * 当前来源：豆儿 2026-12-13 bundle（indexMd5 ebb8cd0a9b7fbfa0feb18583afcc8ce4）。
 *
 * 用法：node tools/build-hongguo.cjs
 * 生成后务必跑一次 search/detail/play 验证（见 .workbuddy/memory）。
 */
const fs = require('fs');

const SOURCE = process.argv[2] || 'D:/Program Files/Arcane/catpaw_data/packages/豆儿/index.js';
const s = fs.readFileSync(SOURCE, 'utf8');

// 模块边界：起点是仅有的 `var <X>=He(require("node:crypto"),1),...require("node:zlib"),...require("node:stream")`
// 紧跟 hongguoduanju 域名定义；终点是 proxy 路由注册结束。
const startMark = 'var Es=He(require("node:crypto"),1),Omt=require("node:zlib"),UGr=require("node:stream")';
const endMark = 't.get("/proxy/:vid/:quality/video.mp4",BGr)}};';
const start = s.indexOf(startMark);
const end = s.indexOf(endMark, start) + endMark.length;
if (start < 0 || end < endMark.length) throw new Error('未定位到 hongguo 模块（bundle 结构可能已变，请重新找边界）');

// 中文在 bundle 里写成 \uXXXX：把「直」红果 改成 红果（本项目分组后缀由 router 拼）
const region = s.slice(start, end).replace('name:"\\u300C\\u76F4\\u300D\\u7EA2\\u679C"', 'name:"\\u7EA2\\u679C"');

const prelude = `/**
 * 红果短剧（hongguo）— 移植豆儿 2026-12-13 bundle 的 hongguo 模块
 *
 * 本文件由 tools/build-hongguo.cjs 从豆儿包生成，勿手改。
 * 外部只补三个垫片：esbuild 的 __toESM(He)、axios 实例(we)、Node 内置模块。
 */
const axios = require('axios');
const https = require('https');
const http = require('http');

// 对齐 util/req.js：keepAlive + 宽松 TLS + 忽略环境代理（红果 CDN 走本机代理会 400）
const req = axios.create({
    httpsAgent: new https.Agent({keepAlive: true, keepAliveMsecs: 1000, maxSockets: 96, maxFreeSockets: 32, rejectUnauthorized: false}),
    httpAgent: new http.Agent({keepAlive: true, keepAliveMsecs: 1000, maxSockets: 96, maxFreeSockets: 32}),
    proxy: false,
});
const we = req;
// esbuild 的 __toESM(x, 1)：Node 内置模块包成 { default: x }
const He = (m) => (m && m.__esModule) ? m : {default: m};

`;

// 4 项体验增强补丁（兼容优先 / 封面过期 / 分级超时 / 弹幕），独立片段便于维护、重新生成不丢
const patch = fs.readFileSync('src/spider/video/hongguo-patch.snippet.txt', 'utf8');

const tail = `
${patch.trimEnd()}

module.exports = nzr;
`;
fs.writeFileSync('src/spider/video/hongguo.cjs', prelude + region + tail, 'utf8');
console.log('written', prelude.length + region.length + tail.length, 'bytes from', SOURCE);
