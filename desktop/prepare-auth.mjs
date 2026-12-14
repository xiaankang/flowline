import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Adapt only the staged v1.4.0 client. Do not remove bootstrap authentication
// from the web server or from self-hosted browser builds.
export async function prepareDesktopAuth(distDir) {
  const html = join(distDir, 'auth.html'), js = join(distDir, 'auth.js');
  if (await realpath(distDir) === await realpath(join(import.meta.dirname, '..', 'dist'))) {
    throw new Error('Expected a staged desktop copy');
  }
  const page = (await readFile(html, 'utf8'))
    .replace(/^ *<div class="setup-help".*<\/div>\r?\n/m, '')
    .replace(/^ *<label class="field" data-field="token".*<\/label>\r?\n/m, '');
  const client = (await readFile(js, 'utf8'))
    .replaceAll("['token', 'name'", "['name'")
    .replace(/^ *document\.getElementById\('setup-help'\)\.hidden = .*;\r?\n/gm, '')
    .replace(", ...(mode === 'setup' ? { token: fields.token.value.trim() } : {})", '')
    .replace('创建管理员账号', '创建本机账号')
    .replace('完成初始化后，就可以邀请好友注册使用。', '作品保存在这台电脑上。请记住邮箱和密码，退出后可用它们重新登录。')
    .replace('创建管理员并进入', '创建账号并进入');
  if (/setup-help|auth-token|setup-token/.test(page) || /setup-help|fields\.token|'token'/.test(client) ||
      !client.includes('创建本机账号') || !client.includes('创建账号并进入')) {
    throw new Error('Unexpected desktop account setup template');
  }
  await writeFile(html, page);
  await writeFile(js, client);
}
