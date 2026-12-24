/**
 * P2 第3批第一小片：/ky-hot 路由从 router.js 抽到 src/ky-hot.js 后的行为护栏。
 * 全部使用假上游（注入 httpClient），不访问真实 ky.live。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerKyHot} from '../src/ky-hot.js';

/** 捕获路由 handler 的假 fastify */
function captureHandler(httpClient) {
    let handler = null;
    const fastify = {
        get(path, fn) {
            assert.equal(path, '/ky-hot');
            handler = fn;
        },
    };
    registerKyHot(fastify, httpClient);
    assert.equal(typeof handler, 'function');
    return handler;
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

async function call(handler, query) {
    const reply = fakeReply();
    await handler({query}, reply);
    return reply;
}

test('ky-hot 缺 sd 返回 400 且不请求上游', async () => {
    let calls = 0;
    const handler = captureHandler({
        async get() {
            calls += 1;
            throw new Error('不应被调用');
        },
    });
    const reply = await call(handler, {});
    assert.equal(reply.statusCode, 400);
    assert.deepEqual(reply.body, {error: 'missing sd param'});
    assert.equal(calls, 0);
});

test('ky-hot sd 格式错误返回 400 且不请求上游', async () => {
    let calls = 0;
    const handler = captureHandler({
        async get() {
            calls += 1;
            throw new Error('不应被调用');
        },
    });
    const reply = await call(handler, {sd: 'not-a-date'});
    assert.equal(reply.statusCode, 400);
    assert.deepEqual(reply.body, {error: 'invalid sd format'});
    assert.equal(calls, 0);
});

test('ky-hot 当天有数据直接返回，第二次命中缓存不重复请求', async () => {
    const calls = [];
    const handler = captureHandler({
        async get(url, config) {
            calls.push({url, config});
            return {data: {status: true, data: [{title: '热门'}]}};
        },
    });
    const first = await call(handler, {sd: '2026-12-24'});
    assert.equal(first.statusCode, 200);
    assert.equal(first.headers['Cache-Control'], 'no-store');
    assert.deepEqual(first.body, {status: true, data: [{title: '热门'}], used_sd: '2026-12-24'});
    // 上游请求形状与抽出前一致：URL、默认 vt/plt、请求头、超时
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://www.ky.live/api/fullhot');
    assert.deepEqual(calls[0].config.params, {vt: 2, sd: '2026-12-24', plt: 0});
    assert.deepEqual(calls[0].config.headers, {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.ky.live/pc.html',
        Accept: 'application/json, text/plain, */*',
    });
    assert.equal(calls[0].config.timeout, 8000);

    const second = await call(handler, {sd: '2026-12-24'});
    assert.equal(second.statusCode, 200);
    assert.equal(second.headers['Cache-Control'], 'no-store');
    assert.deepEqual(second.body, first.body);
    assert.equal(calls.length, 1, '缓存命中不应再请求上游');
});

test('ky-hot 当天无数据时向前回溯到最近有数据的一天', async () => {
    const seen = [];
    const handler = captureHandler({
        async get(_url, config) {
            seen.push(config.params.sd);
            if (config.params.sd === '2026-12-22') {
                return {data: {status: true, data: [{title: '前天热门'}]}};
            }
            return {data: {status: true, data: null}};
        },
    });
    const reply = await call(handler, {sd: '2026-12-24', vt: '3', plt: '1'});
    assert.equal(reply.statusCode, 200);
    assert.deepEqual(seen, ['2026-12-24', '2026-12-23', '2026-12-22']);
    assert.equal(reply.body.used_sd, '2026-12-22');
    assert.deepEqual(reply.body.data, [{title: '前天热门'}]);
});

test('ky-hot 7 天都无数据且无错误时返回空列表', async () => {
    const seen = [];
    const handler = captureHandler({
        async get(_url, config) {
            seen.push(config.params.sd);
            return {data: {status: true, data: []}};
        },
    });
    const reply = await call(handler, {sd: '2026-12-24'});
    assert.equal(reply.statusCode, 200);
    assert.equal(reply.headers['Cache-Control'], 'no-store');
    assert.deepEqual(reply.body, {status: true, message: '', data: [], used_sd: '2026-12-18'});
    assert.equal(seen.length, 7);
    assert.equal(seen[0], '2026-12-24');
    assert.equal(seen[6], '2026-12-18');
});

test('ky-hot 7 天回退均失败返回 502 并带最后一次错误', async () => {
    const seen = [];
    const handler = captureHandler({
        async get(_url, config) {
            seen.push(config.params.sd);
            throw new Error(`上游失败 ${config.params.sd}`);
        },
    });
    const reply = await call(handler, {sd: '2026-12-24'});
    assert.equal(reply.statusCode, 502);
    assert.deepEqual(reply.body, {error: 'ky.live 7天回退均失败', message: '上游失败 2026-12-18'});
    assert.equal(seen.length, 7);
});
