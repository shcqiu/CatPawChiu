import dayjs from "dayjs";
import {invalidateSpiders} from '../util/spider-invalidate.js';
import {mergeLocalCredentials} from '../util/credential-store.js';

const MARKER = '__catpawBackup';
const SNAPSHOT = '/backupSnapshot';

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);

const cleanConfig = (value) => {
  const data = JSON.parse(JSON.stringify(value || {}));
  delete data.backupSnapshot;
  return data;
};

/** 兼容旧版裸配置；新版信封记录导出时间，配置内容仍保持原始结构。 */
const unpack = (body) => {
  if (isObject(body) && Number(body[MARKER]) === 1) {
    if (!isObject(body.data)) throw new Error('备份文件缺少有效配置数据');
    return {data: body.data, at: Number(body.exportedAt) || 0};
  }
  if (!isObject(body)) throw new Error('备份文件格式错误：根节点必须是 JSON 对象');
  return {data: body, at: 0};
};

// 配置库可能含大量 TMS/T4/偏好，超过 fastify 默认 1MB 上限，导入接口单独放宽到 32MB
const BACKUP_BODY_LIMIT = 32 * 1024 * 1024;

export default async function backup(fastify) {
  fastify.get('/', async (req, res) => {
    // 配置库全量导出；仅排除导入前自动生成的本地快照，避免备份越滚越大。
    const all = await req.server.db.getData('/');
    const data = cleanConfig(all);
    const now = new Date();
    const filename = `catpaw-config_${dayjs(now).format('YYYY-MM-DD_HH-mm-ss')}.json`;
    res.header('Content-Disposition', `attachment; filename="${filename}"`);
    res.header('Content-Type', 'application/json; charset=utf-8');
    res.header('Cache-Control', 'no-store');
    res.send(JSON.stringify({
      [MARKER]: 1,
      exportedAt: now.getTime(),
      version: 1,
      data,
    }, null, 2));
  });

  fastify.put('/', {bodyLimit: BACKUP_BODY_LIMIT}, async (req, res) => {
    let parsed;
    try {
      parsed = unpack(req.body);
    } catch (e) {
      return res.code(400).send({code: -1, message: e.message});
    }
    // 覆盖前保存当前完整配置（深拷贝，避免后续整库覆盖把快照一起改掉）。
    const snapshot = {at: Date.now(), data: cleanConfig(await req.server.db.getData('/'))};
    // 导入文件如果来自旧设备/旧备份，可能没有 Cookie；保留本机非空凭证，避免登录态被清空。
    const imported = await mergeLocalCredentials(req.server, parsed.data);
    try {
      await req.server.db.push('/', imported, true);
      // 整库覆盖会清掉快照节点，必须在覆盖后写入。
      await req.server.db.push(SNAPSHOT, snapshot, true);
    } catch (e) {
      throw e;
    }
    invalidateSpiders();
    res.send({
      code: 0,
      keys: Object.keys(imported).length,
      snapshotAt: snapshot.at,
      message: `已导入 ${Object.keys(imported).length} 个配置分组`,
    });
  });

  // 误导入后的恢复入口，不覆盖当前 WebDAV 连接配置。
  fastify.post('/restore-snapshot', async (req, res) => {
    const snapshot = await req.server.db.getObjectDefault(SNAPSHOT, null);
    if (!isObject(snapshot?.data)) return res.code(404).send({code: -1, message: '没有可恢复的导入前快照'});
    const currentWd = await req.server.db.getObjectDefault('/webdav', {});
    const restored = await mergeLocalCredentials(req.server, cleanConfig(snapshot.data));
    await req.server.db.push('/', restored, true);
    await req.server.db.push(SNAPSHOT, {...snapshot, data: restored}, true);
    if (Object.keys(currentWd).length) await req.server.db.push('/webdav', currentWd, true);
    invalidateSpiders();
    res.send({code: 0, snapshotAt: Number(snapshot.at) || 0, message: '已恢复导入前的配置'});
  });
}
