// 直接调用站源 handler，实测上游可用性（不启动完整服务）
const target = process.argv[2] || 'dashixiong';
const action = process.argv[3] || 'home';
const body = process.argv[4] ? JSON.parse(process.argv[4]) : {};

// 站源运行在完整服务里时，index.js 会挂上这些全局；单文件实测需要补桩
globalThis.getPanName = (k) => String(k || '');
globalThis.getPanEnabled = () => true;

const mod = await import(`../src/spider/video/${target}.js`);
const spider = mod.default;

const handlers = new Map();
const mock = {
    post: (p, h) => handlers.set('POST ' + String(p).replace(/^\//, ''), h),
    get: (p, h) => handlers.set('GET ' + String(p).replace(/^\//, ''), h),
    put: (p, h) => handlers.set('PUT ' + String(p).replace(/^\//, ''), h),
    delete: (p, h) => handlers.set('DELETE ' + String(p).replace(/^\//, ''), h),
    register: () => {},
    log: console,
};
await spider.api(mock);
const h = handlers.get('POST ' + action) || handlers.get('GET ' + action);
if (!h) {
    console.log('无此 action:', action, [...handlers.keys()]);
    process.exit(1);
}
const req = {
    body,
    query: {},
    server: {
        db: {
            getObjectDefault: async () => ({}),
            push: async () => {},
            delete: async () => {},
        },
        config: {},
    },
    log: console,
};
const t0 = Date.now();
try {
    const out = await h(req, {});
    console.log(`[${target}/${action}] ${Date.now() - t0}ms`);
    console.log(JSON.stringify(out).slice(0, 1200));
} catch (e) {
    console.log(`[${target}/${action}] FAIL ${Date.now() - t0}ms:`, e?.stack || e?.message || e);
}
