/**
 * 我的网盘 · 适配器公共件
 *
 * 每个适配器导出：
 *   meta    {key, name, root}      —— name 为品牌全称（如「夸克网盘」）
 *   ready(server)                  —— 是否已登录（没有凭证就别出现在分类里）
 *   list(server, parentId, page)   —— {items:[{id, name, dir, size, pickcode, path}], total}
 *   link(server, item)             —— {url, headers}
 */
import axios from 'axios';
import {TIMEOUT_LONG} from '../timeouts.js';

// 网盘都是国内直连服务，走本机代理容易超时/被改写；统一直连
export const client = axios.create({timeout: TIMEOUT_LONG, validateStatus: () => true, proxy: false});

export const VIDEO_EXT = [
    '.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.ts', '.m2ts', '.webm',
    '.rmvb', '.rm', '.iso', '.mpg', '.mpeg', '.m4v', '.3gp',
];

export const isVideo = (name) => VIDEO_EXT.some(ext => String(name || '').toLowerCase().endsWith(ext));

export const isSub = (name) => ['.srt', '.ass', '.ssa', '.vtt'].some(ext => String(name || '').toLowerCase().endsWith(ext));

export const fmtSize = (n) => {
    const v = Number(n || 0);
    if (!v) return '';
    if (v > 1024 ** 3) return (v / 1024 ** 3).toFixed(1) + 'GB';
    if (v > 1024 ** 2) return (v / 1024 ** 2).toFixed(0) + 'MB';
    if (v > 1024) return (v / 1024).toFixed(0) + 'KB';
    return v + 'B';
};

/** 统一把各家返回的字段揉成标准 item */
export const item = (o = {}) => ({
    id: String(o.id ?? ''),
    name: String(o.name ?? ''),
    dir: !!o.dir,
    size: Number(o.size || 0),
    pickcode: o.pickcode ? String(o.pickcode) : '',
    path: o.path || '',
});

/** 便于排查：把响应体压成一行短文本 */
export const brief = (data, n = 200) => {
    try {
        return JSON.stringify(data).slice(0, n);
    } catch (e) {
        return String(data).slice(0, n);
    }
};
