import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { deflateSync,strToU8 } from 'fflate';
import ELK from 'elkjs/lib/elk.bundled.js';
import { createDiagram,createNode,createEdge,clone,validateDiagram,edgeGeometry,edgeGeometries,movedEdgeGeometries,diagramToSvg } from '../dist/model.js';
import { structureOperation,descendants,movableSelection,reparentDropped,translatedEdges } from '../dist/graph-structure.js';
import { pathBlocked,pathWithJumps } from '../dist/connector-routing.js';
import { arrangeGraph } from '../dist/graph-layout.js';
import { importDrawio,exportDrawio,importMarkdown,exportMarkdown } from '../dist/diagram-interop.js';
import { embedDiagramPng,extractDiagramPng } from '../dist/editable-image.js';
import { instantiateTemplate } from '../dist/template-store.js';
import { createCollabDocument,materializeCollabDocument,applyDiagramDiff } from '../dist/collab-model.js';
function fixture(){const d=createDiagram('blank');d.nodes=[createNode('rect',0,0,{id:'a',label:'开始 & <测试>'}),createNode('rect',500,0,{id:'b',label:'完成'})];d.edges=[createEdge('a','b',{id:'e',sourceSide:'right',targetSide:'left',label:'分支'})];return d;}
test('logical groups survive validation, template duplication and collaborative serialization without extra nodes',()=>{const d=fixture(),result=structureOperation(d,['a','b'],'group'),groupId=result.document.nodes[0].groupId;assert.equal(d.nodes.length,2);assert.equal(result.document.nodes.length,2);assert.equal(result.document.nodes[1].groupId,groupId);assert.equal(result.document.nodes[0].parentId,undefined);const copy=instantiateTemplate(result.document);assert.notEqual(copy.nodes[0].groupId,groupId);assert.equal(copy.nodes[1].groupId,copy.nodes[0].groupId);const ydoc=createCollabDocument(result.document);assert.deepEqual(materializeCollabDocument(ydoc),result.document);const ungrouped=structureOperation(result.document,['a'],'ungroup').document;applyDiagramDiff(ydoc,result.document,ungrouped,{});assert.deepEqual(materializeCollabDocument(ydoc),ungrouped);ydoc.destroy();});
test('hierarchy rejects absent parents, cycles and incompatible shape without changing input',()=>{for(const alter of [d=>d.nodes[0].parentId='missing',d=>{d.nodes[0].shape=d.nodes[1].shape='container';d.nodes[0].parentId='b';d.nodes[1].parentId='a';},d=>d.nodes[0].isGroup=true]){const d=fixture();alter(d);const original=clone(d);assert.throws(()=>validateDiagram(d));assert.deepEqual(d,original);}});
test('drop attaches and detaches from the smallest container; no self nesting; locks protect entire group',()=>{const d=fixture(),box=createNode('container',-30,-40,{w:300,h:200,id:'box'});d.nodes.unshift(box);reparentDropped(d,['a']);assert.equal(d.nodes.find(n=>n.id==='a').parentId,'box');assert.deepEqual([...movableSelection(d,['box'])].sort(),['a','box']);d.nodes.find(n=>n.id==='a').locked=true;assert.equal(movableSelection(d,['box']).size,0);d.nodes.find(n=>n.id==='a').x=350;reparentDropped(d,['a']);assert.equal(d.nodes.find(n=>n.id==='a').parentId,undefined);assert.doesNotThrow(()=>validateDiagram(d));});
test('manual points and label offsets survive collaborative diff, and moving both terminals translates bends',()=>{const base=fixture(),next=clone(base);next.edges[0].waypoints=[{x:300,y:32},{x:300,y:100}];next.edges[0].labelOffsetX=20;next.edges[0].lineJump=true;const ydoc=createCollabDocument(base);applyDiagramDiff(ydoc,base,next,{});assert.deepEqual(materializeCollabDocument(ydoc),next);translatedEdges(next.edges,new Set(['a','b']),20,30);assert.deepEqual(next.edges[0].waypoints[0],{x:320,y:62});applyDiagramDiff(ydoc,materializeCollabDocument(ydoc),base,{});assert.deepEqual(materializeCollabDocument(ydoc),base);ydoc.destroy();});
test('automatic routing avoids an intervening obstacle and SVG export uses the same path',()=>{const d=fixture();d.nodes.push(createNode('rect',250,-30,{w:120,h:120,id:'obstacle'}));d.edges[0].autoRoute=true;const g=edgeGeometry(d.edges[0],d.nodes);assert.ok(g.points.length>3);assert.equal(pathBlocked(g.points,[d.nodes[2]]),false);assert.equal(g.routingFailed,false);assert.ok(diagramToSvg(d).includes(g.d));});
test('line jumps only bridge strict crossings and leave shared endpoints alone',()=>{const d=pathWithJumps([{x:0,y:50},{x:100,y:50}],[[{x:50,y:0},{x:50,y:100}],[{x:100,y:0},{x:100,y:50}]]);assert.equal((d.match(/ Q /g)||[]).length,1);assert.match(d,/Q 50/);});
test('ELK layout preserves IDs, locked nodes and group members relative positions',async()=>{const d=fixture(),grouped=structureOperation(d,['a','b'],'group').document;grouped.nodes.push(createNode('rect',20,200,{id:'c'}),createNode('rect',30,300,{id:'lock',locked:true}));grouped.edges.push(createEdge('b','c'));const before=clone(grouped),after=await arrangeGraph(grouped,{direction:'DOWN'},new ELK());assert.deepEqual(after.nodes.find(n=>n.id==='lock'),before.nodes.find(n=>n.id==='lock'));const a=after.nodes.find(n=>n.id==='a'),b=after.nodes.find(n=>n.id==='b');assert.equal(b.x-a.x,500);assert.deepEqual(grouped,before);assert.deepEqual(after.nodes.map(n=>n.id),before.nodes.map(n=>n.id));});
test('draw.io uncompressed and compressed pages preserve invisible logical groups and manual connectors',()=>{const d=structureOperation(fixture(),['a','b'],'group').document;d.edges[0].waypoints=[{x:280,y:100}];const text=exportDrawio(d),imported=importDrawio(text,{Parser:DOMParser}).documents[0];assert.equal(imported.nodes.length,2);assert.ok(imported.nodes[0].groupId);assert.equal(imported.nodes[0].groupId,imported.nodes[1].groupId);assert.equal(imported.nodes[0].parentId,undefined);assert.deepEqual(imported.edges[0].waypoints,d.edges[0].waypoints);const model=text.match(/<mxGraphModel>[\s\S]*<\/mxGraphModel>/)[0],encoded=Buffer.from(deflateSync(strToU8(encodeURIComponent(model)))).toString('base64');const compressed=importDrawio(`<mxfile><diagram name="压缩测试">${encoded}</diagram></mxfile>`,{Parser:DOMParser});assert.equal(compressed.documents[0].nodes.length,2);assert.equal(compressed.documents[0].name,'压缩测试');});
test('unsupported draw.io content is reported and XML entities are rejected',()=>{assert.throws(()=>importDrawio('<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]><mxfile/>',{Parser:DOMParser}),/DTD/);const result=importDrawio('<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/><mxCell id="a" vertex="1" style="shape=unsupported" value="角色"><mxGeometry x="1" y="2" width="100" height="50"/></mxCell><mxCell id="e" edge="1" source="a"/></root></mxGraphModel>',{Parser:DOMParser});assert.equal(result.documents[0].nodes[0].label,'角色');assert.ok(result.warnings.some(w=>w.includes('unsupported')));assert.ok(result.warnings.some(w=>w.includes('自由连线')));});
test('Markdown outline roundtrip preserves hierarchy, text and multiline labels',()=>{const d=importMarkdown('# 总纲\n- 人物\n  - 主角\n  - 配角\n- 世界').documents[0];assert.equal(d.nodes.length,5);assert.equal(d.edges.length,4);d.nodes[2].label='主角\n动机';const round=importMarkdown(exportMarkdown(d)).documents[0];assert.deepEqual(buildParents(round),buildParents(d));function buildParents(doc){return doc.nodes.map(n=>[n.label,doc.nodes.find(p=>p.id===doc.edges.find(e=>e.target===n.id)?.source)?.label||null]);}});
test('editable PNG roundtrip retains all source fields and detects corrupted payload',()=>{const png=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nDAAAAAASUVORK5CYII=','base64'));const d=fixture(),encoded=embedDiagramPng(png,d);assert.deepEqual(extractDiagramPng(encoded),d);encoded[encoded.length-20]^=1;assert.throws(()=>extractDiagramPng(encoded),/校验|无效/);assert.throws(()=>extractDiagramPng(png),/未包含/);});

test('drawio cell IDs cannot collide with root IDs and Markdown preserves literal escape text',()=>{
  const d=fixture();d.nodes[0].id='0';d.nodes[1].id='1';d.edges[0].source='0';d.edges[0].target='1';d.edges[0].id='edge';
  const round=importDrawio(exportDrawio(d),{Parser:DOMParser}).documents[0];assert.equal(round.nodes.length,2);assert.equal(round.edges.length,1);
  const mind=importMarkdown('- root\n  - leaf').documents[0];mind.nodes[1].label='literal \\n and \\folder\nnext line';assert.equal(importMarkdown(exportMarkdown(mind)).documents[0].nodes[1].label,mind.nodes[1].label);
});

test('layout keeps internal bends and refuses selecting a locked container member or crossing container boundaries',async()=>{
  const d=fixture();d.edges[0].waypoints=[{x:300,y:190}];const group=clone(d);group.nodes.unshift(createNode('container',-30,-40,{id:'legacy-group',w:740,h:180,isGroup:true}));group.nodes.filter(n=>n.id!=='legacy-group').forEach(n=>n.parentId='legacy-group');group.nodes.push(createNode('rect',900,300,{id:'outside'}));
  const before=clone(group),after=await arrangeGraph(group,{},new ELK());const a0=before.nodes.find(n=>n.id==='a'),a1=after.nodes.find(n=>n.id==='a');assert.deepEqual(after.edges[0].waypoints,[{x:300+a1.x-a0.x,y:190+a1.y-a0.y}]);
  group.nodes[0].locked=true;await assert.rejects(arrangeGraph(group,{selection:['a','b']},new ELK()),/两个可移动/);
  delete group.nodes[0].locked;await assert.rejects(arrangeGraph(group,{selection:['a','outside']},new ELK()),/同一个容器/);
  const member=group.nodes.find(n=>n.id==='a');member.x+=5;reparentDropped(group,['a']);assert.equal(member.parentId,group.nodes[0].id);
});

test('mind layout preserves outline sibling order even after explicit reordering',async()=>{
  const d=importMarkdown('- 小说计划\n  - 第一卷\n    - 开场\n    - 转折\n  - 第二卷\n    - 收束').documents[0];
  const after=await arrangeGraph(d,{direction:'RIGHT'},new ELK());const y=label=>after.nodes.find(n=>n.label===label).y;assert.ok(y('第一卷')<y('第二卷'));assert.ok(y('开场')<y('转折'));
});


test('crossing bridges are independent of edge order and support horizontal straight lines',()=>{
  const d=fixture();d.nodes=[createNode('rect',0,68,{id:'a',w:40}),createNode('rect',260,68,{id:'b',w:40}),createNode('rect',130,-100,{id:'c',w:40}),createNode('rect',130,200,{id:'d',w:40})];d.edges=[createEdge('a','b',{id:'horizontal',route:'straight',sourceSide:'right',targetSide:'left',lineJump:true}),createEdge('c','d',{id:'vertical',route:'straight',sourceSide:'bottom',targetSide:'top'})];
  const first=edgeGeometries(d).find(g=>g.edge.id==='horizontal').d;assert.match(first,/ Q /);d.edges.reverse();assert.equal(edgeGeometries(d).find(g=>g.edge.id==='horizontal').d,first);
});

test('Markdown sections own their lists, including nested and skipped headings', () => {
  const entries = text => {
    const d = importMarkdown(text).documents[0], names = new Map(d.nodes.map(n => [n.id, n.label]));
    return d.nodes.map(n => [n.label, names.get(d.edges.find(e => e.target === n.id)?.source) ?? null]);
  };
  assert.deepEqual(entries('# 发布\n## 研发\n- 联调\n  - 接口\n#### 待办\n1. 确认\n## 测试\n- 回归\n# 归档\n说明'), [
    ['发布',null],['研发','发布'],['联调','研发'],['接口','联调'],['待办','研发'],['确认','待办'],['测试','发布'],['回归','测试'],['归档',null],['说明','归档']
  ]);
  assert.deepEqual(entries('## 计划\n### 交付\n- 待办\n\t- 子任务\n- 完成\n## 复盘'),[
    ['计划',null],['交付','计划'],['待办','交付'],['子任务','待办'],['完成','交付'],['复盘',null]
  ]);
  assert.deepEqual(entries('- 一\n  - 子项\n- 二'), [['一',null],['子项','一'],['二',null]]);
});

test('draw.io XML roundtrip preserves multiline and literal whitespace entities', () => {
  const d=fixture();
  d.nodes[0].label='提交\n订单\t&#10; & "中文"';
  d.edges[0].label='状态\r\n待确认\t&lt;备注&gt;';
  const round=importDrawio(exportDrawio(d),{Parser:DOMParser}).documents[0];
  assert.equal(round.nodes[0].label,d.nodes[0].label);
  assert.equal(round.edges[0].label,d.edges[0].label);
});

test('incremental geometry tracks moving obstacles, disconnected bridges, curves, and translated bends',()=>{
  const doc=createDiagram('blank');
  doc.nodes=[['l',0,100],['r',500,100],['block',180,140],['u',330,0],['d',330,280],['far',760,20]]
    .map(([id,x,y])=>createNode('rect',x,y,{id,w:90,h:50}));
  const lr={sourceSide:'right',targetSide:'left'};
  doc.edges=[
    createEdge('l','r',{id:'across',...lr,autoRoute:true,lineJump:true,label:'跨过',labelOffsetY:-6}),
    createEdge('u','d',{id:'vertical',route:'straight'}),
    createEdge('l','r',{id:'bend',...lr,waypoints:[{x:130,y:125},{x:130,y:260},{x:410,y:260},{x:410,y:125}],lineJump:true}),
    createEdge('l','far',{id:'curve',route:'curve',lineJump:true,waypoints:[{x:110,y:55}]}),
  ];
  const index=new Map(doc.nodes.map(n=>[n.id,n]));
  let previous=new Map(edgeGeometries(doc).map(g=>[g.edge.id,g]));
  const initial=previous.get('across').d;
  assert.match(initial,/ Q /);
  const move=(ids,dx,dy)=>{
    const moving=new Set(ids);
    for(const id of moving){const n=index.get(id);n.x+=dx;n.y+=dy;}
    translatedEdges(doc.edges,moving,dx,dy);
    const next=movedEdgeGeometries(doc,previous,index,moving);
    assert.deepEqual(next,edgeGeometries(doc));
    previous=new Map(next.map(g=>[g.edge.id,g]));
  };
  const stationary=previous.get('across');
  move(['far'],1,0);assert.equal(previous.get('across'),stationary);
  move(['block'],0,-30);assert.notEqual(previous.get('across').d,initial);
  move(['block'],0,30);assert.equal(previous.get('across').d,initial);
  move(['d'],1,0);assert.doesNotMatch(previous.get('across').d,/ Q /);
  move(['d'],-1,0);assert.equal(previous.get('across').d,initial);
  move(['l','r'],3,7);
  for(let i=0;i<25;i++) move([doc.nodes[i%doc.nodes.length].id],i%2?3:-6,i%3?-2:9);
});
