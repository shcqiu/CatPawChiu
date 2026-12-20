/**
 * 波波|秒播（bobo）— 从牛二包 ph0 完整移植，按本项目 spider 契约重写。
 *
 * 站点是 HTML 采集站：home / category / detail / search 全部走 cheerio 解析；
 * play 只接受从 detail 的 mac_url 里取出的「集 id」，分三种形态：
 *   - 直链（http...）：当前站点主流，parse:0 直接返回；
 *   - aFHBRI09... ：送 api.wwgz.cn:520/webcloud/m3u8.php?url= 反解，取页面里 url='...';
 *   - bFWBFI09... ：送 .../webcloud/nmm3.php?url= 反解，同上；
 *   - dJj...      ：依赖宿主注入的 wexSiteUrl/bobo/caonidie.php，本项目无此注入，
 *                   parseUrl 为空时该分支无法解析（Der/Per 分支用固定地址，不受影响）。
 *
 * 注意：Der/Per 裸请求返回 403，必须带 iPhone UA + referer（见 mh0/Che）。
 * 只依赖 douer-kit（cheerio/请求层）与 niuer-kit（牛二包同款返回结构包装函数）。
 */
import {ot} from './douer-kit.js';
import {we, R0, Pe, u0, v0, x0, A0} from './niuer-kit.js';

/* ---------------- 常量（牛二 bundle ~5017411） ---------------- */
const Kw = 'https://vip.wwgz.cn:5200/';
const Der = 'https://api.wwgz.cn:520/webcloud/m3u8.php?url=';
const Per = 'https://api.wwgz.cn:520/webcloud/nmm3.php?url=';
const Ber = 'Mozilla/5.0 (iPhone; CPU iPhone OS 15_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.1 Mobile/15E148 Safari/604.1';

/** 宿主注入的解析站点地址，本项目没有：留空，dJj 分支自动跳过 */
let parseUrl = '';

/* ---------------- 请求 / 文本工具 ---------------- */
const mh0 = () => ({'User-Agent': Ber});
const Che = (e) => ({...mh0(), referer: e});

async function dD(url, headers = mh0()) {
    const r = await we(url, {
        headers,
        responseType: 'text',
        transformResponse: [(s) => s],
        timeout: 15000,
    });
    return String(r.data || '');
}

const fD = async (url) => ot(await dD(url));
const pD = (e, re) => {
    const m = String(e || '').match(re);
    return m ? m[1] : '';
};
const fh0 = (e) => String(e || '').replace(/^\/+/, '');
const _Q = (e, t = '') => (e == null || e === '' ? t : String(e));
const dh0 = (e, t = 1) => {
    const n = Number.parseInt(e, 10);
    return Number.isFinite(n) && n > 0 ? n : t;
};
const Rhe = (e) => (e ? (e.startsWith('http') ? e : new URL(e, Kw).toString()) : '');
const Wer = (e, t) => String(e?.Wexconfig?.vodfrom || e?.snapshot?.()?.vodfrom || t).trim() || t;

/** mac_url: 线路$$$线路，每线 集名$地址#集名$地址；丢弃不含 $ 的噪声项 */
function Fer(e) {
    return String(e || '')
        .split('$$$')
        .map((line) => line.split('#').filter((x) => x.includes('$')).join('#'))
        .join('$$$');
}

/* ---------------- 分类与筛选数据（原样搬自 $er/Uer/yb） ---------------- */
const Uer = () => [
    {type_id: '1', type_name: '电影'},
    {type_id: '2', type_name: '电视剧'},
    {type_id: '3', type_name: '综艺'},
    {type_id: '4', type_name: '动漫'},
    {type_id: '26', type_name: '短剧'},
];
const yb = (key, name, pairs) => ({key, name, value: pairs.map(([n, v]) => ({n, v}))});

function $er() {
    const year = yb('year', '年份', [
        ['全部', ''],
        ...['2024', '2023', '2022', '2021', '2020', '2019', '2018', '2017', '2016', '2015', '2014', '2013', '2012', '2011', '2010'].map((o) => [o, o]),
    ]);
    const area = yb('area', '地区', [
        ['全部', ''], ['大陆', '大陆'], ['香港', '香港'], ['台湾', '台湾'],
        ['美国', '美国'], ['韩国', '韩国'], ['日本', '日本'], ['泰国', '泰国'],
        ['新加坡', '新加坡'], ['马来西亚', '马来西亚'], ['印度', '印度'],
        ['英国', '英国'], ['法国', '法国'], ['加拿大', '加拿大'],
    ]);
    const by = yb('by', '排序', [['全部', ''], ['时间', 'time'], ['人气', 'hits'], ['评分', 'score']]);
    return {
        1: [yb('cateId', '类型', [['全部', '1'], ['动作片', '5'], ['喜剧片', '6'], ['爱情片', '7'], ['科幻片', '8'], ['恐怖片', '9'], ['剧情片', '10'], ['战争片', '11'], ['惊悚片', '16'], ['奇幻片', '17']]), year, area, by],
        2: [yb('cateId', '类型', [['全部', '2'], ['国产剧', '12'], ['港台剧', '13'], ['日韩剧', '14'], ['欧美剧', '15']]), year, area, by],
        3: [yb('cateId', '类型', [['全部', '3']]), year, area, by],
        4: [yb('cateId', '类型', [['全部', '4'], ['动漫剧', '18'], ['动漫片', '19']]), year, area, by],
        26: [yb('cateId', '类型', [['全部', '26']]), year, area, by],
    };
}

/* ---------------- 列表解析 ---------------- */
function Mer($) {
    const list = [];
    $('section.mod-bd.clearfix > div > ul > li').each((i, el) => {
        const li = $(el);
        const name = li.find('a').attr('title') || '';
        if (name) {
            list.push(x0({id: li.find('a').attr('href'), name, pic: Rhe(li.find('a img').attr('src')), remarks: ''}));
        }
    });
    return list;
}

/** 详情 + 播放列表：详情页取第一条 numList 链接，再抓播放页 script 里的 mac_url/mac_from */
async function Ler(id) {
    const $ = await fD(`${Kw}${fh0(id)}`);
    const o = A0({
        id,
        name: $('section.page-bd > h1 > a').text().trim(),
        pic: '',
        director: '',
        actor: '',
        content: $('section.mod > div.mod-bd > div > article > p').text().trim(),
    });
    const href = $('.numList ul li').first().find('a').attr('href');
    if (href) {
        const $p = await fD(`${Kw}${fh0(href)}`);
        const script = $p('body > section.content > section > div > script:nth-child(1)').toString();
        o.vod_play_from = pD(script, /mac_from='(.*?)'/) || '波波';
        o.vod_play_url = Fer(pD(script, /mac_url='(.*?)';/));
    }
    return o;
}

/* ---------------- 接口 ---------------- */
const api = {
    async home() {
        const $ = await fD(Kw);
        const list = [];
        $('ul.resize_list').each((ci, ul) => {
            const d = $(ul);
            const target = d.find('li:nth-child(2)').length ? d.find('li:nth-child(2)') : d.find('li:nth-child(1)');
            target.each((gi, li) => {
                const a = $(li).find('a');
                const name = a.attr('title') || '';
                if (name) {
                    list.push(x0({id: a.attr('href'), name, pic: Rhe(a.find('div > img').attr('src')), remarks: ''}));
                }
            });
        });
        return R0(Uer(), $er(), list);
    },

    async category(ctx) {
        const body = ctx.body || {};
        const c = body.extend || body.filters || {};
        const page = dh0(body.page || body.pg || 1);
        const cateId = _Q(c.cateId, body.id || body.tid || '1');
        const url = `${Kw}index.php?m=vod-list-id-${cateId}-pg-${page}-order--by-${_Q(c.by)}-class-0-year-${_Q(c.year)}-letter--area-${_Q(c.area)}-lang-.html`;
        const list = Mer(await fD(url));
        return Pe({page, pagecount: list.length < 24 ? page : page + 1, limit: 24, total: 999999, list});
    },

    async detail(ctx) {
        const ids = Array.isArray(ctx.body?.id) ? ctx.body.id : [ctx.body?.id];
        const list = [];
        for (const id of ids.filter(Boolean)) list.push(await Ler(String(id)));
        return u0(list);
    },

    async play(ctx) {
        let id = String(ctx.body?.id || '');
        if (!id) throw new Error('波波播放参数为空');
        if (id.startsWith('dJj')) {
            // 依赖宿主 wexSiteUrl/bobo/caonidie.php（原 lh0），本项目未注入该配置，
            // parseUrl 恒为空，无法解析这类 token；保持原值交给上层处理。
            if (parseUrl) {
                id = pD((await dD(`${parseUrl}${encodeURIComponent(id)}`, Che(parseUrl))).replace(/\s+/g, ''), /video:\{url:'(.*?)',/);
            }
        } else if (id.startsWith('aFHBRI09')) {
            const url = `${Der}${encodeURIComponent(id)}`;
            id = pD((await dD(url, Che(url))).replace(/\s+/g, ''), /url='(.*?)';/);
        } else if (id.startsWith('bFWBFI09Z7X3J1pHYeWlwlvocW')) {
            const url = `${Per}${encodeURIComponent(id)}`;
            id = pD((await dD(url, Che(url))).replace(/\s+/g, ''), /url='(.*?)';/);
        }
        if (!id) throw new Error('波波解析播放地址为空');
        return v0({parse: 0, url: id, format: id.toLowerCase().includes('.m3u8') ? 'application/vnd.apple.mpegurl' : undefined});
    },

    async search(ctx) {
        const body = ctx.body || {};
        const wd = String(body.wd || body.key || '').trim();
        if (!wd) return Pe({list: []});
        const page = dh0(body.page || body.pg || 1);
        const $ = await fD(`${Kw}vod-search-pg-${page}-wd-${encodeURIComponent(wd)}.html`);
        const list = [];
        $('.ulPicTxt.clearfix > li').each((i, el) => {
            const a = $(el);
            const name = a.find('div.txt.txtHeight > span.sTit').text().trim();
            if (name) {
                list.push(x0({id: a.find('div.pic > a').attr('href'), name, pic: Rhe(a.find('div.pic > a > img').attr('src')), remarks: ''}));
            }
        });
        return Pe({page, pagecount: 1, list});
    },
};

export default {
    meta: {key: 'bobo', name: '波波', type: 3},
    api: async (fastify) => {
        fastify.post('/home', api.home);
        fastify.post('/category', api.category);
        fastify.post('/detail', api.detail);
        fastify.post('/play', api.play);
        fastify.post('/search', api.search);
    },
};
