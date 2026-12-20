/**
 * 📁 本地DB — 从 Lmentor 包移植的本地 SQLite 视频库站源
 *
 * DB 文件放在 <NODE_PATH>/dudb；站源首页把每个 .db 当成一个分类，
 * 搜索只查排序前 N 个 DB。播放地址里的 m3u8 会走本地 /m3u8-clean 代理，
 * 解决远程播放列表相对路径与 Referer 问题。
 */
import req from '../../util/req.js';
import {assertSafeUrl} from '../../util/safe-url.js';
import {
    decodePlayId,
    detail,
    getSettings,
    homeClass,
    isM3u8,
    originOfUrl,
    proxyM3u8Url,
    rewriteM3u8,
    search,
    category,
} from './dudb-kit.js';

const PLAY_UA = 'Dalvik/2.1.0 (Linux; U; Android 9; MIbox PRO Build/PI)';
const M3U8_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36';

export default {
    meta: {key: 'dudb', name: '📁 本地DB', type: 3},
    api: async (q) => {
        q.post('/init', async () => ({}));

        q.post('/home', async (ctx) => {
            const home = await homeClass(ctx.server);
            return {class: home.class, filters: {}, list: []};
        });

        q.post('/category', async (ctx) => {
            const body = ctx.body || {};
            return category(ctx.server, String(body.id || ''), body.page || 1);
        });

        q.post('/detail', async (ctx) => {
            const body = ctx.body || {};
            const ids = Array.isArray(body.id) ? body.id : [body.id];
            return {list: await detail(ctx.server, ids)};
        });

        q.post('/play', async (ctx) => {
            const raw = String(ctx.body?.id || '').trim();
            const url = decodePlayId(raw);
            if (!url) return {parse: 0, url: '', header: {'User-Agent': PLAY_UA}};
            // 默认直连源站：本地 m3u8-clean 代理在本机出口常被 CDN/TLS 断连，
            // 且会把 master playlist 改写成嵌套代理地址、改变播放器 Referer，反而导致 loading failed。
            // 需要 Lmentor 式代理时在 /dudb/settings 设 proxyPlay=true。
            let proxy = false;
            try { proxy = (await getSettings(ctx.server)).proxyPlay === true; } catch (_) {}
            if (proxy && isM3u8(url)) {
                const referer = originOfUrl(url);
                return {
                    parse: 0,
                    url: proxyM3u8Url(ctx, url, referer),
                    header: {'User-Agent': PLAY_UA},
                };
            }
            return {parse: 0, url, header: {'User-Agent': PLAY_UA}};
        });

        q.post('/search', async (ctx) => {
            const body = ctx.body || {};
            const wd = String(body.wd || body.key || '').trim();
            const config = ctx.server?.config || {};
            const list = wd ? await search(ctx.server, wd, config) : [];
            return {
                page: Number(body.page) || 1,
                pagecount: 1,
                limit: Math.max(list.length, 1),
                total: 0,
                list,
            };
        });

        q.get('/m3u8-clean', async (ctx, reply) => {
            const url = String(ctx.query?.url || '').trim();
            const referer = String(ctx.query?.referer || '').trim();
            if (!url) return reply.code(400).send('missing url');
            let finalUrl = decodePlayId(url);
            if (!/^https?:\/\//i.test(finalUrl)) return reply.code(400).send('invalid url');
            try {
                // 防止把 /m3u8-clean 当 SSRF 跳板：只允许公网 http(s) 目标
                await assertSafeUrl(finalUrl, {allowPrivate: false, allowLoopback: false});
            } catch (e) {
                return reply.code(400).send('blocked url');
            }

            const headers = {'User-Agent': M3U8_UA, Accept: '*/*'};
            const ref = referer || originOfUrl(finalUrl);
            if (ref) headers.Referer = ref;

            try {
                const res = await req.get(finalUrl, {
                    headers,
                    timeout: 10000,
                    responseType: 'text',
                    validateStatus: (status) => status >= 200 && status < 400,
                });
                const body = rewriteM3u8(
                    res.data,
                    finalUrl,
                    (nested) => proxyM3u8Url(ctx, nested, ref)
                );
                return reply
                    .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
                    .header('Access-Control-Allow-Origin', '*')
                    .header('Cache-Control', 'public, max-age=15')
                    .send(body);
            } catch (e) {
                console.warn('[dudb.m3u8-clean] failed:', e?.message || e);
                return reply.redirect(finalUrl);
            }
        });
    },
};
