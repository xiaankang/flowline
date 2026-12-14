import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Only the personal service serves this staged client. Team windows load the
// original site, even if the site is hosted on localhost. Do not infer mode
// from the hostname or the preload bridge (which may fail to initialize).
export async function prepareDesktopUI(stageDir) {
  const replacements = {
    'dist/auth.js': [
      ['登录你的空间', '登录本机工作台'],
      ['继续整理灵感，接着上次的进度创作。', '使用这台电脑上的账号登录。团队账号请从「文件 → 连接团队服务器」登录。'],
      ['注册 Flowline 账号', '注册本机账号'],
      ['使用邮箱和密码登录，不需要第三方账号。', '账号和作品仅保存在这台电脑上。'],
    ],
    'dist/index.html': [
      ['<html lang="zh-CN">', '<html lang="zh-CN" data-flowline-personal>'],
      ['创建协作副本或管理成员', '连接团队服务器或查看本机协作副本'],
    ],
    'dist/app.js': [
      ["'已保存'", "'已保存到本机'"],
      ['已保存到私有云空间', '已保存到这台电脑'],
      ['私有云空间', '本机空间'],
      ['云端', '本机'],
      ['同一账号登录后可继续编辑。', '仅保存在这台电脑上，换设备前请先导出。'],
    ],
    'dist/cloud-workspace.js': [['云端', '本机']],
    'dist/library-client.js': [['云端', '本机']],
    'server/workspace.mjs': [['云端', '本机']],
    'dist/dashboard-ui.js': [
      ['<strong>创作空间</strong>', '<strong>本机工作台</strong>'],
      ['与你共享的作品，保持同一份进度', '这里仅显示本机协作副本。团队作品请在团队窗口查看。'],
    ],
    'dist/account-ui.js': [
      ['保存在账号中', '保存在这台电脑上'],
      ['作品保存在当前账号，仅自己可见，需要协作时再分享。', '作品保存在本机账号中，不会自动同步到团队服务器。换设备前请先导出备份。'],
      ['云空间', '本机空间'],
      ['导入本浏览器旧作品', '导入本应用旧作品'],
      ['旧版本保存在浏览器中的作品不会自动导入。导入前会显示数量并请你确认，原件会保留。', '仅查找此应用中的旧作品。若要从其他设备或浏览器转入作品，请先导出 JSON 文件，再从编辑器导入。'],
    ],
  };
  for (const [name, changes] of Object.entries(replacements)) {
    const file = await realpath(join(stageDir, name));
    if (file === await realpath(join(import.meta.dirname, '..', name))) throw new Error('Expected a staged desktop copy');
    let source = await readFile(file, 'utf8');
    for (const [from, to] of changes) {
      if (!source.includes(from)) throw new Error('Unexpected desktop workspace template: ' + name + ' (' + from + ')');
      source = source.replaceAll(from, to);
    }
    await writeFile(file, source);
  }
}
