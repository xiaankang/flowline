import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { openDatabase } from '../server/sqlite.mjs';
import { createWorkspaceStorage, WORKSPACE_LIMITS } from '../server/workspace.mjs';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { createDiagram, createNode, createEdge, clone } from '../dist/model.js';

const owner = { subject: 'a'.repeat(64), owner: true, name: 'Owner', email: 'owner@example.test' };
const other = { subject: 'b'.repeat(64), owner: true, name: 'Other', email: 'other@example.test' };
const empty = () => ({ version: 1, documents: [], templates: [], currentId: null });
const workspace = (...documents) => ({ version: 1, documents, templates: [], currentId: documents[0]?.id || null });
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-workspace-'));
  let db = openDatabase(path.join(directory, 'data.sqlite')), now = 1_800_000_000_000;
  let storage = createWorkspaceStorage({ db, now: () => now });
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  return {
    get db() { return db; },
    handle(request, user = owner) { return storage.handle(request, { DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: user }); },
    tick(ms = 1) { now += ms; },
    async reopen() { await db.close(); db = openDatabase(path.join(directory, 'data.sqlite')); storage = createWorkspaceStorage({ db, now: () => now }); },
    async call(route = '/api/workspace', { user = owner, method = 'GET', body, headers = {}, status = 200 } = {}) {
      const request = new Request('http://localhost' + route, { method, headers: { Origin: 'http://localhost', 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': user?.subject || '', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const response = await storage.handle(request, { DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: user });
      const data = await response.json();
      if (status !== null) assert.equal(response.status, status, JSON.stringify(data));
      return { response, data, status: response.status };
    },
    async save(value, expectedRevision = 0, options = {}) { return this.call('/api/workspace', { method: 'PUT', body: { workspace: value, expectedRevision }, ...options }); },
  };
}

test('workspace rejects non-object JSON bodies without changing the revision', async t => {
  const s = await fixture(t);
  for (const method of ['PATCH', 'PUT']) {
    for (const body of [null, false, 0, '', []]) {
      const result = await s.call('/api/workspace', { method, body, status: 400 });
      assert.equal(result.data.error.code, 'invalid_request');
    }
  }
  const { data } = await s.call();
  assert.equal(data.revision, 0);
  assert.deepEqual(data.workspace, empty());
});

test('legacy account migration is atomic, idempotent and durable without rewriting the migration source', async t => {
  const s = await fixture(t), before = workspace(createDiagram('mind'));
  s.db.sqlite.prepare('INSERT INTO flowline_workspaces(subject,payload,revision,updated_at,write_token) VALUES(?,?,?,?,?)').run(owner.subject, JSON.stringify(before), 8, 1_700_000_000_000, 'legacy');
  const first = (await s.call()).data;
  assert.deepEqual(first.workspace, before); assert.equal(first.revision, 8); assert.equal(first.capabilities.incremental, true);
  assert.equal(first.limits.workspaceBytes, 32 * 1024 * 1024);
  await s.call();
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_document_versions').get().n, before.documents.length);
  const after = clone(before); after.documents[0].nodes[0].label = '迁移后可编辑';
  await s.save(after, 8);
  await s.reopen();
  assert.deepEqual((await s.call()).data.workspace, after);
  assert.deepEqual(JSON.parse(s.db.sqlite.prepare('SELECT payload FROM flowline_workspaces WHERE subject=?').get(owner.subject).payload), before);
  const versions = (await s.call('/api/workspace/history/' + before.currentId)).data.versions;
  assert.equal(versions.length, 2);
  assert.equal((await s.call(`/api/workspace/history/${before.currentId}/${versions[1].id}`)).data.document.nodes[0].label, before.documents[0].nodes[0].label);
});

test('multi MiB workspace uses document deltas and lightweight acknowledgements, with unchanged files untouched', async t => {
  const s = await fixture(t);
  const documents = Array.from({ length: 3 }, () => {
    const document = createDiagram('flow'); document.edges = [];
    document.nodes = Array.from({ length: 600 }, (_, i) => createNode('rect', i, i, { label: 'x'.repeat(2000) }));
    return document;
  });
  const before = workspace(...documents);
  assert.ok(Buffer.byteLength(JSON.stringify(before)) > 3 * 1024 * 1024);
  await s.save(before);
  const original = s.db.sqlite.prepare('SELECT updated_at FROM flowline_workspace_documents WHERE subject=? AND document_id=?').get(owner.subject, documents[1].id);
  s.tick(); const changed = clone(documents[0]); changed.name = '只改这一份文件';
  const result = await s.call('/api/workspace', { method: 'PATCH', body: { expectedRevision: 1, changes: { upsertDocuments: [changed] } } });
  assert.deepEqual(result.data, { revision: 2 }); assert.ok(JSON.stringify(result.data).length < 100);
  assert.deepEqual(s.db.sqlite.prepare('SELECT updated_at FROM flowline_workspace_documents WHERE subject=? AND document_id=?').get(owner.subject, documents[1].id), original);
  assert.equal((await s.call('/api/workspace/history/' + documents[1].id)).data.versions.length, 1);
  assert.equal((await s.call()).data.workspace.documents[0].name, changed.name);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_workspaces').get().n, 0);
});

test('save, history preview, restore, delete, trash restore and permanent removal remain account scoped', async t => {
  const s = await fixture(t), first = createDiagram('mind');
  await s.save(workspace(first));
  const edited = clone(first); edited.nodes[0].label = '已编辑'; s.tick(); await s.save(workspace(edited), 1);
  const versions = (await s.call('/api/workspace/history/' + first.id)).data.versions;
  assert.equal(versions.length, 2);
  const preview = (await s.call(`/api/workspace/history/${first.id}/${versions[1].id}`)).data;
  assert.deepEqual(preview.document, first);
  // Restoration follows the same normal save CAS and itself records a version.
  await s.save(workspace(preview.document), 2);
  assert.equal((await s.call('/api/workspace/history/' + first.id)).data.versions.length, 3);
  await s.save(empty(), 3);
  const trash = (await s.call('/api/workspace/trash')).data;
  assert.equal(trash.documents.length, 1); assert.equal(trash.retention.days, 30);
  const detail = (await s.call('/api/workspace/trash/' + first.id)).data;
  assert.deepEqual(detail.document, first);
  await s.call('/api/workspace/history/' + first.id, { user: other, status: 404 });
  await s.call(`/api/workspace/history/${first.id}/${versions[1].id}`, { user: other, status: 404 });
  await s.call('/api/workspace/trash/' + first.id, { user: other, status: 404 });
  await s.call('/api/workspace/trash/' + first.id, { user: other, method: 'DELETE', body: { expectedDeletionToken: detail.deletionToken }, status: 404 });
  await s.call('/api/workspace/trash', { user: other, headers: { 'X-Flowline-Workspace-Owner': owner.subject }, status: 409 });
  await s.save(workspace(detail.document), 4);
  assert.deepEqual((await s.call('/api/workspace/trash')).data.documents, []);
  s.tick(); await s.save(empty(), 5);
  await s.call('/api/workspace/trash/' + first.id, { method: 'DELETE', body: { expectedDeletionToken: detail.deletionToken }, status: 409 });
  const latest = (await s.call('/api/workspace/trash/' + first.id)).data;
  await s.call('/api/workspace/trash/' + first.id, { method: 'DELETE', body: { expectedDeletionToken: latest.deletionToken } });
  assert.equal((await s.call()).data.revision, 6);
  await s.call('/api/workspace/history/' + first.id, { status: 404 });
});

test('CAS races and storage errors cannot partially change index, history or trash', async t => {
  const s = await fixture(t), initial = workspace(createDiagram('flow'));
  await s.save(initial);
  const left = clone(initial), right = clone(initial); left.documents[0].name = 'L'; right.documents[0].name = 'R';
  const race = await Promise.all([left, right].map(value => s.save(value, 1, { status: null })));
  assert.deepEqual(race.map(result => result.status).sort(), [200, 409]);
  const accepted = (await s.call()).data;
  assert.equal((await s.call('/api/workspace/history/' + initial.currentId)).data.versions.length, 2);
  s.db.sqlite.exec("CREATE TRIGGER fail_trash BEFORE INSERT ON flowline_workspace_trash BEGIN SELECT RAISE(ABORT,'fixture storage fault'); END;");
  await s.save(empty(), 2, { status: 503 });
  assert.deepEqual((await s.call()).data.workspace, accepted.workspace); assert.equal((await s.call()).data.revision, 2);
  assert.deepEqual((await s.call('/api/workspace/trash')).data.documents, []);
  s.db.sqlite.exec('DROP TRIGGER fail_trash');
  await s.save(empty(), 2);
  assert.equal((await s.call()).data.revision, 3);
});

test('history count and trash expiry are bounded, while trash capacity rejects deletion without losing the source', async t => {
  const s = await fixture(t), document = createDiagram('flow');
  await s.save(workspace(document));
  for (let i = 1; i <= 55; i++) { document.name = 'Version ' + i; s.tick(); await s.save(workspace(document), i); }
  assert.equal((await s.call('/api/workspace/history/' + document.id)).data.versions.length, WORKSPACE_LIMITS.historyPerDocument);
  const another = createDiagram('mind'); await s.save(workspace(document, another), 56);
  await s.save(workspace(another), 57);
  s.db.sqlite.prepare('UPDATE flowline_workspace_trash SET bytes=? WHERE subject=? AND document_id=?').run(WORKSPACE_LIMITS.trashBytes, owner.subject, document.id);
  const rejected = await s.save(empty(), 58, { status: 413 }); assert.equal(rejected.data.error.code, 'trash_full');
  assert.equal((await s.call()).data.revision, 58); assert.equal((await s.call()).data.workspace.documents[0].id, another.id);
  assert.equal((await s.call('/api/workspace/trash')).data.documents.length, 1);
  s.tick(30 * 86_400_000 + 1);
  assert.deepEqual((await s.call('/api/workspace/trash')).data.documents, []);
  await s.call('/api/workspace/history/' + document.id, { status: 404 });
  await s.save(empty(), 58);
});

test('incremental validation is atomic and respects server limits, membership, CSRF and rate control', async t => {
  const s = await fixture(t), document = createDiagram('flow');
  await s.save(workspace(document));
  const route = '/api/workspace', patch = changes => ({ method: 'PATCH', body: { expectedRevision: 1, changes }, status: 400 });
  await s.call(route, patch({ upsertDocuments: [{ ...document, owner: owner.subject }] }));
  await s.call(route, patch({ deleteDocumentIds: ['missing'] }));
  await s.call(route, patch({ upsertDocuments: [document], deleteDocumentIds: [document.id] }));
  await s.call(route, patch({ documentOrder: [] }));
  await s.call(route, patch({ currentId: 'missing' }));
  const oversized = clone(document); oversized.edges = []; oversized.nodes = Array.from({ length: 600 }, (_, i) => createNode('rect', i, 0, { label: '大'.repeat(2000) }));
  const tooBig = await s.call(route, { ...patch({ upsertDocuments: [oversized] }), status: 413 }); assert.equal(tooBig.data.error.code, 'document_too_large');
  await s.call(route, { ...patch({}), status: 403, headers: { Origin: 'http://evil.test' } });
  await s.call('/api/workspace/trash', { user: null, status: 401 });
  const member = { ...other, owner: false };
  s.db.sqlite.prepare("INSERT INTO flowline_members VALUES(?,?,?,'member','',0,0,'fixture')").run(member.subject, member.name, member.email);
  await s.call('/api/workspace/trash', { user: member });
  s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(member.subject);
  await s.call('/api/workspace/trash', { user: member, status: 403 });
  const minute = Math.floor(1_800_000_000_000 / 60000);
  s.db.sqlite.prepare('UPDATE flowline_workspace_write_limits SET requests=120 WHERE subject=? AND minute=?').run(owner.subject, minute);
  const limited = await s.call(route, { ...patch({}), status: 429 }); assert.ok(Number(limited.response.headers.get('Retry-After')) > 0);
  assert.equal((await s.call()).data.revision, 1); assert.deepEqual((await s.call()).data.workspace, workspace(document));
});

test('real cloud client negotiates incremental saves and recovers a committed PATCH with lost response', async t => {
  const s = await fixture(t), methods = []; let loseResponse = true;
  const client = createCloudWorkspace({ debounceMs: 60000, autoRetryDelays: [], fetchImpl: async (url, options) => {
    methods.push(options.method);
    const result = await s.call(url, { method: options.method, ...(options.body ? { body: JSON.parse(options.body) } : {}), headers: options.headers, status: null });
    if (options.method === 'PATCH' && loseResponse) { loseResponse = false; throw new TypeError('fixture response lost'); }
    return new Response(JSON.stringify(result.data), { status: result.status, headers: result.response.headers });
  } });
  t.after(() => client.reset());
  await client.load({ ...owner, authenticated: true, allowed: true, role: 'owner' });
  assert.equal(client.getCapabilities().history, true);
  const value = workspace(createDiagram('mind')); client.enqueue(value);
  await assert.rejects(client.flush()); assert.equal(client.hasPending(), true);
  await client.retry(); assert.equal(client.hasPending(), false); assert.deepEqual(client.getSnapshot(), value);
  assert.equal(client.getRevision(), 1); assert.deepEqual(methods, ['GET', 'PATCH', 'GET']);
  const edited = clone(value); edited.documents[0].nodes[0].label = '可撤销'; client.enqueue(edited); await client.flush();
  client.enqueue(value); await client.flush();
  assert.deepEqual((await s.call()).data.workspace, value);
  assert.equal((await s.call('/api/workspace/history/' + value.currentId)).data.versions.length, 3);
  client.reset(); assert.equal(client.getCapabilities().history, false);
});

test('incremental metadata, reorder and deletions preserve untouched payloads and enforce aggregate capacity', async t => {
  const s = await fixture(t), a = createDiagram('flow'), b = createDiagram('mind'), c = createDiagram('flow');
  await s.save(workspace(a, b));
  await s.call('/api/workspace', { method: 'PATCH', body: { expectedRevision: 1, changes: { upsertDocuments: [c], deleteDocumentIds: [a.id], documentOrder: [c.id, b.id], currentId: c.id } } });
  assert.deepEqual((await s.call()).data.workspace, workspace(c, b));
  assert.equal((await s.call('/api/workspace/trash')).data.documents[0].id, a.id);
  await s.call('/api/workspace', { method: 'PATCH', body: { expectedRevision: 2, changes: { documentOrder: [b.id, c.id], currentId: b.id } } });
  assert.deepEqual((await s.call()).data.workspace, workspace(b, c));
  assert.equal((await s.call('/api/workspace/history/' + b.id)).data.versions.length, 1);
  // Existing validated rows contribute to aggregate capacity without fetching
  // their full payload on every incremental update.
  s.db.sqlite.prepare('UPDATE flowline_workspace_documents SET bytes=? WHERE subject=? AND document_id=?').run(WORKSPACE_LIMITS.workspaceBytes, owner.subject, b.id);
  const failure = await s.call('/api/workspace', { method: 'PATCH', body: { expectedRevision: 3, changes: { upsertDocuments: [{ ...c, name: 'would exceed account quota' }] } }, status: 413 });
  assert.equal(failure.data.error.code, 'workspace_too_large'); assert.equal((await s.call()).data.revision, 3);
});

test('membership revoked during an uploaded mutation is rechecked before atomic storage', async t => {
  const s = await fixture(t), member = { ...other, owner: false };
  s.db.sqlite.prepare("INSERT INTO flowline_members VALUES(?,?,?,'member','',0,0,'fixture')").run(member.subject, member.name, member.email);
  await s.call('/api/workspace', { user: member });
  let controller;
  const body = new ReadableStream({ start(value) { controller = value; } });
  const request = new Request('http://localhost/api/workspace', { method: 'PATCH', duplex: 'half', body, headers: { Origin: 'http://localhost', 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': member.subject } });
  const saving = s.handle(request, member);
  await new Promise(resolve => setImmediate(resolve));
  s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(member.subject);
  const diagram = createDiagram('flow');
  controller.enqueue(new TextEncoder().encode(JSON.stringify({ expectedRevision: 0, changes: { upsertDocuments: [diagram], currentId: diagram.id } }))); controller.close();
  const response = await saving; assert.equal(response.status, 403);
  assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_workspace_state WHERE subject=?').get(member.subject).revision, 0);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_workspace_documents WHERE subject=?').get(member.subject).n, 0);
});

test('trash-full refusal restores the client confirmed file and can be resolved by purging an existing trash item', async t => {
  const s = await fixture(t), a = createDiagram('flow'), b = createDiagram('mind');
  await s.save(workspace(a, b)); await s.save(workspace(b), 1);
  s.db.sqlite.prepare('UPDATE flowline_workspace_trash SET bytes=? WHERE subject=? AND document_id=?').run(WORKSPACE_LIMITS.trashBytes, owner.subject, a.id);
  const client = createCloudWorkspace({ debounceMs: 60000, autoRetryDelays: [], fetchImpl: async (url, options) => {
    const result = await s.call(url, { method: options.method, ...(options.body ? { body: JSON.parse(options.body) } : {}), headers: options.headers, status: null });
    return new Response(JSON.stringify(result.data), { status: result.status, headers: result.response.headers });
  } });
  t.after(() => client.reset());
  await client.load({ ...owner, authenticated: true, allowed: true, role: 'owner' });
  client.enqueue(empty()); await assert.rejects(client.flush(), error => error.code === 'trash_full');
  assert.equal(client.getError().discardable, true);
  assert.deepEqual(client.discardRejected().workspace, workspace(b));
  await client.flush();
  const trash = (await s.call('/api/workspace/trash/' + a.id)).data;
  await s.call('/api/workspace/trash/' + a.id, { method: 'DELETE', body: { expectedDeletionToken: trash.deletionToken } });
  client.enqueue(empty()); await client.flush();
  assert.equal(client.getRevision(), 3); assert.deepEqual((await s.call()).data.workspace, empty());
  assert.equal((await s.call('/api/workspace/trash')).data.documents[0].id, b.id);
});

test('permanent trash deletion is fenced by a unique incarnation even when timestamps are identical', async t => {
  const s = await fixture(t), document = createDiagram('flow');
  await s.save(workspace(document)); await s.save(empty(), 1);
  const stale = (await s.call('/api/workspace/trash/' + document.id)).data;
  assert.equal(typeof stale.deletionToken, 'string'); assert.ok(stale.deletionToken.length > 0);
  await s.save(workspace(document), 2); await s.save(empty(), 3);
  const current = (await s.call('/api/workspace/trash/' + document.id)).data;
  assert.equal(stale.deletedAt, current.deletedAt); assert.notEqual(stale.deletionToken, current.deletionToken);
  await s.call('/api/workspace/trash/' + document.id, { method: 'DELETE', body: { expectedDeletedAt: stale.deletedAt }, status: 400 });
  await s.call('/api/workspace/trash/' + document.id, { method: 'DELETE', body: { expectedDeletionToken: stale.deletionToken, expectedDeletedAt: stale.deletedAt }, status: 409 });
  assert.deepEqual((await s.call('/api/workspace/trash/' + document.id)).data.document, document);
  assert.ok((await s.call('/api/workspace/history/' + document.id)).data.versions.length > 0);
  const listing = (await s.call('/api/workspace/trash')).data.documents;
  assert.equal(listing[0].deletionToken, current.deletionToken);
  await s.call('/api/workspace/trash/' + document.id, { method: 'DELETE', body: { expectedDeletionToken: current.deletionToken } });
  await s.call('/api/workspace/trash/' + document.id, { status: 404 });
});

test('additive trash-token migration preserves existing trash payloads and assigns stable unique fences', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-trash-migration-'));
  const migrations = path.join(directory, 'migrations'), filename = path.join(directory, 'data.sqlite');
  let db;
  t.after(async () => { await db?.close(); await rm(directory, { recursive: true, force: true }); });
  await mkdir(migrations);
  const source = new URL('../drizzle/', import.meta.url);
  for (const name of await readdir(source)) if (/^000[0-5]_.*\.sql$/.test(name)) await copyFile(new URL(name, source), path.join(migrations, name));
  db = openDatabase(filename, { migrationsDir: migrations });
  db.sqlite.prepare('INSERT INTO flowline_workspace_state VALUES(?,0,?,NULL,?,0)').run(owner.subject, '[]', '[]');
  const documents = [createDiagram('flow'), createDiagram('mind')];
  for (const document of documents) {
    const payload = JSON.stringify(document);
    db.sqlite.prepare('INSERT INTO flowline_workspace_trash(subject,document_id,name,kind,node_count,edge_count,payload,bytes,deleted_at) VALUES(?,?,?,?,?,?,?,?,?)').run(owner.subject, document.id, document.name, document.kind, document.nodes.length, document.edges.length, payload, Buffer.byteLength(payload), 1_800_000_000_000);
  }
  await db.close(); db = openDatabase(filename);
  const rows = db.sqlite.prepare('SELECT document_id,payload,delete_token FROM flowline_workspace_trash ORDER BY document_id').all();
  assert.equal(rows.length, 2); assert.equal(new Set(rows.map(row => row.delete_token)).size, 2);
  for (const row of rows) { assert.match(row.delete_token, /^[a-f0-9]{32}$/); assert.deepEqual(JSON.parse(row.payload), documents.find(document => document.id === row.document_id)); }
  await db.close(); db = openDatabase(filename);
  assert.deepEqual(db.sqlite.prepare('SELECT document_id,payload,delete_token FROM flowline_workspace_trash ORDER BY document_id').all(), rows);
});

function largeDiagram() {
  const doc = createDiagram('blank');
  for (let i = 0; i < 160; i++) doc.nodes.push(createNode('rect', i * 12, 44, { label: '步骤' + i }));
  doc.edges.push(createEdge(doc.nodes[0].id, doc.nodes[1].id, { autoRoute: true, label: '下一步' }));
  return doc;
}

test('document delta replaces complete rows by ID and archives the exact reconstructed snapshot', async t => {
  const s = await fixture(t), doc = largeDiagram(), untouched = createDiagram('mind');
  await s.save(workspace(untouched, doc));
  assert.equal((await s.call()).data.capabilities.documentDelta, true);
  const after = clone(doc);
  after.name = '修订稿';
  after.updatedAt = '2026-12-16T00:05:00.000Z';
  after.nodes.at(-1).label = '结束';
  after.nodes[0].x = 0.5;
  delete after.edges[0].autoRoute;
  after.edges[0].target = after.nodes.at(-1).id;
  const delta = { id: doc.id, name: after.name, updatedAt: after.updatedAt, nodes: [after.nodes.at(-1), after.nodes[0]], edges: after.edges };
  const write = { method: 'PATCH', body: { expectedRevision: 1, changes: { documentDelta: delta, currentId: doc.id } } };
  assert.deepEqual((await s.call('/api/workspace', write)).data, { revision: 2 });
  await s.call('/api/workspace', { ...write, status: 409 });
  await s.reopen();
  assert.deepEqual((await s.call()).data.workspace, { ...workspace(untouched, after), currentId: doc.id });
  const history = '/api/workspace/history/' + doc.id;
  const { versions } = (await s.call(history)).data;
  assert.equal(versions.length, 2);
  assert.deepEqual((await s.call(history + '/' + versions[0].id)).data.document, after);
  assert.deepEqual((await s.call(history + '/' + versions[1].id)).data.document, doc);
});

test('document delta rejects malformed, foreign, ambiguous and over-limit changes without partial writes', async t => {
  const s = await fixture(t), doc = largeDiagram();
  await s.save(workspace(doc));
  await s.save(workspace(createDiagram('mind')), 0, { user: other });
  const {id, name, updatedAt} = doc;
  const node = {...doc.nodes[0], label:'修正'}, valid = {id, name, updatedAt, nodes:[node], edges:[]};
  const patch = (documentDelta, extras = {}, {expectedRevision = 1, ...options} = {}) => s.call('/api/workspace', {
    method:'PATCH', body:{expectedRevision, changes:{documentDelta,...extras}}, status:400, ...options
  });
  await patch(valid, {}, { user: other });
  await patch(valid, {}, { headers:{'X-Flowline-Workspace-Owner':other.subject}, status:409 });
  for (const bad of [null, [], {}, {...valid, id:'missing'}, {...valid,updatedAt:null}, {...valid,name:null},
    {...valid, owner:other.subject}, {...valid,nodes:null}, {...valid,nodes:[node,node]},
    {...valid,nodes:[{id:node.id, label:'missing fields'}]}, {...valid,nodes:[{...node,owner:owner.subject}]},
    {...valid,nodes:[{...node, id:'absent'}]}, {...valid,nodes:[{...node, parentId:node.id}]},
    {...valid,edges:[{...doc.edges[0],source:'absent'}]}, {...valid,edges:[{...doc.edges[0],id:node.id}]}]) await patch(bad);
  for (const otherChange of [{upsertDocuments:[doc]},{deleteDocumentIds:[id]},{templates:[]},{documentOrder:[id]},{currentId:'absent'}]) await patch(valid,otherChange);
  const full = largeDiagram();
  full.nodes.push(...largeDiagram().nodes);
  full.nodes.slice(0,165).forEach(n => {n.label='图'.repeat(4000);});
  await s.save(workspace(full), 1);
  const nodes = full.nodes.slice(165,180).map(n => ({...n, label:'图'.repeat(4000)}));
  const rejected = await patch({id:full.id,name:full.name,updatedAt:full.updatedAt,edges:[],nodes},{},{expectedRevision:2,status:413});
  assert.equal(rejected.data.error.code,'document_too_large');
  assert.deepEqual((await s.call()).data.workspace,workspace(full));
  assert.equal((await s.call()).data.revision,2);
  assert.equal((await s.call('/api/workspace/history/' + id)).data.versions.length,1);
});

function connectWorkspace(t, s, intercept) {
  const attempts = [];
  const client = createCloudWorkspace({ debounceMs:60000, autoRetryDelays:[], fetchImpl:async (url, init) => {
    const {method, headers} = init, body = init.body && JSON.parse(init.body);
    const call = {method, body, bytes:init.body && Buffer.byteLength(init.body)};
    attempts.push(call);
    const send = async () => {
      const result = await s.call(url,{ method, body, headers, status:null });
      return new Response(JSON.stringify(result.data), {status:result.status, headers:result.response.headers});
    };
    return intercept ? intercept(call,send) : send();
  }});
  t.after(() => client.reset());
  return {client, attempts, load:() => client.load({...owner,authenticated:true,allowed:true,role:'owner'})};
}

test('large edit transfers only changed node/edge rows and uses full snapshots for structural edits', async t => {
  const s = await fixture(t), doc = largeDiagram();
  const {client, attempts, load} = connectWorkspace(t,s);
  await s.save(workspace(createDiagram('mind'),doc)); await load();
  assert.equal(client.getCapabilities().documentDelta, true);
  doc.name = '新名称'; doc.nodes[23].x += 5; doc.edges[0].label = '复核';
  client.enqueueDocument(doc); await client.flush();
  const {body,bytes} = attempts[1];
  assert.ok(bytes < 1500);
  assert.deepEqual(body.changes, {documentDelta:{id:doc.id, name:doc.name, updatedAt:doc.updatedAt, nodes:[doc.nodes[23]], edges:doc.edges},currentId:doc.id});
  for (const change of [() => {doc.nodes.reverse();}, () => doc.nodes.push(createNode('rect',2,2)),
    () => doc.nodes.pop(), () => {for(const n of doc.nodes)n.x++;}, () => {doc.edges=[];}]) {
    change();client.enqueueDocument(doc);await client.flush();
    assert.deepEqual(attempts.at(-1).body.changes.upsertDocuments,[doc]);
    assert.deepEqual((await s.call()).data.workspace,client.getSnapshot());
  }
});

for (const failure of ['upload','reply','restart','concurrent edit','interrupted again','undo']) {
  test('document delta retries against the original version after ' + failure, async t => {
    const s = await fixture(t), doc = largeDiagram();
    await s.save(workspace(doc));
    let count=0;
    const {client,attempts,load} = connectWorkspace(t,s,async (call,send) => {
      if(call.method !== 'PATCH' || ++count > (failure==='interrupted again'?2:1)) return send();
      if(['reply','restart','undo'].includes(failure)) await send();
      throw new TypeError('connection interrupted');
    });
    await load();
    const changed=clone(doc); changed.nodes[0].label='待同步';
    client.enqueueDocument(changed);await assert.rejects(client.flush(),{code:'network_error'});
    assert.ok(attempts.at(-1).body.changes.documentDelta);assert.equal(client.hasPending(),true);
    if(failure==='concurrent edit') {
      doc.nodes[1].label='另一窗口';await s.save(workspace(doc),1);
      await assert.rejects(client.retry(),{code:'revision_conflict'});
      assert.deepEqual(client.getRecovery(),workspace(changed));
      assert.deepEqual((await s.call()).data.workspace,workspace(doc));
      return;
    }
    if(failure==='restart') await s.reopen();
    if(failure==='undo') client.enqueueDocument(doc);
    if(failure==='interrupted again') await assert.rejects(client.retry(),{code:'network_error'});
    await client.retry();
    if(failure!=='undo') assert.deepEqual(attempts[1].body,attempts[2].body);
    if(['upload','reply'].includes(failure)) assert.deepEqual(attempts.map(x=>x.method),['GET','PATCH','PATCH']);
    if(failure==='restart') assert.deepEqual(attempts.map(x=>x.method),['GET','PATCH','PATCH','GET']);
    assert.equal(client.hasPending(),false);
    assert.equal(client.getRevision(),failure==='undo'?3:2);
    assert.deepEqual((await s.call()).data.workspace,workspace(failure==='undo'?doc:changed));
    assert.equal((await s.call('/api/workspace/history/'+doc.id)).data.versions.length,failure==='undo'?3:2);
  });
}

test('a retry receipt only confirms the identical delta at its exact account and next revision',async t=>{
  const s=await fixture(t),doc=largeDiagram(), route='/api/workspace';
  const {id,name,updatedAt}=doc;
  const body={expectedRevision:1,changes:{documentDelta:{id,name,updatedAt,nodes:[{...doc.nodes[0],label:'已确认'}],edges:[]}}};
  const original={body,method:'PATCH'}, retry={...original,headers:{'X-Flowline-Retry-Delta':'1'}};
  await s.save(workspace(doc));await s.save(workspace(doc),0,{user:other});await s.save(workspace(doc),1,{user:other});
  await s.call(route,original);
  await s.call(route,{...original,status:409});
  await s.call(route,{...retry,user:other,status:409});
  const different=clone(body);different.changes.documentDelta.nodes[0].label='另一版';
  await s.call(route,{...retry,body:different,status:409});
  assert.deepEqual((await s.call(route,retry)).data,{revision:2});
  assert.equal((await s.call(route+'/history/'+id)).data.versions.length,2);
  await s.save(workspace(doc),2);
  await s.call(route,{...retry,status:409});
  assert.deepEqual((await s.call()).data.workspace,workspace(doc));
});
