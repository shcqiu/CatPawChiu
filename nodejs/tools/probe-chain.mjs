// 端到端：home -> category -> detail -> play，验证 AppV7 源整链路
globalThis.getPanName = (k) => String(k || '');
globalThis.getPanEnabled = () => true;

const target = process.argv[2] || 'fenzhu';
const catId = process.argv[3] || '20';

const spider = (await import(`../src/spider/video/${target}.js`)).default;
const handlers = new Map();
const mock = {
    post: (p, h) => handlers.set('POST ' + String(p).replace(/^\//, ''), h),
    get: (p, h) => handlers.set('GET ' + String(p).replace(/^\//, ''), h),
    register: () => {}, log: console,
};
await spider.api(mock);
const req = {body: {}, query: {}, server: {db: {getObjectDefault: async () => ({}), push: async () => {}, delete: async () => {}}, config: {}}, log: console};
const call = async (name, body = {}) => {
    const h = handlers.get('POST ' + name);
    const r = { ...req, body };
    const t0 = Date.now();
    const out = await h(r, {});
    console.log(`  ${name} ${Date.now() - t0}ms`);
    return out;
};

console.log(`== ${target} ==`);
const home = await call('home');
console.log('  分类数', home.class?.length);

const cat = await call('category', {id: catId, page: 1});
console.log('  列表数', cat.list?.length, '首条', cat.list?.[0]?.vod_name);

const vid = cat.list?.[0]?.vod_id;
const det = await call('detail', {id: vid});
const one = det.list?.[0];
console.log('  详情', one?.vod_name, '线路', (one?.vod_play_from || '').split('$$$').length);

// 取第一条线路的第一集
const froms = (one?.vod_play_from || '').split('$$$');
const urls = (one?.vod_play_url || '').split('$$$');
const ep = (urls[0] || '').split('#')[0] || '';
const [epName, epId] = ep.split('$');
console.log('  首集', epName);

if (epId) {
    const play = await call('play', {id: epId, flag: froms[0]});
    console.log('  播放', play?.url ? play.url.slice(0, 110) : JSON.stringify(play).slice(0, 160));
}
