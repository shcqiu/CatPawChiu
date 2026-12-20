// 真实鼠标点击某个元素并截图（验证下拉框等交互）
// node tools/click-shot.mjs <url> <out.png> <selector> [nth] [tabIndex]
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL_ = process.argv[2];
const OUT = process.argv[3];
const SEL = process.argv[4];
const NTH = Number(process.argv[5] || 0);
const TAB = process.argv[6] === undefined ? null : Number(process.argv[6]);
const PORT = 9334;
const profile = path.join(process.env.TEMP || '.', 'edge-click-profile');

const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,900', '--hide-scrollbars', 'about:blank',
], {stdio: 'ignore'});
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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
  let wsUrl;
  for (let i = 0; i < 60; i++) {
    try {
      const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      wsUrl = j.webSocketDebuggerUrl;
      break;
    } catch { await sleep(300); }
  }
  const bw = new WebSocket(wsUrl);
  await new Promise(r => bw.addEventListener('open', r, {once: true}));
  const bsend = rpc(bw);
  const {targetId} = await bsend('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await bsend('Target.attachToTarget', {targetId, flatten: true});
  const send = (m, p) => bsend(m, p, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', {url: URL_});
  await sleep(2500);

  const evalJs = async (expression) => {
    const r = await send('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true});
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result?.value;
  };

  if (TAB !== null) await evalJs(`document.querySelectorAll('.bottom-nav-item')[${TAB}]?.click()`);
  await sleep(1200);

  const rect = await evalJs(`(()=>{const el=document.querySelectorAll('${SEL}')[${NTH}]; if(!el) return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height}})()`);
  if (!rect) throw new Error('找不到元素 ' + SEL);
  console.log('click at', rect);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', {type, x: rect.x, y: rect.y, button: 'left', clickCount: 1});
    await sleep(60);
  }
  await sleep(900);

  // 可选：展开后再点第 N 个下拉选项（真实鼠标）
  if (process.env.OPTCLICK !== undefined) {
    const i = Number(process.env.OPTCLICK);
    const r2 = await evalJs(`(()=>{const el=document.querySelectorAll('.ant-select-item-option')[${i}]; if(!el) return null; const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    if (r2) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', {type, x: r2.x, y: r2.y, button: 'left', clickCount: 1});
        await sleep(60);
      }
      await sleep(900);
    } else {
      console.log('没找到下拉选项, 当前选项数:', await evalJs('document.querySelectorAll(".ant-select-item-option").length'), 'dropdown:', await evalJs('document.querySelectorAll(".ant-select-dropdown").length'));
    }
  }

  const shot = await send('Page.captureScreenshot', {format: 'png', captureBeyondViewport: false,
    clip: {x: 0, y: 0, width: 1280, height: 900, scale: 1}});
  fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'));
  console.log('saved', OUT);
  bw.close();
} catch (e) {
  console.error('ERR', e.message);
} finally {
  child.kill();
  setTimeout(() => process.exit(0), 300);
}
