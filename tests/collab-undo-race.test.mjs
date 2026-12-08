import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { createCollabClient } from '../dist/collab-client.js';
import { createDiagram, createNode } from '../dist/model.js';

const ORIGIN = 'https://flowline.invalid', ROOT = '/api/collab/rooms';
const clone = value => JSON.parse(JSON.stringify(value));
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

// Reuse the real D1-compatible SQLite fixture. All writes go through the
// production handler and provider; no fake server can conceal a lost edit.
async function setup(t) {
  const db = sqliteD1(), clients = [], subjects = {};
  const hooks = { beforeHistoryWrite: null, afterHistoryResponse: null }, historyResponses = [];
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
    const guarded = user === 'alice' && body?.historyRevision !== undefined;
    const guardedDb = guarded ? { prepare: sql => db.prepare(sql), async batch(statements) {
      if (hooks.beforeHistoryWrite && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) {
        const beforeWrite = hooks.beforeHistoryWrite; hooks.beforeHistoryWrite = null;
        // This runs after the handler has read its candidate revision, but
        // before its atomic CAS batch. B's full API write can win this race.
        await beforeWrite();
      }
      return db.batch(statements);
    } } : db;
    const response = await handleCollabRequest(new Request(ORIGIN + url, { ...options, headers }), { ...env, DB: guardedDb }, { now: () => time });
    if (guarded) {
      historyResponses.push(response.status);
      if (hooks.afterHistoryResponse) {
        const afterResponse = hooks.afterHistoryResponse; hooks.afterHistoryResponse = null;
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
  function client(user) {
    const statuses = [];
    const value = createCollabClient({ pollMs: 1000000,
      getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }),
      fetchImpl: (url, init) => api(user, url, init),
      onStatus: (state, message) => statuses.push({ state, message }),
    });
    clients.push(value); return { value, statuses };
  }
  return { id, client, hooks, historyResponses, json };
}

async function addedNodeFixture(t) {
  const s = await setup(t), owner = s.client('alice'), editor = s.client('bob');
  const a = await owner.value.load(s.id), added = clone(a.diagram);
  added.nodes.push(createNode('rect', 200, 0, { id: 'shared-new', label: 'A 新增' }));
  owner.value.commit(a.diagram, added); await owner.value.flush();
  await editor.value.load(s.id);
  return { ...s, owner, editor };
}

test('structural undo before the next poll preserves a peer edit already committed to SQLite', async t => {
  // Prevent the automatic 100 ms flush and periodic poll: A must still be
  // unaware of B's saved edit at the moment A requests undo.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = await setup(t), owner = s.client('alice'), editor = s.client('bob');
  const a = await owner.value.load(s.id), added = clone(a.diagram);
  added.nodes.push(createNode('rect', 200, 0, { id: 'shared-new', label: 'A 新增' }));
  owner.value.commit(a.diagram, added); await owner.value.flush();

  const b = await editor.value.load(s.id), edited = clone(b.diagram);
  edited.nodes.find(node => node.id === 'shared-new').label = 'B 已保存的重要内容';
  editor.value.commit(b.diagram, edited); await editor.value.flush();
  assert.equal(owner.value.getDoc().nodes.find(node => node.id === 'shared-new').label, 'A 新增', 'A has not polled B\'s edit');

  await owner.value.undo();
  await owner.value.flush();
  await editor.value.retry();
  const fresh = s.client('bob'); await fresh.value.load(s.id);
  for (const [name, client] of [['A', owner], ['B', editor], ['fresh DB read', fresh]]) {
    assert.equal(client.value.getDoc().nodes.find(node => node.id === 'shared-new')?.label, 'B 已保存的重要内容', `${name}: undo must preserve B's saved node and text`);
  }
  assert.equal(owner.value.hasPending(), false, 'the rejected unsafe undo must not remain queued for a later retry');
  assert.ok(owner.statuses.some(({ message }) => /撤销/.test(message) && /同伴|其他成员|冲突|保留|取消|跳过/.test(message)), 'A receives an explanation that undo could not safely remove the shared node');

  // Recovery leaves the room editable, rather than keeping a poisoned pending
  // deletion that could be accidentally retried by the next ordinary change.
  const after = owner.value.getDoc(), moved = clone(after);
  moved.nodes.find(node => node.id === 'existing').x = 80;
  owner.value.commit(after, moved); await owner.value.flush(); await editor.value.retry();
  assert.equal(editor.value.getDoc().nodes.find(node => node.id === 'existing').x, 80);
  assert.equal(editor.value.getDoc().nodes.find(node => node.id === 'shared-new').label, 'B 已保存的重要内容');
});

for (const targetId of ['shared-new', 'existing']) {
  test(`a peer edit to ${targetId} between history preflight and the CAS safely cancels structural undo`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const s = await addedNodeFixture(t), { owner, editor } = s;
    const before = await s.json('alice', `${ROOT}/${s.id}`);
    let raced = false;
    s.hooks.beforeHistoryWrite = async () => {
      raced = true;
      assert.equal(owner.value.isHistoryBusy(), true);
      const b = editor.value.getDoc(), next = clone(b);
      next.nodes.find(node => node.id === targetId).label = 'B 在 CAS 前保存';
      editor.value.commit(b, next); await editor.value.flush();
    };
    await owner.value.undo(); await owner.value.flush(); await editor.value.retry();
    assert.equal(raced, true, 'the peer wrote only after the guarded update reached its CAS');
    assert.deepEqual(s.historyResponses, [409], 'the stale guarded update must be rejected, rather than merged on the CAS retry');
    assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, before.revision + 1, 'only B advances the persisted revision');
    const fresh = s.client('bob'); await fresh.value.load(s.id);
    for (const client of [owner, editor, fresh]) {
      assert.ok(client.value.getDoc().nodes.find(node => node.id === 'shared-new'), 'the cancelled undo leaves A\'s new node present');
      assert.equal(client.value.getDoc().nodes.find(node => node.id === targetId).label, 'B 在 CAS 前保存');
    }
    assert.equal(owner.value.hasPending(), false);
    assert.equal(owner.value.isHistoryBusy(), false);
    assert.equal(owner.value.canUndo(), false, 'unsafe history is reset after authoritative recovery');
    assert.ok(owner.statuses.some(({ message }) => /撤销/.test(message) && /取消/.test(message) && /保留/.test(message)));
  });
}

test('a committed guarded undo with a lost response retries idempotently and unlocks editing', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const s = await addedNodeFixture(t), { owner, editor } = s;
  const before = await s.json('alice', `${ROOT}/${s.id}`);
  s.hooks.afterHistoryResponse = response => {
    assert.equal(response.status, 200);
    throw new TypeError('Lost guarded write acknowledgement after commit');
  };
  await assert.rejects(owner.value.undo(), error => error.code === 'network_error');
  assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, before.revision + 1);
  assert.equal(owner.value.hasPending(), true);
  assert.equal(owner.value.isHistoryBusy(), true);
  const locked = owner.value.getDoc(), unsafeEdit = clone(locked); unsafeEdit.nodes[0].x = 100;
  assert.throws(() => owner.value.commit(locked, unsafeEdit), error => error.code === 'history_busy');
  t.mock.timers.tick(1000); await nextTurn(); await owner.value.retry();
  assert.deepEqual(s.historyResponses, [200, 200]);
  assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, before.revision + 1, 'retransmitting the same guarded update does not write twice');
  assert.equal(owner.value.hasPending(), false); assert.equal(owner.value.isHistoryBusy(), false);
  const after = owner.value.getDoc(), edited = clone(after); edited.nodes[0].x = 80;
  owner.value.commit(after, edited); await owner.value.flush(); await editor.value.retry();
  assert.equal(editor.value.getDoc().nodes.find(node => node.id === 'existing').x, 80);
  assert.equal(editor.value.getDoc().nodes.some(node => node.id === 'shared-new'), false);
});

test('a lost guarded conflict response retries recovery without losing the peer edit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const s = await addedNodeFixture(t), { owner, editor } = s;
  s.hooks.beforeHistoryWrite = async () => {
    const before = editor.value.getDoc(), next = clone(before);
    next.nodes.find(node => node.id === 'shared-new').label = 'B 已保存，冲突响应丢失';
    editor.value.commit(before, next); await editor.value.flush();
  };
  s.hooks.afterHistoryResponse = response => {
    assert.equal(response.status, 409);
    throw new TypeError('Lost guarded conflict response');
  };
  await assert.rejects(owner.value.undo(), error => error.code === 'network_error');
  const afterPeerWrite = await s.json('alice', `${ROOT}/${s.id}`);
  t.mock.timers.tick(1000); await nextTurn(); await owner.value.retry(); await editor.value.retry();
  assert.deepEqual(s.historyResponses, [409, 409]);
  assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, afterPeerWrite.revision);
  for (const client of [owner, editor]) assert.equal(client.value.getDoc().nodes.find(node => node.id === 'shared-new')?.label, 'B 已保存，冲突响应丢失');
  assert.equal(owner.value.hasPending(), false); assert.equal(owner.value.isHistoryBusy(), false);
});

test('successful structural undo and redo settle, synchronize and allow subsequent editing', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = await addedNodeFixture(t), { owner, editor } = s;
  await owner.value.undo(); await editor.value.retry();
  assert.equal(owner.value.isHistoryBusy(), false); assert.equal(owner.value.hasPending(), false);
  assert.equal(owner.value.canRedo(), true);
  assert.equal(editor.value.getDoc().nodes.some(node => node.id === 'shared-new'), false);
  await owner.value.redo(); await editor.value.retry();
  assert.equal(owner.value.isHistoryBusy(), false); assert.equal(owner.value.hasPending(), false);
  assert.equal(editor.value.getDoc().nodes.find(node => node.id === 'shared-new')?.label, 'A 新增');
  const before = owner.value.getDoc(), next = clone(before);
  next.nodes.find(node => node.id === 'shared-new').label = '撤销重做后继续编辑';
  owner.value.commit(before, next); await owner.value.flush(); await editor.value.retry();
  assert.equal(editor.value.getDoc().nodes.find(node => node.id === 'shared-new').label, '撤销重做后继续编辑');
  assert.deepEqual(s.historyResponses, [200, 200]);
});
