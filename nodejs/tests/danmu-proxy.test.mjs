import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerDanmuProxy} from '../src/danmu-proxy.js';
import {lastDanmu, resetLastDanmu} from '../src/danmu-status.js';

const EMPTY = '<?xml version="1.0" encoding="UTF-8"?><i/>';

function setup(deps) {
  let handler;
  registerDanmuProxy({get: (path, fn) => { assert.equal(path, '/danmu-proxy'); handler = fn; }}, deps);
  return async (query) => {
    const reply = {
      headers: {},
      header(k, v) { this.headers[k] = v; return this; },
      send(body) { this.body = body; return this; },
    };
    await handler({query, server: {}}, reply);
    return reply;
  };
}

test('no danmu urls configured returns empty xml', async () => {
  resetLastDanmu();
  const call = setup({getSetting: async () => ({urls: []}), httpClient: {get: async () => { throw new Error('should not fetch'); }}});
  const reply = await call({name: '测试剧', episodeNumber: '1'});
  assert.equal(reply.body, EMPTY);
  assert.equal(reply.headers['Content-Type'], 'application/xml');
  assert.equal(lastDanmu.name, '测试剧');
});

test('setting failure degrades to empty xml and records error', async () => {
  resetLastDanmu();
  const call = setup({getSetting: async () => { throw new Error('db down'); }, httpClient: {get: async () => ({})}});
  const reply = await call({name: '测试剧2', episodeNumber: '2'});
  assert.equal(reply.body, EMPTY);
  assert.equal(lastDanmu.error, 'db down');
});

test('search with no match returns empty xml and caches empty result', async () => {
  resetLastDanmu();
  let searches = 0;
  const call = setup({
    getSetting: async () => ({urls: [{address: 'http://127.0.0.1:9', enabled: true}]}),
    httpClient: {get: async () => { searches += 1; return {data: {animes: []}}; }},
  });
  const q = {name: '无匹配剧' + Date.now(), episodeNumber: '3'};
  assert.equal((await call(q)).body, EMPTY);
  assert.equal((await call(q)).body, EMPTY);
  assert.equal(searches, 1);
});
