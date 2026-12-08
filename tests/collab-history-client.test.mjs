import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { createCollabClient } from '../dist/collab-client.js';
import { createDiagram, createNode } from '../dist/model.js';
const ORIGIN = 'https://flowline.invalid', ROOT = '/api/collab/rooms';
const clone = value => JSON.parse(JSON.stringify(value));
async function setup(t) {
  const db = sqliteD1(), clients = [], subjects = {};
  const hooks = { beforeSnapshotWrite: null, afterSnapshotResponse: null, beforeHistoryWrite: null }, snapshotResponses = [], historyResponses = [];
  const time = 20000 * 86400000 + 120000;
  const env = { DB: db, FLOWLINE_OWNER_EMAIL_HASH: await hashOwnerEmail('site-owner@example.invalid') };
  t.after(() => { clients.forEach(client => client.reset()); db.close(); });
  for (const user of ['alice', 'bob']) {
    subjects[user] = await hashAccountSubject(user);
    db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(subjects[user], user, `${user}@example.invalid`, 'member', '', time, time, 'fixture');
  }
  async function api(user, url, options = {}) {
    const headers = new Headers(options.headers);
    headers.set('Origin', ORIGIN); headers.set('Sec-Fetch-Site', 'same-origin');
    headers.set('oai-authenticated-user-id', user);
    headers.set('oai-authenticated-user-email', `${user}@example.invalid`);
    headers.set('X-Flowline-Workspace-Owner', subjects[user]);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    const body = options.body ? JSON.parse(options.body) : null;
    const guarded = user === 'alice' && (body?.snapshotRevision !== undefined || body?.historyRevision !== undefined);
    const history = body?.historyRevision !== undefined;
    const guardedDb = guarded ? { prepare: sql => db.prepare(sql), async batch(statements) {
      const hookName = history ? 'beforeHistoryWrite' : 'beforeSnapshotWrite';
      if (hooks[hookName] && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) {
        const beforeWrite = hooks[hookName]; hooks[hookName] = null;
        // Run the peer write after the snapshot preflight read and before its atomic CAS.
        await beforeWrite();
      }
      return db.batch(statements);
    } } : db;
    const response = await handleCollabRequest(new Request(ORIGIN + url, { ...options, headers }), { ...env, DB: guardedDb }, { now: () => time });
    if (guarded) {
      (history ? historyResponses : snapshotResponses).push(response.status);
      if (!history && hooks.afterSnapshotResponse) {
        const afterResponse = hooks.afterSnapshotResponse; hooks.afterSnapshotResponse = null;
        await afterResponse(response);
      }
    }
    return response;
  }
  async function json(user, url, method = 'GET', body) {
    const response = await api(user, url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const result = await response.json(); assert.ok(response.ok, `${response.status}: ${JSON.stringify(result)}`); return result;
  }
  const original = createDiagram('blank');
  original.nodes = [createNode('rect', 0, 0, { id: 'existing', label: '原始节点' })];
  const created = await json('alice', ROOT, 'POST', { diagram: original }), id = created.room.id;
  await json('alice', `${ROOT}/${id}/members`, 'PUT', { email: 'bob@example.invalid', role: 'editor' });
  function client(user, options = {}) {
    const statuses = [];
    const value = createCollabClient({ pollMs: 1000000, ...options,
      getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }),
      fetchImpl: (url, init) => api(user, url, init),
      onStatus: (state, message) => statuses.push({ state, message }),
    });
    clients.push(value); return { value, statuses };
  }
  return { id, client, hooks, snapshotResponses, historyResponses, json, api };
}

const edit = (client, mutate) => { const base = client.getDoc(), next = clone(base); mutate(next); client.commit(base, next); };
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
async function pair(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fixture = await setup(t), a = fixture.client('alice').value, b = fixture.client('bob').value;
  await a.load(fixture.id); await b.load(fixture.id); return { ...fixture, a, b };
}
async function storedVersion(s) {
  const { versions } = await s.json('alice', `${ROOT}/${s.id}/history`);
  const oldest = versions.at(-1);
  return (await s.json('alice', `${ROOT}/${s.id}/history/${oldest.id}`)).document;
}

test('persisted collaboration history restores as one undo step and remains editable across two clients', async t => {
  const s = await pair(t), { a, b } = s, original = await storedVersion(s);
  edit(b, d => { d.nodes[0].label = '新版剧情'; d.nodes.push(createNode('diamond', 200, 100, { id: 'later-node', label: '后来补充' })); });
  await b.flush(); await a.retry();
  const preview = await a.prepareVersionRestore();
  assert.equal(preview.revision, a.getRevision()); assert.equal(preview.generation, 1);
  await a.restoreVersion(preview.diagram, original, preview); await b.retry();
  assert.deepEqual(b.getDoc(), original); assert.equal(a.canUndo(), true);
  await a.undo(); await b.retry(); assert.deepEqual(b.getDoc(), preview.diagram);
  await a.redo(); await b.retry(); assert.deepEqual(b.getDoc(), original);
  edit(a, d => { d.nodes[0].label = '恢复后继续写'; }); await a.flush(); await b.retry();
  assert.equal(b.getDoc().nodes[0].label, '恢复后继续写');
  await a.undo(); await a.flush(); await b.retry(); assert.deepEqual(b.getDoc(), original);
  const fresh = s.client('bob').value; await fresh.load(s.id); assert.deepEqual(fresh.getDoc(), original);
  assert.deepEqual(s.historyResponses, [200, 200, 200], 'the later text replacement also uses a guarded undo');
});

test('history preview refuses a later revision even if a peer changed and reverted the visible contents', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram); old.nodes[0].label = '旧版文字';
  edit(b, d => { d.nodes[0].x = 100; }); await b.flush();
  edit(b, d => { d.nodes[0].x = 0; }); await b.flush();
  await assert.rejects(a.restoreVersion(preview.diagram, old, preview), error => error.code === 'stale_snapshot');
  assert.deepEqual(a.getDoc(), preview.diagram); assert.equal(a.canUndo(), false); assert.equal(a.hasPending(), false);
  assert.equal(s.snapshotResponses.length, 0);
});

test('history restore CAS preserves a peer edit arriving after preflight and never creates an undo entry', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram); old.nodes = [];
  s.hooks.beforeSnapshotWrite = async () => { edit(b, d => { d.nodes[0].label = '同伴刚保存'; }); await b.flush(); };
  await assert.rejects(a.restoreVersion(preview.diagram, old, preview), error => error.code === 'snapshot_conflict');
  assert.equal(a.getDoc().nodes[0].label, '同伴刚保存'); assert.equal(a.canUndo(), false); assert.equal(a.hasPending(), false);
  assert.deepEqual(s.snapshotResponses, [409]);
});

test('undo and redo of a restore preserve a peer newer scalar and an unrelated newer field', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram);
  old.nodes[0].x = 100; old.nodes[0].y = 100;
  await a.restoreVersion(preview.diagram, old, preview); await b.retry();
  edit(b, d => { d.nodes[0].x = 200; d.nodes[0].fill = '#123456'; }); await b.flush();
  await a.undo(); await b.retry();
  assert.equal(b.getDoc().nodes[0].x, 200); assert.equal(b.getDoc().nodes[0].y, 0); assert.equal(b.getDoc().nodes[0].fill, '#123456');
  await a.redo(); await b.retry();
  assert.equal(b.getDoc().nodes[0].x, 200); assert.equal(b.getDoc().nodes[0].y, 100); assert.equal(b.getDoc().nodes[0].fill, '#123456');
  assert.deepEqual(s.historyResponses, [200, 200]);
});

test('same-text peer changes protect a restore from resurrecting removed old characters on undo', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram); old.nodes[0].label = '旧版本';
  await a.restoreVersion(preview.diagram, old, preview); await b.retry();
  edit(b, d => { d.nodes[0].label = '同伴完整改写的新版本'; }); await b.flush();
  assert.equal(await a.undo(), null); await b.retry();
  assert.equal(a.getDoc().nodes[0].label, '同伴完整改写的新版本'); assert.equal(b.getDoc().nodes[0].label, '同伴完整改写的新版本');
  assert.equal(a.hasPending(), false); assert.equal(a.canRedo(), false);
});

test('a peer edit during scalar restore undo CAS cancels the whole undo instead of overwriting it', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram); old.nodes[0].x = 100;
  await a.restoreVersion(preview.diagram, old, preview); await b.retry();
  s.hooks.beforeHistoryWrite = async () => { edit(b, d => { d.nodes[0].x = 300; }); await b.flush(); };
  await a.undo(); await b.retry();
  assert.equal(a.getDoc().nodes[0].x, 300); assert.equal(b.getDoc().nodes[0].x, 300); assert.equal(a.canRedo(), false); assert.equal(a.hasPending(), false);
  assert.deepEqual(s.historyResponses, [409]);
});

test('a lost restore acknowledgement retries the same bytes without creating duplicate history or undo steps', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram); old.nodes[0].label = '旧版';
  s.hooks.afterSnapshotResponse = response => { assert.equal(response.status, 200); throw new TypeError('lost reply'); };
  await assert.rejects(a.restoreVersion(preview.diagram, old, preview), error => error.code === 'network_error');
  assert.deepEqual(a.getDoc(), preview.diagram); assert.deepEqual(a.getPendingSnapshot(), old);
  const revision = (await s.json('alice', `${ROOT}/${s.id}`)).revision;
  const count = (await s.json('alice', `${ROOT}/${s.id}/history`)).versions.length;
  t.mock.timers.tick(1000); await nextTurn(); await a.retry(); await b.retry();
  assert.deepEqual(b.getDoc(), old); assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, revision);
  assert.equal((await s.json('alice', `${ROOT}/${s.id}/history`)).versions.length, count);
  await a.undo(); assert.deepEqual(a.getDoc(), preview.diagram); assert.equal(a.canUndo(), false);
});

test('viewers may prepare an authoritative history preview but cannot restore', async t => {
  const s = await pair(t), { b } = s;
  await s.json('alice', `${ROOT}/${s.id}/members`, 'PUT', { email: 'bob@example.invalid', role: 'viewer' });
  const preview = await b.prepareVersionRestore(); assert.equal(b.getRoom().role, 'viewer'); assert.ok(preview.revision);
  const old = clone(preview.diagram); old.nodes[0].label = '不允许写入';
  await assert.rejects(b.restoreVersion(preview.diagram, old, preview), error => error.code === 'read_only');
  assert.equal(b.hasPending(), false); assert.equal(s.snapshotResponses.length, 0);
});

test('trash restore fences an old offline client and preserves its draft without merging into the reopened room', async t => {
  const s = await pair(t), { a } = s, lost = [];
  const stale = s.client('bob', { onAccessLost: (error, recovery) => lost.push({ error, recovery }) }).value;
  await stale.load(s.id); stale.pause(); edit(stale, d => { d.nodes[0].label = '离线旧页面草稿'; });
  const current = await a.prepareVersionRestore();
  const deleted = await s.json('alice', `${ROOT}/${s.id}`, 'DELETE', { expectedRevision: current.revision, expectedGeneration: current.generation });
  const trashed = await s.json('alice', `${ROOT}/${s.id}/trash`);
  await s.json('alice', `${ROOT}/${s.id}/restore`, 'POST', { deletionToken: trashed.deletionToken });
  const fresh = s.client('bob').value; await fresh.load(s.id); assert.ok(fresh.getRoom().generation > current.generation);
  edit(fresh, d => { d.nodes[0].label = '恢复后新会话的重要内容'; }); await fresh.flush();
  stale.resume(); await assert.rejects(stale.retry(), error => error.code === 'room_generation_changed');
  assert.equal(lost.length, 1); assert.equal(lost[0].recovery.hasPending, true); assert.equal(lost[0].recovery.diagram.nodes[0].label, '离线旧页面草稿');
  assert.equal(stale.getDoc(), null); assert.equal(stale.canUndo(), false);
  await fresh.retry(); assert.equal(fresh.getDoc().nodes[0].label, '恢复后新会话的重要内容');
});

test('deleting a room reports its lifecycle state and preserves a pending stale draft', async t => {
  const s = await pair(t), { a } = s, lost = [];
  const stale = s.client('bob', { onAccessLost: (error, recovery) => lost.push({ error, recovery }) }).value;
  await stale.load(s.id); edit(stale, d => { d.nodes[0].label = '删除前未保存'; });
  const current = await a.prepareVersionRestore();
  await s.json('alice', `${ROOT}/${s.id}`, 'DELETE', { expectedRevision: current.revision, expectedGeneration: current.generation });
  await assert.rejects(stale.flush(), error => error.code === 'room_deleted');
  assert.equal(lost.length, 1); assert.equal(lost[0].recovery.diagram.nodes[0].label, '删除前未保存');
});


test('skipping a peer-protected restore never consumes an earlier unrelated own operation', async t => {
  const s = await pair(t), { a, b } = s;
  edit(a, d => { d.nodes[0].x = 70; }); await a.flush();
  const preview = await a.prepareVersionRestore(), old = clone(preview.diagram); old.nodes[0].label = '恢复内容';
  await a.restoreVersion(preview.diagram, old, preview); await b.retry();
  edit(b, d => { d.nodes[0].label = '同伴保留的新内容'; }); await b.flush(); await a.retry();
  assert.equal(await a.undo(), null); assert.equal(a.getDoc().nodes[0].x, 70); assert.equal(a.canUndo(), true);
  await a.undo(); await a.flush(); await b.retry();
  assert.equal(b.getDoc().nodes[0].x, 0); assert.equal(b.getDoc().nodes[0].label, '同伴保留的新内容');
});

test('ordinary text replacement undo preserves a peer rewrite and revert hidden between polls', async t => {
  const s = await pair(t), { a, b } = s;
  edit(a, d => { d.nodes[0].label = '自己替换'; }); await a.flush(); await b.retry();
  edit(b, d => { d.nodes[0].label = '同伴中间替换'; }); await b.flush();
  edit(b, d => { d.nodes[0].label = '自己替换'; }); await b.flush();
  assert.equal(await a.undo(), null); await b.retry();
  assert.equal(a.getDoc().nodes[0].label, '自己替换'); assert.equal(b.getDoc().nodes[0].label, '自己替换');
});

test('ordinary structural undo preserves a peer-touched node even when its position returns before polling', async t => {
  const s = await pair(t), { a, b } = s;
  edit(a, d => { d.nodes.push(createNode('rect', 200, 0, { id: 'own-node', label: '自己的节点' })); }); await a.flush(); await b.retry();
  edit(b, d => { d.nodes.find(n => n.id === 'own-node').x = 400; }); await b.flush();
  edit(b, d => { d.nodes.find(n => n.id === 'own-node').x = 200; }); await b.flush();
  assert.equal(await a.undo(), null); await b.retry(); assert.ok(b.getDoc().nodes.some(n => n.id === 'own-node'));
});
