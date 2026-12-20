/**
 * 本地DB公共逻辑（从 Lmentor「📁 本地DB」移植）
 *
 * - DB 文件固定放在 <NODE_PATH>/dudb，只认合法文件名且 >=1KB 的 .db
 * - 排序 / 搜索设置存在 server.db 的 /dudb/order、/dudb/settings
 * - SQLite 表与字段自动探测，不要求固定 schema
 * - 搜索只查排序后的前 N 个 DB，每个 DB 最多 50 条
 */

import fs from 'node:fs';
import path from 'node:path';
import {SQLiteReader} from './dudb-sqlite.js';
import {sortFolders} from '../../util/folder-sort.js';

export const DUDB_DIR = path.join(process.env.NODE_PATH || '.', 'dudb');
export const ORDER_KEY = '/dudb/order';
export const SETTINGS_KEY = '/dudb/settings';
export const DEFAULT_SEARCH_LIMIT = 3;
export const SEARCH_LIMIT_PER_DB = 50;
export const MIN_DB_SIZE = 1024;
export const DEFAULT_MAX_UPLOAD = 512 * 1024 * 1024;
export const HARD_MAX_UPLOAD = 1024 * 1024 * 1024;

const NAME_RE = /^[\w一-龥\-. ()（）\[\]　]+\.db$/i;
const FOLDER_ICON = 'https://img.icons8.com/color/512/folder-invoices--v1.png';
const VIDEO_ICON = 'https://img.icons8.com/color/512/video-file.png';
const PREFERRED_TABLES = ['videos', 'vod_unified_data', 'cj', 'vod', 'mac_vod', 'data', 'video_detail', 'list'];
const PIC_COLS = ['vod_pic', 'pic', 'cover', 'img', 'image', 'poster'];

const FIELD_HINTS = {
    vod_id: ['id', 'vod_id', 'uuid', 'guid', 'vid'],
    vod_name: ['name', 'vod_name', 'title', 'subject', 'display_name'],
    // poster / poster_local 这类列名在 jable_master.db 等库里很常见，缺了就只剩默认图标
    vod_pic: ['image', 'vod_pic', 'pic', 'thumbnail', 'img', 'cover', 'poster', 'poster_local',
        'screenshot', 'thumb', 'pic_url', 'image_url', 'cover_url'],
    // m3u8 是很多自建库的主播放列（Lmentor 原表没有，导致 detail 只给 Play#id 占位串）
    vod_play_url: ['play_url', 'vod_play_url', 'url', 'link', 'm3u8_url', 'vod_url', 'm3u8',
        'playurl', 'video_url', 'movie_url', 'hls', 'hls_url', 'stream', 'stream_url',
        'source_url', 'down_url', 'd_url'],
    vod_remarks: ['vod_remarks', 'remarks', 'content', 'desc', 'note', 'msg'],
    vod_actor: ['actor', 'vod_actor', 'starring', 'performer'],
    vod_content: ['content', 'vod_content', 'summary', 'description'],
    category_field: ['type_name', 'category_id', 'class_name', 'cate_name', 'tag', 'category', 'cate', 'type', 'class'],
};

const MEDIA_EXT_RE = /\.(m3u8|mp4|mkv|flv|ts|avi|mov|wmv)(\?|$)/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp)(\?|$)/i;

/** 按列的实际值兜底找播放/图片列：应对完全自定义的列名，不依赖 hint 表 */
function contentCandidates(field, columns, samples) {
    if (field !== 'vod_play_url' && field !== 'vod_pic') return [];
    const isUrl = (v) => /^https?:\/\//i.test(String(v ?? '').trim());
    const found = [];
    if (field === 'vod_play_url') {
        for (const col of columns) {
            const vals = samples.get(col) || [];
            if (vals.some(v => isUrl(v) && MEDIA_EXT_RE.test(String(v ?? '')))) found.push(col);
        }
        for (const col of columns) {
            if (found.includes(col)) continue;
            if (/play|m3u8|hls|stream|video|movie|source|url|link/i.test(col)
                && (samples.get(col) || []).some(v => isUrl(v) && !IMAGE_EXT_RE.test(String(v ?? '')))) found.push(col);
        }
    } else {
        for (const col of columns) {
            const vals = samples.get(col) || [];
            if (vals.some(v => isUrl(v) && IMAGE_EXT_RE.test(String(v ?? '')))) found.push(col);
        }
    }
    return found;
}

let openReader = null; // {name, reader}
const schemaCache = new Map(); // name -> {table, mapping, picCols}

export function ensureDir() {
    try { fs.mkdirSync(DUDB_DIR, {recursive: true}); } catch (_) {}
    return DUDB_DIR;
}

export function dataDir() {
    return DUDB_DIR;
}

export function maxUploadBytes() {
    const mb = Number(process.env.DUDB_MAX_UPLOAD_MB || 0);
    if (!Number.isFinite(mb) || mb <= 0) return DEFAULT_MAX_UPLOAD;
    const n = Math.floor(mb * 1024 * 1024);
    return n <= 0 ? DEFAULT_MAX_UPLOAD : Math.min(n, HARD_MAX_UPLOAD);
}

export function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return `${n}B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)}K`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}M`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)}G`;
}

export function validDbName(raw) {
    const name = path.basename(String(raw || ''));
    if (!NAME_RE.test(name)) return null;
    if (name.split('.').length !== 2) return null;
    return name;
}

export function encodeKey(name) {
    return Buffer.from(String(name || ''), 'utf8').toString('base64url');
}

export function decodeKey(key) {
    try { return Buffer.from(String(key || ''), 'base64url').toString('utf8'); }
    catch (_) { return ''; }
}

export function dbLabel(name) {
    return String(name || '').replace(/\.db$/i, '');
}

function safeObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function positiveInt(value, fallback) {
    const n = Math.floor(Number(value));
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** 设置：DB 里存的值优先；没有则用站内 config.dudb 兜底；再没有默认 3 */
export async function getSettings(server, overrides = {}) {
    let stored = {};
    try { stored = safeObject(await server?.db?.getObjectDefault?.(SETTINGS_KEY, {})); } catch (_) {}
    const fallback = safeObject(safeObject(overrides).dudb || overrides);
    const raw = stored.searchDbLimit ?? fallback.searchDbLimit ?? DEFAULT_SEARCH_LIMIT;
    const pp = stored.proxyPlay ?? fallback.proxyPlay ?? false;
    // proxyPlay: 播放是否走本地 m3u8-clean 代理（Lmentor 旧模式）。
    // 默认 false = 直连源站：服务端出口常对部分 CDN 不通、代理还会改写 Referer 和嵌套地址。
    const proxyPlay = pp === true || pp === 'true' || pp === 1 || pp === '1';
    return {searchDbLimit: positiveInt(raw, DEFAULT_SEARCH_LIMIT), proxyPlay};
}

export async function saveSettings(server, body = {}) {
    // 必须让「本次提交的值」优先于已存的值：getSettings 是 stored 优先，
    // 直接 getSettings(server, body) 会让表单里改的数字/开关永远被旧值覆盖（表现为设置不起效、开关切不回去）。
    const stored = await getSettings(server);
    const patch = safeObject(body);
    const pp = patch.proxyPlay ?? stored.proxyPlay ?? false;
    const next = {
        searchDbLimit: positiveInt(patch.searchDbLimit ?? stored.searchDbLimit, DEFAULT_SEARCH_LIMIT),
        proxyPlay: pp === true || pp === 'true' || pp === 1 || pp === '1',
    };
    await server.db.push(SETTINGS_KEY, next);
    return next;
}

/** 扫描目录并按保存的顺序返回；顺序里没有的文件追加在后面 */
export async function listFiles(server) {
    ensureDir();
    let entries = [];
    try { entries = fs.readdirSync(DUDB_DIR, {withFileTypes: true}); } catch (_) { return []; }
    const found = new Map();
    for (const entry of entries) {
        const name = validDbName(entry.name);
        if (!entry.isFile() || !name) continue;
        const file = path.join(DUDB_DIR, name);
        try {
            const st = fs.statSync(file);
            if (st.size < MIN_DB_SIZE) continue;
            found.set(name, {
                name,
                path: file,
                size: st.size,
                size_str: formatSize(st.size),
                mtime: st.mtimeMs,
                key: encodeKey(name),
            });
        } catch (_) {}
    }
    let order = [];
    try {
        const saved = await server?.db?.getObjectDefault?.(ORDER_KEY, []);
        if (Array.isArray(saved)) order = saved.map(x => validDbName(x)).filter(Boolean);
    } catch (_) {}
    const seen = new Set();
    const out = [];
    for (const name of order) {
        if (seen.has(name) || !found.has(name)) continue;
        out.push(found.get(name));
        seen.add(name);
    }
    for (const [name, item] of found) {
        if (seen.has(name)) continue;
        out.push(item);
        seen.add(name);
    }
    return out;
}

export async function saveOrder(server, names) {
    const raw = Array.isArray(names) ? names : (Array.isArray(names?.order) ? names.order : []);
    const order = raw.map(x => validDbName(x)).filter(Boolean);
    await server.db.push(ORDER_KEY, order);
    return order;
}

export function invalidateSchema(name) {
    if (name) schemaCache.delete(validDbName(name) || String(name));
    if (openReader) {
        try { openReader.reader.close(); } catch (_) {}
        openReader = null;
    }
}

function closeOpenReader() {
    if (!openReader) return;
    try { openReader.reader.close(); } catch (_) {}
    openReader = null;
}

export async function uploadDb(server, filename, data, {overwrite = false} = {}) {
    const name = validDbName(filename);
    if (!name) {
        const err = new Error('文件名非法或后缀不是 .db');
        err.code = 'DUDB_INVALID_NAME';
        throw err;
    }
    if (!Buffer.isBuffer(data)) {
        const err = new Error('上传内容无效');
        err.code = 'DUDB_INVALID_DATA';
        throw err;
    }
    const max = maxUploadBytes();
    ensureDir();
    const target = path.join(DUDB_DIR, name);
    const shouldOverwrite = overwrite === true || overwrite === '1' || overwrite === 'true';
    if (!shouldOverwrite && fs.existsSync(target)) {
        const err = new Error('文件已存在，请确认覆盖');
        err.code = 'DUDB_UPLOAD_EXISTS';
        err.name = name;
        throw err;
    }
    if (data.length > max) {
        const err = new Error(`文件超过 ${formatSize(max)} 上限`);
        err.code = 'DUDB_UPLOAD_TOO_LARGE';
        throw err;
    }
    if (data.length < MIN_DB_SIZE) throw new Error('文件为空或过小');
    const tmp = path.join(DUDB_DIR, `.upload-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.tmp`);
    try {
        // wx：临时文件名撞车时直接失败，避免覆盖别的上传
        fs.writeFileSync(tmp, data, {flag: 'wx'});
        fs.renameSync(tmp, target);
    } catch (e) {
        try { fs.unlinkSync(tmp); } catch (_) {}
        throw e;
    }
    invalidateSchema(name);
    return {name, size: data.length, key: encodeKey(name)};
}

export async function deleteDb(server, filename) {
    const name = validDbName(filename);
    if (!name) throw new Error('文件名非法');
    const target = path.join(DUDB_DIR, name);
    try { fs.unlinkSync(target); }
    catch (e) { if (e?.code !== 'ENOENT') throw e; }
    invalidateSchema(name);
    try {
        const order = await server?.db?.getObjectDefault?.(ORDER_KEY, []);
        if (Array.isArray(order) && order.includes(name)) {
            await server.db.push(ORDER_KEY, order.filter(x => x !== name));
        }
    } catch (_) {}
    return {name};
}

function openDb(name) {
    const valid = validDbName(name);
    if (!valid) return null;
    const file = path.join(DUDB_DIR, valid);
    if (!fs.existsSync(file)) return null;
    if (openReader && openReader.name === valid && openReader.reader) return openReader.reader;
    closeOpenReader();
    try {
        openReader = {name: valid, reader: SQLiteReader.fromPath(file)};
        return openReader.reader;
    } catch (e) {
        console.warn('[dudb] 打开 SQLite 失败:', valid, e?.message || e);
        return null;
    }
}

function detectSchema(reader, name) {
    if (schemaCache.has(name)) return schemaCache.get(name) || null;
    const tables = reader.listTables();
    if (!tables.length) {
        schemaCache.set(name, null);
        return null;
    }
    const table = PREFERRED_TABLES.find(t => tables.includes(t)) || tables[0];
    const columns = reader.tableColumns(table);
    if (!columns.length) {
        schemaCache.set(name, null);
        return null;
    }
    const byLower = new Map(columns.map(c => [c.toLowerCase(), c]));
    // 所有列都取少量样本：既给 hint 打分用，也用于内容兜底（自定义列名）
    const samples = new Map(columns.map(col => [col, []]));
    let scanned = 0;
    reader.iterateRows(table, row => {
        // 样本只取前若干行：大库（近 1GB）里若有全空列，不能让 allFilled 触发全表扫描
        scanned += 1;
        if (scanned > 20) return false;
        let allFilled = true;
        for (const [col, arr] of samples) {
            if (arr.length >= 5) continue;
            allFilled = false;
            const value = row[col];
            if (value != null && value !== '') arr.push(value);
        }
        if (allFilled) return false;
    });

    const mapping = {};
    for (const [field, hints] of Object.entries(FIELD_HINTS)) {
        let candidates = hints.map(h => byLower.get(h)).filter(Boolean);
        if (!candidates.length) {
            candidates = columns.filter(c => hints.some(h => c.toLowerCase().includes(h.toLowerCase())));
        }
        if (!candidates.length || field === 'vod_play_url' || field === 'vod_pic') {
            // 内容兜底也要参与竞争：一个库可能同时有 poster(图片URL) 和 m3u8(播放URL)
            const extra = contentCandidates(field, columns, samples);
            candidates = [...new Set([...candidates, ...extra])];
        }
        if (!candidates.length) {
            mapping[field] = field === 'vod_id' ? 'rowid' : null;
            continue;
        }
        let best = candidates[0];
        let bestScore = -1;
        for (const col of candidates) {
            const sample = samples.get(col) || [];
            let score = sample.length * 10;
            if (hints.includes(col.toLowerCase())) score += 50;
            if (field === 'vod_play_url') {
                if (sample.some(v => /^(https?|rtsp|magnet|ftp):/i.test(String(v || '')))) score += 100;
                if (sample.some(v => MEDIA_EXT_RE.test(String(v || '')))) score += 200;
            }
            if (field === 'vod_pic' && sample.some(v => IMAGE_EXT_RE.test(String(v || '')))) score += 120;
            // 图片列不该被当成播放列，反之亦然
            if (field === 'vod_play_url' && sample.some(v => IMAGE_EXT_RE.test(String(v || '')))
                && !sample.some(v => MEDIA_EXT_RE.test(String(v || '')))) score -= 300;
            if (field === 'vod_pic' && sample.some(v => MEDIA_EXT_RE.test(String(v || '')))
                && !sample.some(v => IMAGE_EXT_RE.test(String(v || '')))) score -= 300;
            if (score > bestScore) { bestScore = score; best = col; }
        }
        mapping[field] = best;
    }
    const result = {
        table,
        mapping,
        picCols: PIC_COLS.map(c => byLower.get(c)).filter(Boolean),
    };
    schemaCache.set(name, result);
    return result;
}

export function normalizePic(value) {
    const pic = String(value == null ? '' : value).trim();
    return /^https?:\/\//i.test(pic) ? pic : VIDEO_ICON;
}

export function cleanPlayText(raw) {
    let text = String(raw == null ? '' : raw).trim();
    if (!text) return '';
    text = text.replace(/\\\//g, '/');
    if (text.includes('$$$')) text = text.split('$$$').pop();
    if (text.includes('|')) text = text.split('|')[0];
    text = text.replace(/t26\.cdn/g, 't33.cdn').replace(/t27\.cdn/g, 't33.cdn');
    if (!text) return '';
    // 必须是「播放$URL」单 $：Lmentor 的 detail 为 `播放$${_}`（模板串里 `$$` 才是字面 $）。
    // 早期移植误写成 `播放$$${}` 生成「播放$$URL」，客户端按 $ 取 [1] 会得到空串，
    // 表现为列表/封面都正常、点播放却无任何地址（女友库.db 就是这个症状）。
    if (!text.includes('$')) text = `播放$${text}`;
    return text;
}

/** 播放器回传的 id 有时是 HTML 实体 / 多层编码 URL，顺手清掉广告参数 */
export function decodePlayId(raw) {
    let text = String(raw == null ? '' : raw).trim().replace(/\\\//g, '/').replace(/&amp;/g, '&');
    if (!text) return '';
    // 兼容历史已下发的「播放$$URL」：客户端可能把前导 $ 一起回传，剥掉再解析
    text = text.replace(/^\$+(?=https?:\/\/)/i, '');
    for (let i = 0; i < 4 && !/^https?:\/\//i.test(text); i += 1) {
        let decoded = text;
        try { decoded = decodeURIComponent(text); } catch (_) {}
        if (decoded === text) break;
        text = decoded;
    }
    text = text.split('|')[0].trim();
    try {
        const url = new URL(text);
        const adKey = /^(ad|ads|adv|advert|advertise|advertisement|adtag|adid|adurl|adtoken|adtype)$/i;
        for (const key of [...url.searchParams.keys()]) if (adKey.test(key)) url.searchParams.delete(key);
        url.hash = '';
        return url.toString();
    } catch (_) {
        return text;
    }
}

export function isM3u8(raw) {
    const text = String(raw || '').trim();
    if (!text) return false;
    try { return /\.m3u8$/i.test(new URL(text).pathname || ''); }
    catch (_) { return /\.m3u8(\?|$)/i.test(text) && !/\.php(?:\?|$)/i.test(text); }
}

export function requestOrigin(ctx) {
    const headers = ctx?.headers || {};
    const rawProto = headers['x-forwarded-proto'] || 'http';
    const proto = String(Array.isArray(rawProto) ? rawProto[0] : rawProto).split(',')[0].trim() || 'http';
    const host = String(headers.host || '127.0.0.1:9988');
    return `${proto}://${host}`;
}

export function originOfUrl(raw) {
    try {
        const url = new URL(String(raw));
        return `${url.protocol}//${url.host}/`;
    } catch (_) {
        return '';
    }
}

export function proxyM3u8Url(ctx, url, referer = '') {
    const origin = requestOrigin(ctx);
    // 固定路径，与 dudb.meta 的 key/type 绑定。绝不能从 ctx.url 推导：
    // play 阶段 ctx.url=/spider/dudb/3/play，推导会拼出 /play/m3u8-clean（不存在的路由）导致播放 404。
    // Lmentor 原实现同样是硬编码 `${origin}/spider/dudb/3/m3u8-clean`。
    const base = `${origin}/spider/dudb/3`;
    let out = `${base}/m3u8-clean?url=${encodeURIComponent(url)}`;
    if (referer) out += `&referer=${encodeURIComponent(referer)}`;
    return out;
}

/** 把 m3u8 里的子地址改成代理地址；保留 #EXT-* 标签及 URI= 属性 */
export function rewriteM3u8(text, sourceUrl, rewrite) {
    const raw = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    if (!raw.includes('#EXTM3U')) return raw;
    const out = [];
    for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith('#')) {
            let next = line;
            if (/^#EXT-X-(KEY|MAP|MEDIA|I-FRAME-STREAM-INF):/i.test(trimmed)) {
                next = line.replace(/URI="([^"]+)"/i, (_all, uri) => {
                    let abs;
                    try { abs = new URL(String(uri), sourceUrl).toString(); } catch (_) { return _all; }
                    return `URI="${isM3u8(abs) ? rewrite(abs) : abs}"`;
                });
            }
            out.push(next);
            continue;
        }
        let abs;
        try { abs = new URL(trimmed, sourceUrl).toString(); }
        catch (_) { abs = trimmed; }
        out.push(isM3u8(abs) ? rewrite(abs) : abs);
    }
    if (out.length && out[0] !== '#EXTM3U') out.unshift('#EXTM3U');
    return out.join('\n');
}

function mapRow(row, {mapping}, dbKey = '') {
    const idCol = mapping.vod_id;
    const nameCol = mapping.vod_name;
    const picCol = mapping.vod_pic;
    const remarkCol = mapping.vod_remarks;
    const id = idCol === 'rowid' ? row.rowid : row[idCol];
    return {
        vod_id: dbKey ? `${dbKey}#ID#${String(id ?? '')}` : String(id ?? ''),
        vod_name: nameCol ? String(row[nameCol] == null ? '' : row[nameCol]) : '',
        vod_pic: normalizePic(picCol ? row[picCol] : ''),
        vod_remarks: remarkCol ? String(row[remarkCol] == null ? '' : row[remarkCol]) : '',
    };
}

/** 首页：每个 DB 文件是一个分类 */
export async function homeClass(server) {
    const files = await listFiles(server);
    return {
        class: files.map(f => ({type_id: f.key, type_name: `📁 ${dbLabel(f.name)}`})),
    };
}

/** 搜索：只查排序前 N 个 DB，每个 DB 最多 50 条 */
export async function search(server, keyword, overrides = {}) {
    const settings = await getSettings(server, overrides);
    const files = (await listFiles(server)).slice(0, settings.searchDbLimit);
    const wd = String(keyword || '').trim().toLowerCase();
    const list = [];
    for (const file of files) {
        // 每个 DB 单独计数：以前用全局 list.length 判断，第一个库凑满 50 条后
        // 后面的库直接被跳过，表现为「搜索前 N 个 DB」只搜了第一个。
        let count = 0;
        const reader = openDb(file.name);
        if (!reader) continue;
        const schema = detectSchema(reader, file.name);
        if (!schema) continue;
        const nameCol = schema.mapping.vod_name;
        if (!nameCol) continue;
        const idCol = schema.mapping.vod_id;
        const picCol = schema.mapping.vod_pic;
        reader.iterateRows(schema.table, row => {
            const title = String(row[nameCol] == null ? '' : row[nameCol]);
            if (wd && !title.toLowerCase().includes(wd)) return;
            const id = idCol === 'rowid' ? row.rowid : row[idCol];
            list.push({
                vod_id: `${file.key}#ID#${String(id ?? '')}`,
                vod_name: title,
                vod_pic: normalizePic(picCol ? row[picCol] : ''),
                vod_remarks: dbLabel(file.name),
            });
            count += 1;
            if (count >= SEARCH_LIMIT_PER_DB) return false;
        });
    }
    return list;
}

function categoryLookup(reader, categoryField) {
    const result = new Map();
    if (!/id/i.test(String(categoryField || ''))) return result;
    const candidates = ['categories', 'category', 'cate', 'type', 'types', 'cat'];
    const table = reader.listTables().find(t => candidates.includes(t.toLowerCase()));
    if (!table) return result;
    const cols = reader.tableColumns(table);
    const lower = cols.map(c => c.toLowerCase());
    const idCol = lower.indexOf('id') >= 0 ? cols[lower.indexOf('id')]
        : ['category_id', 'type_id', 'cate_id', 'cat_id', 'tid'].map(c => cols[lower.indexOf(c)]).find(Boolean);
    const nameCol = ['name', 'category_name', 'type_name', 'cate_name', 'cat_name', 'tname', 'title']
        .map(c => cols[lower.indexOf(c)]).find(Boolean);
    if (!idCol || !nameCol) return result;
    reader.iterateRows(table, row => {
        if (row[idCol] == null) return;
        result.set(String(row[idCol]), row[nameCol] == null ? String(row[idCol]) : String(row[nameCol]));
    });
    return result;
}

/** 分类列表 / 虚拟分页 */
export async function category(server, rawId, page = 1) {
    const parts = String(rawId || '').split('$');
    const keyPart = parts[0] || '';
    const categoryPart = parts.length > 1 ? parts.slice(1).join('$') : null;
    const name = decodeKey(keyPart);
    const reader = openDb(name);
    if (!reader) return {page: 1, pagecount: 1, limit: 0, list: []};
    const schema = detectSchema(reader, name);
    if (!schema) return {page: 1, pagecount: 1, limit: 0, list: []};
    const {table, mapping, picCols} = schema;
    const catField = mapping.category_field;

    if (categoryPart == null) {
        const groups = new Map();
        if (catField) {
            reader.iterateRows(table, row => {
                const raw = String(row[catField] == null ? '' : row[catField]).replace(/[()（）]/g, '').trim();
                if (!raw) return;
                const g = groups.get(raw) || {cnt: 0, pic: ''};
                g.cnt += 1;
                if (!g.pic) {
                    for (const col of picCols) {
                        const pic = String(row[col] || '').trim();
                        if (/^https?:\/\//i.test(pic)) { g.pic = pic; break; }
                    }
                }
                groups.set(raw, g);
            });
        }
        if (groups.size <= 1) {
            const total = reader.countRows(table);
            const chunkSize = 500;
            const list = [];
            for (let offset = 0; offset < total; offset += chunkSize) {
                const start = offset + 1;
                const end = Math.min(offset + chunkSize, total);
                const label = `${start}-${end}`;
                const id = `${keyPart}$CHUNK_${offset}`;
                list.push({
                    vod_id: id, type_id: id, type_name: label, vod_name: label,
                    vod_pic: FOLDER_ICON, vod_tag: 'folder',
                    vod_remarks: `第${Math.floor(offset / chunkSize) + 1}页/共${total}条`,
                    cate: {id, name: label},
                });
            }
            return {page: 1, pagecount: 1, limit: 999, list};
        }
        const names = categoryLookup(reader, catField);
        const list = sortFolders([...groups.entries()].map(([value, g]) => {
            const id = `${keyPart}$${value}`;
            const label = names.get(value) || value;
            return {
                cnt: g.cnt, vod_id: id, type_id: id, type_name: label, vod_name: label,
                vod_pic: g.pic || FOLDER_ICON, vod_tag: 'folder',
                vod_remarks: `共${g.cnt}条🎬`, cate: {id, name: label},
            };
        })).map(({cnt, ...item}) => item);
        return {page: 1, pagecount: 1, limit: 999, list};
    }

    const limit = 20;
    const p = Math.max(1, Math.floor(Number(page) || 1));
    const skip = (p - 1) * limit;
    const list = [];
    let seen = 0;
    if (categoryPart.startsWith('CHUNK_')) {
        const begin = (Number(categoryPart.replace('CHUNK_', '')) || 0) + skip;
        reader.iterateRows(table, row => {
            if (seen < begin) { seen += 1; return; }
            list.push(mapRow(row, schema, keyPart));
            if (list.length >= limit) return false;
        });
    } else {
        reader.iterateRows(table, row => {
            const value = catField ? String(row[catField] ?? '') : '无分类';
            if (value !== categoryPart) return;
            if (seen < skip) { seen += 1; return; }
            list.push(mapRow(row, schema, keyPart));
            if (list.length >= limit) return false;
        });
    }
    return {page: p, pagecount: p + 1, limit, list};
}

/** 详情：按 <DB key>#ID#<rowid/主键> 找行 */
export async function detail(server, ids) {
    const arr = Array.isArray(ids) ? ids : [ids];
    const list = [];
    for (const raw of arr) {
        const id = String(raw || '');
        const at = id.indexOf('#ID#');
        if (at < 0) continue;
        const keyPart = id.slice(0, at);
        const rowId = id.slice(at + 4);
        const name = decodeKey(keyPart);
        const reader = openDb(name);
        if (!reader) continue;
        const schema = detectSchema(reader, name);
        if (!schema) continue;
        const {table, mapping} = schema;
        const idCol = mapping.vod_id;
        const row = reader.findOne(table, r => {
            const v = idCol === 'rowid' ? r.rowid : r[idCol];
            return String(v ?? '') === rowId;
        });
        if (!row) continue;
        const field = (key) => {
            const col = mapping[key];
            if (!col) return '';
            const value = col === 'rowid' ? row.rowid : row[col];
            return value == null ? '' : String(value);
        };
        const file = (await listFiles(server)).find(f => f.name === name);
        const content = [
            `【原始简介】: ${field('vod_content') || '暂无详细描述'}`,
            '--------------------------',
            `📊 文件大小: ${file?.size_str || ''}`,
            `✅ 物理位置: ${file?.path || path.join(DUDB_DIR, name)}`,
            `⚡ 索引标识: ID_${rowId}`,
        ].join('\n');
        let play = cleanPlayText(field('vod_play_url')) || `Play#${rowId}`;
        list.push({
            vod_id: id,
            vod_name: field('vod_name'),
            vod_pic: normalizePic(field('vod_pic')),
            vod_remarks: field('vod_remarks'),
            vod_actor: field('vod_actor') || '内容',
            vod_content: content,
            vod_play_from: 'DB数据库',
            vod_play_url: play,
        });
    }
    return list;
}
