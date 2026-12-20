/**
 * 热播（rebo）— 从上游包移植，2026-12-05 实测上游有效
 *
 * 站点接口是带签名的 multipart 表单：
 *   POST http://v.rbotv.cn/v3/...
 *   sign = MD5(固定密钥 + 秒级时间戳)，参数 sign/timestamp 一起进表单
 * 频道 / 筛选 / 列表 / 详情 / 搜索都是 JSON，播放地址在 detail 的 vod_play_list 里，
 * 部分线路需要先经 parse_urls 里的第三方解析服务换取真实地址。
 */
import axios from 'axios';
import CryptoJS from 'crypto-js';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const BASE = (typeof process !== 'undefined' && process.env?.REBO_BASE) || 'http://v.rbotv.cn';
const SECRET = '7gp0bnd2sr85ydii2j32pcypscoc4w6c7g5spl';
const BOUNDARY = '18a7affc-a82a-4dc2-a848-7b0658d7665c';
const UA = 'okhttp-okgo/jeasonlzy';

const md5 = (s) => CryptoJS.MD5(String(s)).toString();

async function api(path, params = {}) {
    const ts = String(Math.floor(Date.now() / 1000));
    const body = {...params, sign: md5(SECRET + ts), timestamp: ts};
    let form = '';
    for (const key of Object.keys(body)) {
        form += `--${BOUNDARY}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${body[key]}\r\n`;
    }
    form += `--${BOUNDARY}--\r\n`;
    const resp = await axios.post(BASE + path, form, {
        headers: {
            'User-Agent': UA,
            Referer: BASE,
            'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`,
        },
        timeout: TIMEOUT_NORMAL,
        proxy: false,
        validateStatus: () => true,
    });
    const data = resp.data;
    if (typeof data === 'string') {
        try { return JSON.parse(data); } catch (_) { return null; }
    }
    return data;
}

const card = (v) => ({
    vod_id: String(v?.vod_id ?? ''),
    vod_name: String(v?.vod_name || ''),
    vod_pic: v?.vod_pic_thumb || v?.vod_pic || '',
    vod_remarks: String(v?.vod_remarks || ''),
});

const pageOf = (body) => Math.max(1, Number.parseInt(body?.page, 10) || 1);

async function home() {
    const res = await api('/v3/type/top_type', {}).catch(() => null);
    const types = res?.data?.list || [];
    const classes = [];
    const filters = {};
    for (const t of types) {
        const id = String(t.type_id ?? '');
        if (!id) continue;
        classes.push({type_id: id, type_name: String(t.type_name || id)});
        const rows = [];
        const add = (key, name, values) => {
            if (!Array.isArray(values) || !values.length) return;
            rows.push({
                key, name, init: '',
                value: [{n: '全部', v: ''}, ...values.filter((v) => v !== '全部' && v !== '').map((v) => ({n: String(v), v: String(v)}))],
            });
        };
        add('class', '类型', t.extend);
        add('area', '地区', t.area);
        add('year', '年份', t.year);
        filters[id] = rows;
    }
    const rec = await api('/v3/type/tj_vod', {}).catch(() => null);
    const list = (rec?.data?.cai || []).filter((v) => String(v?.vod_id) !== '0').map(card);
    return {class: classes, filters, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = pageOf(body);
    const params = {type_id: String(body.id ?? '1'), limit: '12', page: String(page)};
    const f = body.filters || {};
    for (const k of Object.keys(f)) {
        if (f[k] !== '' && f[k] != null) params[k] = String(f[k]);
    }
    const res = await api('/v3/home/type_search', params).catch(() => null);
    const list = (res?.data?.list || []).filter((v) => String(v?.vod_id) !== '0').map(card);
    return {page, pagecount: list.length ? 9999 : 1, limit: 12, total: list.length ? 999999 : 0, list};
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const id = String(item ?? '');
        if (!id) continue;
        const res = await api('/v3/home/vod_details', {vod_id: id}).catch(() => null);
        const v = res?.data;
        if (!v) continue;
        const froms = [];
        const plays = [];
        for (const [i, line] of (v.vod_play_list || []).entries()) {
            const label = `线路${i + 1}${line.flag ? '(' + line.flag + ')' : ''}`;
            const eps = [];
            for (const [j, ep] of (line.urls || []).entries()) {
                const payload = Buffer.from(JSON.stringify({
                    url: ep.url || '',
                    p: line.parse_urls || [],
                    r: line.referer || '',
                    u: line.ua || '',
                })).toString('base64');
                eps.push(`${ep.name || `第${j + 1}集`}$${payload}`);
            }
            if (eps.length) { froms.push(label); plays.push(eps.join('#')); }
        }
        list.push({
            vod_id: id,
            vod_name: String(v.vod_name || ''),
            vod_pic: v.vod_pic_thumb || v.vod_pic || '',
            vod_content: String(v.vod_content || ''),
            vod_year: String(v.vod_year || ''),
            vod_area: [v.vod_area, v.vod_lang].filter(Boolean).join(' '),
            vod_actor: String(v.vod_actor || ''),
            vod_director: String(v.vod_director || ''),
            vod_remarks: String(v.vod_remarks || ''),
            ...(froms.length ? {vod_play_from: froms.join('$$$'), vod_play_url: plays.join('$$$')} : {}),
        });
    }
    return {list};
}

async function play(inReq) {
    const raw = String(inReq.body?.id || '');
    try {
        const o = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
        const url = String(o.url || '');
        const header = {};
        if (o.r) header.Referer = o.r;
        if (o.u) header['User-Agent'] = o.u;
        const parsers = Array.isArray(o.p) ? o.p : [];
        if (parsers.length && url) {
            const parseUrl = parsers[0] + encodeURIComponent(url);
            try {
                const resp = await axios.get(parseUrl, {
                    headers: {'User-Agent': UA, Referer: BASE},
                    timeout: TIMEOUT_NORMAL,
                    proxy: false,
                    validateStatus: () => true,
                });
                const d = typeof resp.data === 'string' ? JSON.parse(resp.data) : resp.data;
                const real = d?.url || d?.data?.url || '';
                if (real) return {parse: 0, url: real, header};
            } catch (_) { /* 解析服务不可用则把解析地址交给客户端 */ }
            return {parse: 1, url: parseUrl, header};
        }
        return {parse: 0, url, header};
    } catch (_) {
        return {parse: 0, url: raw, header: {}};
    }
}

async function search(inReq) {
    const wd = String(inReq.body?.wd || inReq.body?.keyword || '').trim();
    const page = pageOf(inReq.body);
    if (!wd) return {page, pagecount: 1, limit: 12, total: 0, list: []};
    const res = await api('/v3/home/search', {limit: '12', page: String(page), keyword: wd}).catch(() => null);
    const list = (res?.data?.list || []).filter((v) => String(v?.vod_id) !== '0').map(card);
    return {page, pagecount: list.length ? 9999 : 1, limit: 12, total: list.length ? 999999 : 0, list};
}

export default {
    meta: {key: 'rebo', name: '热播', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
