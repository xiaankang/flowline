import test from 'node:test';
import assert from 'node:assert/strict';
import { installAdvancedTools } from '../dist/advanced-tools.js';
import { createDiagram, createNode, clone } from '../dist/model.js';

function harness(t){
  const old=globalThis.document,buttons=[],applies=[],modals=[];let doc=createDiagram('blank'),scope='alice:private:1',editable=true,selected=['a','b'],prepare=async()=>{};
  doc.nodes=[createNode('rect',40,60,{id:'a'}),createNode('rect',300,60,{id:'b'})];
  function element(){return {dataset:{},children:[],setAttribute(name,value){this[name]=value;},append(child){child.parent=this;this.children.push(child);},remove(){this.parent.children=this.parent.children.filter(child=>child!==this);},set innerHTML(value){this.html=value;this.children=[];for(const match of value.matchAll(/<button[^>]*data-structure="([^"]+)"[^>]*>([^<]+)<\/button>/g)){const button=element();button.dataset.structure=match[1];button.textContent=match[2];this.append(button);}},get innerHTML(){return this.html||'';},querySelector(selector){return this.children.find(child=>selector==='[data-advanced-inspector]'?child.dataset.advancedInspector:child.dataset.structure===selector.match(/data-structure="([^"]+)"/)?.[1])||null;},querySelectorAll(selector){return selector==='[data-structure]'||selector==='button,input'?this.children:[];}};}
  const inspector=element();
  globalThis.document={querySelector:selector=>selector==='.edit-toolbar'?{append:b=>buttons.push(b)}:selector==='#modal'?{addEventListener(){}}:selector==='#inspector-content'?inspector:null,getElementById:id=>buttons.find(b=>b.id===id),createElement:element};
  t.after(()=>{old===undefined?delete globalThis.document:globalThis.document=old;});
  const canvas={getSelection:()=>({nodes:selected,edges:[]}),setSelection:ids=>{selected=ids;inspector.children=[];ui.inspector();}};
  const ui=installAdvancedTools({canvas,getDocument:()=>doc,getScope:()=>scope,canEdit:()=>editable,prepare:()=>prepare(),apply:async(next,base)=>{assert.deepEqual(base,doc);applies.push(next);doc=clone(next);return true;},showModal:html=>modals.push(html),closeModal(){},modalHeader(){return '';},icon:name=>`<svg data-icon="${name}" aria-hidden="true"></svg>`,toast(){}});
  return {ui,buttons,applies,modals,inspectorButton:action=>inspector.querySelector('[data-advanced-inspector]')?.querySelector(`[data-structure="${action}"]`),getDoc:()=>doc,setPrepare:callback=>prepare=callback,setScope:value=>scope=value,setEditable:value=>editable=value};
}

test('toolbar/inspector commands directly group, lock and ungroup without a modal',async t=>{
  const h=harness(t),groupButton=h.buttons.find(button=>button.id==='advanced-group');
  for(const button of h.buttons){assert.match(button.innerHTML,/<svg[^>]*aria-hidden="true"/);assert.equal(button['aria-label'],button.title);}
  assert.equal(groupButton['aria-label'],'组合所选图形');
  assert.equal(await h.ui.runStructure('group'),true);assert.equal(h.modals.length,0);assert.equal(h.getDoc().nodes.length,2);assert.equal(h.ui.structureState().ungroup,true);assert.equal(h.ui.structureState().group,false);assert.equal(groupButton['aria-label'],'取消组合');
  assert.equal(await h.ui.runStructure('lock'),true);assert.ok(h.getDoc().nodes.every(n=>n.locked));
  assert.equal(await h.ui.runStructure('unlock'),true);assert.ok(h.getDoc().nodes.every(n=>!n.locked));
  assert.equal(await h.ui.runStructure('ungroup'),true);assert.ok(h.getDoc().nodes.every(n=>!n.groupId));assert.equal(h.applies.length,4);assert.equal(groupButton['aria-label'],'组合所选图形');
});
test('read-only and scope changes while preparing cannot execute a structure command',async t=>{
  const h=harness(t);h.setEditable(false);h.ui.update();assert.ok(h.buttons.every(button=>button.disabled));assert.equal(await h.ui.runStructure('group'),false);assert.equal(h.applies.length,0);
  h.setEditable(true);h.setPrepare(async()=>h.setScope('bob:private:2'));assert.equal(await h.ui.runStructure('group'),false);assert.equal(h.applies.length,0);
  h.setPrepare(async()=>h.setEditable(false));assert.equal(await h.ui.runStructure('group'),false);assert.equal(h.applies.length,0);
});
test('failed preparation unlocks commands for retry without an early mutation',async t=>{
  const h=harness(t);h.setPrepare(async()=>{throw new Error('pending draft');});await assert.rejects(h.ui.runStructure('group'),/pending draft/);assert.equal(h.applies.length,0);assert.equal(h.ui.structureState().group,true);
  h.setPrepare(async()=>{});assert.equal(await h.ui.runStructure('group'),true);assert.equal(h.applies.length,1);
});

test('inspector exposes the next action immediately after lock, unlock, group and ungroup',async t=>{
  const h=harness(t);h.ui.inspector();
  for(const [action,next] of [['lock','unlock'],['unlock','lock'],['group','ungroup'],['ungroup','group']]){
    const button=h.inspectorButton(action);assert.ok(button,`${action} is available`);assert.equal(button.disabled,false);
    await button.onclick();
    assert.ok(h.inspectorButton(next),`${next} is available without reselecting the canvas`);assert.equal(h.inspectorButton(next).disabled,false);
  }
  assert.equal(h.applies.length,4);assert.equal(h.modals.length,0);
});
