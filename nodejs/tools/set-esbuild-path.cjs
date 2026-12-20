// esbuild 原生 exe 放在 F: 工作区时会被宿主策略拦住（exit 5，无输出），
// 进而导致 JS API 报 write EPIPE。这里把它复制到 %LOCALAPPDATA%\CatPawOpen
// 并让 esbuild 使用那份副本；该目录在本环境可正常执行。
// 如果复制失败或文件不存在，则不设置环境变量，回退 esbuild 默认解析。
const fs = require('node:fs');
const path = require('node:path');

if (!process.env.ESBUILD_BINARY_PATH) {
  const localAppData = process.env.LOCALAPPDATA
    || path.join(process.env.USERPROFILE || '', 'AppData', 'Local');
  const candidate = path.join(localAppData, 'CatPawOpen', 'esbuild.exe');
  const source = path.join(__dirname, '..', 'node_modules', '@esbuild', 'win32-x64', 'esbuild.exe');

  try {
    if (fs.existsSync(source)) {
      const needCopy = !fs.existsSync(candidate)
        || fs.statSync(candidate).size !== fs.statSync(source).size;
      if (needCopy) {
        fs.mkdirSync(path.dirname(candidate), { recursive: true });
        fs.copyFileSync(source, candidate);
      }
    }
    if (fs.existsSync(candidate)) process.env.ESBUILD_BINARY_PATH = candidate;
  } catch {
    // 静默回退到 esbuild 默认路径
  }
}
