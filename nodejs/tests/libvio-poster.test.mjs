import test from 'node:test';
import assert from 'node:assert/strict';
import {posterBase} from '../src/spider/video/libvio.js';

test('libvio posterBase 在回环监听下返回 127.0.0.1，忽略局域网 Host', () => {
    // KoreplayPC 实际场景：底层监听 127.0.0.1，请求 Host 却是本机局域网 IP
    assert.equal(
        posterBase({
            headers: {host: '192.168.1.93:59233'},
            server: {server: {address: () => ({address: '127.0.0.1', port: 59233})}, prefix: '/spider/libvio/3'},
        }),
        'http://127.0.0.1:59233',
    );
    // 宿主封装导致 address() 不可用：私网 Host 同样归一，端口从 Host 取
    assert.equal(
        posterBase({
            headers: {host: '192.168.1.93:59233'},
            server: {prefix: '/spider/libvio/3'},
        }),
        'http://127.0.0.1:59233',
    );
    // 回环 Host + x-forwarded-proto: https 时本机明文服务仍强制 http
    assert.equal(
        posterBase({
            headers: {host: '127.0.0.1:53546', 'x-forwarded-proto': 'https'},
            server: {address: () => ({address: '127.0.0.1', port: 53546})},
        }),
        'http://127.0.0.1:53546',
    );
});

test('libvio posterBase 在对外监听（0.0.0.0）下保留局域网地址，兼容手机/电视端', () => {
    assert.equal(
        posterBase({
            headers: {host: '192.168.1.93:9988'},
            server: {server: {address: () => ({address: '0.0.0.0', port: 9988})}, prefix: '/spider/libvio/3'},
        }),
        'http://192.168.1.93:9988',
    );
});
