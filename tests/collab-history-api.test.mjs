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
    async sync(id, doc, user = 'alice', { update, clientId = 'tab-' + user, presence, generation } = {}) {
      return state.call(`${ROOT}/${id}/sync`, user, { method: 'POST', body: { stateVector: encodeBase64(Y.encodeStateVector(doc)), clientId, ...(update ? { update: encodeBase64(update) } : {}), ...(presence ? { presence } : {}), ...(generation === undefined ? {} : { generation }) } });
    },
  }; return state;
}
function replica(t, encoded) { const doc = new Y.Doc(); Y.applyUpdate(doc, decodeBase64(encoded)); t.after(() => doc.destroy()); return doc; }
function edit(doc, change) {
  const before = materializeCollabDocument(doc), next = clone(before), vector = Y.encodeStateVector(doc); change(next);
  applyDiagramDiff(doc, before, next, 'local'); return Y.encodeStateAsUpdate(doc, vector);
}

const remove = (s, room, user = 'alice') => s.call(`${ROOT}/${room.id}`, user, { method: 'DELETE', body: { expectedRevision: room.revision, expectedGeneration: room.generation } });
const recover = (s, id, deletionToken, user = 'alice') => s.call(`${ROOT}/${id}/restore`, user, { method: 'POST', body: { deletionToken } });

test('collaboration history is persisted with exact revisions and isolated by current room access', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); await s.member('charlie');
  const created = await s.create(), id = created.room.id; await result(await s.invite(id, 'bob', 'viewer'));
  const a = replica(t, created.state), update = edit(a, next => { next.nodes[0].label = '历史第二版'; });
  await result(await s.sync(id, a, 'alice', { update, generation: 1 }));
  const list = await result(await s.call(`${ROOT}/${id}/history`, 'bob'));
  assert.deepEqual(list.versions.map(v => v.revision), [2, 1]);
  const old = await result(await s.call(`${ROOT}/${id}/history/${list.versions[1].id}`, 'bob'));
  assert.equal(old.document.nodes[0].label, createDiagram('flow').nodes[0].label); assert.equal(old.revision, 2); assert.equal(old.generation, 1);
  for (const user of ['charlie', 'owner']) for (const path of [`${ROOT}/${id}/history`, `${ROOT}/${id}/history/${list.versions[0].id}`]) await result(await s.call(path, user), 403);
  const other = await s.create(); await result(await s.call(`${ROOT}/${other.room.id}/history/${list.versions[0].id}`), 404, 'version_not_found');
  await result(await s.call(`${ROOT}/${id}/members/${await subject('bob')}`, 'alice', { method: 'DELETE' }));
  await result(await s.call(`${ROOT}/${id}/history`, 'bob'), 403);
});

test('owner trash lifecycle retains latest content and permissions, old sessions cannot modify a restored room', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); await s.member('charlie');
  const created = await s.create(), id = created.room.id; await result(await s.invite(id, 'bob'));
  const bob = replica(t, created.state), update = edit(bob, next => { next.nodes[1].label = 'Bob 最新内容'; });
  const synced = await result(await s.sync(id, bob, 'bob', { update, generation: 1 }));
  await result(await remove(s, created.room), 409, 'room_lifecycle_conflict');
  await result(await remove(s, synced.room, 'bob'), 403);
  const deleted = await result(await remove(s, synced.room));
  assert.equal(deleted.room.generation, 2); assert.equal(deleted.room.revision, 3);
  assert.equal((await result(await remove(s, synced.room))).deletionToken, deleted.deletionToken);
  assert.deepEqual((await result(await s.call(ROOT, 'bob'))).rooms, []);
  assert.deepEqual((await result(await s.call(`${ROOT}/trash`, 'bob'))).rooms, []);
  for (const user of ['alice', 'bob']) await result(await s.call(`${ROOT}/${id}`, user), 410, 'room_deleted');
  await result(await s.call(`${ROOT}/${id}/trash`, 'charlie'), 403);
  await result(await s.invite(id, 'charlie'), 403);
  await result(await s.sync(id, bob, 'bob', { generation: 1 }), 410, 'room_deleted');
  const trash = await result(await s.call(`${ROOT}/${id}/trash`)); assert.equal(trash.document.nodes[1].label, 'Bob 最新内容');
  await result(await recover(s, id, deleted.deletionToken, 'bob'), 403);
  const restored = await result(await recover(s, id, deleted.deletionToken));
  assert.equal(restored.room.generation, 3); assert.equal(restored.revision, 4);
  assert.equal(materializeCollabDocument(replica(t, restored.state)).nodes[1].label, 'Bob 最新内容');
  assert.equal((await result(await s.call(`${ROOT}/${id}`, 'bob'))).room.role, 'editor');
  const staleUpdate = edit(bob, next => { next.nodes[1].label = '旧会话不应覆盖'; });
  for (const generation of [undefined, 1, 2]) await result(await s.sync(id, bob, 'bob', { update: staleUpdate, generation }), 409, 'room_generation_changed');
  const fresh = replica(t, restored.state), freshUpdate = edit(fresh, next => { next.nodes[2].label = '恢复后的新修改'; });
  await result(await s.sync(id, fresh, 'bob', { update: freshUpdate, generation: 3 }));
  const retry = await result(await recover(s, id, deleted.deletionToken)); assert.equal(retry.revision, 5); assert.equal(materializeCollabDocument(replica(t, retry.state)).nodes[2].label, '恢复后的新修改');
  assert.equal((await result(await s.call(`${ROOT}/trash`))).rooms.length, 0);
  await result(await remove(s, synced.room), 409, 'room_lifecycle_conflict');
  const deletedAgain = await result(await remove(s, retry.room)); assert.notEqual(deletedAgain.deletionToken, deleted.deletionToken);
  await result(await recover(s, id, deleted.deletionToken), 409, 'room_lifecycle_conflict');
});

test('delete CAS rejects a peer edit arriving after preview read and commits no partial history or presence changes', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob');
  const created = await s.create(), id = created.room.id; await result(await s.invite(id, 'bob'));
  const bob = replica(t, created.state), update = edit(bob, next => { next.nodes[0].label = '提交边界的新修改'; });
  const batch = s.db.batch.bind(s.db); let injected = false;
  s.db.batch = async statements => {
    if (!injected && statements.some(x => x.sql.startsWith('UPDATE flowline_collab_rooms AS r SET deleted_at='))) {
      injected = true; await result(await s.sync(id, bob, 'bob', { update, generation: 1 }));
    }
    return batch(statements);
  };
  await result(await remove(s, created.room), 409, 'room_lifecycle_conflict'); assert.equal(injected, true);
  const fresh = await result(await s.call(`${ROOT}/${id}`)); assert.equal(fresh.revision, 2); assert.equal(fresh.room.generation, 1);
  assert.equal(materializeCollabDocument(replica(t, fresh.state)).nodes[0].label, '提交边界的新修改');
  assert.deepEqual((await result(await s.call(`${ROOT}/trash`))).rooms, []);
  assert.equal((await result(await s.call(`${ROOT}/${id}/history`))).versions.length, 2);
});

test('lifecycle checks membership at commit, and database failure rolls back deletion and history', async t => {
  for (const mode of ['blocked', 'failed']) {
    const s = setup(t), alice = await s.member('alice'), created = await s.create();
    const batch = s.db.batch.bind(s.db); let injected = false;
    s.db.batch = statements => {
      if (!injected && statements.some(x => x.sql.startsWith('UPDATE flowline_collab_rooms AS r SET deleted_at='))) {
        injected = true;
        if (mode === 'blocked') s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(alice);
        else s.db.state.failBatchAt = 3;
      }
      return batch(statements);
    };
    await result(await remove(s, created.room), mode === 'blocked' ? 403 : 503);
    const stored = s.db.sqlite.prepare('SELECT revision,generation,deleted_at FROM flowline_collab_rooms').get();
    assert.deepEqual({ ...stored }, { revision: 1, generation: 1, deleted_at: null });
    assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_history').get().n, 1);
  }
});

test('history preserves latest fifty revisions and failed sync cannot create phantom versions', async t => {
  const s = setup(t); await s.member('alice'); const created = await s.create(), id = created.room.id, a = replica(t, created.state);
  for (let i = 0; i < 55; i++) { s.advance(1000); const update = edit(a, next => { next.nodes[0].label = `版本 ${i}`; }); await result(await s.sync(id, a, 'alice', { update })); }
  const list = await result(await s.call(`${ROOT}/${id}/history`)); assert.equal(list.versions.length, 50); assert.equal(list.versions[0].revision, 56); assert.equal(list.versions.at(-1).revision, 7);
  const revision = s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision;
  const batch = s.db.batch.bind(s.db);
  s.db.batch = statements => { if (statements.some(x => x.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) s.db.state.failBatchAt = 3; return batch(statements); };
  const update = edit(a, next => { next.nodes[0].label = '失败的版本'; }); await result(await s.sync(id, a, 'alice', { update }), 503);
  assert.equal(s.db.sqlite.prepare('SELECT revision FROM flowline_collab_rooms').get().revision, revision);
  assert.equal(s.db.sqlite.prepare('SELECT MAX(revision) revision FROM flowline_collab_history').get().revision, revision);
});

test('trash retention expires only current owners expired rooms with associated data', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob');
  const a = await s.create(), b = await s.create('bob');
  await result(await remove(s, a.room)); await result(await remove(s, b.room, 'bob'));
  s.advance(30 * 86400000 + 1);
  assert.deepEqual((await result(await s.call(`${ROOT}/trash`))).rooms, []);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_rooms WHERE id=?').get(b.room.id).n, 1);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_history WHERE room_id=?').get(a.room.id).n, 0);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_rooms WHERE id=?').get(a.room.id).n, 0);
});

test('trash capacity does not silently evict unexpired rooms and restores respect active room quota', async t => {
  const s = setup(t); await s.member('alice'); const created = await s.create();
  const insert = s.db.sqlite.prepare('INSERT INTO flowline_collab_rooms(id,owner_subject,name,state,revision,created_at,updated_at,write_token,generation,deleted_at,deletion_token) SELECT ?,owner_subject,name,state,revision,created_at,updated_at,write_token,generation,?,? FROM flowline_collab_rooms WHERE id=?');
  for (let i = 0; i < 100; i++) insert.run(crypto.randomUUID(), s.time, crypto.randomUUID(), created.room.id);
  await result(await remove(s, created.room), 413, 'collab_trash_full');
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_rooms WHERE deleted_at IS NOT NULL').get().n, 100);
  s.db.sqlite.prepare('DELETE FROM flowline_collab_rooms WHERE deleted_at IS NOT NULL').run();
  const deleted = await result(await remove(s, created.room));
  for (let i = 0; i < 20; i++) insert.run(crypto.randomUUID(), null, null, created.room.id);
  await result(await recover(s, created.room.id, deleted.deletionToken), 409, 'room_limit');
  assert.equal(s.db.sqlite.prepare('SELECT generation FROM flowline_collab_rooms WHERE id=?').get(created.room.id).generation, 2);
});

test('history restore snapshot CAS rejects a simultaneous peer write without changing peer content', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); const created = await s.create(), id = created.room.id; await result(await s.invite(id, 'bob'));
  const first = replica(t, created.state), update = edit(first, next => { next.nodes[0].label = '第二版'; }); await result(await s.sync(id, first, 'alice', { update }));
  const current = await result(await s.call(`${ROOT}/${id}`)), a = replica(t, current.state), b = replica(t, current.state);
  const undoUpdate = edit(a, next => { next.nodes[0].label = '历史版本恢复'; }), peerUpdate = edit(b, next => { next.nodes[1].label = '同伴正在编辑'; });
  const batch = s.db.batch.bind(s.db); let injected = false;
  s.db.batch = async statements => { if (!injected && statements.some(x => x.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) { injected = true; await result(await s.sync(id, b, 'bob', { update: peerUpdate })); } return batch(statements); };
  await result(await s.call(`${ROOT}/${id}/sync`, 'alice', { method: 'POST', body: { stateVector: encodeBase64(Y.encodeStateVector(a)), clientId: 'restore', update: encodeBase64(undoUpdate), snapshotRevision: current.revision, generation: 1 } }), 409, 'snapshot_conflict');
  const fresh = await result(await s.call(`${ROOT}/${id}`)), graph = materializeCollabDocument(replica(t, fresh.state));
  assert.equal(graph.nodes[0].label, '第二版'); assert.equal(graph.nodes[1].label, '同伴正在编辑');
  assert.equal((await result(await s.call(`${ROOT}/${id}/history`))).versions.length, 3);
});


test('a presence-only old session racing with delete and restore cannot write presence or charge its quota', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob');
  const created = await s.create(), id = created.room.id; await result(await s.invite(id, 'bob'));
  const b = replica(t, created.state), batch = s.db.batch.bind(s.db); let injected = false;
  s.db.batch = async statements => {
    if (!injected && statements.some(x => x.sql.startsWith('INSERT INTO flowline_collab_presence'))) {
      injected = true;
      const deleted = await result(await remove(s, created.room));
      await result(await recover(s, id, deleted.deletionToken));
    }
    return batch(statements);
  };
  await result(await s.sync(id, b, 'bob', { generation: 1, presence: { selection: [] } }), 409, 'room_generation_changed');
  assert.equal(injected, true);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_presence').get().n, 0);
  assert.equal(s.db.sqlite.prepare("SELECT COUNT(*) n FROM flowline_collab_limits WHERE scope='mutation' AND subject=?").get(await subject('bob')).n, 0);
  assert.equal((await result(await s.call(`${ROOT}/${id}`))).room.generation, 3);
});


test('trash purge requires current deletion token and owner, removes children atomically, and never deletes active or reincarnated rooms', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob'); const created = await s.create(), id = created.room.id;
  await result(await s.invite(id, 'bob'));
  const purge = (token, user = 'alice') => s.call(`${ROOT}/${id}/trash`, user, { method: 'DELETE', body: { deletionToken: token } });
  await result(await purge(crypto.randomUUID()), 409, 'room_lifecycle_conflict');
  const deleted = await result(await remove(s, created.room));
  await result(await purge(deleted.deletionToken, 'bob'), 403);
  await result(await purge(crypto.randomUUID()), 409, 'room_lifecycle_conflict');
  const restored = await result(await recover(s, id, deleted.deletionToken));
  await result(await purge(deleted.deletionToken), 409, 'room_lifecycle_conflict');
  const again = await result(await remove(s, restored.room));
  await result(await purge(deleted.deletionToken), 409, 'room_lifecycle_conflict');
  const batch = s.db.batch.bind(s.db); let failed = false;
  s.db.batch = statements => { if (!failed && statements.some(x => x.sql.startsWith('DELETE FROM flowline_collab_rooms WHERE id=? AND write_token=?'))) { failed = true; s.db.state.failBatchAt = 4; } return batch(statements); };
  await result(await purge(again.deletionToken), 503); s.db.state.failBatchAt = null;
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_members WHERE room_id=?').get(id).n, 1);
  assert.ok(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_history WHERE room_id=?').get(id).n > 0);
  assert.equal((await result(await purge(again.deletionToken))).purged, true);
  for (const table of ['flowline_collab_history', 'flowline_collab_members', 'flowline_collab_presence']) assert.equal(s.db.sqlite.prepare(`SELECT COUNT(*) n FROM ${table} WHERE room_id=?`).get(id).n, 0);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_rooms WHERE id=?').get(id).n, 0);
});

test('purge racing a restore or membership revocation cannot delete an active room or its members/history', async t => {
  for (const mode of ['restore', 'revoked']) {
    const s = setup(t), alice = await s.member('alice'), created = await s.create(), id = created.room.id;
    const deleted = await result(await remove(s, created.room)), batch = s.db.batch.bind(s.db); let injected = false;
    s.db.batch = async statements => {
      if (!injected && statements.some(x => x.sql.startsWith('DELETE FROM flowline_collab_rooms WHERE id=? AND write_token=?'))) {
        injected = true;
        if (mode === 'restore') await result(await recover(s, id, deleted.deletionToken));
        else s.db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(alice);
      }
      return batch(statements);
    };
    await result(await s.call(`${ROOT}/${id}/trash`, 'alice', { method: 'DELETE', body: { deletionToken: deleted.deletionToken } }), mode === 'restore' ? 409 : 403);
    assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_rooms WHERE id=?').get(id).n, 1);
    assert.ok(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_collab_history WHERE room_id=?').get(id).n > 0);
    if (mode === 'restore') assert.equal(s.db.sqlite.prepare('SELECT deleted_at FROM flowline_collab_rooms WHERE id=?').get(id).deleted_at, null);
  }
});

test('legacy rooms acquire baseline history lazily and owner history budget never prunes another account', async t => {
  const s = setup(t); await s.member('alice'); await s.member('bob');
  const a = await s.create(), b = await s.create('bob');
  s.db.sqlite.prepare('DELETE FROM flowline_collab_history WHERE room_id=?').run(a.room.id);
  const legacy = await result(await s.call(`${ROOT}/${a.room.id}/history`)); assert.equal(legacy.versions.length, 1); assert.equal(legacy.versions[0].revision, 1);
  // Exercise the byte-accounting boundary without allocating 128 MiB fixtures.
  // Production history bytes are computed from the exact serialized snapshot.
  s.db.sqlite.prepare('UPDATE flowline_collab_history SET bytes=? WHERE room_id=?').run(128 * 1024 * 1024, a.room.id);
  const doc = replica(t, a.state), update = edit(doc, d => { d.nodes[0].label = '预算内最新版本'; }); s.advance(1000);
  await result(await s.sync(a.room.id, doc, 'alice', { update }));
  const list = await result(await s.call(`${ROOT}/${a.room.id}/history`)); assert.deepEqual(list.versions.map(v => v.revision), [2]);
  assert.equal((await result(await s.call(`${ROOT}/${b.room.id}/history`, 'bob'))).versions.length, 1);
});
