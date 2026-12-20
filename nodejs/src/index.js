import fastify from 'fastify';
import router, { resetRouterCaches } from './router.js';
import { JsonDB, Config } from 'node-json-db';
import axios from 'axios';
import website from "./website/index.js";
import {getIPAddress} from "./util/network.js";
import {getCache as getPansCache} from "./website/pans.js";

let server = null;
/** saveProfile 合并定时器：域名测速等场景会连续写 DB，不合并会刷出大量全量读 + RPC */
let saveProfileTimer = null;
let saveProfileDirty = false;
/** 快照按调用顺序排队：正在发送时又有新改动，不再像原先那样被直接丢弃 */
let saveProfileChain = Promise.resolve();

const flushSaveProfile = () => {
    saveProfileChain = saveProfileChain.then(async () => {
        if (!server) return;
        try {
            const allData = await server.db.getData('/');
            await server.messageToDart({
                action: 'saveProfile',
                opt: allData,
            });
            saveProfileDirty = false;
        } catch (e) {
            console.error('saveProfile failed:', e?.message || e);
        }
    });
    return saveProfileChain;
};

const scheduleSaveProfile = () => {
    saveProfileDirty = true;
    if (saveProfileTimer) return;
    saveProfileTimer = setTimeout(() => {
        saveProfileTimer = null;
        flushSaveProfile();
    }, 500);
};

/**
 * Start the server with the given configuration.
 *
 * Be careful that start will be called multiple times when
 * work with catvodapp. If the server is already running,
 * the stop will be called by engine before start, make sure
 * to return new server every time.
 *
 * @param {Map} config - the config of the server
 * @return {void}
 */
export async function start(config) {
    // 宿主 stop() 后快速再次 start()：清掉上一个实例留下的模块级缓存（spider/handler/弹幕映射）
    try { resetRouterCaches(); } catch (e) { console.error('[router] 重置缓存失败:', e?.message || e); }
    /**
     * @type {import('fastify').FastifyInstance}
     */
    server = fastify({
        serverFactory: catServerFactory,
        forceCloseConnections: true,
        // 日志默认关闭（初始化 pino 也要占启动时间），排障时设 CATPAW_LOG=1 再开
        logger: /^(1|true|debug|info|warn|error)$/i.test(String(process.env.CATPAW_LOG || '')),
        maxParamLength: 10240,
    });
    globalThis.messageToDart = server.messageToDart = async (data) => {
        try {
            // 整库快照里含 /credentials 与各站 Cookie，只能记动作名
            console.log('messageToDart', String(data?.action || ''));
            const port = catDartServerPort();
            if (port == 0) {
                return null;
            }
            const resp = await axios.post(`http://127.0.0.1:${port}/msg`, data);
            return resp.data;
        } catch (error) {
            console.error(error);
            return null;
        }
    };
    server.address = function () {
        const result = this.server.address();
        result.url = `http://${getIPAddress()}:${result.port}`;
        result.dynamic = 'js2p://_WEB_';
        return result;
    };
    server.addHook('onError', async (_request, _reply, error) => {
        console.error(error);
        if (!error.statusCode) error.statusCode = 500;
        return error;
    });
    server.stop = false;
    server.config = config;
    // 推荐使用NODE_PATH做db存储的更目录，这个目录在应用中清除缓存时会被清空
    server.db = new JsonDB(new Config((process.env['NODE_PATH'] || '.') + `/${DB_NAME}.db.json`, true, true, '/', true));
    let oldPush = server.db.push.bind(server.db);
    server.db.push = async (...args) => {
        let rs = await oldPush(...args);
        // 异步存储配置（500ms 内的多次写入合并成一次快照）
        scheduleSaveProfile();
        return rs
    }
    let oldDelete = server.db.delete.bind(server.db);
    server.db.delete = async (...args) => {
        let rs = await oldDelete(...args);
        // 异步存储配置
        scheduleSaveProfile();
        return rs
    }
    // 异步恢复配置
    server.messageToDart({
        action: 'queryProfile'
    })
      .then(allData => {
          if (allData && Object.keys(allData).length > 0) {
              oldPush('/', allData || {})
          }
      })
      .catch(e => console.error('queryProfile 恢复配置失败:', e?.message || e));
    server.register(router, {db: server.db, config});
    server.register(website, { prefix: '/website' });
    globalThis.Pans = await getPansCache(server)
    globalThis.getPanName = (key) => globalThis.Pans.find(pan => pan.key === key)?.name
    globalThis.getPanEnabled = (key) => globalThis.Pans.find(pan => pan.key === key)?.enable
    const startServer = (port, attempt = 0) => {
        server.listen({ port: process.env['DEV_HTTP_PORT'] || port, host: '0.0.0.0' }, (err, address) => {
            if (err) {
                console.error(err);
                if (err.code === 'EADDRINUSE') {
                    // 端口占用只向上找有限个，避免整段端口被占时空转到无穷
                    if (attempt >= 20) {
                        console.error(`Port ${port} 连续占用，已重试 ${attempt} 次，停止尝试`);
                        return;
                    }
                    console.log(`Port ${port} is already in use. Trying next available port...`);
                    startServer(port + 1, attempt + 1);
                }
            } else {
                console.log(`Server listening on ${address}`);
            }
        });
    }
    startServer(9988)
}

/**
 * Stop the server if it exists.
 *
 */
export async function stop() {
    // 把还没发出去的配置快照补发一次，避免宿主切换源时丢掉最后 500ms 内的改动；
    // 若正好有一次发送在途，等它结束后再补一次，保证最后一次写入不丢
    if (saveProfileTimer) {
        clearTimeout(saveProfileTimer);
        saveProfileTimer = null;
    }
    if (saveProfileDirty) {
        await flushSaveProfile();
    } else {
        await saveProfileChain;
    }
    if (server) {
        await server.close();
        server.stop = true;
    }
    server = null;
}
