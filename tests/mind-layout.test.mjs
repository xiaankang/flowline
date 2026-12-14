import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, createEdge, clone, validateDiagram, serializeDiagram, isContainerShape } from '../dist/model.js';
import { validateWorkspace } from '../dist/workspace-schema.js';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { layoutOutline } from '../dist/outline-model.js';

const app=fs.readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
function section(from,to){const start=app.indexOf(from),end=app.indexOf(to,start);assert.ok(start>=0&&end>start);return app.slice(start,end);}
function graph(count,kind='chain'){
  const doc=createDiagram('blank-mind');doc.nodes=[];doc.edges=[];
  for(let i=0;i<count;i++){
    doc.nodes.push(createNode('round',(i%20)*240,Math.floor(i/20)*110,{id:`n${i}`,label:`主题 ${i}`}));
    if(i&&kind!=='forest')doc.edges.push(createEdge(kind==='star'?'n0':`n${i-1}`,`n${i}`,{id:`e${i}`,route:'curve'}));
  }
  return validateDiagram(doc);
}
const workspace=doc=>({version:1,currentId:doc.id,documents:[doc],templates:[]});
function harness(initial){
  const doc=clone(initial),stored=new Map(),notices=[],renders=[];
  const status={textContent:'',classList:{add(){},remove(){}}};
  const c=vm.createContext({doc,documents:[doc],histories:new Map(),activeRoom:null,canEdit:()=>true,
    workspaceMode:'local',cloudLocalError:null,accountUI:null,cloudTemplates:[],storageBlocked:false,KEY:'workspace',enhancedUI:null,
    document:{activeElement:null},$:()=>status,clone,validateDiagram,isContainerShape,layoutOutline,icon:()=>'',
    localStorage:{setItem:(key,value)=>stored.set(key,value)},toast:message=>notices.push(message),
    updateChrome(){},renderInspector(){},renderCloudSaveStatus(){},
    canvas:{doc,cancelAction(){},setDocument(value){this.doc=value;renders.push(value);}},
  });
  vm.runInContext(section('function history()','function toast('),c);
  vm.runInContext(section('function persist()','const canvas ='),c);
  vm.runInContext(app.split('\n').find(line=>line.startsWith('function workspaceSnapshot()')),c);
  vm.runInContext(section('function layoutMind()','const COLORS='),c);
  c.history();assert.equal(c.persist(),true);
  return {c,stored,notices,renders,status};
}
function assertBounded(doc){
  assert.doesNotThrow(()=>validateWorkspace(workspace(doc)));
  assert.doesNotThrow(()=>serializeDiagram(doc));
  for(const n of doc.nodes){assert.ok(n.x>=-100000&&n.y>=-100000);assert.ok(n.x+n.w<=100000&&n.y+n.h<=100000);}
}

for(const count of [335,1000])test(`${count}-topic legal chain can be arranged, saved, exported and undone as one operation`,async()=>{
  const source=graph(count),h=harness(source),c=h.c;
  assert.equal(c.layoutMind(),true);assertBounded(c.doc);
  assert.equal(c.doc.nodes.length,count);assert.equal(c.doc.edges.length,count-1);
  for(let i=1;i<count;i++)assert.ok(c.doc.nodes[i].x>=c.doc.nodes[i-1].x+c.doc.nodes[i-1].w,'compressed topics stay distinct');
  assert.equal(c.history().undo.length,1);assert.equal(c.history().redo.length,0);
  assert.deepEqual(JSON.parse(h.stored.get(c.KEY)).documents[0],clone(c.doc));
  assert.deepEqual(source,JSON.parse(c.history().undo[0]));
  const arranged=clone(c.doc);await c.restore('undo');assert.deepEqual(clone(c.doc),source);
  await c.restore('redo');assert.deepEqual(clone(c.doc),arranged);assertBounded(c.doc);
});

for(const kind of ['star','forest'])test(`1000-topic ${kind} layout stays inside both axes without clamping topics together`,()=>{
  const h=harness(graph(1000,kind));assert.equal(h.c.layoutMind(),true);assertBounded(h.c.doc);
  const leaves=kind==='star'?h.c.doc.nodes.slice(1):h.c.doc.nodes;
  for(let i=1;i<leaves.length;i++)assert.ok(leaves[i].y>=leaves[i-1].y+leaves[i-1].h);
  assert.equal(new Set(leaves.map(n=>`${n.x}:${n.y}`)).size,leaves.length);
});

test('cyclic and multi-parent mind maps refuse tree layout without changing content, storage or history',()=>{
  for(const extra of [createEdge('n2','n0'),createEdge('n0','n2')]){
    const source=graph(4);source.edges.push(extra);const h=harness(source),before=clone(h.c.history()),saved=h.stored.get(h.c.KEY);
    assert.equal(h.c.layoutMind(),false);assert.deepEqual(clone(h.c.doc),source);
    assert.deepEqual(clone(h.c.history()),before);assert.equal(h.stored.get(h.c.KEY),saved);assert.equal(h.renders.length,0);
    assert.match(h.notices.at(-1),/循环|多个上级/);
  }
});

test('canvas tree layout reserves actual topic widths, heights and subtree space without changing text or styles',async()=>{
  const source=graph(6,'forest');
  Object.assign(source.nodes[0],{w:500,h:100});Object.assign(source.nodes[1],{w:640,h:240});Object.assign(source.nodes[2],{w:200,h:240});
  source.nodes[3].h=360;source.nodes[4].label='保留\n多行主题';source.nodes[4].fill='#fff4df';
  source.edges=[createEdge('n0','n1'),createEdge('n0','n2'),createEdge('n1','n3'),createEdge('n1','n4')];
  const h=harness(source),c=h.c;assert.equal(c.layoutMind(),true);assertBounded(c.doc);
  for(const [i,a]of c.doc.nodes.entries())for(const b of c.doc.nodes.slice(i+1))assert.ok(a.x+a.w<=b.x||b.x+b.w<=a.x||a.y+a.h<=b.y||b.y+b.h<=a.y,`${a.id} overlaps ${b.id}`);
  for(const edge of c.doc.edges){const parent=c.doc.nodes.find(n=>n.id===edge.source),child=c.doc.nodes.find(n=>n.id===edge.target);assert.ok(child.x>=parent.x+parent.w+100);}
  const editable=node=>Object.fromEntries(Object.entries(node).filter(([key])=>!['x','y'].includes(key)));
  assert.deepEqual(clone(c.doc.nodes.map(editable)),source.nodes.map(editable));
  assert.equal(c.history().undo.length,1);assert.deepEqual(JSON.parse(h.stored.get(c.KEY)).documents[0],clone(c.doc));
  await c.restore('undo');assert.deepEqual(clone(c.doc),source);
});

test('storage failure preserves the original diagram, canvas, undo/redo and saved bytes without success toast',()=>{
  const source=graph(335),h=harness(source),c=h.c;
  c.history().redo.push('retained-redo');const historyBefore=clone(c.history()),saved=h.stored.get(c.KEY),original=c.doc;
  c.localStorage.setItem=()=>{throw Object.assign(new Error('full'),{name:'QuotaExceededError'});};
  assert.equal(c.layoutMind(),false);assert.equal(c.doc,original);assert.equal(c.canvas.doc,original);
  assert.deepEqual(clone(c.doc),source);assert.deepEqual(clone(c.history()),historyBefore);
  assert.equal(h.stored.get(c.KEY),saved);assert.equal(h.renders.length,0);
  assert.ok(h.notices.some(message=>message.includes('存储空间不足')));assert.ok(!h.notices.includes('已整理主题布局'));
});

test('candidate validation failure leaves the document and history untouched',()=>{
  const h=harness(graph(335)),c=h.c,original=c.doc,before=clone(c.history()),saved=h.stored.get(c.KEY);
  c.validateDiagram=()=>{throw new Error('拒绝候选布局');};
  assert.equal(c.layoutMind(),false);assert.equal(c.doc,original);assert.equal(c.canvas.doc,original);
  assert.deepEqual(clone(c.history()),before);assert.equal(h.stored.get(c.KEY),saved);
  assert.match(h.notices.at(-1),/拒绝候选布局/);assert.equal(h.renders.length,0);
});

test('a maximum legal chain persists through the real cloud queue and a failed enqueue is atomic',async t=>{
  const source=graph(1000),h=harness(source),c=h.c;let remote=workspace(source),revision=0,writes=0;
  const cloud=createCloudWorkspace({debounceMs:10000,fetchImpl:async(_url,request)=>{
    if(request.method!=='GET'){remote=validateWorkspace(JSON.parse(request.body).workspace);revision++;writes++;}
    return new Response(JSON.stringify({workspace:remote,revision}),{status:200});
  }});t.after(()=>cloud.reset());
  await cloud.load({authenticated:true,allowed:true,role:'member',subject:'layout-test'});
  c.workspaceMode='cloud';c.cloud=cloud;assert.equal(c.layoutMind(),true);await cloud.flush();
  assert.equal(writes,1);assert.deepEqual(remote.documents[0],clone(c.doc));assertBounded(remote.documents[0]);
  await c.restore('undo');await cloud.flush();assert.deepEqual(remote.documents[0],source);
  const before=clone(c.history()),original=c.doc;c.cloud={enqueue(){throw new Error('工作区超过云端容量');}};
  h.notices.length=0;assert.equal(c.layoutMind(),false);assert.equal(c.doc,original);
  assert.deepEqual(clone(c.history()),before);assert.ok(!h.notices.includes('已整理主题布局'));
});

test('read-only and unchanged layouts do not consume history or claim a successful change',()=>{
  const h=harness(graph(20)),c=h.c,original=c.doc;c.canEdit=()=>false;
  assert.equal(c.layoutMind(),false);assert.equal(c.doc,original);assert.equal(c.history().undo.length,0);
  c.canEdit=()=>true;assert.equal(c.layoutMind(),true);const before=clone(c.history());
  h.notices.length=0;assert.equal(c.layoutMind(),false);assert.deepEqual(clone(c.history()),before);
  assert.ok(!h.notices.includes('已整理主题布局'));
});

test('room layouts use the collaboration commit and never write private history or storage, including rejection',async()=>{
  for(const reject of [false,true]){
    const source=graph(335),h=harness(source),c=h.c,saved=h.stored.get(c.KEY),before=clone(c.history());let received;
    c.activeRoom={role:'editor'};c.roomBaseline=clone(source);c.roomRecovery=null;c.collabUI={update(){}};
    c.flushEditors=()=>{};c.collab={async applySnapshot(base,next){assert.deepEqual(clone(base),source);assertBounded(next);received=next;if(reject){
      c.doc=clone(source);c.doc.nodes[1].y=760;
      throw Object.assign(new Error('冲突'),{code:'snapshot_conflict'});
    }c.doc=next;} };
    vm.runInContext(section('async function applyDocumentChange(', 'async function restoreDeletedFile('),c);
    vm.runInContext(section('async function applyRoomMindChange(', 'function removeSelected('),c);
    assert.equal(await c.layoutMind(),!reject);assert.ok(received);
    assert.deepEqual(clone(c.documents[0]),source);assert.equal(h.stored.get(c.KEY),saved);assert.deepEqual(clone(c.history()),before);
    assert.equal(h.notices.includes('已整理主题布局'),!reject);
    if(reject){assert.equal(c.doc.nodes[1].y,760);assert.match(h.notices.at(-1),/同伴已更新/);}
    else assertBounded(c.doc);
  }
});

test('legacy mind layout refuses locked positions with a clear route to previewed layout',()=>{
  const source=graph(3);source.nodes[1].locked=true;const h=harness(source);assert.equal(h.c.layoutMind(),false);assert.deepEqual(h.c.doc,source);assert.match(h.notices.at(-1),/自动排版/);
});
