// 绯夜（fycr.pages.dev）—— MacCMS 采集接口，三条线路 /api/ /api2/ /api3/ 自动故障切换。
// 详情直接给 m3u8 直链，播放 parse:0。站点成人向，归「十八」分类受「陌上尘」隐藏按钮控制。

import req from '../../util/req.js';
import {createHlsProxy} from '../../util/hls-proxy.js';

const KEY = 'fycr';
const NAME = '绯夜';
const BASES = ['https://fycr.pages.dev/api/', 'https://fycr.pages.dev/api2/', 'https://fycr.pages.dev/api3/'];
const UA = 'Mozilla/5.0 (Linux; Android 13; SM-S9080) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36';

let line = 0;
let classCache = null;

async function api(params) {
    let lastErr;
    for (let i = 0; i < BASES.length; i++) {
        const idx = (line + i) % BASES.length;
        try {
            const r = await req.get(BASES[idx], {
                params,
                timeout: 15000,
                headers: {'User-Agent': UA, Accept: 'application/json', Referer: 'https://fycr.pages.dev/'},
                validateStatus: () => true,
            });
            const d = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
            if (r.status !== 200 || !d || !Array.isArray(d.list)) throw new Error(`HTTP ${r.status}`);
            line = idx;
            return d;
        } catch (e) {
            lastErr = e;
        }
    }
    throw new Error(`绯夜接口不可用：${lastErr?.message || '未知错误'}`);
}

const clean = (v) => String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const pageOf = (v) => Math.max(1, Number.parseInt(v, 10) || 1);

// 封面直出图床原始 URL（与官网 app.js 一致）：本机 /pic 代理对 *.lbp*.top / *.slp*.top
// 无法握手（SNI 被阻断），强制走代理反而让「客户端本身能连图床」的场景也全部裂图。
// 因此默认直出，交由客户端按自身网络加载；/pic 仅作可选兜底端点保留。
function picUrl(inReq, url) {
    return clean(url);
}

// 可选兜底端点：/pic 代理（默认直出，仅当客户端主动调用时使用）
const picCache = new Map();
const PIC_HOST_RE = /(^|\.)(lbp|slp)\d+\.top$/i;

function toVod(v, inReq) {
    return {
        vod_id: String(v.vod_id),
        vod_name: clean(v.vod_name),
        vod_pic: picUrl(inReq, v.vod_pic),
        vod_remarks: clean(v.vod_remarks) || clean(v.vod_time).slice(0, 10),
        vod_year: /^\d{4}$/.test(clean(v.vod_year)) ? clean(v.vod_year) : clean(v.vod_time).slice(0, 4),
        type_name: clean(v.type_name),
    };
}

function pageResult(d, page, inReq) {
    return {
        page: Number(d.page || page),
        pagecount: Number(d.pagecount || page),
        limit: Number(d.limit || 20),
        total: Number(d.total || 0),
        list: (d.list || []).map((v) => toVod(v, inReq)).filter((v) => v.vod_id && v.vod_name),
    };
}

async function classes() {
    if (classCache && Date.now() - classCache.at < 10 * 60 * 1000) return classCache.list;
    const d = await api({ac: 'list', pg: 1});
    const list = (d.class || [])
        .filter((c) => c && c.type_id != null && c.type_name)
        .map((c) => ({type_id: String(c.type_id), type_name: clean(c.type_name)}));
    if (list.length) classCache = {at: Date.now(), list};
    return list;
}

export default {
    meta: {key: KEY, name: NAME, type: 3},
    api: async (fastify) => {
        // 播放走 HLS 代理：出口择优 + 分片预取/缓存，缓解源站 CDN 直连卡顿
        const proxy = createHlsProxy(fastify, {
            key: KEY, type: 3, allowDirect: false,
            headers: {'User-Agent': UA, Referer: 'https://fycr.pages.dev/'},
        });
        fastify.get('/pic', async (inReq, reply) => {
            const u = clean(inReq.query?.url);
            let host = '';
            try { host = new URL(u).hostname; } catch { /* invalid */ }
            if (!/^https?:\/\//i.test(u) || !PIC_HOST_RE.test(host)) {
                return reply.code(400).send('bad pic url');
            }
            const hit = picCache.get(u);
            if (hit && Date.now() - hit.at < 30 * 60 * 1000) {
                return reply.header('Content-Type', hit.ct).header('Cache-Control', 'public, max-age=86400').send(hit.buf);
            }
            try {
                const r = await req.get(u, {
                    responseType: 'arraybuffer', timeout: 8000, validateStatus: () => true,
                    headers: {'User-Agent': UA, Referer: 'https://fycr.pages.dev/'},
                });
                if (r.status === 200) {
                    const buf = Buffer.from(r.data || []);
                    const ct = String(r.headers['content-type'] || 'image/jpeg');
                    picCache.set(u, {buf, ct, at: Date.now()});
                    while (picCache.size > 200) picCache.delete(picCache.keys().next().value);
                    return reply.header('Content-Type', ct).header('Cache-Control', 'public, max-age=86400').send(buf);
                }
            } catch (_) { /* 本机图床不可达时回退到客户端直连 */ }
            return reply.redirect(302, u);
        });
        fastify.post('/init', async () => ({}));
        fastify.post('/home', async (inReq) => {
            const [cls, d] = await Promise.all([classes().catch(() => []), api({ac: 'videolist', pg: 1})]);
            return {class: cls, filters: {}, list: pageResult(d, 1, inReq).list};
        });
        fastify.post('/category', async (inReq) => {
            const id = clean(inReq.body?.id);
            const page = pageOf(inReq.body?.page);
            const d = await api({ac: 'videolist', pg: page, ...(id ? {t: id} : {})});
            return pageResult(d, page, inReq);
        });
        fastify.post('/search', async (inReq) => {
            const wd = clean(inReq.body?.wd);
            const page = pageOf(inReq.body?.page);
            if (!wd) return {page, pagecount: 1, limit: 20, total: 0, list: []};
            const d = await api({ac: 'videolist', pg: page, wd});
            return pageResult(d, page, inReq);
        });
        fastify.post('/detail', async (inReq) => {
            const ids = (Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id])
                .map((v) => clean(v)).filter((v) => /^\d+$/.test(v));
            if (!ids.length) return {list: []};
            const d = await api({ac: 'detail', ids: ids.join(',')});
            return {
                list: (d.list || []).map((v) => ({
                    ...toVod(v, inReq),
                    vod_actor: clean(v.vod_actor),
                    vod_director: clean(v.vod_director),
                    vod_area: clean(v.vod_area),
                    vod_lang: clean(v.vod_lang),
                    vod_content: clean(v.vod_content || v.vod_blurb),
                    vod_play_from: clean(v.vod_play_from) || NAME,
                    vod_play_url: String(v.vod_play_url || ''),
                })).filter((v) => v.vod_play_url),
            };
        });
        fastify.post('/play', async (inReq) => {
            const id = clean(inReq.body?.id);
            if (!/^https?:\/\//i.test(id)) throw new Error('绯夜播放地址无效，请重新打开详情');
            return {parse: 0, url: proxy.proxyUrl(inReq, id), header: {'User-Agent': UA}};
        });
    },
};
