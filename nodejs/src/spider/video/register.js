/**
 * 站源统一的 fastify 路由注册。
 *
 * mogg / wogg / dyxs2 三个源里，`api: async (fastify) => { fastify.post('/init', init) ... }`
 * 这一段是完全重复的（6 条 post 完全一样，后面各自多挂 proxy / test）。
 * 抽到这里后，各站点只保留自己的 meta 与处理函数；路由方法、路径、注册顺序都不变，
 * 没提供的处理函数不会注册。
 */
const ROUTES = [
    ['post', '/init', 'init'],
    ['post', '/home', 'home'],
    ['post', '/category', 'category'],
    ['post', '/detail', 'detail'],
    ['post', '/play', 'play'],
    ['post', '/search', 'search'],
    ['get', '/proxy/:site/:what/:flag/:shareId/:fileId/:end', 'proxy'],
    ['get', '/test', 'test'],
];

export default function registerSpiderRoutes(fastify, handlers) {
    for (const [method, route, name] of ROUTES) {
        const handler = handlers[name];
        if (typeof handler === 'function') fastify[method](route, handler);
    }
}
