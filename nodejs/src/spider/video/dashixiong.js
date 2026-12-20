/**
 * 大师兄（dashixiong）— AppV7 源，从「豆儿」包同名实现移植。
 *
 * 2026-12-13 修正：之前的旧实现把 build/packageName 写成了另一套包的参数
 * （com.zyx.cheyong / 1791855838435），还硬编码了早已挂掉的 app2.dsx.ac，
 * 所以一直拉不动数据。豆儿包里大师兄其实是标准 AppV7：
 *   bootstrapUrls → 解析出当前 API 主机 → /ndsx.php/v7/logs，
 *   build=1796658348939、packageName=com.ld.mcy.dk1。
 *
 * 上游换域名时只要引导页还在就自动跟随，不需要改代码。
 */
import appv7 from './appv7-kit.js';

export default appv7({
    key: 'dashixiong',
    name: '大师兄',
    bootstrapUrls: [
        'https://umeng.cdn.bcebos.com/Ao',
        'http://log.arkplansuk.com/Ao',
        'https://log-alibaba-taobao-douyin.cdn.bcebos.com/Ao',
    ],
    apiPath: '/ndsx.php/v7/logs',
    build: '1796658348939',
    packageName: 'com.ld.mcy.dk1',
    version: '4.5.1',
    versionNumber: '4501',
    userAgent: 'Dart/3.14 (dart:io)',
    apkInfo: {
        sign_md5: '086f563e458bf69cd0eda19ec2b5bff7',
        apk_path: '/data/app/com.ld.mcy.dk1/base.apk',
        apk_length: 47925277,
    },
    responseRSA: {
        p: 'fbc7ab9d75533e39971e41b554990a57149ea3d115298d9d17630138a40f315339b7a69c6254dde2ffed520f5ad8c48fd2ef18ffd6c97ea0ca8d7329cf0146d5',
        q: 'f36bda059d298c1cf92fae597fcccc5ccb715e3935b485cb4185d20c6c19a3249ca195f4e604ebf1c26f08f75174e72764499d722ee2e10232f16e3aacd9f0fb',
        dp: '7f28e1d0bd6f944eabb6d942c67e208dc85932ad273dfc4aa984141ad228e6257d51f670a6ecebbf78b81828af1e296fe5fd61a7dc87994f85dd189bb5f3941d',
        dq: '6d86a9a2bd0464b6e4a83f9aa596509db02c6268fb712e8236093069c67a029e069bee0d333223b7b3f4a1e42612a3af65c079c756b15eecce5f3369d33c7ce1',
        qi: '88911352f605c0254a3464d8333520eefdd06e5a985c1f88873714dfbb0764e9fa6b8e95e5e24369d6af22fb849a8c491d64f26e2fb566437b2de514838ca50b',
    },
    idPrefix: 'dsx:',
    excludedTypes: ['58'],
});
