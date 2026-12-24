import {getDanmuServiceStatus, setDanmuServiceConfig} from "./danmu/service.js";

/**
 * 弹幕状态/配置路由（P2 第3批从 router.js 原样抽出）：
 * GET /danmu/last、GET/POST /danmu/service。
 * 与 src/danmu/（内置弹幕服务实现）、src/danmu-service/（弹幕源）区分：
 * 这里只是 router 层的状态回显与配置转发，配置读写仍在 danmu/service.js。
 *
 * lastDanmu 是与 router.js 共享的模块级单例：/danmu-proxy 匹配时写入，
 * resetRouterCaches 重启时重置，GET /danmu/last 只读回显。
 * 抽出后仍是同一个对象引用，写入/重置/读取行为与抽出前一致。
 * deps 仅供测试注入假状态/假配置，生产默认仍是 danmu/service.js 的实现。
 */

/** 最近一次自动匹配弹幕的结果，供 /danmu/last 与配置页排查 */
export const lastDanmu = {
    at: 0,
    name: '',
    episodeNumber: '',
    matched: '',
    sourceName: '',
    count: 0,
    error: '',
};

export const resetLastDanmu = () => {
    lastDanmu.at = 0;
    lastDanmu.name = '';
    lastDanmu.episodeNumber = '';
    lastDanmu.matched = '';
    lastDanmu.sourceName = '';
    lastDanmu.count = 0;
    lastDanmu.error = '';
};

export function registerDanmuStatus(fastify, deps = {}) {
    const getStatus = deps.getDanmuServiceStatus || getDanmuServiceStatus;
    const setConfig = deps.setDanmuServiceConfig || setDanmuServiceConfig;

    fastify.get('/danmu/last', async (request, reply) => {
        reply.send({code: 0, data: lastDanmu})
    })

    // 内置弹幕服务的状态：配置页排障用（令牌只回显掩码）
    fastify.get('/danmu/service', async (request, reply) => {
        reply.send({code: 0, data: getStatus(request.server)})
    })

    // 改服务参数（端口/令牌/上游源/缓存目录）：写 DB 的 /danmu/service，重启后生效
    fastify.post('/danmu/service', async (request, reply) => {
        const next = await setConfig(request.server, request.body || {})
        reply.send({
            code: 0,
            data: next,
            message: '已保存；端口与缓存目录的改动在下次启动后生效',
        })
    })
}
