import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, createEdge, clone, validateDiagram } from '../dist/model.js';
import { descendants } from '../dist/graph-structure.js';
import { reflowMindTree, buildOutlineIndex, outlineSelection } from '../dist/outline-model.js';
import { branchVisibility } from '../dist/diagram-navigation-model.js';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { validateWorkspace } from '../dist/workspace-schema.js';

const app=fs.readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
function section(from,to){const start=app.indexOf(from),end=app.indexOf(to,start);assert.ok(start>=0&&end>start);return app.slice(start,end);}
const edge=(source,target)=>createEdge(source,target,{id:`${source}-${target}`,route:'curve'});
function fixture(){return validateDiagram({...createDiagram('blank-mind'),nodes:['root','a','aa','aaa','b','bb','other'].map((id,i)=>createNode('round',i*220,0,{id,label:id})),edges:[edge('root','a'),edge('a','aa'),edge('aa','aaa'),edge('root','b'),edge('b','bb')]});}
function harness(initial=fixture(),selected=['a'],selectedEdges=[]){
  const doc=clone(initial),stored=new Map(),notices=[],renders=[];let selection={nodes:[...selected],edges:[...selectedEdges]};
  const status={textContent:'',classList:{add(){},remove(){}}};
  const c=vm.createContext({doc,documents:[doc],histories:new Map(),activeRoom:null,canEdit:()=>true,homeVisible:false,
    workspaceMode:'local',cloudLocalError:null,accountUI:null,cloudTemplates:[],storageBlocked:false,KEY:'workspace',enhancedUI:null,
    document:{activeElement:null},$:()=>status,clone,validateDiagram,descendants,reflowMindTree,buildOutlineIndex,outlineSelection,icon:()=>'',
    localStorage:{setItem:(key,value)=>stored.set(key,value)},toast:message=>notices.push(message),
    updateChrome(){},renderInspector(){},renderCloudSaveStatus(){},
    canvas:{doc,collapsedNodes:new Set(['a']),cancelAction(){},getSelection:()=>selection,setSelection(nodes=[],edges=[]){selection={nodes:[...nodes],edges:[...edges]};},setDocument(value){this.doc=value;renders.push(value);}},
  });
  vm.runInContext(section('function history()','function toast('),c);
  vm.runInContext(section('function persist()','const canvas ='),c);
  vm.runInContext(app.split('\n').find(line=>line.startsWith('function workspaceSnapshot()')),c);
  vm.runInContext(section('function removeSelected(','function clipboardScope()'),c);
  c.history();assert.equal(c.persist(),true);return {c,stored,notices,renders};
}

test('deleting a folded mind branch removes all hidden descendants, preserves other branches and can be undone once',async()=>{
  const source=fixture(),h=harness(source),c=h.c;assert.deepEqual([...branchVisibility(source,['a']).hidden],['aa','aaa']);
  assert.equal(c.removeSelected(),true);
  assert.deepEqual(clone(c.doc.nodes.map(n=>n.id)),['root','b','bb','other']);
  assert.deepEqual(clone(c.doc.edges.map(e=>e.id)),['root-b','b-bb']);
  assert.deepEqual(clone(c.canvas.getSelection()),{nodes:['root'],edges:[]});
  assert.equal(c.history().undo.length,1);assert.deepEqual(JSON.parse(h.stored.get(c.KEY)).documents[0],clone(c.doc));
  const deleted=clone(c.doc);await c.restore('undo');assert.deepEqual(clone(c.doc),source);
  await c.restore('redo');assert.deepEqual(clone(c.doc),deleted);
});

test('multi-selection deletes the subtree union exactly once and root deletion focuses the next surviving root',()=>{
  const h=harness(fixture(),['a','aa','b']);assert.equal(h.c.removeSelected(),true);
  assert.deepEqual(clone(h.c.doc.nodes.map(n=>n.id)),['root','other']);assert.equal(h.c.history().undo.length,1);
  const root=harness(fixture(),['root']);assert.equal(root.c.removeSelected(),true);assert.deepEqual(clone(root.c.doc.nodes.map(n=>n.id)),['other']);assert.deepEqual(clone(root.c.canvas.getSelection().nodes),['other']);
  const last=harness(validateDiagram({...createDiagram('blank-mind'),nodes:[createNode('round',0,0,{id:'last'})],edges:[]}),['last']);
  assert.equal(last.c.removeSelected(),true);assert.equal(last.c.doc.nodes.length,0);assert.deepEqual(clone(last.c.canvas.getSelection().nodes),[]);
});

test('a thousand-deep branch is removed without recursion and remains one reversible transaction',async()=>{
  const source=validateDiagram({...createDiagram('blank-mind'),nodes:Array.from({length:1000},(_,i)=>createNode('round',0,0,{id:`n${i}`})),edges:Array.from({length:999},(_,i)=>edge(`n${i}`,`n${i+1}`))});
  const h=harness(source,['n0']);assert.equal(h.c.removeSelected(),true);assert.equal(h.c.doc.nodes.length,0);assert.equal(h.c.doc.edges.length,0);assert.equal(h.c.history().undo.length,1);
  await h.c.restore('undo');assert.deepEqual(clone(h.c.doc),source);
});

test('deleting nested mind branches also removes owned container content without affecting position-lock semantics',()=>{
  const doc=fixture();Object.assign(doc.nodes.find(n=>n.id==='aa'),{shape:'container',locked:true});
  doc.nodes.push(createNode('rect',0,0,{id:'owned',parentId:'aa'}),createNode('round',0,0,{id:'owned-child'}));doc.edges.push(edge('owned','owned-child'));
  const h=harness(validateDiagram(doc));assert.equal(h.c.removeSelected(),true);assert.deepEqual(clone(h.c.doc.nodes.map(n=>n.id)),['root','b','bb','other']);
});

test('invalid mind hierarchies preserve every topic but still allow deleting a selected surplus edge',()=>{
  for(const extra of [edge('aaa','a'),edge('b','aa')]){
    const source=fixture();source.edges.push(extra);const h=harness(source),saved=h.stored.get(h.c.KEY);
    assert.equal(h.c.removeSelected(),false);assert.deepEqual(clone(h.c.doc),source);assert.equal(h.c.history().undo.length,0);assert.equal(h.stored.get(h.c.KEY),saved);assert.match(h.notices.at(-1),/多余连线/);
    h.c.canvas.setSelection([],[extra.id]);assert.equal(h.c.removeSelected(),true);assert.deepEqual(clone(h.c.doc.nodes),source.nodes);assert.equal(buildOutlineIndex(h.c.doc).valid,true);
  }
});

test('flowchart deletion keeps its original node-only semantics; readonly and empty selections do not write',()=>{
  const source=fixture();source.kind='flow';const h=harness(source);assert.equal(h.c.removeSelected(),true);
  assert.deepEqual(clone(h.c.doc.nodes.map(n=>n.id)),['root','aa','aaa','b','bb','other']);
  for(const readonly of [false,true]){const untouched=harness(fixture(),readonly?['a']:[]),saved=untouched.stored.get(untouched.c.KEY);untouched.c.canEdit=()=>!readonly;assert.equal(untouched.c.removeSelected(),false);assert.equal(untouched.c.history().undo.length,0);assert.equal(untouched.stored.get(untouched.c.KEY),saved);assert.equal(untouched.renders.length,0);}
});

test('failed deletion persistence keeps the original diagram, canvas selection, history and saved bytes',()=>{
  const h=harness(),c=h.c,original=c.doc,before=clone(c.history()),selection=clone(c.canvas.getSelection()),saved=h.stored.get(c.KEY);
  c.localStorage.setItem=()=>{throw Object.assign(new Error('full'),{name:'QuotaExceededError'});};
  assert.equal(c.removeSelected(),false);assert.equal(c.doc,original);assert.equal(c.canvas.doc,original);assert.deepEqual(clone(c.canvas.getSelection()),selection);assert.deepEqual(clone(c.history()),before);assert.equal(h.stored.get(c.KEY),saved);assert.equal(h.renders.length,0);
});

test('branch deletion persists through the real cloud queue and restores with one undo; failed enqueue is atomic',async t=>{
  const source=fixture(),h=harness(source),c=h.c;let remote={version:1,currentId:source.id,documents:[source],templates:[]},revision=0;
  const cloud=createCloudWorkspace({debounceMs:10000,fetchImpl:async(_url,request)=>{if(request.method!=='GET'){remote=validateWorkspace(JSON.parse(request.body).workspace);revision++;}return new Response(JSON.stringify({workspace:remote,revision}),{status:200});}});t.after(()=>cloud.reset());
  await cloud.load({authenticated:true,allowed:true,role:'member',subject:'delete-test'});c.workspaceMode='cloud';c.cloud=cloud;
  assert.equal(c.removeSelected(),true);await cloud.flush();assert.deepEqual(remote.documents[0],clone(c.doc));
  await c.restore('undo');await cloud.flush();assert.deepEqual(remote.documents[0],source);
  c.canvas.setSelection(['a']);const original=c.doc,before=clone(c.history());c.cloud={enqueue(){throw new Error('工作区不可用');}};
  assert.equal(c.removeSelected(),false);assert.equal(c.doc,original);assert.deepEqual(clone(c.history()),before);
});

test('collaborative branch deletion uses the room transaction and preserves private history, including rejected edits',async()=>{
  for(const reject of [false,true]){
    const source=fixture(),h=harness(source),c=h.c,saved=h.stored.get(c.KEY),before=clone(c.history());let received;
    c.activeRoom={role:'editor'};c.roomBaseline=clone(source);c.roomRecovery=null;c.collabUI={update(){}};
    c.flushEditors=()=>{};c.collab={async applySnapshot(base,next){assert.deepEqual(clone(base),source);received=next;if(reject){
      c.doc=clone(source);c.doc.nodes[1].y=760;
      throw Object.assign(new Error('冲突'),{code:'snapshot_conflict'});
    }c.doc=next;} };
    vm.runInContext(section('async function applyDocumentChange(', 'async function restoreDeletedFile('),c);
    vm.runInContext(section('async function applyRoomMindChange(', 'function removeSelected('),c);
    assert.equal(await c.removeSelected(),!reject);assert.deepEqual(clone(received.nodes.map(n=>n.id)),['root','b','bb','other']);
    assert.deepEqual(clone(c.documents[0]),source);assert.equal(h.stored.get(c.KEY),saved);assert.deepEqual(clone(c.history()),before);
    if(reject){
      assert.equal(c.doc.nodes[1].y,760);assert.equal(c.roomRecovery,null);
      assert.deepEqual(clone(c.canvas.getSelection().nodes),['a']);assert.match(h.notices.at(-1),/同伴已更新/);
    }else assert.deepEqual(clone(c.canvas.getSelection().nodes),['root']);
  }
});
