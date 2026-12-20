/**
 * 网盘播放模式（对齐上游 /quark_setting.infinite、/uc_setting.infinite 等）
 *
 * 配置存在 /pans/list 对应网盘项上（跟 uc-mode 的 noLoginMode / shareNoSaveMode 同一处），
 * 由配置端「网盘管理 → 扫码登录下方」的开关写入，后端 play() 实时读取：
 *   playMode: 'infinite' 无限 —— 走各家专用接口换不限速直链，再本地分段代理
 *   playMode: 'raw'      原画 —— 不碰直链接口，走转存 + 官方转码/流媒体线路
 * 缺省 infinite，保持原有行为不变。
 */

/**
 * 各网盘默认分片与并发。
 * 2026-12-05 对齐上游源（douer runtime 里的 Wm 分段器）实测值：
 *   uc    1024KB × 10（原来是 256KB × 16，窗口只有 4MB，分片数多 4 倍，
 *         每片都要 open/read/close/rm 一轮，边下边播时经常等盘）
 *   quark 1024KB × 10（原来 512KB × 10）
 *   baidu 1024KB × 10（原来 512KB × 10；上游源百度走官方转码不分段，本项目保留分段代理，仅放大窗口）
 *   guangyapan 128KB × 20（光雅 CDN 单片限速低、并发容忍高，对齐上游源 ali 档位）
 * 用户可在配置端单独覆盖 chunkKB / pool，这里只决定缺省。
 */
export const PAN_PLAY_DEFAULTS = {
    // 2026-12-15 对齐牛二：百度 DLNA 直链用 1MB × 16 并发（原来是 1MB × 10）
    baidu: { chunkKB: 1024, pool: 16 },
    quark: { chunkKB: 1024, pool: 10 },
    uc: { chunkKB: 1024, pool: 10 },
    guangyapan: { chunkKB: 128, pool: 20 },
};

/**
 * 起播预热（对齐上游源 Wm 的 initialChunkSize / startupChunkSize / startupBytes / startupPoolSize）
 *
 * 思路：首屏不要一上来就拉 1MB 大分片——第一片没落盘客户端就黑屏。
 * 先发 256KB 小分片、4 并发快速把首帧喂出去，累计读到 startupBytes 之后再
 * 升到正常分片、正常并发。这样首帧延迟从「等满一个 1MB 分片」降到「等 256KB」。
 *
 * 该参数只影响 chunk.js 的分段策略，不改写盘格式，可安全按网盘开关。
 */
export const RAMP_UP = {
    initialChunkSize: 256 * 1024,
    startupChunkSize: 512 * 1024,
    startupBytes: 4 * 1024 * 1024,
    startupPoolSize: 4,
};

const clamp = (v, min, max, dft) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return dft;
    return Math.max(min, Math.min(max, Math.round(n)));
};

/**
 * 读某个网盘的播放模式。同步读全局清单，播放链路里可直接调用。
 * @param {string} panKey quark / uc / baidu / guangyapan
 */
export function panPlayMode(panKey) {
    const pan = (globalThis.Pans || []).find((x) => x?.key === panKey) || {};
    const dft = PAN_PLAY_DEFAULTS[panKey] || { chunkKB: 512, pool: 10 };
    const mode = String(pan.playMode || '').toLowerCase();
    return {
        // 只有显式存了 raw 才关无限，老配置/新装都是无限
        infinite: mode !== 'raw',
        chunkKB: clamp(pan.chunkKB, 16, 10240, dft.chunkKB),
        pool: clamp(pan.pool, 1, 64, dft.pool),
        // 缺省开启预热；配置端显式关掉（rampUp:false）才走老逻辑
        rampUp: pan.rampUp !== false,
    };
}

/**
 * 牛二式线路名会带「原画 / 极速 / 无限」，播放时按线路名强制选模式。
 * 「百度原画(无限)」同时含原画和无限，无限优先。
 */
export function playModeForFlag(flag, panKey) {
    const m = panPlayMode(panKey);
    const f = String(flag || '');
    if (/无限|极速/.test(f)) return {...m, infinite: true};
    if (/原画/.test(f)) return {...m, infinite: false};
    return m;
}

/** 拼 chunkStream 需要的 option，统一带 proxy:false（项目内请求不能走系统代理） */
export function chunkOption(panKey, extra) {
    const { chunkKB, pool, rampUp } = panPlayMode(panKey);
    const opt = { chunkSize: chunkKB * 1024, poolSize: pool, proxy: false };
    if (rampUp) Object.assign(opt, RAMP_UP);
    return Object.assign(opt, extra);
}

/** 当前模式对应的线路名，客户端只认「名称 + 地址」扁平结构 */
export function playLabel(panKey) {
    const name = (globalThis.getPanName?.(panKey)) || '';
    return `${name}${panPlayMode(panKey).infinite ? '无限' : '原画'}`;
}
