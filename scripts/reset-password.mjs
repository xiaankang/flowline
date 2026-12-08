import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../server/sqlite.mjs';
import { hashPassword } from '../server/auth.mjs';

class ResetError extends Error {}
function loginEmail(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 254 || /[\s\u0000-\u001f\u007f]/.test(value.trim())) throw new ResetError('请提供现有账号的登录邮箱');
  return value.trim().toLowerCase();
}

/** Host/container administrators can recover an existing account without email delivery. */
export async function resetPassword({ db, email, password, now = Date.now }) {
  const row = db.sqlite.prepare('SELECT subject,password_hash FROM flowline_auth_users WHERE email=?').get(loginEmail(email));
  if (!row) throw new ResetError('账号不存在；此命令不会创建账号');
  const encoded = await hashPassword(password);
  const statements = [
    ['UPDATE flowline_auth_users SET password_hash=?,updated_at=? WHERE subject=? AND password_hash=? RETURNING subject', encoded, now(), row.subject, row.password_hash],
    ['DELETE FROM flowline_auth_sessions WHERE subject=? AND EXISTS(SELECT 1 FROM flowline_auth_users WHERE subject=? AND password_hash=?)', row.subject, row.subject, encoded],
  ];
  const results = await db.batch(statements.map(([sql, ...values]) => db.prepare(sql).bind(...values)));
  if (!results[0].results.length) throw new ResetError('账号密码已同时发生变化，请确认后重试');
  return { subject: row.subject, revokedSessions: results[1].meta.changes };
}

/** Raw terminal input is never echoed, including paste, backspace and confirmation. */
export function readTerminalPasswords(input = process.stdin, output = process.stderr) {
  return new Promise((resolve, reject) => {
    const wasRaw = !!input.isRaw;
    let value = '', first, bytes = 0, finished = false, previousCR = false;
    const finish = (error, result) => {
      if (finished) return;
      finished = true;
      input.removeListener('data', onData); input.removeListener('end', onEnd); input.removeListener('error', onError);
      process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
      input.setRawMode(wasRaw); input.pause(); output.write('\n');
      if (error) reject(error); else resolve(result);
    };
    const onError = () => finish(new ResetError('无法读取密码输入'));
    const onEnd = () => finish(new ResetError('密码输入尚未完成'));
    const onSignal = () => finish(new ResetError('已取消密码重置'));
    const onData = chunk => {
      bytes += Buffer.byteLength(chunk, 'utf8');
      if (bytes > 1024) { finish(new ResetError('密码输入过长')); return; }
      for (const character of chunk) {
        if (finished) break;
        if (previousCR && character === '\n') { previousCR = false; continue; }
        previousCR = false;
        if (character === '\u0003' || character === '\u0004') { finish(new ResetError('已取消密码重置')); break; }
        if (character === '\u007f' || character === '\b') { value = [...value].slice(0, -1).join(''); continue; }
        if (character === '\r' || character === '\n') {
          previousCR = character === '\r';
          if (first === undefined) { first = value; value = ''; output.write('\n再次输入新密码：'); }
          else finish(null, [first, value]);
          continue;
        }
        if (/[\u0000-\u001f\u007f]/.test(character)) { finish(new ResetError('密码不能包含控制字符')); break; }
        value += character;
      }
    };
    input.setEncoding('utf8'); input.setRawMode(true);
    input.on('data', onData); input.once('end', onEnd); input.once('error', onError);
    process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
    output.write('输入新密码（12 至 128 字符，不回显）：'); input.resume();
  });
}

async function readPipedPasswords(input) {
  const chunks = []; let length = 0;
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 1024) throw new ResetError('密码输入过长');
    chunks.push(bytes);
  }
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)); }
  catch { throw new ResetError('密码输入必须为有效的 UTF-8'); }
  const values = text.replace(/\r?\n$/, '').split(/\r?\n/);
  if (values.length !== 2 || values.some(value => /[\u0000-\u001f\u007f]/.test(value))) throw new ResetError('标准输入须为两行相同的新密码');
  return values;
}

export async function main({ args = process.argv.slice(2), env = process.env, input = process.stdin, output = process.stdout, errorOutput = process.stderr } = {}) {
  if (args.length !== 1) { errorOutput.write('用法：node scripts/reset-password.mjs 登录邮箱\n密码仅通过隐藏提示或标准输入读取，不能放在命令参数中。\n'); return 1; }
  let db;
  try {
    const email = loginEmail(args[0]);
    const directory = path.resolve(env.FLOWLINE_DATA_DIR || path.join(fileURLToPath(new URL('..', import.meta.url)), 'data'));
    const filename = path.join(directory, 'flowline.sqlite');
    let source;
    try { source = await lstat(filename); } catch { throw new ResetError('本地账号数据库不存在，请先启动应用并初始化管理员'); }
    if (!source.isFile() || source.isSymbolicLink()) throw new ResetError('账号数据库必须是普通文件');
    db = openDatabase(filename);
    if (!db.sqlite.prepare('SELECT 1 FROM flowline_auth_users WHERE email=?').get(email)) throw new ResetError('账号不存在；此命令不会创建账号');
    const [password, confirmation] = await (input.isTTY ? readTerminalPasswords(input, errorOutput) : readPipedPasswords(input));
    if (password !== confirmation) throw new ResetError('两次输入的密码不一致，未修改账号');
    await resetPassword({ db, email, password });
    output.write('密码已重置；该账号的所有现有登录均已退出，文件和权限保持不变。\n');
    return 0;
  } catch (error) {
    // Never include arbitrary database/crypto errors or supplied values in logs.
    const message = error instanceof ResetError || error?.code === 'invalid_request' ? error.message : '密码重置失败，请检查数据库状态后重试';
    errorOutput.write(`${message}\n`); return 1;
  } finally { if (db) await db.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await main(); }
  catch { console.error('密码重置未能正常结束，请检查数据库状态'); process.exitCode = 1; }
}
