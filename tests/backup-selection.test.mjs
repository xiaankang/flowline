import test from 'node:test';
import assert from 'node:assert/strict';
import {createDiagram, createNode, clone} from '../dist/model.js';
import {planBackupRestore, createRestoreLog} from '../dist/backup-selection.js';

const make = n => Array.from({length:n}, (_,i) => {
  const d=createDiagram('blank'); d.name='作品 '+i; d.nodes.push(createNode('round',0,0,{label:'主题 '+i})); return d;
});
const space = (documents,templates=[]) => ({version:1,documents,templates,currentId:documents[0]?.id ?? null});
const template = (diagram,i) => ({id:'tpl'+i,name:'模板'+i,description:'注释',kind:diagram.kind,createdAt:diagram.updatedAt,diagram});

test('101+101 份中的同名改稿默认选中，未改动部分跳过，按实际 UTF-8 容量确认',()=>{
  const base=space(make(101)), incoming=clone(base);
  incoming.documents[78].nodes[0].label='不一样';
  const plan=planBackupRestore(incoming,base);
  assert.equal(plan.rows.filter(row=>row.identical).length,100);
  assert.equal(plan.rows[78].sameName,true);
  assert.equal(plan.estimate().fileCount,102);
  const {candidate,copies}=plan.prepare();
  assert.equal(copies.length,1);
  assert.notEqual(copies[0].id,base.documents[78].id);
  assert.equal(candidate.documents.at(-1).nodes[0].label,'不一样');
  assert.equal(plan.estimate().total,Buffer.byteLength(JSON.stringify(candidate)));
  assert.equal(base.documents.length,101);
  plan.rows.forEach(row=>row.selected=true);
  assert.throws(()=>plan.prepare(),/200 份/);
  plan.rows.slice(0,2).forEach(row=>row.selected=false);
  assert.equal(plan.prepare().candidate.documents.length,200);
});

test('重复内容可主动勾选，模板数和作品数独立，模板不是空画布',()=>{
  const [d]=make(1), templates=Array.from({length:30},(_,i)=>template(d,i));
  const plan=planBackupRestore(space([d],[templates[0]]),space([],templates));
  assert.equal(plan.rows[1].selected,false);assert.equal(plan.estimate().templateCount,30);
  plan.rows[1].selected=true;assert.throws(()=>plan.prepare(),/30 个/);
  const only=planBackupRestore(space([],templates),space(make(200)));
  assert.equal(only.estimate().reason,'');
  assert.equal(only.prepare().candidate.templates.length,30);
  assert.equal(only.estimate().total,Buffer.byteLength(JSON.stringify(only.prepare().candidate)));
  const repeat=planBackupRestore(space([d]),space([d]));
  assert.throws(()=>repeat.prepare(),/勾选/);
  repeat.rows[0].selected=true;
  assert.equal(repeat.prepare().candidate.documents.length,2);
});

test('完整校验源文件，拒绝损坏的图和携带账号字段的备份',()=>{
  const backup=space(make(2));
  backup.documents[1].edges.push({id:'e',source:'a',target:'b'});
  assert.throws(()=>planBackupRestore(backup,space([])),/不存在/);
  assert.throws(()=>planBackupRestore({...space(make(1)),subject:'bad'},space([])),/归属/);
});

test('a restore list only resolves confirmed copies in its own workspace and follows renames',()=>{
  const data=new Map(), storage=()=>({getItem:key=>data.get(key),setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)});
  const copy={id:'c',name:'敏感标题'}, template={id:'t',name:'我的模板'}, a='cloud:one';
  const original={id:'original',name:copy.name};
  const log=createRestoreLog(storage);
  log.stage(a,[copy],[template]);
  const view={documents:[original,copy],templates:[template]};
  assert.equal(log.current(a,view),null);
  assert.equal(log.confirm(a,{documents:[original,copy],templates:[]}),false);
  assert.equal(log.current('cloud:two',view),null);
  assert.equal(log.confirm(a,view),true);
  assert.deepEqual(log.current(a,view),{documents:[copy],templates:[template]});
  assert.ok(![...data.values()].some(value=>value.includes('标题')||value.includes('模板')));
  const reloaded=createRestoreLog(storage);
  copy.name='已重命名';
  assert.equal(reloaded.current(a,view).documents[0].name,copy.name);
  reloaded.stage(a,[{id:'rejected'}],[]);
  assert.equal(reloaded.confirm(a,view),false);
  assert.deepEqual(reloaded.current(a,{documents:[original],templates:[template]}),{documents:[],templates:[template]});
  reloaded.dismiss(a);
  assert.equal(createRestoreLog(storage).current(a,view),null);
  assert.equal(view.documents.length,2);
});

test('a corrupt or unavailable tab store never blocks a confirmed restore',()=>{
  for (const store of [()=>{throw Error('storage disabled');},()=>({getItem:()=>'{bad',setItem(){throw Error('full');}}),
    ()=>({getItem:()=>'{"last":{"documents":"bad","templates":null}}'})]){
    const log=createRestoreLog(store), doc={id:'copy'},view={documents:[doc],templates:[]};
    assert.equal(log.current('a',view),null);
    log.stage('a',[doc],[]);assert.equal(log.confirm('a',view),true);
    assert.deepEqual(log.current('a',view),view);
    assert.equal(log.current('b',view),null);
  }
});
