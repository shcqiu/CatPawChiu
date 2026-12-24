/**
 * WebDAV 配置同步
 *
 * 把整份配置库（与「导出」按钮同一份数据）打包成带时间戳的 JSON 信封，
 * 通过 WebDAV 的 PROPFIND / MKCOL / PUT / GET 备份到 NAS / 坚果云 / Nextcloud 等。
 *
 * 信封格式：{__catpaw: 1, at: <毫秒>, host: <标识>, data: <配置库>}
 * 也兼容直接上传的裸配置文件（「导出」的 JSON），pull 时会自动识别。
 *
 * 注意：/webdav 自身配置、/webdavBackup 与 /backupSnapshot 本地快照**不参与备份**，
 * 否则每次 push 都会把上一次的快照一起塞进去，文件无限膨胀。
 */
import req from '../util/req.js';
import {mergeLocalCredentials} from '../util/credential-store.js';
import {cleanExportConfig} from '../util/config-export.js';
import {TIMEOUT_SLOW} from '../util/timeouts.js';

const DB = '/webdav';
const SNAPSHOT = '/webdavBackup';
const ENVELOPE = '__catpaw';

const baseHeaders = (cfg) => {
    const h = { 'Content-Type': 'application/xml; charset=utf-8' };
    if (cfg.username) {
        h.Authorization = 'Basic ' + Buffer.from(`${cfg.username}:${cfg.password || ''}`).toString('base64');
    }
    return h;
};

const normalize = (s) => String(s || '').trim().replace(/\/+$/, '');

/** 把 WebDAV 返回的 XML 报错压成一行，避免整段 <d:error> 灌进界面 */
function errText(status, data) {
    const raw = String(data || '');
    const m = raw.match(/<s:message>([\s\S]*?)<\/s:message>/i) || raw.match(/<s:exception>([\s\S]*?)<\/s:exception>/i);
    const plain = (m ? m[1] : raw.replace(/<[^>]+>/g, ' ')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    return `HTTP ${status || '?'}${plain ? ' ' + plain.slice(0, 80) : ''}`;
}


/** 把 url + path 拼成一个完整 URL（path 允许带子目录） */
function remoteUrl(cfg) {
    const base = normalize(cfg.url);
    let path = String(cfg.path || '').trim();
    if (!path) path = '/catpaw-config.json';
    if (!path.startsWith('/')) path = '/' + path;
    // url 里可能已经带了 webdav 路径（如 /remote.php/dav/files/user/），path 再往后拼
    return base + path;
}

const parentUrl = (fileUrl) => fileUrl.replace(/\/[^/]*$/, '');

/** PROPFIND 的请求体：坚果云、Nextcloud 对空 body 会直接 400 */
const PROPFIND_BODY = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';

/** 配置里 path 的目录部分；'' 表示直接放在 WebDAV 根目录 */
function dirOfPath(cfg) {
    let path = String(cfg.path || '').trim();
    if (!path) path = '/catpaw-config.json';
    if (!path.startsWith('/')) path = '/' + path;
    return path.replace(/\/[^/]*$/, '');
}

/**
 * 坚果云这类服务不允许在 WebDAV 根目录下直接 PUT 新文件（回 404 ObjectNotFound），
 * 必须在子目录里。根目录配置时给一个 /CatPaw 兜底地址，上传失败再用它。
 */
function rootFallbackUrl(cfg) {
    if (dirOfPath(cfg)) return '';
    let path = String(cfg.path || '').trim() || '/catpaw-config.json';
    if (!path.startsWith('/')) path = '/' + path;
    return normalize(cfg.url) + '/CatPaw' + path;
}

const relPath = (cfg, url) => url.slice(normalize(cfg.url).length);

/** 逐段建目录：WebDAV 的 MKCOL 不会自动建父级，409 表示父级不存在 */
async function ensureDir(cfg, dirUrl) {
    const h = baseHeaders(cfg);
    const probe = await dav('PROPFIND', dirUrl, h, PROPFIND_BODY, { Depth: '0' });
    if ([200, 207, 301, 302].includes(probe.status)) return;
    const base = normalize(cfg.url);
    const rel = dirUrl.slice(base.length);
    const parts = rel.split('/').filter(Boolean);
    let cur = base;
    for (const part of parts) {
        cur += '/' + part;
        const r = await dav('MKCOL', cur, h, '', {});
        if (![200, 201, 204, 405].includes(r.status) && r.status !== 409 && r.status !== 423) {
            throw new Error(`创建目录失败：HTTP ${r.status}`);
        }
    }
}

async function dav(method, url, headers, data, extra = {}) {
    const opts = {
        method,
        url,
        headers: { ...headers, ...(extra.headers || {}) },
        data,
        timeout: extra.timeout || 15000,
        validateStatus: () => true,
        transformResponse: [(x) => x],
        // 不走系统代理：WebDAV 基本都在局域网 / 同一台机器上
        proxy: false,
    };
    if (extra.Depth) opts.headers.Depth = extra.Depth;
    return req.request(opts);
}

const getConfig = async (server) => {
    const obj = await server.db.getObjectDefault(DB, {});
    return {
        url: String(obj?.url || ''),
        username: String(obj?.username || ''),
        password: String(obj?.password || ''),
        path: String(obj?.path || '/catpaw-config.json'),
        auto: Boolean(obj?.auto ?? obj?.autoBackup),
        autoBackup: Boolean(obj?.autoBackup ?? obj?.auto),
        lastAutoBackupDate: String(obj?.lastAutoBackupDate || ''),
        lastPushAt: Number(obj?.lastPushAt || 0),
        lastPullAt: Number(obj?.lastPullAt || 0),
        lastError: String(obj?.lastError || ''),
    };
};

const patch = async (server, values) => {
    for (const [k, v] of Object.entries(values)) {
        await server.db.push(`${DB}/${k}`, v);
    }
};

/** 剥离自身配置与本地快照（含 backupSnapshot），避免备份自增长 */
export const exportData = async (server) => {
    const all = await server.db.getData('/');
    return cleanExportConfig(all, ['webdav', 'webdavBackup']);
};

const parseRemote = (text) => {
    const obj = JSON.parse(text);
    if (obj && typeof obj === 'object' && !Array.isArray(obj) && obj[ENVELOPE] === 1) {
        return { at: Number(obj.at) || 0, data: obj.data };
    }
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return { at: 0, data: obj };
    throw new Error('远端文件格式不是配置库 JSON');
};

export async function webdavPush(server) {
    const cfg = await getConfig(server);
    if (!cfg.url) throw new Error('请先填写 WebDAV 地址');
    const primary = remoteUrl(cfg);
    const fallback = rootFallbackUrl(cfg);
    const targets = fallback ? [primary, fallback] : [primary];
    const envelope = {
        [ENVELOPE]: 1,
        at: Date.now(),
        host: 'catpaw-nodejs',
        data: await exportData(server),
    };
    const body = JSON.stringify(envelope, null, 2);
    const h = { ...baseHeaders(cfg), 'Content-Type': 'application/json; charset=utf-8' };

    let last = null;
    for (const target of targets) {
        try {
            await ensureDir(cfg, parentUrl(target));
        } catch (e) {
            last = { status: 0, data: e?.message || String(e) };
            continue;
        }
        const r = await dav('PUT', target, h, body, { timeout: TIMEOUT_SLOW });
        if ([200, 201, 204].includes(r.status)) {
            const moved = target !== primary;
            const at = envelope.at;
            // 兜底成功后把实际路径写回配置，下次直接命中，不再多试一次
            if (moved) await patch(server, { path: relPath(cfg, target) });
            await patch(server, { lastPushAt: at, lastError: '' });
            return { at, size: body.length, url: target, moved };
        }
        last = r;
        // 只有路径类问题才换兜底路径，认证失败 / 服务端错误直接报错
        if (![403, 404, 409].includes(r.status)) break;
    }
    throw new Error(`上传失败：${errText(last?.status, last?.data)}`);
}

/** 读取远端备份：先按配置路径，读不到再试 /CatPaw 兜底路径 */
async function readRemote(cfg) {
    const primary = remoteUrl(cfg);
    const fallback = rootFallbackUrl(cfg);
    const targets = fallback ? [primary, fallback] : [primary];
    let last = { status: 0, data: '' };
    for (const url of targets) {
        const r = await dav('GET', url, baseHeaders(cfg), '', { timeout: TIMEOUT_SLOW });
        if (r.status === 200) return { status: 200, data: r.data, url };
        last = r;
    }
    return last;
}

export async function webdavPull(server) {
    const cfg = await getConfig(server);
    if (!cfg.url) throw new Error('请先填写 WebDAV 地址');
    const r = await readRemote(cfg);
    if (r.status !== 200) throw new Error(`读取失败：${errText(r.status, r.data)}（远端还没有备份？）`);
    if (r.url && r.url !== remoteUrl(cfg)) await patch(server, { path: relPath(cfg, r.url) });
    const parsed = parseRemote(String(r.data || ''));
    if (!parsed.data || typeof parsed.data !== 'object' || Array.isArray(parsed.data)) throw new Error('远端配置为空或格式错误');
    // 恢复前先把当前配置留一份本地快照，误点还能救回来
    const localWd = await server.db.getObjectDefault(DB, {});
    const snapshot = { at: Date.now(), data: JSON.parse(JSON.stringify(await server.db.getData('/') || {})) };
    // 远端备份可能来自旧设备、缺少 Cookie；合并本机非空凭证，避免同步一次登录态全没
    const incoming = await mergeLocalCredentials(server, parsed.data);
    await server.db.push('/', incoming, true);
    await server.db.push(SNAPSHOT, snapshot, true);
    // 远端刻意不含 /webdav，恢复后把本机连接配置写回去，避免「恢复完同步配置没了」
    if (Object.keys(localWd || {}).length) await server.db.push(DB, localWd, true);
    await patch(server, { lastPullAt: Date.now(), lastError: '' });
    return { at: parsed.at, keys: Object.keys(parsed.data).length };
}

/** 双向同步：远端比本地最后一次 push 新 → 拉取；否则把本地推上去 */
export async function webdavSync(server) {
    const cfg = await getConfig(server);
    if (!cfg.url) throw new Error('请先填写 WebDAV 地址');
    // 直接用 GET 判断：PROPFIND 在坚果云上还可能因根目录 404 误判，而时间戳必须读文件才知道
    const get = await readRemote(cfg);
    if (get.status !== 200) return { action: 'push', ...(await webdavPush(server)) };
    let remoteAt = 0;
    try { remoteAt = parseRemote(String(get.data || '')).at; } catch (_) { /* 裸文件 → 当成本地更新 */ }
    if (remoteAt > cfg.lastPushAt) return { action: 'pull', ...(await webdavPull(server)) };
    return { action: 'push', ...(await webdavPush(server)) };
}

const markError = async (server, e) => {
    try { await patch(server, { lastError: String(e?.message || e) }); } catch (_) { /* 忽略 */ }
};

/** 每日首次打开配置页时自动备份一次（对齐上游源的 autoBackup 行为） */
function maybeAutoBackup(server) {
    getConfig(server).then(cfg => {
        if (!cfg.autoBackup || !cfg.url) return;
        const d = new Date();
        const today = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        if (cfg.lastAutoBackupDate === today) return;
        return patch(server, { lastAutoBackupDate: today })
            .then(() => webdavPush(server))
            .then(() => console.log('[webdav] 每日自动备份完成'))
            .catch(e => markError(server, e));
    }).catch(() => { /* 配置读取失败就跳过 */ });
}

export default async function webdav(fastify) {
    fastify.get('/config', async (req, res) => {
        const data = await getConfig(req.server);
        maybeAutoBackup(req.server);   // 不阻塞响应
        res.send({ code: 0, data });
    });

    fastify.put('/config', async (req, res) => {
        const b = req.body || {};
        const auto = Boolean(b.auto ?? b.autoBackup);
        await patch(req.server, {
            url: normalize(b.url),
            username: String(b.username || ''),
            password: b.password === undefined || b.password === '' ? (await getConfig(req.server)).password : String(b.password),
            path: String(b.path || '/catpaw-config.json'),
            auto,
            autoBackup: auto,
        });
        res.send({ code: 0 });
    });

    fastify.post('/test', async (req, res) => {
        try {
            const cfg = await getConfig(req.server);
            if (!cfg.url) throw new Error('请先填写 WebDAV 地址');
            // 空 body 的 PROPFIND 坚果云会回 400，必须带 XML 体
            const dirUrl = parentUrl(remoteUrl(cfg)) || normalize(cfg.url);
            const r = await dav('PROPFIND', dirUrl, baseHeaders(cfg), PROPFIND_BODY, { Depth: '0' });
            if ([401, 403].includes(r.status)) throw new Error('账号或密码不对（HTTP 401/403）');
            if (r.status === 404) {
                await ensureDir(cfg, dirUrl);
                return res.send({ code: 0, data: { ok: true, message: '连接成功，已创建远程目录' } });
            }
            if (![200, 207, 301, 302].includes(r.status)) throw new Error(`服务端返回 HTTP ${r.status}`);
            res.send({ code: 0, data: { ok: true, message: '连接成功' } });
        } catch (e) {
            await markError(req.server, e);
            res.send({ code: -1, message: e?.message || '连接失败' });
        }
    });

    fastify.post('/push', async (req, res) => {
        try { res.send({ code: 0, data: await webdavPush(req.server) }); }
        catch (e) { await markError(req.server, e); res.send({ code: -1, message: e?.message || '上传失败' }); }
    });

    fastify.post('/pull', async (req, res) => {
        try { res.send({ code: 0, data: await webdavPull(req.server) }); }
        catch (e) { await markError(req.server, e); res.send({ code: -1, message: e?.message || '恢复失败' }); }
    });

    fastify.post('/sync', async (req, res) => {
        try { res.send({ code: 0, data: await webdavSync(req.server) }); }
        catch (e) { await markError(req.server, e); res.send({ code: -1, message: e?.message || '同步失败' }); }
    });
}
