import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { createCollabClient } from '../dist/collab-client.js';
import { createDiagram, createNode } from '../dist/model.js';
import { applyOutlineOperation } from '../dist/outline-model.js';

const ORIGIN = 'https://flowline.invalid', ROOT = '/api/collab/rooms';
const clone = value => JSON.parse(JSON.stringify(value));
const pause = () => new Promise(resolve => setImmediate(resolve));

async function setup(t, diagram) {
  const db = sqliteD1(), env = { DB: db, FLOWLINE_OWNER_EMAIL_HASH: await hashOwnerEmail('site-owner@example.invalid') };
  const subjects = {}, clients = [], time = 20000 * 86400000 + 120000;
  t.after(() => { clients.forEach(client => client.reset()); db.close(); });
  for (const user of ['alice', 'bob', 'carol']) {
    subjects[user] = await hashAccountSubject(user);
    db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(subjects[user], `朋友 ${user}`, `${user}@example.invalid`, 'member', '', time, time, 'fixture');
  }
  async function api(user, url, options = {}) {
    const headers = new Headers(options.headers);
    headers.set('Origin', ORIGIN); headers.set('Sec-Fetch-Site', 'same-origin');
    headers.set('oai-authenticated-user-id', user); headers.set('oai-authenticated-user-email', `${user}@example.invalid`);
    if (!headers.has('X-Flowline-Workspace-Owner')) headers.set('X-Flowline-Workspace-Owner', subjects[user]);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    return handleCollabRequest(new Request(ORIGIN + url, { ...options, headers }), env, { now: () => time });
  }
  async function json(user, url, method = 'GET', body) {
    const response = await api(user, url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`); return value;
  }
  const original = diagram ?? createDiagram('blank');
  if (!diagram) original.nodes = [createNode('rect', 0, 0, { id: 'topic', label: '甲乙' })];
  const created = await json('alice', ROOT, 'POST', { diagram: original }), id = created.room.id;
  const role = (user, value) => json('alice', `${ROOT}/${id}/members`, 'PUT', { email: `${user}@example.invalid`, role: value });
  await role('bob', 'editor'); await role('carol', 'viewer');
  function client(user, options = {}) {
    const calls = [], documents = [], identities = [], roles = [];
    const value = createCollabClient({ pollMs: 1000000, getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }),
      fetchImpl: async (url, init) => { calls.push({ url, ...init }); return api(user, url, init); },
      onDocument: (diagram, info) => documents.push({ diagram, info }), onAccessLost: error => identities.push(error), onRole: value => roles.push(value), ...options });
    clients.push(value); return { value, calls, documents, identities, roles };
  }
  return { db, id, created, original, subjects, api, json, role, client };
}

test('real SQLite/handler with owner, editor and viewer: concurrent edit, own undo, refresh and presence', async t => {
  const s = await setup(t), owner = s.client('alice'), editor = s.client('bob'), viewer = s.client('carol');
  const [a, b, v] = await Promise.all([owner.value.load(s.id), editor.value.load(s.id), viewer.value.load(s.id)]);
  assert.equal(a.room.role, 'owner'); assert.equal(b.room.role, 'editor'); assert.equal(v.room.role, 'viewer'); assert.notEqual(a.diagram.id, s.original.id);
  const editA = clone(a.diagram); editA.nodes[0].label = '主人甲乙'; editA.nodes[0].x = 100;
  const editB = clone(b.diagram); editB.nodes[0].label = '甲乙同伴'; editB.nodes[0].fill = '#abcdef';
  owner.value.commit(a.diagram, editA); editor.value.commit(b.diagram, editB);
  await Promise.all([owner.value.flush(), editor.value.flush()]);
  await Promise.all([owner.value.retry(), editor.value.retry(), viewer.value.retry()]);
  const merged = owner.value.getDoc(); assert.equal(merged.nodes[0].label, '主人甲乙同伴'); assert.equal(merged.nodes[0].x, 100); assert.equal(merged.nodes[0].fill, '#abcdef');
  assert.deepEqual(editor.value.getDoc(), merged); assert.deepEqual(viewer.value.getDoc(), merged);
  assert.throws(() => viewer.value.commit(v.diagram, editA), /只读/);
  owner.value.undo(); await owner.value.flush(); await editor.value.retry();
  assert.equal(editor.value.getDoc().nodes[0].label, '甲乙同伴'); assert.equal(editor.value.getDoc().nodes[0].x, 0); assert.equal(editor.value.getDoc().nodes[0].fill, '#abcdef');
  const fresh = s.client('bob'); await fresh.value.load(s.id); assert.deepEqual(fresh.value.getDoc(), editor.value.getDoc());
  const persisted = await s.json('alice', `${ROOT}/${s.id}`); assert.equal(persisted.revision, 4);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_workspaces').get().n, 0, 'collaboration never writes personal snapshots');
  assert.ok(owner.calls.every(call => call.headers['X-Flowline-Workspace-Owner'] === s.subjects.alice));
});

test('actual role downgrade rejects an already prepared edit, retains an exportable draft, and revocation clears access', async t => {
  const s = await setup(t), editor = s.client('bob'); const opened = await editor.value.load(s.id);
  const draft = clone(opened.diagram); draft.nodes[0].label = '权限撤回前未保存的草稿'; editor.value.commit(opened.diagram, draft);
  await s.role('bob', 'viewer'); await assert.rejects(editor.value.flush(), error => error.code === 'read_only');
  assert.equal(editor.value.getRoom().role, 'viewer'); assert.equal(editor.value.hasPending(), true); assert.equal(editor.value.getDoc().nodes[0].label, draft.nodes[0].label);
  const fresh = s.client('alice'); await fresh.value.load(s.id); assert.equal(fresh.value.getDoc().nodes[0].label, '甲乙');
  await s.role('bob', 'editor'); await editor.value.retry().catch(error => assert.equal(error.code, 'read_only'));
  await fresh.value.retry(); assert.equal(fresh.value.getDoc().nodes[0].label, '甲乙');
  await s.json('alice', `${ROOT}/${s.id}/members/${s.subjects.bob}`, 'DELETE');
  editor.value.reset(); await assert.rejects(editor.value.load(s.id), error => ['room_access_denied', 'cancelled'].includes(error.code));
  assert.equal(editor.value.getDoc(), null); assert.equal(editor.identities.length, 1);
});

test('a committed database write with a lost response is retried idempotently, never duplicated', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const s = await setup(t); let loseNext = true;
  const owner = s.client('alice', { fetchImpl: async (url, init) => {
    const response = await s.api('alice', url, init);
    if (init.method === 'POST' && loseNext) { loseNext = false; throw new TypeError('response lost after commit'); }
    return response;
  } });
  const { diagram } = await owner.value.load(s.id), next = clone(diagram); next.nodes[0].x = 55; owner.value.commit(diagram, next);
  await assert.rejects(owner.value.flush(), error => error.code === 'network_error');
  assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, 2); assert.equal(owner.value.hasPending(), true);
  t.mock.timers.tick(1000); await pause(); await owner.value.flush();
  assert.equal((await s.json('alice', `${ROOT}/${s.id}`)).revision, 2); assert.equal(owner.value.hasPending(), false);
  const editor = s.client('bob'); await editor.value.load(s.id); assert.equal(editor.value.getDoc().nodes[0].x, 55);
});

test('structural undo protection survives a round trip through the actual persistence layer', async t => {
  const s = await setup(t), owner = s.client('alice'), editor = s.client('bob'); const a = await owner.value.load(s.id);
  const next = clone(a.diagram); next.nodes.push(createNode('rect', 200, 0, { id: 'shared-new', label: '新增' })); owner.value.commit(a.diagram, next); await owner.value.flush();
  const b = await editor.value.load(s.id), changed = clone(b.diagram); changed.nodes.find(node => node.id === 'shared-new').label = '同伴的后续文字'; editor.value.commit(b.diagram, changed); await editor.value.flush();
  await owner.value.retry(); assert.equal(owner.value.undo(), null); await owner.value.flush();
  const fresh = s.client('carol'); await fresh.value.load(s.id); assert.equal(fresh.value.getDoc().nodes.find(node => node.id === 'shared-new').label, '同伴的后续文字');
});

async function mindRoom(t) {
  let diagram = createDiagram('blank-mind');
  const add = id => {
    const result = applyOutlineOperation(diagram, { type: 'add-child', id });
    diagram = result.document;
    return result.focusId;
  };
  const root = diagram.nodes[0].id, a = add(root), b = add(root);
  add(a); const a2 = add(a), a3 = add(a);
  add(b); add(b); add(b);
  diagram.nodes.push(createNode('round', 0, 2000, { id: 'other' }));
  const room = await setup(t, diagram), owner = room.client('alice').value, editor = room.client('bob').value;
  const { diagram: before } = await owner.load(room.id);
  const after = applyOutlineOperation(before, { type: 'delete', id: a3 }).document;
  await owner.applySnapshot(before, after);
  await editor.load(room.id);
  const reload = async () => (await room.client('carol').value.load(room.id)).diagram;
  return { owner, editor, before, after, a2, b, reload };
}

for (const direction of ['undo', 'redo']) test(`mind ${direction} does not restore old positions over a peer's newer branch layout`, async t => {
  const { owner, editor, a2, b, reload } = await mindRoom(t);
  if (direction === 'redo') { await owner.undo(); await editor.retry(); }
  const base = editor.getDoc();
  const next = applyOutlineOperation(base, { type: 'add-child', id: direction === 'undo' ? b : a2 }).document;
  await editor.applySnapshot(base, next);
  if (direction === 'redo') await owner.retry();
  assert.equal(await owner[direction](), null);
  assert.deepEqual(owner.getDoc(), next);
  assert.deepEqual(await reload(), next);
});

test('mind undo leaves peer text and a separate tree editable without losing their changes', async t => {
  const { owner, editor, before, after, b, reload } = await mindRoom(t);
  const peer = applyOutlineOperation(after, { type: 'add-child', id: 'other' }).document;
  peer.nodes.find(node => node.id === b).label = '同伴修改';
  await editor.applySnapshot(after, peer);
  await owner.undo();
  const expected = clone(before);
  expected.nodes.push(peer.nodes.at(-1));
  expected.nodes.find(node => node.id === b).label = '同伴修改';
  expected.edges.push(peer.edges.at(-1));
  assert.deepEqual(owner.getDoc(), expected);
  assert.deepEqual(await reload(), expected);
});
