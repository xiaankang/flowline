import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from '../dist/vendor-yjs.js';
import { createDiagram, createNode } from '../dist/model.js';
import { createCollabDocument, materializeCollabDocument, applyDiagramDiff, encodeBase64, decodeBase64 } from '../dist/collab-model.js';
import { createCollabClient } from '../dist/collab-client.js';

const copy = value => JSON.parse(JSON.stringify(value));
const identity = subject => ({ authenticated: true, allowed: true, subject });
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const pause = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function server(t, id = 'room-a') {
  const original = createDiagram('blank'); original.id = id; original.nodes = [createNode('rect', 0, 0, { id: 'n1', label: '甲乙' })];
  const ydoc = createCollabDocument(original), calls = []; let revision = 0, role = 'editor', intercept = null;
  t.after(() => ydoc.destroy());
  const room = () => ({ id, name: materializeCollabDocument(ydoc).name, role });
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null, call = { url, ...init, body }; calls.push(call);
    if (intercept) { const result = await intercept(call); if (result) return result; }
    if (init.method === 'GET') return response({ room: room(), state: encodeBase64(Y.encodeStateAsUpdate(ydoc)), revision });
    if (body.update && role === 'viewer') return response({ error: { code: 'read_only' } }, 403);
    if (body.update) { const previous = encodeBase64(Y.encodeStateAsUpdate(ydoc)); Y.applyUpdate(ydoc, decodeBase64(body.update)); if (previous !== encodeBase64(Y.encodeStateAsUpdate(ydoc))) revision++; }
    return response({ room: room(), revision, update: encodeBase64(Y.encodeStateAsUpdate(ydoc, decodeBase64(body.stateVector))), peers: [] });
  };
  const peerEdit = edit => { const base = materializeCollabDocument(ydoc), next = copy(base); edit(next); applyDiagramDiff(ydoc, base, next, {}); revision++; };
  return { original, ydoc, calls, fetchImpl, peerEdit, setRole: value => { role = value; }, intercept: fn => { intercept = fn; }, room, getRevision: () => revision };
}
function client(t, service, options = {}) {
  const docs = [], statuses = [], roles = [], lost = []; let account = identity('alice');
  const value = createCollabClient({ fetchImpl: service.fetchImpl, getAccount: () => account, pollMs: 1000000,
    onDocument: (doc, info) => docs.push({ doc, info }), onStatus: (state, message) => statuses.push({ state, message }), onRole: role => roles.push(role), onAccessLost: (...args) => lost.push(args), ...options });
  t.after(() => value.reset()); return { value, docs, statuses, roles, lost, account: next => { account = next; } };
}

test('commit submits a field diff, saves the exact batch, and emits independent projections', async t => {
  const service = server(t), c = client(t, service); const loaded = await c.value.load('room-a');
  const next = copy(loaded.diagram); next.nodes[0].x = 80; c.value.commit(loaded.diagram, next); next.nodes[0].x = 999;
  assert.equal(c.value.hasPending(), true); await c.value.flush(); assert.equal(c.value.hasPending(), false);
  assert.equal(materializeCollabDocument(service.ydoc).nodes[0].x, 80); assert.equal(c.value.getDoc().nodes[0].x, 80);
  const request = service.calls.at(-1); assert.equal(request.headers['X-Flowline-Workspace-Owner'], 'alice'); assert.equal(request.credentials, 'same-origin'); assert.equal(request.redirect, 'error');
});

test('queued remote text is applied after local edit, retaining both writers without losing draft text', async t => {
  const service = server(t); let busy = false; const c = client(t, service, { canApplyRemote: () => !busy });
  const loaded = await c.value.load('room-a'); busy = true; service.peerEdit(doc => { doc.nodes[0].label = '远端甲乙'; doc.nodes[0].fill = '#abcdef'; });
  await c.value.retry(); assert.equal(c.value.getDoc().nodes[0].label, '甲乙');
  const local = copy(loaded.diagram); local.nodes[0].label = '甲乙本地'; c.value.commit(loaded.diagram, local);
  assert.equal(c.value.getDoc().nodes[0].label, '甲乙本地'); busy = false; c.value.drainRemote();
  assert.equal(c.value.getDoc().nodes[0].label, '远端甲乙本地'); assert.equal(c.value.getDoc().nodes[0].fill, '#abcdef');
  await c.value.flush(); assert.deepEqual(c.value.getDoc(), materializeCollabDocument(service.ydoc));
  c.value.undo(); assert.equal(c.value.getDoc().nodes[0].label, '远端甲乙'); assert.equal(c.value.getDoc().nodes[0].fill, '#abcdef');
});

test('structural undo does not delete a locally added node that a peer subsequently edited', async t => {
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a');
  const next = copy(diagram); next.nodes.push(createNode('rect', 200, 0, { id: 'added', label: '新建' })); c.value.commit(diagram, next); await c.value.flush();
  service.peerEdit(doc => { doc.nodes.find(n => n.id === 'added').label = '同伴已补充'; }); await c.value.retry();
  assert.equal(c.value.undo(), null); assert.equal(c.value.getDoc().nodes.find(n => n.id === 'added').label, '同伴已补充');
  assert.equal(c.value.canUndo(), false); assert.match(c.statuses.at(-1).message, /跳过/);
});

test('editing during an in-flight save is sent in a following batch, not acknowledged prematurely', async t => {
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a');
  const gate = deferred(); let held = false;
  service.intercept(async call => { if (call.method === 'POST' && !held) { held = true; await gate.promise; } });
  const first = copy(diagram); first.nodes[0].x = 50; c.value.commit(diagram, first); const saving = c.value.flush(); await pause();
  const second = c.value.getDoc(); second.nodes[0].y = 60; c.value.commit(first, second); gate.resolve(); await saving;
  assert.equal(service.calls.filter(call => call.body?.update).length, 2); assert.equal(c.value.hasPending(), false);
  assert.equal(materializeCollabDocument(service.ydoc).nodes[0].y, 60);
});

for (const transition of ['paused', 'read_only']) {
  test(`flush rechecks ${transition} after an in-flight heartbeat and keeps the unsent edit`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const service = server(t), gate = deferred();
    let checks = 0;
    const c = client(t, service, { pollMs: 500, getAccount: () => {
      // Bound a regression that spins microtasks without yielding to a timer.
      if (++checks > 100) throw new Error('flush did not return after losing write access');
      return identity('alice');
    } });
    const { diagram } = await c.value.load('room-a');
    service.intercept(() => gate.promise);
    t.mock.timers.tick(500); await pause();
    assert.equal(service.calls.length, 2);
    assert.equal(service.calls.at(-1).body.update, undefined);
    const next = copy(diagram); next.nodes[0].label = '等待提交';
    c.value.commit(diagram, next);
    const saving = c.value.flush();
    if (transition === 'paused') c.value.pause();
    else service.setRole('viewer');
    gate.resolve();
    await assert.rejects(saving, error => error.code === transition);
    assert.equal(service.calls.length, 2);
    assert.equal(c.value.hasPending(), true);
    assert.equal(c.value.getDoc().nodes[0].label, '等待提交');
    assert.equal(materializeCollabDocument(service.ydoc).nodes[0].label, '甲乙');
    if (transition === 'paused') {
      c.value.resume();
      await c.value.flush();
      assert.equal(service.calls.filter(call => call.body?.update).length, 1);
      assert.equal(c.value.hasPending(), false);
      assert.equal(materializeCollabDocument(service.ydoc).nodes[0].label, '等待提交');
    }
  });
}

test('network error retains pending changes and reconnect merges peer state', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a');
  const next = copy(diagram); next.nodes[0].x = 60; c.value.commit(diagram, next);
  service.intercept(call => { if (call.method === 'POST') throw new TypeError('offline'); });
  await assert.rejects(c.value.flush(), error => error.code === 'network_error'); assert.equal(c.value.hasPending(), true);
  service.intercept(null); service.peerEdit(doc => { doc.nodes[0].label += '同伴'; }); t.mock.timers.tick(1000); await pause(); await c.value.flush();
  assert.equal(c.value.getDoc().nodes[0].x, 60); assert.equal(c.value.getDoc().nodes[0].label, '甲乙同伴');
});

test('viewer cannot mutate; permission downgrade retains unconfirmed edits for export', async t => {
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a');
  const next = copy(diagram); next.nodes[0].x = 80; c.value.commit(diagram, next); service.setRole('viewer');
  await assert.rejects(c.value.flush(), error => error.code === 'read_only');
  assert.equal(c.value.getRoom().role, 'viewer'); assert.equal(c.value.hasPending(), true); assert.equal(c.value.getDoc().nodes[0].x, 80); assert.equal(c.value.canUndo(), false);
  assert.throws(() => c.value.commit(next, diagram), error => error.code === 'read_only'); assert.equal(c.lost.length, 0);
  const viewer = client(t, service); await viewer.value.load('room-a'); assert.throws(() => viewer.value.undo(), /只读/); await viewer.value.retry(); assert.equal(service.calls.at(-1).body.update, undefined);
});

test('invalid sync acknowledgement never clears pending edits or poisons the live document', async t => {
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a');
  const next = copy(diagram); next.nodes[0].x = 10; c.value.commit(diagram, next);
  service.intercept(call => call.method === 'POST' ? response({ room: service.room(), revision: 1, update: encodeBase64(new Uint8Array([255, 255])), peers: [] }) : null);
  await assert.rejects(c.value.flush()); assert.equal(c.value.hasPending(), true); assert.equal(c.value.getDoc().nodes[0].x, 10);
});

test('account change rejects queued writes and clears room/cache/undo before notifying UI', async t => {
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a');
  c.account(identity('bob')); const next = copy(diagram); next.nodes[0].x = 50;
  assert.throws(() => c.value.commit(diagram, next), error => error.code === 'account_changed');
  assert.equal(c.value.getDoc(), null); assert.equal(c.value.getRoom(), null); assert.equal(c.lost.length, 1); assert.equal(service.calls.length, 1);
});

test('idle polling detects an identity change before issuing a request and reports the old draft scope', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = server(t), c = client(t, service, { pollMs: 1000 }), { diagram } = await c.value.load('room-a');
  const next = copy(diagram); next.nodes[0].x = 90; c.value.commit(diagram, next); c.account(identity('bob'));
  t.mock.timers.tick(1000); await pause();
  assert.equal(c.value.getDoc(), null); assert.equal(service.calls.length, 1); assert.equal(c.lost[0][1].subject, 'alice'); assert.equal(c.lost[0][1].hasPending, true);
});

test('pause retains edits in memory; resume synchronizes without replacing them with an old server snapshot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = server(t), c = client(t, service), { diagram } = await c.value.load('room-a'); c.value.pause();
  const next = copy(diagram); next.nodes[0].x = 90; c.value.commit(diagram, next); service.peerEdit(doc => { doc.nodes[0].label = '远端新文字'; });
  await assert.rejects(c.value.flush(), error => error.code === 'paused'); assert.equal(service.calls.length, 1);
  c.value.resume(); t.mock.timers.tick(1); await pause(); await c.value.flush();
  assert.equal(c.value.getDoc().nodes[0].x, 90); assert.equal(c.value.getDoc().nodes[0].label, '远端新文字');
});

test('timeout releases the in-flight request while preserving its pending change', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const service = server(t), c = client(t, service, { timeoutMs: 50 }), { diagram } = await c.value.load('room-a');
  service.intercept(call => call.method === 'POST' ? new Promise(() => {}) : null);
  const next = copy(diagram); next.nodes[0].x = 90; c.value.commit(diagram, next);
  const saving = c.value.flush(), rejected = assert.rejects(saving, error => error.code === 'network_timeout'); await pause(); t.mock.timers.tick(50); await rejected;
  assert.equal(c.value.hasPending(), true); assert.equal(c.value.getDoc().nodes[0].x, 90);
});

test('local undo and redo retain at most 80 complete operations', async t => {
  const service = server(t), c = client(t, service); await c.value.load('room-a'); c.value.pause();
  for (let x = 1; x <= 85; x++) { const before = c.value.getDoc(), next = copy(before); next.nodes[0].x = x; c.value.commit(before, next); }
  for (let i = 0; i < 80; i++) assert.ok(c.value.undo());
  assert.equal(c.value.getDoc().nodes[0].x, 5); assert.equal(c.value.canUndo(), false); assert.equal(c.value.undo(), null);
  for (let i = 0; i < 80; i++) assert.ok(c.value.redo());
  assert.equal(c.value.getDoc().nodes[0].x, 85); assert.equal(c.value.canRedo(), false); assert.equal(c.value.redo(), null);
  c.value.undo(); const before = c.value.getDoc(), next = copy(before); next.nodes[0].y = 1; c.value.commit(before, next);
  assert.equal(c.value.canRedo(), false, 'a new local operation discards the obsolete redo branch');
});

test('reset while sync is in flight ignores the late result and leaves a newly opened room intact', async t => {
  const a = server(t, 'room-a'), b = server(t, 'room-b'), gate = deferred(); let held = false;
  a.intercept(async call => { if (call.method === 'POST' && !held) { held = true; await gate.promise; } });
  const combined = { fetchImpl: (url, init) => (url.includes('room-a') ? a : b).fetchImpl(url, init) };
  const c = client(t, combined), { diagram } = await c.value.load('room-a'); const next = copy(diagram); next.nodes[0].x = 80; c.value.commit(diagram, next);
  const saving = c.value.flush(); const rejected = assert.rejects(saving, error => error.name === 'AbortError'); await pause(); await c.value.load('room-b');
  const count = c.docs.length; gate.resolve(); await rejected; await pause(); assert.equal(c.value.getRoom().id, 'room-b'); assert.equal(c.docs.length, count); assert.equal(c.value.hasPending(), false);
});

test('optional geometry fields can be added then undone without affecting peer labels',async t=>{
  const service=server(t),c=client(t,service),{diagram}=await c.value.load('room-a');
  const next=copy(diagram);next.nodes[0].locked=true;c.value.commit(diagram,next);await c.value.flush();
  service.peerEdit(doc=>{doc.nodes[0].label='同伴文字';});await c.value.retry();
  await c.value.undo();assert.equal(c.value.getDoc().nodes[0].locked,undefined);assert.equal(c.value.getDoc().nodes[0].label,'同伴文字');
  await c.value.flush();assert.equal(materializeCollabDocument(service.ydoc).nodes[0].locked,undefined);
});
