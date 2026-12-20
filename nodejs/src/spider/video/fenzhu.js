/**
 * 粉猪（fenzhu）— AppV7 源，从「豆儿」包同名实现移植。
 *
 * 与大师兄同属一套 App 壳：主机从 bootstrapUrls 引导，业务走 /nfenzhu.php/v7/logs。
 * 上游换域名时只要引导页还在就自动跟随，不需要改代码。
 */
import appv7 from './appv7-kit.js';

export default appv7({
    key: 'fenzhu',
    name: '粉猪',
    bootstrapUrls: [
        'https://ads-douyin-com-1363079272.cos.ap-shanghai.myqcloud.com/log',
        'https://open-douyin-com-1363079259.cos.ap-guangzhou.myqcloud.com/log',
    ],
    apiPath: '/nfenzhu.php/v7/logs',
    build: '1789363637039',
    packageName: 'com.zitibaohe.jianzhuzigejianli.szxjb',
    version: '1.0.6',
    versionNumber: '16',
    userAgent: 'Dart/3.13 (dart:io)',
    apkInfo: {
        sign_md5: 'e36008342eeaa1af20e8039559fdd817',
        apk_path: '/data/app/com.zitibaohe.jianzhuzigejianli.szxjb/base.apk',
        apk_length: 47455884,
    },
    responseRSA: {
        p: 'e9453814063448ae90f8fc9741c86fa7f8e64a326abe3ed987098c77871ecf1d6c5daf7a0c46bdf0bdb093dd8d209ad289b7cd3d7d982c384d5c89545706f39f',
        q: 'c35d066aca8346f62ef59d7edfd5c6bb23129cdee1d09a2ab45a14a81d7f5564e065d8a8f672bc829a0f17cc0b5f35f1f2e0ca44b88cccbad8b8c425d273b487',
        dp: 'a9e8f947dc9d08b3de74fdc74eeb2829396ac470a4bf9e17e3fc588c57a761451541c82725fa012ff17b44b903aad41ab6a562a17f71f003b295cc91da31fe11',
        dq: '4dfe717568ec080478b2edf19d030797e664a3e4075af471601726700776b26cd779518a02f9c3709078be1363e6daee80fc6544123983f2845b1f53ca350f39',
        qi: 'af53d4b0aa2f73e242f3ba4c21667cdf31bc1645d861ef4d373ef0c9a19cb806dcdc3e2d3a528ced31595cac0f5c1c142d0c611c7c7953744858c9d6b3278ebd',
    },
});
