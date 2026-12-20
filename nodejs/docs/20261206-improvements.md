# 2026-12-06 五项改进（记录与用法）

改动前的文件都备份为 `*.bak-20261206-<主题>`，放在各自原目录。

## 1. `/config` 与 `/full-config` 共用一套取数逻辑

- 新增 `src/util/site-list.js`：`buildVideoSiteList(sites, savedSites, {respectEnable})`，
  把「保存顺序 → 失效源跳过 → 新源追加到末尾 → 按分类分区重排 → 其他类归尾」收敛到一处。
- `src/router.js` 里的 `getConfig()` 与 `/config` 都改成调用它，差别只剩 `respectEnable`：
  `/full-config` 传 `false`（全量），`/config` 传 `true`（跳过 `enable === false`）。
- 新增 `tools/check-config-sites.mjs`（`npm run check:config-sites`，已挂到 `npm run build` 末尾）：
  用临时空库起 `dist/index.js`，分别请求两个接口比数量；数量不等、任一边为 0、
  或默认顺序表里出现 `enable` 字段，都会让构建失败。

  这正是 2026-12-05 那次导入无源的形状：`/full-config` 有源、`/config` 为 0。

## 2. 前端产物拆成独立静态文件：本轮评估后跳过

结论：**暂不可行**，未改构建方式，`index.js` 仍是单文件内联 bundle。

理由（都是可核对的观察，不是猜测）：

1. 宿主导入契约是「唯一 `index.js` 所在目录 + 同层 `index.config.js` 与两个 `.md5`」，
   `manifest.json` 只记录一个 `indexMd5`（对应 `index.js`），没有表达额外静态资源的字段。
2. 当前包目录里除四个文件外的东西（`manifest.json`、`package.json`、`history.json`、
   `*.db.json`、`.cache`）都是宿主或服务在运行时写的，不能证明「ZIP 里的额外文件会被解压出来」。
3. 宿主的 `data/app.so` 里能看到 `ZipDecoder`，说明它确实会解压 ZIP；
   但解压后是保留全部条目还是只取四个文件，从外部无法确认。
4. 验证这一点需要往 `packages` 目录导入一个带额外静态文件的测试包，
   本轮明确要求不往 Arcane 的 packages 写，故未做。风险不对称：
   猜错的话配置中心会整页 404（`index.js` 引用了不存在的资源），比 16MB 严重得多。

以后要推进，按这个顺序验：

- 做一个测试包：`dist/` 四件套 + `assets/probe.txt`，导入后看包目录里是否存在 `assets/probe.txt`；
- 存在 → 让 `esbuild-website.js` 输出独立静态文件，`src/website/index.js` 用
  `fastify.get('/assets/*')` 从包目录读取（服务本身有 `fs` 权限，`NODE_PATH` 就指向包目录）；
- 不存在 → 维持内联，或改成宿主侧支持的形式。

## 3. 同步脚本

`tools/sync-package.mjs`（`npm run sync:package -- --target "<包目录>"`）：

- 只复制 `PKG_FILES` 四个文件；`*.db.json` 永不进包，也不动目标里已有的库；
- 覆盖前把目标文件备份成 `.bak-<日期>-sync`（重名自动加序号）；
- 复制后重算目标文件 md5，与包里的 `.md5` 不一致直接报错退出；
- 版本回写到目标 `package.json` 的 `version`（宿主写的 `type` 保留），版本没变就不动文件；
- `--dry-run` 只打印计划；`--bump patch|minor|major` 递增版本；`--from` 换产物目录。

测试用临时目录跑过，没有写入 `packages`。

## 4. 打包不再带数据库

- `tools/package-files.mjs` 定义唯一产物清单 `PKG_FILES`，并提供 `cleanDist()`；
- `esbuild-config.js` 构建收尾调用 `cleanDist('dist')`：删掉 dist 里残留的 `*.db.json`
  与 `.bak-*`，报告不在清单里的其它文件（只报告不删）；
- 同步脚本只认清单，数据库由服务首次启动时按 `NODE_PATH` 生成；
- `check:config-sites` 额外断言默认顺序表（`index.config.js` 的 `sites.list`）不含 `enable` 字段，
  避免它被当成「已保存列表」去过滤。

## 5. 配置中心站源管理

- 搜索、分类分区、分组折叠、单源测速在上一轮 UI 改造里已经有了，本轮补的是缺的两项：
- **批量启停**：每个分组标题右侧「全开 / 全关」，工具栏「全部启用 / 全部停用」
  （作用范围 = 当前分类筛选 + 搜索命中的源；全部停用走一次确认）。改动沿用「改动即保存」写回 `/sites/list`。
- **按类型分组**：工具栏左侧「按分类 / 按类型」切换。按类型用站源声明的 `type` 字段分组。
  实测当前 65 个源里 64 个是 `type 3`、1 个 `type 4`，所以这个视图基本只有一组；
  日常还是用「按分类」。该视图下拖拽会改分类而不是类型，已禁用拖拽。
