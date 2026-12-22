import {createSmartUrl, looksReal} from '../util/smart-url.js';

/** 蜜汁影视 7 条同源线路（来自官方地址发布页 2026-12-22 测速面板） */
const defaultUrls = [
  'https://fdsxc.mizhi18.xyz',
  'https://18812.mizhi18.xyz',
  'https://18813.mizhi18.xyz',
  'https://tv1.mizhi18.xyz',
  'https://tv2.mizhi18.xyz',
  'https://tv3.mizhi18.xyz',
  'https://18811.mizhi18.xyz',
];

export const getCache = async (server) => {
  const obj = await server.db.getObjectDefault('/mizhi', {});
  return obj?.urls || defaultUrls;
};

/** 校验必须是本站真分类页（有 sp-card 列表），排除 301/停放/壳页 */
function mizhiValidate(body, resp) {
  if (!looksReal(body, resp)) return false;
  const s = String(body);
  return (s.match(/sp-card/g) || []).length >= 2 && /\/index\.php\/vod\/detail\/id\//.test(s);
}

/** 多域名择优：GET 分类页 + 内容校验，自动选最快 + 慢了对冲 + 故障切换 */
export const smart = createSmartUrl({
  id: 'mizhi',
  label: '蜜汁影视',
  dbPath: '/domainSpeed/mizhi',
  getUrls: getCache,
  probePaths: ['/index.php/vod/type/id/44.html', '/'],
  validate: mizhiValidate,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
  },
});

export const setCache = async (server, value) => {
  await server.db.push('/mizhi/urls', value);
  await smart.urlsChanged(server);
};

export const removeCache = async (server) => {
  await server.db.delete('/mizhi/urls');
  await smart.urlsChanged(server);
};

export default async function mizhi(fastify) {
  fastify.get('/urls', async (req, res) => {
    res.send({code: 0, data: await getCache(req.server)});
  });

  fastify.put('/urls', async (req, res) => {
    await setCache(req.server, req.body);
    res.send({code: 0});
  });

  fastify.delete('/urls', async (req, res) => {
    await removeCache(req.server);
    res.send({code: 0});
  });
}
