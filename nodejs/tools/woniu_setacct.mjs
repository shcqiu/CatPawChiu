// 把蜗牛账号写进项目配置库的 /woniu（site-accounts 约定路径），密码从已有库的 /jying 复用，全程不打印
import fs from 'node:fs';
import path from 'node:path';
import {JsonDB, Config} from 'node-json-db';

const dir = process.cwd();
const candidates = fs.readdirSync(dir).filter((n) => n.endsWith('.db.json') && !n.startsWith('probe'));
let target = '';
for (const name of candidates) {
    const full = path.join(dir, name);
    try {
        const data = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (data && typeof data === 'object' && data.jying && data.jying.username) {
            target = full;
            break;
        }
    } catch (_) { /* 跳过坏文件 */ }
}
if (!target) {
    console.log('ERR 没找到带 jying 账号的配置库');
    process.exit(1);
}
console.log('db=', path.basename(target));

const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
const username = String(raw.jying.username || '').trim();
const password = String(raw.jying.password || '');
if (!username || !password) {
    console.log('ERR 账号信息不完整');
    process.exit(1);
}

const backup = target + '.bak-20261207-woniu-account';
if (!fs.existsSync(backup)) fs.copyFileSync(target, backup);
console.log('backup=', path.basename(backup), fs.statSync(backup).size);

const db = new JsonDB(new Config(target, true, true, '/', true));
await db.push('/woniu', {username, password, url: 'https://wn4k.com'}, true);
const check = await db.getObject('/woniu');
console.log('written=', !!check, 'user=', check.username, 'pwdLen=', String(check.password || '').length, 'url=', check.url);
