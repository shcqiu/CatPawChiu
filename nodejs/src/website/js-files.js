/**
 * 配置中心：本地 JS 站源文件管理（/website/js-files）
 *
 * 与本地DB 同一套交互：上传/粘贴/URL 导入 → 落盘到 <NODE_PATH>/js → 自动注册成站源。
 * 加载器在 util/js-dir-sources.js（兼容神秘包 ESM 脚本），保存后立即清 spider 缓存。
 */
import {
    JS_DIR,
    deleteJsFile,
    listJsFiles,
    maxUploadBytes,
    saveJsOrder,
    writeJsFile,
} from '../util/js-dir-sources.js';
import {invalidateSpiders} from '../util/spider-invalidate.js';
import {safeGet} from '../util/safe-url.js';

function parseMultipart(buffer, contentType) {
    const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
    const boundary = String(match?.[1] || match?.[2] || '').trim();
    if (!boundary) throw new Error('缺少 multipart boundary');
    const delimiter = Buffer.from(`--${boundary}`);
    let pos = buffer.indexOf(delimiter);
    while (pos >= 0) {
        const next = buffer.indexOf(delimiter, pos + delimiter.length);
        if (next < 0) break;
        const headerStart = pos + delimiter.length;
        if (buffer.slice(headerStart, headerStart + 2).toString() === '--') break;
        const headerEnd = buffer.indexOf('\r\n\r\n', headerStart);
        if (headerEnd < 0 || headerEnd > next) { pos = next; continue; }
        const headerText = buffer.slice(headerStart, headerEnd).toString('utf8');
        const disposition = (/content-disposition:[^\r\n]*/i.exec(headerText) || [''])[0];
        const field = (/\bname="([^"]*)"/i.exec(disposition) || [])[1];
        let filename = (/\bfilename="([^"]*)"/i.exec(disposition) || [])[1];
        const encodedName = (/\bfilename\*=UTF-8''([^;]+)/i.exec(disposition) || [])[1];
        if (encodedName) {
            try { filename = decodeURIComponent(encodedName.trim()); } catch (_) {}
        }
        let bodyEnd = next;
        if (buffer[bodyEnd - 2] === 13 && buffer[bodyEnd - 1] === 10) bodyEnd -= 2;
        if (field === 'file') return {filename: filename || '', data: buffer.slice(headerEnd + 4, bodyEnd)};
        pos = next;
    }
    return null;
}

function fail(reply, error, status = 400) {
    const code = String(error?.code || '');
    const httpStatus = code === 'JS_UPLOAD_EXISTS' ? 409 : code === 'JS_UPLOAD_TOO_LARGE' ? 413 : status;
    return reply.code(httpStatus).send({
        code: -1,
        message: error?.message || String(error),
        data: code === 'JS_UPLOAD_EXISTS' ? {exists: true, name: error.name} : undefined,
    });
}

export default async function jsFiles(fastify) {
    fastify.addContentTypeParser(/^multipart\/form-data/i, {parseAs: 'buffer'}, (_req, body, done) => {
        done(null, body);
    });

    fastify.get('/list', async (req, reply) => {
        try {
            const files = await listJsFiles(req.server);
            return {code: 0, data: {
                dir: JS_DIR,
                maxMb: Number((maxUploadBytes() / 1048576).toFixed(1)),
                files: files.map(f => ({name: f.name, key: f.key, size: f.size, size_str: f.size_str, mtime: f.mtime})),
            }};
        } catch (e) { return fail(reply, e); }
    });

    fastify.post('/upload', {bodyLimit: maxUploadBytes() + 1024 * 1024}, async (req, reply) => {
        if (!Buffer.isBuffer(req.body)) return reply.code(400).send({code: -1, message: '未收到文件'});
        let part;
        try { part = parseMultipart(req.body, req.headers['content-type']); }
        catch (e) { return reply.code(400).send({code: -1, message: e?.message || '上传解析失败'}); }
        if (!part || !part.filename) return reply.code(400).send({code: -1, message: '未收到文件'});
        try {
            const overwrite = req.query?.overwrite === '1' || req.query?.overwrite === 'true';
            const data = await writeJsFile(req.server, part.filename, part.data, {overwrite});
            invalidateSpiders();
            return {code: 0, data};
        } catch (e) { return fail(reply, e); }
    });

    /** 直接粘贴代码保存；文件名即站源 key */
    fastify.post('/save', async (req, reply) => {
        try {
            const body = req.body || {};
            const overwrite = body.overwrite === true || body.overwrite === '1' || body.overwrite === 'true';
            const data = await writeJsFile(req.server, body.name, String(body.code ?? ''), {overwrite});
            invalidateSpiders();
            return {code: 0, data};
        } catch (e) { return fail(reply, e); }
    });

    /** 从 URL 拉脚本并落到本地 JS 目录（外部JS 保存成本地源） */
    fastify.post('/import', async (req, reply) => {
        try {
            const body = req.body || {};
            const url = String(body.url || '').trim();
            if (!url) throw new Error('请填写脚本 URL');
            const r = await safeGet(url, {timeout: 15000, transformResponse: [(x) => x]}, {allowPrivate: true, allowLoopback: true});
            const code = String(r.data || '');
            if (!code.trim()) throw new Error('远端脚本内容为空');
            const overwrite = body.overwrite === true || body.overwrite === '1' || body.overwrite === 'true';
            const data = await writeJsFile(req.server, body.name, code, {overwrite});
            invalidateSpiders();
            return {code: 0, data};
        } catch (e) { return fail(reply, e); }
    });

    fastify.delete('/file/:name', async (req, reply) => {
        try {
            const data = await deleteJsFile(req.server, decodeURIComponent(String(req.params?.name || '')));
            invalidateSpiders();
            return {code: 0, data};
        } catch (e) { return fail(reply, e); }
    });

    fastify.put('/order', async (req, reply) => {
        try {
            const order = await saveJsOrder(req.server, req.body);
            invalidateSpiders();
            return {code: 0, data: {order}};
        } catch (e) { return fail(reply, e); }
    });
}
