/**
 * JavRate Cloudflare 桥接客户端
 *
 * www.javrate.com 启用了 Cloudflare Managed Challenge，Node 原生 TLS 指纹（含 http2 / axios）
 * 一律 403；curl_cffi 模拟 Chrome TLS 指纹可直接 200。这里惰性拉起内嵌的 Python 桥接脚本
 * （写到 %LOCALAPPDATA%/CatPawOpen/，避免 CJS 单文件 bundle 里 import.meta.url 不可用），
 * Node 侧通过 127.0.0.1 复用同一个浏览器指纹会话。
 *
 * 若运行环境没有 curl_cffi，bridge 启动时会自动 pip install 一次；缺失 Python 时：
 * 请求直接失败（不影响其它站源）。
 */
import {spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import axios from 'axios';

const PORT = 19198;
const BASE = `http://127.0.0.1:${PORT}`;
const SITE = 'https://www.javrate.com';

const BRIDGE_CODE = `"""JavRate Cloudflare bridge (managed by CatPawOpen)."""
import base64
import json
import subprocess
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 19198
ALLOW_HOSTS = {'www.javrate.com', 'javrate.com'}

try:
    from curl_cffi import requests
except ImportError:
    subprocess.check_call([sys.executable, '-m', 'pip', 'install', 'curl_cffi', '-q'])
    from curl_cffi import requests

SESSION = requests.Session(impersonate='chrome')


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def _json(self, code, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path == '/ping':
            return self._json(200, {'ok': True})
        return self._json(404, {'error': 'not found'})

    def do_POST(self):
        if self.path != '/fetch':
            return self._json(404, {'error': 'not found'})
        try:
            n = int(self.headers.get('Content-Length') or 0)
            body = json.loads(self.rfile.read(n) or b'{}')
            url = str(body.get('url') or '')
            parsed = urlparse(url)
            host = parsed.hostname or ''
            if parsed.scheme != 'https' or (host not in ALLOW_HOSTS and not host.endswith('.avking.xyz')):
                return self._json(403, {'error': 'host not allowed'})
            headers = body.get('headers') or {}
            if isinstance(headers, dict):
                headers = {str(k): str(v) for k, v in headers.items()}
            timeout = min(45, max(3, float(body.get('timeout') or 20)))
            r = SESSION.request(
                body.get('method') or 'GET', url,
                headers=headers, timeout=timeout, allow_redirects=True,
            )
            as_base64 = bool(body.get('base64'))
            payload = (
                base64.b64encode(r.content).decode('ascii')
                if as_base64 else r.content.decode('utf-8', 'replace')
            )
            return self._json(200, {
                'status': r.status_code,
                'url': str(r.url),
                'data': payload,
                'base64': as_base64,
            })
        except Exception as e:
            return self._json(502, {'error': str(e)})


if __name__ == '__main__':
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
`;

const PY_CANDIDATES = [
  process.env.JAVRATE_PYTHON,
  'C:/Python/Python313/python.exe',
  'C:/Users/Qiu/.workbuddy/binaries/python/versions/3.13.12/python.exe',
  'python',
].filter(Boolean);

let child = null;
let starting = null;

function findPython() {
  return PY_CANDIDATES.find((p) => p === 'python' || existsSync(p));
}

function bridgePath() {
  const dir = process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'CatPawOpen')
    : path.join(tmpdir(), 'CatPawOpen');
  try { mkdirSync(dir, {recursive: true}); } catch { /* use tmpdir */ }
  const file = path.join(dir, 'javrate-cf-bridge.py');
  try {
    if (!existsSync(file) || readFileSync(file, 'utf8') !== BRIDGE_CODE) {
      writeFileSync(file, BRIDGE_CODE, 'utf8');
    }
  } catch (e) {
    console.warn('[javrate-cf] 写入桥接脚本失败:', e?.message || e);
    return '';
  }
  return file;
}

async function ping() {
  try {
    const r = await axios.get(`${BASE}/ping`, {timeout: 800, proxy: false});
    return r.status === 200;
  } catch {
    return false;
  }
}

async function ensureBridge() {
  if (await ping()) return true;
  if (starting) return starting;
  starting = (async () => {
    const py = findPython();
    if (!py) {
      console.warn('[javrate-cf] 未找到 Python，无法启动 Cloudflare 桥接');
      return false;
    }
    const file = bridgePath();
    if (!file) return false;
    try {
      child = spawn(py, [file, String(PORT)], {stdio: 'ignore', windowsHide: true});
      child.unref();
      child.on('exit', () => { child = null; });
    } catch (e) {
      console.warn('[javrate-cf] 启动失败:', e?.message || e);
      return false;
    }
    for (let i = 0; i < 90; i++) {
      if (await ping()) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    console.warn('[javrate-cf] 桥接服务就绪超时');
    return false;
  })();
  try {
    return await starting;
  } finally {
    starting = null;
  }
}

async function stopBridge() {
  if (child) {
    try { child.kill(); } catch { /* ignore */ }
    child = null;
  }
}

/**
 * 通过桥接请求 javrate 页面（自动跟随跳转、复用 cookie）
 * @param {string} pathOrUrl 相对路径或绝对 URL
 * @param {Object} [options]
 * @returns {Promise<{data:string,status:number,url:string}>}
 */
export async function fetchPage(pathOrUrl, options = {}) {
  const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : `${SITE}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
  const payload = {
    url,
    method: options.method || 'GET',
    headers: options.headers || {},
    timeout: options.timeout || 20,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!(await ensureBridge())) throw new Error('javrate-cf bridge unavailable');
    try {
      const r = await axios.post(`${BASE}/fetch`, payload, {
        timeout: (payload.timeout + 5) * 1000,
        proxy: false,
      });
      const d = r.data || {};
      if (d.status >= 200 && d.status < 300) return {data: String(d.data || ''), status: d.status, url: d.url || url};
      if (attempt === 0 && d.error) {
        await stopBridge();
        continue;
      }
      return {data: String(d.data || ''), status: Number(d.status) || 502, url: d.url || url};
    } catch (e) {
      if (attempt === 0) {
        await stopBridge();
        continue;
      }
      throw e;
    }
  }
  throw new Error('javrate-cf request failed');
}

export {stopBridge};
export default {fetchPage, stopBridge};
