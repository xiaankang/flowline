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
  const hooks = { beforeSnapshotWrite: null, afterSnapshotResponse: null };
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
    const guarded = body?.snapshotRevision !== undefined;
    const guardedDb = guarded ? { prepare: sql => db.prepare(sql), async batch(statements) {
      if (hooks.beforeSnapshotWrite && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) {
        const beforeWrite = hooks.beforeSnapshotWrite; hooks.beforeSnapshotWrite = null;
        // Change room permissions after snapshot preflight but before the atomic CAS.
        await beforeWrite();
      }
      return db.batch(statements);
    } } : db;
    const response = await handleCollabRequest(new Request(ORIGIN + url, { ...options, headers }), { ...env, DB: guardedDb }, { now: () => time });
    if (guarded) {
      if (hooks.afterSnapshotResponse) {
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
    const value = createCollabClient({ pollMs: 1000000, ...options,
      getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }),
      fetchImpl: (url, init) => api(user, url, init),
    });
    clients.push(value); return value;
  }
  return { id, client, hooks, json };
}

function removal(source) {
  const next = clone(source); next.nodes = []; return next;
}
const nextTurn = () => new Promise(resolve => setImmediate(resolve));
function loseCommittedReply(s) {
  s.hooks.afterSnapshotResponse = response => {
    assert.equal(response.status, 200, 'the server committed the proposal before its reply was lost');
    throw new TypeError('lost reply');
  };
}

test('lost successful AI ACK followed by a peer edit preserves that edit through retry and undo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const s = await setup(t), a = s.client('alice'), b = s.client('bob');
  await a.load(s.id); await b.load(s.id);
  const source = a.getDoc(), proposal = clone(source); proposal.nodes[0].label = 'AI';
  loseCommittedReply(s);
  await assert.rejects(a.applySnapshot(source, proposal), error => error.code === 'network_error');
  assert.deepEqual(a.getDoc(), source, 'the unacknowledged proposal stays invisible');
  assert.deepEqual(a.getPendingSnapshot(), proposal);

  await b.retry();
  const before = b.getDoc(), next = clone(before);
  next.nodes[0].x = 123; next.nodes[0].label += ' 同伴新文字';
  b.commit(before, next); await b.flush();
  t.mock.timers.tick(1000); await nextTurn(); await a.retry();
  assert.equal(a.getDoc().nodes[0].x, 123);
  assert.equal(a.getDoc().nodes[0].label, 'AI 同伴新文字');
  assert.equal(a.hasPending(), false);

  await a.undo(); await a.flush(); await b.retry();
  assert.equal(b.getDoc().nodes[0].x, 123);
  assert.equal(b.getDoc().nodes[0].label, '原始节点 同伴新文字');
});

test('lost successful structural AI ACK followed by a peer edit blocks destructive undo', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const s = await setup(t), a = s.client('alice'), b = s.client('bob');
  await a.load(s.id); await b.load(s.id);
  const source = a.getDoc(), proposal = clone(source);
  proposal.nodes.push(createNode('rect', 100, 100, { id: 'ai-node', label: 'AI node' }));
  loseCommittedReply(s);
  await assert.rejects(a.applySnapshot(source, proposal), error => error.code === 'network_error');

  await b.retry();
  const before = b.getDoc(), next = clone(before);
  next.nodes.find(node => node.id === 'ai-node').label = '同伴补充';
  b.commit(before, next); await b.flush();
  t.mock.timers.tick(1000); await nextTurn(); await a.retry();
  await a.undo(); await a.flush(); await b.retry();
  assert.equal(b.getDoc().nodes.length, 2);
  assert.equal(b.getDoc().nodes.find(node => node.id === 'ai-node').label, '同伴补充');
  assert.equal(a.hasPending(), false);
});

test('downgrade during AI CAS retains the uncommitted proposal without persisting it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = await setup(t), b = s.client('bob'); await b.load(s.id);
  const source = b.getDoc(), proposal = removal(source);
  s.hooks.beforeSnapshotWrite = () => s.json('alice', `${ROOT}/${s.id}/members`, 'PUT', {
    email: 'bob@example.invalid', role: 'viewer',
  });
  await assert.rejects(b.applySnapshot(source, proposal), error => error.code === 'read_only');
  assert.equal(b.getRoom().role, 'viewer');
  assert.equal(b.hasPending(), true);
  assert.deepEqual(b.getPendingSnapshot(), proposal);
  assert.deepEqual(b.getDoc(), proposal, 'the retained draft remains available for export');
  assert.equal(b.canUndo(), false);
  const fresh = s.client('alice'); await fresh.load(s.id);
  assert.deepEqual(fresh.getDoc(), source, 'the rejected proposal did not change the room');
});

test('revocation during AI CAS hands the uncommitted proposal to access-loss recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = await setup(t); let recovery;
  const b = s.client('bob', { onAccessLost(error, value) { recovery = value; } });
  await b.load(s.id);
  const source = b.getDoc(), proposal = removal(source);
  const members = await s.json('alice', `${ROOT}/${s.id}/members`);
  const bob = members.members.find(member => member.role === 'editor');
  s.hooks.beforeSnapshotWrite = () => s.json('alice', `${ROOT}/${s.id}/members/${bob.subject}`, 'DELETE');
  await assert.rejects(b.applySnapshot(source, proposal), error => error.accessLost);
  assert.equal(recovery.hasPending, true);
  assert.deepEqual(recovery.diagram, proposal);
  assert.equal(b.getRoom(), null, 'revocation clears the active room');
  const fresh = s.client('alice'); await fresh.load(s.id);
  assert.deepEqual(fresh.getDoc(), source, 'the rejected proposal did not change the room');
});
