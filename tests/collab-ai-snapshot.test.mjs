import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { createCollabClient } from '../dist/collab-client.js';
import { createDiagram, createNode, validateDiagram } from '../dist/model.js';
const ORIGIN = 'https://flowline.invalid', ROOT = '/api/collab/rooms';
const clone = value => JSON.parse(JSON.stringify(value));
async function setup(t) {
  const db = sqliteD1(), clients = [], subjects = {};
  const hooks = { beforeSnapshotWrite: null, afterSnapshotResponse: null }, snapshotResponses = [];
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
    const guarded = user === 'alice' && body?.snapshotRevision !== undefined;
    const guardedDb = guarded ? { prepare: sql => db.prepare(sql), async batch(statements) {
      if (hooks.beforeSnapshotWrite && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) {
        const beforeWrite = hooks.beforeSnapshotWrite; hooks.beforeSnapshotWrite = null;
        // Run the peer write after the snapshot preflight read and before its atomic CAS.
        await beforeWrite();
      }
      return db.batch(statements);
    } } : db;
    const response = await handleCollabRequest(new Request(ORIGIN + url, { ...options, headers }), { ...env, DB: guardedDb }, { now: () => time });
    if (guarded) {
      snapshotResponses.push(response.status);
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
    const statuses = [];
    const value = createCollabClient({ pollMs: 1000000, ...options,
      getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }),
      fetchImpl: (url, init) => api(user, url, init),
      onStatus: (state, message) => statuses.push({ state, message }),
    });
    clients.push(value); return { value, statuses };
  }
  return { id, client, hooks, snapshotResponses, json };
}


function appContext(client, loaded, modal) {
  const notices=[];
  const c=vm.createContext({doc:loaded.diagram,roomBaseline:clone(loaded.diagram),activeRoom:loaded.room,
    roomRecovery:null,collab:client,canEdit:()=>!client.isSnapshotBusy(),clone,validateDiagram,
    enhancedUI:{suspend(){}},canvas:{cancelAction(){},setDocument(){}},updateChrome(){},collabUI:{update(){}},
    closeModal(){modal.open=false;},toast(message){notices.push(message);}});
  const app=fs.readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
  const section=(from,to)=>app.slice(app.indexOf(from),app.indexOf(to,app.indexOf(from)));
  vm.runInContext(section('function commitRoom()', 'function resetRoom()'),c);
  vm.runInContext(section('function applyAiDiagram(', 'function setTool('),c);
  return {c,notices};
}
function removal(source) {const next=clone(source); next.nodes=[]; return next;}
const nextTurn=()=>new Promise(resolve=>setImmediate(resolve));

for (const receiveBeforeApply of [true,false]) test(`AI modal rejects a stale preview with ${receiveBeforeApply?'queued':'unpolled'} peer updates`,async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=await setup(t),modal={open:false};let c;
  const a=s.client('alice',{canApplyRemote:()=>!modal.open,onDocument(next){if(c){c.doc=next;c.roomBaseline=clone(next);}}}).value;
  const loaded=await a.load(s.id),b=s.client('bob').value;await b.load(s.id);
  const h=appContext(a,loaded,modal);c=h.c;
  const source=clone(c.doc),proposal=removal(source);modal.open=true;
  const before=b.getDoc(),next=clone(before);next.nodes[0].label='B 已保存的新验收要求';b.commit(before,next);await b.flush();
  if(receiveBeforeApply)await a.retry();
  assert.equal(c.doc.nodes[0].label,'原始节点');
  await assert.rejects(c.applyAiDiagram(proposal,source),error=>error.code==='stale_snapshot');
  assert.equal(modal.open,true,'keep AI preview available for saving as a private file');
  assert.equal(c.doc.nodes[0].label,'B 已保存的新验收要求');
  assert.equal(a.isSnapshotBusy(),false);assert.equal(a.hasPending(),false);assert.equal(a.canUndo(),false);
  assert.equal(h.notices.some(message=>message.includes('AI 修改已同步')),false);
  const fresh=s.client('bob').value;await fresh.load(s.id);assert.equal(fresh.getDoc().nodes[0].label,'B 已保存的新验收要求');
});

test('AI source revision rejects a peer write in the preflight-to-CAS window and preserves previous undo history',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=await setup(t),a=s.client('alice').value,b=s.client('bob').value;
  await a.load(s.id);
  const old=a.getDoc(),own=clone(old);own.nodes[0].x=30;a.commit(old,own);await a.flush();await b.load(s.id);
  const source=a.getDoc(),proposal=removal(source);let raced=false;
  s.hooks.beforeSnapshotWrite=async()=>{raced=true;const base=b.getDoc(),next=clone(base);next.nodes[0].label='B 在 CAS 前提交';b.commit(base,next);await b.flush();};
  await assert.rejects(a.applySnapshot(source,proposal),error=>error.code==='snapshot_conflict');
  assert.equal(raced,true);assert.deepEqual(s.snapshotResponses,[409]);assert.equal(a.getDoc().nodes[0].label,'B 在 CAS 前提交');
  assert.equal(a.hasPending(),false);assert.equal(a.isSnapshotBusy(),false);assert.equal(a.canUndo(),true);
  await a.undo();await a.flush();await b.retry();assert.equal(b.getDoc().nodes[0].x,0);assert.equal(b.getDoc().nodes[0].label,'B 在 CAS 前提交');
});

test('AI apply is invisible until acknowledged, then one undo step; editing remains available afterwards',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=await setup(t),a=s.client('alice').value,b=s.client('bob').value;await a.load(s.id);await b.load(s.id);
  const source=a.getDoc(),proposal=clone(source);proposal.nodes[0].label='AI 修改';proposal.nodes.push(createNode('diamond',200,100,{id:'ai-added',label:'AI新增'}));
  s.hooks.beforeSnapshotWrite=()=>{assert.deepEqual(a.getDoc(),source);assert.equal(a.isSnapshotBusy(),true);assert.equal(a.canUndo(),false);assert.throws(()=>a.commit(source,proposal),error=>error.code==='snapshot_busy');};
  await a.applySnapshot(source,proposal);await b.retry();assert.equal(b.getDoc().nodes.length,2);assert.equal(a.isSnapshotBusy(),false);
  await a.undo();await b.retry();assert.deepEqual(a.getDoc(),source);assert.deepEqual(b.getDoc(),source);
  await a.redo();await b.retry();assert.equal(b.getDoc().nodes[0].label,'AI 修改');
  const base=a.getDoc(),next=clone(base);next.nodes[0].label='手动继续';a.commit(base,next);await a.flush();await b.retry();assert.equal(b.getDoc().nodes[0].label,'手动继续');
});

for (const conflict of [false,true]) test(`lost AI ${conflict?'conflict':'commit'} reply retains proposal and resolves idempotently on retry`,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date']});
  const s=await setup(t),a=s.client('alice').value,b=s.client('bob').value;await a.load(s.id);await b.load(s.id);
  const source=a.getDoc(),proposal=removal(source);
  if(conflict)s.hooks.beforeSnapshotWrite=async()=>{const base=b.getDoc(),next=clone(base);next.nodes[0].label='B 同伴新内容';b.commit(base,next);await b.flush();};
  s.hooks.afterSnapshotResponse=response=>{assert.equal(response.status,conflict?409:200);throw new TypeError('lost reply');};
  await assert.rejects(a.applySnapshot(source,proposal),error=>error.code==='network_error');
  assert.deepEqual(a.getDoc(),source,'unconfirmed proposal must not replace the visible source');
  assert.deepEqual(a.getPendingSnapshot(),proposal);assert.equal(a.hasPending(),true);assert.equal(a.isSnapshotBusy(),true);
  const revision=(await s.json('alice',`${ROOT}/${s.id}`)).revision;
  t.mock.timers.tick(1000);await nextTurn();await a.retry();await b.retry();
  assert.deepEqual(s.snapshotResponses,conflict?[409,409]:[200,200]);assert.equal((await s.json('alice',`${ROOT}/${s.id}`)).revision,revision);
  assert.equal(a.hasPending(),false);assert.equal(a.isSnapshotBusy(),false);assert.equal(a.getPendingSnapshot(),null);
  if(conflict){assert.equal(a.getDoc().nodes[0].label,'B 同伴新内容');assert.equal(a.canUndo(),false);}
  else{assert.equal(a.getDoc().nodes.length,0);assert.equal(a.canUndo(),true);await a.undo();assert.deepEqual(a.getDoc(),source);}
});

test('AI apply rechecks write permission after preflight without persisting any proposal',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const s=await setup(t),b=s.client('bob').value;await b.load(s.id);const source=b.getDoc();
  await s.json('alice',`${ROOT}/${s.id}/members`,'PUT',{email:'bob@example.invalid',role:'viewer'});
  await assert.rejects(b.applySnapshot(source,removal(source)),error=>error.code==='read_only');
  assert.deepEqual(b.getDoc(),source);assert.equal(b.hasPending(),false);assert.equal(b.isSnapshotBusy(),false);
});
