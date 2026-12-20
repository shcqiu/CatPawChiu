/**
 * 站源账号：需要登录（账号密码 / Cookie）才有内容的站源，登录入口统一收到配置中心「账号 → 站源账号」。
 *
 * 之前这些站源的凭证散在各处：
 *   - 观影 gying：站源列表的「观影 账号」弹窗（本项目自己实现的账号密码 + PoW）
 *   - 蜗牛 woniu / 迷你影视 miniyingshi / 123社区 123ypzysq / 豆哔 doubi
 *     都是上游源，只写了 /config 路由但没在本项目注册，等于没有入口，站源一直是空的。
 *
 * 这里统一按「描述表」驱动：
 *   read  读 DB 里的凭证（只读自己那几个字段，不碰源自己的其它缓存）
 *   write 逐字段 push（不能整棵覆盖，/gying 下有 ck、/doubi 下有扫码票据等）
 *   verify 真登一次：能自动登录的（蜗牛 / 迷你影视 / 观影）走账号密码；
 *          只能贴 Cookie 的（123社区 / 豆哔）用首页或站点接口校验登录态。
 */
import req from '../util/req.js';
import qrcode from 'qrcode';
import {load} from 'cheerio';
import {resouLogin} from '../util/resou-kit.js';
import {TIMEOUT_NORMAL} from '../util/timeouts.js';
import {
    getAccount as gyingGetAccount,
    setAccount as gyingSetAccount,
    setState as gyingSetState,
    getState as gyingGetState,
    verifyAccount as gyingVerify,
} from './gying.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const normUrl = (input, fallback = '') => {
    let s = String(input || '').trim() || String(fallback || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    try {
        return new URL(s).origin;
    } catch (e) {
        return '';
    }
};

const textOf = (resp) => (typeof resp?.data === 'string' ? resp.data : JSON.stringify(resp?.data ?? ''));

const get = (url, headers = {}, timeout = 15000) => req.get(url, {
    headers: {'User-Agent': UA, ...headers},
    timeout,
    maxRedirects: 3,
    validateStatus: () => true,
    transformResponse: [(x) => x],
});

const post = (url, body, headers = {}, timeout = 20000) => req.post(url, body, {
    headers: {'User-Agent': UA, ...headers},
    timeout,
    maxRedirects: 3,
    validateStatus: () => true,
    transformResponse: [(x) => x],
});

const jsonOf = (resp) => {
    try {
        return JSON.parse(String(resp?.data ?? ''));
    } catch (e) {
        return {};
    }
};

/** set-cookie -> Map */
const absorb = (jar, resp) => {
    const sc = resp?.headers?.['set-cookie'];
    if (!Array.isArray(sc)) return;
    for (const line of sc) {
        const kv = String(line).split(';')[0];
        const i = kv.indexOf('=');
        if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
};

const jarHeader = (jar) => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');

// ---------------- 各站点登录实现 ----------------

/** 蜗牛：GET /user/login/ 拿表单 → POST /user/login.html（user_name / user_pwd），JSON code=1 即成功 */
async function woniuVerify(values) {
    const base = normUrl(values.url, 'https://wn4k.com');
    const username = String(values.username || '').trim();
    const password = String(values.password || '');
    if (!username || !password) return {valid: false, message: '请填写账号和密码'};
    const jar = new Map();
    const referer = {Referer: base + '/'};
    let page;
    try {
        page = await get(base + '/user/login/', referer);
    } catch (e) {
        return {valid: false, message: `打开登录页失败：${e?.message || e}`};
    }
    absorb(jar, page);
    if (page.status !== 200) return {valid: false, message: `站点返回 ${page.status}，请检查站点地址`};
    const $ = load(textOf(page));
    if ($('#verify, input[name="verify"]').length > 0) {
        return {valid: false, message: '站点当前要求验证码，暂时无法自动登录'};
    }
    const form = new URLSearchParams();
    $('#fm input[name]').each((_, el) => {
        const name = String($(el).attr('name') || '').trim();
        const type = String($(el).attr('type') || '').toLowerCase();
        if (!name || ['submit', 'button', 'file'].includes(type)) return;
        const v = String($(el).attr('value') || '');
        if (v) form.set(name, v);
    });
    form.set('user_name', username);
    form.set('user_pwd', password);
    let resp;
    try {
        resp = await post(base + '/user/login.html', form.toString(), {
            ...referer,
            Referer: base + '/user/login/',
            Cookie: jarHeader(jar),
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-Requested-With': 'XMLHttpRequest',
        });
    } catch (e) {
        return {valid: false, message: `登录请求失败：${e?.message || e}`};
    }
    const data = jsonOf(resp);
    const code = Number(data?.code);
    if (code === 1) return {valid: true, message: '登录成功'};
    // 站点错误码：1001 必填项缺失 / 1003 用户不存在 / 1004 账号被封禁
    const mapped = code === 1001 ? '请填写账号和密码'
        : code === 1003 ? '账号不存在或密码错误'
            : code === 1004 ? '账号已被封禁'
                : String(data?.msg || '').trim();
    return {valid: false, message: mapped ? `登录失败：${mapped}` : `登录失败（HTTP ${resp.status}）`};
}

/** 热搜（GDrile）：POST /pan/api/login（带门控 Cookie），拿到 token 即成功 */
async function resouVerify(values) {
    const r = await resouLogin({
        username: values.username,
        password: values.password,
        base: values.url || '',
    }, true);
    return r.ok
        ? {valid: true, message: '登录成功', nickname: r.nickname || ''}
        : {valid: false, message: r.message || '登录失败'};
}

/** 迷你影视：POST /api/auth/login（email / password），code=0 成功，82008 账号或密码错误 */
async function miniYingshiVerify(values) {
    const base = normUrl(values.url, 'https://www.miniyingshi.com');
    const email = String(values.username || '').trim();
    const password = String(values.password || '');
    if (!email || !password) return {valid: false, message: '请填写邮箱和密码'};
    const headers = {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: base,
        Referer: base + '/',
    };
    const call = async () => post(base + '/api/auth/login', JSON.stringify({email, password}), headers);
    let resp;
    try {
        resp = await call();
        // 站点挡了一层闸门（x-mys-gate: required），先过 /api/gate 再来一次
        if (resp.status === 403 && String(resp.headers?.['x-mys-gate'] || '') === 'required') {
            await get(base + '/api/gate', {Accept: 'application/json', Origin: base, Referer: base + '/'});
            resp = await call();
        }
    } catch (e) {
        return {valid: false, message: `登录请求失败：${e?.message || e}`};
    }
    const data = jsonOf(resp);
    if (Number(data?.code) === 0) return {valid: true, message: '登录成功'};
    const code = Number(data?.code);
    const msg = code === 82008 ? '邮箱或密码错误'
        : code === -2 ? '登录已失效'
            : String(data?.msg || '').trim() || `登录失败（${Number.isFinite(code) ? code : 'HTTP ' + resp.status}）`;
    return {valid: false, message: msg};
}

/** 通用 Cookie 校验：拿首页按登录态标记判断 */
async function cookieVerify(def, values) {
    const cookie = String(values.cookie || '').trim();
    if (!cookie) return {valid: false, message: '请先填写 Cookie'};
    const base = normUrl(values.url, def.defaultUrl);
    if (!base) return {valid: false, message: '站点地址无效'};
    let resp;
    try {
        resp = await get(base + '/', {Cookie: cookie, Referer: base + '/'});
    } catch (e) {
        return {valid: false, message: `请求站点失败：${e?.message || e}`};
    }
    const html = textOf(resp);
    if (!html || resp.status >= 400) return {valid: false, message: `站点返回 ${resp.status}，请检查站点地址`};
    if (def.markLogged && def.markLogged.test(html)) return {valid: true, message: 'Cookie 有效，已登录'};
    if (def.markGuest && def.markGuest.test(html)) return {valid: false, message: 'Cookie 无效或已过期（站点仍显示未登录）'};
    return {valid: true, message: 'Cookie 已保存（该站点首页没有登录态标记，无法进一步校验）'};
}

/** 豆哔用 B 站账号，直接查 nav 接口最准 */
async function biliCookieVerify(values) {
    const cookie = String(values.cookie || '').trim();
    if (!cookie) return {valid: false, message: '请先填写 B 站 Cookie'};
    let resp;
    try {
        resp = await get('https://api.bilibili.com/x/web-interface/nav', {
            Cookie: cookie,
            Referer: 'https://www.bilibili.com/',
            Accept: 'application/json',
        });
    } catch (e) {
        return {valid: false, message: `请求 B 站失败：${e?.message || e}`};
    }
    const data = jsonOf(resp);
    if (Number(data?.code) === 0 && data?.data?.isLogin) {
        return {valid: true, message: '登录成功', nickname: String(data.data.uname || '')};
    }
    return {valid: false, message: 'Cookie 无效或已过期（B 站返回未登录）'};
}

// ---------------- 哔哩哔哩扫码 ----------------

const biliQrSessions = new Map();
// 只保留「当前展示」的那个 key：刷新多次后，轮询必须对上界面上的那张码，
// 否则会拿旧码去查，用户扫了新码反而一直等不到登录。
let biliCurrentKey = '';
const biliHeaders = {
    'User-Agent': UA,
    Referer: 'https://www.bilibili.com/',
    Origin: 'https://www.bilibili.com',
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
};

async function biliGenerateQr() {
    // 官方网页版接口，直连避免代理转发异常
    const r = await req.get('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
        proxy: false, headers: biliHeaders, timeout: TIMEOUT_NORMAL,
        validateStatus: () => true, transformResponse: [(x) => x],
    });
    const data = jsonOf(r);
    if (r.status !== 200 || Number(data?.code) !== 0 || !data?.data?.qrcode_key || !data?.data?.url) {
        throw new Error(data?.message || '生成哔哩哔哩二维码失败');
    }
    biliCurrentKey = data.data.qrcode_key;
    biliQrSessions.set(data.data.qrcode_key, {at: Date.now()});
    if (biliQrSessions.size > 20) {
        const oldest = [...biliQrSessions.entries()]
            .filter(([k]) => k !== biliCurrentKey)
            .sort((a, b) => a[1].at - b[1].at)[0];
        if (oldest) biliQrSessions.delete(oldest[0]);
    }
    return qrcode.toBuffer(data.data.url, {width: 300, margin: 1});
}

async function biliPollQr(key) {
    const session = biliQrSessions.get(key);
    if (!session) throw new Error('请先刷新二维码');
    if (Date.now() - session.at > 180000) {
        biliQrSessions.delete(key);
        if (biliCurrentKey === key) biliCurrentKey = '';
        throw new Error('二维码已过期，请刷新二维码');
    }
    const r = await req.get('https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + encodeURIComponent(key), {
        proxy: false, headers: biliHeaders, timeout: TIMEOUT_NORMAL,
        validateStatus: () => true, transformResponse: [(x) => x],
    });
    const data = jsonOf(r)?.data || {};
    if (Number(data.code) === 0) {
        const jar = new Map();
        absorb(jar, r);
        // 部分浏览器响应不直接下发 SESSDATA，需要从成功跳转地址取
        if (!jar.has('SESSDATA') && data.url) {
            try {
                const query = new URL(data.url).searchParams;
                for (const name of ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']) {
                    const value = query.get(name);
                    if (value) jar.set(name, decodeURIComponent(value));
                }
            } catch (_) { /* 保留 set-cookie 结果 */ }
        }
        biliQrSessions.delete(key);
        if (biliCurrentKey === key) biliCurrentKey = '';
        const cookie = jarHeader(jar);
        if (!cookie.includes('SESSDATA=')) throw new Error('未获取到登录 Cookie，请重新扫码');
        return cookie;
    }
    if (Number(data.code) === 86038) {
        biliQrSessions.delete(key);
        if (biliCurrentKey === key) biliCurrentKey = '';
        throw new Error('二维码已失效，请刷新二维码');
    }
    if (Number(data.code) === 86101) throw new Error('等待扫码');
    if (Number(data.code) === 86090) throw new Error('已扫码，请在哔哩哔哩 App 中确认');
    throw new Error(data.message || '等待扫码确认');
}

// ---------------- 描述表 ----------------

const FIELD_ACCOUNT = [
    {name: 'username', label: '账号', placeholder: '站点用户名 / 邮箱'},
    {name: 'password', label: '密码', type: 'password', placeholder: '站点密码'},
];

const FIELD_COOKIE = [
    {name: 'cookie', label: 'Cookie', type: 'textarea', rows: 3, placeholder: '浏览器登录后复制整段 Cookie'},
];

/** Cookie 型站源：按站点给出「需要包含哪些字段」的占位提示与说明 */
const cookieField = (placeholder, hint) => [
    {name: 'cookie', label: 'Cookie', type: 'textarea', rows: 3, placeholder, hint},
];

const SOURCES = [
    {
        key: 'gying',
        name: '观影',
        kind: '账号密码',
        db: '/gying',
        fields: FIELD_ACCOUNT,
        hint: '站点有「浏览器安全验证」，点「保存并登录」会真实登录一次；成功后 Cookie 自动缓存，起播直接复用。站点域名在站源列表的「观影 域名」里改。',
        read: async (server) => {
            const [acc, state] = await Promise.all([gyingGetAccount(server), gyingGetState(server)]);
            return {
                username: acc.username,
                password: acc.password,
                nickname: state.nickname,
                lastCheck: state.lastCheck,
                lastError: state.lastError,
            };
        },
        write: async (server, values) => {
            await gyingSetAccount(server, {username: values.username, password: values.password});
        },
        verify: async (server, values) => {
            const r = await gyingVerify(server, values.username, values.password);
            return {valid: r.valid, message: r.message, nickname: r.nickname};
        },
        afterVerify: async (server, result) => {
            if (result.valid) await gyingSetState(server, {lastCheck: Date.now(), lastError: '', nickname: result.nickname || ''});
        },
    },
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
    },
    {
        key: 'resou',
        name: '热搜',
        kind: '账号密码',
        db: '/resou',
        fields: FIELD_ACCOUNT,
        hint: '热搜（GDrile）的网盘链接登录后才会返回。账号密码只存本地 /resou，点「保存并登录」会真实登录一次验证。',
        verify: async (server, values) => resouVerify(values),
    },
    {
        key: 'douyu',
        name: '斗鱼',
        kind: 'Cookie',
        db: '/douyu',
        fields: cookieField(
            '浏览器登录后复制整段 Cookie（需含 acf_auth= 或 dy_auth= 等字段）',
            '填写整段 Cookie，至少包含 acf_auth、acf_uid、acf_jwt_token 或 dy_auth 之一（整段粘贴最稳妥，形如 acf_auth=...; dy_auth=...; acf_uid=...）。获取方式：登录 douyu.com 后按 F12 → Network → 任意 douyu.com 请求 → Request Headers → 复制整段 Cookie。',
        ),
        hint: '可选。浏览器登录斗鱼后，按 F12 → Network → 任意 douyu.com 请求 → 复制 Request Headers 里的整段 Cookie 填这里。斗鱼对部分提供蓝光档的房间会扣留原画，带登录 Cookie 才解锁；不带也能看游客档位。Cookie 只存本地，站源请求官方接口时带上。',
        verify: async (server, values) => liveCookieVerify('斗鱼', values.cookie, [/dy_(auth|jwt_token|uid)=/, /acf_(auth|uid|jwt_token)=/]),
    },
    {
        key: 'huya',
        name: '虎牙',
        kind: 'Cookie',
        db: '/huya',
        fields: cookieField(
            '浏览器登录后复制整段 Cookie（需含 yyuid= 或 udb_uid= 等字段）',
            '填写整段 Cookie，至少包含 yyuid 或 udb_uid（登录态主要靠 udb_cred、udb_biztoken，整段粘贴最稳妥，形如 yyuid=...; udb_uid=...; udb_cred=...）。获取方式：登录 huya.com 后按 F12 → Network → 任意 huya.com 请求 → Request Headers → 复制整段 Cookie。',
        ),
        hint: '可选。浏览器登录虎牙后，按 F12 → Network → 任意 huya.com 请求 → 复制整段 Cookie 填这里。虎牙当前走官方页面本地签名（免中转），Cookie 主要供弹幕/账号态使用；不带也能正常看游客档位。Cookie 只存本地。',
        verify: async (server, values) => liveCookieVerify('虎牙', values.cookie, [/yyuid=/, /udb_uid=/]),
    },
];

/** 直播站 Cookie 轻量校验：含常见登录字段即认为有效，不发外部请求 */
async function liveCookieVerify(name, raw, markers) {
    const cookie = String(raw || '').trim();
    if (!cookie) return { valid: false, message: '请先填写 Cookie' };
    const hit = markers.some((re) => re.test(cookie));
    return {
        valid: hit,
        message: hit ? 'Cookie 已保存（含登录态字段）' : 'Cookie 已保存，但未识别到登录字段，可能无法解锁高码率',
    };
}

const byKey = (key) => SOURCES.find(s => s.key === key);

// Cookie 型站源共用一套「抓首页看登录标记」的校验
for (const def of SOURCES) {
    if (def.markLogged || def.markGuest) {
        def.verify = (server, values) => cookieVerify(def, values);
    }
}

// ---------------- 读写 ----------------

const readObject = async (server, db) => {
    const obj = await server.db.getObjectDefault(db, {});
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
};

/** 只写自己维护的字段，绝不整棵覆盖（/gying 下有 ck、/doubi 下有扫码票据） */
const writeFields = async (server, db, patch) => {
    for (const [k, v] of Object.entries(patch)) {
        await server.db.push(`${db}/${k}`, v);
    }
};

const readValues = async (server, def) => {
    if (def.read) return def.read(server);
    const obj = await readObject(server, def.db);
    const out = {};
    for (const f of def.fields) out[f.name] = String(obj?.[f.name] || '');
    if (def.urlField) out[def.urlField] = String(obj?.[def.urlField] || '') || def.defaultUrl || '';
    const check = obj?._loginCheck && typeof obj._loginCheck === 'object' ? obj._loginCheck : {};
    out.lastCheck = Number(check.at || 0);
    out.lastError = String(check.error || '');
    out.nickname = String(check.nickname || '');
    return out;
};

const isConfigured = (def, values) => {
    const optional = def.optionalFields || [];
    const required = [...def.fields.map(f => f.name), ...(def.urlField ? [def.urlField] : [])]
        .filter(n => !optional.includes(n));
    return required.every(n => String(values?.[n] || '').trim().length > 0);
};

const saveValues = async (server, def, body) => {
    const current = await readValues(server, def);
    const values = {...current};
    for (const f of def.fields) {
        if (body[f.name] === undefined) continue;
        values[f.name] = f.name === 'cookie' ? String(body[f.name] || '').trim() : String(body[f.name] || '');
        if (f.name === 'username') values[f.name] = values[f.name].trim();
    }
    if (def.urlField && body[def.urlField] !== undefined) {
        values[def.urlField] = normUrl(body[def.urlField], def.defaultUrl) || def.defaultUrl || '';
    }
    if (def.write) {
        await def.write(server, values);
        return values;
    }
    const patch = {};
    for (const f of def.fields) patch[f.name] = values[f.name];
    if (def.urlField) patch[def.urlField] = values[def.urlField];
    await writeFields(server, def.db, patch);
    return values;
};

const publicRow = (def, values) => {
    const configured = isConfigured(def, values);
    return {
        key: def.key,
        name: def.name,
        kind: def.kind,
        hint: def.hint || '',
        fields: def.fields,
        // 前端 <img src> 走的是页面绝对路径，必须带 /website 前缀（http 封装才带 baseURL）
        qrcode: def.key === 'doubi' ? '/website/site-accounts/doubi/qrcode' : '',
        urlField: def.urlField || '',
        urlLabel: def.urlLabel || '',
        defaultUrl: def.defaultUrl || '',
        configured,
        nickname: values.nickname || '',
        lastCheck: values.lastCheck || 0,
        lastError: values.lastError || '',
    };
};

export default async function siteAccounts(fastify) {
    fastify.get('/', async (req, res) => {
        const rows = [];
        for (const def of SOURCES) {
            let values = {};
            try {
                values = await readValues(req.server, def);
            } catch (e) {
                values = {};
            }
            rows.push(publicRow(def, values));
        }
        res.send({code: 0, data: rows});
    });

    fastify.get('/doubi/qrcode', async (req, res) => {
        try {
            const image = await biliGenerateQr();
            res.type('image/png').send(image);
        } catch (e) {
            res.code(500).send({code: -1, message: e?.message || '生成二维码失败'});
        }
    });

    fastify.post('/doubi/qrcode', async (req, res) => {
        try {
            const key = String(req.body?.qrcode_key || req.query?.qrcode_key || biliCurrentKey || '').trim();
            if (!key) return res.send({code: -1, message: '请先刷新二维码'});
            const cookie = await biliPollQr(key);
            // 扫到就直接入库：客户端就算轮询中断（切页 / 关面板）也不会白扫一次
            await writeFields(req.server, '/doubi', {cookie});
            res.send({code: 0, data: cookie});
        } catch (e) {
            res.send({code: -1, message: e?.message || '等待扫码'});
        }
    });

    fastify.get('/:key', async (req, res) => {
        const def = byKey(req.params.key);
        if (!def) return res.send({code: -1, message: '未登记的站源'});
        res.send({code: 0, data: await readValues(req.server, def)});
    });

    fastify.put('/:key', async (req, res) => {
        const def = byKey(req.params.key);
        if (!def) return res.send({code: -1, message: '未登记的站源'});
        const values = await saveValues(req.server, def, req.body || {});
        res.send({code: 0, data: publicRow(def, values)});
    });

    fastify.post('/:key/check', async (req, res) => {
        const def = byKey(req.params.key);
        if (!def) return res.send({code: -1, message: '未登记的站源'});
        // 校验接口不能把空值回写：前端表单可能是扫码前打开的旧快照（cookie 为空），
        // 一校验就会把刚扫码存进去的 Cookie 抹掉，表现为「扫码成功但提示请先填写 Cookie」
        const body = {...(req.body || {})};
        for (const f of def.fields) {
            if (body[f.name] !== undefined && !String(body[f.name] || '').trim()) delete body[f.name];
        }
        const values = await saveValues(req.server, def, body);
        if (!def.verify) {
            res.send({code: 0, data: {valid: true, message: '已保存（该站源无需在线校验）'}});
            return;
        }
        let result;
        try {
            result = await def.verify(req.server, values);
        } catch (e) {
            result = {valid: false, message: e?.message || '校验失败'};
        }
        if (def.afterVerify) {
            await def.afterVerify(req.server, result);
        } else {
            await writeFields(req.server, def.db, {
                _loginCheck: {
                    at: Date.now(),
                    error: result.valid ? '' : String(result.message || ''),
                    nickname: result.nickname || '',
                },
            });
        }
        res.send({code: 0, data: result});
    });

    fastify.delete('/:key', async (req, res) => {
        const def = byKey(req.params.key);
        if (!def) return res.send({code: -1, message: '未登记的站源'});
        const drop = async (path) => {
            try {
                await req.server.db.delete(path);
            } catch (e) { /* 路径不存在时忽略 */ }
        };
        for (const f of def.fields) await drop(`${def.db}/${f.name}`);
        if (def.urlField) await drop(`${def.db}/${def.urlField}`);
        await drop(`${def.db}/_loginCheck`);
        // 观影的登录态单独存在 nickname/lastError 上
        if (def.key === 'gying') {
            await gyingSetState(req.server, {nickname: '', lastCheck: 0, lastError: ''});
        }
        res.send({code: 0});
    });
}

export {SOURCES};

/**
 * 各站源账号是否「已填齐」——给站源列表的「已配置 / 未配置」徽章用。
 * 口径与账号页一致：必填字段（账号密码 / Cookie）全都填了才算配置完成。
 */
export const configuredMap = async (server) => {
    const out = {};
    for (const def of SOURCES) {
        try {
            const values = await readValues(server, def);
            out[def.key] = isConfigured(def, values);
        } catch (e) {
            out[def.key] = false;
        }
    }
    return out;
};
