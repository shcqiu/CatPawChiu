/**
 * 蒙太奇（mengtaiqi）— AppV7 源，从「豆儿」包同名实现移植。
 *
 * 主机从 bootstrapUrls 引导，业务走 /nmtq.php/v7/logs。
 * 比大师兄多两项配置：idPrefix 默认 "dsx:"、excludedTypes 排除 58 号分类。
 */
import appv7 from './appv7-kit.js';

export default appv7({
    key: 'mengtaiqi',
    name: '蒙太奇',
    bootstrapUrls: [
        'https://apiaccess-toutiao-com-1312759052.cos.ap-chengdu.myqcloud.com/template/apiaccess-toutiao-com-13088107137.file.myqcloud.com.json',
    ],
    apiPath: '/nmtq.php/v7/logs',
    build: '1774102701179',
    packageName: 'com.aimiaozai.app.mtqa',
    version: '2.0.3',
    versionNumber: '103',
    userAgent: 'Dart/3.11 (dart:io)',
    apkInfo: {
        sign_md5: '39c536abb321f043a14dc29283c8d256',
        apk_path: '/data/app/com.aimiaozai.app.mtqa/base.apk',
        apk_length: 52642606,
    },
    responseRSA: {
        p: 'f26228288496a2a7b292d00af3208e69ee8054482574c6f346c37994538c7b1ec9ebf849e3570c0c240d7e52dd842886c838348d8e0d100135b011b29781f657',
        q: 'e12a59920ff87d41894700b3b369dd9f460b2b94d6e9aba5a52a9ce19661ae21599cd2b0d2372f229edc6f18a852dfef67cd3b36df8a0daa7fcd417d5a859249',
        dp: '65c223cdeeec36d964b51236a69fd26a52c0f9a1586850662e1d3edbb0bfd7a8b36927d20d69ac1b24bfad7b2898a5530097e8284dacda3d47c6e5872ee856fd',
        dq: '7b4ce59fc67f1c9836c45aee0ce17c2b2c0011ed7f82962c2f361692b1f6eb93f7ae98f19b2bfcf3c86a8dabc3011effcaa7e8353454350798d49d783789cd81',
        qi: 'ee0b99d75dbc98d4eeae174030717f682b86fed0f1e380ae870330c27553712843f743ca2aef0d44e87fc5e7889b69cf046e9f494e3419d4f52474c8d9c0e408',
    },
    idPrefix: 'dsx:',
    excludedTypes: ['58'],
});
