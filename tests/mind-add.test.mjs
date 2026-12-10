import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createDiagram,createNode,createEdge,clone,isContainerShape} from '../dist/model.js';
import {buildOutlineIndex} from '../dist/outline-model.js';

const source=readFileSync(new URL('../dist/app.js',import.meta.url),'utf8');
const body=source.slice(source.indexOf('async function addBranch('),source.indexOf('function layoutMind('));
function harness(){
  const root=createNode('round',300,200,{id:'root',label:'中心',textColor:'#234567',fontSize:20}), child=createNode('round',20,200,{id:'child',label:'左分支'});
  const doc=createDiagram('blank-mind');doc.nodes=[root,child];doc.edges=[createEdge(root.id,child.id,{sourceSide:'left',targetSide:'right'})];
  let selected='child';const calls=[];
  const context=vm.createContext({doc,account:{subject:'test'},activeRoom:null,branchPending:false,clone,createNode,createEdge,isContainerShape,buildOutlineIndex,
    canEdit:()=>true,selectedNodes:()=>context.doc.nodes.filter(n=>n.id===selected),coord:v=>Math.max(-100000,Math.min(100000,v)),toast:m=>calls.push(['toast',m]),
    canvas:{focusElements:s=>calls.push(['focus',s.nodes[0]])},openEdit:s=>calls.push(['edit',s.id]),
    applyDocumentChange:async(next,base)=>{assert.deepEqual(clone(context.doc),clone(base));context.doc=next;return true;}});
  vm.runInContext(body,context);return {context,calls,select:id=>selected=id};
}
test('Enter on the center creates a child and preserves theme; Enter on a left branch stays on that side',async()=>{
  const h=harness();h.select('root');assert.equal(await h.context.addBranch(true),true);
  const first=h.context.doc.nodes.at(-1);assert.equal(h.context.doc.edges.at(-1).source,'root');assert.equal(first.textColor,'#234567');assert.equal(first.fontSize,20);
  h.select('child');assert.equal(await h.context.addBranch(true),true);
  const next=h.context.doc.nodes.at(-1),edge=h.context.doc.edges.find(e=>e.target===next.id);
  assert.equal(edge.source,'root');assert.equal(edge.sourceSide,'left');assert.ok(next.x<h.context.doc.nodes[0].x);
  assert.equal(h.calls.at(-1)[0],'edit');assert.equal(h.calls.at(-1)[1],next.id);
});
test('a refused save leaves the source unchanged and never opens an editor for an unsaved topic',async()=>{
  const h=harness(),before=clone(h.context.doc);h.context.applyDocumentChange=async()=>false;
  assert.equal(await h.context.addBranch(),false);assert.deepEqual(clone(h.context.doc),before);assert.deepEqual(h.calls,[]);
});
test('pending creation fences repeated keys and never focuses a topic after an identity switch',async()=>{
  const h=harness();let finish;h.context.applyDocumentChange=()=>new Promise(resolve=>finish=resolve);
  const task=h.context.addBranch();assert.equal(await h.context.addBranch(),false);h.context.account={subject:'other'};finish(true);
  assert.equal(await task,false);assert.deepEqual(h.calls,[]);assert.equal(h.context.branchPending,false);
});
test('invalid hierarchy and read-only state cannot create ambiguous branches',async()=>{
  const h=harness(),before=clone(h.context.doc);h.context.canEdit=()=>false;assert.equal(await h.context.addBranch(),false);
  assert.deepEqual(clone(h.context.doc),before);h.context.canEdit=()=>true;
  h.context.doc.edges.push(createEdge('child','root'));const invalid=clone(h.context.doc);
  assert.equal(await h.context.addBranch(),false);assert.deepEqual(clone(h.context.doc),invalid);assert.equal(h.calls.at(-1)[0],'toast');
});
