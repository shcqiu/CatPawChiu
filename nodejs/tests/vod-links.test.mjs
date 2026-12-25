import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVodLinks, normalizeDetailVodLinks} from '../src/util/pan.js';

test('buildVodLinks 输出 {name, url} 对象并只保留支持的网盘分享链接', () => {
    const list = buildVodLinks([
        'https://pan.quark.cn/s/abc123def456 提取码: 9k2p',
        'https://pan.quark.cn/s/abc123def456?pwd=xxxx', // 同一分享去重
        'https://www.example.com/page',
        'magnet:?xt=urn:btih:abcdef',
        {url: 'https://115cdn.com/s/swl123abc?password=CNMB'},
    ]);
    assert.equal(list.length, 2);
    assert.ok(list.every((x) => x && typeof x === 'object' && typeof x.name === 'string' && x.name && typeof x.url === 'string'));
    assert.ok(list[0].url.startsWith('https://pan.quark.cn/s/abc123def456'));
    assert.equal(list[0].password, '9k2p');
    assert.match(list[0].url, /[?&](password|pwd)=9k2p/);
    assert.match(list[1].url, /115cdn\.com\/s\/swl123abc/);
    assert.equal(list[1].password, 'CNMB');
});

test('normalizeDetailVodLinks 只补 vod_links，绝不改动 vod_play_from/vod_play_url', () => {
    const internalToken = '19477386_abc*token*eyJhbGci*12345';
    const untouched = {
        vod_id: '1',
        vod_play_from: '夸克无限#01',
        vod_play_url: `第01集$${internalToken}`,
    };
    const fromStrings = {
        vod_id: '2',
        vod_play_from: 'A$$$B',
        vod_play_url: '第1集$id1',
        vod_links: ['https://pan.quark.cn/s/abcdef123456', 'https://www.alipan.com/s/xyz987654321'],
    };
    const fromPlayUrls = {
        vod_id: '3',
        vod_play_from: '夸克',
        vod_play_url: `第1集$https://pan.quark.cn/s/111aaa222bbb#第2集$https://pan.quark.cn/s/333ccc444ddd`,
    };
    const beforePlayUrls = [untouched.vod_play_url, fromStrings.vod_play_url, fromPlayUrls.vod_play_url];
    const data = {list: [untouched, fromStrings, fromPlayUrls]};

    assert.equal(normalizeDetailVodLinks(data), true);
    assert.equal(untouched.vod_links, undefined);
    assert.equal(fromStrings.vod_links.length, 2);
    assert.ok(fromStrings.vod_links.every((l) => l && typeof l.url === 'string'));
    assert.equal(fromPlayUrls.vod_links.length, 2);
    assert.deepEqual(
        [untouched.vod_play_url, fromStrings.vod_play_url, fromPlayUrls.vod_play_url],
        beforePlayUrls,
    );
    // 幂等：再跑一次不再产生改动
    assert.equal(normalizeDetailVodLinks(data), false);
});
