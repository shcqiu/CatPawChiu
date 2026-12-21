import req from './req.js';
import CryptoJS from 'crypto-js';
import { join } from 'path';
import fs from 'fs';
import { PassThrough } from 'stream';

async function testSupport(url, headers, direct) {
    const resp = await req
        .get(url, {
            responseType: 'stream',
            ...(direct ? {proxy: false} : {}),
            headers: Object.assign(
                {
                    Range: 'bytes=0-0',
                },
                headers,
            ),
        })
        .catch((err) => {
            console.error(err);
            return err.response || { status: 500, data: {} };
        });
    if (resp && resp.status === 206) {
        const isAccept = resp.headers['accept-ranges'] === 'bytes';
        const contentRange = resp.headers['content-range'];
        const contentLength = parseInt(resp.headers['content-length']);
        const isSupport = isAccept || !!contentRange || contentLength === 1;
        const length = contentRange ? parseInt(contentRange.split('/')[1]) : contentLength;
        delete resp.headers['content-range'];
        delete resp.headers['content-length'];
        if (length) resp.headers['content-length'] = length.toString();
        return [isSupport, resp.headers];
    } else {
        return [false, null];
    }
}

/**
 * URL 预检头缓存。原来是裸对象、永不清理，长跑时每换一条线路就多一条，只涨不跌。
 * 这里加个上限（默认 256 条，可用 CATPAW_URLHEAD_CACHE_MAX 调整），超了按插入顺序淘汰最早的一条。
 */
const urlHeadCache = new Map();
const URL_HEAD_CACHE_MAX = Math.max(8, Number(process.env['CATPAW_URLHEAD_CACHE_MAX']) || 256);

function urlHeadSet(key, value) {
    if (urlHeadCache.has(key)) urlHeadCache.delete(key);
    urlHeadCache.set(key, value);
    while (urlHeadCache.size > URL_HEAD_CACHE_MAX) {
        urlHeadCache.delete(urlHeadCache.keys().next().value);
    }
}

function urlHeadGet(key) {
    if (!urlHeadCache.has(key)) return undefined;
    const value = urlHeadCache.get(key);
    urlHeadCache.delete(key);
    urlHeadCache.set(key, value);
    return value;
}
let currentUrlKey = '';
const cacheRoot = (process.env['NODE_PATH'] || '.') + '/vod_cache';
const maxCache = 1024 * 1024 * 100;

async function deleteFolder(filePath) {
    try {
        if (fs.existsSync(filePath)) {
            const files = await fs.promises.readdir(filePath);
            await Promise.all(files.map(async (file) => {
                const nextFilePath = `${filePath}/${file}`;
                const stats = await fs.promises.stat(nextFilePath);
                if (stats.isDirectory()) {
                    await deleteFolder(nextFilePath);
                } else {
                    await fs.promises.unlink(nextFilePath);
                }
            }));
            await fs.promises.rmdir(filePath);
        }
    } catch (error) {
        console.error('Error deleting folder:', error);
    }
}
// 启动清缓存是异步的：记下句柄，第一次用到缓存目录前 await，避免边删边写
const cacheReady = deleteFolder(cacheRoot);

function delAllCache(keepKey) {
    try {
        fs.readdir(cacheRoot, (_, files) => {
            if (files)
                for (const file of files) {
                    if (file === keepKey) continue;
                    const dir = join(cacheRoot, file);
                    fs.stat(dir, (_, stats) => {
                        if (stats && stats.isDirectory()) {
                            fs.readdir(dir, (_, subFiles) => {
                                if (subFiles)
                                    for (const subFile of subFiles) {
                                        if (!subFile.endsWith('.p')) {
                                            fs.rm(join(dir, subFile), { recursive: true }, () => {});
                                        }
                                    }
                            });
                        }
                    });
                }
        });
    } catch (error) {
        console.error(error);
    }
}

/** 把响应流读进内存 Buffer（axios 的 timeout 只管响应头，body 读取要自己兜超时） */
function streamToBuffer(dataStream, timeout) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        const timer = setTimeout(() => reject(new Error('[chunk-mem] 分片读超时')), timeout);
        dataStream.on('data', (c) => { chunks.push(c); size += c.length; });
        dataStream.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks, size)); });
        dataStream.on('error', (e) => { clearTimeout(timer); reject(e); });
    });
}

/**
 * 内存分段代理（对齐免扫4K）：分片直接读进内存 Buffer，不走磁盘 .dl/.p 中转。
 *
 * 背景（2026-12-22 实测）：同一账号/文件/CDN 节点，磁盘版 chunkStream 只有 1~3MB/s，
 * 而纯内存并发下载能到 20~35MB/s。瓶颈是磁盘版每片要 write .dl → rename .p →
 * open/read/close/unlink，96 并发时几百次文件操作把吞吐拖垮。这才是「夸克无限从
 * 30M 掉到 10M」的真凶，与是否加免扫无关。
 *
 * 通过 option.memory 开启；其他网盘不传该开关，行为完全不变。
 */
async function chunkStreamMemory(inReq, outResp, url, urlKey, headers, option) {
    urlKey = urlKey || CryptoJS.enc.Hex.stringify(CryptoJS.MD5(url)).toString();
    let currentUrl = url;
    let currentHeaders = headers;
    const refreshUrl = typeof option?.refreshUrl === 'function' ? option.refreshUrl : null;
    const doRefresh = async () => {
        const next = await refreshUrl();
        if (!next) return false;
        let changed = false;
        if (typeof next === 'string') {
            if (next !== currentUrl) { currentUrl = next; changed = true; }
        } else {
            if (next.url && next.url !== currentUrl) { currentUrl = next.url; changed = true; }
            if (next.headers) { currentHeaders = next.headers; changed = true; }
        }
        return changed;
    };
    const direct = option?.proxy === false;

    // 预检：复用 urlHeadCache，逻辑与磁盘版一致
    if (!urlHeadCache.has(urlKey)) {
        let [isSupport, urlHeader] = await testSupport(currentUrl, currentHeaders, direct);
        if (!isSupport && refreshUrl) {
            try {
                if (await doRefresh()) [isSupport, urlHeader] = await testSupport(currentUrl, currentHeaders, direct);
            } catch (e) { console.error('[chunk-mem] refresh 预检失败:', e?.message || e); }
        }
        if (!isSupport || !urlHeader?.['content-length']) {
            outResp.redirect(currentUrl);
            return;
        }
        urlHeadSet(urlKey, urlHeader);
    }
    const contentLength = parseInt(urlHeadGet(urlKey)['content-length']);
    let byteStart = 0;
    let byteEnd = contentLength - 1;
    const streamHeader = {};
    if (inReq.headers.range) {
        const ranges = inReq.headers.range.trim().split(/=|-/);
        if (ranges.length > 2 && ranges[2]) byteEnd = parseInt(ranges[2]);
        byteStart = parseInt(ranges[1]);
        Object.assign(streamHeader, urlHeadGet(urlKey));
        streamHeader['content-length'] = (byteEnd - byteStart + 1).toString();
        streamHeader['content-range'] = `bytes ${byteStart}-${byteEnd}/${contentLength}`;
        outResp.code(206);
    } else {
        Object.assign(streamHeader, urlHeadGet(urlKey));
        outResp.code(200);
    }

    option = Object.assign({ chunkSize: 512 * 1024, poolSize: 10, timeout: 10000 }, option || {});
    const chunkSize = Math.max(64 * 1024, Number(option.chunkSize) || 512 * 1024);
    const poolSize = Math.min(128, Math.max(1, Number(option.poolSize) || 10));
    const timeout = Math.max(5000, Number(option.timeout) || 10000);
    const startupChunkSize = Math.min(chunkSize, Math.max(64 * 1024, Number(option.startupChunkSize) || Number(option.initialChunkSize) || 0)) || chunkSize;
    const startupBytes = Math.max(0, Number(option.startupBytes) || 0);
    const startupPool = Math.min(poolSize, Math.max(1, Number(option.startupPoolSize) || poolSize));
    const rampUp = startupBytes > 0 && startupChunkSize < chunkSize;
    const rampEnd = rampUp ? Math.min(contentLength, Math.ceil(startupBytes / startupChunkSize) * startupChunkSize) : 0;
    const sliceOf = (bytePos) => {
        if (rampUp && bytePos < rampEnd) {
            const idx = Math.floor(bytePos / startupChunkSize);
            return [idx * startupChunkSize, Math.min(rampEnd, (idx + 1) * startupChunkSize) - 1];
        }
        const base = rampUp ? rampEnd : 0;
        const idx = Math.floor((bytePos - base) / chunkSize);
        const start = base + idx * chunkSize;
        return [start, Math.min(contentLength - 1, start + chunkSize - 1)];
    };
    const sliceKey = ([s]) => s;
    const normalStart = rampUp ? Math.max(rampEnd, Math.floor(byteStart / chunkSize) * chunkSize) : Math.floor(byteStart / chunkSize) * chunkSize;
    let rampDownPos = rampUp && byteStart < rampEnd ? Math.floor(byteStart / startupChunkSize) * startupChunkSize : -1;
    let downPos = normalStart;
    let readPos = rampUp && byteStart < rampEnd ? Math.floor(byteStart / startupChunkSize) * startupChunkSize : Math.floor(byteStart / chunkSize) * chunkSize;
    let stop = false;
    let running = 0;
    let inflightBytes = 0;
    // 内存窗口：已下载未消费的字节到这个量就暂停派新片，防止整片文件把内存吃满
    const maxBufferBytes = Math.max(16 * 1024 * 1024, Number(option.maxBufferBytes) || 96 * 1024 * 1024);
    const MAX_RETRY = Number(option.retries) > 0 ? Math.min(64, Math.floor(Number(option.retries))) : 3;
    const blocks = new Map();
    const dlFail = {};
    const giveUp = new Set();

    const nextSlice = () => {
        if (rampUp && rampDownPos >= 0 && rampDownPos < rampEnd) {
            const s = [rampDownPos, Math.min(rampEnd, rampDownPos + startupChunkSize) - 1];
            rampDownPos += startupChunkSize;
            return s;
        }
        if (downPos >= contentLength) return null;
        const s = [downPos, Math.min(contentLength - 1, downPos + chunkSize - 1)];
        downPos += chunkSize;
        return s;
    };
    const curPool = () => (rampUp && readPos < rampEnd ? startupPool : poolSize);
    const hasWork = () => downPos < contentLength || (rampUp && rampDownPos >= 0 && rampDownPos < rampEnd);

    // 下载 worker：分片直接进内存 Map
    for (let i = 0; i < poolSize; i++) {
        new Promise((resolve) => {
            (async function doDLTask(spSlice) {
                if (stop) { resolve(); return; }
                if (spSlice === undefined && running >= curPool()) { setTimeout(doDLTask, 10); return; }
                if (spSlice === undefined && !hasWork()) { resolve(); return; }
                if (spSlice === undefined && inflightBytes >= maxBufferBytes) { setTimeout(doDLTask, 10); return; }
                const slice = spSlice || nextSlice();
                if (!slice) { setTimeout(doDLTask, 10); return; }
                const start = slice[0];
                const end = slice[1];
                const key = sliceKey(slice);
                const isNew = spSlice === undefined;
                if (isNew) running++;
                try {
                    if (!blocks.has(key)) {
                        const resp = await req.get(currentUrl, {
                            responseType: 'stream',
                            timeout,
                            ...(direct ? { proxy: false } : {}),
                            headers: Object.assign({ Range: `bytes=${start}-${end}` }, currentHeaders),
                        });
                        const buf = await streamToBuffer(resp.data, timeout);
                        blocks.set(key, buf);
                        inflightBytes += buf.length;
                    }
                    dlFail[key] = 0;
                    setTimeout(doDLTask, 3);
                } catch (error) {
                    const status = error?.response?.status || error?.statusCode;
                    if (refreshUrl && [401, 403, 412].includes(status)) {
                        try {
                            if (await doRefresh()) {
                                dlFail[key] = 0;
                                setTimeout(() => doDLTask(slice), 3);
                                return;
                            }
                        } catch (e) { console.error('[chunk-mem] refresh 失败:', e?.message || e); }
                    }
                    dlFail[key] = (dlFail[key] || 0) + 1;
                    if (dlFail[key] <= MAX_RETRY) setTimeout(() => doDLTask(slice), 15 * dlFail[key]);
                    else { console.error(`[chunk-mem] ${start}-${end} 连续失败 ${dlFail[key]} 次，放弃`); giveUp.add(key); }
                } finally {
                    if (isNew) running--;
                }
            })();
        });
    }

    // 读取侧：按 readPos 从内存 Map 取块，有序写出
    outResp.headers(streamHeader);
    const stream = new PassThrough();
    new Promise((resolve) => {
        (async function waitRead() {
            try {
                while (!stop) {
                    if (readPos > byteEnd || readPos >= contentLength) { stream.end(); resolve(); return; }
                    const slice = sliceOf(readPos);
                    const key = sliceKey(slice);
                    const buf = blocks.get(key);
                    if (!buf) {
                        if (giveUp.has(key)) { stream.end(); resolve(); return; }
                        await new Promise((r) => setTimeout(r, 3));
                        continue;
                    }
                    blocks.delete(key);
                    inflightBytes -= buf.length;
                    const chunkByteStart = slice[0];
                    const chunkByteEnd = slice[1];
                    const readFileStart = Math.max(byteStart, chunkByteStart) - chunkByteStart;
                    const readFileEnd = Math.min(byteEnd, chunkByteEnd);
                    const readLen = readFileEnd - chunkByteStart - readFileStart + 1;
                    if (readLen <= 0) { readPos = chunkByteEnd + 1; continue; }
                    const out = buf.subarray(readFileStart, readFileStart + readLen);
                    if (!stream.write(out)) await new Promise((r) => stream.once('drain', r));
                    readPos = readFileEnd + 1;
                }
                stream.end();
                resolve();
            } catch (e) {
                console.error('[chunk-mem] waitRead 异常:', e?.message || e);
                stream.end();
                resolve();
            }
        })();
    });
    stream.on('close', () => { stop = true; });
    return stream;
}

async function chunkStream(inReq, outResp, url, urlKey, headers, option) {
    // 内存分段模式：夸克专用，绕开磁盘 IO（实测 30M vs 磁盘版 3M）
    if (option?.memory) return chunkStreamMemory(inReq, outResp, url, urlKey, headers, option);
    urlKey = urlKey || CryptoJS.enc.Hex.stringify(CryptoJS.MD5(url)).toString();
    // 直链过期（401/403/412）时可传 option.refreshUrl 重新取链；不传就是老行为
    let currentUrl = url;
    // 夸克账号直链与 __puus Cookie 绑定：换链时必须连 headers 一起换，否则新链配旧 Cookie 依旧 412。
    // 这里保留一份可变的 currentHeaders， refresh 后 testSupport 和分片下载都用它。
    let currentHeaders = headers;
    const refreshUrl = typeof option?.refreshUrl === 'function' ? option.refreshUrl : null;
    // 兼容两种返回：旧的「URL 字符串」、新的「{url, headers}」。其他网盘返回字符串时行为完全不变。
    const doRefresh = async () => {
        const next = await refreshUrl();
        if (!next) return false;
        let changed = false;
        if (typeof next === 'string') {
            if (next !== currentUrl) {
                currentUrl = next;
                changed = true;
            }
        } else {
            if (next.url && next.url !== currentUrl) {
                currentUrl = next.url;
                changed = true;
            }
            if (next.headers) {
                currentHeaders = next.headers;
                changed = true;
            }
        }
        return changed;
    };
    // 等启动清理结束再动缓存目录
    await cacheReady;
    if (currentUrlKey !== urlKey) {
        delAllCache(urlKey);
        currentUrlKey = urlKey;
    }
    const direct = option?.proxy === false;
    if (!urlHeadCache.has(urlKey)) {
        let [isSupport, urlHeader] = await testSupport(currentUrl, currentHeaders, direct);
        // 预检就拿到 401/403/412（直链已过期）：先换一次链再试
        if (!isSupport && refreshUrl) {
            try {
                if (await doRefresh()) {
                    [isSupport, urlHeader] = await testSupport(currentUrl, currentHeaders, direct);
                }
            } catch (e) {
                console.error('[chunk] refreshUrl 预检失败:', e?.message || e);
            }
        }
        if (!isSupport || !urlHeader?.['content-length']) {
            outResp.redirect(currentUrl);
            return;
        }
        urlHeadSet(urlKey, urlHeader);
    }
    let exist = true;
    await fs.promises.access(join(cacheRoot, urlKey)).catch((_) => (exist = false));
    if (!exist) {
        await fs.promises.mkdir(join(cacheRoot, urlKey), { recursive: true });
    }
    const contentLength = parseInt(urlHeadGet(urlKey)['content-length']);
    let byteStart = 0;
    let byteEnd = contentLength - 1;
    const streamHeader = {};
    if (inReq.headers.range) {
        // console.log(inReq.id, inReq.headers.range);
        const ranges = inReq.headers.range.trim().split(/=|-/);
        if (ranges.length > 2 && ranges[2]) {
            byteEnd = parseInt(ranges[2]);
        }
        byteStart = parseInt(ranges[1]);
        Object.assign(streamHeader, urlHeadGet(urlKey));
        streamHeader['content-length'] = (byteEnd - byteStart + 1).toString();
        streamHeader['content-range'] = `bytes ${byteStart}-${byteEnd}/${contentLength}`;
        outResp.code(206);
    } else {
        Object.assign(streamHeader, urlHeadGet(urlKey));
        outResp.code(200);
    }
    option = Object.assign(
        { chunkSize: 1024 * 512, poolSize: 10, timeout: 1000 * 10 },
        option || {},
    );
    const chunkSize = Math.max(64 * 1024, Number(option.chunkSize) || 512 * 1024);
    // 原来硬卡 32：夸克账号直链实测 pool=96 能到 ~9MB/s、pool=32 只有 ~6MB/s，
    // 免扫游客直链靠并发线性叠加，32 并发才 2.9MB/s。放开上限到 128，由各网盘自行决定并发。
    const poolSize = Math.min(128, Math.max(1, Number(option.poolSize) || 10));
    const timeout = Math.max(5000, Number(option.timeout) || 10000);

    // ── 预热（对齐上游源 Wm 的 startup* 参数）──────────────────────────
    // 起播阶段用小分片 + 小并发快速把首帧喂出去，累计发出 startupBytes 之后
    // 再升到正常分片/并发。没传 startup* 就是老行为（全片统一 chunkSize）。
    const startupChunkSize = Math.min(
        chunkSize,
        Math.max(64 * 1024, Number(option.startupChunkSize) || Number(option.initialChunkSize) || 0),
    ) || chunkSize;
    const startupBytes = Math.max(0, Number(option.startupBytes) || 0);
    const startupPool = Math.min(poolSize, Math.max(1, Number(option.startupPoolSize) || poolSize));
    // rampUp = 起播分片和正常分片不一样，才需要切换边界
    const rampUp = startupBytes > 0 && startupChunkSize < chunkSize;
    // 预热覆盖到哪个字节：startupBytes 按「已读取字节」算，取整到 startupChunkSize
    const rampEnd = rampUp ? Math.min(contentLength, Math.ceil(startupBytes / startupChunkSize) * startupChunkSize) : 0;

    /** 字节位置 → 所属分片的 [start, end]；预热区内按小片切，区外按正常片切 */
    const sliceOf = (bytePos) => {
        if (rampUp && bytePos < rampEnd) {
            const idx = Math.floor(bytePos / startupChunkSize);
            return [idx * startupChunkSize, Math.min(rampEnd, (idx + 1) * startupChunkSize) - 1];
        }
        const base = rampUp ? rampEnd : 0;
        const idx = Math.floor((bytePos - base) / chunkSize);
        const start = base + idx * chunkSize;
        return [start, Math.min(contentLength - 1, start + chunkSize - 1)];
    };
    const sliceKey = ([s]) => s;

    // 分片游标：两个区各自一个，预热区先跑完再进正常区。
    // byteStart 可能落在预热区之后（客户端 seek），这时正常区游标必须从 byteStart 所在片起算，
    // 否则会把 0 号片重复下一遍，读取侧永远等不到自己要的那片。
    const normalStart = rampUp ? Math.max(rampEnd, Math.floor(byteStart / chunkSize) * chunkSize) : Math.floor(byteStart / chunkSize) * chunkSize;
    let rampDownPos = rampUp && byteStart < rampEnd ? Math.floor(byteStart / startupChunkSize) * startupChunkSize : -1;
    let downPos = normalStart;
    let readPos = rampUp && byteStart < rampEnd ? Math.floor(byteStart / startupChunkSize) * startupChunkSize : Math.floor(byteStart / chunkSize) * chunkSize;
    let stop = false;
    const dlFiles = {};
    const dlFail = {};
    // 已判定彻底失败的分片（重试用尽），读取端遇到它就立刻收流，不再干等 30s
    const giveUp = {};
    const MAX_RETRY = Number(option?.retries) > 0 ? Math.min(64, Math.floor(Number(option.retries))) : 3;
    // 当前正在下载的分片数，用于动态收缩并发（预热区只放 startupPool 个下载位）
    let running = 0;

    const nextSlice = () => {
        if (rampUp && rampDownPos >= 0 && rampDownPos < rampEnd) {
            const s = [rampDownPos, Math.min(rampEnd, rampDownPos + startupChunkSize) - 1];
            rampDownPos += startupChunkSize;
            return s;
        }
        if (downPos >= contentLength) return null;
        const s = [downPos, Math.min(contentLength - 1, downPos + chunkSize - 1)];
        downPos += chunkSize;
        return s;
    };
    const curPool = () => (rampUp && readPos < rampEnd ? startupPool : poolSize);
    // 是否还有活要干：正常区游标没到底，或者预热区没跑完
    const hasWork = () => downPos < contentLength || (rampUp && rampDownPos >= 0 && rampDownPos < rampEnd);

    for (let i = 0; i < poolSize; i++) {
        new Promise((resolve) => {
            (async function doDLTask(spSlice) {
                if (stop) {
                    resolve();
                    return;
                }
                // 预热阶段只允许 startupPool 个下载位，其余 worker 空转等
                if (spSlice === undefined && running >= curPool()) {
                    setTimeout(doDLTask, 20);
                    return;
                }
                // 全部下完了才退出；不能拿 downPos 判，否则预热区会被提前判死
                if (spSlice === undefined && !hasWork()) {
                    resolve();
                    return;
                }
                if (spSlice === undefined && downPos - readPos >= maxCache) {
                    setTimeout(doDLTask, 20);
                    return;
                }
                const slice = spSlice || nextSlice();
                if (!slice) {
                    setTimeout(doDLTask, 20);
                    return;
                }
                const start = slice[0];
                const end = slice[1];
                const taskId = `${inReq.id}-${sliceKey(slice)}`;
                const isNew = spSlice === undefined;
                if (isNew) running++;
                try {
                    const dlFile = join(cacheRoot, urlKey, `${taskId}.p`);
                    let exist = true;
                    await fs.promises.access(dlFile).catch((_) => (exist = false));
                    if (!exist) {
                        const dlResp = await req.get(currentUrl, {
                            responseType: 'stream',
                            timeout: timeout,
                            ...(direct ? {proxy: false} : {}),
                            headers: Object.assign(
                                {
                                    Range: `bytes=${start}-${end}`,
                                },
                                currentHeaders,
                            ),
                        });
                        const dlCache = join(cacheRoot, urlKey, `${taskId}.dl`);
                        const writer = fs.createWriteStream(dlCache);
                        const readTimeout = setTimeout(() => {
                            writer.destroy(new Error(`${taskId} read timeout`));
                        }, timeout);
                        const downloaded = new Promise((resolve) => {
                            writer.on('finish', async () => {
                                if (stop) {
                                    await fs.promises.rm(dlCache).catch((e) => console.error(e));
                                } else {
                                    await fs.promises.rename(dlCache, dlFile).catch((e) => console.error(e));
                                    dlFiles[taskId] = dlFile;
                                }
                                resolve(true);
                            });
                            writer.on('error', async (e) => {
                                console.error(e);
                                await fs.promises.rm(dlCache).catch((e1) => console.error(e1));
                                resolve(false);
                            });
                        });
                        dlResp.data.pipe(writer);
                        const result = await downloaded;
                        clearTimeout(readTimeout);
                        if (!result) {
                            // 重试上限：直链已死时不能无限重排，否则播放端永远黑屏不报错
                            dlFail[taskId] = (dlFail[taskId] || 0) + 1;
                            if (dlFail[taskId] <= MAX_RETRY) {
                                setTimeout(() => {
                                    doDLTask(slice);
                                }, 15 * dlFail[taskId]);
                            } else {
                                console.error(`${taskId} 连续下载失败 ${dlFail[taskId]} 次，放弃该分片`);
                                giveUp[taskId] = true;
                            }
                            return;
                        }
                        dlFail[taskId] = 0;
                    }
                    setTimeout(doDLTask, 5);
                } catch (error) {
                    // 直链过期：换一次链再重排这个分片，别把失败次数直接耗光
                    const status = error?.response?.status || error?.statusCode;
                    if (refreshUrl && [401, 403, 412].includes(status)) {
                        try {
                            if (await doRefresh()) {
                                dlFail[taskId] = 0;
                                setTimeout(() => {
                                    doDLTask(slice);
                                }, 5);
                                return;
                            }
                        } catch (e) {
                            console.error('[chunk] refreshUrl 失败:', e?.message || e);
                        }
                    }
                    console.error(error);
                    dlFail[taskId] = (dlFail[taskId] || 0) + 1;
                    if (dlFail[taskId] <= MAX_RETRY) {
                        setTimeout(() => {
                            doDLTask(slice);
                        }, 15 * dlFail[taskId]);
                    } else {
                        console.error(`${taskId} 连续下载异常 ${dlFail[taskId]} 次，放弃该分片`);
                        giveUp[taskId] = true;
                    }
                } finally {
                    if (isNew) running--;
                }
            })();
        });
    }

    outResp.headers(streamHeader);
    const stream = new PassThrough();
    new Promise((resolve) => {
        let writeMore = true;
        // 读取侧连续等不到分片的上限：超过就结束流，避免客户端无限挂起
        let waitTicks = 0;
        (async function waitReadFile() {
            try {
                // 有限 Range 请求读满 byteEnd 后必须立刻收流：否则会继续等后面的分片，
                // 客户端收不到 EOF 一直挂到 15s 兜底超时（播放器按 Range 分段取数据时表现为卡顿/低速）
                if (readPos > byteEnd || readPos >= contentLength || stop) {
                    stream.end();
                    resolve();
                    return;
                }
                if (!writeMore) {
                    setTimeout(waitReadFile, 5);
                    return;
                }
                const slice = sliceOf(readPos);
                const taskId = `${inReq.id}-${sliceKey(slice)}`;
                if (!dlFiles[taskId]) {
                    // 这片已经重试用尽被判死，立刻收流——不能继续等下去
                    if (giveUp[taskId]) {
                        console.error(`${taskId} 已放弃，提前结束本次播放`);
                        stream.end();
                        resolve();
                        return;
                    }
                    waitTicks++;
                    // 5ms × 3000 ≈ 15s 还等不到，兜底收尾
                    if (waitTicks > 3000) {
                        console.error(`${taskId} 等待超时，结束本次播放`);
                        stream.end();
                        resolve();
                        return;
                    }
                    setTimeout(waitReadFile, 5);
                    return;
                }
                waitTicks = 0;
                const chunkByteStart = slice[0];
                const chunkByteEnd = slice[1];
                const readFileStart = Math.max(byteStart, chunkByteStart) - chunkByteStart;
                const readFileEnd = Math.min(byteEnd, chunkByteEnd);
                const readLen = readFileEnd - chunkByteStart - readFileStart + 1;
                if (readLen <= 0) {
                    // 请求的 range 落在分片之外（客户端 seek 到片尾），跳过
                    const skipFile = dlFiles[taskId];
                    delete dlFiles[taskId];
                    if (skipFile) await fs.promises.rm(skipFile, {force: true}).catch(() => {});
                    readPos = chunkByteEnd + 1;
                    setTimeout(waitReadFile, 5);
                    return;
                }
                const dlFile = dlFiles[taskId];
                delete dlFiles[taskId];
                const fd = await fs.promises.open(dlFile, 'r');
                const buffer = Buffer.alloc(readLen);
                await fd.read(buffer, 0, readLen, readFileStart);
                await fd.close().catch((e) => console.error(e));
                await fs.promises.rm(dlFile).catch((e) => console.error(e));
                writeMore = stream.write(buffer);
                if (!writeMore) {
                    stream.once('drain', () => {
                        writeMore = true;
                    });
                }
                // 按实际读到的末尾推进，不能直接跳到分片尾——客户端 range 可能比片尾更早结束
                readPos = readFileEnd + 1;
                setTimeout(waitReadFile, 5);
            } catch (error) {
                console.error(error);
                setTimeout(waitReadFile, 5);
            }
        })();
    });
    stream.on('close', async () => {
        Object.keys(dlFiles).forEach((reqKey) => {
            if (reqKey.startsWith(inReq.id)) {
                fs.rm(dlFiles[reqKey], { recursive: true }, () => {});
                delete dlFiles[reqKey];
            }
        });
        stop = true;
    });
    return stream;
}

export default chunkStream;