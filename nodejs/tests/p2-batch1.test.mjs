/**
 * P2 护栏测试：第1批锁定现有行为；第2批在此基础上把 WebDAV 导出
 * 排除 backupSnapshot 的 todo 改为正式断言（共享 cleanExportConfig）。
 * 覆盖备份导出/导入/快照恢复、JS 文件名校验、站源下发列表契约。
 * 全部使用假 DB / 假数据，不访问真实站源，不使用真实凭证。
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import backup from '../src/website/backup.js';
import {exportData as webdavExportData} from '../src/website/webdav.js';
import {cleanExportConfig} from '../src/util/config-export.js';
import {safeJsName, keyOf, maxUploadBytes} from '../src/util/js-dir-sources.js';
import {buildVideoSiteList} from '../src/util/site-list.js';

/** 最小假 DB：只实现 backup 插件与凭证合并用到的三个方法 */
class FakeDb {
    constructor(data = {}) {
        this.data = JSON.parse(JSON.stringify(data));
    }

    async getData(path) {
        if (path === '/') return JSON.parse(JSON.stringify(this.data));
        throw new Error(`FakeDb.getData 不支持 ${path}`);
    }

    async push(path, value) {
        const copy = JSON.parse(JSON.stringify(value));
        if (path === '/') {
            this.data = copy;
            return;
        }
        const key = path.replace(/^\//, '');
        if (!key || key.includes('/')) throw new Error(`FakeDb.push 不支持 ${path}`);
        this.data[key] = copy;
    }

    async getObjectDefault(path, def) {
        const key = path.replace(/^\//, '');
        const value = this.data[key];
        return value === undefined ? def : JSON.parse(JSON.stringify(value));
    }
}

function fakeReply() {
    return {
        statusCode: 200,
        headers: {},
        body: undefined,
        code(status) {
            this.statusCode = status;
            return this;
        },
        header(name, value) {
            this.headers[name.toLowerCase()] = value;
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        },
    };
}

/** 把 backup 插件注册到假 fastify 上，拿到各路由 handler */
async function backupHandlers(db) {
    const handlers = {};
    const capture = (method) => (path, ...rest) => {
        handlers[`${method} ${path}`] = rest[rest.length - 1];
    };
    await backup({
        get: capture('GET'),
        put: capture('PUT'),
        post: capture('POST'),
    });
    const server = {db};
    return {
        get: () => handlers['GET /']({server}, fakeReply()),
        put: (body) => handlers['PUT /']({server, body}, fakeReply()),
        restore: () => handlers['POST /restore-snapshot']({server}, fakeReply()),
        handlers,
        server,
    };
}

test('备份导出：信封格式且排除 backupSnapshot，其余分组原样保留', async () => {
    const db = new FakeDb({
        sites: {list: [{key: 'a'}]},
        quark: {cookie: 'fake-cookie'},
        backupSnapshot: {at: 1, data: {sites: {list: []}}},
    });
    const api = await backupHandlers(db);
    const reply = fakeReply();
    await api.handlers['GET /']({server: api.server}, reply);
    assert.equal(reply.headers['cache-control'], 'no-store');
    const parsed = JSON.parse(reply.body);
    assert.equal(parsed.__catpawBackup, 1);
    assert.equal(parsed.version, 1);
    assert.ok(Number(parsed.exportedAt) > 0);
    assert.deepEqual(parsed.data.sites, {list: [{key: 'a'}]});
    assert.deepEqual(parsed.data.quark, {cookie: 'fake-cookie'});
    assert.equal('backupSnapshot' in parsed.data, false);
});

test('备份导入（信封）：整库替换、保存导入前快照、本机非空凭证不被空值清空', async () => {
    const db = new FakeDb({
        sites: {list: [{key: 'old'}]},
        quark: {cookie: 'local-cookie'},
        backupSnapshot: {at: 1, data: {stale: true}},
    });
    const api = await backupHandlers(db);
    const reply = fakeReply();
    await api.handlers['PUT /']({
        server: api.server,
        body: {
            __catpawBackup: 1,
            exportedAt: 123,
            version: 1,
            data: {sites: {list: [{key: 'new'}]}, quark: {cookie: ''}},
        },
    }, reply);
    assert.equal(reply.body.code, 0);
    assert.deepEqual(db.data.sites, {list: [{key: 'new'}]});
    assert.equal(db.data.quark.cookie, 'local-cookie');
    assert.deepEqual(db.data.backupSnapshot.data.sites, {list: [{key: 'old'}]});
    assert.equal('backupSnapshot' in db.data.backupSnapshot.data, false);
});

test('备份导入（旧版裸配置）：仍可导入', async () => {
    const db = new FakeDb({sites: {list: [{key: 'old'}]}});
    const api = await backupHandlers(db);
    const reply = fakeReply();
    await api.handlers['PUT /']({
        server: api.server,
        body: {sites: {list: [{key: 'legacy'}]}},
    }, reply);
    assert.equal(reply.body.code, 0);
    assert.deepEqual(db.data.sites, {list: [{key: 'legacy'}]});
    assert.deepEqual(db.data.backupSnapshot.data.sites, {list: [{key: 'old'}]});
});

test('备份导入：非法格式返回 400 且不改动现有配置', async () => {
    const db = new FakeDb({sites: {list: [{key: 'keep'}]}});
    const api = await backupHandlers(db);
    for (const body of [[], 'text', {__catpawBackup: 1, data: []}]) {
        const reply = fakeReply();
        await api.handlers['PUT /']({server: api.server, body}, reply);
        assert.equal(reply.statusCode, 400);
        assert.equal(reply.body.code, -1);
    }
    assert.deepEqual(db.data, {sites: {list: [{key: 'keep'}]}});
});

test('快照恢复：回到导入前配置，但保留当前 WebDAV 连接配置', async () => {
    const db = new FakeDb({
        sites: {list: [{key: 'before'}]},
        webdav: {url: 'http://old.example', username: 'u1'},
    });
    const api = await backupHandlers(db);
    await api.handlers['PUT /']({
        server: api.server,
        body: {sites: {list: [{key: 'after'}]}, webdav: {url: 'http://imported.example', username: 'u2'}},
    }, fakeReply());
    // 导入后用户又改了 WebDAV 配置，恢复快照不应把它冲掉
    db.data.webdav = {url: 'http://current.example', username: 'u3'};
    const reply = fakeReply();
    await api.handlers['POST /restore-snapshot']({server: api.server}, reply);
    assert.equal(reply.body.code, 0);
    assert.deepEqual(db.data.sites, {list: [{key: 'before'}]});
    assert.deepEqual(db.data.webdav, {url: 'http://current.example', username: 'u3'});
});

test('快照恢复：没有快照时返回 404', async () => {
    const db = new FakeDb({sites: {}});
    const api = await backupHandlers(db);
    const reply = fakeReply();
    await api.handlers['POST /restore-snapshot']({server: api.server}, reply);
    assert.equal(reply.statusCode, 404);
    assert.equal(reply.body.code, -1);
});

test('safeJsName：只接受纯 basename 的 .js 文件名', () => {
    assert.equal(safeJsName('mysite.js'), 'mysite.js');
    assert.equal(safeJsName('./mysite.JS'), 'mysite.JS');
    assert.equal(safeJsName('中文源.js'), '中文源.js');
    for (const bad of ['', '../evil.js', 'sub/evil.js', 'sub\\evil.js', 'evil.txt', 'evil']) {
        assert.throws(() => safeJsName(bad), /文件名非法/, bad);
    }
});

test('keyOf：去掉 .js 后缀，非法字符替换为下划线', () => {
    assert.equal(keyOf('mysite.js'), 'mysite');
    assert.equal(keyOf('my site!.js'), 'my_site_');
    assert.equal(keyOf('中文源.js'), '中文源');
    assert.equal(keyOf(''), '');
});

test('maxUploadBytes：默认 5MB，环境变量可调且封顶 20MB', () => {
    const prev = process.env.JS_MAX_UPLOAD_MB;
    try {
        delete process.env.JS_MAX_UPLOAD_MB;
        assert.equal(maxUploadBytes(), 5 * 1024 * 1024);
        process.env.JS_MAX_UPLOAD_MB = '10';
        assert.equal(maxUploadBytes(), 10 * 1024 * 1024);
        process.env.JS_MAX_UPLOAD_MB = '999';
        assert.equal(maxUploadBytes(), 20 * 1024 * 1024);
        process.env.JS_MAX_UPLOAD_MB = 'abc';
        assert.equal(maxUploadBytes(), 5 * 1024 * 1024);
    } finally {
        if (prev === undefined) delete process.env.JS_MAX_UPLOAD_MB;
        else process.env.JS_MAX_UPLOAD_MB = prev;
    }
});

const site = (key, group = '影视') => ({key, name: key, group});

test('buildVideoSiteList：full-config 全量含停用源，config 按 enable 过滤', () => {
    const sites = [site('a'), site('b'), site('c')];
    const saved = [
        {key: 'b', enable: true},
        {key: 'a', enable: false},
    ];
    const full = buildVideoSiteList(sites, saved, {respectEnable: false});
    assert.deepEqual(full.map((s) => s.key), ['b', 'a', 'c']);
    const filtered = buildVideoSiteList(sites, saved, {respectEnable: true});
    assert.deepEqual(filtered.map((s) => s.key), ['b', 'c']);
});

test('buildVideoSiteList：保存列表里的失效 key 跳过且不被新源追加捡回', () => {
    const sites = [site('a'), site('b')];
    const saved = [{key: 'gone', enable: true}, {key: 'a', enable: false}];
    const out = buildVideoSiteList(sites, saved, {respectEnable: true});
    assert.deepEqual(out.map((s) => s.key), ['b']);
});

test('buildVideoSiteList：hideSensitive 只过滤下发，不影响全量列表', () => {
    const sites = [site('a'), site('x', '十八')];
    const full = buildVideoSiteList(sites, [], {respectEnable: false});
    assert.deepEqual(full.map((s) => s.key).sort(), ['a', 'x']);
    const hidden = buildVideoSiteList(sites, [], {respectEnable: true, hideSensitive: true});
    assert.deepEqual(hidden.map((s) => s.key), ['a']);
});

test('WebDAV 导出：排除 backupSnapshot 与自身配置，其余分组原样保留', async () => {
    const original = {
        sites: {list: [{key: 'a'}]},
        quark: {cookie: 'fake-cookie'},
        webdav: {url: 'http://dav.example', username: 'u', password: 'fake-pass'},
        webdavBackup: {at: 1, data: {sites: {list: []}}},
        backupSnapshot: {at: 2, data: {sites: {list: []}, quark: {cookie: 'old-cookie'}}},
    };
    const db = new FakeDb(original);
    const out = await webdavExportData({db});
    assert.equal('backupSnapshot' in out, false);
    assert.equal('webdav' in out, false);
    assert.equal('webdavBackup' in out, false);
    assert.deepEqual(out, {
        sites: {list: [{key: 'a'}]},
        quark: {cookie: 'fake-cookie'},
    });
    // 导出清理只作用于副本，不改动库里的原配置
    assert.deepEqual(db.data, original);
});

test('cleanExportConfig：默认只排除 backupSnapshot，额外排除项按需叠加且不改原对象', () => {
    const original = {
        sites: {list: [{key: 'a'}]},
        webdav: {url: 'http://dav.example'},
        backupSnapshot: {at: 1, data: {}},
    };
    // 备份导出行为不变：只去快照，WebDAV 配置仍随备份走
    assert.deepEqual(cleanExportConfig(original), {
        sites: {list: [{key: 'a'}]},
        webdav: {url: 'http://dav.example'},
    });
    assert.deepEqual(cleanExportConfig(original, ['webdav']), {
        sites: {list: [{key: 'a'}]},
    });
    assert.deepEqual(cleanExportConfig(null), {});
    assert.deepEqual(original.backupSnapshot, {at: 1, data: {}});
});
