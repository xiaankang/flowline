import { mkdir, lstat, open, readdir, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupDatabase } from './backup.mjs';
import { verifyBackup } from './backup-set.mjs';

const ownedName = /^flowline-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.sqlite\.manifest\.json$/;

export async function backupAndRotate(source, directory, { keep = 7 } = {}) {
  if (!Number.isSafeInteger(keep) || keep < 1 || keep > 3650) throw new Error('keep must be an integer between 1 and 3650');
  directory = path.resolve(directory);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Backup directory must not be a symlink');
  const lockPath = path.join(directory, '.flowline-backup.lock');
  const lock = await open(lockPath, 'wx', 0o600).catch(error => { if (error.code === 'EEXIST') throw new Error('Another backup is running, or an interrupted run left .flowline-backup.lock; check before removing the lock'); throw error; });
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + '\n');
    const suffix = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
    const database = await backupDatabase(source, path.join(directory, `flowline-${suffix}.sqlite`));
    const fresh = await verifyBackup(database);
    // Nothing is deleted until a new complete backup has passed all checks.
    const complete = [], skipped = [], removed = [];
    for (const name of await readdir(directory)) {
      if (!ownedName.test(name)) continue;
      const candidate = path.join(directory, name.slice(0, -'.manifest.json'.length));
      if (candidate === database) continue;
      try { complete.push(await verifyBackup(candidate, { compatibility: false })); }
      catch { skipped.push(name); }
    }
    complete.sort((a, b) => Date.parse(b.metadata.createdAt) - Date.parse(a.metadata.createdAt) || b.database.localeCompare(a.database));
    for (const candidate of complete.slice(keep - 1)) {
      // Remove the commit marker first. An interruption leaves an incomplete
      // pair to inspect, never an apparently valid set with missing pieces.
      await unlink(candidate.manifest);
      await unlink(candidate.database);
      if (candidate.key) await unlink(candidate.key);
      removed.push(path.basename(candidate.database));
    }
    return { database: fresh.database, key: fresh.key, manifest: fresh.manifest, kept: Math.min(keep, complete.length + 1), removed, skipped };
  } finally { await lock.close(); await unlink(lockPath); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1 && !(args.length === 3 && args[1] === '--keep')) { console.error('Usage: node scripts/backup-rotate.mjs BACKUP_DIRECTORY [--keep 7]'); process.exitCode = 1; }
  else try {
    if (args[0].startsWith('-')) throw new Error('A backup directory is required');
    console.log(JSON.stringify(await backupAndRotate(path.resolve(process.env.FLOWLINE_DATA_DIR || 'data', 'flowline.sqlite'), args[0], { keep: args.length === 3 ? Number(args[2]) : 7 })));
  } catch (error) { console.error('Backup rotation failed: ' + error.message); process.exitCode = 1; }
}
