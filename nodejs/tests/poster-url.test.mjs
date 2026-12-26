import test from 'node:test';
import assert from 'node:assert/strict';
import {defaultPosterUrl} from '../src/util/poster-asset.js';
import {resolveCoverPic} from '../src/spider/video/dyxs2.js';

test('defaultPosterUrl 把内网 IP / 0.0.0.0 归一为 127.0.0.1，避免客户端请求局域网地址失败', () => {
    // KoreplayPC 实际场景：request.server 无 address()，Host 带本机局域网 IP
    const lan = {
        headers: {host: '192.168.1.93:59233'},
        server: {prefix: '/spider/huajuan/3'},
    };
    assert.equal(defaultPosterUrl(lan, '/poster'), 'http://127.0.0.1:59233/spider/huajuan/3/poster');

    // fastify address().url 返回内网 IP 或 0.0.0.0 时同样归一
    assert.equal(
        defaultPosterUrl({
            headers: {host: '192.168.1.93:59233'},
            server: {address: () => ({url: 'http://192.168.1.93:59233', port: 59233}), prefix: '/spider/huajuan/3'},
        }, '/poster'),
        'http://127.0.0.1:59233/spider/huajuan/3/poster',
    );
    assert.equal(
        defaultPosterUrl({
            headers: {host: '0.0.0.0:9988'},
            server: {address: () => ({url: 'http://0.0.0.0:9988', port: 9988}), prefix: '/spider/huban/3'},
        }, '/poster'),
        'http://127.0.0.1:9988/spider/huban/3/poster',
    );

    // 回环地址保持不变；带 x-forwarded-proto: https 时本机明文服务仍强制 http
    assert.equal(
        defaultPosterUrl({
            headers: {host: '127.0.0.1:53546', 'x-forwarded-proto': 'https'},
            server: {prefix: '/spider/huajuan/3'},
        }, '/poster'),
        'http://127.0.0.1:53546/spider/huajuan/3/poster',
    );

    // 公网域名（远程部署）保留原协议与主机名
    assert.equal(
        defaultPosterUrl({
            headers: {host: 'cat.example.com', 'x-forwarded-proto': 'https'},
            server: {},
        }, '/poster.jpg'),
        'https://cat.example.com/poster.jpg',
    );
});

test('resolveCoverPic 豆瓣代理地址下发 127.0.0.1 而非本机局域网 IP', () => {
    const req = {
        headers: {host: '192.168.1.93:59233'},
        server: {prefix: '/spider/huajuan/3'},
    };
    const url = resolveCoverPic(req, 'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2938311030.jpg?@Referer=x', '新聊斋');
    const u = new URL(url);
    assert.equal(u.hostname, '127.0.0.1');
    assert.equal(u.port, '59233');
    assert.equal(u.pathname, '/spider/huajuan/3/poster');
});
