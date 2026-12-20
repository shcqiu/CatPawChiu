/**
 * 把值安全地嵌入 <script> 上下文。
 *
 * JSON.stringify 不会转义 `<` / `>` / `&` 和 U+2028/U+2029：
 * 一个包含 `</script>` 的字符串就能提前闭合脚本标签，造成反射型 XSS。
 * 这里把危险字符转成等价的 \uXXXX 转义，解析结果与原值完全一致。
 */
export function safeJsonForScript(value) {
    return JSON.stringify(value === undefined ? null : value)
        .replace(/</g, '\\u003c')
        .replace(/>/g, '\\u003e')
        .replace(/&/g, '\\u0026')
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

/** 把整段 JS 源码嵌入内联 <script> 前，避免源码里的 `</script` 提前闭合标签 */
export function escapeInlineScript(code) {
    return String(code || '').replace(/<\/script/gi, '<\\/script');
}

/** HTML 文本/属性转义（用于把不可信字符串放进 HTML 文本或双引号属性） */
export function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export default {safeJsonForScript, escapeInlineScript, escapeHtml};
