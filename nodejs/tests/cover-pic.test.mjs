import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanCoverUrl, resolveCoverPic} from '../src/spider/video/dyxs2.js';

const fakeReq = {
    headers: {host: '192.168.1.10:9988'},
    server: {prefix: '/spider/huban/3'},
};

test('cleanCoverUrl 剥离豆瓣非标准 ?@Referer 后缀与实体转义', () => {
    const raw = 'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2926371782.jpg?@Referer=https://servicewechat.com/wx/page-frame.html@User-Agent=Mozilla/5.0 (Windows NT 6.1)';
    assert.equal(cleanCoverUrl(raw), 'https://img3.doubanio.com/view/photo/s_ratio_poster/public/p2926371782.jpg');
    assert.equal(cleanCoverUrl('//img.example.com/a.jpg?x=1&amp;y=2'), 'https://img.example.com/a.jpg?x=1&y=2');
});

test('cleanCoverUrl 处理 /空 拼接脏数据、代理壳与占位图', () => {
    const kong = '/空https://img.ffzy888.com/https://img.ffzy888.com/upload/vod/20240701-1/abc.jpg';
    assert.equal(cleanCoverUrl(kong), 'https://img.ffzy888.com/upload/vod/20240701-1/abc.jpg');
    const wrapped = '/img.php?url=' + encodeURIComponent('https://img.example.com/cover/1.jpg');
    assert.equal(cleanCoverUrl(wrapped), 'https://img.example.com/cover/1.jpg');
    assert.equal(cleanCoverUrl('/template/DYXS2/static/picture/loading.png'), '');
    assert.equal(cleanCoverUrl(''), '');
});

test('resolveCoverPic 分流：xinlangtupian 换直连镜像，豆瓣与坏图床走本地代理', () => {
    assert.equal(
        resolveCoverPic(fakeReq, 'https://xinlangtupian.com/cover/ead56c54b016a582ea7fa4a82751d3b3.jpg', '片名'),
        'https://image.maimn.com/cover/ead56c54b016a582ea7fa4a82751d3b3.jpg',
    );
    // 直连正常图床保持直链
    assert.equal(
        resolveCoverPic(fakeReq, 'https://image.maimn.com/cover/abc.jpg', '片名'),
        'https://image.maimn.com/cover/abc.jpg',
    );
    // 豆瓣防盗链走本地 /poster，且能解出干净 URL 和片名
    const douban = resolveCoverPic(fakeReq, 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1.jpg?@Referer=x', '新聊斋');
    const du = new URL(douban);
    assert.equal(du.pathname, '/spider/huban/3/poster');
    assert.equal(Buffer.from(du.searchParams.get('u'), 'base64url').toString('utf8'), 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1.jpg');
    assert.equal(du.searchParams.get('t'), '新聊斋');

    // 完全无封面但有片名：给出带 t 的补图代理地址；无片名才回空
    const emptyWithTitle = resolveCoverPic(fakeReq, '', '蓝色禁区：凪');
    assert.ok(new URL(emptyWithTitle).pathname.endsWith('/poster'));
    assert.equal(resolveCoverPic(fakeReq, '', ''), '');
});
