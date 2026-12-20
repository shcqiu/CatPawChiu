/**
 * girigiri 爱动漫 —— 2026-12-05 按新版站点重写
 *
 * 旧 runtime 版解析 HTML（public-list-box），但站点已改版为 React SPA：
 *   ani.girigirilove.com 只返回 JS 骨架，HTML 解析全部失效。
 * 新版前端走 PHP 苹果CMS 接口（client 模块里 VITE_API_ORIGIN = https://m3u8.girigirilove.com）：
 *   GET /api.php/Vod/get_list?offset=&limit=&type_id=&vod_name=&orderby=
 *   GET /api.php/Vod/get_detail?vod_id=
 *   GET /api.php/Vod/getAllTagOption
 * 返回标准苹果CMS结构 {code:1, info:{total, rows:[...]}}，详情带 vod_play_from / vod_play_url。
 */
import axios from 'axios';
import {TIMEOUT_LONG} from '../../util/timeouts.js';

const ORIGIN = 'https://m3u8.girigirilove.com';
const API = ORIGIN + '/api.php/';
const SITE = 'https://ani.girigirilove.com/';
const IMG = 'https://jpg.girigirilove.com/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
const LIMIT = 24;

const CLASSES = [
    {type_id: '2', type_name: '日番'},
    {type_id: '3', type_name: '美番'},
    {type_id: '21', type_name: '劇場版'},
    {type_id: '20', type_name: '真人番劇'},
    {type_id: '24', type_name: 'BD副音軌'},
    {type_id: '26', type_name: '演唱會&周邊活動&其他'},
];

const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function pic(url) {
    const s = String(url || '').trim();
    if (!s) return '';
    if (/^https?:\/\//i.test(s)) return s;
    return IMG + s.replace(/^\/+/, '');
}

async function api(path, params = {}) {
    const res = await axios.get(API + path, {
        params,
        headers: {'User-Agent': UA, Referer: SITE},
        timeout: TIMEOUT_LONG,
        proxy: false,
        validateStatus: () => true,
    });
    const data = res.data || {};
    if (Number(data.code) !== 1) {
        throw new Error(data.msg || `girigiri 接口返回异常（HTTP ${res.status}）`);
    }
    return data.info ?? data.data ?? data;
}

function toItem(row) {
    return {
        vod_id: String(row.vod_id),
        vod_name: clean(row.vod_name),
        vod_pic: pic(row.vod_pic || row.vod_pic_thumb),
        vod_remarks: clean(row.vod_remarks) || clean(row.vod_area),
    };
}

/** 苹果CMS 播放串 → [{name, url}] */
function parsePlayUrls(vod_play_url) {
    const out = [];
    for (const group of String(vod_play_url || '').split('$$$')) {
        for (const ep of group.split('#')) {
            const i = ep.indexOf('$');
            if (i < 0) {
                if (ep.trim()) out.push({name: `第${out.length + 1}集`, url: ep.trim()});
                continue;
            }
            const name = ep.slice(0, i).trim();
            const url = ep.slice(i + 1).trim();
            if (url) out.push({name: name || `第${out.length + 1}集`, url});
        }
    }
    return out;
}

async function home() {
    let rows = [];
    try {
        const info = await api('Vod/get_list', {offset: 0, limit: 12});
        rows = info?.rows || [];
    } catch {
        rows = [];
    }
    return {
        class: CLASSES,
        filters: {},
        list: rows.map(toItem),
    };
}

async function category(inReq) {
    const {id, page = 1, filters = {}} = inReq.body || {};
    const p = Math.max(1, Number(page) || 1);
    const params = {
        offset: (p - 1) * LIMIT,
        limit: LIMIT,
    };
    if (id) params.type_id = id;
    const orderby = filters?.orderby || filters?.sort || '';
    if (orderby) params.orderby = orderby;
    if (filters?.vod_class) params.vod_class = filters.vod_class;
    if (filters?.vod_year) params.vod_year = filters.vod_year;
    if (filters?.vod_area) params.vod_area = filters.vod_area;
    if (filters?.vod_lang) params.vod_lang = filters.vod_lang;
    if (filters?.vod_version) params.vod_version = filters.vod_version;
    if (filters?.vod_state) params.vod_state = filters.vod_state;

    const info = await api('Vod/get_list', params);
    const rows = info?.rows || [];
    const total = Number(info?.total) || rows.length;
    return {
        page: p,
        pagecount: Math.max(1, Math.ceil(total / LIMIT)),
        limit: LIMIT,
        total,
        list: rows.map(toItem),
    };
}

async function search(inReq) {
    const wd = String(inReq.body?.wd || '').trim();
    const p = Math.max(1, Number(inReq.body?.page) || 1);
    if (!wd) return {page: p, pagecount: 0, limit: LIMIT, total: 0, list: []};
    const info = await api('Vod/get_list', {
        offset: (p - 1) * LIMIT,
        limit: LIMIT,
        vod_name: wd,
    });
    const rows = info?.rows || [];
    const total = Number(info?.total) || rows.length;
    return {
        page: p,
        pagecount: Math.max(1, Math.ceil(total / LIMIT)),
        limit: LIMIT,
        total,
        list: rows.map(toItem),
    };
}

async function detail(inReq) {
    const id = String(inReq.body?.id || '').trim();
    if (!id) throw new Error('缺少 vod_id');
    const info = await api('Vod/get_detail', {vod_id: id});
    if (!info || !info.vod_id) throw new Error('未获取到详情');

    const eps = parsePlayUrls(info.vod_play_url);
    if (!eps.length) throw new Error('该影片暂无可用播放地址');

    const vod = {
        vod_id: String(info.vod_id),
        vod_name: clean(info.vod_name),
        vod_pic: pic(info.vod_pic),
        vod_remarks: clean(info.vod_remarks),
        vod_year: clean(info.vod_year),
        vod_area: clean(info.vod_area),
        vod_actor: clean(info.vod_actor),
        vod_director: clean(info.vod_director),
        vod_content: clean(String(info.vod_content || info.vod_blurb || '').replace(/<[^>]+>/g, ' ')),
        vod_play_from: 'girigiri',
        vod_play_url: eps.map((e) => `${e.name}$$${e.url}`).join('#'),
    };
    return {list: [vod]};
}

async function play(inReq) {
    const {id, flag} = inReq.body || {};
    // id 形如 "girigiri|<m3u8地址>"，直接透传
    let url = String(id || '');
    if (url.startsWith('girigiri|')) url = url.slice('girigiri|'.length);
    if (!/^https?:\/\//i.test(url)) throw new Error('无效的播放地址');
    return {
        parse: 0,
        url,
        header: {
            'User-Agent': UA,
            Referer: SITE,
        },
        flag: flag || 'girigiri',
    };
}

export default {
    meta: {key: 'girigiri', name: 'girigiri爱动漫', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/search', search);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
    },
};
