/**
 * 自定义站源（「+ 添加」菜单的 Alist / 本地JS / 外部JS / 外部猫源）
 *
 * CMS 与 Emby 直接复用已有的 /cms/list、/emby/servers 配置面板，
 * 这里只管其余四类，统一存 /customSources/list：
 *   {key, name, kind, url, username, password, token, path, enabled}
 *
 * kind:
 *   alist        Alist v3 网盘（/api/fs/list + /api/fs/get）
 *   js-local     本地 JS 文件（绝对路径，进程内 vm 加载）
 *   js-external  远程 JS 文件（http/https URL）
 *   cat-external 远程猫源配置（JSON 数组，每项 {name, address} → 转成 CMS 采集源）
 */
import req from '../util/req.js';
import {invalidateSpiders} from '../util/spider-invalidate.js';
import {assertSafeUrl, safeGet} from '../util/safe-url.js';
import {resolveJsLocalPath} from '../util/fs-safe.js';

const DB = '/customSources';

export const KINDS = [
    {value: 'alist', label: 'Alist', need: ['url', 'token'], desc: 'Alist v3 地址 + 令牌（或账号密码）'},
    {value: 'js-local', label: '本地JS', need: ['path'], desc: '本机 JS 文件路径（须在白名单目录内）'},
    {value: 'js-external', label: '外部JS', need: ['url'], desc: '远程 JS 脚本 URL'},
    {value: 'cat-external', label: '外部猫源', need: ['url'], desc: '远程 JSON：采集源列表 [{name,address}]'},
];

const sanitize = (row) => ({
    key: String(row?.key || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40),
    name: String(row?.name || '').trim().slice(0, 40),
    kind: String(row?.kind || 'alist'),
    url: String(row?.url || '').trim(),
    username: String(row?.username || ''),
    password: String(row?.password || ''),
    token: String(row?.token || ''),
    path: String(row?.path || '').trim(),
    enabled: row?.enabled !== false,
});

export const getList = async (server) => {
    const obj = await server.db.getObjectDefault(`${DB}/list`, []);
    return Array.isArray(obj) ? obj.map(sanitize).filter(r => r.key && r.name) : [];
};

export const setList = async (server, rows) => {
    const list = (Array.isArray(rows) ? rows : []).map(sanitize).filter(r => r.key && r.name);
    await server.db.push(`${DB}/list`, list);
    return list;
};

export default async function customSources(fastify) {
    fastify.get('/list', async (req, res) => {
        res.send({ code: 0, data: await getList(req.server) });
    });

    fastify.put('/list', async (req, res) => {
        const data = await setList(req.server, req.body);
        invalidateSpiders();
        res.send({ code: 0, data });
    });

    fastify.post('/add', async (req, res) => {
        const rows = await getList(req.server);
        const row = sanitize(req.body || {});
        if (!row.name) return res.send({ code: -1, message: '请填写名称' });
        if (!row.key) row.key = `cs_${row.kind}_${Date.now().toString(36)}`;
        if (rows.some(r => r.key === row.key)) return res.send({ code: -1, message: '标识重复，请换个名称' });
        rows.push(row);
        await setList(req.server, rows);
        invalidateSpiders();
        res.send({ code: 0, data: row });
    });

    fastify.delete('/:key', async (req, res) => {
        const rows = (await getList(req.server)).filter(r => r.key !== req.params.key);
        await setList(req.server, rows);
        invalidateSpiders();
        res.send({ code: 0 });
    });

    /** 连通性测试：只做轻量探测，不执行脚本内容 */
    fastify.post('/test', async (req, res) => {
        const row = sanitize(req.body || {});
        try {
            if (row.kind === 'js-local') {
                const fs = await import('node:fs/promises');
                const st = await fs.stat(resolveJsLocalPath(row.path));
                return res.send({ code: 0, data: { ok: true, message: `文件存在（${st.size} 字节）` } });
            }
            if (row.kind === 'js-external' || row.kind === 'cat-external') {
                const r = await safeGet(row.url, { timeout: 10000, transformResponse: [(x) => x] }, {allowPrivate: true, allowLoopback: true});
                return res.send({ code: 0, data: { ok: true, message: `HTTP ${r.status}，${String(r.data || '').length} 字节` } });
            }
            if (row.kind === 'alist') {
                const base = row.url.replace(/\/+$/, '');
                await assertSafeUrl(base, {allowPrivate: true, allowLoopback: true});
                const headers = row.token ? { Authorization: row.token } : {};
                const r = await req.post(base + '/api/fs/list', { path: row.path || '/', page: 1, per_page: 1, refresh: false },
                    { headers, timeout: 10000, validateStatus: () => true });
                const ok = r.status === 200 && (r.data?.code === 200 || Array.isArray(r.data?.data?.content));
                return res.send({ code: ok ? 0 : -1, data: { ok, message: ok ? '连接成功' : `HTTP ${r.status}：${JSON.stringify(r.data || '').slice(0, 160)}` } });
            }
            res.send({ code: -1, message: '未知类型' });
        } catch (e) {
            res.send({ code: -1, message: e?.message || '连接失败' });
        }
    });
}
