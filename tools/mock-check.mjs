// 临时验证脚本：用 CDP Fetch 拦截 /website/*/check，喂假数据看标签渲染
// 用法: node tools/mock-check.mjs
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL_ = process.argv[2] || 'http://127.0.0.1:9985/website/';
const OUT = process.argv[3] || 'F:/CatPawOpen-main/tools/pan-mock.png';
const PORT = 9334;

const MOCK = {
  baidu: {valid: true, nickname: '仇大官人', vip: '非会员', space: ''},
  quark: {valid: true, nickname: '陌上尘', vip: '体验SVIP·2027-09到期', space: '56.9GB/6TB'},
  uc: {valid: false, nickname: '', vip: '', space: ''},
  '115': {valid: true, nickname: '仇大官人', vip: '非会员', space: '8.91GB/15GB'},
  pan123: {valid: true, nickname: '12345678', vip: 'VIP', space: '120GB/2TB'},
  tianyi: {valid: true, nickname: '189****3721', vip: '', space: '310GB/4TB'},
  yun: {valid: true, account: '138****8888', expiresAtText: '2027-03-01', vip: '', space: ''},
  guangyapan: {valid: true, nickname: '鸭鸭', vip: 'SVIP', space: '1.2TB/6TB'},
  xunlei: {valid: false, nickname: '', vip: '', space: '', error: '未登录'},
  ali: {valid: true, nickname: '阿里小号', vip: 'VIP', space: ''},
};

const profile = path.join(process.env.TEMP || '.', 'edge-mock-profile');
const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,1200', '--hide-scrollbars', 'about:blank',
], {stdio: 'ignore'});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      const j = await r.json();
      return j.webSocketDebuggerUrl;
    } catch { await sleep(300); }
  }
  throw new Error('CDP 未就绪');
}

function rpc(ws) {
  let id = 0;
  const waits = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waits.has(msg.id)) {
      const {res, rej} = waits.get(msg.id);
      waits.delete(msg.id);
      msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
    }
  });
  return (method, params = {}, sessionId) => new Promise((res, rej) => {
    const mid = ++id;
    waits.set(mid, {res, rej});
    ws.send(JSON.stringify({id: mid, method, params, sessionId}));
  });
}

try {
  const browserWs = await getWs();
  const bw = new WebSocket(browserWs);
  await new Promise(r => bw.addEventListener('open', r, {once: true}));
  const bsend = rpc(bw);
  const {targetId} = await bsend('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await bsend('Target.attachToTarget', {targetId, flatten: true});
  const send = (m, p) => bsend(m, p, sessionId);

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Fetch.enable', {patterns: [{urlPattern: '*website/*/check*', requestStage: 'Request'}]});

  // 自己接管事件，别用 rpc 的 waits
  bw.addEventListener('message', async (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method !== 'Fetch.requestPaused') return;
    const {requestId, request} = msg.params;
    const m = request.url.match(/website\/([^/]+)\/check/);
    const key = m ? m[1] : '';
    const body = {code: 0, data: MOCK[key] || {valid: false, nickname: '', vip: '', space: ''}};
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{name: 'Content-Type', value: 'application/json'}],
      body: Buffer.from(JSON.stringify(body)).toString('base64'),
    }).catch(() => {});
  });

  await send('Emulation.setDeviceMetricsOverride', {width: 1280, height: 1200, deviceScaleFactor: 1, mobile: false});
  await send('Page.navigate', {url: URL_});
  await sleep(2500);
  await send('Runtime.evaluate', {
    expression: `localStorage.setItem('catpaw_active_group','account');localStorage.setItem('catpaw_login_tab','pan');location.reload();`,
    awaitPromise: true,
  });
  await sleep(3200);
  if (process.argv[4]) {
    await send('Runtime.evaluate', {expression: process.argv[4], awaitPromise: true});
    await sleep(1500);
  }
  const {result} = await send('Runtime.evaluate', {expression: 'document.documentElement.scrollHeight', returnByValue: true});
  const full = Math.min(Math.max(Number(result.value) || 1200, 1200), 4000);
  await send('Emulation.setDeviceMetricsOverride', {width: 1280, height: full, deviceScaleFactor: 1, mobile: false});
  await sleep(500);
  const shot = await send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: true});
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('saved', OUT, fs.statSync(OUT).size, 'bytes, height', full);
  bw.close();
} catch (e) {
  console.error('ERR', e.message);
} finally {
  child.kill();
  setTimeout(() => process.exit(0), 300);
}
