import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { createCollabClient } from '../dist/collab-client.js';
import { createDiagram, createNode, createEdge, validateDiagram } from '../dist/model.js';

const ORIGIN = 'https://flowline.invalid', ROOT = '/api/collab/rooms';
const clone = value => JSON.parse(JSON.stringify(value));
const users = ['alice', 'bob', 'carol'];

async function setup(t) {
  const db = sqliteD1(), clients = {}, statuses = {}, subjects = {}, calls = [];
  const time = 20000 * 86400000 + 120000;
  const env = { DB: db, FLOWLINE_OWNER_EMAIL_HASH: await hashOwnerEmail('owner@example.invalid') };
  t.after(() => { Object.values(clients).forEach(c => c.reset()); db.close(); });
  for (const user of users) {
    subjects[user] = await hashAccountSubject(user); statuses[user] = [];
    db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(subjects[user], user, `${user}@example.invalid`, 'member', '', time, time, 'fixture');
  }
  async function api(user, url, options = {}) {
    calls.push({ user, url, method: options.method, body: options.body ? JSON.parse(options.body) : null });
    const headers = new Headers(options.headers);
    headers.set('Origin', ORIGIN); headers.set('Sec-Fetch-Site', 'same-origin');
    headers.set('oai-authenticated-user-id', user); headers.set('oai-authenticated-user-email', `${user}@example.invalid`);
    headers.set('X-Flowline-Workspace-Owner', subjects[user]);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    return handleCollabRequest(new Request(ORIGIN + url, { ...options, headers }), env, { now: () => time });
  }
  async function json(user, url, method = 'GET', body) {
    const response = await api(user, url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`); return value;
  }
  const original = createDiagram('blank'); original.nodes = [
    createNode('rect', 0, 0, { id: 'topic', label: '共同文字' }),
    createNode('rect', 200, 0, { id: 'end', label: '结束' }),
  ]; original.edges = [createEdge('topic', 'end', { id: 'line' })];
  const created = await json('alice', ROOT, 'POST', { diagram: original }), id = created.room.id;
  for (const user of users.slice(1)) await json('alice', `${ROOT}/${id}/members`, 'PUT', { email: `${user}@example.invalid`, role: 'editor' });
  for (const user of users) clients[user] = createCollabClient({ pollMs: 1000000,
    getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }),
    fetchImpl: (url, init) => api(user, url, init),
    onStatus: (state, message) => statuses[user].push({ state, message }),
  });
  await Promise.all(users.map(user => clients[user].load(id)));
  function edit(user, mutate) { const before = clients[user].getDoc(), next = clone(before); mutate(next); clients[user].commit(before, next); }
  async function converge() {
    await Promise.all(users.map(user => clients[user].retry()));
    const first = clients.alice.getDoc(); validateDiagram(first);
    for (const user of users) assert.deepEqual(clients[user].getDoc(), first);
    return first;
  }
  async function concurrent(mutate) {
    users.forEach((user, index) => edit(user, d => mutate(d, user, index)));
    await Promise.all(users.map(user => clients[user].flush())); return converge();
  }
  return { clients, statuses, edit, converge, concurrent, calls, read: () => json('alice', `${ROOT}/${id}`) };
}

test('undo of a winning concurrent coordinate cannot remove the required field or queue a corrupt write', async t => {
  const s = await setup(t), values = [123, 456, 789];
  const merged = await s.concurrent((d, user, index) => { d.nodes[0].x = values[index]; });
  const winner = users[values.indexOf(merged.nodes[0].x)], before = await s.read();
  await s.clients[winner].undo();
  assert.deepEqual(s.clients[winner].getDoc(), merged);
  assert.equal(s.clients[winner].hasPending(), false, 'a blocked field deletion never enters the upload queue');
  assert.equal(s.clients[winner].canRedo(), false);
  assert.ok(s.statuses[winner].some(x => /协作冲突的字段/.test(x.message)));
  assert.deepEqual(await s.converge(), merged);
  assert.equal((await s.read()).revision, before.revision);
});

test('a mixed text and coordinate undo keeps the conflicting field while undoing only local text', async t => {
  const s = await setup(t), values = [123, 456, 789];
  const merged = await s.concurrent((d, user, index) => { d.nodes[0].x = values[index]; d.nodes[0].label += `|${user}`; });
  const winner = users[values.indexOf(merged.nodes[0].x)];
  await s.clients[winner].undo(); await s.clients[winner].flush();
  const undone = await s.converge();
  assert.equal(undone.nodes[0].x, merged.nodes[0].x);
  assert.ok(!undone.nodes[0].label.includes(`|${winner}`));
  for (const user of users.filter(user => user !== winner)) assert.ok(undone.nodes[0].label.includes(`|${user}`));
  assert.ok(s.statuses[winner].some(x => /协作冲突的字段/.test(x.message)));
  await s.clients[winner].redo(); await s.clients[winner].flush();
  assert.deepEqual(await s.converge(), merged);
});

test('metadata and edge scalar conflicts remain valid through all participants undoing', async t => {
  for (const scenario of [
    { key: 'name', values: ['名字A', '名字B', '名字C'], set: (d, value) => { d.name = value; }, get: d => d.name },
    { key: 'edge-route', values: ['straight', 'orthogonal', 'curve'], set: (d, value) => { d.edges[0].route = value; }, get: d => d.edges[0].route },
    { key: 'node-fill', values: ['#112233', '#445566', '#778899'], set: (d, value) => { d.nodes[0].fill = value; }, get: d => d.nodes[0].fill },
  ]) {
    const s = await setup(t);
    const merged = await s.concurrent((d, user, index) => scenario.set(d, scenario.values[index]));
    const winner = users[scenario.values.indexOf(scenario.get(merged))];
    await s.clients[winner].undo(); assert.deepEqual(s.clients[winner].getDoc(), merged, scenario.key);
    for (const user of users.filter(user => user !== winner)) { await s.clients[user].undo(); await s.clients[user].flush(); validateDiagram(await s.converge()); }
  }
});

test('ordinary field edits retain repeated undo and redo after a conflicting operation was skipped', async t => {
  const s = await setup(t), values = [123, 456, 789];
  const merged = await s.concurrent((d, user, index) => { d.nodes[0].x = values[index]; });
  const winner = users[values.indexOf(merged.nodes[0].x)], client = s.clients[winner];
  await client.undo();
  for (let round = 1; round <= 5; round++) {
    s.edit(winner, d => { d.nodes[0].x = 900 + round; }); await client.flush(); await s.converge();
    for (let repeat = 0; repeat < 2; repeat++) {
      await client.undo(); await client.flush(); assert.equal((await s.converge()).nodes[0].x, round === 1 ? merged.nodes[0].x : 899 + round);
      await client.redo(); await client.flush(); assert.equal((await s.converge()).nodes[0].x, 900 + round);
    }
  }
});

test('node and edge creation/deletion still undo and redo without false conflict notices', async t => {
  const s = await setup(t), client = s.clients.alice;
  const original = client.getDoc();
  s.edit('alice', d => { d.nodes.push(createNode('diamond', 400, 0, { id: 'new', label: '判断' })); d.edges.push(createEdge('end', 'new', { id: 'new-line' })); });
  await client.flush(); const added = await s.converge();
  for (let repeat = 0; repeat < 3; repeat++) {
    await client.undo(); await client.flush(); assert.deepEqual(await s.converge(), original);
    await client.redo(); await client.flush(); assert.deepEqual(await s.converge(), added);
  }
  s.edit('alice', d => { d.nodes = d.nodes.filter(n => n.id !== 'new'); d.edges = d.edges.filter(e => e.id !== 'new-line'); });
  await client.flush(); await s.converge();
  await client.undo(); await client.flush(); assert.deepEqual(await s.converge(), added);
  await client.redo(); await client.flush(); assert.deepEqual(await s.converge(), original);
  assert.ok(!s.statuses.alice.some(x => /协作冲突的字段/.test(x.message)));
});

test('a peer-modified new node survives structural undo after an older scalar conflict', async t => {
  const s = await setup(t), values = [123, 456, 789];
  const merged = await s.concurrent((d, user, index) => { d.nodes[0].x = values[index]; });
  const winner = users[values.indexOf(merged.nodes[0].x)], peer = users.find(user => user !== winner), client = s.clients[winner];
  s.edit(winner, d => { d.nodes.push(createNode('rect', 300, 100, { id: 'new', label: '新增' })); });
  await client.flush(); await s.converge();
  s.edit(peer, d => { d.nodes.find(n => n.id === 'new').label = '同伴保留的文字'; });
  await s.clients[peer].flush(); const before = await s.converge();
  await client.undo(); assert.deepEqual(client.getDoc(), before); assert.equal(client.hasPending(), false);
  assert.deepEqual(await s.converge(), before);
});

test('AI snapshot scalar edits use the same safe history and retain subsequent peer changes', async t => {
  const s = await setup(t), client = s.clients.alice, source = client.getDoc(), proposal = clone(source);
  proposal.nodes[0].x = 200; proposal.nodes[0].label += '|AI';
  await client.applySnapshot(source, proposal); await s.converge();
  s.edit('bob', d => { d.nodes[0].fill = '#abcdef'; d.nodes[0].label += '|同伴'; });
  await s.clients.bob.flush(); await s.converge();
  await client.undo(); await client.flush(); const undone = await s.converge();
  assert.equal(undone.nodes[0].x, 0); assert.equal(undone.nodes[0].fill, '#abcdef'); assert.equal(undone.nodes[0].label, '共同文字|同伴');
  await client.redo(); await client.flush(); const redone = await s.converge();
  assert.equal(redone.nodes[0].x, 200); assert.equal(redone.nodes[0].fill, '#abcdef'); assert.equal(redone.nodes[0].label, '共同文字|AI|同伴');
});

test('a fully blocked latest field undo cannot consume an older peer-protected structural item', async t => {
  const s = await setup(t);
  for (const user of ['alice', 'bob']) s.edit(user, d => { d.nodes.push(createNode('rect', 400, 100, { id: `${user}-new`, label: '新增' })); });
  await Promise.all(['alice', 'bob'].map(user => s.clients[user].flush())); await s.converge();
  s.edit('carol', d => { for (const n of d.nodes.filter(n => n.id.endsWith('-new'))) n.label = '同伴的重要文字'; });
  await s.clients.carol.flush(); await s.converge();
  s.edit('alice', d => { d.nodes[0].x = 123; }); s.edit('bob', d => { d.nodes[0].x = 456; });
  await Promise.all(['alice', 'bob'].map(user => s.clients[user].flush())); const merged = await s.converge();
  const winner = merged.nodes[0].x === 123 ? 'alice' : 'bob', client = s.clients[winner];
  const before = await s.read();
  await client.undo(); assert.deepEqual(client.getDoc(), merged); assert.equal(client.hasPending(), false);
  await client.flush(); assert.deepEqual(await s.converge(), merged); assert.equal((await s.read()).revision, before.revision);
  await client.undo(); await client.flush(); const protectedResult = await s.converge();
  assert.equal(protectedResult.nodes.find(n => n.id === `${winner}-new`).label, '同伴的重要文字');
});

test('a blocked latest field undo leaves older structural undo for a separate guarded request', async t => {
  const s = await setup(t);
  for (const user of ['alice', 'bob']) s.edit(user, d => { d.nodes.push(createNode('rect', 400, 100, { id: `${user}-new`, label: '新增' })); });
  await Promise.all(['alice', 'bob'].map(user => s.clients[user].flush())); await s.converge();
  s.edit('alice', d => { d.nodes[0].x = 123; }); s.edit('bob', d => { d.nodes[0].x = 456; });
  await Promise.all(['alice', 'bob'].map(user => s.clients[user].flush())); const merged = await s.converge();
  const winner = merged.nodes[0].x === 123 ? 'alice' : 'bob', client = s.clients[winner];
  await client.undo(); assert.deepEqual(client.getDoc(), merged); assert.equal(client.hasPending(), false);
  const callStart = s.calls.length;
  await client.undo(); await client.flush(); const removed = await s.converge();
  assert.ok(!removed.nodes.some(n => n.id === `${winner}-new`));
  assert.ok(s.calls.slice(callStart).some(call => call.user === winner && Number.isInteger(call.body?.historyRevision)), 'older structural change still commits with CAS');
});

test('successive local field changes undo and redo one selected entry at a time', async t => {
  const s = await setup(t), client = s.clients.alice;
  s.edit('alice', d => { d.nodes[0].x = 100; }); await client.flush(); await s.converge();
  s.edit('alice', d => { d.nodes[0].x = 200; }); await client.flush(); await s.converge();
  for (let round = 0; round < 3; round++) {
    for (const x of [100, 0]) { await client.undo(); await client.flush(); assert.equal((await s.converge()).nodes[0].x, x); }
    for (const x of [100, 200]) { await client.redo(); await client.flush(); assert.equal((await s.converge()).nodes[0].x, x); }
  }
  assert.ok(!s.statuses.alice.some(x => /协作冲突的字段/.test(x.message)));
});

test('a remote-invalidated latest redo cannot consume an older structural redo without CAS', async t => {
  const s = await setup(t), client = s.clients.alice;
  s.edit('alice', d => { d.nodes[0].x = 100; }); await client.flush(); await s.converge();
  s.edit('alice', d => { d.nodes.push(createNode('rect', 400, 100, { id: 'redo-new', label: '重做结构' })); });
  await client.flush(); await s.converge();
  await client.undo(); await client.flush(); await s.converge();
  await client.undo(); await client.flush(); await s.converge();
  s.edit('bob', d => { d.nodes[0].x = 200; }); s.edit('carol', d => { d.nodes[0].x = 300; });
  await Promise.all(['bob', 'carol'].map(user => s.clients[user].flush())); const before = await s.converge();
  await client.redo(); assert.deepEqual(client.getDoc(), before); assert.equal(client.hasPending(), false);
  const callStart = s.calls.length;
  await client.redo(); await client.flush(); const restored = await s.converge();
  assert.equal(restored.nodes[0].x, before.nodes[0].x);
  assert.ok(restored.nodes.some(n => n.id === 'redo-new'));
  assert.ok(s.calls.slice(callStart).some(call => call.user === 'alice' && Number.isInteger(call.body?.historyRevision)));
});

test('concurrent boolean fields remain present through each participant undoing and editing again', async t => {
  const s = await setup(t);
  await s.concurrent(d => { d.nodes[0].bold = true; });
  for (const user of users) {
    await s.clients[user].undo(); await s.clients[user].flush(); const diagram = await s.converge();
    assert.equal(typeof diagram.nodes[0].bold, 'boolean');
  }
  s.edit('alice', d => { d.nodes[0].bold = !d.nodes[0].bold; }); await s.clients.alice.flush();
  const edited = await s.converge();
  await s.clients.alice.undo(); await s.clients.alice.flush(); assert.notEqual((await s.converge()).nodes[0].bold, edited.nodes[0].bold);
  await s.clients.alice.redo(); await s.clients.alice.flush(); assert.equal((await s.converge()).nodes[0].bold, edited.nodes[0].bold);
});
