/**
 * 热搜（GDrile）— 账号密码型网盘资源索引站。
 *
 * 站点接口 /pan/api/* 需要暗号门控 Cookie + Bearer token；账号密码存 DB /resou，
 * 在配置中心「账号 → 站源账号」里维护（与蜗牛 / 观影一致），不写进源码。
 * 详情把站点返回的分享链接交给本项目 util/pan.js 解析成真实可播线路，
 * 播放走同一套网盘解析；海报由本源 /poster/:id.jpg 带暗号代理下发。
 */
import req from '../../util/req.js';
import {detail as panDetail, play as panPlay, proxy as panProxy} from '../../util/pan.js';
import {
    RESOU_BASE, RESOU_GATE_SIZE, RESOU_UA,
    resouApi, resouBase, resouHeaders, resouLogin, readResouAccount,
} from '../../util/resou-kit.js';

const TIP_ID = 'resou-login-tip';
const TIP_NAME = '请在「配置中心 → 账号 → 站源账号」填写热搜账号密码';

/**
 * 上游把国漫拆成两处：独立「国漫」分类只有 3 条（小说改编），
 * 「热播剧」下 sub=国漫 另有 4 条（牧神记等）。点国漫只看到 3 条会漏资源，
 * 这里把后者并入国漫分类，并在筛选里补上「国漫」选项。
 */
const EXTRA_CAT = {
    国漫: {name: '热播剧', sub: '国漫'},
};

const clean = (v) => String(v ?? '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const textOf = (v) => clean(String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'));
const safe = (v) => textOf(v).replace(/[$#]/g, ' ').trim();
const posInt = (v, d = 1) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : d;
};

const tipVod = (msg = TIP_NAME) => ({
    vod_id: TIP_ID,
    vod_name: msg,
    vod_remarks: '未登录',
    vod_play_from: '提示',
    vod_play_url: `${safe(msg) || '未登录'}$${TIP_ID}`,
});

async function ensure(inReq) {
    const account = await readResouAccount(inReq?.server);
    const login = await resouLogin(account);
    return {account, login, tokenRef: {token: login.token || ''}};
}

/** 401 时强制重登一次，再重试原请求 */
async function api(account, tokenRef, path) {
    let r = await resouApi(path, {base: account.base, token: tokenRef.token});
    if (r.status === 401) {
        const again = await resouLogin(account, true);
        if (again.ok) {
            tokenRef.token = again.token;
            r = await resouApi(path, {base: account.base, token: again.token});
        }
    }
    return r;
}

function toVod(item, inReq, base) {
    if (!item?.id || !item?.title) return null;
    let pic = String(item.cover || '').trim();
    if (!pic) return null;
    if (pic.startsWith('/')) pic = resouBase(base) + pic;
    try {
        const srv = inReq?.server;
        const prefix = srv?.prefix || '';
        const host = srv?.address?.().url || '';
        if (prefix && host) return {...item, vod_pic: `${host}${prefix}/poster/${encodeURIComponent(item.id)}.jpg`};
    } catch { /* ignore */ }
    return {...item, vod_pic: pic};
}

/** 上游 episodes_info 规范化（如「更新至第12集」→「更新至12集」） */
const fixEpisodes = (v) => String(v ?? '').trim()
    .replace(/更新至第(\d+)集/g, '更新至$1集')
    .replace(/共(\d+)集/g, '全$1集')
    .replace(/(\d+)集全/g, '全$1集');
const remarksOf = (it) => {
    const ep = fixEpisodes(it.episodes_info);
    if (ep) return ep;
    // 上游 episodes_info 全空时，不要把 sub 分类名塞进 vod_remarks（客户端把它当集数/更新状态位显示）
    return [it.year, it.rate ? `${it.rate}分` : ''].filter(Boolean).join(' ');
};
const listOf = (items, inReq, base) => (Array.isArray(items) ? items : [])
    .map((it) => toVod(it, inReq, base))
    .filter(Boolean)
    .map((it) => ({
        vod_id: String(it.id),
        vod_name: textOf(it.title),
        vod_pic: it.vod_pic,
        vod_remarks: remarksOf(it),
        vod_year: String(it.year || ''),
    }));

const resou = {
    meta: {key: 'resou', name: '热搜', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({siteUrl: RESOU_BASE}));

        fastify.post('/home', async (inReq) => {
            const {account, login, tokenRef} = await ensure(inReq);
            if (!login.ok) return {class: [], filters: {}, list: [tipVod(login.message)]};
            const meta = (await api(account, tokenRef, '/pan/api/meta')).data;
            const cats = Array.isArray(meta.cats) ? meta.cats : [];
            // 不再提供「全部」分类：上游分类已经互斥，留全部只会多一层无意义的入口
            const classes = cats.map((c) => ({
                type_id: String(c.name), type_name: String(c.name),
            }));
            const filters = {};
            for (const c of cats) {
                const subs = (Array.isArray(c.subs) ? c.subs : []).filter(Boolean);
                const extra = EXTRA_CAT[String(c.name)];
                if (extra && !subs.includes(extra.sub)) subs.push(extra.sub);
                if (!subs.length) continue;
                filters[String(c.name)] = [{
                    key: 'sub', name: '分类', init: '',
                    value: [{n: '全部', v: ''}, ...subs.map((s) => ({n: String(s), v: String(s)}))],
                }];
            }
            const home = (await api(account, tokenRef, '/pan/api/home')).data;
            const list = [];
            for (const cat of (Array.isArray(home.categories) ? home.categories : [])) {
                list.push(...listOf(cat.items, inReq, account.base));
                if (list.length >= 60) break;
            }
            return {class: classes, filters, list: list.slice(0, 60)};
        });

        fastify.post('/category', async (inReq) => {
            const {account, login, tokenRef} = await ensure(inReq);
            if (!login.ok) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
            const body = inReq.body || {};
            let ext = body.extend || body.filters || {};
            if (typeof ext === 'string') {
                try { ext = JSON.parse(ext); } catch { ext = {}; }
            }
            const sub = String(ext?.sub || '').trim();
            // 分类已不再提供「全部」；老客户端缓存了全部时落到热播剧，避免又出现全量混入
            const tid = String(body.id || '').trim() || '热播剧';
            const cat = tid === '全部' ? '热播剧' : tid;
            const page = posInt(body.page || body.pg, 1);
            const fetchPage = async (name, filter) => {
                const p = `/pan/api/category?name=${encodeURIComponent(name)}&sub=${encodeURIComponent(filter)}&page=${page}`;
                return (await api(account, tokenRef, p)).data || {};
            };
            let data = await fetchPage(cat, sub);
            const extra = EXTRA_CAT[cat];
            if (extra && sub === extra.sub) {
                // 筛选「国漫」：取热播剧下那批国漫
                data = await fetchPage(extra.name, extra.sub);
            } else if (extra && !sub) {
                // 不筛选：两处国漫合并，按 id 去重，分页按较长的一边
                const more = await fetchPage(extra.name, extra.sub);
                const seen = new Set();
                const items = [...(Array.isArray(data.items) ? data.items : []),
                    ...(Array.isArray(more.items) ? more.items : [])].filter((it) => {
                    const k = String(it?.id || it?.title || '');
                    if (!k || seen.has(k)) return false;
                    seen.add(k);
                    return true;
                });
                data = {
                    items,
                    total: posInt(data.total, 0) + posInt(more.total, 0),
                    pages: Math.max(posInt(data.pages, 1), posInt(more.pages, 1)),
                    size: posInt(data.size, 60),
                };
            }
            return {
                page,
                pagecount: Math.max(1, posInt(data.pages, 1)),
                limit: posInt(data.size, 60),
                total: posInt(data.total, 0),
                list: listOf(data.items, inReq, account.base),
            };
        });

        fastify.post('/search', async (inReq) => {
            const {account, login, tokenRef} = await ensure(inReq);
            const wd = clean(inReq.body?.wd || inReq.body?.key);
            if (!login.ok || !wd) return {page: 1, pagecount: 1, limit: 0, total: 0, list: []};
            const data = (await api(account, tokenRef, `/pan/api/search?q=${encodeURIComponent(wd)}`)).data;
            const list = listOf(data.items, inReq, account.base);
            return {page: 1, pagecount: 1, limit: list.length || 20, total: list.length, list};
        });

        fastify.post('/detail', async (inReq) => {
            const {account, login, tokenRef} = await ensure(inReq);
            if (!login.ok) return {list: [tipVod(login.message)]};
            const ids = Array.isArray(inReq.body?.id) ? inReq.body.id : [inReq.body?.id];
            const out = [];
            for (const raw of ids.filter(Boolean)) {
                const id = String(raw).trim();
                if (!id || id === TIP_ID) { out.push(tipVod()); continue; }
                const subject = (await api(account, tokenRef, `/pan/api/detail?id=${encodeURIComponent(id)}`)).data.subject || {};
                const title = textOf(subject.title) || id;
                const links = (await api(account, tokenRef,
                    `/pan/api/links?id=${encodeURIComponent(id)}&title=${encodeURIComponent(title)}`)).data.links;
                const urls = (Array.isArray(links) ? links : [])
                    .map((l) => {
                        let url = String(l?.url || '').trim();
                        const pwd = String(l?.password || '').trim();
                        if (url && pwd && !/[?&](?:pwd|password|passcode|code)=/i.test(url)) {
                            url += (url.includes('?') ? '&' : '?') + 'pwd=' + encodeURIComponent(pwd);
                        }
                        return url;
                    })
                    .filter((u) => /^https?:\/\//i.test(u));
                let froms = '';
                let playUrls = '';
                let error = '';
                if (urls.length) {
                    try {
                        const parsed = await panDetail(urls, inReq);
                        if (parsed?.froms && parsed?.urls) {
                            froms = parsed.froms;
                            playUrls = parsed.urls;
                        } else {
                            error = [...new Set((parsed?.errors || []).map((e) => e?.message).filter(Boolean))]
                                .slice(0, 3).join('；') || '未解析到可播放文件';
                        }
                    } catch (e) {
                        error = e?.message || '网盘解析失败';
                    }
                } else {
                    error = '暂无网盘链接';
                }
                const picVod = toVod({id, title, cover: subject.cover}, inReq, account.base);
                out.push({
                    vod_id: id,
                    vod_name: title,
                    vod_pic: picVod?.vod_pic || '',
                    vod_remarks: fixEpisodes(subject.episodes_info) || [subject.rate ? `${subject.rate}分` : ''].filter(Boolean).join(' '),
                    vod_year: String(subject.release_year || ''),
                    vod_area: textOf(subject.region),
                    vod_actor: (Array.isArray(subject.actors) ? subject.actors : []).map(textOf).join(' '),
                    vod_director: (Array.isArray(subject.directors) ? subject.directors : []).map(textOf).join(' '),
                    vod_content: textOf(subject.intro) || error,
                    type_name: [subject.cat, subject.sub].filter(Boolean).map(textOf).join(' '),
                    vod_play_from: froms || '提示',
                    vod_play_url: playUrls || `${error || '暂无网盘链接'}$${TIP_ID}`,
                });
            }
            return {list: out};
        });

        fastify.post('/play', panPlay);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        // 光鸭 3 段 /proxy/:mode/:key/:end（infinite/direct/redirect）由 Gy.play 生成，必须注册否则 404
        fastify.get('/proxy/:mode/:key/:end', panProxy);

        /** 带门控 Cookie 取真海报；撞上门控占位图直接 404，不让假图混入 */
        fastify.get('/poster/:id.jpg', async (inReq, reply) => {
            const id = String(inReq.params?.id || '');
            if (!/^[A-Za-z0-9_-]+$/.test(id)) return reply.code(404).send('');
            const account = await readResouAccount(inReq.server);
            try {
                const r = await req.get(`${resouBase(account.base)}/pan/poster/${encodeURIComponent(id)}.jpg`, {
                    headers: {...resouHeaders(account.base), 'Accept': 'image/avif,image/webp,image/*,*/*;q=0.8', 'User-Agent': RESOU_UA},
                    responseType: 'arraybuffer',
                    timeout: 20000,
                    validateStatus: () => true,
                    proxy: false,
                });
                const buf = Buffer.from(r.data || []);
                if (r.status !== 200 || !buf.length || buf.length === RESOU_GATE_SIZE) {
                    return reply.code(404).send('');
                }
                return reply
                    .header('Content-Type', String(r.headers?.['content-type'] || 'image/jpeg'))
                    .header('Cache-Control', 'public, max-age=604800')
                    .send(buf);
            } catch {
                return reply.code(404).send('');
            }
        });
    },
};

export {resou};
export default resou;
