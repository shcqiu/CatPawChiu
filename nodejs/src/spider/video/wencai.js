/**
 * 文采（wencai）— 从「牛二」包移植，按其 bundle 内实现重写为本项目 spider 契约。
 *
 * 协议：站点 `https://www.sizhengxt.com`，所有 /api/mw-movie/anonymous/* 接口
 * 需要签名头：sign = sha1(md5(sortedParams + "&key=" + KEY + "&t=" + ts))
 * 另带 deviceId(UUID)、client-type:1、t(毫秒时间戳)。响应为 JSON，code 200 正常。
 */
import {
    we, md5, sha1, uuid, stableQuery,
    R0, Pe, u0, v0, Jn, Dn, ea, x0, A0,
} from './niuer-kit.js';

const SITE = 'https://www.sizhengxt.com';
const KEY = 'cb808529bae6b6be45ecfab29a4889bc';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36';
const DEVICE = uuid();

const CLASSES = [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '电视剧'},
    {type_id: '3', type_name: '综艺'},
    {type_id: '4', type_name: '动漫'},
];

function sign(params, t) {
    const q = stableQuery(params, false);
    const raw = `${q ? q + '&' : ''}key=${KEY}&t=${t}`;
    return sha1(md5(raw));
}

async function api(path, params = {}) {
    const t = String(Date.now());
    const headers = {
        'User-Agent': UA,
        'Accept': 'application/json, text/plain, */*',
        'client-type': '1',
        'authorization': '',
        'deviceId': DEVICE,
        't': t,
        'sign': sign(params, t),
        'Referer': `${SITE}/`,
    };
    const q = stableQuery(params, true);
    const url = `${SITE}${path}${q ? '?' + q : ''}`;
    const r = await we.get(url, {headers, timeout: 20000});
    const data = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
    if (data && data.code && data.code !== 200) throw new Error(data.msg || `文采请求失败 ${data.code}`);
    return data;
}

function mapList(items) {
    return (Array.isArray(items) ? items : [])
        .map(it => x0({id: it?.vodId, name: it?.vodName, pic: it?.vodPic, remarks: it?.vodRemarks || ''}))
        .filter(it => it.vod_id && it.vod_name);
}

async function detailOne(id) {
    const d = (await api('/api/mw-movie/anonymous/video/detail', {id: String(id)}))?.data;
    if (!d) throw new Error('文采详情获取失败');
    const eps = (Array.isArray(d.episodeList) ? d.episodeList : []).map((it, i) => {
        const name = String(it?.name || '').trim() || `第${i + 1}集`;
        return Jn(name, `${it?.nid || ''}|||${id}|||${name}`);
    });
    const o = A0({
        id: String(id), name: d.vodName || '', pic: d.vodPic || '',
        year: d.vodYear || '', content: d.vodContent || '',
        actor: d.vodActor || '', director: d.vodDirector || '',
    });
    o.vod_play_from = '文采';
    o.vod_play_url = eps.join('#');
    return o;
}

export default {
    meta: {key: 'wencai', name: '文采', type: 3},
    api: async (q) => {
        q.post('/home', async () => R0(CLASSES, {}, []));
        q.post('/category', async (ctx) => {
            const b = ctx.body || {};
            const page = Number.parseInt(b.page || b.pg || 1, 10) || 1;
            const cate = String(b.extend?.cateId || b.id || b.tid || '');
            const params = {area: String(b.extend?.area || ''), pageNum: String(page), type1: cate, year: String(b.extend?.year || '')};
            for (const k of Object.keys(params)) if (!params[k]) delete params[k];
            const d = await api('/api/mw-movie/anonymous/video/list', params);
            const list = mapList(d?.data?.list);
            return Pe({page, pagecount: list.length >= 20 ? page + 1 : page, limit: Math.max(list.length, 1), total: 0, list});
        });
        q.post('/detail', async (ctx) => {
            const ids = Array.isArray(ctx.body?.id) ? ctx.body.id : [ctx.body?.id];
            return u0(await Promise.all(ids.filter(Boolean).map(id => detailOne(id))));
        });
        q.post('/play', async (ctx) => {
            const parts = String(ctx.body?.id || '').split('|||');
            if (parts.length < 2) throw new Error('文采播放参数错误');
            const d = await api('/api/mw-movie/anonymous/v2/video/episode/url', {id: parts[1], nid: parts[0]});
            const list = Array.isArray(d?.data?.list) ? d.data.list : [];
            const url = list[0]?.url || '';
            if (!url) throw new Error('文采播放地址为空');
            return v0({parse: 0, url, header: {'User-Agent': UA, Referer: `${SITE}/`}, format: String(url).toLowerCase().includes('.m3u8') ? 'application/vnd.apple.mpegurl' : undefined});
        });
        q.post('/search', async (ctx) => {
            const wd = String(ctx.body?.wd || ctx.body?.key || '').trim();
            if (!wd) return Pe({list: []});
            const page = Number.parseInt(ctx.body?.page || 1, 10) || 1;
            const d = await api('/api/mw-movie/anonymous/video/searchByWord', {keyword: wd, pageNum: String(page), pageSize: '8'});
            return Pe({page, pagecount: 1, limit: 8, total: 0, list: mapList(d?.data?.result?.list)});
        });
    },
};
