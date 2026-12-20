// 本地探测：以沙盒方式启动本项目的 start()，逐个打站源接口
// 用法：node tools/probe.cjs [key1,key2,...]   默认探测内置清单
// 端口默认 9985：9988 是宿主、9976/9977 是 Arcane 自身占用，避开
process.env.HTTPS_PROXY = '';
process.env.HTTP_PROXY = '';
process.env.https_proxy = '';
process.env.http_proxy = '';
process.env.DEV_HTTP_PORT = process.env.PROBE_PORT || '9985';
process.env.DB = process.env.PROBE_DB || 'probe-tmp';

const http = require('http');

globalThis.catServerFactory = (handle) => http.createServer((q, r) => handle(q, r));
globalThis.catDartServerPort = () => 0;
globalThis.DB_NAME = process.env.DB;
globalThis.websiteBundle = '';
globalThis.danmuBundle = '';

const PORT = Number(process.env.DEV_HTTP_PORT);

function req(method, path, body) {
  return new Promise((resolve) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const q = http.request({
      host: '127.0.0.1', port: PORT, path, method, timeout: 40000,
      headers: data ? {'content-type': 'application/json', 'content-length': Buffer.byteLength(data)} : {},
    }, (res) => {
      let b = '';
      res.on('data', (d) => (b += d));
      res.on('end', () => resolve({code: res.statusCode, body: b}));
    });
    q.on('error', (e) => resolve({code: 0, body: e.message}));
    q.on('timeout', () => { q.destroy(); resolve({code: 0, body: 'timeout'}); });
    if (data) q.write(data);
    q.end();
  });
}

const DEFAULT_TARGETS = [
  '13bqg:10', 'kunyu77:3', 'ffm3u8:3', 'wogg:3', 'gulu:3', 'kafei:3', 'tgsou:3',
];

(async () => {
  const mod = await import('file:///F:/CatPawOpen-main/nodejs/src/index.js');
  await mod.start({pans: {list: []}, sites: {list: []}, catServerPort: 0, danmu: {urls: [], autoPush: false}});

  // 等就绪：必须确认 /check 返回 run:true，避免打到同端口上的其它程序（Arcane 会占用 997x）
  let ready = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const r = await req('GET', '/check');
    if (r.code === 200 && r.body.includes('"run"')) { ready = true; break; }
  }
  if (!ready) {
    console.error(`[probe] 端口 ${PORT} 未就绪（可能被其它进程占用）`);
    process.exit(2);
  }
  console.log(`[probe] 就绪，端口 ${PORT}`);

  const cfg = await req('GET', '/config');
  let j = null;
  try { j = JSON.parse(cfg.body); } catch {}
  if (j) {
    const v = j.video?.sites || [];
    console.log(`[config] video=${v.length} read=${(j.read?.sites || []).length} comic=${(j.comic?.sites || []).length}`);
    console.log(`[config] 新源: ${v.filter(s => /nodejs_(ikanbot|mipan|haopian|hongguo)$/.test(s.key)).map(s => `${s.key}(${s.name}/${s.group || ''})`).join(', ') || '未出现'}`);
    console.log(`[config] 分组顺序: ${[...new Set(v.map(s => s.group))].join(' > ')}`);
  } else {
    console.log('[config] 解析失败', cfg.code, String(cfg.body).slice(0, 120));
  }

  const list = (process.argv[2] || DEFAULT_TARGETS.join(',')).split(',').filter(Boolean);
  console.log('\n[probe] 站源接口');
  for (const item of list) {
    const [key, type] = item.split(':');
    const base = `/spider/${key}/${type || 3}`;
    const home = await req('POST', `${base}/home`, {});
    let classes = 0;
    if (home.code === 200) {
      try { classes = (JSON.parse(home.body).class || []).length; } catch {}
    }
    const search = await req('POST', `${base}/search`, {wd: '仙逆', page: 1});
    let found = 0;
    if (search.code === 200) {
      try { found = (JSON.parse(search.body).list || []).length; } catch {}
    }
    console.log(`  ${key.padEnd(12)} home=${String(home.code).padEnd(4)}类=${String(classes).padEnd(3)} search=${String(search.code).padEnd(4)}结果=${found}` +
      (home.code !== 200 ? '  ' + String(home.body).slice(0, 70) : ''));
  }

  await mod.stop();
  process.exit(0);
})().catch((e) => { console.error('[probe] FAIL', e.message); process.exit(1); });
