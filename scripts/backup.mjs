import { DatabaseSync, backup } from 'node:sqlite';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { describeBackup, manifestPath } from './backup-set.mjs';

async function readModelKey(source, required) {
  let file;
  try {
    // NONBLOCK avoids hanging on a FIFO; NOFOLLOW rejects dangling and live links.
    file = await open(path.join(path.dirname(source), 'model-config-key'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === 'ENOENT' && !required) return null;
    if (error.code === 'ENOENT') throw new Error('Model encryption key is missing; restore model-config-key before backing up encrypted model settings');
    throw new Error('Model encryption key must be a readable regular file, not a symlink');
  }
  try {
    const metadata = await file.stat();
    if (!metadata.isFile() || metadata.size !== 32) throw new Error('Model encryption key must contain exactly 32 bytes');
    const bytes = Buffer.alloc(32);
    if ((await file.read(bytes, 0, bytes.length, 0)).bytesRead !== 32) throw new Error('Model encryption key could not be read completely');
    return bytes;
  } finally { await file.close(); }
}

/** A consistent SQLite snapshot plus the private key needed to restore model settings. */
export async function backupDatabase(source, destination) {
  source = path.resolve(source); destination = path.resolve(destination);
  const sourceStat = await lstat(source);
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw new Error('Backup source must be a regular database file, not a symlink');
  const directory = path.dirname(destination);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const directoryStat = await lstat(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error('Backup directory must not be a symlink');
  if (await realpath(source) === path.join(await realpath(directory), path.basename(destination))) throw new Error('Backup destination must differ from the source database');

  // Exclusive creation rejects both existing backups and dangling symlinks.
  const reserved = await open(destination, 'wx', 0o600);
  await reserved.close();
  const keyDestination = destination + '.model-config-key';
  const manifestDestination = manifestPath(destination);
  let sqlite, keyCreated = false, manifestCreated = false, keyBytes;
  try {
    sqlite = new DatabaseSync(source, { readOnly: true });
    sqlite.exec('PRAGMA busy_timeout = 5000;');
    // Older Node releases (including 26.5) can leave the backup promise pending
    // when it is the only active request. Keep the loop awake until it settles.
    const wake = setInterval(() => {}, 25);
    try { await backup(sqlite, destination); } finally { clearInterval(wake); }
    const verification = new DatabaseSync(destination);
    let encryptedSettings = false;
    try {
      // A published snapshot is one self-contained file, with no WAL dependency.
      verification.exec('PRAGMA journal_mode = DELETE;');
      const rows = verification.prepare('PRAGMA quick_check').all();
      if (rows.length !== 1 || rows[0].quick_check !== 'ok') throw new Error('Backup integrity verification failed');
      if (verification.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flowline_model_settings'").all().length) {
        encryptedSettings = verification.prepare('SELECT 1 FROM flowline_model_settings WHERE api_key_encrypted IS NOT NULL LIMIT 1').all().length > 0;
      }
    } finally { verification.close(); }
    // The application creates this immutable key before writing any ciphertext.
    // Reading after the snapshot also covers a concurrent first configuration.
    keyBytes = await readModelKey(source, encryptedSettings);
    if (keyBytes) {
      const keyFile = await open(keyDestination, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
      keyCreated = true;
      try { await keyFile.writeFile(keyBytes); await keyFile.sync(); } finally { await keyFile.close(); }
    } else {
      try { await lstat(keyDestination); throw new Error('Backup encryption key sidecar already exists'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const file = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await file.sync(); } finally { await file.close(); }
    // The manifest is the commit marker: incomplete pairs are never rotated or restored.
    const metadata = await describeBackup(destination, keyBytes ? keyDestination : null);
    const manifestFile = await open(manifestDestination, 'wx', 0o600);
    manifestCreated = true;
    try { await manifestFile.writeFile(JSON.stringify(metadata, null, 2) + '\n'); await manifestFile.sync(); } finally { await manifestFile.close(); }
    const folder = await open(directory, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { await folder.sync(); } finally { await folder.close(); }
    return destination;
  } catch (error) {
    await unlink(destination).catch(() => {});
    if (keyCreated) await unlink(keyDestination).catch(() => {});
    if (manifestCreated) await unlink(manifestDestination).catch(() => {});
    throw error;
  } finally { keyBytes?.fill(0); sqlite?.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), json = args.includes('--json'), positional = args.filter(arg => arg !== '--json');
  const dataDirectory = path.resolve(process.env.FLOWLINE_DATA_DIR || 'data');
  const source = path.join(dataDirectory, 'flowline.sqlite');
  const suffix = new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8);
  const destination = positional[0] || path.join(dataDirectory, 'backups', `flowline-${suffix}.sqlite`);
  if (positional.length > 1 || positional.some(arg => arg.startsWith('-'))) { console.error('Usage: node scripts/backup.mjs [destination.sqlite] [--json]'); process.exitCode = 1; }
  else {
    try {
      const snapshot = await backupDatabase(source, destination);
      const sidecar = snapshot + '.model-config-key';
      const hasKey = await lstat(sidecar).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
      if (json) console.log(JSON.stringify({ database: snapshot, key: hasKey ? sidecar : null, manifest: manifestPath(snapshot) }));
      else { console.log(`Backup verified: ${snapshot}`); if (hasKey) console.log(`Encryption key backup: ${sidecar}`); console.log(`Backup manifest: ${manifestPath(snapshot)}`); }
    }
    catch (error) { console.error(`Backup failed: ${error.message}`); process.exitCode = 1; }
  }
}
