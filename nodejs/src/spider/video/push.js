import {detail as _detail, play as _panPlay, proxy as _panProxy} from "../../util/pan.js";
import {isShareLink, detail as _gyDetail, play as _gyPlay, proxy as _gyProxy} from "../../util/guangyapan-share.js";

async function init(_inReq, _outResp) {
    return {};
}

async function support(_inReq, _outResp) {
    // const clip = inReq.body.clip;
    return 'true';
}

/** 光鸭分享链接先走分享解析，其余直链仍交给 pan.js（对齐上游包 LTn） */
async function detail(inReq, _outResp) {
    const ids = !Array.isArray(inReq.body.id) ? [inReq.body.id] : inReq.body.id;
    const videos = [];
    for (const id of ids) {
        let vod = {
            vod_id: id,
            vod_content: '',
            vod_name: id,
            vod_pic: 'https://pic.rmb.bdstatic.com/bjh/1d0b02d0f57f0a42201f92caba5107ed.jpeg',
        };
        if (isShareLink(id)) {
            const gy = await _gyDetail(id, inReq.server);
            if (gy && gy.from && gy.url) {
                vod.vod_play_from = gy.from;
                vod.vod_play_url = gy.url;
            }
            vod.vod_links = [id];
        } else {
            const vodFromUrl = await _detail(id, inReq);
            if (vodFromUrl) {
                vod.vod_play_from = vodFromUrl.froms;
                vod.vod_play_url = vodFromUrl.urls;
                if (Array.isArray(vodFromUrl.links) && vodFromUrl.links.length > 0) {
                    vod.vod_links = vodFromUrl.links;
                }
            }
        }
        videos.push(vod);
    }
    return {
        list: videos,
    };
}

/** 光鸭线路单独接管（上游包 MTn 的「光鸭」分支） */
async function play(inReq, outResp) {
    const flag = String(inReq.body?.flag || '');
    if (flag.startsWith('光鸭')) {
        return await _gyPlay(inReq, outResp);
    }
    return await _panPlay(inReq, outResp);
}

/** /proxy/:site/:what/:flag/:shareId/:fileId/:end —— 网盘代理透传 */
async function panProxy(inReq, outResp) {
    return await _panProxy(inReq, outResp);
}

async function test(inReq, outResp) {
    try {
        const printErr = function (json) {
            if (json.statusCode && json.statusCode == 500) {
                console.error(json);
            }
        };
        const prefix = inReq.server.prefix;
        const dataResult = {};
        let resp = await inReq.server.inject().post(`${prefix}/support`).payload({
            clip: 'https://xx.xx/1.m3u8',
        });
        dataResult.support = resp.json();
        printErr(resp.json());
        resp = await inReq.server.inject().post(`${prefix}/detail`).payload({
            id: 'https://xx.xx/1.m3u8',
        });
        dataResult.detail = resp.json();
        printErr(resp.json());
        resp = await inReq.server.inject().post(`${prefix}/play`).payload({
            flag: 'xx',
            id: 'https://xx.xx/1.m3u8',
        });
        dataResult.play = resp.json();
        printErr(resp.json());
        return dataResult;
    } catch (err) {
        console.error(err);
        outResp.code(500);
        return { err: err.message, tip: 'check debug console output' };
    }
}

export default {
    meta: {
        key: 'push',
        name: '推送 [工具]',
        type: 4,
    },
    api: async (fastify) => {
        fastify.post('/init', init);
        fastify.post('/support', support);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.get('/test', test);
        fastify.get('/proxy/:site/:what/:flag/:shareId/:fileId/:end', panProxy);
        fastify.get('/proxy/:mode/:key/:end', _gyProxy);
    },
};
