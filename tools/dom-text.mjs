// 读取配置页面 DOM 文本（验证站源列表 / 弹窗内容）
// 用法: node tools/dom-text.mjs <url> "<js expression>"
import {spawn} from 'node:child_process';
import path from 'node:path';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const URL_ = process.argv[2] || 'http://127.0.0.1:9988/website/';
const EXPR = process.argv[3] || 'document.body.innerText.slice(0,3000)';
const PORT = 9335;
const profile = path.join(process.env.TEMP || '.', 'edge-dom-profile');

const child = spawn(EDGE, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--window-size=1280,900', '--hide-scrollbars', 'about:blank',
], {stdio: 'ignore'});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await r.json();
      const page = list.find(x => x.type === 'page' && x.webSocketDebuggerUrl);
      if (page) return page.webSocketDebuggerUrl;
    } catch {}
    await sleep(300);
  }
  throw new Error('edge page not ready');
}

const ws = new WebSocket(await wsUrl());
let id = 0;
const waits = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waits.has(m.id)) { waits.get(m.id)(m); waits.delete(m.id); }
});
const send = (method, params) => new Promise((res) => {
  const i = ++id;
  waits.set(i, res);
  ws.send(JSON.stringify({id: i, method, params}));
});
await new Promise(r => ws.addEventListener('open', r));
await send('Page.enable', {});
await send('Runtime.enable', {});
await send('Page.navigate', {url: URL_});
await sleep(3500);
const r = await send('Runtime.evaluate', {expression: EXPR, awaitPromise: true, returnByValue: true});
const v = r?.result?.result?.value;
if (typeof v === 'string') console.log(v);
else console.log(JSON.stringify(r?.result ?? r, null, 2).slice(0, 2000));
ws.close();
child.kill();
process.exit(0);
