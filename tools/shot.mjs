// 用 Edge headless + CDP 截图配置页面
// 用法: node tools/shot.mjs <url> <out.png> [preScript] [height]
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL_ = process.argv[2] || 'http://127.0.0.1:9988/website/';
const OUT = process.argv[3] || 'F:/CatPawOpen-main/tools/shot.png';
const PRE = process.argv[4] || '';
const HEIGHT = Number(process.argv[5] || 1000);
const PORT = 9333;

const profile = path.join(process.env.TEMP || '.', 'edge-shot-profile');
const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  `--window-size=1280,${HEIGHT}`, '--hide-scrollbars',
  'about:blank',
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
  await send('Emulation.setDeviceMetricsOverride', {width: 1280, height: HEIGHT, deviceScaleFactor: 1, mobile: false});
  await send('Page.navigate', {url: URL_});
  await sleep(2500);
  if (PRE) {
    await send('Runtime.evaluate', {expression: PRE, awaitPromise: true, returnByValue: true});
    await sleep(1200);
  }
  const {result} = await send('Runtime.evaluate', {expression: 'document.documentElement.scrollHeight', returnByValue: true});
  const full = Math.min(Math.max(Number(result.value) || HEIGHT, HEIGHT), 4000);
  await send('Emulation.setDeviceMetricsOverride', {width: 1280, height: full, deviceScaleFactor: 1, mobile: false});
  await sleep(600);
  const shot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    ...(process.argv[6] ? (() => {
      const [x, y, width, height, scale] = process.argv[6].split(',').map(Number);
      return {clip: {x, y, width, height, scale: scale || 1}};
    })() : {}),
  });
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('saved', OUT, fs.statSync(OUT).size, 'bytes, height', full);
  bw.close();
} catch (e) {
  console.error('ERR', e.message);
} finally {
  child.kill();
  setTimeout(() => process.exit(0), 300);
}
