# 内置弹幕服务（移植自 huangxd-/danmu_api）

本项目自己就能提供弹幕能力，不再依赖「神秘本地」那种外挂包里的独立服务。
服务源码以**可读源码**形式放在 `src/danmu-service/`（上游 `huangxd-/danmu_api` 的 `danmu_api/` 目录，
去掉了 tests / 部署配置），接入层是本目录下的 4 个文件。

## 结构

| 文件 | 作用 |
| --- | --- |
| `config.js` | 配置归一化（配置文件 / DB / 环境变量）、缓存目录、对外地址计算 |
| `bridge.js` | 把上游 fetch 风格的 `handleRequestWithTrace(Request) → Response` 桥到 Fastify，另可起独立端口 |
| `service.js` | 启动/关闭、状态查询、`danmu.urls` 里的「内置」条目改写 |
| `bili.js` | `GET /bili-danmu`：B 站地址 → 分P cid → 弹幕 XML → 统一后处理 |

上游业务逻辑（匹配、各平台源、去重、屏蔽词、颜色/渐变、XML/JSON 输出）一行没改，只做了两处移植补丁：

1. `utils/cache-util.js`、`utils/bangumi-data-util.js`、`utils/local-danmu-store.js`、`utils/remote-table-util.js`
   的缓存目录改为优先读 `DANMU_CACHE_DIR`（打包后 `__dirname` / `cwd` 不一定可写）；
2. 无（其余文件与上游一致，便于将来对比升级）。

## 对外路由

挂在主服务（默认 9988）根路径，跨设备可直接访问：

- `GET /danmaku?name=<剧名>&episode=<集>`：搜索并返回候选条目（JSON）
- `GET /api/v2/fongmi/danmaku?name=&episode=[&format=xml]`：Fongmi/TVBox 兼容入口
- `GET /api/v2/search/episodes?anime=`：本项目 `/danmu-proxy` 自动匹配用
- `GET /api/v2/comment/{episodeId}?format=xml`、`GET /api/v2/comment?url=`
- `POST /api/v2/match`、`/api/v2/search/anime`、`/api/v2/bangumi/{id}` 等 `/api/v2/*`
- `GET /danmu/service`：服务状态（令牌掩码）；`POST /danmu/service`：改配置（写 DB，重启生效）
- `GET /danmu-proxy?name=&episodeNumber=`：原有播放侧入口，现在会优先用内置源
- `GET /bili-danmu?url=|cid=`：B 站弹幕直取

播放侧链路不变：`/detail`+`/play` 钩子注入 `data.extra.danmaku` → `/danmu-proxy` → 内置服务取 XML →
`transformDanmu` 后处理；手动推送仍走 `messageToDart` 的 `danmuPush`。

## 配置

`index.config.js` 的 `danmu.service`（也可写进 DB 的 `/danmu/service`，优先级更高；
环境变量 `DANMU_API_PORT` / `DANMU_HOST` / `DANMU_SERVICE_TOKEN` / `OTHER_SERVER` / `SOURCE_ORDER` /
`DANMU_CACHE_DIR` 会再覆盖一层）：

```js
danmu: {
    urls: [{address: `http://${danmuHost}:${danmuPort}`, name: '内置', builtin: true}],
    autoPush: true,
    service: {
        enabled: true,          // 关掉后不再挂路由，/config 里也会摘掉「内置」这条
        port: 0,                // 0 = 只挂主服务；>0 额外监听该端口（兼容老的 9321 用法）
        host: '',               // 对外地址里的 host，多网卡/域名时手填
        token: '87654321',      // 上游 TOKEN
        otherServer: 'https://api.danmu.icu',
        sourceOrder: 'douban,360,renren,hanjutv',
        searchCacheMinutes: 3,
        commentCacheMinutes: 3,
        localCacheEnabled: true,
        cacheDir: '',           // 空 = <NODE_PATH|.>/.cache/danmu
    },
}
```

## 排障

- `GET /danmu/service` 看 `enabled/error/baseUrl/loopbackUrl/cacheDir`；
- `GET /danmu/last` 看最近一次自动匹配结果；
- 播放器拉不到弹幕时先确认 `danmu.urls` 里的「内置」地址在播放设备上能打开 `/danmaku?name=…`。
