/**
 * dist 产物冒烟：按宿主方式以 CJS 载入 dist/index.js 起服务，再走 HTTP 实测指定站源的整条链路。
 *
 * 为什么要它：源码里跑通不代表打出来的 dist 也通（ESM/CJS 边界、tree-shaking 都可能改变行为）。
 *
 * 用法：node tools/smoke-dist-sources.mjs [key ...]
 *       不带参数默认测 fenzhu / mengtaiqi / xiaopingguo
 */
import {createServer} from 'node:http';
import {createRequire} from 'node:module';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const require = createRequire(import.meta.url);

const loadCjs = (file) => {
    const code = readFileSync(file, 'utf8');
    const mod = {exports: {}};
    const fn = new Function('module', 'exports', 'require', '__filename', '__dirname', code);
    fn(mod, mod.exports, createRequire(file), file, path.dirname(file));
    return mod.exports;
};

const dataDir = mkdtempSync(path.join(tmpdir(), 'xpg-smoke-'));
globalThis.catServerFactory = (handle) => createServer((req, res) => handle(req, res));
globalThis.catDartServerPort = () => 0;
process.env.NODE_PATH = dataDir;
process.env.DEV_HTTP_PORT = '54999';

const cfgMod = loadCjs(path.join(root, 'dist/index.config.js'));
const serverConfig = cfgMod?.default || cfgMod;
const mod = loadCjs(path.join(root, 'dist/index.js'));
await mod.start(serverConfig);

const base = 'http://127.0.0.1:54999';
for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${base}/check`)).ok) break; } catch (_) {}
    await new Promise((r) => setTimeout(r, 250));
}

const cfg = await (await fetch(`${base}/config`)).json();
const sites = cfg?.video?.sites || [];
console.log('dist /config 源数', sites.length);
for (const k of ['师兄', '粉猪', '蒙太奇', '苹果', '咕噜', '文采', '悦悦', '波波', '伊影', '下饭', '枫叶']) {
    console.log('  ', k, '->', sites.filter((s) => String(s.name || '').includes(k)).map((s) => s.key).join(',') || '(无)');
}

const call = async (key, action, body) => {
    const t0 = Date.now();
    const res = await fetch(`${base}/spider/${key}/3/${action}`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body || {}),
    });
    const j = await res.json().catch(() => ({}));
    return {ms: Date.now() - t0, j};
};

const KEYS = process.argv.slice(2).filter((x) => x && !x.startsWith('-'));
const keys = KEYS.length ? KEYS : ['dashixiong', 'fenzhu', 'mengtaiqi', 'xiaopingguo', 'gulu', 'wencai', 'yueyue', 'bobo', 'yiyingshi', 'juxiafan', 'fengye4k'];
for (const key of keys) {
    const home = await call(key, 'home');
    const cls = home.j?.data?.class || home.j?.class || [];
    const cat = await call(key, 'category', {id: cls[0]?.type_id || '2', page: 1});
    const list = cat.j?.data?.list || cat.j?.list || [];
    const det = await call(key, 'detail', {id: list[0]?.vod_id});
    const one = (det.j?.data?.list || det.j?.list || [])[0];
    // 有的源前几条线路是第三方站内页（需要解析），遍历到第一条真能出地址的为止
    const groups = String(one?.vod_play_url || '').split('$$$');
    let play;
    let url = '';
    for (const group of groups.slice(0, 6)) {
        const epIds = group.split('#').map((x) => x.split('$')[1]).filter(Boolean);
        for (const ep of epIds.slice(0, 2)) {
            play = await call(key, 'play', {id: ep});
            url = play.j?.data?.url || play.j?.url || '';
            if (url) break;
        }
        if (url) break;
    }
    console.log(
        `${key}: home ${home.ms}ms/${cls.length}分类 | category ${cat.ms}ms/${list.length}条 | detail ${det.ms}ms/${one?.vod_name || '-'} | play ${play ? play.ms + 'ms' : '-'} ${url ? url.slice(0, 48) : '无地址(线路为空或上游不可达)'}`
    );
}

await mod.stop?.();
rmSync(dataDir, {recursive: true, force: true});
process.exit(0);
