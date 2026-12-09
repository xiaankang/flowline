import test from 'node:test';
import assert from 'node:assert/strict';
import { installCollabLibraryUI } from '../dist/collab-library-ui.js';
import { createDiagram, createNode } from '../dist/model.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers:{'Content-Type':'application/json'} });
const clone = value => structuredClone(value);
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return {promise,resolve}; };
function diagram(id = 'room-one', name = '当前协作图') {
  const value = createDiagram('blank'); value.id = id; value.name = name;
  value.nodes = [createNode('rect', 0, 0, {id:'node-one',label:'当前文字'})]; return value;
}
const account = {authenticated:true,allowed:true,subject:'account-one'};
const room = {id:'room-one',role:'owner',generation:3,revision:8};
const historyEntry = {id:'version-one',name:'旧图',revision:2,createdAt:'2026-12-08T00:00:00Z',nodeCount:1,edgeCount:0};
const trashEntry = {id:'trashed-room',name:'删除图',deletedAt:'2026-12-08T00:00:00Z',expiresAt:'2027-01-07T00:00:00Z'};
function harness(t, extra = {}) {
  let identity = clone(account), currentRoom = clone(room), panel = null, closes = 0;
  const requests = [], responses = [], notices = [], restores = [], deletes = [], opened = [], prepares = [];
  const handlers = new Map(), modal = {open:false,classList:{add(){}},addEventListener(type,fn){handlers.set(type,fn);}};
  const root = {querySelector(selector){return selector === '#modal' ? modal : selector === '#collab-library-panel' ? panel : null;}};
  const options = {
    root,getAccount:()=>identity,getRoom:()=>currentRoom,
    prepare:async()=>prepares.length ? await prepares.shift()() : {diagram:diagram(currentRoom.id),revision:8,generation:3},
    restoreVersion:async(base,next)=>{restores.push({base:clone(base),next:clone(next)});return true;},
    deleteRoom:async(base)=>{deletes.push(clone(base));return true;},
    openRoom:async id=>{opened.push(id);return true;},
    showModal(){if(panel)panel.isConnected=false;panel={isConnected:true,innerHTML:'',handlers:new Map(),setAttribute(){},addEventListener(type,fn){this.handlers.set(type,fn);}};modal.open=true;},
    closeModal(){modal.open=false;closes++;handlers.get('close')?.();},modalHeader:()=>'',toast:message=>notices.push(message),
    fetchImpl:async(url,init)=>{requests.push({url,...init,payload:init.body?JSON.parse(init.body):null});assert.ok(responses.length,`Unexpected request ${url}`);return responses.shift()(init);},...extra,
  };
  const ui = installCollabLibraryUI(options);t.after(()=>ui.reset());
  return {ui,options,requests,notices,restores,deletes,opened,modal,
    html:()=>panel?.innerHTML||'',closes:()=>closes,
    enqueue:value=>responses.push(typeof value==='function'?value:()=>value),
    prepare:value=>prepares.push(typeof value==='function'?value:()=>value),
    setAccount:value=>{identity=value;},setRoom:value=>{currentRoom=value;},
    click(attribute,value){const button={disabled:false,dataset:attribute==='version'?{collabVersion:value}:{},hasAttribute:name=>name===`data-collab-library-${attribute}`,closest:()=>button};panel.handlers.get('click')({target:button});},
  };
}
async function history(h, {entry=historyEntry, document=diagram('room-one','旧版本')}={}) {
  h.enqueue(json({versions:[entry]}));await h.ui.show('history');
  h.enqueue(json({document,version:entry}));h.click('version',entry.id);await settle();return document;
}
async function trash(h, token='deletion-one') {
  h.enqueue(json({rooms:[trashEntry]}));await h.ui.show('trash');
  const document=diagram(trashEntry.id,trashEntry.name);h.enqueue(json({document,deletionToken:token}));h.click('version',trashEntry.id);await settle();return document;
}

test('collaboration history passes the exact authoritative preview revision and generation to restore', async t=>{
  const h=harness(t), baseline={diagram:diagram(),revision:27,generation:5};h.prepare(baseline);h.prepare(baseline);
  const old=await history(h);assert.match(h.html(),/与当前协作版本比较/);assert.match(h.html(),/预览后若有人提交新修改/);
  h.click('apply');await settle();assert.deepEqual(h.restores,[{base:baseline,next:old}]);assert.equal(h.closes(),1);
  assert.equal(h.requests[0].headers['X-Flowline-Workspace-Owner'],account.subject);
  assert.equal(h.requests[0].credentials,'same-origin');assert.equal(h.requests[0].redirect,'error');
});

test('anonymous users cannot issue history/trash requests, viewers can preview but cannot restore or delete', async t=>{
  const h=harness(t);h.setAccount({authenticated:false,allowed:false});await h.ui.show('trash');assert.equal(h.requests.length,0);
  h.setAccount(account);h.setRoom({...room,role:'viewer'});await history(h);
  assert.match(h.html(),/当前仅可查看/);assert.doesNotMatch(h.html(),/data-collab-library-apply/);
  h.click('apply');await settle();assert.equal(h.restores.length,0);
  await h.ui.show('delete');assert.equal(h.deletes.length,0);assert.match(h.notices.at(-1),/只有所有者/);
});

test('a downgrade after preview blocks restore without relying on the previous button state', async t=>{
  const h=harness(t);await history(h);h.setRoom({...room,role:'viewer'});h.click('apply');await settle();assert.equal(h.restores.length,0);
});

test('delete previews once and forwards its unchanged revision fence only after explicit confirmation', async t=>{
  const h=harness(t), baseline={diagram:diagram(),revision:19,generation:7};h.prepare(baseline);await h.ui.show('delete');
  assert.equal(h.deletes.length,0);assert.match(h.html(),/确认移入协作回收站/);h.click('apply');await settle();assert.deepEqual(h.deletes,[baseline]);
});

test('restore conflict retains preview and refresh requires a newly selected version with a fresh baseline', async t=>{
  const calls=[],h=harness(t,{restoreVersion:async(base,next)=>{calls.push({base,next});if(calls.length===1)throw new Error('预览后已被同伴修改，请刷新');}});
  await history(h);h.click('apply');await settle();assert.match(h.html(),/预览后已被同伴修改/);assert.equal(h.modal.open,true);
  const fresh={diagram:diagram(),revision:30,generation:3};fresh.diagram.nodes[0].label='同伴最新';h.prepare(fresh);h.prepare(fresh);
  h.enqueue(json({versions:[historyEntry]}));h.click('refresh');await settle();h.click('apply');await settle();assert.equal(calls.length,1);
  h.enqueue(json({document:diagram('room-one','旧版本')}));h.click('version',historyEntry.id);await settle();h.click('apply');await settle();assert.deepEqual(calls[1].base,fresh);
});

test('late initial preview cannot replace a newer account and panel baseline', async t=>{
  const h=harness(t), old=deferred(), oldBase={diagram:diagram('room-one','旧账号私密标题'),revision:1,generation:1};
  h.prepare(()=>old.promise);const pending=h.ui.show('history');await settle();
  h.setAccount({...account,subject:'account-two'});h.setRoom({...room,id:'room-two'});
  const fresh={diagram:diagram('room-two','新账号标题'),revision:40,generation:9};h.prepare(fresh);h.prepare(fresh);
  await history(h,{document:diagram('room-two','新账号历史')});old.resolve(oldBase);await pending;await settle();
  h.click('apply');await settle();assert.equal(h.restores.length,1);assert.deepEqual(h.restores[0].base,fresh);assert.doesNotMatch(h.html(),/旧账号私密标题/);
});

test('late selected-version prepare cannot overwrite the baseline of a replacement dialog', async t=>{
  const h=harness(t), old=deferred();h.enqueue(json({versions:[historyEntry]}));await h.ui.show('history');
  h.prepare(()=>old.promise);h.click('version',historyEntry.id);await settle();
  const fresh={diagram:diagram(),revision:42,generation:3};h.prepare(fresh);h.prepare(fresh);await history(h);
  old.resolve({diagram:diagram('room-one','过时标题'),revision:8,generation:3});await settle();h.click('apply');await settle();assert.deepEqual(h.restores[0].base,fresh);
});

test('history names and SVG label text are escaped, and late detail responses cannot reveal a previous account', async t=>{
  const h=harness(t), payload=diagram('room-one','<script>私密</script>');payload.nodes[0].label='<img src=x onerror=alert(1)>';
  await history(h,{entry:{...historyEntry,name:'<img src=x>'},document:payload});assert.doesNotMatch(h.html(),/<script>|<img src=x/);assert.match(h.html(),/&lt;script&gt;/);
  const late=deferred();h.enqueue(()=>late.promise);h.click('version',historyEntry.id);await settle();h.setAccount({...account,subject:'account-new'});h.ui.reset();
  h.enqueue(json({rooms:[]}));await h.ui.show('trash');late.resolve(json({document:payload}));await settle();assert.doesNotMatch(h.html(),/私密/);assert.match(h.html(),/协作回收站是空的/);
});

test('trash restoration uses the previewed deletion token and original room id and handles a blocked departure', async t=>{
  const h=harness(t,{openRoom:async()=>{throw new Error('当前文件尚未保存');}});await trash(h,'unique-deletion-token');
  h.enqueue(json({restored:true,room:{...room,id:trashEntry.id}}));h.click('apply');await settle();
  assert.equal(h.requests.at(-1).url,`/api/collab/rooms/${trashEntry.id}/restore`);assert.deepEqual(h.requests.at(-1).payload,{deletionToken:'unique-deletion-token'});
  assert.match(h.html(),/文件已恢复.*当前文件尚未保存/);assert.equal(h.modal.open,true);assert.equal(h.closes(),0);
});

test('a late trash restore response after account switch cannot open the previous account room', async t=>{
  const h=harness(t), late=deferred();await trash(h);h.enqueue(()=>late.promise);h.click('apply');await settle();
  h.setAccount({...account,subject:'account-new'});h.ui.reset();h.enqueue(json({rooms:[]}));await h.ui.show('trash');late.resolve(json({restored:true}));await settle();
  assert.equal(h.opened.length,0);assert.equal(h.closes(),0);assert.equal(h.notices.length,0);
});

test('permanent deletion requires two steps and preserves the exact stale token instead of retrying a newer incarnation', async t=>{
  const h=harness(t);await trash(h,'old-token');const before=h.requests.length;
  h.click('confirm-purge');await settle();assert.equal(h.requests.length,before);
  h.click('purge');assert.match(h.html(),/成员权限和历史版本都无法恢复/);assert.equal(h.requests.length,before);
  h.enqueue(json({error:{message:'删除代次已变化，请刷新'}},409));h.click('confirm-purge');await settle();
  assert.equal(h.requests.at(-1).method,'DELETE');assert.deepEqual(h.requests.at(-1).payload,{deletionToken:'old-token'});assert.match(h.html(),/删除代次已变化/);
  h.enqueue(json({rooms:[trashEntry]}));h.click('refresh');await settle();const refreshed=h.requests.length;h.click('confirm-purge');await settle();assert.equal(h.requests.length,refreshed);
  h.enqueue(json({document:diagram(trashEntry.id),deletionToken:'new-token'}));h.click('version',trashEntry.id);await settle();h.click('purge');
  h.enqueue(json({deleted:true}));h.enqueue(json({rooms:[]}));h.click('confirm-purge');await settle();
  const deletes=h.requests.filter(r=>r.method==='DELETE');assert.deepEqual(deletes.map(r=>r.payload),[{deletionToken:'old-token'},{deletionToken:'new-token'}]);assert.match(h.html(),/协作回收站是空的/);
});
