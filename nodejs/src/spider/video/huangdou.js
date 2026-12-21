/**
 * 黄豆短剧（huangdou）— 从「聚合影视库」页面实现移植为本项目 spider 契约。
 *
 * 站点为 SSR HTML（无 API 签名）：
 *   列表 /category/{slug}/           <article class="dm-card" data-article-id="...">
 *   详情 /series/details/{id}.html   og:image + data-ep="N"
 *   播放 /play/{id}/{ep}.m3u8        直链
 *
 * 注意：主站 hddj.tv 已失效（DNS 被污染到 198.20.0.x 黑洞段，TLS 握手失败）。
 * 2026-12-22 按官方 GitLab 维护的备用地址列表接入多域名自动切换：
 * 主站失败时依次尝试备用，探测成功的域名会被记住优先使用。
 * 请求必须 proxy:false（绕开系统代理）+ Accept-Encoding:identity（避免 Brotli 解压中断）。
 * 全部失败时统一返回空列表，不抛 5xx（沿用本项目站源异常降级约定）。
 */
import axios from 'axios';

// 官方备用地址（https://gitlab.com/aidj/hd，2026-12-19 更新）。
// 2026-12-22 实测：aihddj.net 频繁 12s 超时，已从首位降权；hdshort.net / aihdshort.com
// / hddj2.cc / hdshort.cc / aihdsp.net 稳定且 1.8~2.7s 返回。按速度排序，逐批并发探测。
const BASES = [
    'https://hdshort.net',
    'https://aihdshort.com',
    'https://hddj2.cc',
    'https://hdshort.cc',
    'https://aihdsp.net',
    'https://aihdsp.com',
    'https://hddj3.net',
    'https://hddj4.cc',
    'https://huangdoudj.net',
    'https://aihddj.net', // 早期首选，现频繁超时，降权保留
    'https://hddj3.cc',
    'https://hdshort.tv',
    'https://hddoudj.com',
    'https://hddj.tv', // 主站兜底（当前失效，保留以便日后恢复）
];
const HD_TIMEOUT = 6000;
let preferredBase = '';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const CATS = [
    {t: 'all', name: '全部', path: '/'},
    {t: 'yuandou', name: '黄豆原创', path: '/category/yuandou/'},
    {t: 'up-zhubo', name: 'UP主播', path: '/category/up-zhubo/'},
    {t: 'mgdj', name: '魔改短剧', path: '/category/mgdj/'},
    {t: 'ai', name: 'AI短剧', path: '/category/ai/'},
    {t: 'cbdj', name: '采编短剧', path: '/category/cbdj/'},
    {t: 'real', name: '真人短剧', path: '/category/real/'},
    {t: 'erciyuan', name: '动画', path: '/category/erciyuan/'},
    {t: 'heiliao', name: '黑料', path: '/category/heiliao/'},
    {t: 'vip-zone', name: 'VIP专区', path: '/category/vip-zone/'},
];
const CAT_MAP = Object.fromEntries(CATS.map((c) => [c.t, c]));

const text = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
const num = (v, d = 1) => Math.max(1, Number.parseInt(v, 10) || d);
const curBase = () => preferredBase || BASES[0];

/** /cdn-img/<base64> 解码为原始 CDN 图片地址（比走备用域名中转更快） */
function decodeCdnImg(u) {
    const s = text(u);
    const m = s.match(/(?:^|\/)cdn-img\/([a-zA-Z0-9+/=_-]+)(?:\.[a-zA-Z0-9]+)?(?:\?|$)/i);
    if (!m || typeof Buffer === 'undefined') return '';
    try {
        const raw = Buffer.from(m[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        return /^https?:\/\//i.test(raw) ? raw : '';
    } catch {
        return '';
    }
}

const abs = (u) => {
    const s = text(u);
    if (!s) return '';
    const decoded = decodeCdnImg(s);
    if (decoded) return decoded;
    if (/^https?:\/\//i.test(s)) {
        // 详情页可能仍写死失效主站，统一换到当前探活成功的域名
        return s.replace(/^https?:\/\/(?:www\.|m\.)?hddj\.tv(?=[\/:]|$)/i, curBase());
    }
    if (s.startsWith('//')) return 'https:' + s;
    return s.startsWith('/') ? curBase() + s : curBase() + '/' + s;
};

/** 候选域名：记住的可用地址优先，其后按顺序 */
function orderedBases() {
    const out = [];
    if (preferredBase) out.push(preferredBase);
    for (const b of BASES) if (!out.includes(b)) out.push(b);
    return out;
}

async function fetchOne(base, path) {
    const url = /^https?:\/\//i.test(path) ? path : base + (path.startsWith('/') ? path : '/' + path);
    const resp = await axios.get(url, {
        headers: {
            'User-Agent': UA,
            Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9',
            'Accept-Encoding': 'identity', // 站点 Brotli 响应在 axios 下会解压中断
            Referer: base + '/',
            Origin: base,
        },
        timeout: HD_TIMEOUT, // 单个域名短超时，避免坏域名拖垮手机端加载
        proxy: false, // 绕开系统代理，否则 ECONNRESET
        validateStatus: () => true,
    });
    if (resp.status < 200 || resp.status >= 300) throw new Error(`HTTP ${resp.status}`);
    const html = String(resp.data || '');
    if (!html) throw new Error('empty body');
    return html;
}

/** 第一个成功的结果就返回；全部失败才返回 null（不用 Promise.any，兼容手机端 Hermes） */
function firstSuccess(tasks) {
    return new Promise((resolve) => {
        let pending = tasks.length;
        let done = false;
        if (!pending) return resolve(null);
        tasks.forEach((p) => {
            p.then((v) => {
                if (done) return;
                if (v) { done = true; resolve(v); return; }
                if (--pending === 0) { done = true; resolve(null); }
            });
        });
    });
}

async function getHtml(path) {
    let lastErr = null;
    // 已探活成功过就直接用，不再并发探测，省掉后续列表/详情/搜索的多余请求
    if (preferredBase) {
        try { return await fetchOne(preferredBase, path); }
        catch (e) {
            lastErr = e;
            console.warn('[huangdou] 已记录域名失败，重新探测:', preferredBase, e?.message || e);
            preferredBase = '';
        }
    }
    const bases = orderedBases();
    // 4 个一组并发探测，第一个成功即返回；手机端首屏不再被单个坏域名拖到十几秒。
    for (let i = 0; i < bases.length; i += 4) {
        const batch = bases.slice(i, i + 4);
        const ok = await firstSuccess(batch.map(async (base) => {
            try {
                return {base, html: await fetchOne(base, path)};
            } catch (e) {
                lastErr = e;
                console.warn('[huangdou] 域名失败，尝试下一个:', base, e?.message || e);
                return null;
            }
        }));
        if (ok) {
            preferredBase = ok.base; // 探活成功，记住
            return ok.html;
        }
    }
    throw lastErr || new Error('所有域名均不可用');
}

function parseCards(html) {
    const out = [];
    const seen = new Set();
    const re = /<article[^>]*class="[^"]*dm-card[^"]*"[^>]*data-article-id="([a-zA-Z0-9]+)"([\s\S]*?)<\/article>/gi;
    let m;
    while ((m = re.exec(html))) {
        const id = m[1];
        if (seen.has(id)) continue;
        const block = m[2] || '';
        const tm = block.match(/aria-label="([^"]+)"/) || block.match(/\salt="([^"]+)"/) || block.match(/title="([^"]+)"/);
        let title = tm ? text(tm[1]) : '';
        if (!title) {
            const t2 = block.match(/dm-card-title[\s\S]{0,160}?>([^<]{1,80})</);
            if (t2) title = text(t2[1]);
        }
        const cm = block.match(/class="dm-card-img"[^>]*\ssrc="([^"]+)"/)
            || block.match(/\ssrc="(https?:\/\/[^"]+\/upload\/[^"]+)"/)
            || block.match(/\ssrc="([^"]+)"/);
        let cover = cm ? cm[1] : '';
        if (cover && /placeholder|assets\/sites/i.test(cover)) cover = '';
        if (!title && !cover) continue;
        seen.add(id);
        out.push({vod_id: 'hd_' + id, vod_name: title || id, vod_pic: abs(cover), vod_remarks: '', type_name: '短剧', _hdId: id});
    }
    if (!out.length) {
        const re2 = /data-article-id="([a-zA-Z0-9]+)"[\s\S]{0,500}?aria-label="([^"]+)"/gi;
        while ((m = re2.exec(html))) {
            const id = m[1];
            if (seen.has(id)) continue;
            seen.add(id);
            out.push({vod_id: 'hd_' + id, vod_name: text(m[2]) || id, vod_pic: '', vod_remarks: '', type_name: '短剧', _hdId: id});
        }
    }
    return out;
}

function parseDetail(html, id) {
    let title = '';
    const mt = html.match(/<h1[^>]*class="[^"]*dm-detail-title[^"]*"[^>]*>([\s\S]*?)<\/h1>/i)
        || html.match(/property="og:title"\s+content="([^"]+)"/i)
        || html.match(/<title>([^<]+)<\/title>/i);
    if (mt) title = text(mt[1].replace(/<[^>]+>/g, '')).replace(/\s*[-|_].*$/, '');
    let cover = '';
    const mc = html.match(/property="og:image"\s+content="([^"]+)"/i)
        || html.match(/class="dm-detail-cover[^"]*"[^>]*>[\s\S]{0,200}?src="([^"]+)"/i);
    if (mc) cover = abs(mc[1]);
    const eps = [];
    const freeEps = [];
    const seen = new Set();
    let re = /class="dm-ep[^"]*"[^>]*href="\/watch\/details\/[^"]+\?ep=(\d+)"[^>]*data-ep="(\d+)"[^>]*data-ep-free="(\d+)"/g;
    let m;
    while ((m = re.exec(html))) {
        const n = num(m[2] || m[1]);
        if (!seen.has(n)) {
            seen.add(n);
            eps.push(n);
            if (m[3] === '1') freeEps.push(n);
        }
    }
    if (!eps.length) {
        re = /data-ep="(\d+)"/g;
        while ((m = re.exec(html))) {
            const n = num(m[1]);
            if (!seen.has(n)) { seen.add(n); eps.push(n); freeEps.push(n); }
        }
    }
    eps.sort((a, b) => a - b);
    freeEps.sort((a, b) => a - b);
    // 站点第 2 集起多为金币付费（data-ep-free=0），m3u8 返回 402；只下发免费可播集数。
    const playable = freeEps.length ? freeEps : eps;
    return {title: title || id, cover, eps: playable, totalEps: eps.length};
}

async function home(inReq) {
    const classes = CATS.map((c) => ({type_id: c.t, type_name: c.name}));
    const values = classes.map((c) => ({n: c.type_name, v: c.type_id}));
    const result = {class: classes, filters: {all: [{key: 'class', name: '', init: 'all', value: values}]}, list: []};
    try { result.list = parseCards(await getHtml(CAT_MAP.all.path)); } catch (e) { console.error('huangdou home failed:', e.message); }
    return result;
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = num(body.page);
    const id = text(body.filters?.class || body.id || 'all');
    const meta = CAT_MAP[id] || CAT_MAP.all;
    let path = meta.path;
    if (page > 1) path += (path.includes('?') ? '&' : '?') + 'page=' + page;
    try {
        const list = parseCards(await getHtml(path));
        return {page, pagecount: list.length >= 20 ? page + 1 : page, limit: 20, total: 0, list};
    } catch (e) {
        console.error('huangdou category failed:', id, e.message);
        return {page, pagecount: page, limit: 20, total: 0, list: []};
    }
}

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const id = text(item).replace(/^hd_/, '');
        if (!id) continue;
        try {
            const d = parseDetail(await getHtml('/series/details/' + encodeURIComponent(id) + '.html'), id);
            // 分集播放串必须带影片 ID：客户端 play 只传这里的 id，不能只传集数。
            // 旧格式「第N集$N」会让 /play 生成 /play/1/1.m3u8（N 被当成影片 ID）→ loading failed。
            // 用 | 而不是第二个 $，避免客户端按 $ 切分时丢掉集数（Emby 源同款写法）。
            const eps = d.eps.map((n) => `第${n}集$hd_${id}|${n}`).join('#');
            list.push({
                vod_id: 'hd_' + id,
                vod_name: d.title,
                vod_pic: d.cover,
                vod_remarks: d.eps.length
                    ? (d.totalEps > d.eps.length ? `共${d.totalEps}集 · 免费${d.eps.length}集` : `共${d.eps.length}集`)
                    : '',
                type_name: '短剧',
                vod_play_from: eps ? '黄豆' : '',
                vod_play_url: eps,
            });
        } catch (e) {
            console.error('huangdou detail failed:', id, e.message);
        }
    }
    return {list};
}

async function play(inReq) {
    const raw = text(inReq.body?.id).replace(/^hd_/, '');
    // 兼容 hd_影片ID|集数（当前下发格式）与 hd_影片ID$集数（早期手工格式）
    const parts = raw.split(/[|$]/);
    const id = parts[0];
    const ep = num(parts[1]);
    if (!id) return {parse: 0, url: '', header: {}};
    const base = curBase();
    return {parse: 0, url: `${base}/play/${encodeURIComponent(id)}/${ep}.m3u8`, header: {'User-Agent': UA, Referer: base + '/', Origin: base}};
}

async function search(inReq) {
    const kw = text(inReq.body?.wd || inReq.body?.keyword).toLowerCase();
    const page = num(inReq.body?.page);
    if (!kw) return {page, pagecount: 1, limit: 20, total: 0, list: []};
    try {
        const list = parseCards(await getHtml('/')).filter((v) => (v.vod_name || '').toLowerCase().includes(kw));
        return {page, pagecount: 1, limit: list.length || 20, total: list.length, list};
    } catch (e) {
        console.error('huangdou search failed:', e.message);
        return {page, pagecount: 1, limit: 20, total: 0, list: []};
    }
}

export default {
    meta: {key: 'huangdou', name: '黄豆短剧', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
