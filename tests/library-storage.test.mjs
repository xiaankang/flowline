import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../server/sqlite.mjs';
import { createLibraryStorage } from '../server/library.mjs';
import { createWorkspaceStorage } from '../server/workspace.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { createDiagram, clone } from '../dist/model.js';

const alice = { subject: 'a'.repeat(64), owner: false, name: 'Alice', email: 'alice@example.test' };
const bob = { subject: 'b'.repeat(64), owner: false, name: 'Bob', email: 'bob@example.test' };
const admin = { subject: 'c'.repeat(64), owner: true, name: 'Admin', email: 'admin@example.test' };
const ROOT = '/api/library', origin = 'http://localhost';
const workspace = (...documents) => ({ version: 1, documents, templates: [], currentId: documents[0]?.id || null });
const request = (route, { user = alice, method = 'GET', body, headers = {} } = {}) => new Request(origin + route, { method, headers: { Origin: origin, 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': user?.subject || '', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
async function decoded(response, expected = 200) {
  const data = await response.json(); assert.equal(response.headers.get('Cache-Control'), 'no-store');
  if (expected !== null) assert.equal(response.status, expected, JSON.stringify(data));
  return { data, status: response.status, response };
}
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-library-')), filename = path.join(directory, 'data.sqlite');
  let db = openDatabase(filename), now = 1800000000000, library = createLibraryStorage({ db, now: () => now }), storage = createWorkspaceStorage({ db, now: () => now });
  for (const u of [alice, bob]) db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(u.subject, u.name, u.email, 'member', '', now, now, 'fixture');
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  const env = user => ({ DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: user });
  return {
    get db() { return db; }, get now() { return now; }, env,
    tick(ms = 1) { now += ms; },
    async reopen() { await db.close(); db = openDatabase(filename); library = createLibraryStorage({ db, now: () => now }); storage = createWorkspaceStorage({ db, now: () => now }); },
    handle(req, user = alice) { return library.handle(req, env(user)); },
    async call(route = ROOT, options = {}) { return decoded(await library.handle(request(route, options), env(options.user === undefined ? alice : options.user)), options.status === undefined ? 200 : options.status); },
    async save(value, expectedRevision = 0, user = alice) { return decoded(await storage.handle(request('/api/workspace', { user, method: 'PUT', body: { expectedRevision, workspace: value } }), env(user))); },
    async privateGet(user = alice) { return decoded(await storage.handle(request('/api/workspace', { user }), env(user))); },
    async collab(route = '/api/collab/rooms', options = {}) { return decoded(await handleCollabRequest(request(route, options), env(options.user || alice), { now: () => now }), options.status === undefined ? 200 : options.status); },
    async collection(name = '我的作品集', expectedRevision = 0, user = alice, id = crypto.randomUUID()) { return this.call(ROOT + '/collections', { user, method: 'POST', body: { id, name, expectedRevision }, status: 201 }); },
    async place(kind, documentId, collectionId, expectedRevision, options = {}) { return this.call(ROOT + '/placements', { method: 'PUT', body: { kind, documentId, collectionId, expectedRevision }, ...options }); },
  };
}

test('private collections persist separately and old workspace saves cannot erase classification', async t => {
  const s = await fixture(t), doc = createDiagram('mind');
  assert.deepEqual((await s.call()).data, { revision: 0, collections: [], placements: [] });
  await s.save(workspace(doc));
  const created = (await s.collection('  第一卷  ')).data, id = created.collections[0].id;
  assert.equal(created.revision, 1); assert.equal(created.collections[0].name, '第一卷'); assert.ok(created.collections[0].createdAt);
  const placed = (await s.place('private', doc.id, id, 1)).data;
  assert.deepEqual(placed.placements, [{ kind: 'private', documentId: doc.id, collectionId: id }]);
  const edited = clone(doc); edited.nodes[0].label = '旧版客户端继续保存';
  await s.save(workspace(edited), 1); await s.reopen();
  assert.deepEqual((await s.call()).data, placed); assert.deepEqual((await s.privateGet()).data.workspace, workspace(edited));
  s.tick(); const renamed = (await s.call(ROOT + '/collections/' + id, { method: 'PATCH', body: { name: '新卷名', expectedRevision: 2 } })).data;
  assert.equal(renamed.revision, 3); assert.notEqual(renamed.collections[0].updatedAt, renamed.collections[0].createdAt);
  const cleared = (await s.place('private', doc.id, null, 3)).data; assert.equal(cleared.revision, 4); assert.deepEqual(cleared.placements, []);
  assert.deepEqual((await s.privateGet()).data.workspace, workspace(edited));
});

test('classification is account scoped, including equal collection UUIDs and private document IDs', async t => {
  const s = await fixture(t), a = createDiagram('flow'), b = clone(a); b.name = 'Bob 的同 ID 私人作品';
  await s.save(workspace(a)); await s.save(workspace(b), 0, bob);
  const collectionId = crypto.randomUUID(); await s.collection('Alice 集合', 0, alice, collectionId); await s.collection('Bob 集合', 0, bob, collectionId);
  await s.place('private', a.id, collectionId, 1);
  assert.deepEqual((await s.call(ROOT, { user: bob })).data.placements, []);
  await s.place('private', b.id, collectionId, 1, { user: bob });
  const foreign = createDiagram('mind'); await s.save(workspace(a, foreign), 1);
  const denied = await s.place('private', foreign.id, collectionId, 2, { user: bob, status: 403 }); assert.equal(denied.data.error.code, 'document_access_denied');
  await s.place('private', foreign.id, null, 2, { user: bob, status: 403 });
  await s.call(ROOT, { user: bob, headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
  const deleted = (await s.call(ROOT + '/collections/' + collectionId, { method: 'DELETE', body: { expectedRevision: 2 } })).data;
  assert.deepEqual(deleted.collections, []); assert.deepEqual(deleted.placements, []);
  assert.equal((await s.call(ROOT, { user: bob })).data.collections[0].name, 'Bob 集合');
  assert.deepEqual((await s.privateGet()).data.workspace, workspace(a, foreign)); assert.deepEqual((await s.privateGet(bob)).data.workspace, workspace(b));
});

test('collaboration viewer can privately classify without changing ACL and revocation/trash hide but preserve placement', async t => {
  const s = await fixture(t), diagram = createDiagram('flow');
  const created = (await s.collab('/api/collab/rooms', { method: 'POST', body: { diagram }, status: 201 })).data, base = '/api/collab/rooms/' + created.room.id;
  await s.collab(base + '/members', { method: 'PUT', body: { email: bob.email, role: 'viewer' } });
  const collection = (await s.collection('Bob 只读资料', 0, bob)).data.collections[0];
  const placed = (await s.place('collab', created.room.id, collection.id, 1, { user: bob })).data;
  assert.equal((await s.collab(base, { user: bob })).data.room.role, 'viewer');
  assert.deepEqual((await s.call()).data.placements, []);
  const administrator = (await s.collection('Admin 分类', 0, admin)).data.collections[0];
  await s.place('collab', created.room.id, administrator.id, 1, { user: admin, status: 403 });
  await s.collab(base + '/members/' + bob.subject, { method: 'DELETE' });
  assert.deepEqual((await s.call(ROOT, { user: bob })).data.placements, []);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_library_placements WHERE subject=?').get(bob.subject).n, 1);
  await s.place('collab', created.room.id, null, 2, { user: bob, status: 403 });
  await s.collab(base + '/members', { method: 'PUT', body: { email: bob.email, role: 'viewer' } });
  assert.deepEqual((await s.call(ROOT, { user: bob })).data, placed);
  const trash = (await s.collab(base, { method: 'DELETE', body: { expectedRevision: 1, expectedGeneration: 1 } })).data;
  assert.deepEqual((await s.call(ROOT, { user: bob })).data.placements, []);
  await s.place('collab', created.room.id, collection.id, 2, { user: bob, status: 403 });
  await s.collab(base + '/restore', { method: 'POST', body: { deletionToken: trash.deletionToken } });
  assert.deepEqual((await s.call(ROOT, { user: bob })).data, placed);
  await s.call(ROOT + '/collections/' + collection.id, { user: bob, method: 'DELETE', body: { expectedRevision: 2 } });
  assert.equal((await s.collab(base, { user: bob })).data.room.role, 'viewer');
  assert.equal((await s.collab(base)).data.room.id, created.room.id);
});

test('private trash and restored content retain classification without exposing deleted work', async t => {
  const s = await fixture(t), doc = createDiagram('mind'); await s.save(workspace(doc));
  const collection = (await s.collection()).data.collections[0]; const placed = (await s.place('private', doc.id, collection.id, 1)).data;
  await s.save(workspace(), 1);
  assert.deepEqual((await s.call()).data.placements, []); await s.place('private', doc.id, collection.id, 2, { status: 403 });
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_library_placements').get().n, 1);
  await s.save(workspace(doc), 2); assert.deepEqual((await s.call()).data, placed);
});

test('concurrent metadata writes use a single CAS and storage failure rolls back relationships, revision and rate budget', async t => {
  const s = await fixture(t), doc = createDiagram('flow'); await s.save(workspace(doc));
  const result = await Promise.all(['Left', 'Right'].map(name => s.call(ROOT + '/collections', { method: 'POST', body: { id: crypto.randomUUID(), name, expectedRevision: 0 }, status: null })));
  assert.deepEqual(result.map(r => r.status).sort(), [201, 409]);
  const before = (await s.call()).data, id = before.collections[0].id;
  assert.equal(before.collections.length, 1); assert.equal(before.revision, 1);
  s.db.sqlite.exec("CREATE TRIGGER fail_library BEFORE UPDATE ON flowline_library_state BEGIN SELECT RAISE(ABORT,'SYNTHETIC_PRIVATE_STORAGE_ERROR'); END;");
  const failed = await s.place('private', doc.id, id, 1, { status: 503 }); assert.ok(!JSON.stringify(failed.data).includes('SYNTHETIC'));
  assert.deepEqual((await s.call()).data, before); assert.equal(s.db.sqlite.prepare('SELECT requests FROM flowline_library_write_limits WHERE subject=?').get(alice.subject).requests, 1);
  s.db.sqlite.exec('DROP TRIGGER fail_library'); await s.place('private', doc.id, id, 1);
  const accepted = (await s.call()).data;
  await s.call(ROOT + '/collections/' + id, { method: 'DELETE', body: { expectedRevision: 1 }, status: 409 });
  assert.deepEqual((await s.call()).data, accepted);
});

test('membership and collaboration access are rechecked after body upload before classifying', async t => {
  for (const mode of ['member', 'room']) {
    const s = await fixture(t), diagram = createDiagram('mind');
    const room = (await s.collab('/api/collab/rooms', { method: 'POST', body: { diagram }, status: 201 })).data.room;
    await s.collab('/api/collab/rooms/' + room.id + '/members', { method: 'PUT', body: { email: bob.email, role: 'viewer' } });
    const collection = (await s.collection('待上传归类', 0, bob)).data.collections[0];
    const req = request(ROOT + '/placements', { user: bob, method: 'PUT', body: { kind: 'collab', documentId: room.id, collectionId: collection.id, expectedRevision: 1 } });
    const source = req.body, originalGetReader = source.getReader.bind(source); let release, reading;
    const ready = new Promise(resolve => { reading = resolve; }), gate = new Promise(resolve => { release = resolve; });
    source.getReader = () => { const reader = originalGetReader(); return { async read() { reading(); await gate; return reader.read(); }, cancel: () => reader.cancel(), releaseLock: () => reader.releaseLock() }; };
    const pending = s.handle(req, bob); await ready;
    if (mode === 'member') s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(bob.subject);
    else s.db.sqlite.prepare('DELETE FROM flowline_collab_members WHERE room_id=? AND subject=?').run(room.id, bob.subject);
    release(); const denied = await decoded(await pending, 403);
    assert.equal(denied.data.error.code, mode === 'member' ? 'membership_required' : 'document_access_denied');
    assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_library_state WHERE subject=?').get(bob.subject).revision, 1);
    assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_library_placements WHERE subject=?').get(bob.subject).n, 0);
  }
});

test('names, body limits and route/identity boundaries reject invalid writes without initializing metadata', async t => {
  const s = await fixture(t), id = crypto.randomUUID();
  for (const body of [null, [], {}, { id: [id], name: '合法名称', expectedRevision: 0 }, { id, name: ' ', expectedRevision: 0 }, { id, name: '字'.repeat(61), expectedRevision: 0 }, { id, name: 'a\nb', expectedRevision: 0 }, { id, name: 'a\0b', expectedRevision: 0 }, { id, name: '合法名称', expectedRevision: -1 }, { id, name: '合法名称', expectedRevision: 0, subject: bob.subject }]) {
    await s.call(ROOT + '/collections', { method: 'POST', body, status: 400 });
  }
  await s.call(ROOT, { user: null, status: 401 });
  await s.call(ROOT + '?subject=' + bob.subject, { status: 400 });
  await s.call(ROOT + '/collections/' + id + '/extra', { status: 404 });
  await s.call(ROOT + '/collections', { method: 'GET', status: 405 });
  await s.call(ROOT + '/collections', { method: 'POST', body: { id, name: 'x', expectedRevision: 0 }, headers: { Origin: 'https://evil.invalid' }, status: 403 });
  await s.call(ROOT + '/collections', { method: 'POST', body: { id, name: 'x', expectedRevision: 0 }, headers: { 'Content-Type': 'text/plain' }, status: 415 });
  await s.call(ROOT + '/collections', { method: 'POST', body: { id, name: 'x'.repeat(5000), expectedRevision: 0 }, status: 413 });
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_library_state').get().n, 0);
  const emoji = (await s.collection('📕'.repeat(60), 0, alice, id.toUpperCase())).data;
  assert.equal(emoji.collections[0].id, id); assert.equal([...emoji.collections[0].name].length, 60);
});

test('collection limit and missing/cross-account destination cannot damage existing placement', async t => {
  const s = await fixture(t), doc = createDiagram('flow'); await s.save(workspace(doc));
  let latest;
  for (let i = 0; i < 100; i++) latest = (await s.collection('作品集 ' + i, i)).data;
  await s.call(ROOT + '/collections', { method: 'POST', body: { id: crypto.randomUUID(), name: '第101个', expectedRevision: 100 }, status: 409 });
  const first = latest.collections[0].id; await s.place('private', doc.id, first, 100);
  const foreign = (await s.collection('他人作品集', 0, bob)).data.collections[0].id;
  await s.place('private', doc.id, foreign, 101, { status: 404 });
  assert.equal((await s.call()).data.placements[0].collectionId, first);
  await s.call(ROOT + '/collections/' + foreign, { method: 'DELETE', body: { expectedRevision: 101 }, status: 404 });
  assert.equal((await s.call()).data.revision, 101);
});

test('per-account and global mutation quotas reject atomically and count the post-upload minute', async t => {
  for (const scope of [alice.subject, 'global']) {
    const s = await fixture(t), minute = Math.floor(s.now / 60000);
    s.db.sqlite.prepare('INSERT INTO flowline_library_write_limits VALUES(?,?,?)').run(scope, minute, scope === 'global' ? 1000 : 120);
    const result = await s.call(ROOT + '/collections', { method: 'POST', body: { id: crypto.randomUUID(), name: '被限流', expectedRevision: 0 }, status: 429 });
    assert.equal(result.data.error.code, 'library_rate_limited'); assert.ok(Number(result.response.headers.get('Retry-After')) > 0);
    assert.deepEqual((await s.call()).data, { revision: 0, collections: [], placements: [] });
    s.tick(60000); await s.collection('下一分钟成功');
  }
});

test('legacy workspace placement needs no destructive migration and survives later document-store migration', async t => {
  const s = await fixture(t), doc = createDiagram('mind'), before = JSON.stringify(workspace(doc));
  s.db.sqlite.prepare('INSERT INTO flowline_workspaces(subject,payload,revision,updated_at,write_token) VALUES(?,?,?,?,?)').run(alice.subject, before, 7, s.now, 'legacy');
  const collection = (await s.collection('迁移前归类')).data.collections[0]; const placed = (await s.place('private', doc.id, collection.id, 1)).data;
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_workspace_state').get().n, 0);
  assert.equal(s.db.sqlite.prepare('SELECT payload FROM flowline_workspaces').get().payload, before);
  assert.deepEqual((await s.privateGet()).data.workspace, workspace(doc));
  assert.deepEqual((await s.call()).data, placed); assert.equal((await s.privateGet()).data.revision, 7);
});

test('upgrading pre-library database preserves existing workspace and collaboration bytes and applied migration checksums', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-library-upgrade-')), migrationsDir = path.join(directory, 'old-migrations'), filename = path.join(directory, 'db.sqlite');
  await mkdir(migrationsDir); const source = new URL('../drizzle/', import.meta.url);
  for (const file of (await readdir(source)).filter(name => /^000[0-7]_.*\.sql$/.test(name))) await copyFile(new URL(file, source), path.join(migrationsDir, file));
  let db = openDatabase(filename, { migrationsDir });
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  const payload = JSON.stringify(workspace(createDiagram('mind'))), state = new Uint8Array([1, 2, 3]);
  db.sqlite.prepare('INSERT INTO flowline_workspaces(subject,payload,revision,updated_at,write_token) VALUES(?,?,?,?,?)').run(alice.subject, payload, 4, 1234567890, 'old');
  db.sqlite.prepare('INSERT INTO flowline_collab_rooms(id,owner_subject,name,state,revision,created_at,updated_at,write_token) VALUES(?,?,?,?,?,?,?,?)').run(crypto.randomUUID(), alice.subject, '已有协作内容', state, 9, 1234567890, 1234567890, 'old');
  const checksums = db.sqlite.prepare('SELECT name,checksum FROM flowline_schema_migrations ORDER BY name').all(); await db.close(); db = openDatabase(filename);
  assert.equal(db.sqlite.prepare('SELECT payload FROM flowline_workspaces').get().payload, payload);
  assert.deepEqual([...db.sqlite.prepare('SELECT state FROM flowline_collab_rooms').get().state], [...state]);
  assert.deepEqual(db.sqlite.prepare("SELECT name,checksum FROM flowline_schema_migrations WHERE name<'0008' ORDER BY name").all(), checksums);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_library_state').get().n, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) n FROM flowline_schema_migrations WHERE name='0008_library.sql'").get().n, 1);
});


test('clock correction cannot return a collection update time preceding its creation time', async t => {
  const s = await fixture(t), created = (await s.collection('初始名称')).data.collections[0];
  s.tick(-10000);
  const updated = (await s.call(ROOT + '/collections/' + created.id, { method: 'PATCH', body: { name: '时钟校准后仍可改名', expectedRevision: 1 } })).data;
  assert.equal(updated.revision, 2); assert.equal(updated.collections[0].updatedAt, created.createdAt);
  assert.equal(updated.collections[0].name, '时钟校准后仍可改名');
});
