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

async function setup(t, configure = () => {}) {
  const db = sqliteD1(), clients = {}, statuses = {}, subjects = {}, calls = [], hooks = {};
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
    if (options.body && JSON.parse(options.body).historyRevision !== undefined && hooks.beforeHistoryWrite) { const run = hooks.beforeHistoryWrite; hooks.beforeHistoryWrite = null; await run(); }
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
  configure(original);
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
  return { clients, statuses, edit, converge, concurrent, calls, hooks, read: () => json('alice', `${ROOT}/${id}`) };
}


for (const scenario of [
  {name:'logical group membership',configure:()=>{},set:(d,v)=>{d.nodes[0].groupId=v;},get:d=>d.nodes[0].groupId,values:['group-a','group-b','group-c']},
  {name:'label offset',configure:()=>{},set:(d,v)=>{d.edges[0].labelOffsetX=v;},get:d=>d.edges[0].labelOffsetX,values:[123,456,789]},
  {name:'manual bends',configure:()=>{},set:(d,v)=>{d.edges[0].waypoints=[{x:v,y:100}];},get:d=>d.edges[0].waypoints?.[0].x,values:[123,456,789]},
  {name:'container membership',configure:d=>{for (const id of ['box-a','box-b','box-c']) d.nodes.push(createNode('container',-40,-40,{id,w:700,h:300}));},set:(d,v)=>{d.nodes[0].parentId=v;},get:d=>d.nodes[0].parentId,values:['box-a','box-b','box-c']},
]) test(`concurrent ${scenario.name} undo preserves peer changes and never removes the field`, async t=>{
  const s=await setup(t,scenario.configure);
  const merged=await s.concurrent((d,user,index)=>scenario.set(d,scenario.values[index]));
  const winner=users[scenario.values.indexOf(scenario.get(merged))], revision=(await s.read()).revision;
  await s.clients[winner].undo();
  assert.deepEqual(s.clients[winner].getDoc(),merged);
  assert.equal(s.clients[winner].hasPending(),false);
  assert.deepEqual(await s.converge(),merged);
  assert.equal((await s.read()).revision,revision);
  assert.ok(s.statuses[winner].some(x=>/同伴/.test(x.message)));
});

test('own optional additions undo and redo while preserving unrelated peer text',async t=>{
  const s=await setup(t);s.edit('alice',d=>{d.nodes[0].locked=true;d.edges[0].waypoints=[{x:320,y:140}];});await s.clients.alice.flush();await s.clients.bob.retry();
  s.edit('bob',d=>{d.nodes[0].label='同伴新文字';});await s.clients.bob.flush();
  await s.clients.alice.undo();
  const undone=await s.converge();assert.equal(undone.nodes[0].locked,undefined);assert.equal(undone.edges[0].waypoints,undefined);assert.equal(undone.nodes[0].label,'同伴新文字');
  await s.clients.alice.redo();const redone=await s.converge();assert.equal(redone.nodes[0].locked,true);assert.deepEqual(redone.edges[0].waypoints,[{x:320,y:140}]);assert.equal(redone.nodes[0].label,'同伴新文字');
});

test('a peer touching and restoring the same optional value protects undo before the next poll',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const s=await setup(t);
  s.edit('alice',d=>{d.nodes[0].x=25;});await s.clients.alice.flush();
  s.edit('alice',d=>{d.edges[0].labelOffsetX=80;});await s.clients.alice.flush();await s.clients.bob.retry();
  s.edit('bob',d=>{d.edges[0].labelOffsetX=120;});await s.clients.bob.flush();
  s.edit('bob',d=>{d.edges[0].labelOffsetX=80;});await s.clients.bob.flush();
  await s.clients.alice.undo();const after=await s.converge();assert.equal(after.edges[0].labelOffsetX,80);assert.equal(after.nodes[0].x,25,'conflicted undo must not fall through to an older move');assert.equal(s.clients.alice.hasPending(),false);
});

test('a peer writing optional geometry between undo preflight and CAS cancels unsafe undo',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const s=await setup(t);
  s.edit('alice',d=>{d.edges[0].waypoints=[{x:320,y:140}];});await s.clients.alice.flush();await s.clients.bob.retry();
  let raced=false;s.hooks.beforeHistoryWrite=async()=>{raced=true;s.edit('bob',d=>{d.edges[0].waypoints=[{x:410,y:190}];});await s.clients.bob.flush();};
  await s.clients.alice.undo();const after=await s.converge();assert.equal(raced,true);assert.deepEqual(after.edges[0].waypoints,[{x:410,y:190}]);assert.equal(s.clients.alice.hasPending(),false);assert.equal(s.clients.alice.isHistoryBusy(),false);
});

test('undoing a new container preserves a peer-added child and its membership',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const s=await setup(t);
  s.edit('alice',d=>{d.nodes.unshift(createNode('container',-40,-40,{id:'group',w:600,h:300,isGroup:true}));d.nodes.find(n=>n.id==='topic').parentId='group';});await s.clients.alice.flush();await s.clients.bob.retry();
  s.edit('bob',d=>{d.nodes.push(createNode('rect',200,140,{id:'peer-child',parentId:'group',label:'同伴添加的成员'}));});await s.clients.bob.flush();
  await s.clients.alice.undo();const after=await s.converge();assert.ok(after.nodes.some(n=>n.id==='group'));assert.equal(after.nodes.find(n=>n.id==='peer-child').parentId,'group');
});

test('logical grouping undo and redo preserve unrelated peer text',async t=>{
  const s=await setup(t);s.edit('alice',d=>{for(const node of d.nodes)node.groupId='logical-team';});await s.clients.alice.flush();await s.clients.bob.retry();
  s.edit('bob',d=>{d.nodes[0].label='同伴的新文字';});await s.clients.bob.flush();
  await s.clients.alice.undo();const undone=await s.converge();assert.ok(undone.nodes.every(n=>!n.groupId));assert.equal(undone.nodes[0].label,'同伴的新文字');
  await s.clients.alice.redo();const redone=await s.converge();assert.ok(redone.nodes.every(n=>n.groupId==='logical-team'));assert.equal(redone.nodes[0].label,'同伴的新文字');
});

test('undoing a logical group preserves a member added by a collaborator',async t=>{
  const s=await setup(t);s.edit('alice',d=>{for(const node of d.nodes)node.groupId='logical-team';});await s.clients.alice.flush();await s.clients.bob.retry();
  s.edit('bob',d=>{d.nodes.push(createNode('rect',300,140,{id:'peer-member',groupId:'logical-team',label:'同伴新增成员'}));});await s.clients.bob.flush();
  await s.clients.alice.undo();const after=await s.converge();assert.equal(after.nodes.length,3);assert.ok(after.nodes.every(n=>n.groupId==='logical-team'));assert.ok(s.statuses.alice.some(x=>/同伴/.test(x.message)));
});
