import { constants } from 'node:fs';
import { open, readFile, readdir, lstat } from 'node:fs/promises';
import { createHash, createDecipheriv } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const digestPattern = /^[a-f0-9]{64}$/;
export const manifestPath = database => database + '.manifest.json';

export async function regularFile(filename) {
  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('Backup files must be regular files, not links or devices');
    return file;
  } catch (error) { await file.close(); throw error; }
}

export async function fileDigest(filename) {
  const file = await regularFile(filename);
  try {
    const hash = createHash('sha256'), buffer = Buffer.alloc(64 * 1024);
    let bytes = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead)); bytes += bytesRead;
    }
    return { file: path.basename(filename), bytes, sha256: hash.digest('hex') };
  } finally { await file.close(); }
}

async function readSmallFile(filename, maximum) {
  const file = await regularFile(filename);
  try {
    const metadata = await file.stat();
    if (metadata.size > maximum) throw new Error('Backup metadata or key is too large');
    // Bound the allocation even if another process grows the file after stat.
    const bytes = Buffer.alloc(maximum + 1);
    const length = (await file.read(bytes, 0, bytes.length, 0)).bytesRead;
    if (length > maximum) throw new Error('Backup metadata or key is too large');
    return bytes.subarray(0, length);
  } finally { await file.close(); }
}

async function exists(filename) {
  try { await lstat(filename); return true; }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

/** Read-only integrity, version and encryption-key checks; never migrate a backup. */
export async function inspectDatabase(database, keyPath, { compatibility = true } = {}) {
  const file = await regularFile(database); await file.close();
  if (await exists(database + '-wal') || await exists(database + '-shm')) throw new Error('Expected a standalone backup, not an active SQLite database with WAL files');
  let key;
  if (keyPath) {
    key = await readSmallFile(keyPath, 32);
    if (key.length !== 32) { key.fill(0); throw new Error('Model encryption key must contain exactly 32 bytes'); }
  }
  let sqlite;
  try {
    sqlite = new DatabaseSync(pathToFileURL(database).href + '?immutable=1', { readOnly: true });
    const integrity = sqlite.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw new Error('Backup database integrity check failed');
    if (sqlite.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Backup database has invalid references');
    const tables = new Set(sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    if (!tables.has('flowline_schema_migrations')) throw new Error('Not a versioned Flowline database');
    const migrations = sqlite.prepare('SELECT name, checksum FROM flowline_schema_migrations ORDER BY name').all().map(row => ({ name: row.name, checksum: row.checksum }));
    if (!migrations.length) throw new Error('Backup has no Flowline schema migrations');
    if (compatibility) {
      const directory = path.join(root, 'drizzle');
      const known = (await readdir(directory)).filter(name => /^\d{4}_[a-z0-9_-]+\.sql$/.test(name)).sort();
      for (let index = 0; index < migrations.length; index++) {
        const migration = migrations[index];
        if (migration.name !== known[index]) throw new Error('Backup schema is newer than or incompatible with this Flowline version; use a compatible image');
        const checksum = createHash('sha256').update(await readFile(path.join(directory, migration.name))).digest('hex');
        if (migration.checksum !== checksum) throw new Error('Backup migration checksum differs from this Flowline version');
      }
    }
    let encryptedModels = 0;
    if (tables.has('flowline_model_settings')) {
      for (const row of sqlite.prepare('SELECT subject, api_key_encrypted FROM flowline_model_settings WHERE api_key_encrypted IS NOT NULL').all()) {
        if (!key) throw new Error('Model encryption key is missing; the database and key must be restored together');
        try {
          const [version, iv, ciphertext, tag, extra] = row.api_key_encrypted.split('.');
          if (version !== 'v1' || !iv || !ciphertext || !tag || extra !== undefined) throw new Error('Invalid ciphertext');
          const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
          decipher.setAAD(Buffer.from(row.subject)); decipher.setAuthTag(Buffer.from(tag, 'base64url'));
          const plaintext = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]);
          plaintext.fill(0); encryptedModels++;
        } catch { throw new Error('Model encryption key does not match the backup database'); }
      }
    }
    return { migrations, encryptedModels };
  } finally { key?.fill(0); sqlite?.close(); }
}

export async function describeBackup(database, keyPath, options) {
  const inspected = await inspectDatabase(database, keyPath, options);
  return {
    format: 'flowline-backup', formatVersion: 1,
    createdAt: new Date().toISOString(),
    appVersion: JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version,
    database: await fileDigest(database), modelKey: keyPath ? await fileDigest(keyPath) : null,
    migrations: inspected.migrations,
  };
}

function validEntry(entry, filename) {
  return entry && entry.file === path.basename(filename) && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0 && digestPattern.test(entry.sha256);
}

/** --legacy permits a missing manifest only. An existing corrupt manifest always fails. */
export async function verifyBackup(database, { legacy = false, compatibility = true } = {}) {
  database = path.resolve(database);
  const manifest = manifestPath(database), key = database + '.model-config-key';
  if (!(await exists(manifest))) {
    if (!legacy) throw new Error('Backup manifest is missing; use --legacy only for backups made by Flowline 1.2.2 or earlier');
    const keyPath = await exists(key) ? key : null;
    const metadata = await describeBackup(database, keyPath, { compatibility });
    return { database, key: keyPath, manifest: null, metadata, legacy: true };
  }
  let metadata;
  try { metadata = JSON.parse((await readSmallFile(manifest, 64 * 1024)).toString('utf8')); }
  catch (error) { throw new Error('Cannot read backup manifest: ' + error.message); }
  if (metadata.format !== 'flowline-backup' || metadata.formatVersion !== 1 || !Number.isFinite(Date.parse(metadata.createdAt)) || typeof metadata.appVersion !== 'string' || !Array.isArray(metadata.migrations)) throw new Error('Invalid or unsupported backup manifest');
  if (!validEntry(metadata.database, database) || (metadata.modelKey !== null && (!validEntry(metadata.modelKey, key) || metadata.modelKey.bytes !== 32))) throw new Error('Invalid backup file names, sizes or checksums');
  const keyPath = metadata.modelKey ? key : null;
  if (!keyPath && await exists(key)) throw new Error('Unexpected encryption key: the backup pair does not match its manifest');
  for (const [filename, expected] of [[database, metadata.database], ...(keyPath ? [[keyPath, metadata.modelKey]] : [])]) {
    const actual = await fileDigest(filename);
    if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256) throw new Error('Backup checksum mismatch: ' + path.basename(filename));
  }
  const inspected = await inspectDatabase(database, keyPath, { compatibility });
  if (JSON.stringify(inspected.migrations) !== JSON.stringify(metadata.migrations)) throw new Error('Backup schema does not match its manifest');
  return { database, key: keyPath, manifest, metadata, legacy: false };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), legacy = args.includes('--legacy'), positional = args.filter(arg => arg !== '--legacy');
  if (positional.length !== 1 || positional[0].startsWith('-')) { console.error('Usage: node scripts/backup-set.mjs backup.sqlite [--legacy]'); process.exitCode = 1; }
  else try { const result = await verifyBackup(positional[0], { legacy }); console.log(JSON.stringify({ ok: true, database: result.database, key: result.key, manifest: result.manifest, legacy: result.legacy, appVersion: result.metadata.appVersion })); }
  catch (error) { console.error('Backup verification failed: ' + error.message); process.exitCode = 1; }
}
