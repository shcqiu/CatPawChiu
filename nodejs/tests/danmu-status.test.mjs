/**
 * P2 第3批第二小片：/danmu/last 与 /danmu/service 从 router.js 抽到
 * src/danmu-status.js 后的行为护栏。全部使用假配置，不用真实凭证、
 * 不访问真实上游；lastDanmu 是与 router.js 共享的单例，用例前后重置。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerDanmuStatus, lastDanmu, resetLastDanmu} from '../src/danmu-status.js';

/** 捕获路由 handler 的假 fastify */
function captureHandlers(deps) {
    const handlers = {};
    const fastify = {
        get(path, fn) {
            handlers[`GET ${path}`] = fn;
        },
        post(path, fn) {
            handlers[`POST ${path}`] = fn;
        },
    };
    registerDanmuStatus(fastify, deps);
    assert.deepEqual(Object.keys(handlers).sort(), [
        'GET /danmu/last',
        'GET /danmu/service',
        'POST /danmu/service',
    ]);
    return handlers;
}

/** 记录 code/header/send 的假 reply */
function fakeReply() {
    return {
        statusCode: 200,
        headers: {},
        body: undefined,
        code(n) {
            this.statusCode = n;
            return this;
        },
        header(name, value) {
            this.headers[name] = value;
            return this;
        },
        send(payload) {
            this.body = payload;
            return this;
        },
    };
}

async function call(handler, request = {}) {
    const reply = fakeReply();
    await handler({server: {fake: true}, ...request}, reply);
    return reply;
}

test('danmu/last 初始为空，共享状态写入后 GET 读回，重置后清空', async () => {
    resetLastDanmu();
    const handlers = captureHandlers({});
    const empty = await call(handlers['GET /danmu/last']);
    assert.equal(empty.statusCode, 200);
    assert.deepEqual(empty.body, {
        code: 0,
        data: {at: 0, name: '', episodeNumber: '', matched: '', sourceName: '', count: 0, error: ''},
    });

    // 模拟 router.js 里 /danmu-proxy 对同一单例的写入
    lastDanmu.at = 123456;
    lastDanmu.name = '假剧名';
    lastDanmu.episodeNumber = '3';
    lastDanmu.matched = '假剧名 · 第3集';
    lastDanmu.sourceName = '假源';
    lastDanmu.count = 42;
    const filled = await call(handlers['GET /danmu/last']);
    assert.equal(filled.body.code, 0);
    assert.equal(filled.body.data.name, '假剧名');
    assert.equal(filled.body.data.count, 42);

    resetLastDanmu();
    const cleared = await call(handlers['GET /danmu/last']);
    assert.deepEqual(cleared.body.data, {
        at: 0, name: '', episodeNumber: '', matched: '', sourceName: '', count: 0, error: '',
    });
});

test('danmu/service GET 返回注入的状态（令牌掩码原样透传）', async () => {
    let seenServer = null;
    const handlers = captureHandlers({
        getDanmuServiceStatus: (server) => {
            seenServer = server;
            return {running: true, port: 9321, token: 'ab****yz'};
        },
    });
    const reply = await call(handlers['GET /danmu/service']);
    assert.deepEqual(seenServer, {fake: true});
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.body, {code: 0, data: {running: true, port: 9321, token: 'ab****yz'}});
});

test('danmu/service POST 更新配置并回显保存提示，空 body 按 {} 传入', async () => {
    const fakeDb = {config: {port: 9321}};
    const calls = [];
    const handlers = captureHandlers({
        setDanmuServiceConfig: async (server, patch) => {
            calls.push({server, patch});
            fakeDb.config = {...fakeDb.config, ...patch};
            return fakeDb.config;
        },
    });

    const reply = await call(handlers['POST /danmu/service'], {body: {port: 9527}});
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(reply.body, {
        code: 0,
        data: {port: 9527},
        message: '已保存；端口与缓存目录的改动在下次启动后生效',
    });
    assert.deepEqual(fakeDb.config, {port: 9527});
    assert.deepEqual(calls[0].server, {fake: true});

    await call(handlers['POST /danmu/service'], {});
    assert.deepEqual(calls[1].patch, {});
});
