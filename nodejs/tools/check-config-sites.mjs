#!/usr/bin/env node
/**
 * 构建后校验：`/config` 与 `/full-config` 必须下发同样数量的视频源
 *
 * 为什么需要它：这两个接口原先各写一套「取站点列表 + enable 过滤」。2026-12-05 的
 * 导入事故里，`/full-config` 有 65 个源、`/config` 却是 0 个，导入时只报
 * 「当前 Node.js 没有配置源」，直到导入后才被发现。现在两边共用
 * `src/util/site-list.js` 的 buildVideoSiteList()，只要有人再把它拆成两份，
 * 这个脚本会在 build 末尾直接失败。
 *
 * 做法：用临时空目录当 NODE_PATH（等于全新安装，没有任何 /sites/list），
 * 起构建产物 dist/index.js，分别请求两个接口比数量。
 *   - 新库两边都必须等于全量，数量不等 → 退出码 1
 *   - 任一边为 0 → 退出码 1
 *   - index.config.js 的默认顺序表里出现 enable 字段 → 退出码 1（会被当成已保存列表，过滤后 0 个源）
 */
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const distEntry = path.join(root, 'dist', 'index.js');
const distConfig = path.join(root, 'dist', 'index.config.js');
const require = createRequire(import.meta.url);

/**
 * 「陌上尘」隐藏开关默认开启：全新库 /config 会合法地少「十八」分类的 12 个源（下发层过滤），
 * /full-config 仍是全量。校验两边一致性时先排除它们，避免误报导入事故。
 */
const HIDE_SITE_KEYS = new Set([
  'nodejs_getav', 'nodejs_manko', 'nodejs_huangdou', 'nodejs_chengguo', 'nodejs_jinguoduanju',
  'nodejs_xingmengasmr', 'nodejs_mizhi', 'nodejs_prshinezenx',
  'nodejs_binafuren', 'nodejs_wz91', 'nodejs_ai91', 'nodejs_nai11',
]);

/**
 * 按 CommonJS 载入 dist 里的产物。
 *
 * 仓库 package.json 是 `"type": "module"`，直接 `require('dist/index.js')` 会被 Node
 * 当成 ESM 解析（`module is not defined`）。宿主那边的包目录里有一份
 * `{"type":"commonjs"}` 的 package.json，所以真实运行时是 CJS——
 * 这里用同一套 CJS 包装手动求值，保证校验的是构建产物本身，而不是复制品。
 */
const loadCjs = (file) => {
    const code = readFileSync(file, 'utf8');
    const mod = {exports: {}};
    const req = createRequire(file);
    const fn = new Function('module', 'exports', 'require', '__filename', '__dirname', code);
    fn(mod, mod.exports, req, file, path.dirname(file));
    return mod.exports;
};

const fail = (msg) => {
    console.error(`✗ ${msg}`);
    process.exitCode = 1;
};

const freePort = () => new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
        const {port} = probe.address();
        probe.close(() => resolve(port));
    });
});

const getJson = async (url) => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    return res.json();
};

const waitForReady = async (url, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    let last = '';
    while (Date.now() < deadline) {
        try {
            const res = await fetch(url);
            if (res.ok) return;
            last = `HTTP ${res.status}`;
        } catch (e) {
            last = e?.message || String(e);
        }
        await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error(`服务在 ${timeoutMs}ms 内没有就绪：${url}（${last}）`);
};

const main = async () => {
    for (const file of [distEntry, distConfig]) {
        if (!existsSync(file)) {
            fail(`缺少构建产物 ${path.relative(root, file)}，先跑 npm run _build`);
            return;
        }
    }

    const cfgMod = loadCjs(distConfig);
    const serverConfig = cfgMod?.default || cfgMod;
    const seed = serverConfig?.sites?.list;
    if (!Array.isArray(seed) || !seed.length) {
        fail('index.config.js 的 sites.list（默认顺序表）为空，新装/重置后会没有站源');
        return;
    }
    const withEnable = seed.filter((row) => row && Object.prototype.hasOwnProperty.call(row, 'enable'));
    if (withEnable.length) {
        fail(`默认顺序表里有 ${withEnable.length} 条带 enable 字段（例如 ${withEnable[0].key}）。`
            + '它会被当成「已保存列表」参与 enable 过滤，导入后 /config 会变成 0 个源');
        return;
    }

    const dataDir = mkdtempSync(path.join(tmpdir(), 'catpaw-check-'));
    const port = await freePort();
    // 模拟宿主：只提供 catServerFactory / catDartServerPort 两个全局，别的一概没有
    globalThis.catServerFactory = (handle) => createServer((req, res) => handle(req, res));
    globalThis.catDartServerPort = () => 0;
    process.env.NODE_PATH = dataDir;          // 空库：没有任何已保存的 /sites/list
    process.env.DEV_HTTP_PORT = String(port);

    const watchdog = setTimeout(() => {
        console.error('✗ 校验超时（120s）');
        process.exit(1);
    }, 120000);

    let start;
    let stop;
    try {
        const mod = loadCjs(distEntry);
        start = mod.start;
        stop = mod.stop;
        if (typeof start !== 'function') throw new Error('dist/index.js 没有导出 start()');
        await start(serverConfig);
        const base = `http://127.0.0.1:${port}`;
        await waitForReady(`${base}/check`, 60000);

        const full = await getJson(`${base}/full-config`);
        const config = await getJson(`${base}/config`);
        const fullSites = (full?.video?.sites || []).filter((s) => !HIDE_SITE_KEYS.has(s.key));
        const configSites = (config?.video?.sites || []).filter((s) => !HIDE_SITE_KEYS.has(s.key));
        if (!Array.isArray(full?.video?.sites) || !Array.isArray(config?.video?.sites)) {
            fail('/config 或 /full-config 没有返回 video.sites 数组');
            return;
        }
        console.log(`· /full-config：${fullSites.length} 个视频源（已排除 ${HIDE_SITE_KEYS.size} 个默认隐藏源）`);
        console.log(`· /config     ：${configSites.length} 个视频源（已排除 ${HIDE_SITE_KEYS.size} 个默认隐藏源）`);

        if (!fullSites.length) {
            fail('/full-config 一个源都没有：站源注册失败，先看启动日志');
            return;
        }
        if (!configSites.length) {
            fail('/config 没有源（这正是导入后「没有配置源」的表现）：空库时两边必须一致');
            return;
        }
        if (fullSites.length !== configSites.length) {
            const configKeys = new Set(configSites.map((s) => s.key));
            const missing = fullSites.filter((s) => !configKeys.has(s.key)).slice(0, 10).map((s) => s.key);
            fail(`两边数量不一致：/config ${configSites.length} ≠ /full-config ${fullSites.length}`
                + (missing.length ? `；/config 缺少 ${missing.join(', ')}` : ''));
            return;
        }
        const fullKeys = new Set(fullSites.map((s) => s.key));
        const extra = configSites.filter((s) => !fullKeys.has(s.key)).slice(0, 10).map((s) => s.key);
        if (extra.length) {
            fail(`/config 里出现了 /full-config 没有的源：${extra.join(', ')}`);
            return;
        }
        const orderSame = fullSites.every((s, i) => s.key === configSites[i]?.key);
        console.log(`· 顺序一致：${orderSame ? '是' : '否（数量一致，但排序不同，允许但建议检查）'}`);

        // 配置中心首页也要能打开：顺带确认本轮的站源管理 UI 真的进了构建产物
        // 配置中心挂在 /website 前缀下（宿主只读 /config，页面是给用户点开的）
        const page = await fetch(`${base}/website/`);
        const html = await page.text();
        const uiMarks = ['sgh-batch', 'sgh-toggle', 'site-mode'];
        const missingUi = uiMarks.filter((mark) => !html.includes(mark));
        if (page.status !== 200) {
            fail(`配置中心首页 /website/ 返回 HTTP ${page.status}，页面没起来`);
            return;
        }
        if (missingUi.length) {
            fail(`配置中心首页里没找到本轮的站源管理 UI：${missingUi.join(', ')}（前端产物可能没重新构建）`);
            return;
        }
        console.log('· 配置中心首页：HTTP 200，批量启停 / 分组方式 UI 已随包下发');

        // 体检接口必须常驻可用：前端顶栏的「体检」按钮直接读它
        const health = await getJson(`${base}/website/health/`);
        if (health?.code !== 0 || !Array.isArray(health?.data?.items)) {
            fail('/website/health/ 没有返回 {code:0,data.items}，配置中心体检按钮会弹「请求失败」');
            return;
        }
        console.log(`· 体检接口：HTTP 200，${health.data.sources} 个多域名源状态可用`);

        // 「刷新状态」按钮走 POST /health/check；只验一个源，避免把 build 拖成外网巡检
        const checkRes = await fetch(`${base}/website/health/check`, {
            method: 'POST',
            headers: {'content-type': 'application/json'},
            body: JSON.stringify({ids: ['wogg']}),
        });
        const checkJson = await checkRes.json();
        if (checkJson?.code !== 0 || !Array.isArray(checkJson?.data?.items)) {
            fail('/website/health/check 没有返回 {code:0,data.items}，体检「刷新状态」会弹「请求失败」');
            return;
        }
        console.log(`· 体检刷新：HTTP 200，${checkJson.data.items.length} 个源完成状态刷新`);

        console.log(`✓ 校验通过：两个接口都下发 ${configSites.length} 个视频源，空库下数量一致`);
    } catch (e) {
        fail(`校验过程中出错：${e?.message || e}`);
    } finally {
        clearTimeout(watchdog);
        try {
            if (typeof stop === 'function') await stop();
        } catch (_) {}
        // 关掉可能还挂着的 keep-alive 连接，别让脚本退不出去
        await new Promise((r) => setTimeout(r, 300));
        try {
            rmSync(dataDir, {recursive: true, force: true});
        } catch (e) {
            console.warn(`! 临时库目录没删掉：${dataDir}（${e?.message || e}）`);
        }
    }
};

main().then(() => {
    if (process.exitCode) process.exit(process.exitCode);
    process.exit(0);
}).catch((e) => {
    fail(`未捕获错误：${e?.stack || e}`);
    process.exit(1);
});
