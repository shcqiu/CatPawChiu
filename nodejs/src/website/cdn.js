/**
 * 配置中心 / 弹幕搜索页共用的前端 CDN 标签。
 *
 * 版本与 package.json 对齐，并固定 SRI（sha384）：CDN 被篡改或回源异常时浏览器直接拒绝执行。
 * 修改版本后需重新计算 integrity：`curl -sL <url> | openssl dgst -sha384 -binary | openssl base64 -A`。
 */
export const CDN_TAGS = `
        <link rel="stylesheet" href="https://lib.baomitu.com/antd/5.24.3/reset.min.css" integrity="sha384-iqyoCPXvqh7OcpFMoeqEPDFuAYAXgbIzXw++z0KY2NBDjkvq0siOCcRIKwu892Ca" crossorigin="anonymous">
        <script crossorigin="anonymous" integrity="sha384-tMH8h3BGESGckSAVGZ82T9n90ztNXxvdwvdM6UoR56cYcf+0iGXBliJ29D+wZ/x8" src="https://lib.baomitu.com/react/18.2.0/umd/react.production.min.js"></script>
        <script crossorigin="anonymous" integrity="sha384-bm7MnzvK++ykSwVJ2tynSE5TRdN+xL418osEVF2DE/L/gfWHj91J2Sphe582B1Bh" src="https://lib.baomitu.com/react-dom/18.2.0/umd/react-dom.production.min.js"></script>
        <script crossorigin="anonymous" integrity="sha384-5c/prnUc7MzXF7auiBy6n8cSZk2mqlHCyJ3iE2kdV2JRNAF4vmY7p8e5vso0rSTU" src="https://lib.baomitu.com/axios/1.6.7/axios.min.js"></script>
        <script crossorigin="anonymous" integrity="sha384-DpVxUeeBWjUvUV1czyIHJAjh+jYUZFu2lLakbdua5vbwOrBGi1UgaKCHjTC+x3Ky" src="https://lib.baomitu.com/dayjs/1.11.10/dayjs.min.js"></script>
        <script crossorigin="anonymous" integrity="sha384-opH+702n3RpKz98Y3OM6SRujP/dzI5rU86Jag3uxWYp8mWjK1lM7hkzbU8dZdwD1" src="https://lib.baomitu.com/antd/5.24.3/antd.min.js"></script>`;
