import test from 'node:test';
import assert from 'node:assert/strict';
import {appendConnectedNode,reorderSelection} from '../dist/enhancements.js';
import {createDiagram,createNode,validateDiagram} from '../dist/model.js';

test('continuing in every direction retains style, starts with editable blank text and connects the correct ports',()=>{
  for(const [side,opposite] of [['left','right'],['right','left'],['top','bottom'],['bottom','top']]){
    const doc=createDiagram('blank'),source=createNode('diamond',100,200,{w:210,h:130,label:'已完成的判断',fill:'#fef3c7',stroke:'#d97706',fontSize:20,bold:true,locked:true,groupId:'original-group'});
    doc.nodes.push(source);const node=appendConnectedNode(doc,source.id,side);
    assert.equal(node.shape,'diamond');assert.equal(node.label,'');assert.equal(node.w,210);assert.equal(node.h,130);
    assert.equal(node.fill,source.fill);assert.equal(node.stroke,source.stroke);assert.equal(node.fontSize,20);assert.equal(node.bold,true);
    assert.equal(node.locked,undefined);assert.equal(node.groupId,undefined);assert.equal(node.parentId,undefined);
    assert.equal(doc.edges.length,1);assert.equal(doc.edges[0].source,source.id);assert.equal(doc.edges[0].target,node.id);
    assert.equal(doc.edges[0].sourceSide,side);assert.equal(doc.edges[0].targetSide,opposite);
    if(side==='left')assert.ok(node.x+node.w<source.x);
    if(side==='right')assert.ok(node.x>source.x+source.w);
    if(side==='top')assert.ok(node.y+node.h<source.y);
    if(side==='bottom')assert.ok(node.y>source.y+source.h);
    assert.equal(validateDiagram(doc).nodes.length,2);
  }
});

test('continuation choices preserve nearby content and cannot create half a step at the capacity limit',()=>{
  const doc=createDiagram('blank'),source=createNode('rect',0,0),obstacle=createNode('rect',source.w+80,0);
  doc.nodes.push(source,obstacle);const node=appendConnectedNode(doc,source.id,'right','diamond',{route:'curve',color:'#123456'});
  assert.equal(node.shape,'diamond');assert.equal(doc.edges[0].route,'curve');assert.equal(doc.edges[0].color,'#123456');
  assert.ok(node.y!==obstacle.y||node.x!==obstacle.x);assert.equal(obstacle.x,source.w+80);
  const before=JSON.stringify(doc);assert.equal(appendConnectedNode(doc,'missing','right'),null);assert.equal(appendConnectedNode(doc,source.id,'bad'),null);assert.equal(JSON.stringify(doc),before);
  doc.edges=Array(3000).fill({});const count=doc.nodes.length;assert.throws(()=>appendConnectedNode(doc,source.id,'right'),/容量/);assert.equal(doc.nodes.length,count);
});

test('continuing from a container creates a normal step, without copying its container role',()=>{
  const doc=createDiagram('blank'),source=createNode('container',0,0);doc.nodes.push(source);
  const node=appendConnectedNode(doc,source.id,'right');assert.equal(node.shape,'rect');assert.equal(node.isGroup,undefined);
});

test('one-layer and extreme ordering retain the order within a multiselection',()=>{
  const doc={nodes:['a','b','c','d','e'].map(id=>({id}))},order=()=>doc.nodes.map(n=>n.id).join('');
  assert.equal(reorderSelection(doc,['b','c'],'forward'),true);assert.equal(order(),'adbce');
  assert.equal(reorderSelection(doc,['b','c'],'backward'),true);assert.equal(order(),'abcde');
  reorderSelection(doc,['b','c'],'front');assert.equal(order(),'adebc');
  assert.equal(reorderSelection(doc,['b','c'],'forward'),false);
  reorderSelection(doc,['b','c'],'back');assert.equal(order(),'bcade');
  assert.equal(reorderSelection(doc,['b','c'],'backward'),false);
  assert.equal(reorderSelection(doc,[], 'front'),false);
});

test('horizontal continuation on a mind map makes room for a second branch',()=>{
  const doc=createDiagram('blank-mind'),root=doc.nodes[0];
  const a=appendConnectedNode(doc,root.id,'right');
  const b=appendConnectedNode(doc,root.id,'right');
  assert.equal(a.x,b.x);
  assert.equal(root.y,(a.y+b.y)/2);
  assert.ok(a.y+a.h<b.y);
});
