/**
 * 我的网盘 · 迅雷云盘
 *
 * 凭证：website/xunlei 登录后写 /xunlei（accessToken / refreshToken / deviceId / userId）
 * 列表：GET api-pan.xunlei.com/drive/v1/files，需先取 captcha_token
 * 直链：GET /drive/v1/files/{id} 返回 web_content_link 或 medias[].link.url
 *
 * 踩过的坑：
 *  1. 迅雷的 refresh_token 是「一次性轮换」的：每次换 access_token 都会下发新的
 *     refresh_token，旧的立刻作废（invalid_grant: has been refresh）。所以必须
 *     拿到新的立刻写回 DB，否则下次一定登录失败。早期版本只在 access_token
 *     有效期内复用、过期才刷新，且刷新后没落盘 refresh_token，登录态一天就废。
 *  2. captcha_sign 不能用真实时间戳现算，服务端会判 invalid captcha_sign；
 *     必须用 pan.xunlei.com web 端那组固定签名。
 */
import {client, item, brief} from './common.js';
import {TIMEOUT_LONG, TIMEOUT_NORMAL} from '../timeouts.js';

const PAN_API = 'https://api-pan.xunlei.com';
const USER_API = 'https://xluser-ssl.xunlei.com';
const CLIENT_ID = 'Xp6vsxz_7IYVw2BB';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
const LANG = 'zh,en-GB;q=0.9,en-US;q=0.8,en;q=0.7,zh-CN;q=0.6';

/** pan.xunlei.com web 端的固定签名（现算会被判 invalid captcha_sign） */
const WEB_PACKAGE = 'pan.xunlei.com';
const WEB_VERSION = '1.92.9';
const WEB_SIGN = '1.98cda33124387df2c03dea12799af2af';
const WEB_TS = '1757397551603';

const state = async (server) => await server.db.getObjectDefault('/xunlei', {});

let memToken = '';

/**
 * 取可用 access_token。
 * 只有在确实快过期时才刷新——刷新会消耗 refresh_token，不能滥用。
 */
async function accessToken(server, force = false) {
    const s = await state(server);
    if (!s?.refreshToken && !s?.accessToken) return '';
    const fresh = s.accessToken && Number(s.expireTime || 0) > Date.now() + 120000;
    if (fresh && !force) return s.accessToken;
    if (memToken && !force) return memToken;
    if (!s?.refreshToken) return s?.accessToken || '';

    const r = await client.post(`${USER_API}/v1/auth/token`, {
        client_id: CLIENT_ID,
        grant_type: 'refresh_token',
        refresh_token: s.refreshToken,
    }, {
        headers: {
            'content-type': 'application/json;charset=utf-8',
            'user-agent': UA,
            'x-device-id': s.deviceId || '',
            'x-client-id': CLIENT_ID,
        },
        timeout: TIMEOUT_NORMAL,
    });
    const d = r.data || {};
    if (!d.access_token) {
        // 刷新失败：若是 refresh_token 已被轮换，只能提示重新登录
        const reason = String(d.error_description || d.error || '');
        console.error('[xunlei] refresh 失败:', reason.slice(0, 160));
        return s.accessToken || '';
    }

    // 关键：refresh_token 会轮换，必须立刻连同 access_token 一起写回
    const next = {
        ...s,
        accessToken: d.access_token,
        refreshToken: d.refresh_token || s.refreshToken,
        expireTime: Date.now() + Number(d.expires_in || 7200) * 1000,
    };
    await server.db.push('/xunlei', next);
    memToken = next.accessToken;
    return next.accessToken;
}

/** 用 web 端固定签名换 captcha_token */
async function captchaToken(server, action) {
    const s = await state(server);
    const deviceId = s?.deviceId || '';
    if (!deviceId) return '';
    const r = await client.post(`${USER_API}/v1/shield/captcha/init`, {
        client_id: CLIENT_ID,
        action,
        device_id: deviceId,
        captcha_token: '',
        meta: {
            username: '',
            phone_number: s?.mobile || '',
            email: '',
            package_name: WEB_PACKAGE,
            client_version: WEB_VERSION,
            captcha_sign: WEB_SIGN,
            timestamp: WEB_TS,
            user_id: String(s?.userId || ''),
        },
    }, {
        headers: {'User-Agent': UA, 'Content-Type': 'application/json', 'accept-language': LANG},
        timeout: TIMEOUT_NORMAL,
    });
    return r.data?.captcha_token || '';
}

/** 先拿一次 USER_SECURITY_TOKEN，后续 drive 接口才不报 captcha_invalid */
async function securityToken(server, token) {
    try {
        const cap = await captchaToken(server, 'get:/drive/v1/privilege/USER_SECURITY_TOKEN');
        const s = await state(server);
        await client.get(`${PAN_API}/drive/v1/privilege/USER_SECURITY_TOKEN`, {
            headers: {
                'User-Agent': UA,
                'accept-language': LANG,
                authorization: `Bearer ${token}`,
                'content-type': 'application/json',
                'x-captcha-token': cap,
                'x-client-id': CLIENT_ID,
                'x-device-id': s?.deviceId || '',
            },
            timeout: TIMEOUT_NORMAL,
        });
    } catch (e) {
        // 拿不到也继续试，部分账号不需要
        console.warn('[xunlei] security token:', e?.message);
    }
}

const isAuthError = (data) => {
    const code = Number(data?.error_code || 0);
    return code === 16 || /unauthenticated|重新登录/i.test(String(data?.error || data?.error_description || ''));
};

/** 验证码失效：error_code 9 / captcha_invalid（迅雷风控前置校验没过） */
const isCaptchaError = (data) => {
    const code = Number(data?.error_code || 0);
    return code === 9 || /captcha_invalid|验证码无效|captcha_sign/i.test(
        String(data?.error || data?.error_description || '')
    );
};

async function panGet(server, path, params, action, {retry = true} = {}) {
    const token = await accessToken(server);
    if (!token) throw new Error('迅雷云盘未登录');
    const s = await state(server);
    const cap = await captchaToken(server, action).catch(() => '');
    const r = await client.get(PAN_API + path, {
        headers: {
            'User-Agent': UA,
            'accept-language': LANG,
            Authorization: `Bearer ${token}`,
            'x-device-id': s?.deviceId || '',
            'x-client-id': CLIENT_ID,
            ...(cap ? {'x-captcha-token': cap} : {}),
        },
        params,
        timeout: TIMEOUT_LONG,
    });
    // 风控前置校验没过时，先补一次 USER_SECURITY_TOKEN 再重试：
    // drive 接口要求先拿到该 token，否则一律 captcha_invalid
    if (retry && isCaptchaError(r.data)) {
        await securityToken(server, token);
        return panGet(server, path, params, action, {retry: false});
    }
    return {status: r.status, data: r.data || {}};
}

export default {
    meta: {key: 'xunlei', name: '迅雷云盘', root: ''},

    async ready(server) {
        try {
            const s = await state(server);
            return !!(s?.accessToken || s?.refreshToken);
        } catch (e) {
            return false;
        }
    },

    async list(server, parentId = '', page = 1) {
        const params = {
            parent_id: parentId || '',
            limit: 100,
            filters: JSON.stringify({trashed: {eq: false}}),
            with_audit: true,
            thumbnail_size: 'SIZE_SMALL',
        };

        let r = await panGet(server, '/drive/v1/files', params, 'GET:drive/v1/files');

        // 认证失败：清掉内存缓存，强制刷一次再试（并先把 security token 补上）
        if (r.status === 401 || isAuthError(r.data)) {
            memToken = '';
            const token = await accessToken(server, true);
            if (token) {
                await securityToken(server, token);
                r = await panGet(server, '/drive/v1/files', params, 'GET:drive/v1/files');
            }
        }

        if (r.status === 401 || isAuthError(r.data)) {
            throw new Error('迅雷云盘登录已失效，请重新短信登录');
        }
        if (isCaptchaError(r.data)) {
            throw new Error('迅雷云盘风控校验未通过（captcha_invalid），请稍后重试或重新登录');
        }
        if (r.status >= 400) {
            throw new Error(`迅雷云盘目录获取失败：${r.status} ${brief(r.data, 120)}`);
        }
        const arr = Array.isArray(r.data?.files) ? r.data.files : [];
        return {
            total: arr.length,
            items: arr.map(it => item({
                id: it.id,
                name: it.name,
                dir: String(it.kind || '').includes('folder'),
                size: it.size,
            })).filter(it => it.id && it.name),
        };
    },

    async link(server, it) {
        const r = await panGet(server, `/drive/v1/files/${it.id}`, {
            with_audit: true,
            thumbnail_size: 'SIZE_LARGE',
        }, 'GET:drive/v1/files');
        const d = r.data || {};
        const url = d.web_content_link
            || d.medias?.find(m => m?.link?.url)?.link?.url
            || '';
        if (!url) throw new Error(`迅雷云盘直链获取失败：${brief(d, 150)}`);
        return {url, headers: {'User-Agent': UA, Referer: 'https://pan.xunlei.com/'}};
    },
};
