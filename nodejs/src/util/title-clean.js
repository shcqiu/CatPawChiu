/**
 * 标题清洗与匹配工具
 * - 去除资源站噪声（画质/语言/字幕/更新状态）
 * - 提取年份、季、集
 * - 简繁归一（常用字表）
 * - 计算相似度，用于多源同片合并
 */

// 常见繁体 -> 简体（覆盖影视标题高频字）
const T2S = {
    與: '与', 劇: '剧', 線: '线', 維: '维', 們: '们', 來: '来', 時: '时', 個: '个', 這: '这',
    為: '为', 對: '对', 開: '开', 關: '关', 愛: '爱', 電: '电', 視: '视', 影: '影', 動: '动',
    畫: '画', 聲: '声', 傳: '传', 說: '说', 記: '记', 憶: '忆', 戰: '战', 爭: '争', 隊: '队',
    軍: '军', 師: '师', 劍: '剑', 龍: '龙', 鳳: '凤', 鳥: '鸟', 魚: '鱼', 馬: '马', 車: '车',
    機: '机', 車: '车', 門: '门', 島: '岛', 國: '国', 園: '园', 場: '场', 場: '场', 學: '学',
    醫: '医', 藥: '药', 師: '师', 會: '会', 員: '员', 業: '业', 產: '产', 業: '业', 種: '种',
    類: '类', 數: '数', 據: '据', 網: '网', 絡: '络', 號: '号', 稱: '称', 總: '总', 統: '统',
    經: '经', 濟: '济', 銀: '银', 錢: '钱', 價: '价', 費: '费', 買: '买', 賣: '卖', 資: '资',
    質: '质', 檢: '检', 測: '测', 試: '试', 驗: '验', 認: '认', 證: '证', 據: '据', 檔: '档',
    點: '点', 擊: '击', 殺: '杀', 傷: '伤', 槍: '枪', 彈: '弹', 藥: '药', 醫: '医', 護: '护',
    難: '难', 過: '过', 進: '进', 還: '还', 卻: '却', 讓: '让', 給: '给', 從: '从', 無: '无',
    萬: '万', 億: '亿', 歲: '岁', 號: '号', 處: '处', 麗: '丽', 寶: '宝', 貝: '贝', 賽: '赛',
    亞: '亚', 歐: '欧', 韓: '韩', 華: '华', 語: '语', 譯: '译', 釋: '释', 讀: '读', 寫: '写',
    書: '书', 頁: '页', 劇: '剧', 場: '场', 廳: '厅', 閣: '阁', 樓: '楼', 灣: '湾', 縣: '县',
    鄉: '乡', 鎮: '镇', 區: '区', 團: '团', 隊: '队', 幫: '帮', 黨: '党', 隊: '队', 織: '织',
    組: '组', 級: '级', 條: '条', 絲: '丝', 織: '织', 綠: '绿', 紅: '红', 黃: '黄', 藍: '蓝',
    靈: '灵', 魂: '魂', 夢: '梦', 惡: '恶', 靈: '灵', 異: '异', 術: '术', 變: '变', 態: '态',
    隻: '只', 雙: '双', 隻: '只', 張: '张', 條: '条', 塊: '块', 顆: '颗', 輛: '辆', 頁: '页',
    殘: '残', 屍: '尸', 體: '体', 腦: '脑', 膽: '胆', 髒: '脏', 養: '养', 瘋: '疯', 瘓: '痪',
    終: '终', 結: '结', 局: '局', 續: '续', 傳: '传', 紀: '纪', 錄: '录', 聽: '听', 見: '见',
    覺: '觉', 觀: '观', 賞: '赏', 閱: '阅', 歷: '历', 險: '险', 遊: '游', 戲: '戏', 樂: '乐',
    團: '团', 圓: '圆', 園: '园', 節: '节', 慶: '庆', 賀: '贺', 禮: '礼', 誼: '谊', 親: '亲',
    關: '关', 係: '系', 屬: '属', 於: '于', 麼: '么', 樣: '样', 誰: '谁', 嗎: '吗', 呢: '呢',
    兒: '儿', 媽: '妈', 爸: '爸', 爺: '爷', 舊: '旧', 兇: '凶', 鬥: '斗', 爭: '争', 奪: '夺',
    寶: '宝', 藏: '藏', 貓: '猫', 狗: '狗', 豬: '猪', 雞: '鸡', 鴨: '鸭', 蝦: '虾', 蟲: '虫',
};

// 噪声词（命中即整段/整词剔除）
const NOISE = [
    '4k', '8k', '1080p', '2160p', '720p', 'hdr', 'hdr10', 'dolby', 'dv', 'sdr',
    '蓝光', '超清', '高清', '标清', '原画', '完整版', '未删减', '无删减', '未删節',
    '国语', '粤语', '英语', '日语', '韩语', '双语', '中字', '中文字幕', '内嵌', '内封',
    '简繁', '简体', '繁体', '双字', '字幕', '导演剪辑', '加长版', '修复版', '重制版',
    'bd', 'hdtv', 'web-dl', 'webrip', 'bluray', 'remux', 'h265', 'h264', 'x265', 'hevc',
    'aac', 'dts', 'truehd', 'atmos', '10bit', '60fps', '收藏版', '高清版', 'tc版', '枪版',
    '抢先版', '预告片', '花絮', '正片', 'hd', 'ts', 'tc', 'mv',
    '杜比', '音效', '杜比音效', '最后补档', '补档', '完结', '全集', '更新中', '已完结', '高清中字',
    '港剧', '韩剧', '美剧', '日剧', '台剧', '泰剧', '国产剧', '欧美剧',
    '动漫', '动画', '综艺', '纪录片', '剧集', '电视剧', '伦理片', '动作片', '喜剧片',
];

const CN_NUM = {零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10};

/** 中文/阿拉伯数字转整数（支持 十二、二十、二十三） */
export function cn2num(str) {
    const s = String(str || '').trim();
    if (/^\d+$/.test(s)) return Number(s);
    if (!s) return null;
    if (!/[零一二两三四五六七八九十]/.test(s)) return null;
    const idx = s.indexOf('十');
    if (idx === -1) return CN_NUM[s] ?? null;
    const left = s.slice(0, idx), right = s.slice(idx + 1);
    const tens = left ? (CN_NUM[left] ?? 0) : 1;
    const ones = right ? (CN_NUM[right] ?? 0) : 0;
    return tens * 10 + ones;
}

const NUM = '[0-9一二两三四五六七八九十]{1,3}';
const RE_SEASON = [new RegExp(`第\\s*(${NUM})\\s*(?:季|部)`), /\bS(\d{1,2})\b/i, /Season\s*(\d{1,2})/i];
const RE_EPISODE = [new RegExp(`第\\s*(${NUM})\\s*(?:集|话|話|期)`), /\bE(?:P)?(\d{1,4})\b/i, /Episode\s*(\d{1,4})/i];

/** 全角转半角 + 统一大小写 */
export function toHalf(str) {
    return String(str || '')
        .replace(/[\uFF01-\uFF5E]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0))
        .replace(/\u3000/g, ' ')
        .replace(/[\u2018\u2019\u201C\u201D]/g, '')
}

/** 繁体转简体（表驱动） */
export function toSimplified(str) {
    let out = '';
    for (const ch of String(str || '')) out += T2S[ch] || ch;
    return out;
}

/** 提取年份 19xx / 20xx */
export function extractYear(str) {
    const m = String(str || '').match(/(?:^|[^\d])((?:19|20)\d{2})(?:[^\d]|$)/);
    return m ? Number(m[1]) : null;
}

/** 提取季 */
export function extractSeason(str) {
    const s = toHalf(str);
    for (const re of RE_SEASON) {
        const m = s.match(re);
        if (m) return cn2num(m[1]);
    }
    return null;
}

/** 提取集 */
export function extractEpisode(str) {
    const s = toHalf(str);
    for (const re of RE_EPISODE) {
        const m = s.match(re);
        if (m) return cn2num(m[1]);
    }
    return null;
}

/** 清洗标题：去括号内容、噪声词、年份、季集、标点 */
export function cleanTitle(raw) {
    if (!raw) return '';
    let s = toSimplified(toHalf(raw)).toLowerCase();
    // 表情/装饰符号（资源站标题大量使用）直接清掉，避免粘在片名上
    s = s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{2190}-\u{21FF}]/gu, ' ');
    // 去掉 [xxx] 【xxx】 (xxx) 中属于噪声的括号段，其余括号内容保留为标题的一部分
    s = s.replace(/[\[【（(][^\]】）)]*[\]】）)]/g, seg => {
        const inner = seg.replace(/[\[【（()\]】）]/g, '').trim();
        if (!inner) return ' ';
        if (NOISE.some(n => inner.includes(n)) || /\d{4}/.test(inner)) return ' ';
        if (/(?:更新至|更新到|全|完结)/.test(inner) && new RegExp(`${NUM}\\s*[集话話期]`).test(inner)) return ' ';
        return ' ' + inner + ' ';
    });
    // 分段剔除噪声词
    for (const n of NOISE) {
        s = s.split(n).join(' ');
    }
    // 尾部更新状态
    s = s.replace(new RegExp(`(?:更新至|更新到|全)\\s*${NUM}\\s*(?:[集话話期])`, 'g'), ' ');
    s = s.replace(new RegExp(`${NUM}\\s*(?:集全|集完结)`, 'g'), ' ');
    // 年份、季集
    s = s.replace(/(?:19|20)\d{2}/g, ' ');
    s = s.replace(new RegExp(`第\\s*${NUM}\\s*[季部集话話期]`, 'g'), ' ');
    s = s.replace(/\b(s|e|ep)\d{1,4}\b/g, ' ');
    // 标点归空
    s = s.replace(/[·・:：\-—_/\\|,.，。!！?？'"“”‘’、~～+&+=]/g, ' ');
    return s.replace(/\s+/g, ' ').trim();
}

/** 合并用 key：只留汉字/字母/数字 */
export function titleKey(raw) {
    return cleanTitle(raw).replace(/[^\u4e00-\u9fa5a-z0-9]/g, '');
}

/** Dice 相似度（bigram） */
export function similarity(a, b) {
    const x = titleKey(a), y = titleKey(b);
    if (!x || !y) return 0;
    if (x === y) return 1;
    if (x.length < 2 || y.length < 2) return x === y ? 1 : 0;
    const map = new Map();
    for (let i = 0; i < x.length - 1; i++) {
        const g = x.slice(i, i + 2);
        map.set(g, (map.get(g) || 0) + 1);
    }
    let hit = 0;
    for (let i = 0; i < y.length - 1; i++) {
        const g = y.slice(i, i + 2);
        const c = map.get(g);
        if (c) {
            hit++;
            map.set(g, c - 1);
        }
    }
    return (2 * hit) / ((x.length - 1) + (y.length - 1));
}

/** 两片是否同一部：标题相似 + 年份/季一致（年份缺失视为通过；季缺失按第一季处理） */
export function isSameVod(a, b) {
    const sa = similarity(a.name, b.name);
    if (sa < 0.86) return false;
    const ya = extractYear(a.name), yb = extractYear(b.name);
    if (ya && yb && Math.abs(ya - yb) > 1) return false;
    // 季：无季名的资源站通常就是第一季，按 1 处理，避免第一季与第二季被合并成同一部
    const ka = extractSeason(a.name) ?? 1, kb = extractSeason(b.name) ?? 1;
    return ka === kb;
}

/** 从详情文本里提取演员/导演（用于补充信息） */
export function pickActors(text, limit = 6) {
    const s = String(text || '');
    const m = s.match(/(?:主演|演员|明星)[:：]\s*([^\n\r]{2,120})/);
    if (!m) return [];
    return m[1]
        .split(/[,，/、\s]+/)
        .map(x => x.trim())
        .filter(Boolean)
        .slice(0, limit);
}

export default {cleanTitle, titleKey, similarity, isSameVod, extractYear, extractSeason, extractEpisode, toSimplified, toHalf, pickActors};
