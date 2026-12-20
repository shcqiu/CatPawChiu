// 只探测：从 陌上尘.db.json 取 /jying 的账号，尝试登录 wn4k.com，只输出结果码与文案（不打印密码）
import fs from 'node:fs';
const file = process.argv[2];
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const acc = data?.jying || {};
const username = String(acc.username || '').trim();
const password = String(acc.password || '');
console.log('hasAccount=', !!(username && password), 'pwdLen=', password.length);

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const base = 'https://wn4k.com';
const jar = new Map();
const absorb = (res) => {
    const sc = res.headers?.getSetCookie ? res.headers.getSetCookie() : (res.headers?.get?.('set-cookie') || '').split(/,(?=[^;]+=)/);
    for (const line of sc || []) {
        const kv = String(line).split(';')[0];
        const i = kv.indexOf('=');
        if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
};

try {
    const page = await fetch(base + '/user/login/', {headers: {'User-Agent': UA, Referer: base + '/'}});
    absorb(page);
    console.log('loginPage=', page.status, 'cookies=', jar.size);
    const body = new URLSearchParams({user_name: username, user_pwd: password}).toString();
    const resp = await fetch(base + '/user/login.html', {
        method: 'POST',
        headers: {
            'User-Agent': UA,
            'Content-Type': 'application/x-www-form-urlencoded',
            Referer: base + '/user/login/',
            Origin: base,
            'X-Requested-With': 'XMLHttpRequest',
            ...(jar.size ? {Cookie: [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ')} : {}),
        },
        body,
    });
    absorb(resp);
    const text = await resp.text();
    let json = {};
    try { json = JSON.parse(text); } catch { /* 非 JSON */ }
    console.log('loginStatus=', resp.status, 'code=', json?.code, 'msg=', String(json?.msg || text.slice(0, 120)), 'cookies=', jar.size);
} catch (e) {
    console.log('loginERR=', e?.message || e);
}
