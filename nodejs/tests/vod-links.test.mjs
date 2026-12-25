import test from 'node:test';
import assert from 'node:assert/strict';
import {buildVodLinks, normalizeDetailVodLinks, panItemVodId, parsePanItemVodId} from '../src/util/pan.js';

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

test('buildVodLinks 清洗 ### 分隔残留，同时保留 139 网盘 hash 路由链接', () => {
    const dirty = buildVodLinks(['https://pan.quark.cn/s/7e34d08284e4#####?pwd=6666']);
    assert.equal(dirty.length, 1);
    assert.equal(new URL(dirty[0].url).pathname, '/s/7e34d08284e4');
    assert.equal(dirty[0].password, '6666');
    assert.ok(!dirty[0].url.includes('###'));

    const c139 = buildVodLinks(['https://yun.139.com/shareweb/#/w/i/2zwSpVMuTRYxx']);
    assert.equal(c139.length, 1);
    assert.ok(c139[0].url.includes('#/w/i/'));
});

test('panItemVodId / parsePanItemVodId 对齐神秘源 panitem://、pan115:// 列表盘检编码', () => {
    const quarkId = panItemVodId({url: 'https://pan.quark.cn/s/ad278b507253', title: '新聊斋', name: '新聊斋', pan: 'quark'});
    assert.ok(quarkId.startsWith('panitem://'));
    const decoded = parsePanItemVodId(quarkId);
    assert.equal(decoded.url, 'https://pan.quark.cn/s/ad278b507253');
    assert.equal(decoded.title, '新聊斋');
    assert.equal(decoded.pan, 'quark');

    const u115 = panItemVodId({url: 'https://115cdn.com/s/swl123abc?password=CNMB', title: '测试', pan: '115'});
    assert.ok(u115.startsWith('pan115://'));
    const p115 = parsePanItemVodId(u115);
    assert.equal(p115.url, 'https://115cdn.com/s/swl123abc?pwd=CNMB');
    assert.equal('password' in p115, false);

    // 多链接分组卡片保留完整 links 供 detail 还原，同时给原生盘检单条主 url
    const multi = parsePanItemVodId(panItemVodId({
        url: 'https://pan.quark.cn/s/aaa111', title: '组', links: ['https://pan.quark.cn/s/aaa111', 'https://pan.quark.cn/s/bbb222'],
    }));
    assert.deepEqual(multi.links, ['https://pan.quark.cn/s/aaa111', 'https://pan.quark.cn/s/bbb222']);
    assert.equal(multi.url, 'https://pan.quark.cn/s/aaa111');

    assert.equal(parsePanItemVodId('guanying_link@@@abc'), null);
    assert.equal(panItemVodId(''), '');
});
