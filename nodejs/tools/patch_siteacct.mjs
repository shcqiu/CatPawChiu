import fs from 'node:fs';
const file = 'src/website/site-accounts.js';
let s = fs.readFileSync(file, 'utf8');
if (s.includes("key: 'woniu'")) {
    console.log('already present');
    process.exit(0);
}
const idx = s.indexOf('const SOURCES = [');
if (idx < 0) { console.log('ERR SOURCES missing'); process.exit(1); }
const tail = s.indexOf('\n];', idx);
if (tail < 0) { console.log('ERR SOURCES tail missing'); process.exit(1); }
const entry = `
    {
        key: 'woniu',
        name: '蜗牛',
        kind: '账号密码',
        db: '/woniu',
        fields: FIELD_ACCOUNT,
        defaultUrl: 'https://wn4k.com',
        urlField: 'url',
        hint: '蜗牛站点的详情页网盘链接要登录才可见（匿名显示「需登录可见」）。保存并登录成功后，站源会用该 Cookie 抓详情。',
        verify: async (server, values) => woniuVerify(values),
    },`;
s = s.slice(0, tail) + entry + s.slice(tail);
fs.writeFileSync(file, s, 'utf8');
console.log('ok, has=', s.includes("key: 'woniu'"));
