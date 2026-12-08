import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir, symlink, stat, unlink, copyFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../server/sqlite.mjs';
import { backupDatabase } from '../scripts/backup.mjs';
import { createModelSettings } from '../server/model-settings.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flowline-storage-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
const put = (db, subject, revision = 1) => db.prepare('INSERT INTO flowline_workspaces(subject,payload,revision,updated_at,write_token) VALUES(?,?,?,?,?)').bind(subject, JSON.stringify({ documents: [{ name: '小说大纲' }] }), revision, Date.now(), 'token');

test('SQLite migrations run once and private workspace survives closing and reopening', async t => {
  const directory = await fixture(t), filename = path.join(directory, 'flowline.sqlite');
  let db = openDatabase(filename);
  await db.batch([put(db, 'alice')]);
  const migrations = db.sqlite.prepare('SELECT COUNT(*) AS count FROM flowline_schema_migrations').get().count;
  assert.ok(migrations >= 3);
  assert.equal(db.sqlite.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  assert.equal(db.sqlite.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  assert.equal(db.sqlite.prepare('PRAGMA synchronous').get().synchronous, 2);
  await db.close();
  db = openDatabase(filename);
  assert.equal(db.sqlite.prepare('SELECT revision FROM flowline_workspaces WHERE subject=?').get('alice').revision, 1);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM flowline_schema_migrations').get().count, migrations);
  assert.equal((await stat(filename)).mode & 0o777, 0o600);
  await db.close();
});

test('Atomic batches rollback every mutation on constraint failure and queue keeps working', async t => {
  const directory = await fixture(t), db = openDatabase(path.join(directory, 'flowline.sqlite'));
  t.after(() => db.close());
  await assert.rejects(db.batch([put(db, 'alice'), put(db, 'alice')]), /UNIQUE/);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS count FROM flowline_workspaces').get().count, 0);
  await Promise.all([db.batch([put(db, 'alice')]), db.prepare('INSERT INTO flowline_collab_rooms(id,owner_subject,name,state,revision,created_at,updated_at,write_token) VALUES(?,?,?,?,?,?,?,?)').bind('room', 'alice', '大纲', new Uint8Array([1, 2, 3]).buffer, 1, 0, 0, 'token').run()]);
  assert.deepEqual([...db.sqlite.prepare('SELECT state FROM flowline_collab_rooms').get().state], [1, 2, 3]);
  await assert.rejects(db.prepare('INSERT INTO flowline_collab_members(room_id,subject,role,created_at) VALUES(?,?,?,?)').bind('missing', 'bob', 'viewer', 0).run(), /FOREIGN KEY/);
  const saving = db.batch([put(db, 'bob')]), closing = db.close();
  await saving; await closing;
  await assert.rejects(db.batch([]), /closing/);
  const reopened = openDatabase(path.join(directory, 'flowline.sqlite'));
  assert.equal(reopened.sqlite.prepare('SELECT COUNT(*) AS count FROM flowline_workspaces').get().count, 2);
  await reopened.close();
});

test('Migration failure rolls back schema and journal, then permits a corrected migration', async t => {
  const directory = await fixture(t), migrationsDir = path.join(directory, 'migrations'), filename = path.join(directory, 'broken.sqlite');
  await mkdir(migrationsDir);
  await writeFile(path.join(migrationsDir, '0000_fixture.sql'), 'CREATE TABLE example (id TEXT PRIMARY KEY); INSERT INTO missing_table VALUES(1);');
  assert.throws(() => openDatabase(filename, { migrationsDir }), /no such table/);
  const raw = new DatabaseSync(filename);
  assert.equal(raw.prepare("SELECT count(*) AS count FROM sqlite_master WHERE name='example'").get().count, 0);
  assert.equal(raw.prepare('SELECT COUNT(*) AS count FROM flowline_schema_migrations').get().count, 0);
  raw.close();
  await writeFile(path.join(migrationsDir, '0000_fixture.sql'), 'CREATE TABLE example (id TEXT PRIMARY KEY);');
  const repaired = openDatabase(filename, { migrationsDir });
  await repaired.close();
  await writeFile(path.join(migrationsDir, '0000_fixture.sql'), 'CREATE TABLE changed (id TEXT PRIMARY KEY);');
  assert.throws(() => openDatabase(filename, { migrationsDir }), /Applied migration has changed/);
});

test('Online backup includes committed WAL writes and restores private and collaboration records', async t => {
  const directory = await fixture(t), filename = path.join(directory, 'flowline.sqlite'), destination = path.join(directory, 'backups', 'snapshot.sqlite');
  const db = openDatabase(filename);
  t.after(() => db.close());
  db.sqlite.exec('PRAGMA wal_autocheckpoint=0');
  await db.batch([put(db, 'alice'), db.prepare('INSERT INTO flowline_collab_rooms(id,owner_subject,name,state,revision,created_at,updated_at,write_token) VALUES(?,?,?,?,?,?,?,?)').bind('room', 'alice', '伏笔图', new Uint8Array([7, 8, 9]), 2, 0, 0, 'token')]);
  assert.ok((await stat(filename + '-wal')).size > 0);
  assert.equal(await backupDatabase(filename, destination), destination);
  const restored = openDatabase(destination);
  assert.equal(restored.sqlite.prepare('SELECT revision FROM flowline_workspaces WHERE subject=?').get('alice').revision, 1);
  assert.deepEqual([...restored.sqlite.prepare('SELECT state FROM flowline_collab_rooms WHERE id=?').get('room').state], [7, 8, 9]);
  assert.equal((await stat(destination)).mode & 0o777, 0o600);
  await restored.close();
  await db.batch([put(db, 'bob')]);
  const backup = new DatabaseSync(destination, { readOnly: true });
  assert.equal(backup.prepare('SELECT COUNT(*) AS count FROM flowline_workspaces').get().count, 1);
  backup.close();
});

test('Backup refuses existing files, symlinks and source overwrite', async t => {
  const directory = await fixture(t), filename = path.join(directory, 'flowline.sqlite'), db = openDatabase(filename);
  t.after(() => db.close());
  const existing = path.join(directory, 'important.sqlite');
  await writeFile(existing, 'preserve me');
  await assert.rejects(backupDatabase(filename, existing), /EEXIST/);
  assert.equal(await readFile(existing, 'utf8'), 'preserve me');
  await assert.rejects(backupDatabase(filename, filename), /must differ/);
  const link = path.join(directory, 'link.sqlite');
  await symlink(filename, link);
  await assert.rejects(backupDatabase(filename, link), /EEXIST/);
  await assert.rejects(backupDatabase(link, path.join(directory, 'backup.sqlite')), /symlink/);
  await symlink(directory, path.join(directory, 'linked-directory'));
  await assert.rejects(backupDatabase(filename, path.join(directory, 'linked-directory', 'snapshot.sqlite')), /symlink/);
});

async function configuredModels(t) {
  const directory = await fixture(t), filename = path.join(directory, 'flowline.sqlite');
  const db = openDatabase(filename), subject = 'a'.repeat(64), secret = 'backup-fixture-key-not-a-real-secret';
  t.after(() => db.close());
  db.sqlite.prepare('INSERT INTO flowline_auth_users VALUES(?,?,?,?,?,?,?)').run(subject, 'author@example.test', 'Author', 'fixture-only', 'admin', 0, 0);
  const service = await createModelSettings({ db, dataDirectory: directory });
  const origin = 'http://localhost:4173';
  const response = await service.handle(new Request(origin + '/api/model-settings', {
    method: 'PUT', headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': subject },
    body: JSON.stringify({ expectedRevision: 0, mode: 'personal', baseUrl: 'https://model.example.test/v1', model: 'fixture-model', apiKey: secret }),
  }), { DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: { subject, name: 'Author', email: 'author@example.test', owner: true } });
  assert.equal(response.status, 200);
  return { directory, filename, db, subject, secret, keyfile: path.join(directory, 'model-config-key') };
}

test('Backup restores encrypted model settings using its private sidecar without the original data directory', async t => {
  const s = await configuredModels(t), destination = path.join(s.directory, 'backups', 'encrypted.sqlite');
  assert.equal(await backupDatabase(s.filename, destination), destination);
  const sidecar = destination + '.model-config-key';
  assert.deepEqual(await readFile(sidecar), await readFile(s.keyfile));
  assert.equal((await stat(sidecar)).mode & 0o777, 0o600);
  assert.equal((await readFile(destination)).includes(Buffer.from(s.secret)), false);
  const restoredDirectory = path.join(s.directory, 'restored');
  await mkdir(restoredDirectory);
  await copyFile(destination, path.join(restoredDirectory, 'flowline.sqlite'));
  await copyFile(sidecar, path.join(restoredDirectory, 'model-config-key'));
  await unlink(s.keyfile);
  const restored = openDatabase(path.join(restoredDirectory, 'flowline.sqlite'));
  try {
    const service = await createModelSettings({ db: restored, dataDirectory: restoredDirectory });
    const provider = await service.resolveProvider({ subject: s.subject, allowed: true, role: 'owner' });
    assert.equal(provider.source, 'personal');
    assert.equal(provider.config.key, s.secret);
    assert.equal(provider.config.model, 'fixture-model');
  } finally { await restored.close(); }
});

test('Backup fails closed for missing, invalid or symlinked encryption keys and removes only its partial output', async t => {
  const s = await configuredModels(t), destination = path.join(s.directory, 'missing-key.sqlite');
  const key = await readFile(s.keyfile);
  await unlink(s.keyfile);
  await assert.rejects(backupDatabase(s.filename, destination), /encryption key is missing/);
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  await assert.rejects(stat(destination + '.model-config-key'), { code: 'ENOENT' });
  await writeFile(s.keyfile, Buffer.alloc(31));
  await assert.rejects(backupDatabase(s.filename, destination), /exactly 32 bytes/);
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  await unlink(s.keyfile);
  const actualKey = path.join(s.directory, 'original-key');
  await writeFile(actualKey, key, { mode: 0o600 });
  await symlink(actualKey, s.keyfile);
  await assert.rejects(backupDatabase(s.filename, destination), /not a symlink/);
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  assert.deepEqual(await readFile(actualKey), key);
});

test('Backup never overwrites an existing sidecar or follows its symlink', async t => {
  const s = await configuredModels(t), destination = path.join(s.directory, 'collision.sqlite'), sidecar = destination + '.model-config-key';
  await writeFile(sidecar, 'preserve existing backup key');
  await assert.rejects(backupDatabase(s.filename, destination), { code: 'EEXIST' });
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  assert.equal(await readFile(sidecar, 'utf8'), 'preserve existing backup key');
  await unlink(sidecar);
  await symlink(s.keyfile, sidecar);
  const key = await readFile(s.keyfile);
  await assert.rejects(backupDatabase(s.filename, destination), { code: 'EEXIST' });
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  assert.deepEqual(await readFile(s.keyfile), key);
  assert.deepEqual(await readFile(sidecar), key);
});

test('An initialized but unconfigured installation still backs up its master key', async t => {
  const directory = await fixture(t), filename = path.join(directory, 'flowline.sqlite'), destination = path.join(directory, 'empty.sqlite');
  const db = openDatabase(filename); t.after(() => db.close());
  await createModelSettings({ db, dataDirectory: directory });
  await backupDatabase(filename, destination);
  assert.deepEqual(await readFile(destination + '.model-config-key'), await readFile(path.join(directory, 'model-config-key')));
});
