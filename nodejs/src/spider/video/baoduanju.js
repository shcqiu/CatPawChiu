/**
 * 短剧|好看（baoduanju）— 从上游包移植，2026-12-05 实测上游有效
 *
 * 走百度好看短视频 App 的官方 API（sv.baidu.com），无签名、无登录：
 *   POST /haokan/ui-feed/playletShelfFeed             首页分类
 *   POST /haokan/ui-feed/playletTagsFeed              分类列表
 *   POST /haokan/ui-video/playlet/rec/detail          剧集详情（vid_list）
 *   POST /appui/api  body: "video/relate=..."         播放地址（clarityUrl）
 *   POST /haokan/ui-interact/playlet/search/sugs      搜索
 *
 * 注意：必须直连（proxy:false），走本机代理反而返回 502。
 */
import axios from 'axios';
import {TIMEOUT_NORMAL} from '../../util/timeouts.js';

const BASE = 'https://sv.baidu.com';
const UA = 'Mozilla/5.0 (Linux; Android 11; M2012K10C Build/RP1A.200720.011; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/87.0.4280.141 Mobile Safari/537.36 haokan/7.80.0.18 (Baidu; P1 11)/imoaiX_03_11_C01K2102M/1043677m/5ACDB023CFB9D64743B08E51953F7C76%7CVSAJ32AVA/1/7.80.0.18/780001/1/immersiveMode/modeV4PlusWhite/isFirstInstall/bbqMode/bbqModeV2/blackStyle/isPlaylet Talos/1.8.7';
const COOKIE = 'BAIDUCUID=giHCu0azv80G8SfQ0avU8gaaH8jfiv86ju2MugiR2i8-k3a35avAa1_mA';

const post = async (path, params) => {
    const body = params instanceof URLSearchParams
        ? params.toString()
        : new URLSearchParams(params || {}).toString();
    const resp = await axios.post(BASE + path, body, {
        headers: {
            'User-Agent': UA,
            'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8',
            Cookie: COOKIE,
            'Talos-Module-Version': '1.0.71.1',
            'Talos-Module-Name': 'shortDrama',
        },
        timeout: TIMEOUT_NORMAL,
        proxy: false,
        validateStatus: () => true,
    });
    return resp.data || {};
};

const num = (v, d = 1) => Math.max(1, Number.parseInt(v, 10) || d);
const text = (v) => String(v ?? '').trim();

/** 列表项 id 同时带剧集 id 与首集 vid，详情页可省一次查询 */
const card = (v) => ({
    vod_id: text(v?.playlet_id),
    vod_name: text(v?.playlet_title),
    vod_pic: text(v?.playlet_poster),
    vod_remarks: text(v?.episodes_num_text),
});

async function home() {
    const res = await post('/haokan/ui-feed/playletShelfFeed?osbranch=a0', {from: 'feed'}).catch(() => ({}));
    const classes = [];
    const values = [];
    for (const panel of res?.data?.playlet_shelf_filter_panel || []) {
        for (const tag of panel?.tag_list || []) {
            const id = String(tag?.tag_id ?? '');
            if (!id) continue;
            classes.push({type_id: id, type_name: text(tag.name) || id});
            values.push({n: text(tag.name) || id, v: id});
        }
    }
    const filters = {};
    if (values.length) {
        filters.all = [{key: 'class', name: '短剧分类', init: '', value: [{n: '全部', v: ''}, ...values]}];
    }
    const list = (res?.data?.playlet_shelf_list || res?.data?.playlet_list || []).map(card).filter((v) => v.vod_id);
    return {class: classes, filters, list};
}

async function category(inReq) {
    const body = inReq.body || {};
    const page = num(body.page);
    const f = body.filters || {};
    const tag = text(f.class || f.cateId || body.id || body.tid || classesFallback());
    const res = await post('/haokan/ui-feed/playletTagsFeed?osbranch=a0', {
        tag_id: tag,
        rn: '9',
        pn: String(page),
    }).catch(() => ({}));
    const list = (res?.data?.list || []).map(card).filter((v) => v.vod_id);
    return {page, pagecount: list.length < 9 ? page : page + 1, limit: 9, total: 0, list};
}

function classesFallback() { return '3'; }

async function detail(inReq) {
    const raw = inReq.body?.id;
    const ids = Array.isArray(raw) ? raw : [raw];
    const list = [];
    for (const item of ids) {
        const parts = text(item).split('|||');
        const id = parts[0];
        if (!id) continue;
        let vid = parts[1] || '';
        if (!vid) {
            const q = await post('/appui/api?osbranch=a0', {
                'video/commonlist': `enable_enter_playlet=0&seek_time=0&hotspot=0&auto_show_hot_point_panel=0&type=playlet&commonlist_id=${Date.now()}&scene=&vid=&enable_atlas=0&mark_pn=&uk=&ctime=0&from=playlet_new&id=${id}&rn=10&pn=1&direction=3`,
            }).catch(() => ({}));
            vid = text(q?.['video/commonlist']?.data?.results?.[0]?.content?.vid);
        }
        const params = {vid, playlet_id: id};
        const res = await post('/haokan/ui-video/playlet/rec/detail?osbranch=a0', params).catch(() => ({}));
        const d = res?.data || {};
        const eps = (d.vid_list || []).map((v, i) => {
            const payload = Buffer.from(JSON.stringify({v: text(v), id})).toString('base64');
            return `第${i + 1}集$${payload}`;
        });
        list.push({
            vod_id: id,
            vod_name: text(d.playlet_title) || id,
            vod_pic: text(d.playlet_poster),
            vod_content: text(d.description),
            vod_remarks: text(d.episodes_num_text) || (eps.length ? `共${eps.length}集` : ''),
            vod_play_from: eps.length ? '好看' : '',
            vod_play_url: eps.join('#'),
        });
    }
    return {list};
}

async function play(inReq) {
    const raw = text(inReq.body?.id);
    if (!raw) return {parse: 0, url: ''};
    let o;
    try {
        o = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
    } catch (_) {
        return {parse: 0, url: raw};
    }
    const vid = text(o.v);
    const id = text(o.id);
    if (!vid || !id) return {parse: 0, url: ''};
    const form = new URLSearchParams();
    form.set('video/relate', `method=post&vid=${vid}&immersive_mode=v4_5&tplname=feed_small_video&tag=playlet_talos&tab=detail&external_from=&is_dp_video=0&immersive_square_type=3&video_set_id=${id}&play_screen_type=1&play_volume_type=2&play_external_device_type=1`);
    const res = await post('/appui/api?osbranch=a0', form).catch(() => ({}));
    const urls = res?.['video/relate']?.data?.cur_video?.clarityUrl || [];
    const pick = urls.find((x) => String(x.key) === '1080p')
        || urls.find((x) => String(x.key) === 'sc')
        || urls.find((x) => String(x.key) === 'hd')
        || urls[0];
    const url = text(pick?.url);
    if (!url) return {parse: 0, url: '', error: '没有可用播放地址'};
    return {parse: 0, url, header: {'User-Agent': UA}};
}

async function search(inReq) {
    const wd = text(inReq.body?.wd || inReq.body?.keyword);
    if (!wd) return {list: []};
    const res = await post('/haokan/ui-interact/playlet/search/sugs?osbranch=a0', {search_word: wd}).catch(() => ({}));
    const arr = Array.isArray(res?.data) ? res.data : [];
    const list = arr.map((v) => ({
        vod_id: text(v?.id),
        vod_name: text(v?.title),
        vod_pic: text(v?.cover_url),
        vod_remarks: text(v?.tag),
    })).filter((v) => v.vod_id && v.vod_name);
    return {page: 1, list};
}

export default {
    meta: {key: 'baoduanju', name: '短剧|好看', type: 3},
    api: async (fastify) => {
        fastify.post('/init', async () => ({}));
        fastify.post('/home', home);
        fastify.post('/category', category);
        fastify.post('/detail', detail);
        fastify.post('/play', play);
        fastify.post('/search', search);
    },
};
