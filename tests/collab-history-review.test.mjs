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

test('review: peer text rewrite and revert remains authoritative when undoing history restore', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram);
  old.nodes[0].label = '恢复后文本';
  await a.restoreVersion(preview.diagram, old, preview); await b.retry();
  edit(b, d => { d.nodes[0].label = '同伴中间改写'; }); await b.flush();
  edit(b, d => { d.nodes[0].label = '恢复后文本'; }); await b.flush();
  await a.undo(); await b.retry();
  assert.equal(a.getDoc().nodes[0].label, '恢复后文本');
  assert.equal(b.getDoc().nodes[0].label, '恢复后文本');
});

test('review: peer touches restored node then reverts before observer polls; undo must keep that node', async t => {
  const s = await pair(t), { a, b } = s, preview = await a.prepareVersionRestore(), old = clone(preview.diagram);
  old.nodes.push(createNode('rect', 200, 100, { id:'restored-shared', label:'恢复的节点' }));
  await a.restoreVersion(preview.diagram, old, preview); await b.retry();
  edit(b, d => { d.nodes.find(n => n.id === 'restored-shared').x = 300; }); await b.flush();
  edit(b, d => { d.nodes.find(n => n.id === 'restored-shared').x = 200; }); await b.flush();
  await a.undo(); await b.retry();
  assert.ok(b.getDoc().nodes.some(n => n.id === 'restored-shared'));
});
