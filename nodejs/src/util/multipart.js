/**
 * 极小的 multipart/form-data 解析器：只取指定字段的文件内容，避免为上传接口引入额外依赖。
 * 配置中心的本地 JS 站源（js-files）与本地 DB（dudb）共用这一份实现。
 */
export function parseMultipart(buffer, contentType, field = 'file') {
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.alloc(0);
    const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
    const boundary = String(match?.[1] || match?.[2] || '').trim();
    if (!boundary) throw new Error('缺少 multipart boundary');
    const delimiter = Buffer.from(`--${boundary}`);
    let pos = buf.indexOf(delimiter);
    while (pos >= 0) {
        const next = buf.indexOf(delimiter, pos + delimiter.length);
        if (next < 0) break;
        const headerStart = pos + delimiter.length;
        if (buf.slice(headerStart, headerStart + 2).toString() === '--') break;
        const headerEnd = buf.indexOf('\r\n\r\n', headerStart);
        if (headerEnd < 0 || headerEnd > next) { pos = next; continue; }
        const headerText = buf.slice(headerStart, headerEnd).toString('utf8');
        const disposition = (/content-disposition:[^\r\n]*/i.exec(headerText) || [''])[0];
        const name = (/\bname="([^"]*)"/i.exec(disposition) || [])[1];
        let filename = (/\bfilename="([^"]*)"/i.exec(disposition) || [])[1];
        const encodedName = (/\bfilename\*=UTF-8''([^;]+)/i.exec(disposition) || [])[1];
        if (encodedName) {
            try { filename = decodeURIComponent(encodedName.trim()); } catch (_) {}
        }
        let bodyEnd = next;
        if (buf[bodyEnd - 2] === 13 && buf[bodyEnd - 1] === 10) bodyEnd -= 2;
        if (name === field) return {filename: filename || '', data: buf.slice(headerEnd + 4, bodyEnd)};
        pos = next;
    }
    return null;
}
