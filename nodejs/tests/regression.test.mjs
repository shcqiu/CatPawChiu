/**
 * P0/P1/P2 改动的关键回归测试：
 *   - 管理面鉴权与白名单
 *   - <script> 上下文转义
 *   - 凭证恢复的数组/空串语义
 *   - 分片 Range 边界与响应头白名单
 *   - multipart 上传解析
 */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canAccessAdmin, isLoopbackRequest, isPublicWebsiteRoute} from '../src/util/admin-auth.js';
import {safeJsonForScript, escapeInlineScript, escapeHtml} from '../src/util/html-escape.js';
import {fillMissing} from '../src/website/credentials.js';
import {parseRange, pickResponseHeaders} from '../src/util/smart-chunk.js';
import {parseMultipart} from '../src/util/multipart.js';

test('管理面：回环放行，非回环必须带令牌', () => {
    assert.equal(isLoopbackRequest({ip: '127.0.0.1'}), true);
    assert.equal(isLoopbackRequest({ip: '::ffff:192.168.1.9'}), false);
    const old = process.env.CATPAW_ADMIN_TOKEN;
    process.env.CATPAW_ADMIN_TOKEN = 'secret-token';
    try {
        assert.equal(canAccessAdmin({ip: '192.168.1.9', headers: {'x-catpaw-token': 'secret-token'}}), true);
        assert.equal(canAccessAdmin({ip: '192.168.1.9', headers: {}, query: {token: 'wrong'}}), false);
    } finally {
        if (old === undefined) delete process.env.CATPAW_ADMIN_TOKEN;
        else process.env.CATPAW_ADMIN_TOKEN = old;
    }
});

test('管理面：仅弹幕播放器接口在白名单内', () => {
    assert.equal(isPublicWebsiteRoute('GET', '/website/danmu/fe'), true);
    assert.equal(isPublicWebsiteRoute('POST', '/website/danmu/push'), true);
    assert.equal(isPublicWebsiteRoute('POST', '/website/danmu/setting'), false);
    assert.equal(isPublicWebsiteRoute('POST', '/website/backup'), false);
});

test('safeJsonForScript 阻断 </script> 闭合', () => {
    const out = safeJsonForScript({keyword: '</script><script>alert(1)</script>'});
    assert.ok(!out.includes('</script>'));
    assert.equal(JSON.parse(out).keyword, '</script><script>alert(1)</script>');
    assert.ok(!escapeInlineScript('var a="</script>alert(1)"').includes('</script>'));
    assert.equal(escapeHtml('<a href="x">'), '&lt;a href=&quot;x&quot;&gt;');
});

test('fillMissing 不会用备份覆盖本地数组，也不会复活主动清空的字符串', () => {
    assert.deepEqual(fillMissing(['a'], ['b', 'c']), {value: ['a'], changed: false});
    assert.deepEqual(fillMissing({user: ''}, {user: 'backup', pass: 'x'}), {value: {user: '', pass: 'x'}, changed: true});
    assert.deepEqual(fillMissing(null, {user: 'x'}), {value: {user: 'x'}, changed: true});
});

test('parseRange 处理后缀、越界与无 Range', () => {
    assert.deepEqual(parseRange(null, 100), {start: 0, end: 99, partial: false, unsatisfiable: false});
    assert.deepEqual(parseRange('bytes=-10', 100), {start: 90, end: 99, partial: true, unsatisfiable: false});
    assert.deepEqual(parseRange('bytes=50-', 100), {start: 50, end: 99, partial: true, unsatisfiable: false});
    assert.equal(parseRange('bytes=200-', 100).unsatisfiable, true);
    assert.deepEqual(parseRange('bytes=10-20', 100), {start: 10, end: 20, partial: true, unsatisfiable: false});
});

test('回给客户端的响应头使用白名单，不透传 set-cookie', () => {
    const out = pickResponseHeaders({
        'content-type': 'video/mp4',
        'set-cookie': 'session=secret',
        'x-upstream-secret': '1',
        'content-length': '100',
    });
    assert.equal(out['content-type'], 'video/mp4');
    assert.equal(out['set-cookie'], undefined);
    assert.equal(out['x-upstream-secret'], undefined);
});

test('parseMultipart 只取指定字段，支持 filename* 编码', () => {
    const boundary = '----catpawtest';
    const body = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="other"\r\n\r\nignored\r\n`
        + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename*=UTF-8''%E6%B5%8B%E8%AF%95.db\r\n`
        + `Content-Type: application/octet-stream\r\n\r\nhello\r\n--${boundary}--\r\n`
    );
    const part = parseMultipart(body, `multipart/form-data; boundary=${boundary}`);
    assert.equal(part.filename, '测试.db');
    assert.equal(part.data.toString(), 'hello');
    assert.throws(() => parseMultipart(body, 'multipart/form-data'), /boundary/);
});
