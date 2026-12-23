import path from 'path'
import { getIPAddress } from '../util/network.js'

/**
 * 内置弹幕服务（移植自开源项目 huangxd-/danmu_api）的默认配置。
 *
 * 覆盖优先级从低到高：
 *   1. 这里的默认值
 *   2. index.config.js 的 danmu.service
 *   3. 环境变量（DANMU_API_PORT / DANMU_HOST / DANMU_SERVICE_TOKEN ...）
 *   4. 配置端写进 DB 的 /danmu/service（App 里改完即生效，重启后仍保留）
 *
 * 上游那套 9321 + TOKEN=87654321 的用法照旧可用，只是端口/令牌/上游源/缓存目录都不再写死。
 */
export const DANMU_SERVICE_DEFAULTS = {
    enabled: true,
    // 对外端口：0 = 只挂在主服务（9988）上；>0 额外单独监听该端口，兼容老的 9321 用法
    port: 0,
    // 对外地址里的 host：多网卡机器自动探测不准时手填（例如 192.168.1.9 或域名）
    host: '',
    // 访问令牌，对应上游 TOKEN
    token: '87654321',
    // 第三方弹幕服务器，对应上游 OTHER_SERVER
    otherServer: 'https://api.danmu.icu',
    // 上游源顺序，对应上游 SOURCE_ORDER
    sourceOrder: 'douban,360,renren,hanjutv',
    // 搜索/弹幕结果缓存时长（分钟），对应上游 SEARCH_CACHE_MINUTES / COMMENT_CACHE_MINUTES
    searchCacheMinutes: 3,
    commentCacheMinutes: 3,
    // 文件缓存开关，对应上游 LOCAL_CACHE_ENABLED
    localCacheEnabled: true,
    // 缓存目录：空 = <NODE_PATH|.>/.cache/danmu
    cacheDir: '',
    // 限流：1 分钟内最大请求次数，0 = 不限流。
    // 上游默认 3 次/分钟是给公网部署防滥用用的；本机内置服务要供自动推送 + 手动点选 + 多集切换，
    // 且都走 127.0.0.1 同一个桶，3 次会立刻触发 429 打断自动推送，故默认放开。
    rateLimitMaxRequests: 0,
}

const toBool = (value, fallback) => {
    if (value === undefined || value === null || value === '') return fallback
    if (typeof value === 'boolean') return value
    const text = String(value).trim().toLowerCase()
    if (['1', 'true', 'yes', 'on', 'enabled'].includes(text)) return true
    if (['0', 'false', 'no', 'off', 'disabled'].includes(text)) return false
    return fallback
}

const toInt = (value, fallback, min, max) => {
    const num = Number(value)
    if (!Number.isFinite(num)) return fallback
    const int = Math.trunc(num)
    if (int < min) return min
    if (int > max) return max
    return int
}

/** 缓存目录：没配就落到宿主数据目录（NODE_PATH）下的 .cache/danmu，不写进程 cwd */
export const resolveCacheDir = (cacheDir) => {
    const custom = String(cacheDir || '').trim()
    if (custom) return path.resolve(custom)
    return path.resolve(process.env.NODE_PATH || '.', '.cache', 'danmu')
}

/**
 * 归一化配置：任何来源（配置文件 / DB / 环境变量）都从这里过一遍，
 * 保证下游拿到的一定是布尔/整数，不会因为配置端填了字符串就崩。
 */
export const normalizeServiceConfig = (raw = {}, env = process.env) => {
    const merged = {...DANMU_SERVICE_DEFAULTS, ...(raw || {})}
    // 环境变量按上游命名覆盖，方便不打开配置页也能临时调
    if (env.DANMU_API_PORT !== undefined && env.DANMU_API_PORT !== '') merged.port = env.DANMU_API_PORT
    if (env.DANMU_HOST) merged.host = env.DANMU_HOST
    if (env.DANMU_SERVICE_TOKEN) merged.token = env.DANMU_SERVICE_TOKEN
    if (env.OTHER_SERVER) merged.otherServer = env.OTHER_SERVER
    if (env.SOURCE_ORDER) merged.sourceOrder = env.SOURCE_ORDER
    if (env.DANMU_CACHE_DIR) merged.cacheDir = env.DANMU_CACHE_DIR
    if (env.LOCAL_CACHE_ENABLED !== undefined) merged.localCacheEnabled = env.LOCAL_CACHE_ENABLED
    if (env.RATE_LIMIT_MAX_REQUESTS !== undefined && env.RATE_LIMIT_MAX_REQUESTS !== '') {
        merged.rateLimitMaxRequests = env.RATE_LIMIT_MAX_REQUESTS
    }

    return {
        enabled: toBool(merged.enabled, DANMU_SERVICE_DEFAULTS.enabled),
        port: toInt(merged.port, 0, 0, 65535),
        host: String(merged.host || '').trim(),
        token: String(merged.token ?? '').trim(),
        otherServer: String(merged.otherServer || '').trim(),
        sourceOrder: String(merged.sourceOrder || '').trim(),
        searchCacheMinutes: toInt(merged.searchCacheMinutes, 3, 1, 120),
        commentCacheMinutes: toInt(merged.commentCacheMinutes, 3, 1, 120),
        localCacheEnabled: toBool(merged.localCacheEnabled, true),
        cacheDir: resolveCacheDir(merged.cacheDir),
        rateLimitMaxRequests: toInt(merged.rateLimitMaxRequests, 0, 0, 50),
    }
}

/** 同步版本：/config、/danmu-proxy 这些热路径上不能为了读配置去 await */
export const getServiceConfigSync = (server) =>
    normalizeServiceConfig(server?.config?.danmu?.service || {})

/** 异步版本：DB 里的 /danmu/service 优先于 index.config.js */
export const getServiceConfig = async (server) => {
    let fromDb = {}
    try {
        fromDb = (await server?.db?.getObjectDefault('/danmu/service', {})) || {}
    } catch (e) {
        // DB 还没准备好就退回配置文件
    }
    return normalizeServiceConfig({...(server?.config?.danmu?.service || {}), ...(fromDb || {})})
}

/** 交给上游 worker 的 env：不污染宿主 process.env 里的同名变量（TOKEN 太常见） */
export const buildHandlerEnv = (cfg) => ({
    ...process.env,
    TOKEN: cfg.token,
    OTHER_SERVER: cfg.otherServer,
    SOURCE_ORDER: cfg.sourceOrder,
    LOCAL_CACHE_ENABLED: String(cfg.localCacheEnabled),
    SEARCH_CACHE_MINUTES: String(cfg.searchCacheMinutes),
    COMMENT_CACHE_MINUTES: String(cfg.commentCacheMinutes),
    DANMU_CACHE_DIR: cfg.cacheDir,
    RATE_LIMIT_MAX_REQUESTS: String(cfg.rateLimitMaxRequests),
})

/** 主服务实际监听端口；注册阶段还没 listen，所以这里必须带兜底 */
export const getMainServerPort = (server) => {
    try {
        const info = server?.server?.address?.()
        if (info && typeof info === 'object' && info.port) return info.port
    } catch (e) {
        // 未监听时 address() 返回 null
    }
    // 宿主的 server.address() 直接读 this.server.address().port，listen 之前会抛；
    // 它抛出的异常不能冒到调用方，否则启动阶段就会被判成「服务起不来」
    try {
        const fallback = server?.address?.()
        if (fallback && fallback.port) return Number(fallback.port)
    } catch (e) {
        // 还没 listen，交给下面的兜底
    }
    return Number(process.env.DEV_HTTP_PORT) || 9988
}

/** 给播放器用的对外地址：优先配置里手填的 host，否则探测本机局域网地址 */
export const getServiceBaseUrl = (cfg, server) => {
    const host = cfg?.host || getIPAddress()
    const port = cfg?.port > 0 ? cfg.port : getMainServerPort(server)
    return `http://${host}:${port}`
}

/** 服务自己访问自己用回环地址：跨设备不可达时（防火墙/多网卡）也不会自断 */
export const getServiceLoopbackUrl = (cfg, server) =>
    `http://127.0.0.1:${cfg?.port > 0 ? cfg.port : getMainServerPort(server)}`
