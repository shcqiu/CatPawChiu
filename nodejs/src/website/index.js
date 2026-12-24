import quark from "./quark.js";
import uc from "./uc.js";
import ucTv from "./uc-tv.js";
import y115 from "./115.js";
import muou from "./muou.js";
import tianyi from "./tianyi.js";
import wogg from "./wogg.js";
import mizhi from "./mizhi.js";
import jku88Domains from "./jku88-domains.js";
import pan123 from "./pan123.js";
import ali from "./ali.js";
import baidu from "./baidu.js";
import tgchannel from "./tgchannel.js";
import sites from "./sites.js";
import pans from "./pans.js";
import backup from "./backup.js";
import webdav from "./webdav.js";
import customSources from "./custom-sources.js";
import panSites from "./pan-sites.js";
import danmu from "./danmu.js";
import t4 from "./t4.js";
import cms from "./cms.js";
import domainSpeed from "./domain-speed.js";
import dudb from "./dudb.js";
import jsFiles from "./js-files.js";
import health from "./health.js";
import duoduo from "./duoduo.js";
import ouge from "./ouge.js";
import huajuan from "./huajuan.js";
import huban from "./huban.js";
import xiaoban from "./xiaoban.js";
import guangyapan from "./guangyapan.js";
import yun from "./yun.js";
import xunlei from "./xunlei.js";
import emby from "./emby.js";
import sources from "./sources.js";
import gying from "./gying.js";
import haopian from "./haopian.js";
import siteAccounts from "./site-accounts.js";
import cfgPlugins from "./spider-cfg.js";
import credentials, {backupCredentialsFile} from "./credentials.js";
import p3 from "./p3.js";
import {escapeInlineScript} from "../util/html-escape.js";
import {CDN_TAGS} from "./cdn.js";

let credentialBackupTimer = null;
function scheduleCredentialBackup(server) {
  if (credentialBackupTimer) clearTimeout(credentialBackupTimer);
  credentialBackupTimer = setTimeout(() => {
    backupCredentialsFile(server).catch(() => {});
  }, 1500);
  credentialBackupTimer.unref?.();
}


/**
 * 配置中心基础安全头（P2 第 5 批）。
 * CSP 只用 report-only：先观察不拦截，避免误伤内联脚本/CDN/扫码页；
 * 确认无违规报告后再考虑转正式策略。nosniff 与 Referrer-Policy 不影响现有页面。
 */
export const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy-report-only':
    "default-src 'self'; script-src 'self' 'unsafe-inline' https://lib.baomitu.com; "
    + "style-src 'self' 'unsafe-inline' https://lib.baomitu.com; img-src 'self' data: https:; "
    + "connect-src 'self' https:; font-src 'self' data: https://lib.baomitu.com; "
    + "object-src 'none'; base-uri 'self'",
};

export function applySecurityHeaders(reply) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!reply.getHeader(name)) reply.header(name, value);
  }
}

export default async function website(fastify) {
  fastify.addHook('onSend', (request, reply, payload, done) => {
    try { applySecurityHeaders(reply); } catch (_) {}
    done(null, payload);
  });
  // 任何登录/凭证写入成功后，1.5 秒内把凭证快照落到 catpaw_data 根目录
  fastify.addHook('onResponse', (request, reply, done) => {
    try {
      const url = String(request.raw?.url || request.url || '');
      const method = String(request.method || '');
      if (reply.statusCode < 400 && ['POST', 'PUT', 'DELETE'].includes(method)
        && /\/(quark|uc|uc-tv|115|ali|baidu|tianyi|yun|pan123|guangyapan|xunlei|pan-sites|site-accounts|webdav|backup)(\/|$)/.test(url)) {
        scheduleCredentialBackup(fastify);
      }
    } catch (_) {}
    done();
  });

  fastify.get('/', (req, res) => {
    res.type('text/html').send(`
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
        <meta name="color-scheme" content="light dark">
        <meta name="format-detection" content="telephone=no">
        <title>陌上尘猫源配置中心</title>
      </head>
      <body>
        <div id="app"></div>
        ${CDN_TAGS}
        <script>${escapeInlineScript(globalThis.websiteBundle || '')}</script>
      </body>
    </html>
    `)
  })

  fastify.register(quark, {prefix: '/quark'})
  fastify.register(uc, {prefix: '/uc'})
  fastify.register(ucTv, {prefix: '/uc-tv'})
  fastify.register(y115, {prefix: '/115'})
  fastify.register(muou, {prefix: '/muou'})
  fastify.register(tianyi, {prefix: '/tianyi'})
  fastify.register(wogg, {prefix: '/wogg'})
  fastify.register(mizhi, {prefix: '/mizhi'})
  fastify.register(jku88Domains)
  fastify.register(pan123, {prefix: '/pan123'})
  fastify.register(ali, {prefix: '/ali'})
  fastify.register(baidu, {prefix: '/baidu'})
  fastify.register(tgchannel, {prefix: '/tgchannel'})
  fastify.register(sites, {prefix: '/sites'})
  fastify.register(pans, {prefix: '/pans'})
  fastify.register(backup, {prefix: '/backup'})
  fastify.register(webdav, {prefix: '/webdav'})
  fastify.register(customSources, {prefix: '/custom-sources'})
  fastify.register(panSites, {prefix: '/pan-sites'})
  fastify.register(danmu, {prefix: '/danmu'})
  fastify.register(t4, {prefix: '/t4'})
  fastify.register(cms, {prefix: '/cms'})
  fastify.register(domainSpeed, {prefix: '/domain-speed'})
  // 本地DB：管理 <NODE_PATH>/dudb 下的 SQLite 文件
  fastify.register(dudb, {prefix: '/dudb'})
  // 本地JS：管理 <NODE_PATH>/js 下的 JS 猫源，保存后自动注册且可播放
  fastify.register(jsFiles, {prefix: '/js-files'})
  // 配置中心「体检」：汇总域名状态 + detail 形状告警，只读，不改站源线路
  fastify.register(health)
  fastify.register(duoduo, {prefix: '/duoduo'})
  fastify.register(ouge, {prefix: '/ouge'})
  fastify.register(huajuan, {prefix: '/huajuan'})
  fastify.register(huban, {prefix: '/huban'})
  fastify.register(xiaoban, {prefix: '/xiaoban'})
  fastify.register(guangyapan, {prefix: '/guangyapan'})
  fastify.register(yun, {prefix: '/yun'})
  fastify.register(xunlei, {prefix: '/xunlei'})
  fastify.register(emby, {prefix: '/emby'})
  fastify.register(sources, {prefix: '/sources'})
  fastify.register(gying, {prefix: '/gying'})
  fastify.register(haopian, {prefix: '/haopian'})
  // 需要登录的站源（观影 / 蜗牛 / 迷你影视 / 123社区 / 豆哔）
  // 登录入口统一收在配置中心「账号 → 站源账号」
  fastify.register(siteAccounts, {prefix: '/site-accounts'})
  fastify.register(credentials, {prefix: '/credentials'})
  // P3：健康分、批量体检、可开关自动模式（默认观察）
  fastify.register(p3, {prefix: '/p3'})
  // TG 系站源的配置（tgsou 频道列表 / tgvideo MTProto 登录）
  cfgPlugins.forEach(({prefix, plugin}) => {
    fastify.register(plugin, {prefix})
    if (process.env.CATPAW_VERBOSE === '1') console.log('Register spider cfg: ' + prefix)
  })
}
