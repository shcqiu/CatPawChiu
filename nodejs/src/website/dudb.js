/**
 * 配置中心：本地DB 文件管理（/website/dudb）
 *
 * 上传目录固定为 <NODE_PATH>/dudb；接口：
 *   GET    /list            文件列表 + 目录
 *   POST   /upload          上传 .db（?overwrite=1 覆盖同名）
 *   DELETE /file/:name      删除文件，不可恢复
 *   PUT    /order           保存排序
 *   GET    /settings        读取搜索设置
 *   POST   /settings        保存搜索设置
 *
 * 当前项目没有引入 @fastify/multipart，这里用极小的 multipart 解析器处理
 * 前端 FormData 里的 file 字段，避免为了一个上传接口新增依赖。
 */
import {
    dataDir,
    deleteDb,
    getSettings,
    listFiles,
    maxUploadBytes,
    saveOrder,
    saveSettings,
    uploadDb,
} from '../spider/video/dudb-kit.js';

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
    const httpStatus = code === 'DUDB_UPLOAD_EXISTS' ? 409
        : code === 'DUDB_UPLOAD_TOO_LARGE' ? 413
            : status;
    return reply.code(httpStatus).send({
        code: -1,
        message: error?.message || String(error),
        data: code === 'DUDB_UPLOAD_EXISTS' ? {exists: true, name: error.name} : undefined,
    });
}

export default async function dudbWeb(fastify) {
    // multipart 在这里按 Buffer 收，上传大小交给路由 bodyLimit + kit 双重校验
    fastify.addContentTypeParser(/^multipart\/form-data/i, {parseAs: 'buffer'}, (_req, body, done) => {
        done(null, body);
    });

    fastify.get('/list', async (req, reply) => {
        try {
            const files = await listFiles(req.server);
            return {
                code: 0,
                data: {
                    dir: dataDir(),
                    files: files.map(f => ({
                        name: f.name,
                        size: f.size,
                        size_str: f.size_str,
                        mtime: f.mtime,
                        key: f.key,
                    })),
                },
            };
        } catch (e) {
            return fail(reply, e);
        }
    });

    fastify.post('/upload', {bodyLimit: maxUploadBytes() + 1024 * 1024}, async (req, reply) => {
        if (!Buffer.isBuffer(req.body)) return reply.code(400).send({code: -1, message: '未收到文件'});
        let part;
        try {
            part = parseMultipart(req.body, req.headers['content-type']);
        } catch (e) {
            return reply.code(400).send({code: -1, message: e?.message || '上传解析失败'});
        }
        if (!part || !part.filename) return reply.code(400).send({code: -1, message: '未收到文件'});
        try {
            const overwrite = req.query?.overwrite === '1' || req.query?.overwrite === 'true';
            return {code: 0, data: await uploadDb(req.server, part.filename, part.data, {overwrite})};
        } catch (e) {
            return fail(reply, e);
        }
    });

    fastify.delete('/file/:name', async (req, reply) => {
        try {
            const name = decodeURIComponent(String(req.params?.name || ''));
            return {code: 0, data: await deleteDb(req.server, name)};
        } catch (e) {
            return fail(reply, e);
        }
    });

    fastify.put('/order', async (req, reply) => {
        try {
            return {code: 0, data: {order: await saveOrder(req.server, req.body)}};
        } catch (e) {
            return fail(reply, e);
        }
    });

    fastify.get('/settings', async (req, reply) => {
        try {
            return {code: 0, data: await getSettings(req.server, req.server.config)};
        } catch (e) {
            return fail(reply, e);
        }
    });

    fastify.post('/settings', async (req, reply) => {
        try {
            return {code: 0, data: await saveSettings(req.server, req.body || {})};
        } catch (e) {
            return fail(reply, e);
        }
    });
}
