import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, stat, lstat, unlink, mkdir, symlink, readdir, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DatabaseSync, backup as sqliteBackup } from 'node:sqlite';
import { openDatabase } from '../server/sqlite.mjs';
import { createModelSettings } from '../server/model-settings.mjs';
import { backupDatabase } from '../scripts/backup.mjs';
import { verifyBackup, fileDigest, manifestPath } from '../scripts/backup-set.mjs';
import { restoreBackup } from '../scripts/restore.mjs';
import { backupAndRotate } from '../scripts/backup-rotate.mjs';
import { runRestoreDrill } from '../scripts/restore-drill.mjs';

async function fixture(t, { model = true } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-backup-test-'));
  const source = path.join(directory, 'source', 'flowline.sqlite'), subject = 'a'.repeat(64);
  const db = openDatabase(source);
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  db.sqlite.prepare('INSERT INTO flowline_auth_users VALUES(?,?,?,?,?,?,?)').run(subject, 'backup@example.test', 'Backup', 'fixture-password-hash', 'admin', 0, 0);
  db.sqlite.prepare('INSERT INTO flowline_workspaces VALUES(?,?,?,?,?)').run(subject, JSON.stringify({ marker: 'committed before snapshot' }), 1, 0, 'fixture-token');
  if (model) {
    const service = await createModelSettings({ db, dataDirectory: path.dirname(source) });
    const response = await service.handle(new Request('http://localhost:4173/api/model-settings', { method: 'PUT', headers: { Origin: 'http://localhost:4173', 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': subject }, body: JSON.stringify({ expectedRevision: 0, mode: 'personal', baseUrl: 'https://fixture.example.test/v1', model: 'fixture', apiKey: 'synthetic-backup-secret' }) }), { DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: { subject, name: 'Backup', email: 'backup@example.test', owner: true } });
    assert.equal(response.status, 200);
  }
  const backup = path.join(directory, 'backups', 'snapshot.sqlite');
  return { directory, source, subject, db, backup, destination: path.join(directory, 'restored') };
}
async function absent(filename) { await assert.rejects(lstat(filename), { code: 'ENOENT' }); }
async function updateManifest(database, change) {
  const filename = manifestPath(database), metadata = JSON.parse(await readFile(filename, 'utf8'));
  await change(metadata); await writeFile(filename, JSON.stringify(metadata));
}

test('verified backup is a private, self-contained set and restores to a new directory', async t => {
  const f = await fixture(t);
  await backupDatabase(f.source, f.backup);
  const verified = await verifyBackup(f.backup);
  assert.equal(verified.metadata.formatVersion, 1); assert.ok(verified.metadata.migrations.length >= 10);
  assert.ok(!JSON.stringify(verified.metadata).includes('synthetic-backup-secret'));
  assert.ok(!JSON.stringify(verified.metadata).includes(f.subject));
  for (const file of [verified.database, verified.key, verified.manifest]) assert.equal((await stat(file)).mode & 0o777, 0o600);
  await absent(f.backup + '-wal'); await absent(f.backup + '-shm');
  // Changes after the online snapshot do not leak into the restored state.
  f.db.sqlite.prepare('UPDATE flowline_workspaces SET revision=2').run();
  const result = await restoreBackup(f.backup, f.destination);
  assert.equal((await stat(f.destination)).mode & 0o777, 0o700);
  assert.equal((await stat(result.database)).mode & 0o777, 0o600);
  assert.equal((await stat(result.key)).mode & 0o777, 0o600);
  const restored = openDatabase(result.database);
  try { assert.equal(restored.sqlite.prepare('SELECT revision FROM flowline_workspaces').get().revision, 1); }
  finally { await restored.close(); }
});

test('corrupt database, missing key and mismatched key all fail before creating a restore directory', async t => {
  const f = await fixture(t); await backupDatabase(f.source, f.backup);
  const database = await readFile(f.backup), key = f.backup + '.model-config-key', originalKey = await readFile(key);
  await writeFile(f.backup, Buffer.concat([database, Buffer.from('corruption')]));
  await assert.rejects(restoreBackup(f.backup, f.destination), /checksum mismatch/); await absent(f.destination);
  await writeFile(f.backup, database); await unlink(key);
  await assert.rejects(restoreBackup(f.backup, f.destination), /ENOENT/); await absent(f.destination);
  await writeFile(key, randomBytes(32));
  await assert.rejects(verifyBackup(f.backup), /checksum mismatch/);
  // Even a newly computed checksum cannot disguise a key from a different instance.
  await updateManifest(f.backup, async metadata => { metadata.modelKey = await fileDigest(key); });
  await assert.rejects(restoreBackup(f.backup, f.destination), /does not match/); await absent(f.destination);
  await writeFile(key, originalKey);
});

test('legacy restores are explicit and never bypass an existing invalid manifest', async t => {
  const f = await fixture(t); await backupDatabase(f.source, f.backup);
  const manifest = await readFile(manifestPath(f.backup));
  await unlink(manifestPath(f.backup));
  await assert.rejects(restoreBackup(f.backup, f.destination), /manifest is missing/);
  assert.equal((await verifyBackup(f.backup, { legacy: true })).legacy, true);
  assert.equal((await restoreBackup(f.backup, f.destination, { legacy: true })).legacy, true);
  await writeFile(manifestPath(f.backup), '{bad');
  await assert.rejects(verifyBackup(f.backup, { legacy: true }), /manifest/);
  await writeFile(manifestPath(f.backup), manifest);
  await updateManifest(f.backup, metadata => { metadata.database.file = '../flowline.sqlite'; });
  await assert.rejects(verifyBackup(f.backup), /file names/);
});

test('legacy WAL-mode snapshots remain self-contained when copied and verified without their original directory', async t => {
  const f = await fixture(t); await mkdir(path.dirname(f.backup));
  const wake = setInterval(() => {}, 25);
  try { await sqliteBackup(f.db.sqlite, f.backup); } finally { clearInterval(wake); }
  // This reproduces v1.2.2: its read-only quick_check leaves WAL/SHM files.
  const previousVerification = new DatabaseSync(f.backup, { readOnly: true });
  assert.equal(previousVerification.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(previousVerification.prepare('PRAGMA quick_check').get().quick_check, 'ok'); previousVerification.close();
  const portable = path.join(f.directory, 'copied-old-backup'); await mkdir(portable);
  const copied = path.join(portable, 'old.sqlite');
  await copyFile(f.backup, copied);
  await copyFile(path.join(path.dirname(f.source), 'model-config-key'), copied + '.model-config-key');
  assert.equal((await verifyBackup(copied, { legacy: true })).legacy, true);
  assert.deepEqual((await readdir(portable)).sort(), ['old.sqlite', 'old.sqlite.model-config-key']);
  const restored = await restoreBackup(copied, f.destination, { legacy: true });
  const db = openDatabase(restored.database);
  try { assert.equal(db.sqlite.prepare('SELECT revision FROM flowline_workspaces').get().revision, 1); }
  finally { await db.close(); }
});

test('restore refuses existing/live destinations and symlinked database, key or parent', async t => {
  const f = await fixture(t); await backupDatabase(f.source, f.backup);
  await assert.rejects(restoreBackup(f.backup, path.dirname(f.source)), /EEXIST/);
  assert.equal(f.db.sqlite.prepare('SELECT revision FROM flowline_workspaces').get().revision, 1);
  await mkdir(f.destination);
  await assert.rejects(restoreBackup(f.backup, f.destination), /EEXIST/);
  assert.deepEqual(await readdir(f.destination), []);
  const parentLink = path.join(f.directory, 'linked-parent'); await symlink(f.directory, parentLink);
  await assert.rejects(restoreBackup(f.backup, path.join(parentLink, 'new')), /symlink/);
  const targetLink = path.join(f.directory, 'linked-destination'); await symlink(f.destination, targetLink);
  await assert.rejects(restoreBackup(f.backup, targetLink), /EEXIST/);
  const key = f.backup + '.model-config-key'; await unlink(key); await symlink(path.join(path.dirname(f.source), 'model-config-key'), key);
  await assert.rejects(verifyBackup(f.backup), /ELOOP/);
  await unlink(key); await copyFile(path.join(path.dirname(f.source), 'model-config-key'), key);
  await unlink(f.backup); await symlink(f.source, f.backup);
  await assert.rejects(verifyBackup(f.backup), /ELOOP/);
});

test('future or edited schema migrations and active WAL input are rejected before restore', async t => {
  const f = await fixture(t); await backupDatabase(f.source, f.backup);
  const sql = new DatabaseSync(f.backup);
  sql.prepare('INSERT INTO flowline_schema_migrations VALUES(?,?,?)').run('9999_future.sql', '0'.repeat(64), Date.now());
  sql.close();
  await updateManifest(f.backup, async metadata => { metadata.database = await fileDigest(f.backup); });
  await assert.rejects(restoreBackup(f.backup, f.destination), /newer than or incompatible/); await absent(f.destination);
  // Explicit legacy input must also be a completed online backup, never live files.
  await assert.rejects(verifyBackup(f.source, { legacy: true }), /active SQLite/);
});

test('backup publication failure removes only this attempt, preserving existing marker and key', async t => {
  const f = await fixture(t); await mkdir(path.dirname(f.backup));
  await writeFile(manifestPath(f.backup), 'previous marker');
  await assert.rejects(backupDatabase(f.source, f.backup), /EEXIST/);
  await absent(f.backup); await absent(f.backup + '.model-config-key');
  assert.equal(await readFile(manifestPath(f.backup), 'utf8'), 'previous marker');
  const plain = await fixture(t, { model: false }); await mkdir(path.dirname(plain.backup));
  await writeFile(plain.backup + '.model-config-key', 'keep unrelated key');
  await assert.rejects(backupDatabase(plain.source, plain.backup), /sidecar already exists/);
  await absent(plain.backup);
  assert.equal(await readFile(plain.backup + '.model-config-key', 'utf8'), 'keep unrelated key');
});

test('rotation retains N valid pairs, ignores foreign/incomplete/corrupt files, and never prunes after failed backup', async t => {
  const f = await fixture(t), directory = path.dirname(f.backup);
  const first = await backupAndRotate(f.source, directory, { keep: 2 });
  const second = await backupAndRotate(f.source, directory, { keep: 2 });
  await writeFile(path.join(directory, 'unrelated.sqlite'), 'preserve');
  const partial = path.join(directory, 'flowline-2020-01-01T00-00-00-000Z-aaaaaaaa.sqlite');
  await writeFile(partial, 'interrupted snapshot');
  const corrupt = path.join(directory, 'flowline-2020-01-01T00-00-00-000Z-bbbbbbbb.sqlite.manifest.json');
  await writeFile(corrupt, '{}');
  const third = await backupAndRotate(f.source, directory, { keep: 2 });
  assert.deepEqual(third.removed, [path.basename(first.database)]);
  for (const file of [first.database, first.key, first.manifest]) await absent(file);
  await verifyBackup(second.database); await verifyBackup(third.database);
  assert.deepEqual(third.skipped, [path.basename(corrupt)]);
  assert.equal(await readFile(partial, 'utf8'), 'interrupted snapshot');
  const before = (await readdir(directory)).sort();
  await unlink(path.join(path.dirname(f.source), 'model-config-key'));
  await assert.rejects(backupAndRotate(f.source, directory, { keep: 1 }), /key is missing/);
  assert.deepEqual((await readdir(directory)).sort(), before);
  await writeFile(path.join(directory, '.flowline-backup.lock'), 'interrupted process');
  await assert.rejects(backupAndRotate(f.source, directory), /Another backup/);
  assert.equal(await readFile(path.join(directory, '.flowline-backup.lock'), 'utf8'), 'interrupted process');
});

test('recovery drill restores accounts, private work, collections, collaboration permissions and model decryption through real HTTP', async () => {
  const result = await runRestoreDrill();
  assert.equal(result.ok, true); assert.equal(result.checks.length, 8);
});
