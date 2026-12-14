// Never display raw errors: they may contain SQL, credentials or file content.
export function startupAdvice(error) {
  const key = /^Model encryption key (is missing|is invalid|cannot be safely opened)\b/.exec(error?.message);
  if (key) {
    const issue = { 'is missing': '缺失', 'is invalid': '已损坏', 'cannot be safely opened': '无法安全读取' }[key[1]];
    return '模型配置密钥 model-config-key ' + issue + '。请先保留整个数据目录，检查文件权限，必要时从同一份备份恢复数据库和配套密钥。请勿删除或重新生成密钥。';
  }
  // Node exposes SQLite extended result codes. The low byte is the primary code.
  const sqlite = error?.code === 'ERR_SQLITE_ERROR' ? error.errcode & 255 : 0;
  if (['ENOSPC', 'EDQUOT'].includes(error?.code) || sqlite === 13)
    return '磁盘可用空间不足。请腾出空间后重新打开 Flowline。';
  if (['EACCES', 'EPERM', 'EROFS'].includes(error?.code) || sqlite === 8 || sqlite === 14)
    return '无法读写本机数据。请确认下方目录可用，且当前用户有读写权限。';
  if (sqlite === 5 || sqlite === 6)
    return '本机数据库正在被占用。请关闭正在使用它的其他程序，稍后重试。';
  if (sqlite === 11 || sqlite === 26)
    return '本机数据库可能已损坏。请先保留整个数据目录，再用同一份完整备份恢复。';
  return '请重启 Flowline。如果仍无法启动，请保留下方数据目录并联系维护人员。';
}
