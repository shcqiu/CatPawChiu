/**
 * 配置导出前的统一清理（备份导出 / WebDAV 同步共用）。
 *
 * 导入前自动生成的本地快照（backupSnapshot）不参与任何导出，
 * 否则每次备份都会把上一次的快照一起塞进去，文件越滚越大，
 * 还会把快照里的旧凭证重复同步出去。
 *
 * 调用方如需额外排除自身配置（如 WebDAV 的 webdav / webdavBackup），
 * 通过 excludeKeys 传入。返回深拷贝，不改动原配置对象。
 */
export function cleanExportConfig(value, excludeKeys = []) {
    const data = JSON.parse(JSON.stringify(value || {}));
    delete data.backupSnapshot;
    for (const key of excludeKeys) delete data[key];
    return data;
}

export default cleanExportConfig;
