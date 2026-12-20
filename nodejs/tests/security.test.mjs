import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {mask, maskCookie, maskAccount, sanitizeForLog} from '../src/util/mask.js';
import {classifyAddress, assertSafeUrl} from '../src/util/safe-url.js';
import {TIMEOUT_FAST, TIMEOUT_SHORT, TIMEOUT_NORMAL, TIMEOUT_LONG, TIMEOUT_SLOW} from '../src/util/timeouts.js';
import {mapLimit, settledLimit} from '../src/util/limit.js';

test('maskAccount 不打印完整账号', () => {
    const out = maskAccount('13812345678');
    assert.notEqual(out, '13812345678');
    assert.ok(out.includes('*'), out);
    assert.ok(!out.includes('12345678'), out);
});

test('maskCookie 只留键名，不留值', () => {
    const out = maskCookie('SESSIONID=supersecretvalue; uid=42');
    assert.ok(!out.includes('supersecretvalue'), out);
    assert.ok(out.includes('SESSIONID'), out);
});

test('sanitizeForLog 递归隐藏敏感字段', () => {
    const out = sanitizeForLog({user: 'a', password: 'P@ssw0rd-zz', nested: {cookie: 'COOKIE-SECRET', ok: 1}});
    const text = typeof out === 'string' ? out : JSON.stringify(out);
    assert.ok(!text.includes('P@ssw0rd-zz'), text);
    assert.ok(!text.includes('COOKIE-SECRET'), text);
    assert.ok(text.includes('"ok":1'), text);
});

test('mask 保留可辨识前缀', () => {
    const out = mask('abcdefghijkl');
    assert.ok(out.length <= 12);
    assert.notEqual(out, 'abcdefghijkl');
});

test('classifyAddress 分类正确', () => {
    assert.equal(classifyAddress('127.0.0.1'), 'loopback');
    assert.equal(classifyAddress('::1'), 'loopback');
    assert.equal(classifyAddress('192.168.1.5'), 'private');
    assert.equal(classifyAddress('10.0.0.2'), 'private');
    assert.equal(classifyAddress('169.254.169.254'), 'link-local');
    assert.equal(classifyAddress('8.8.8.8'), 'public');
});

test('assertSafeUrl 默认放行环回与私网（本机 Emby / 手机扫码要用）', async () => {
    await assertSafeUrl('http://127.0.0.1:8096');
    await assertSafeUrl('http://[::1]:8096');
    await assertSafeUrl('http://192.168.1.10:8096');
});

test('assertSafeUrl 仍拦协议越界与云元数据地址', async () => {
    await assert.rejects(() => assertSafeUrl('file:///c:/windows'), /http/);
    await assert.rejects(() => assertSafeUrl('http://169.254.169.254/latest'), /链路本地|link-local/);
});

test('超时常量五档与历史取值一致', () => {
    assert.equal(TIMEOUT_FAST, 8000);
    assert.equal(TIMEOUT_SHORT, 12000);
    assert.equal(TIMEOUT_NORMAL, 15000);
    assert.equal(TIMEOUT_LONG, 20000);
    assert.equal(TIMEOUT_SLOW, 30000);
});

test('mapLimit 并发不超过上限且顺序不变', async () => {
    let active = 0;
    let peak = 0;
    const items = Array.from({length: 10}, (_, i) => i);
    const res = await mapLimit(items, 4, async (n) => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active -= 1;
        return n * 2;
    });
    assert.ok(peak <= 4, `peak=${peak}`);
    assert.deepEqual(res.map((r) => r.value), items.map((n) => n * 2));
});

test('mapLimit 单个任务失败不中断其它任务', async () => {
    const res = await mapLimit([1, 2, 3], 2, async (n) => {
        if (n === 2) throw new Error('boom');
        return n;
    });
    assert.equal(res[0].ok, true);
    assert.equal(res[1].ok, false);
    assert.equal(res[2].ok, true);
});

test('settledLimit 与 Promise.allSettled 同形', async () => {
    const res = await settledLimit([1, 2], 1, async (n) => {
        if (n === 2) throw new Error('boom');
        return n;
    });
    assert.equal(res[0].status, 'fulfilled');
    assert.equal(res[1].status, 'rejected');
});

test('js-local 白名单只放行指定目录内的文件', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catpaw-js-'));
    const inside = path.join(dir, 'a.js');
    fs.writeFileSync(inside, 'export default {}', 'utf8');
    process.env['CATPAW_JS_LOCAL_DIRS'] = dir;
    const {resolveJsLocalPath} = await import('../src/util/fs-safe.js');
    assert.equal(path.resolve(resolveJsLocalPath(inside)), path.resolve(inside));
    const outside = path.join(os.tmpdir(), 'outside-catpaw.js');
    fs.writeFileSync(outside, '', 'utf8');
    assert.throws(() => resolveJsLocalPath(outside), /白名单|目录/);
});
