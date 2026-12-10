import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { createDiagram, createNode, createEdge, clone, validateDiagram, serializeDiagram, diagramToSvg } from '../dist/model.js';
import { structureOperation, structureState, groupSelection, expandGroupSelection, movableSelection } from '../dist/graph-structure.js';
import { exportDrawio, importDrawio } from '../dist/diagram-interop.js';
import { arrangeGraph } from '../dist/graph-layout.js';

function fixture(){const d=createDiagram('blank');d.nodes=[createNode('rect',40,60,{id:'a',label:'甲'}),createNode('diamond',300,100,{id:'b',label:'乙'}),createNode('rect',600,60,{id:'c'})];d.edges=[createEdge('a','b',{id:'edge',waypoints:[{x:250,y:92}]})];return d;}
test('ordinary grouping preserves diagram appearance, geometry, labels and containers',()=>{
  const original=fixture(),before=clone(original),result=structureOperation(original,['a','b'],'group');
  assert.deepEqual(original,before);assert.equal(result.document.nodes.length,3);assert.deepEqual(result.selection,['a','b']);
  const withoutRandomIds=svg=>svg.replace(/flowline-[0-9a-f-]{36}/g,'flowline-render');
  assert.equal(withoutRandomIds(diagramToSvg(result.document)),withoutRandomIds(diagramToSvg(original)));
  assert.ok(result.document.nodes[0].groupId);assert.equal(result.document.nodes[0].groupId,result.document.nodes[1].groupId);
  assert.deepEqual(JSON.parse(serializeDiagram(result.document)),result.document);
});
test('ordinary selection expands a logical group while Alt member movement remains independent',()=>{
  const d=structureOperation(fixture(),['a','b'],'group').document;
  assert.equal(groupSelection(d,'b'),'a');assert.deepEqual([...expandGroupSelection(d,['b'])],['a','b']);
  assert.deepEqual([...movableSelection(d,['b'])],['b']);
  d.nodes[0].locked=true;assert.equal(movableSelection(d,['a','b']).size,0);assert.deepEqual([...movableSelection(d,['b'])],['b']);
});
test('grouping an existing group merges every member and ungrouping one member releases the group',()=>{
  const first=structureOperation(fixture(),['a','b'],'group').document;
  const result=structureOperation(first,['b','c'],'group');assert.deepEqual(result.selection,['a','b','c']);
  assert.equal(new Set(result.document.nodes.map(n=>n.groupId)).size,1);
  const ungrouped=structureOperation(result.document,['b'],'ungroup');assert.deepEqual(ungrouped.selection,['a','b','c']);
  assert.ok(ungrouped.document.nodes.every(n=>!n.groupId));assert.equal(ungrouped.document.nodes.length,3);
});
test('logical groups remain distinct from nested container membership',()=>{
  const d=fixture();d.nodes.unshift(createNode('container',0,0,{id:'box',w:550,h:300}));d.nodes.find(n=>n.id==='a').parentId='box';d.nodes.find(n=>n.id==='b').parentId='box';
  const grouped=structureOperation(d,['a','b'],'group').document;assert.equal(grouped.nodes.find(n=>n.id==='a').parentId,'box');
  assert.equal(structureState(grouped,['a','b']).group,false);assert.equal(structureState(grouped,['a']).ungroup,true);
  assert.throws(()=>structureOperation(grouped,['a','c'],'group'),/同一个容器/);
  const outer=structureOperation(grouped,['box','c'],'group').document;
  assert.deepEqual([...expandGroupSelection(outer,['a'])],['box','c']);
  const ungrouped=structureOperation(outer,['box'],'ungroup').document;
  assert.ok(ungrouped.nodes.find(n=>n.id==='a').groupId);assert.equal(ungrouped.nodes.find(n=>n.id==='a').parentId,'box');
});
test('legacy visible groups still select, move, roundtrip and ungroup without deleting members',()=>{
  const d=fixture(),group=createNode('container',0,0,{id:'legacy',w:550,h:300,isGroup:true});d.nodes.unshift(group);d.nodes.find(n=>n.id==='a').parentId='legacy';d.nodes.find(n=>n.id==='b').parentId='legacy';
  assert.equal(groupSelection(d,'b'),'legacy');assert.deepEqual([...expandGroupSelection(d,['a'])],['legacy']);
  assert.deepEqual([...movableSelection(d,['legacy'])].sort(),['a','b','legacy']);
  const imported=importDrawio(exportDrawio(d),{Parser:DOMParser}).documents[0];assert.equal(imported.nodes.filter(n=>n.isGroup).length,1);
  const ungrouped=structureOperation(d,['legacy'],'ungroup').document;assert.equal(ungrouped.nodes.length,3);assert.equal(ungrouped.edges.length,1);assert.ok(ungrouped.nodes.every(n=>!n.parentId));
});
test('logical group identifiers are validated but solitary and concurrent orphan membership stays readable',()=>{
  for(const value of [null,12,{},' '.repeat(2),'g'.repeat(129),'a\u0000b']){const d=fixture();d.nodes[0].groupId=value;assert.throws(()=>validateDiagram(d),/组合编号/);}
  const d=fixture();d.nodes[0].groupId='single-member';assert.equal(validateDiagram(d).nodes[0].groupId,'single-member');
});
test('drawio logical group wrappers preserve container-relative geometry and do not add visible nodes',()=>{
  const d=fixture();d.nodes.unshift(createNode('container',10,20,{id:'box',w:550,h:300}));d.nodes.find(n=>n.id==='a').parentId='box';d.nodes.find(n=>n.id==='b').parentId='box';
  const grouped=structureOperation(d,['a','b'],'group').document,text=exportDrawio(grouped),round=importDrawio(text,{Parser:DOMParser}).documents[0];
  assert.match(text,/flowlineLogicalGroup="1"/);assert.equal(round.nodes.length,4);assert.equal(round.nodes.filter(n=>n.isGroup).length,0);
  for(const label of ['甲','乙']){const actual=round.nodes.find(n=>n.label===label),expected=d.nodes.find(n=>n.label===label);assert.equal(actual.x,expected.x);assert.equal(actual.y,expected.y);assert.ok(actual.parentId);assert.ok(actual.groupId);}
  assert.equal(round.nodes.find(n=>n.label==='甲').groupId,round.nodes.find(n=>n.label==='乙').groupId);
  assert.deepEqual(round.edges[0].waypoints,d.edges[0].waypoints);
});
test('logical groups are laid out as one unit, preserving member offsets and internal bends',async()=>{
  const d=structureOperation(fixture(),['a','b'],'group').document;
  const engine={layout:async graph=>{assert.equal(graph.children.length,2);return {...graph,children:graph.children.map((n,i)=>({...n,x:i*500,y:100}))};}};
  const after=await arrangeGraph(d,{},engine),beforeA=d.nodes.find(n=>n.id==='a'),afterA=after.nodes.find(n=>n.id==='a');
  assert.equal(after.nodes[1].x-after.nodes[0].x,d.nodes[1].x-d.nodes[0].x);assert.equal(after.nodes[1].y-after.nodes[0].y,d.nodes[1].y-d.nodes[0].y);
  assert.deepEqual(after.edges[0].waypoints,[{x:250+afterA.x-beforeA.x,y:92+afterA.y-beforeA.y}]);
});
test('structure availability matches meaningful selection and lock transitions',()=>{
  const d=fixture();assert.deepEqual(structureState(d,[]),{group:false,ungroup:false,lock:false,unlock:false,detach:false});
  assert.equal(structureState(d,['a','b']).group,true);
  const locked=structureOperation(d,['a','b'],'lock').document;assert.equal(structureState(locked,['a','b']).lock,false);assert.equal(structureState(locked,['a','b']).unlock,true);
  const unlocked=structureOperation(locked,['a','b'],'unlock').document;assert.ok(unlocked.nodes.every(n=>!n.locked));
});

test('group command availability excludes any descendant of an already selected ancestor',()=>{
  const d=fixture();d.nodes.unshift(createNode('container',0,0,{id:'outer',w:900,h:600}),createNode('container',20,40,{id:'inner',parentId:'outer',w:550,h:300}));d.nodes.find(n=>n.id==='a').parentId='inner';
  assert.equal(structureState(d,['outer','a']).group,false);assert.throws(()=>structureOperation(d,['outer','a'],'group'),/至少两个/);
});
