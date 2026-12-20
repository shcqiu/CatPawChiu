/**
 * 夸克 / UC 同源适配器工厂
 * 两家都是 ucpro 体系，只有域名、UA 与 pr 参数不同。
 *
 * 关键差异（实测）：
 *   UC  的 file/sort 只认 pr=UCBrowser；传 ucpro 会被当成未登录 guest 直接 401。
 *   夸克 只认 pr=ucpro。
 * 因此 pr 由调用方传入，不再写死。
 *
 * 另外两家都会用 set-cookie 里的 __puus 续期，必须写回 DB，
 * 否则 cookie 一旦到期就直接失效（表现为「明明登录了却 401」）。
 */
import {client, item, brief} from './common.js';

/** 从 set-cookie 里取 __puus 新值 */
const pickPuus = (headers) => {
    const sc = headers?.['set-cookie'];
    if (!sc) return '';
    const joined = Array.isArray(sc) ? sc.join(';;;') : String(sc);
    const m = joined.match(/__puus=([^;]+)/);
    return m ? m[1] : '';
};

const replacePuus = (cookie, value) => {
    const str = String(cookie || '');
    if (!value) return str;
    if (/__puus=[^;]+/.test(str)) return str.replace(/__puus=[^;]+/, `__puus=${value}`);
    return str.replace(/;?\s*$/, '') + `;__puus=${value};`;
};

export function makeQuarkUc({key, name, host, referer, ua, pr, getCache, setCache}) {
    const headers = (cookie) => ({'User-Agent': ua, Referer: referer, Cookie: cookie});

    /**
     * 发请求并把 __puus 续期写回。
     * 返回 {status, data}，由调用方判断业务错误。
     */
    const call = async (server, cookie, path, {method = 'GET', params, body} = {}) => {
        // UC 走本机代理会被重定向成死循环，必须直连；夸克保持原样
        const opt = {headers: headers(cookie), params, ...(key === 'uc' ? {proxy: false} : {})};
        const r = method === 'POST'
            ? await client.post(host + path, body || {}, opt)
            : await client.get(host + path, opt);

        // 先把续期写回，即使这次业务失败也算拿到了新令牌
        const next = pickPuus(r.headers);
        if (next && String(cookie).match(/__puus=([^;]+)/)?.[1] !== next && setCache) {
            try {
                await setCache(server, replacePuus(cookie, next));
            } catch (e) {
                console.error(`${name} cookie 续期写回失败:`, e?.message);
            }
        }
        return {status: r.status, data: r.data || {}};
    };

    /** pr 参数：UC 必须 UCBrowser，夸克必须 ucpro */
    const baseParams = {pr: pr || 'ucpro', fr: 'pc'};

    /**
     * 主动续期。
     * 实测：file/sort 直接 401 时不会再下发 set-cookie，
     * 但 /member 仍返回 200 并带上新的 __puus——必须先用它换一次。
     */
    const renew = async (server, cookie) => {
        try {
            const r = await client.get(host + 'member', {
                headers: headers(cookie),
                params: {...baseParams, uc_param_str: '', fetch_subscribe: true, _ch: 'home', fetch_identity: true},
                ...(key === 'uc' ? {proxy: false} : {}),
            });
            const next = pickPuus(r.headers);
            if (!next) return '';
            const merged = replacePuus(cookie, next);
            if (setCache) await setCache(server, merged);
            return merged;
        } catch (e) {
            console.error(`${name} cookie 续期失败:`, e?.message);
            return '';
        }
    };

    return {
        meta: {key, name, root: '0'},

        async ready(server) {
            try {
                return !!(await getCache(server));
            } catch (e) {
                return false;
            }
        },

        async list(server, parentId = '0', page = 1) {
            let cookie = await getCache(server);
            if (!cookie) throw new Error(`${name}未登录`);

            const fetch = async (ck) => call(server, ck, 'file/sort', {
                params: {
                    ...baseParams,
                    pdir_fid: parentId || '0',
                    _page: page,
                    _size: 100,
                    _fetch_total: 1,
                    _sort: 'file_type:asc,updated_at:desc',
                },
            });

            let r = await fetch(cookie);

            // 401 说明 __puus 过期：先用 /member 换一个新的 __puus 再试
            if (r.status === 401) {
                const renewed = await renew(server, cookie);
                if (renewed) {
                    cookie = renewed;
                    r = await fetch(cookie);
                }
            }

            if (r.status === 401) throw new Error(`${name}登录已失效，请重新扫码登录`);
            if (r.status >= 400) throw new Error(`${name}请求失败：${r.status}`);

            const body = r.data || {};
            if (body.status && body.status !== 200) {
                throw new Error(`${name}：${body.message || body.code || '请求失败'}`);
            }
            const d = body.data ?? body;
            const arr = Array.isArray(d?.list) ? d.list : [];
            return {
                total: Number(d?._total || arr.length),
                items: arr.map(it => item({
                    id: it.fid,
                    name: it.file_name,
                    dir: !!it.dir,
                    size: it.size,
                })).filter(it => it.id && it.name),
            };
        },

        async link(server, it) {
            const cookie = await getCache(server);
            if (!cookie) throw new Error(`${name}未登录`);
            const r = await call(server, cookie, 'file/download', {
                method: 'POST',
                params: baseParams,
                body: {fids: [it.id]},
            });
            if (r.status === 401) throw new Error(`${name}登录已失效，请重新扫码登录`);
            const body = r.data || {};
            if (body.status && body.status !== 200) {
                throw new Error(`${name}：${body.message || body.code || '请求失败'}`);
            }
            const d = body.data ?? body;
            const first = Array.isArray(d) ? d[0] : null;
            const url = first?.download_url;
            if (!url) throw new Error(`${name}直链获取失败：${brief(d)}`);
            return {
                url,
                headers: {
                    'User-Agent': ua,
                    Referer: referer,
                    // 夸克/UC 的 OSS 直链带 callback 回调校验，必须带登录 Cookie
                    // 否则下载时 OSS 回调被拒（RequestDeniedByCallback），播放器显示 loading failed
                    Cookie: cookie,
                },
            };
        },
    };
}
