import { constants } from 'node:fs';
import { mkdir, open, lstat, unlink, rmdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { regularFile, verifyBackup, inspectDatabase } from './backup-set.mjs';

async function copyVerified(source, target, expected, created) {
  const input = await regularFile(source);
  let output;
  try {
    output = await open(target, 'wx', 0o600); created.push(target);
    const buffer = Buffer.alloc(64 * 1024), hash = createHash('sha256');
    let bytes = 0;
    for (;;) {
      const { bytesRead } = await input.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      const chunk = buffer.subarray(0, bytesRead); hash.update(chunk); bytes += bytesRead;
      await output.writeFile(chunk);
    }
    if (bytes !== expected.bytes || hash.digest('hex') !== expected.sha256) throw new Error('Backup changed during restore; no restored data was published');
    await output.sync();
  } finally { await input.close(); await output?.close(); }
}

/** Always restore to a new directory. Existing/live data is never replaced. */
export async function restoreBackup(database, destination, options = {}) {
  destination = path.resolve(destination);
  const verified = await verifyBackup(database, options);
  const parent = path.dirname(destination), parentStat = await lstat(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw new Error('Restore parent must be a directory, not a symlink');
  // mkdir without recursive is an exclusive reservation; even an empty target is rejected.
  await mkdir(destination, { mode: 0o700 });
  const created = [];
  try {
    const restoredDatabase = path.join(destination, 'flowline.sqlite');
    const restoredKey = verified.key ? path.join(destination, 'model-config-key') : null;
    await copyVerified(verified.database, restoredDatabase, verified.metadata.database, created);
    if (restoredKey) await copyVerified(verified.key, restoredKey, verified.metadata.modelKey, created);
    await inspectDatabase(restoredDatabase, restoredKey);
    const directory = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await directory.sync(); } finally { await directory.close(); }
    const parentDirectory = await open(parent, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await parentDirectory.sync(); } finally { await parentDirectory.close(); }
    return { directory: destination, database: restoredDatabase, key: restoredKey, appVersion: verified.metadata.appVersion, legacy: verified.legacy };
  } catch (error) {
    for (const filename of created.reverse()) await unlink(filename).catch(() => {});
    // Do not recursively remove anything another process may have put here.
    await rmdir(destination).catch(() => {});
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), legacy = args.includes('--legacy'), positional = args.filter(arg => arg !== '--legacy');
  if (positional.length !== 2 || positional.some(arg => arg.startsWith('-'))) { console.error('Usage: node scripts/restore.mjs backup.sqlite NEW_DATA_DIRECTORY [--legacy]'); process.exitCode = 1; }
  else try { console.log(JSON.stringify({ ok: true, ...await restoreBackup(positional[0], positional[1], { legacy }) })); }
  catch (error) { console.error('Restore failed: ' + error.message); process.exitCode = 1; }
}
