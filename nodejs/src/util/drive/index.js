/**
 * 我的网盘 · 适配器注册表
 *
 * 顺序即分类与页面展示顺序；name 用各盘官方品牌名（如「夸克网盘」），
 * 分类名统一为「我的 + name」，例如「我的夸克网盘」。
 */
import quark from './quark.js';
import uc from './uc.js';
import v115 from './v115.js';
import ali from './ali.js';
import baidu from './baidu.js';
import tianyi from './tianyi.js';
import pan123 from './pan123.js';
import guangyapan from './guangyapan.js';
import xunlei from './xunlei.js';

/** key 与配置端登录模块一一对应：quark/uc/115/ali/baidu/tianyi/pan123/guangyapan/xunlei */
export const ADAPTERS = {quark, uc, y115: v115, ali, baidu, tianyi, pan123, guangyapan, xunlei};

export const PAN_ORDER = ['quark', 'uc', 'y115', 'ali', 'baidu', 'tianyi', 'pan123', 'guangyapan', 'xunlei'];

/** 分类名：我的夸克网盘 / 我的UC网盘 ... */
export const categoryName = (key) => `我的${ADAPTERS[key]?.meta?.name || key}`;
