import axios from 'axios';
import crypto from 'crypto';
import {invalidateSpiders} from '../util/spider-invalidate.js';
import {assertSafeUrl} from '../util/safe-url.js';
import {TIMEOUT_NORMAL} from '../util/timeouts.js';

const DEVICE_ID = 'catpaw-emby-' + crypto.createHash('md5').update(String(process.pid) + 'catpaw').digest('hex').slice(0, 12);
const AUTH_HEADER = `MediaBrowser Client="CatPaw", Device="Server", DeviceId="${DEVICE_ID}", Version="1.0.0"`;

export const getCache = async (server) => {
    const obj = await server.db.getObjectDefault(`/emby`, {});
    return Array.isArray(obj?.servers) ? obj.servers : (server.config.emby?.servers || []);
};

export const setCache = async (server, servers) => {
    await server.db.push(`/emby/servers`, servers);
};

// 必须 proxy:false：客户端跑在有代理环境变量时，axios 会把 https:443 走成本机代理的明文 HTTP，
// Emby 侧直接 400（cloudflare: plain HTTP request was sent to HTTPS port）
const client = axios.create({timeout: TIMEOUT_NORMAL, proxy: false});

function normalizeHost(host) {
    let h = String(host || '').trim();
    if (!h) return '';
    if (!/^https?:\/\//i.test(h)) h = 'https://' + h;
    return h.replace(/\/+$/, '');
}

async function embyGet(host, path, token, params) {
    const base = normalizeHost(host);
    // 服务端代取地址：只允许 http/https，环回与 link-local 一律拦掉（Emby 常在内网，私网放行）
    await assertSafeUrl(base, {allowPrivate: true, allowLoopback: true});
    const {data} = await client.get(base + path, {
        headers: {'X-Emby-Token': token, 'X-Emby-Authorization': AUTH_HEADER},
        params,
    });
    return data;
}

/** 登录并探测媒体库 */
export async function loginServer(host, username, password) {
    const h = normalizeHost(host);
    if (!h || !username) throw new Error('服务器地址和用户名必填');
    await assertSafeUrl(h, {allowPrivate: true, allowLoopback: true});
    const {data} = await client.post(`${h}/Users/AuthenticateByName`, {
        Username: username,
        Pw: password || '',
    }, {
        headers: {
            'Content-Type': 'application/json',
            'X-Emby-Authorization': AUTH_HEADER,
        },
    });
    const token = data?.AccessToken;
    const userId = data?.User?.Id;
    if (!token || !userId) throw new Error('登录失败：未取到 AccessToken');
    const views = await embyGet(h, `/Users/${userId}/Views`, token);
    const libraries = (views?.Items || []).map(v => ({
        id: v.Id,
        name: v.Name,
        collectionType: v.CollectionType || '',
    }));
    return {
        id: crypto.createHash('md5').update(h + username).digest('hex').slice(0, 10),
        name: data?.User?.Name || username,
        host: h,
        username,
        password: password || '',
        token,
        userId,
        deviceId: DEVICE_ID,
        libraries,
    };
}

export default async function emby(fastify) {
    fastify.get('/servers', async (req, res) => {
        res.send({code: 0, data: await getCache(req.server)});
    });

    fastify.put('/servers', async (req, res) => {
        const list = Array.isArray(req.body) ? req.body : [];
        await setCache(req.server, list);
        invalidateSpiders();
        res.send({code: 0});
    });

    fastify.delete('/servers', async (req, res) => {
        await req.server.db.delete('/emby/servers');
        invalidateSpiders();
        res.send({code: 0});
    });

    /** 新增/更新单台服务器：登录验证 + 拉取媒体库 */
    fastify.post('/login', async (req, res) => {
        try {
            const {host, username, password, name} = req.body || {};
            const server = await loginServer(host, username, password);
            if (name) server.name = name;
            const list = await getCache(req.server);
            const idx = list.findIndex(s => s.id === server.id);
            if (idx >= 0) list[idx] = {...list[idx], ...server};
            else list.push(server);
            await setCache(req.server, list);
            invalidateSpiders();
            res.send({code: 0, data: server});
        } catch (e) {
            res.code(500).send({code: 1, message: e?.response?.data?.Message || e.message});
        }
    });

    /** 重新探测媒体库（token 过期时先用账号密码重新登录） */
    fastify.post('/refresh', async (req, res) => {
        try {
            const id = req.body?.id;
            const list = await getCache(req.server);
            const idx = list.findIndex(s => s.id === id);
            if (idx < 0) throw new Error('服务器不存在');
            const old = list[idx];
            const fresh = await loginServer(old.host, old.username, old.password);
            list[idx] = {...old, ...fresh, id: old.id, name: old.name || fresh.name};
            await setCache(req.server, list);
            res.send({code: 0, data: list[idx]});
        } catch (e) {
            res.code(500).send({code: 1, message: e?.response?.data?.Message || e.message});
        }
    });

    /** 连通性测试 */
    fastify.get('/check', async (req, res) => {
        const list = await getCache(req.server);
        const out = [];
        for (const s of list) {
            try {
                const info = await embyGet(s.host, '/System/Info/Public', null);
                out.push({id: s.id, ok: true, version: info?.Version || ''});
            } catch (e) {
                out.push({id: s.id, ok: false, message: e.message});
            }
        }
        res.send({code: 0, data: out});
    });
}

export {embyGet, normalizeHost};
