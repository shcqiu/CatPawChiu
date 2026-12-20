import { createServer } from 'http';
import {getWebsiteBundle, getDanmuBundle} from "../esbuild-website.js";

console.time('启动耗时')
globalThis.catServerFactory = (handle) => {
    let port = 0;
    const server = createServer((req, res) => {
        handle(req, res);
    });
    server.on('listening', () => {
        console.timeEnd('启动耗时')
        port = server.address().port;
        console.log('Run on ' + port);
    });
    server.on('close', () => {
        console.log('Close on ' + port);
    });
    return server;
};

globalThis.catDartServerPort = () => {
    return 0;
};

globalThis.DB_NAME = process.env.DB || '陌上尘'

// 开发态把前端 bundle 注入到本模块作用域（产物只写 globalThis，用 Function 等价且无需 eval）
new Function(await getWebsiteBundle())();
new Function(await getDanmuBundle())();

import { start } from './index.js';

import * as config from './index.config.js';

start(config.default);
