/**
 * 红果 v5 签名（medusa / helios / branch / query）— 从「红果弹幕版.py」精确转译。
 * 上游 2026-11-23 起 detail/play 要求 v5 medusa（wire field 21=312），
 * 旧版 x-gorgon/旧 x-medusa 会返回 HTTP 200 空体。
 * 本模块只做纯计算签名，供 hongguo.cjs 补丁调用。
 */
const crypto = require('node:crypto');
const C = {"SBOX":[99,124,119,123,242,107,111,197,48,1,103,43,254,215,171,118,202,130,201,125,250,89,71,240,173,212,162,175,156,164,114,192,183,253,147,38,54,63,247,204,52,165,229,241,113,216,49,21,4,199,35,195,24,150,5,154,7,18,128,226,235,39,178,117,9,131,44,26,27,110,90,160,82,59,214,179,41,227,47,132,83,209,0,237,32,252,177,91,106,203,190,57,74,76,88,207,208,239,170,251,67,77,51,133,69,249,2,127,80,60,159,168,81,163,64,143,146,157,56,245,188,182,218,33,16,255,243,210,205,12,19,236,95,151,68,23,196,167,126,61,100,93,25,115,96,129,79,220,34,42,144,136,70,238,184,20,222,94,11,219,224,50,58,10,73,6,36,92,194,211,172,98,145,149,228,121,231,200,55,109,141,213,78,169,108,86,244,234,101,122,174,8,186,120,37,46,28,166,180,198,232,221,116,31,75,189,139,138,112,62,181,102,72,3,246,14,97,53,87,185,134,193,29,158,225,248,152,17,105,217,142,148,155,30,135,233,206,85,40,223,140,161,137,13,191,230,66,104,65,153,45,15,176,84,187,22],"RCON":[0,1,2,4,8,16,32,64,128,27,54],"SHIFT":[0,5,10,15,4,9,14,3,8,13,2,7,12,1,6,11],"HASH_TABLE":[3954593711,128638146,3476129727,3759225087,1829502207,1513137086,3021657656,873991864,4063488879,2980414668,3435335111,1204935505,3579204574,1890078625,1464286226,4151247496,738688778,3658336976,4223168364,4257533696,1753874957,3866543782,2362848139,440175886,3437801579,1792077067,2689738519,3698437251,579197809,3585400230,1936688720,1700802668,1635574438,3827515774,172024131,1414414386,2296380202,1902910176,1279687304,95566771,3788552294,3131301048,2922607827,3275233872,386070363,4268598120,4038381384,1309670328,1923797261,650459709,4072464630,3025499521,1243971549,2352054946,2869640070,1029569300,1326462516,3548074711,1146027798,3943314385,1822977902,2640807,137919738,1605596550],"V5_SBOX_HEX":"53290fe9e51f316f90f74a7e034d367784ab49237cd0135cdc632c322fd3be0e2624a417ecd9151a7ff64f60730a87f9445ec6ada2f865d22b696c4188f24c0df37b75510b939f6bc2fe6883e68bc8c722181ba0bdb08c9871b50c9a16b46eea8eed20ba4b8a14e0fcf1468dbbef05a93e5a9d7dcf06898635c1fd99f5de287a80c594daaab19b6279fbd75070cb52eb2555c456e39e7839853874e2f0013ac0b64742d8ca10e4b79c955de8b843ce4ed464a6a72ed508091c92e7b3eedd1e1dd12afac321618fa3d65f9167c982f43d66a53c6a1997585b346dbf9672ff37cdbc073b2dae11453304df00815476b2a13fccdb30b957a8acafe127400248591238922563e36406d37a24100b7902a028044e218453c2a399199c9d13dc40c55ba67e502273850ebdc1a2e2188b8f2d9e3cb909b8c46a2a9f4a6dd93007eafa65b7b3a881aa908cc74f0ad76bbbb58617c37012ca05a469fd44e62eecf1e4272ce860c0ae5eadf99b20d8f0234174006f3f110d7657d01645d4eff8f71471cbfe1cb2f52648727bf3c9de55153e031b4d61757db63dbf7782eeafe9018a8891362fb14759ac32bab03b349aeb5a377c5156be4c8dfbe13a684bda39cf836697c894545fe0f2491acea9fc6252f4ff1e0fe72bd2df6e67a7f635e5bcc6d1a5dd951d89960887a18eb40c785cdb1f80ed42299333ab98cdd67f316cd54346585dccd759fb722789b08807cc0fda293f7e5e1819bb0353517020b31d3d00374952bea2c421e862040a9ec892a05b266b7a0d0cc316f483b81af39715657ffe32ad8de0c13077646035236ee5363e5f900e9a7cf850a81cd9960b6df73317226f99eaa6fff15cec34acb98246639b918ab2851466a7cdfc4ad1b52c2ae95a58d3734e47ddd5b7560193f644ef9c408b7dee39b4d6aabf4de761e3252d4c7ba3843187745d55e6a5db05d42b45caed43c0c5d0b64bfa9d94a4a9d8f2f0e1a108dcfd288fd2bc1fc7bd675412138169cb09249875ba3b68cfb11180afae104fc9789571c6dfce02413886796ae21e3c488cc21b9f423a066c2eabf98e2fdeeb5776e4f5d09a515ba58cbbab3e37b09fd4f6d9244df80512e84cd7956be301cf64f1429d58577cc241f3a2c655144f81aaf95a4e108da894b38970561ae9002619fbbac91fa922ed202bfc62cb08e0de2a7f3631435f8b47c8a3c563b4db4071ce74c46da6fa696a9e282d1e825d663b93bfd56c48dce1884bb10fccea063929f746443fd830a4232e53da21a1f2d1bdfebc3a02c10a1b8ad31d04fd616590d272ac737e98eb33af60528716bee78ec0ee8699031177277d9cff32542c67caf5f44591681335ae0e178f3409a7803db83892dde5b9b7f0c750e24aef077badd678a09b850b84ec1597e4963cb5e675df1c0d6fb618496ecd76c35c798325590c2fb27a5e","V5_MAGIC":"2d4b4fca49750d433fb5ae2c226dcc56","V5_LICENSE":"646637794","V5_SIGN_KEY":"b23c2a470a20d105dc3f8c4438f8272ed46d6c89ffdcdedd5108698d26e9489d"};

const U32 = 0xFFFFFFFF;
const M64 = (1n << 64n) - 1n;
const SBOX = C.SBOX;
const RCON = C.RCON;
const SHIFT = C.SHIFT;
const HASH_TABLE = C.HASH_TABLE;
const V5_SBOX = Buffer.from(C.V5_SBOX_HEX, 'hex');
const V5_MAGIC = Buffer.from(C.V5_MAGIC, 'hex');
const V5_LICENSE = C.V5_LICENSE;
const V5_SIGN_KEY = Buffer.from(C.V5_SIGN_KEY, 'hex');

// 进程级随机（模块加载生成一次）
const PROCESS_NONCE = crypto.randomBytes(18).toString('base64url');
const PROCESS_STARTED = Date.now();

const u32 = (x) => (Number(x) >>> 0);
const i32 = (x) => { const n = Number(x) >>> 0; return (n & 0x80000000) ? n - 0x100000000 : n; };
const rotl = (x, n) => { const v = u32(x), k = n & 31; return u32((v << k) | (v >>> ((32 - k) & 31))); };
const ror = (x, n) => { const v = u32(x), k = n & 31; return u32((v >>> k) | (v << ((32 - k) & 31))); };
const rotl8 = (x) => ((x << 4) | (x >> 4)) & 0xFF;
const rotl8_3 = (x) => ((x << 3) | (x >> 5)) & 0xFF;
const le32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(u32(v)); return b; };
const be32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(u32(v)); return b; };
const rndInt32 = () => crypto.randomBytes(4).readUInt32BE(0);
const md5 = (b) => crypto.createHash('md5').update(b || Buffer.alloc(0)).digest();
const sm3 = (b) => crypto.createHash('sm3').update(b || Buffer.alloc(0)).digest();
const xorBytes = (a, b) => { const out = Buffer.alloc(a.length); for (let i = 0; i < a.length; i++) out[i] = a[i] ^ b[i % b.length]; return out; };
const aesSrc = (data, idx) => (idx < data.length ? data[idx] & 0xFF : 0);
const aesPut = (out, idx, v) => { if (idx >= 0 && idx < out.length) out[idx] = v & 0xFF; };
const aesXt = (x) => ((x << 1) ^ (x & 128 ? 0x1B : 0)) & 0xFF;
function aesMix(rows) {
  for (let i = 0; i < 4; i++) {
    const t = rows[0][i] ^ rows[1][i] ^ rows[2][i] ^ rows[3][i];
    const u = rows[0][i];
    rows[0][i] ^= t ^ aesXt(rows[0][i] ^ rows[1][i]);
    rows[1][i] ^= t ^ aesXt(rows[1][i] ^ rows[2][i]);
    rows[2][i] ^= t ^ aesXt(rows[2][i] ^ rows[3][i]);
    rows[3][i] ^= t ^ aesXt(rows[3][i] ^ u);
  }
}

// ---- protobuf 手写编码 ----
function varint(value) {
  let n = Number(value);
  const out = [];
  while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128); }
  out.push(n);
  return Buffer.from(out);
}
const zigzag = (v) => (v < 0 ? -v * 2 - 1 : v * 2);
function protoField(tag, value, typ) {
  if (value === null || value === undefined) return Buffer.alloc(0);
  if (typ === 'string' && value === '') return Buffer.alloc(0);
  let body, head;
  if (typ === 'bytes' || typ === 'message') {
    body = Buffer.from(value);
    head = Buffer.concat([varint((tag << 3) | 2), varint(body.length)]);
  } else if (typ === 'string') {
    body = Buffer.from(String(value), 'utf8');
    head = Buffer.concat([varint((tag << 3) | 2), varint(body.length)]);
  } else if (typ === 'float') {
    body = Buffer.alloc(4); body.writeFloatLE(Number(value));
    head = varint((tag << 3) | 5);
  } else {
    const v = Number(value);
    head = varint(tag << 3);
    body = varint(typ === 'sint' ? zigzag(v) : v);
  }
  return Buffer.concat([head, body]);
}
function proto(fields) {
  return Buffer.concat(fields.map((f) => protoField(f[0], f[1], f.length > 2 ? String(f[2]) : 'string')));
}

// ---- hashF13 家族 ----
function getIv(iv, data) {
  let value = i32(iv);
  for (let i = 0; i < data.length; i++) {
    const d = data[i] & 0xFF;
    if ((i & 1) === 0) value = i32((u32(value) >>> 4) ^ u32(value) ^ (value << 6) ^ d);
    else value = i32(~((u32(value) >>> 7) ^ u32(value) ^ (d | (value << 12))));
  }
  return value;
}
function sumMd5(data) {
  let check = 0x20220420;
  for (let i = 0; i < 12; i++) {
    const temp = ((i & 1) === 0) ? ((check >>> 3) ^ check) : ((check >>> 5) ^ check);
    if ((i & 1) === 0) check = (data[i] & 0xFF) ^ (check << 7);
    else { check = (data[i] & 0xFF) | (check << 11); check = ~check; }
    check = (check ^ temp) & U32;
  }
  return u32(u32(check | 4) ^ 0x1000000);
}
function hashF13v5(querySm3, bodyMd5, tsBytes, khronos) {
  const ivV1 = i32(0x9D4A97C2);
  const countV1 = (ivV1 + khronos + 1) & 255;
  const countV2 = i32(ivV1 + khronos);
  const tt = HASH_TABLE.map((x) => ror(x, countV1));
  const n0 = (countV2 + 2) & 7;
  const seed = [0xFA, 0x45, 0x61, 0xD7];
  const pad = Buffer.from(seed.map((s) => (((s | (s << 8)) >> n0) & 255)));
  const data = Buffer.concat([querySm3, bodyMd5, tsBytes, pad, Buffer.from('00000000000001a0', 'hex')]);
  const di = new Array(Math.floor(data.length / 4) + 112 + 16).fill(0);
  let diLen = 0;
  for (let i = 0; i < data.length - 3; i += 4) { di[diLen++] = i32(data.readUInt32BE(i)); }
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1], di14 = di[i + 14];
    const r1 = rotl(di1, 14) ^ rotl(di1, 25) ^ (u32(di1) >>> 3);
    const r2 = rotl(di14, 13) ^ rotl(di14, 15) ^ (u32(di14) >>> 10);
    di[diLen++] = i32(i32(di0 + di[i + 9]) + r1 + r2);
    di0 = di1;
  }
  const initRaw = [0x7ABA4FC8, 0x67166507, 0x6403FA00, 0x340F512F, 984304912, 3005047866, 2874125293, 2152413264];
  const init = initRaw.map((x) => ror(x, countV2 & 31));
  const chosen = [96, 1, 3, 4, 0, 6, 5, 2, 0, 7, 7];
  const d = init.slice();
  for (let i = 0; i < chosen[0]; i++) {
    const base = i32(ivV1 + i);
    const n0v = di[base & 127];
    const n1 = ((d[chosen[3]] ^ d[chosen[4]]) & d[chosen[1]]) ^ d[chosen[3]];
    const n2 = rotl(d[chosen[1]], 26) ^ rotl(d[chosen[1]], 21) ^ rotl(d[chosen[1]], 7);
    const n4 = i32(n0v + n1 + n2 + tt[base & 63] + d[chosen[5]]);
    const n5 = rotl(d[chosen[2]], 30) ^ rotl(d[chosen[2]], 19) ^ rotl(d[chosen[2]], 10);
    const n6 = (d[chosen[2]] & d[chosen[6]]) | ((d[chosen[2]] | d[chosen[6]]) & d[chosen[7]]);
    const n7 = i32(n5 + n6);
    const old = d[chosen[9]];
    const last = d[d.length - 1];
    for (let k = d.length - 1; k > 0; k--) d[k] = d[k - 1];
    d[0] = last;
    d[chosen[10]] = i32(n7 + n4);
    d[chosen[8]] = i32(old + n4);
  }
  const ret = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) ret.writeUInt32BE(u32(i32(d[i] + init[i])), i * 4);
  for (let i = 0; i < 16; i++) ret[i] ^= ret[i + 16];
  return Buffer.concat([ret.subarray(0, 16), le32(u32(sumMd5(ret.subarray(0, 16)) | 0x20))]);
}

// ---- AesV3 ----
const CON2_TABLE = [[2, 0, 3, 1], [1, 3, 2, 0], [3, 2, 1, 0], [2, 3, 1, 0]];
const ORDER_TABLE = [
  [0, 9, 14, 15, 4, 13, 2, 7, 8, 1, 6, 3, 12, 5, 10, 11],
  [0, 9, 14, 11, 4, 13, 2, 3, 8, 1, 6, 15, 12, 5, 10, 7],
  [0, 9, 14, 3, 4, 13, 2, 15, 8, 1, 6, 11, 12, 5, 10, 7],
  [0, 9, 14, 15, 4, 13, 2, 3, 8, 1, 6, 11, 12, 5, 10, 7],
];
const WIRE = [6, 5, 3, 4, 2, 7, 1, 0];
const COMPACT = [1, 7, 3, 6, 2, 0, 4, 5];
const INIT = [0xBBB5DE72, 0xD4638D5B, 0x92A5F73B, 0x89F8A1C9];

class AesV3 {
  constructor(key, khronos) {
    this.wordSize = khronos & 3;
    const ws = this.wordSize;
    this.box = V5_SBOX.subarray(ws * 256, (ws + 1) * 256);
    this.con2 = CON2_TABLE[ws];
    this.order = ORDER_TABLE[ws];
    const init = INIT[ws];
    const initial = Buffer.concat(Array(4).fill(le32(init)));
    const mk = xorBytes(initial, key);
    const expanded = Buffer.concat([mk, Buffer.alloc(32)]);
    let rounds = 8;
    for (let i = 4; i < 12; i++) {
      const at = 4 * (i - 1);
      let a = expanded[at] & 0xFF, b = expanded[at + 1] & 0xFF, c = expanded[at + 2] & 0xFF, d = expanded[at + 3] & 0xFF;
      if ((i & 3) === 0) {
        const t = ((init >>> (rounds & 24)) ^ this.box[b]) & 255;
        b = this.box[c]; c = this.box[d]; d = this.box[a]; a = t;
      }
      rounds += 2;
      expanded[at + 4] = a ^ (expanded[at - 12] & 0xFF);
      expanded[at + 5] = b ^ (expanded[at - 11] & 0xFF);
      expanded[at + 6] = c ^ (expanded[at - 10] & 0xFF);
      expanded[at + 7] = d ^ (expanded[at - 9] & 0xFF);
    }
    this.keys = [];
    for (let i = 0; i < 12; i++) this.keys.push(Array.from(expanded.subarray(i * 4, i * 4 + 4)));
  }
  _add(rows, key) { for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= key[i][j]; }
  _addCon(rows, ks) { for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= ks[i][this.con2[j]]; }
  _sub(rows) {
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] = this.box[rows[i][j]] & 0xFF;
    const old = rows.map((r) => r.slice());
    for (let i = 0; i < 4; i++) rows[i] = old[this.con2[i]];
  }
  _shift(rows) {
    const flat = Buffer.from(rows.flat().map((x) => x & 0xFF));
    for (let i = 0; i < 16; i++) rows[Math.floor(i / 4)][i % 4] = flat[this.order[i]] & 0xFF;
  }
  _shiftCon(rows) {
    const old = rows.map((r) => r.slice());
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] = old[i][this.con2[j]];
  }
  _subKeys(frm) { return Array.from({ length: 4 }, (_, i) => this.keys[frm + i].slice(0, 4)); }
  _block(value) {
    const rows = Array.from({ length: 4 }, (_, i) => Array.from({ length: 4 }, (_, j) => value[i * 4 + j] & 0xFF));
    this._addCon(rows, this._subKeys(0));
    for (let i = 1; i < 3; i++) {
      this._sub(rows); this._shift(rows);
      if (i === 1) { this._shiftCon(rows); aesMix(rows); }
      this._addCon(rows, this._subKeys(i * 4));
    }
    this._add(rows, this._subKeys(4));
    return Buffer.from(rows.flat().map((x) => x & 0xFF));
  }
  encrypt(data, iv) {
    const plaintext = Buffer.alloc(32);
    for (let i = 0; i < 31; i++) {
      const at = i * 8;
      let acc = 0;
      for (let j = 0; j < 8; j++) acc |= (((aesSrc(data, at + j) >> WIRE[j]) & 1) << COMPACT[j]);
      plaintext[i] = acc & 0xFF;
    }
    plaintext[31] = 1;
    const blocks = [];
    let previous = Buffer.from(iv);
    for (let i = 0; i < plaintext.length; i += 16) {
      const value = this._block(xorBytes(plaintext.subarray(i, i + 16), previous));
      blocks.push(value); previous = value;
    }
    const key = Buffer.concat(blocks);
    const out = Buffer.from(data);
    for (let i = 0; i < 31; i++) {
      const at = i * 8, k = key[i] & 0xFF;
      for (let j = 0; j < 8; j++) {
        const bit = WIRE[j], mask = (1 << bit) & 0xFF;
        aesPut(out, at + j, (aesSrc(out, at + j) & (~mask & 0xFF)) | (((k >> COMPACT[j]) & 1) << bit));
      }
    }
    return Buffer.concat([Buffer.from([key[key.length - 1]]), out]);
  }
}

// ---- xmxor / keyHash ----
function xmxor(data, key) {
  const n = data.length;
  const encoded = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    const at = (i * 4) & 28;
    const d0 = key[at] & 0xFF, d1 = key[at + 1] & 0xFF;
    let d2 = rotl8(data[i] & 0xFF) + d0;
    d2 = (~d2) ^ d1;
    d2 = rotl8_3(d2 & 0xFF);
    d2 = (d2 + d1) & 255;
    d2 = (d2 ^ d0) & 255;
    encoded[n - i - 1] = (~d2) & 255;
  }
  const last = (encoded[n - 1] ^ encoded[n - 2]) & 255;
  const first = encoded[0] & 0xFF;
  encoded[0] = ((~last) + first) & 255;
  encoded[1] = ((encoded[0] ^ encoded[n - 1] ^ 254) + encoded[1]) & 255;
  encoded[2] = (encoded[2] + (((last - first) ^ rotl8_3(encoded[1] & 0xFF)) ^ 2)) & 255;
  for (let i = 0; i < n - 4; i++) {
    const temp = rotl8_3(encoded[i + 2] & 0xFF) ^ encoded[i + 1] ^ (i + 3);
    encoded[i + 3] = ((~temp) + encoded[i + 3]) & 255;
  }
  encoded[n - 1] = (encoded[n - 1] ^ encoded[n - 2]) & 255;
  let total = 0;
  for (let i = 0; i < n - 1; i++) total += encoded[i + 1] & 0xFF;
  encoded[0] = ((encoded[0] ^ encoded[1]) + total) & 255;
  return encoded;
}
function keyHash(signKey, random) {
  const h = sm3(Buffer.concat([signKey, le32(random), signKey]));
  const d1 = (random >>> 16) & 255;
  let d2 = (((d1 << 11) | (random >>> 24)) ^ (d1 >>> 5) ^ d1);
  d2 = ~d2;
  return [h, le32(d2)];
}

// ---- v5 medusa / branch / query ----
function medusaV5(url, body, khronos, who) {
  const bodyMd5 = body ? md5(body) : Buffer.alloc(16);
  const qpos = url.indexOf('?');
  const query = qpos >= 0 ? url.slice(qpos + 1) : '';
  const querySm3 = sm3(Buffer.from(query, 'utf8'));
  const ts = le32(khronos);
  const f13 = hashF13v5(querySm3, bodyMd5, ts, khronos);
  const version = who.version_name;
  const deviceInfo = proto([
    [1, 1, 'sint'], [2, 2, 'sint'], [3, '8662'], [4, who.device_id],
    [5, PROCESS_NONCE], [6, '!noperm!'], [12, 'Asia/Shanghai,8'], [13, 'zh_CN'],
    [22, who.os_version], [25, PROCESS_STARTED, 'sint'],
    [30, who.device_type], [31, 'HONOR'], [32, who.device_type], [34, 'HONOR'],
  ]);
  const env = proto([
    [6, 'v04.10.03.04-bugfix'], [8, who.channel],
    [12, deviceInfo, 'message'], [14, version],
  ]);
  const message = proto([
    [1, V5_MAGIC, 'bytes'], [2, 5, 'sint'], [3, rndInt32(), 'sint'],
    [4, '8662'], [5, who.device_id], [6, V5_LICENSE],
    [7, version], [8, 'v04.10.03-ml-android'], [9, 0x040A0300, 'sint'],
    [10, Buffer.alloc(8), 'bytes'], [12, khronos, 'sint'], [13, f13, 'bytes'],
    [14, querySm3.subarray(0, 6), 'bytes'],
    [15, proto([[1, 1, 'sint'], [2, 1, 'sint'], [3, 1, 'sint'], [5, 1, 'sint']]), 'message'],
    [17, khronos, 'sint'], [20, 'none'], [21, 312, 'sint'], [23, env, 'message'],
    [24, '{"cmr":16777216,"cmr2":16777216,"un_h":11,"vpn":0,"kd":0,"dyn":"","do":1,"tk":true}'],
  ]);
  const nonce = rndInt32();
  const [hash_, seed] = keyHash(V5_SIGN_KEY, nonce);
  let transformed = Buffer.from(xmxor(message, hash_));
  transformed = Buffer.concat([Buffer.alloc(8), transformed]);
  transformed.reverse();
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3];
  const check = (((querySm3[0] & 63) << 14) | 0x18000001 | ((f13[0] & 63) << 8)) & U32;
  const xmRand = rndInt32();
  const packed = Buffer.concat([
    Buffer.from([0xCA]), le32(xmRand), le32(check), transformed,
    Buffer.from([(nonce >> 16) & 255, (nonce >> 24) & 255]),
  ]);
  const encrypted = new AesV3(md5(V5_SIGN_KEY.subarray(0, 16)), khronos)
    .encrypt(packed, md5(V5_SIGN_KEY.subarray(16, 32)));
  const prefix = Buffer.from(Buffer.concat([le32(5), V5_MAGIC]));
  const tsLe = le32(khronos);
  for (let i = 0; i < prefix.length; i++) prefix[i] ^= tsLe[i & 3];
  return Buffer.concat([
    prefix,
    Buffer.from([nonce & 255, (nonce >> 8) & 255, 0, 1]),
    encrypted,
  ]).toString('base64');
}
const rotr64 = (x, n) => {
  const v = BigInt.asUintN(64, BigInt(x));
  const k = n & 63;
  return k === 0 ? v : ((v >> BigInt(k)) | (v << BigInt(64 - k))) & M64;
};
function heliosV5(khronos, fixedRandom) {
  const random = fixedRandom === undefined ? rndInt32() : u32(fixedRandom);
  const digest = md5(Buffer.concat([le32(random), Buffer.from('8662', 'ascii')]));
  const hexAscii = digest.toString('hex');
  const words = [0, 1, 2, 3].map((i) => {
    let w = 0n;
    const chunk = hexAscii.slice(i * 8, i * 8 + 8);
    for (let j = 7; j >= 0; j--) w = (w << 8n) | BigInt(chunk.charCodeAt(j));
    return w & M64;
  });
  const queue = [words[2], words[3]];
  let b0 = words[0], b8 = words[1];
  const table = new Array(35).fill(0n);
  table[0] = words[0];
  for (let i = 0; i < 34; i++) {
    let x8 = (rotr64(b8, 8) + b0) & M64;
    x8 ^= BigInt(i);
    queue.push(x8);
    x8 ^= rotr64(b0, 61);
    table[i + 1] = x8;
    b0 = x8;
    b8 = queue.shift();
  }
  const text = Buffer.from(`${khronos}-${V5_LICENSE}-8662`, 'utf8');
  const padLen = Math.floor((text.length + 16) / 16) * 16;
  const pad = Buffer.alloc(padLen, (16 - (text.length % 16)) & 0xFF);
  text.copy(pad, 0);
  const output = [];
  for (let at = 0; at < pad.length; at += 16) {
    let a = 0n, b = 0n;
    for (let j = 7; j >= 0; j--) a = (a << 8n) | BigInt(pad[at + j]);
    for (let j = 7; j >= 0; j--) b = (b << 8n) | BigInt(pad[at + 8 + j]);
    for (let i = 0; i < 34; i++) {
      b = table[i] ^ ((a + rotr64(b, 8)) & M64);
      a = b ^ rotr64(a, 61);
    }
    const o = Buffer.alloc(16);
    for (let j = 0; j < 8; j++) o[j] = Number((a >> BigInt(8 * j)) & 0xFFn);
    for (let j = 0; j < 8; j++) o[8 + j] = Number((b >> BigInt(8 * j)) & 0xFFn);
    output.push(o);
  }
  return Buffer.concat([le32(random), ...output]).toString('base64');
}
function branchV5(queryStr, body, khronos) {
  const bodyMd5 = body ? md5(body) : Buffer.alloc(16);
  const q = sm3(Buffer.from(queryStr, 'utf8'));
  const iv = getIv(getIv(getIv(0x20230928, q), bodyMd5), le32(khronos));
  return (iv & 15) === 12 ? 0 : 1;
}
function encodeV5Query(values) {
  return Object.entries(values)
    .map(([k, v]) => encodeURIComponent(k).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
      + '=' + encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()))
    .join('&');
}

module.exports = { medusaV5, heliosV5, branchV5, encodeV5Query, hashF13v5, xmxor, keyHash, AesV3, V5_SIGN_KEY, sm3, md5, le32 };
