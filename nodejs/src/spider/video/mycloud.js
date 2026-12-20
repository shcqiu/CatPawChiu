/**
 * 我的网盘：把已登录网盘（9 家）的目录直接当影视源浏览播放
 *
 * vod_id 编码（payload 用 base64url 装 JSON，避免路径里的 / 与 @ 干扰分隔符）：
 *   根目录  root@@@<pan>
 *   目录    folder@@@<pan>@@@<base64url({f:目录id,n:名称})>
 *   文件    file@@@<pan>@@@<base64url({f:文件id,n:名称,x:附加信息})>
 */
import {ADAPTERS, PAN_ORDER, categoryName} from '../../util/drive/index.js';
import {isVideo, fmtSize} from '../../util/drive/common.js';
import {
    registerEntry,
    entryKey,
    isHlsUrl,
    handlePlaylist,
    handleResource,
    handleStream,
} from '../../util/drive/playproxy.js';

/** 直链走 chunkStream 分段并发代理的网盘（其余保持直连，避免不支持 Range 的线路被代理拖慢） */
const STREAM_PANS = new Set(['baidu', 'quark', 'uc', 'guangyapan', 'xunlei']);

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const unb64 = (s) => {
    try {
        return JSON.parse(Buffer.from(String(s || ''), 'base64url').toString('utf8'));
    } catch (e) {
        return null;
    }
};

const encRoot = (pan) => `root@@@${pan}`;
const encFolder = (pan, fid, name) => `folder@@@${pan}@@@${b64({f: fid, n: name || ''})}`;
const encFile = (pan, fid, name, extra) => `file@@@${pan}@@@${b64({f: fid, n: name || '', x: extra || ''})}`;

function parseId(id) {
    const raw = String(id || '');
    const idx = raw.indexOf('@@@');
    if (idx < 0) return null;
    const kind = raw.slice(0, idx);
    const rest = raw.slice(idx + 3);
    if (kind === 'root') return {kind: 'root', pan: rest, fid: ''};
    const cut = rest.indexOf('@@@');
    if (cut < 0) return null;
    const pan = rest.slice(0, cut);
    const payload = unb64(rest.slice(cut + 3));
    if (!pan || !payload) return null;
    return {kind, pan, fid: payload.f || '', name: payload.n || '', extra: payload.x || ''};
}

const panName = (pan) => ADAPTERS[pan]?.meta?.name || pan;

// 对齐牛二我的网盘：目录/视频文件各用一个图标（icons8 fluency）
const FOLDER_ICON = 'https://img.icons8.com/fluency/96/folder-invoices.png';
const VIDEO_ICON = 'https://img.icons8.com/fluency/96/video-file.png';

// 对齐牛二 Rl0/bz：中文 + 数字自然排序，目录始终排在文件前面
const collator = new Intl.Collator('zh-Hans-CN', {numeric: true, sensitivity: 'base'});
const sortItems = (items) => items.slice().sort((a, b) => {
    if (!!a.dir !== !!b.dir) return a.dir ? -1 : 1;
    return collator.compare(String(a.name || ''), String(b.name || ''));
});

const toVod = (pan, it) => {
    if (it.dir) {
        const id = encFolder(pan, it.id, it.name);
        return {
            vod_id: id,
            type_id: id,
            type_name: it.name,
            vod_name: it.name,
            vod_pic: FOLDER_ICON,
            vod_remarks: `${panName(pan)} · 目录`,
            // Arcane 靠 vod_tag=folder 识别目录：点击走 /category 而不是直接播放
            vod_tag: 'folder',
            cate: {id, name: it.name},
        };
    }
    const size = fmtSize(it.size);
    return {
        vod_id: encFile(pan, it.id, it.name, it.pickcode),
        // 对齐牛二 lKt：列表里的文件显示为 [大小]文件名
        vod_name: size ? `[${size}]${it.name}` : it.name,
        vod_pic: VIDEO_ICON,
        vod_remarks: panName(pan),
    };
};

/** 取某盘的某目录内容（统一过滤：目录 + 视频文件） */
async function listDir(server, pan, fid, page) {
    const ad = ADAPTERS[pan];
    if (!ad) throw new Error(`不支持的网盘：${pan}`);
    const {items = [], total = 0} = await ad.list(server, fid, page);
    return {
        total,
        // 目录在前 + 名称自然排序（对齐牛二 bz）
        items: sortItems(items.filter(it => it.name && (it.dir || isVideo(it.name)))),
    };
}

export default {
    meta: {
        key: 'mycloud',
        name: '我的网盘',
        type: 3,
        searchable: false,
    },
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));

        /** 分类：只列出已登录的盘 */
        fastify.post('/home', async (req, res) => {
            const classes = [];
            for (const pan of PAN_ORDER) {
                const ad = ADAPTERS[pan];
                if (!ad) continue;
                let ok = false;
                try {
                    ok = await ad.ready(req.server);
                } catch (e) {
                    ok = false;
                }
                if (ok) classes.push({type_id: encRoot(pan), type_name: categoryName(pan)});
            }
            return res.send({class: classes, list: []});
        });

        fastify.post('/category', async (req, res) => {
            const page = Number(req.body?.page) || 1;
            const parsed = parseId(req.body?.id);
            if (!parsed || !ADAPTERS[parsed.pan]) return res.send({page: 1, pagecount: 1, list: []});
            const fid = parsed.kind === 'root' ? (ADAPTERS[parsed.pan].meta.root || '') : parsed.fid;
            try {
                const {items, total} = await listDir(req.server, parsed.pan, fid, page);
                return res.send({
                    page,
                    pagecount: total > page * 100 ? page + 1 : page,
                    limit: 100,
                    total: total || items.length,
                    list: items.map(it => toVod(parsed.pan, it)),
                });
            } catch (e) {
                console.warn('[mycloud] category', parsed.pan, e.message);
                return res.send({page: 1, pagecount: 1, list: []});
            }
        });

        fastify.post('/detail', async (req, res) => {
            const parsed = parseId(req.body?.id);
            if (!parsed || !ADAPTERS[parsed.pan]) return res.send({list: []});

            if (parsed.kind === 'root' || parsed.kind === 'folder') {
                const fid = parsed.kind === 'root' ? (ADAPTERS[parsed.pan].meta.root || '') : parsed.fid;
                try {
                    const {items} = await listDir(req.server, parsed.pan, fid, 1);
                    return res.send({
                        list: items.map(it => toVod(parsed.pan, it)),
                        header: {title: parsed.name || categoryName(parsed.pan)},
                    });
                } catch (e) {
                    console.warn('[mycloud] detail', parsed.pan, e.message);
                    return res.send({list: []});
                }
            }

            return res.send({
                list: [{
                    vod_id: req.body.id,
                    vod_name: parsed.name,
                    vod_pic: VIDEO_ICON,
                    vod_content: `${panName(parsed.pan)} · ${parsed.name}`,
                    vod_play_from: panName(parsed.pan),
                    vod_play_url: `正片$${req.body.id}`,
                }],
            });
        });

        fastify.post('/play', async (req, res) => {
            const parsed = parseId(req.body?.id);
            if (!parsed || parsed.kind !== 'file' || !ADAPTERS[parsed.pan]) {
                return res.send({parse: 0, url: []});
            }
            try {
                const item = {
                    id: parsed.fid,
                    name: parsed.name,
                    pickcode: parsed.extra,
                };
                const {url, headers} = await ADAPTERS[parsed.pan].link(req.server, item);
                if (!url) return res.send({parse: 0, url: [], error: '直链为空'});

                // 重新取链函数：m3u8 的 auth_key / 直链过期时由代理层自动换一次
                const refresh = async () => {
                    const r = await ADAPTERS[parsed.pan].link(req.server, item);
                    return {url: r.url, headers: r.headers || {}};
                };
                const proxyBase = `${req.server.address().url}${req.server.prefix || ''}/proxy`;

                // 夸克/UC 等官方转码 m3u8：走本地 HLS 代理（并发预取分片 + 缓存）
                if (isHlsUrl(url)) {
                    const entry = registerEntry({pan: parsed.pan, url, headers, refresh, key: entryKey(parsed.pan, parsed.fid)});
                    return res.send({
                        parse: 0,
                        url: ['原画', `${proxyBase}/${entry.token}/index.m3u8`],
                        header: {},
                    });
                }

                // 百度等直链：走本地分段并发代理（chunkStream），避免单连接被限速
                if (STREAM_PANS.has(parsed.pan)) {
                    const entry = registerEntry({pan: parsed.pan, url, headers, refresh, key: entryKey(parsed.pan, parsed.fid)});
                    return res.send({
                        parse: 0,
                        url: ['原画', `${proxyBase}/${entry.token}/stream`],
                        header: {},
                    });
                }

                return res.send({
                    parse: 0,
                    url: ['原画', url],
                    header: headers || {},
                });
            } catch (e) {
                console.warn('[mycloud] play', parsed.pan, e.message);
                return res.send({parse: 0, url: [], error: e.message});
            }
        });

        // 本地播放代理：HLS 播放列表 / 分片 / 直链分段流
        fastify.get('/proxy/:token/index.m3u8', handlePlaylist);
        fastify.get('/proxy/:token/r/:idx', handleResource);
        fastify.get('/proxy/:token/stream', handleStream);

        fastify.post('/search', async (req, res) => {
            return res.send({page: 1, pagecount: 1, list: []});
        });

        /** 调试：?pan=quark&fid=... 直接看某盘目录原始结果 */
        fastify.get('/debug', async (req, res) => {
            const pan = String(req.query?.pan || 'quark');
            const ad = ADAPTERS[pan];
            if (!ad) return res.send({code: 1, message: `未知网盘：${pan}`});
            try {
                const ready = await ad.ready(req.server);
                if (!ready) return res.send({code: 1, message: `${panName(pan)}未登录`});
                const fid = String(req.query?.fid ?? ad.meta.root ?? '');
                const r = await ad.list(req.server, fid, 1);
                return res.send({code: 0, data: {pan, fid, total: r.total, items: r.items.slice(0, 30)}});
            } catch (e) {
                return res.send({code: 1, message: e.message});
            }
        });
    },
};
