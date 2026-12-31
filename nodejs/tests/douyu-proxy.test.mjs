import test from 'node:test';
import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {pumpFlvStream} from '../src/spider/video/douyu.js';

const FLV_HEADER = Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x00]);
const flv = (text) => Buffer.concat([FLV_HEADER, Buffer.from(text, 'utf8')]);

test('pumpFlvStream 上游结束后自动重连，并跳过重连流的 FLV 头', async () => {
    const ac = new AbortController();
    let opens = 0;
    const open = async () => {
        opens++;
        if (opens === 1) return {data: Readable.from([flv('AAA')])};
        if (opens === 2) {
            // 故意把 FLV 头拆成两段，验证不足 13 字节时先缓冲
            const buf = flv('BBB');
            return {data: Readable.from([buf.subarray(0, 5), buf.subarray(5)])};
        }
        return {data: Readable.from([flv('CCC')])};
    };

    const out = [];
    const first = await open();
    for await (const chunk of pumpFlvStream(first, open, ac.signal)) {
        out.push(chunk);
        if (out.length === 2) ac.abort();
    }

    assert.equal(opens, 2);
    assert.deepEqual(Buffer.concat(out), Buffer.concat([flv('AAA'), Buffer.from('BBB', 'utf8')]));
});

test('pumpFlvStream 重连失败会继续重试，超过上限后抛错', async () => {
    const ac = new AbortController();
    let opens = 0;
    const open = async () => {
        opens++;
        throw new Error('上游不可用');
    };
    const first = {data: Readable.from([flv('A')])};
    await assert.rejects(async () => {
        for await (const _ of pumpFlvStream(first, open, ac.signal)) {
            // 只取第一段，之后上游断开进入重连失败路径
        }
    }, /上游不可用/);
    assert.equal(opens, 4);
});
