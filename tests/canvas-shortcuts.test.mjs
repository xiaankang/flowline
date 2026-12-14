import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { DOMParser } from '@xmldom/xmldom';
import { branchIndex, navigateMindTopic } from '../dist/diagram-navigation-model.js';
import { createDiagram, createNode, createEdge, isContainerShape, clone } from '../dist/model.js';
import { reflowMindTree, applyOutlineOperation, buildOutlineIndex } from '../dist/outline-model.js';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const enhancements = readFileSync(new URL('../dist/enhancements.js', import.meta.url), 'utf8');
function section(text, from, to) {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing handler boundary: ${from}`);
  return text.slice(start, end);
}
const target = (tag = 'svg', editing = false) => ({
  isContentEditable: editing !== false,
  closest(selector) {
    if (['input', 'textarea', 'select'].includes(tag) && selector.split(',').includes(tag)) return this;
    if (editing === true && selector.includes('[contenteditable="true"]')) return this;
    if (tag === 'menu' && selector.includes('.floating-menu')) return this;
    if (tag === 'button' && selector === 'button') return this;
    if (tag === 'svg' && selector === '#canvas') return this;
    return null;
  },
});

// Execute both shipped keyboard listeners in browser capture/bubble order.
// Rendering and command bodies are adapters; this checks routing/prevention of
// actual browser KeyboardEvent key/code values, not a duplicate shortcut map.
function harness({kind='flow'}={}) {
  const listeners = [], calls = [], modal = { open: false };
  let selection={nodes:['selected'],edges:[]},collapsed=[];
  const c = vm.createContext({
    document: { addEventListener: (type, callback, capture = false) => listeners.push({ type, callback, capture }), querySelector: () => modal, body: { classList: { remove() {} } } },
    homeVisible: false, workspaceLocked: false, $: () => modal, menu: null,
    doc: {...createDiagram('blank'),kind,nodes:[createNode('rect',0,100,{id:'selected'})],edges:[]},
    canvas: { getSelection: () => selection, setSelection: () => calls.push('select-all'), moveSelection: (...args) => calls.push(['move', ...args]), fit: () => calls.push('fit'), setFormatPainter() {},getCollapsed:()=>collapsed,toggleBranch(id){calls.push(['toggle',id]);collapsed=collapsed.includes(id)?collapsed.filter(value=>value!==id):[...collapsed,id];},focusElements(value){calls.push(['focus',[...value.nodes]]);selection={nodes:[...value.nodes],edges:[]};} },
    enhancedUI: { continueDrawing: (side, options) => calls.push(['continue', side, options.choose]) },
    actions: Object.fromEntries(['group', 'ungroup', 'toggle-lock', 'layer-backward', 'layer-forward', 'layer-back', 'layer-front'].map(name => [name, () => calls.push(name)])),
    restore: direction => calls.push(direction), duplicateSelection: () => calls.push('duplicate'), saveWorkspace: () => calls.push('save'),
    removeSelected: () => calls.push('delete'), selectedNodes: () => c.doc.nodes.filter(node=>selection.nodes.includes(node.id)), openEdit: () => calls.push('edit'), addBranch: sibling => calls.push(['branch',!!sibling]),
    navigateMindTopic,createNode,createEdge,isContainerShape,clone,reflowMindTree,applyOutlineOperation,buildOutlineIndex,branchPending:false,account:{subject:'test'},activeRoom:null,
    coord:value=>value,canEdit:()=>!c.canvas.readOnly,toast:message=>calls.push(['toast',message]),commit:()=>calls.push('commit'),
    applyDocumentChange:async next=>{c.doc=next;calls.push('commit');return true;},
    setTool: tool => calls.push(['tool', tool]), addShape: shape => calls.push(['shape', shape]),
    paintFormat: () => calls.push('paint'), updatePainter() {}, closeMenus() {},
  });
  vm.runInContext(section(app, '// Capture also reaches', "window.addEventListener('storage'"), c);
  vm.runInContext(section(enhancements, "  document.addEventListener('keydown',event=>{", "  window.addEventListener('resize'"), c);
  return { c, calls, modal, select(value){selection=value;},fold(ids){collapsed=[...ids];},useActualAddBranch(){vm.runInContext(section(app,'async function addBranch(','function layoutMind('),c);},key(key, options = {}) {
    const event = { key, code: '', target: target(), metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false,
      prevented: false, stopped: false, immediate: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; this.immediate = true; }, ...options };
    for (const capture of [true, false]) {
      if (!capture && event.stopped) break;
      for (const listener of listeners.filter(item => item.capture === capture)) { listener.callback(event); if (event.immediate) break; }
    }
    return event;
  } };
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`${modifier} bracket commands recognize real shifted keys and physical codes`, () => {
    for (const [key, code, shiftKey, command] of [
      ['[', 'BracketLeft', false, 'layer-backward'], [']', 'BracketRight', false, 'layer-forward'],
      ['{', 'BracketLeft', true, 'layer-back'], ['}', 'BracketRight', true, 'layer-front'],
      ['{', '', true, 'layer-back'], ['}', '', true, 'layer-front'],
    ]) {
      const h = harness(), event = h.key(key, { code, shiftKey, [modifier]: true });
      assert.equal(event.prevented, true); assert.deepEqual(h.calls, [command]);
    }
  });
}

for (const [tag, editing] of [['input', false], ['textarea', false], ['select', false], ['div', true], ['div', ''], ['span', 'inherited'], ['div', 'plaintext-only']]) {
  test(`all graph shortcuts leave native text editing alone for ${tag}/${String(editing)}`, () => {
    for(const kind of ['flow','mind'])for (const [key, options] of [['Delete', {}], ['a', { metaKey: true }], ['z', { ctrlKey: true }], ['g', { ctrlKey: true }], ['}', { metaKey: true, shiftKey: true }], ['c', { ctrlKey: true, shiftKey: true }], ['ArrowRight', { altKey: true }],['Enter',{}],['F2',{}],['Tab',{}],['ArrowDown',{}]]) {
      const h = harness({kind}), event = h.key(key, { ...options, target: target(tag, editing) });
      assert.equal(event.prevented, false, key); assert.deepEqual(h.calls, [], key);
    }
  });
}

test('copy, cut and paste retain native clipboard events instead of invoking command or permission paths', () => {
  for (const readOnly of [false, true]) for (const key of ['c', 'x', 'v']) {
    const h = harness(); h.c.canvas.readOnly = readOnly;
    const event = h.key(key, { metaKey: true });
    assert.equal(event.prevented, false); assert.deepEqual(h.calls, []);
  }
});

test('address bar, grouping, locking and format-painter shortcuts remain distinct', () => {
  const h = harness();
  assert.equal(h.key('l', { metaKey: true }).prevented, false);
  h.key('g', { metaKey: true }); h.key('G', { metaKey: true, shiftKey: true });
  h.key('L', { metaKey: true, shiftKey: true }); h.key('C', { metaKey: true, shiftKey: true });
  assert.deepEqual(h.calls, ['group', 'ungroup', 'toggle-lock', 'paint']);
});

test('Alt arrows continue in all four directions and Shift opens the shape chooser', () => {
  for (const [key, side] of [['ArrowUp', 'top'], ['ArrowRight', 'right'], ['ArrowDown', 'bottom'], ['ArrowLeft', 'left']]) for (const choose of [false, true]) {
    const h = harness(), event = h.key(key, { altKey: true, shiftKey: choose });
    assert.equal(event.prevented, true); assert.deepEqual(h.calls, [['continue', side, choose]]);
  }
});

test('a shape chooser owns its keyboard navigation and never starts another drawing action', () => {
  const h = harness();
  assert.equal(h.key('ArrowRight', { altKey: true, target: target('menu') }).prevented, false);
  assert.deepEqual(h.calls, []);
});

test('mind Enter and Tab create sibling and child topics while F2 edits; flow Enter still edits',()=>{
  const mind=harness({kind:'mind'});
  for(const key of ['Enter','Tab','F2'])assert.equal(mind.key(key).prevented,true);
  assert.deepEqual(mind.calls,[['branch',true],['branch',false],'edit']);
  const flow=harness();assert.equal(flow.key('Enter').prevented,true);assert.equal(flow.key('F2').prevented,true);assert.equal(flow.key('Tab').prevented,false);assert.deepEqual(flow.calls,['edit','edit']);
});

test('Enter on a root creates a child and Enter on that child creates its sibling with one commit each',async()=>{
  const h=harness({kind:'mind'});h.useActualAddBranch();
  h.key('Enter');await new Promise(setImmediate);const first=h.c.doc.nodes[1];
  assert.equal(h.c.doc.nodes.length,2);assert.equal(h.c.doc.edges.length,1);assert.equal(h.c.doc.edges[0].source,'selected');assert.equal(h.c.doc.edges[0].target,first.id);
  assert.deepEqual(h.calls,['commit',['focus',[first.id]],'edit']);
  h.calls.length=0;h.key('Enter');await new Promise(setImmediate);const second=h.c.doc.nodes[2];
  assert.equal(h.c.doc.nodes.length,3);assert.equal(h.c.doc.edges[1].source,'selected');assert.equal(h.c.doc.edges[1].target,second.id);
  assert.deepEqual(h.calls,['commit',['focus',[second.id]],'edit']);
});

test('repeated Enter while a topic save is pending creates only one branch and opens editing after success',async()=>{
  const h=harness({kind:'mind'});h.useActualAddBranch();let complete,pending,saves=0;
  h.c.applyDocumentChange=next=>{saves++;pending=next;return new Promise(resolve=>{complete=resolve;});};
  h.key('Enter');h.key('Enter');assert.equal(saves,1);assert.equal(h.c.doc.nodes.length,1);assert.deepEqual(h.calls,[]);
  h.c.doc=pending;complete(true);await new Promise(setImmediate);assert.equal(h.c.doc.nodes.length,2);assert.deepEqual(h.calls,[['focus',[pending.nodes[1].id]],'edit']);
});

test('mind arrows navigate or expand without moving document content and Shift arrows retain ten-pixel movement',()=>{
  const h=harness({kind:'mind'});
  h.c.doc.nodes.push(createNode('rect',300,100,{id:'child'}));h.c.doc.edges.push(createEdge('selected','child',{sourceSide:'right',targetSide:'left'}));
  const before=JSON.stringify(h.c.doc);h.fold(['selected']);
  h.key('ArrowRight');h.key('ArrowRight');h.key('ArrowLeft');
  assert.deepEqual(h.calls,[['toggle','selected'],['focus',['child']],['focus',['selected']]]);assert.equal(JSON.stringify(h.c.doc),before);
  h.calls.length=0;for(const key of ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'])h.key(key,{shiftKey:true});
  assert.deepEqual(h.calls,[['move',-10,0],['move',10,0],['move',0,-10],['move',0,10]]);
  const flow=harness();flow.key('ArrowRight');flow.key('ArrowDown',{shiftKey:true});assert.deepEqual(flow.calls,[['move',1,0],['move',0,10]]);
});

test('native button activation, reverse focus and composing input never trigger topic shortcuts',()=>{
  for(const kind of ['flow','mind']){
    const h=harness({kind});
    for(const key of ['Enter','F2','ArrowLeft','ArrowDown'])assert.equal(h.key(key,{target:target('button')}).prevented,false);
    assert.equal(h.key('Tab',{shiftKey:true}).prevented,false);
    for(const key of ['Enter','Tab','ArrowRight','F2'])assert.equal(h.key(key,{isComposing:true}).prevented,false);
    assert.deepEqual(h.calls,[]);
  }
});

test('mixed or multiple selections cannot create a child topic with Tab',()=>{
  for(const selection of [{nodes:['selected'],edges:['link']},{nodes:['selected','other'],edges:[]},{nodes:[],edges:['link']}]){
    const h=harness({kind:'mind'});h.c.doc.nodes.push(createNode('rect',300,100,{id:'other'}));h.c.doc.edges.push(createEdge('selected','other',{id:'link'}));h.select(selection);
    assert.equal(h.key('Tab').prevented,false);assert.deepEqual(h.calls,[]);
  }
});

test('mind context menu exposes applicable topic actions and keeps readonly folding as view-only navigation',async()=>{
  async function menuFor({kind='mind',readOnly=false,selected=['parent'],selectedEdges=[],folded=[]}={}){
    const doc={...createDiagram('blank'),kind,nodes:[createNode('rect',0,0,{id:'parent'}),createNode('rect',300,0,{id:'child'})],edges:[createEdge('parent','child')]},calls=[];let html,click;
    const c=vm.createContext({branchIndex,getDoc:()=>doc,canvas:{readOnly,getSelection:()=>({nodes:selected,edges:selectedEdges}),getCollapsed:()=>folded},getStructureState:()=>({}),showMenu(value){html=value;return{addEventListener(_name,handler){click=handler;}};},closeMenus(){},actions:Object.fromEntries(['child','sibling','fold-branch','delete'].map(command=>[command,()=>calls.push(command)])),toast:message=>calls.push(message),edit:item=>calls.push(item)});
    vm.runInContext(section(enhancements,'  function item(','  function arrange(')+section(enhancements,'  function contextMenu(','  function createNext('),c);c.contextMenu({clientX:0,clientY:0});
    const buttons=Array.from(new DOMParser().parseFromString(`<div>${html}</div>`,'text/html').getElementsByTagName('button')),get=command=>buttons.find(button=>button.getAttribute('data-command')===command);
    return {calls,get,async choose(command){const button=get(command);await click({target:{closest:()=>button?{disabled:button.hasAttribute('disabled'),dataset:{command}}:null}});}};
  }
  const mind=await menuFor();assert.match(mind.get('child').textContent,/Tab/);assert.match(mind.get('sibling').textContent,/Enter/);assert.match(mind.get('edit').textContent,/F2/);assert.match(mind.get('delete').textContent,/删除分支/);assert.equal(mind.get('continue-right'),undefined);
  await mind.choose('child');await mind.choose('sibling');await mind.choose('fold-branch');assert.deepEqual(mind.calls,['child','sibling','fold-branch']);
  const viewer=await menuFor({readOnly:true,folded:['parent']});assert.ok(viewer.get('child').hasAttribute('disabled'));assert.ok(viewer.get('delete').hasAttribute('disabled'));assert.match(viewer.get('fold-branch').textContent,/展开分支/);assert.equal(viewer.get('fold-branch').hasAttribute('disabled'),false);await viewer.choose('child');await viewer.choose('fold-branch');assert.deepEqual(viewer.calls,['fold-branch']);
  for(const options of [{selected:['child']},{selected:['parent','child']},{selected:['parent'],selectedEdges:['edge']}]){const menu=await menuFor(options);assert.ok(menu.get('fold-branch').hasAttribute('disabled'));}
  const flow=await menuFor({kind:'flow'});assert.equal(flow.get('child'),undefined);assert.equal(flow.get('sibling'),undefined);assert.equal(flow.get('fold-branch'),undefined);assert.ok(flow.get('continue-right'));assert.match(flow.get('edit').textContent,/Enter/);assert.doesNotMatch(flow.get('delete').textContent,/分支/);
});

test('mind fold shortcut is view-only and stays out of text editing and flow diagrams',()=>{
  for(const modifier of ['metaKey','ctrlKey']){
    const h=harness({kind:'mind'});h.c.canvas.readOnly=true;h.c.actions['fold-branch']=()=>h.calls.push('fold');
    assert.equal(h.key('/',{[modifier]:true}).prevented,true);assert.deepEqual(h.calls,['fold']);
    for(const options of [{target:target('textarea')},{altKey:true},{shiftKey:true}])assert.equal(h.key('/',{[modifier]:true,...options}).prevented,false);
    assert.deepEqual(h.calls,['fold']);
    const flow=harness();assert.equal(flow.key('/',{[modifier]:true}).prevented,false);
  }
});
