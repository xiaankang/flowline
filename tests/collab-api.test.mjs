import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from '../dist/vendor-yjs.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { createDiagram, createNode, clone } from '../dist/model.js';
import { encodeBase64, decodeBase64, materializeCollabDocument, applyDiagramDiff } from '../dist/collab-model.js';

const ORIGIN = 'https://flowline.invalid', ROOT = '/api/collab/rooms';
const OWNER_EMAIL = 'site-owner@example.invalid', OWNER_HASH = await hashOwnerEmail(OWNER_EMAIL);
const subject = user => hashAccountSubject(user);
async function request(path, user = 'alice', { method = 'GET', body, headers = {}, email } = {}) {
  return new Request(ORIGIN + path, { method, headers: {
    Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json',
    ...(user ? { 'oai-authenticated-user-id': user, 'oai-authenticated-user-email': email ?? (user === 'owner' ? OWNER_EMAIL : `${user}@example.invalid`), 'X-Flowline-Workspace-Owner': await subject(user) } : {}), ...headers,
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
async function result(response, status = 200, code) {
  const body = await response.json(); assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  if (code) assert.equal(body.error.code, code); return body;
}
function setup(t) {
  const db = sqliteD1(); t.after(() => db.close()); let time = 20000 * 86400000 + 120000;
  const env = { DB: db, FLOWLINE_OWNER_EMAIL_HASH: OWNER_HASH };
  const state = { db, env, get time() { return time; }, advance(ms) { time += ms; },
    async member(user, status = 'member', email) {
      const id = await subject(user); db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(id, `朋友 ${user}`, email ?? `${user}@example.invalid`, status, '', time, time, 'fixture'); return id;
    },
    async call(path, user = 'alice', options) { return handleCollabRequest(await request(path, user, options), env, { now: () => time }); },
    async create(user = 'alice', diagram = createDiagram('flow')) { return result(await state.call(ROOT, user, { method: 'POST', body: { diagram } }), 201); },
    async invite(id, target, role = 'editor', owner = 'alice') { return state.call(`${ROOT}/${id}/members`, owner, { method: 'PUT', body: { email: `${target}@example.invalid`, role } }); },
    async sync(id, doc, user = 'alice', { update, clientId = 'tab-' + user, presence } = {}) {
      return state.call(`${ROOT}/${id}/sync`, user, { method: 'POST', body: { stateVector: encodeBase64(Y.encodeStateVector(doc)), clientId, ...(update ? { update: encodeBase64(update) } : {}), ...(presence ? { presence } : {}) } });
    },
  }; return state;
}
function replica(t, encoded) { const doc = new Y.Doc(); Y.applyUpdate(doc, decodeBase64(encoded)); t.after(() => doc.destroy()); return doc; }
function edit(doc, change) {
  const before = materializeCollabDocument(doc), next = clone(before), vector = Y.encodeStateVector(doc); change(next);
  applyDiagramDiff(doc, before, next, 'local'); return Y.encodeStateAsUpdate(doc, vector);
}

test('room is an independent copy, lists only granted rooms, and site owner has no room privilege', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob');
  const original = createDiagram('flow'), room = await s.create('alice', original), id = room.room.id;
  assert.notEqual(id, original.id); assert.equal(room.revision, 1); assert.equal(room.room.role, 'owner');
  assert.equal(materializeCollabDocument(replica(t, room.state)).id, id);
  assert.equal((await result(await s.call(ROOT))).rooms[0].id, id);
  assert.deepEqual((await result(await s.call(ROOT, 'bob'))).rooms, []);
  assert.deepEqual((await result(await s.call(ROOT, 'owner'))).rooms, []);
  for (const user of ['bob', 'owner']) await result(await s.call(`${ROOT}/${id}`, user), 403, 'room_access_denied');
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_workspaces').get().n, 0);
  const accepted = await result(await s.invite(id, 'bob'));
  assert.equal(accepted.members.find(member => member.subject !== accepted.members.find(member => member.role === 'owner').subject).role, 'editor');
  const opened = await result(await s.call(`${ROOT}/${id}`, 'bob')); assert.equal(opened.room.role, 'editor'); assert.equal(opened.state, room.state);
  assert.equal((await result(await s.call(ROOT, 'bob'))).rooms[0].id, id);
});

test('all collaboration paths require membership and matching caller identity, never client owner fields', async t => {
  const s = setup(t); await s.member('alice'); await s.member('pending', 'pending'); await s.member('blocked', 'blocked');
  const room = await s.create(), id = room.room.id;
  for (const user of [null, 'stranger', 'pending', 'blocked']) {
    await result(await s.call(ROOT, user), user ? 403 : 401);
    await result(await s.call(`${ROOT}/${id}`, user), user ? 403 : 401);
  }
  for (const headers of [{ 'X-Flowline-Workspace-Owner': await subject('bob') }, { 'X-Flowline-Workspace-Owner': '' }]) await result(await s.call(`${ROOT}/${id}`, 'alice', { headers }), 409, 'account_changed');
  await result(await s.call(ROOT, 'alice', { method: 'POST', body: { diagram: createDiagram('blank'), owner: await subject('owner') } }), 400, 'invalid_request');
  await result(await s.call(ROOT, 'alice', { method: 'POST', body: { diagram: { ...createDiagram('flow'), nodes: [{ ...createDiagram('flow').nodes[0], subject: 'forged' }] } } }), 400, 'invalid_request');
  await result(await s.call(`${ROOT}?subject=${await subject('alice')}`), 400, 'invalid_request');
  await result(await s.call(`${ROOT}/${id}/members`, 'owner'), 403, 'room_access_denied');
});

test('owner invites exact approved email, updates roles, revokes access, and cannot alter its own role', async t => {
  const s = setup(t); await s.member('alice'); const b = await s.member('bob'); await s.member('pending', 'pending'); await s.member('blocked', 'blocked');
  const { room } = await s.create(), id = room.id;
  const misses = [];
  for (const target of ['absent', 'pending', 'blocked']) misses.push(await result(await s.invite(id, target), 400, 'recipient_unavailable'));
  assert.deepEqual(misses[0], misses[1]); assert.deepEqual(misses[1], misses[2]);
  const added = await result(await s.call(`${ROOT}/${id}/members`, 'alice', { method: 'PUT', body: { email: ' BOB@EXAMPLE.INVALID ', role: 'viewer' } }));
  assert.equal(added.members.find(member => member.subject === b).role, 'viewer');
  assert.equal((await result(await s.call(`${ROOT}/${id}`, 'bob'))).room.role, 'viewer');
  await result(await s.call(`${ROOT}/${id}/members`, 'bob'), 403, 'room_access_denied');
  await result(await s.invite(id, 'pending', 'editor', 'bob'), 403, 'room_access_denied');
  await result(await s.invite(id, 'alice'), 400, 'invalid_request');
  await result(await s.call(`${ROOT}/${id}/members/${await subject('alice')}`, 'alice', { method: 'DELETE' }), 400, 'invalid_request');
  await result(await s.invite(id, 'bob', 'editor'));
  assert.equal((await result(await s.call(`${ROOT}/${id}`, 'bob'))).room.role, 'editor');
  await result(await s.call(`${ROOT}/${id}/members/${b}`, 'alice', { method: 'DELETE' }));
  await result(await s.call(`${ROOT}/${id}`, 'bob'), 403, 'room_access_denied');
  assert.deepEqual((await result(await s.call(ROOT, 'bob'))).rooms, []);
});

test('site owner becomes inviteable through trusted identity use; duplicate approved emails stay ambiguous', async t => {
  const s = setup(t); await s.member('alice'); const { room } = await s.create();
  const inviteOwner = () => s.call(`${ROOT}/${room.id}/members`, 'alice', { method: 'PUT', body: { email: OWNER_EMAIL, role: 'editor' } });
  await result(await inviteOwner(), 400, 'recipient_unavailable');
  await result(await s.call(ROOT, 'owner')); await result(await inviteOwner());
  assert.equal((await result(await s.call(`${ROOT}/${room.id}`, 'owner'))).room.role, 'editor');
  await s.member('duplicate-one', 'member', 'same@example.invalid'); await s.member('duplicate-two', 'member', 'same@example.invalid');
  await result(await s.call(`${ROOT}/${room.id}/members`, 'alice', { method: 'PUT', body: { email: 'same@example.invalid', role: 'editor' } }), 400, 'recipient_unavailable');
});

test('concurrent edits merge through D1 CAS, converge on fresh reads, and repeated binary update is idempotent', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); const room = await s.create(); await result(await s.invite(room.room.id, 'bob'));
  const a = replica(t, room.state), b = replica(t, room.state);
  const updateA = edit(a, graph => { graph.nodes[0].x -= 100; });
  const updateB = edit(b, graph => { graph.nodes[0].fill = '#ffbbaa'; graph.nodes[1].label = 'Bob 新文字'; });
  const responses = await Promise.all([s.sync(room.room.id, a, 'alice', { update: updateA }), s.sync(room.room.id, b, 'bob', { update: updateB })]);
  for (const response of responses) await result(response);
  const stored = await result(await s.call(`${ROOT}/${room.room.id}`)), merged = materializeCollabDocument(replica(t, stored.state));
  assert.equal(stored.revision, 3); assert.equal(merged.nodes[0].x, materializeCollabDocument(a).nodes[0].x); assert.equal(merged.nodes[0].fill, '#ffbbaa'); assert.equal(merged.nodes[1].label, 'Bob 新文字');
  const count = s.db.sqlite.prepare("SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject=?").get(await subject('bob')).requests;
  const duplicate = await result(await s.sync(room.room.id, b, 'bob', { update: updateB })); assert.equal(duplicate.revision, 3);
  assert.equal(s.db.sqlite.prepare("SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject=?").get(await subject('bob')).requests, count);
  Y.applyUpdate(a, decodeBase64((await result(await s.sync(room.room.id, a))).update));
  Y.applyUpdate(b, decodeBase64(duplicate.update)); assert.deepEqual(materializeCollabDocument(a), materializeCollabDocument(b));
});

test('same-label concurrent inserts merge, and delete-only updates are received despite unchanged state vector', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); const room = await s.create(); await result(await s.invite(room.room.id, 'bob'));
  const a = replica(t, room.state), b = replica(t, room.state), id = materializeCollabDocument(a).nodes[0].id;
  const av = Y.encodeStateVector(a), bv = Y.encodeStateVector(b); a.getMap('nodes').get(id).get('label').insert(0, 'A'); b.getMap('nodes').get(id).get('label').insert(0, 'B');
  await result(await s.sync(room.room.id, a, 'alice', { update: Y.encodeStateAsUpdate(a, av) }));
  const both = await result(await s.sync(room.room.id, b, 'bob', { update: Y.encodeStateAsUpdate(b, bv) })); Y.applyUpdate(b, decodeBase64(both.update));
  Y.applyUpdate(a, decodeBase64((await result(await s.sync(room.room.id, a))).update));
  assert.equal(a.getMap('nodes').get(id).get('label').toString(), b.getMap('nodes').get(id).get('label').toString());
  assert.match(a.getMap('nodes').get(id).get('label').toString(), /^(AB|BA)/);
  const beforeDelete = Y.encodeStateVector(a); a.getMap('nodes').delete(id); const deletion = Y.encodeStateAsUpdate(a, beforeDelete);
  await result(await s.sync(room.room.id, a, 'alice', { update: deletion }));
  const poll = await result(await s.sync(room.room.id, b, 'bob')); Y.applyUpdate(b, decodeBase64(poll.update));
  assert.equal(b.getMap('nodes').has(id), false); assert.ok(materializeCollabDocument(b).edges.every(edge => edge.source !== id && edge.target !== id));
});

test('viewer can poll and appear online but cannot persist any diagram mutation', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); const room = await s.create(); await result(await s.invite(room.room.id, 'bob', 'viewer'));
  const b = replica(t, room.state), nodeId = materializeCollabDocument(b).nodes[0].id;
  const online = await result(await s.sync(room.room.id, b, 'bob', { presence: { selection: [nodeId] } })); assert.equal(online.room.role, 'viewer'); assert.equal(online.peers[0].subject, await subject('bob'));
  const update = edit(b, graph => { graph.nodes[0].label = '不应保存'; });
  await result(await s.sync(room.room.id, b, 'bob', { update }), 403, 'read_only');
  const read = await result(await s.call(`${ROOT}/${room.room.id}`)); assert.equal(read.revision, 1); assert.equal(read.state, room.state);
});

test('presence heartbeat is throttled, expires, hides unknown selections, and drops revoked or blocked users', async t => {
  const s = setup(t); await s.member('alice'); const bid = await s.member('bob'); const room = await s.create(); await result(await s.invite(room.room.id, 'bob'));
  const a = replica(t, room.state), b = replica(t, room.state), selection = [materializeCollabDocument(b).nodes[0].id, 'unknown'];
  const first = await result(await s.sync(room.room.id, b, 'bob', { presence: { selection } })); assert.equal(first.peers[0].selection.length, 1);
  const seenAt = first.peers[0].seenAt; s.advance(1000);
  const next = await result(await s.sync(room.room.id, b, 'bob', { presence: { selection } })); assert.equal(next.peers[0].seenAt, seenAt); assert.equal(next.revision, 1);
  s.advance(2000); const heart = await result(await s.sync(room.room.id, b, 'bob', { presence: { selection } })); assert.notEqual(heart.peers[0].seenAt, seenAt);
  s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(bid);
  assert.deepEqual((await result(await s.sync(room.room.id, a))).peers, []);
  s.db.sqlite.prepare("UPDATE flowline_members SET status='member' WHERE subject=?").run(bid);
  await result(await s.call(`${ROOT}/${room.room.id}/members/${bid}`, 'alice', { method: 'DELETE' }));
  assert.deepEqual((await result(await s.sync(room.room.id, a))).peers, []);
  await result(await s.invite(room.room.id, 'bob')); await result(await s.sync(room.room.id, b, 'bob', { presence: { selection } }));
  s.advance(15_001); assert.deepEqual((await result(await s.sync(room.room.id, a))).peers, []);
});

test('membership removal and editor downgrade immediately before CAS prevent any content write', async t => {
  for (const mode of ['blocked', 'revoked', 'viewer']) {
    const s = setup(t); await s.member('alice'); const b = await s.member('bob'); const room = await s.create(); await result(await s.invite(room.room.id, 'bob'));
    const doc = replica(t, room.state), update = edit(doc, graph => { graph.name = '被撤权后的修改'; });
    let triggered = false;
    const wrapped = { prepare: sql => s.db.prepare(sql), batch(statements) {
      if (!triggered && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) {
        triggered = true;
        if (mode === 'blocked') s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(b);
        else if (mode === 'revoked') s.db.sqlite.prepare('DELETE FROM flowline_collab_members WHERE room_id=? AND subject=?').run(room.room.id, b);
        else s.db.sqlite.prepare("UPDATE flowline_collab_members SET role='viewer' WHERE room_id=? AND subject=?").run(room.room.id, b);
      }
      return s.db.batch(statements);
    } };
    const req = await request(`${ROOT}/${room.room.id}/sync`, 'bob', { method: 'POST', body: { clientId: 'race', stateVector: encodeBase64(Y.encodeStateVector(doc)), update: encodeBase64(update), presence: { selection: [] } } });
    await result(await handleCollabRequest(req, { ...s.env, DB: wrapped }, { now: () => s.time }), 403, mode === 'viewer' ? 'read_only' : 'room_access_denied');
    assert.equal(triggered, true); assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, 1);
    assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_presence').get().n, 0);
  }
});

test('invalid, incomplete and oversized updates are never stored; room identity cannot be replaced', async t => {
  const s = setup(t); await s.member('alice'); const room = await s.create();
  for (const change of [doc => doc.getMap('meta').set('id', crypto.randomUUID()), doc => doc.getMap('meta').set('kind', 'mind'), doc => doc.getMap('unknown').set('payload', 'hidden'), doc => doc.getMap('nodes').values().next().value.set('owner', 'forged')]) {
    const doc = replica(t, room.state), vector = Y.encodeStateVector(doc); change(doc);
    await result(await s.sync(room.room.id, doc, 'alice', { update: Y.encodeStateAsUpdate(doc, vector) }), 400, 'invalid_collab_state');
  }
  const fragmented = replica(t, room.state), node = fragmented.getMap('nodes').values().next().value;
  node.set('x', 123); const gapVector = Y.encodeStateVector(fragmented); node.set('y', 456);
  await result(await s.sync(room.room.id, fragmented, 'alice', { update: Y.encodeStateAsUpdate(fragmented, gapVector) }), 400, 'invalid_collab_state');
  const clean = replica(t, room.state);
  const base = { clientId: 'invalid', stateVector: encodeBase64(Y.encodeStateVector(clean)) };
  await result(await s.call(`${ROOT}/${room.room.id}/sync`, 'alice', { method: 'POST', body: { ...base, update: '%%%not-base64' } }), 400, 'invalid_request');
  await result(await s.call(`${ROOT}/${room.room.id}/sync`, 'alice', { method: 'POST', body: { ...base, update: encodeBase64(new Uint8Array(262145)) } }), 413, 'collab_too_large');
  assert.equal((await result(await s.call(`${ROOT}/${room.room.id}`))).state, room.state);
});

test('individually bounded valid deltas cannot grow the materialized graph past one MiB', async t => {
  const s = setup(t); await s.member('alice'); const room = await s.create('alice', createDiagram('blank')), doc = replica(t, room.state);
  let accepted = 1;
  for (let batch = 0; batch < 5; batch++) {
    // Bypass the UI validator as a direct API caller could, preserving valid
    // node field types while testing the server's cumulative capacity limit.
    const vector = Y.encodeStateVector(doc);
    doc.transact(() => {
      for (let i = 0; i < 56; i++) {
        const node = createNode('rect', i * 200, batch * 100, { label: 'a'.repeat(4000) }), map = new Y.Map();
        for (const [key, value] of Object.entries(node)) if (key !== 'id') map.set(key, key === 'label' ? new Y.Text(value) : value);
        map.set('_order', batch * 56 + i); doc.getMap('nodes').set(node.id, map);
      }
    });
    const delta = Y.encodeStateAsUpdate(doc, vector);
    assert.ok(delta.byteLength < 262144);
    const response = await s.sync(room.room.id, doc, 'alice', { update: delta });
    if (batch < 4) { await result(response); accepted++; }
    else await result(response, 413, 'collab_too_large');
  }
  const stored = await result(await s.call(`${ROOT}/${room.room.id}`));
  assert.equal(stored.revision, accepted); assert.equal(materializeCollabDocument(replica(t, stored.state)).nodes.length, 224);
});

test('room caps and per-day creation limits are durable and room ACL capacity stays atomic', async t => {
  const s = setup(t); await s.member('alice');
  let first; for (let i = 0; i < 10; i++) { const room = await s.create('alice', createDiagram('blank')); first ||= room; }
  await result(await s.call(ROOT, 'alice', { method: 'POST', body: { diagram: createDiagram('blank') } }), 429, 'room_create_limited');
  s.advance(86400000); for (let i = 0; i < 10; i++) await s.create('alice', createDiagram('blank'));
  s.advance(86400000); await result(await s.call(ROOT, 'alice', { method: 'POST', body: { diagram: createDiagram('blank') } }), 409, 'room_limit');
  for (let i = 0; i < 8; i++) await s.member(`friend-${i}`);
  for (let i = 0; i < 6; i++) await result(await s.invite(first.room.id, `friend-${i}`));
  const responses = await Promise.all([s.invite(first.room.id, 'friend-6'), s.invite(first.room.id, 'friend-7')]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  assert.equal((await result(await s.call(`${ROOT}/${first.room.id}/members`))).members.length, 8);
});

test('durable per-user and global mutation budgets deny writes without consuming state or presence', async t => {
  for (const who of ['user', 'global']) {
    const s = setup(t); const alice = await s.member('alice'); const room = await s.create();
    s.db.sqlite.prepare("INSERT INTO flowline_collab_limits VALUES('mutation',?,?,?)").run(who === 'user' ? alice : 'global', Math.floor(s.time / 60000), who === 'user' ? 120 : 3000);
    const doc = replica(t, room.state), update = edit(doc, graph => { graph.name = '超额不应保存'; });
    const response = await s.sync(room.room.id, doc, 'alice', { update, presence: { selection: [] } }); assert.ok(Number(response.headers.get('Retry-After')) > 0);
    await result(response, 429, 'collab_rate_limited');
    assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, 1);
    assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_presence').get().n, 0);
    // Read-only polling stays available, and the next minute permits the edit.
    await result(await s.sync(room.room.id, replica(t, room.state))); s.advance(60000);
    await result(await s.sync(room.room.id, doc, 'alice', { update }));
    assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, 2);
  }
});

test('foreign-origin calls, unexpected owner fields and malformed routes are rejected before room mutation', async t => {
  const s = setup(t); await s.member('alice'); const room = await s.create();
  for (const origin of ['', 'https://other.invalid']) await result(await s.call(ROOT, 'alice', { method: 'POST', headers: { Origin: origin }, body: { diagram: createDiagram('blank') } }), 403, 'forbidden_origin');
  await result(await s.call(`${ROOT}/${room.room.id}/members`, 'alice', { method: 'PUT', body: { email: 'bob@example.invalid', role: 'owner' } }), 400, 'invalid_request');
  await result(await s.call(`${ROOT}/${room.room.id}/sync`, 'alice', { method: 'POST', body: { stateVector: 'AA==', clientId: 'safe', subject: await subject('owner') } }), 400, 'invalid_request');
  await result(await s.call(`${ROOT}/not-a-room`), 404, 'not_found');
  await result(await s.call(`${ROOT}/${room.room.id}/`), 404, 'not_found');
  await result(await s.call(`${ROOT}/${room.room.id}/sync/`, 'alice', { method: 'POST', body: {} }), 404, 'not_found');
  await result(await s.call(`${ROOT}/${room.room.id}`, 'alice', { method: 'PUT', body: {} }), 405, 'method_not_allowed');
});

test('AI snapshot revision must be a nonnegative safe integer on an update and cannot combine with history guard', async t => {
  const s=setup(t);await s.member('alice');const room=await s.create(),doc=replica(t,room.state);
  const update=encodeBase64(edit(doc,graph=>{graph.name='AI候选';}));
  const base={stateVector:encodeBase64(Y.encodeStateVector(doc)),clientId:'snapshot-check',update};
  for(const snapshotRevision of [-1,1.5,'1',null,Number.MAX_SAFE_INTEGER+1]) await result(await s.call(`${ROOT}/${room.room.id}/sync`,'alice',{method:'POST',body:{...base,snapshotRevision}}),400,'invalid_request');
  await result(await s.call(`${ROOT}/${room.room.id}/sync`,'alice',{method:'POST',body:{...base,update:undefined,snapshotRevision:1}}),400,'invalid_request');
  await result(await s.call(`${ROOT}/${room.room.id}/sync`,'alice',{method:'POST',body:{...base,snapshotRevision:1,historyRevision:1}}),400,'invalid_request');
  assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision,1);
});

test('four live sessions are atomic with document writes and an expired session cannot bypass the cap', async t => {
  const s = setup(t); const alice = await s.member('alice'); const room = await s.create(), doc = replica(t, room.state);
  for (let i = 0; i < 4; i++) await result(await s.sync(room.room.id, doc, 'alice', { clientId: `tab-${i}`, presence: { selection: [] } }));
  const update = edit(doc, graph => { graph.name = '不能部分保存'; });
  await result(await s.sync(room.room.id, doc, 'alice', { clientId: 'tab-4', update, presence: { selection: [] } }), 429, 'presence_sessions_full');
  assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, 1);
  assert.equal(s.db.sqlite.prepare("SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject=?").get(alice).requests, 4);
  s.advance(15001);
  for (let i = 4; i < 8; i++) await result(await s.sync(room.room.id, replica(t, room.state), 'alice', { clientId: `tab-${i}`, presence: { selection: [] } }));
  await result(await s.sync(room.room.id, doc, 'alice', { clientId: 'tab-0', update, presence: { selection: [] } }), 429, 'presence_sessions_full');
  assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, 1);
  const saved = await result(await s.sync(room.room.id, doc, 'alice', { clientId: 'tab-4', update, presence: { selection: [] } })); assert.equal(saved.revision, 2);
  assert.equal(saved.peers.length, 4);
});

test('only one simultaneous writer can consume the last global mutation slot', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); const ar = await s.create(), br = await s.create('bob');
  const a = replica(t, ar.state), b = replica(t, br.state), au = edit(a, graph => { graph.name = '并发 A'; }), bu = edit(b, graph => { graph.name = '并发 B'; });
  s.db.sqlite.prepare("INSERT INTO flowline_collab_limits VALUES('mutation','global',?,2999)").run(Math.floor(s.time / 60000));
  const responses = await Promise.all([s.sync(ar.room.id, a, 'alice', { update: au }), s.sync(br.room.id, b, 'bob', { update: bu })]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429]);
  assert.equal(s.db.sqlite.prepare("SELECT requests FROM flowline_collab_limits WHERE scope='mutation' AND subject='global'").get().requests, 3000);
  assert.deepEqual(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms ORDER BY revision').all().map(row => row.revision), [1, 2]);
});

test('a slow upload cannot reuse an expired quota bucket after current-window budget is exhausted', async t => {
  const s = setup(t); const alice = await s.member('alice'); const room = await s.create(), doc = replica(t, room.state);
  const update = edit(doc, graph => { graph.name = '延迟请求不能绕过限流'; });
  s.db.sqlite.prepare("INSERT INTO flowline_collab_limits VALUES('mutation',?,?,120)").run(alice, Math.floor(s.time / 60000));
  let releaseBody, signalRead;
  const released = new Promise(resolve => { releaseBody = resolve; }), reading = new Promise(resolve => { signalRead = resolve; });
  const payload = new TextEncoder().encode(JSON.stringify({ clientId: 'slow', stateVector: encodeBase64(Y.encodeStateVector(doc)), update: encodeBase64(update) }));
  const stream = new ReadableStream({ async pull(controller) { signalRead(); await released; controller.enqueue(payload); controller.close(); } }, { highWaterMark: 0 });
  const base = await request(`${ROOT}/${room.room.id}/sync`, 'alice', { method: 'POST' });
  const pending = handleCollabRequest(new Request(base, { body: stream, duplex: 'half' }), s.env, { now: () => s.time });
  await reading;
  s.advance(120000);
  s.db.sqlite.prepare("INSERT INTO flowline_collab_limits VALUES('mutation',?,?,120)").run(alice, Math.floor(s.time / 60000));
  // A normal poll removes expired rows while the first upload is still open.
  await result(await s.sync(room.room.id, replica(t, room.state)));
  releaseBody(); await result(await pending, 429, 'collab_rate_limited');
  assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, 1);
});

test('CAS contention is bounded to three attempts without losing the unsaved local update', async t => {
  const s = setup(t); await s.member('alice'); const room = await s.create(), doc = replica(t, room.state), update = edit(doc, graph => { graph.name = '保留本地'; });
  let attempts = 0;
  const wrapped = { prepare: sql => s.db.prepare(sql), batch(statements) {
    if (statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) { attempts++; s.db.sqlite.prepare('UPDATE flowline_collab_rooms SET revision=revision+1').run(); }
    return s.db.batch(statements);
  } };
  const req = await request(`${ROOT}/${room.room.id}/sync`, 'alice', { method: 'POST', body: { clientId: 'busy', stateVector: encodeBase64(Y.encodeStateVector(doc)), update: encodeBase64(update) } });
  await result(await handleCollabRequest(req, { ...s.env, DB: wrapped }, { now: () => s.time }), 409, 'sync_busy');
  assert.equal(attempts, 3); assert.equal((await result(await s.call(`${ROOT}/${room.room.id}`))).state, room.state);
  assert.equal(materializeCollabDocument(doc).name, '保留本地');
  assert.equal(s.db.sqlite.prepare("SELECT COUNT(*) n FROM flowline_collab_limits WHERE scope='mutation'").get().n, 0);
});

test('invite rechecks target membership inside the same transaction and email remains bound to subject', async t => {
  const s = setup(t); await s.member('alice'); const bob = await s.member('bob'); const room = await s.create();
  let triggered = false;
  const wrapped = { prepare: sql => s.db.prepare(sql), batch(statements) {
    if (!triggered && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET write_token='))) { triggered = true; s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(bob); }
    return s.db.batch(statements);
  } };
  const req = await request(`${ROOT}/${room.room.id}/members`, 'alice', { method: 'PUT', body: { email: 'bob@example.invalid', role: 'editor' } });
  await result(await handleCollabRequest(req, { ...s.env, DB: wrapped }, { now: () => s.time }), 400, 'recipient_unavailable');
  assert.equal(triggered, true); assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_members').get().n, 0);
  s.db.sqlite.prepare("UPDATE flowline_members SET status='member' WHERE subject=?").run(bob);
  await result(await s.call(ROOT, 'bob', { email: 'renamed@example.invalid' }));
  await result(await s.invite(room.room.id, 'bob'), 400, 'recipient_unavailable');
  const invited = await result(await s.call(`${ROOT}/${room.room.id}/members`, 'alice', { method: 'PUT', body: { email: 'renamed@example.invalid', role: 'viewer' } }));
  assert.equal(invited.members.find(member => member.subject === bob).email, 'renamed@example.invalid');
});

test('storage failures redact details and a failed transaction rolls back state, presence and quota together', async t => {
  const s = setup(t); await s.member('alice'); const room = await s.create(), doc = replica(t, room.state), update = edit(doc, graph => { graph.name = '事务回滚'; });
  let injected = false;
  const wrapped = { prepare: sql => s.db.prepare(sql), async batch(statements) {
    if (statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) { s.db.state.failBatchAt = 3; injected = true; }
    try { return await s.db.batch(statements); } finally { s.db.state.failBatchAt = null; }
  } };
  const req = await request(`${ROOT}/${room.room.id}/sync`, 'alice', { method: 'POST', body: { clientId: 'failure', stateVector: encodeBase64(Y.encodeStateVector(doc)), update: encodeBase64(update), presence: { selection: [] } } });
  const failure = await result(await handleCollabRequest(req, { ...s.env, DB: wrapped }, { now: () => s.time }), 503, 'storage_unavailable');
  assert.equal(injected, true); assert.ok(!JSON.stringify(failure).includes('SYNTHETIC_PRIVATE'));
  assert.equal((await result(await s.call(`${ROOT}/${room.room.id}`))).state, room.state);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_presence').get().n, 0);
  assert.equal(s.db.sqlite.prepare("SELECT COUNT(*) n FROM flowline_collab_limits WHERE scope='mutation'").get().n, 0);
  await result(await handleCollabRequest(await request(ROOT), {}), 503, 'storage_unavailable');
});
