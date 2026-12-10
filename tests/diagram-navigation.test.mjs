import test from 'node:test';
import assert from 'node:assert/strict';
import { branchIndex, branchVisibility, revealBranches, searchDiagram, createFoldStateStore, navigateMindTopic } from '../dist/diagram-navigation-model.js';
import { installDiagramNavigation } from '../dist/diagram-navigation.js';
import { createDiagram, createNode, createEdge, diagramToSvg } from '../dist/model.js';

function fixture() {
  return { ...createDiagram('blank'), kind: 'mind', id: 'tree', nodes: ['root', 'a', 'b', 'aa', 'aaa'].map((id, i) => createNode('rect', i * 250, 100, { id, label: id === 'aaa' ? '深层伏笔' : id })), edges: [['root', 'a'], ['root', 'b'], ['a', 'aa'], ['aa', 'aaa']].map(([source, target], i) => createEdge(source, target, { id: `edge-${i}`, label: i === 3 ? '伏笔回收' : '' })) };
}

function navigationFixture() {
  const positions=[['root',0,100,80],['right-up',300,-100,40],['right-mid',300,100,80],['right-low',300,300,40],['left-up',-300,-100,40],['left-mid',-300,100,80],['left-low',-300,300,40],['right-child',600,140,40],['left-child',-600,140,40]];
  return {...createDiagram('blank'),kind:'mind',nodes:positions.map(([id,x,y,h])=>createNode('rect',x,y,{id,w:100,h})),edges:[['root','right-low'],['root','left-mid'],['root','right-up'],['left-mid','left-child'],['root','right-mid'],['root','left-low'],['root','left-up'],['right-mid','right-child']].map(([source,target])=>createEdge(source,target,{sourceSide:target.startsWith('left')?'left':'right',targetSide:target.startsWith('left')?'right':'left'}))};
}

test('topic arrows follow mirrored parent and child directions and choose the closest visible branch',()=>{
  const doc=navigationFixture(),before=JSON.stringify(doc);
  for(const [id,key,next]of [['root','ArrowRight','right-mid'],['root','ArrowLeft','left-mid'],['right-mid','ArrowLeft','root'],['right-mid','ArrowRight','right-child'],['left-mid','ArrowRight','root'],['left-mid','ArrowLeft','left-child']])assert.deepEqual(navigateMindTopic(doc,id,key),{id:next});
  assert.equal(navigateMindTopic(doc,'right-child','ArrowRight'),null);assert.equal(navigateMindTopic(doc,'left-child','ArrowLeft'),null);
  assert.equal(JSON.stringify(doc),before);
});

test('vertical topic navigation uses visual sibling order without crossing the opposite branch',()=>{
  const doc=navigationFixture(),before=JSON.stringify(doc);
  for(const side of ['left','right']){
    assert.deepEqual(navigateMindTopic(doc,`${side}-mid`,'ArrowUp'),{id:`${side}-up`});
    assert.deepEqual(navigateMindTopic(doc,`${side}-mid`,'ArrowDown'),{id:`${side}-low`});
    assert.equal(navigateMindTopic(doc,`${side}-up`,'ArrowUp'),null);assert.equal(navigateMindTopic(doc,`${side}-low`,'ArrowDown'),null);
  }
  assert.equal(JSON.stringify(doc),before);
});

test('outward navigation expands a folded branch before entering it and never selects a hidden topic',()=>{
  const doc=navigationFixture(),folded=new Set(['right-mid','left-mid']),before=JSON.stringify(doc);
  assert.deepEqual(navigateMindTopic(doc,'right-mid','ArrowRight',folded),{id:'right-mid',expand:true});
  assert.deepEqual(navigateMindTopic(doc,'left-mid','ArrowLeft',folded),{id:'left-mid',expand:true});
  assert.deepEqual(navigateMindTopic(doc,'left-mid','ArrowRight',folded),{id:'root'});
  assert.equal(navigateMindTopic(doc,'right-child','ArrowLeft',folded),null);
  assert.deepEqual([...folded],['right-mid','left-mid']);assert.equal(JSON.stringify(doc),before);
  folded.delete('right-mid');assert.deepEqual(navigateMindTopic(doc,'right-mid','ArrowRight',folded),{id:'right-child'});
});

test('moving a topic across its parent changes arrow navigation even when stored connector sides are unchanged',()=>{
  const doc=navigationFixture(),moved=doc.nodes.find(node=>node.id==='right-child');moved.x=-600;
  assert.deepEqual(navigateMindTopic(doc,'right-mid','ArrowLeft'),{id:'root'},'the inward arrow still reaches the parent');
  assert.deepEqual(navigateMindTopic(doc,'right-child','ArrowRight'),{id:'right-mid'},'the child returns toward its visually right-hand parent');
  // A root has no competing inward direction, so its moved child is reachable on the new side.
  const root=doc.nodes.find(node=>node.id==='root'),branch=doc.nodes.find(node=>node.id==='right-mid');branch.x=-300;branch.y=root.y;
  doc.edges=doc.edges.filter(edge=>edge.source!=='root'||edge.target==='right-mid');
  assert.deepEqual(navigateMindTopic(doc,'root','ArrowLeft'),{id:'right-mid'});assert.equal(navigateMindTopic(doc,'root','ArrowRight'),null);
});

test('coincident topic centers use connector direction and invalid graphs safely ignore navigation',()=>{
  const doc={...createDiagram('blank'),kind:'mind',nodes:[createNode('rect',0,0,{id:'parent'}),createNode('rect',0,100,{id:'child'})],edges:[createEdge('parent','child',{sourceSide:'left',targetSide:'right'})]};
  assert.deepEqual(navigateMindTopic(doc,'parent','ArrowLeft'),{id:'child'});assert.deepEqual(navigateMindTopic(doc,'child','ArrowRight'),{id:'parent'});
  assert.equal(navigateMindTopic(doc,'missing','ArrowRight'),null);assert.equal(navigateMindTopic(doc,'parent','Enter'),null);
  for(const mutate of [d=>{d.kind='flow';},d=>d.edges.push(createEdge('child','parent')),d=>d.edges.push(createEdge('parent','child'))]){
    const invalid=structuredClone(doc);mutate(invalid);const before=JSON.stringify(invalid);assert.equal(navigateMindTopic(invalid,'parent','ArrowLeft'),null);assert.equal(JSON.stringify(invalid),before);
  }
});

test('nested folding filters descendants and their edges without altering editable or exported content', () => {
  const doc = fixture(), snapshot = JSON.stringify(doc), view = branchVisibility(doc, ['a', 'aa']);
  assert.equal(view.index.valid, true); assert.equal(view.index.descendants.get('root'), 4);
  assert.deepEqual(view.nodes.map(node => node.id), ['root', 'a', 'b']);
  assert.deepEqual([...view.hidden], ['aa', 'aaa']); assert.equal(view.edges.length, 2);
  assert.equal(JSON.stringify(doc), snapshot); assert.match(diagramToSvg(doc), /深层伏笔/);
  assert.deepEqual(branchVisibility(doc, ['aa']).nodes.map(node => node.id), ['root', 'a', 'b', 'aa']);
});

test('folding never hides data in cyclic, multiple-parent or non-mind graphs', () => {
  for (const change of [
    doc => doc.edges.push(createEdge('aaa', 'root')),
    doc => doc.edges.push(createEdge('b', 'aa')),
    doc => doc.edges.push(createEdge('a', 'aa')),
    doc => { doc.kind = 'flow'; },
  ]) {
    const doc = fixture(); change(doc); const view = branchVisibility(doc, ['root']);
    assert.equal(view.index.valid, false); assert.equal(view.hidden.size, 0);
    assert.equal(view.nodes.length, doc.nodes.length); assert.equal(view.edges.length, doc.edges.length);
  }
});

test('search covers collapsed topics and labelled connectors, then reveals only needed ancestors', () => {
  const doc = fixture(), found = searchDiagram(doc, '伏笔');
  assert.deepEqual(found.map(item => [item.type, item.id]), [['node', 'aaa'], ['edge', 'edge-3']]);
  const collapsed = new Set(['root', 'a', 'aa', 'b']);
  assert.deepEqual([...revealBranches(doc, collapsed, ['aaa'])], ['b']);
  assert.deepEqual([...collapsed], ['root', 'a', 'aa', 'b']);
  assert.deepEqual(searchDiagram(doc, ' '), []);
  doc.nodes[0].label = 'Ｆｌｏｗ\nLine'; assert.equal(searchDiagram(doc, 'flow line')[0].id, 'root');
});

test('a thousand-deep tree remains safe to fold, search and reveal without recursive stack growth', () => {
  const doc = { ...fixture(), nodes: [], edges: [] };
  for (let i = 0; i < 1000; i++) { doc.nodes.push(createNode('rect', i, i, { id: `n${i}`, label: `第${i}章` })); if (i) doc.edges.push(createEdge(`n${i - 1}`, `n${i}`)); }
  assert.equal(branchIndex(doc).descendants.get('n0'), 999);
  assert.equal(branchVisibility(doc, ['n0']).nodes.length, 1);
  assert.equal(searchDiagram(doc, '第999章')[0].id, 'n999');
  assert.equal(revealBranches(doc, doc.nodes.map(node => node.id), ['n999']).size, 1);
});

test('view persistence is scoped by account and document, validates saved content and tolerates unavailable storage', () => {
  const rows = new Map(), storage = { getItem: key => rows.get(key), setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key) }, store = createFoldStateStore(storage);
  assert.equal(store.write('alice:doc1', ['root']), true);
  assert.deepEqual(store.read('alice:doc1'), ['root']); assert.deepEqual(store.read('bob:doc1'), []); assert.deepEqual(store.read('alice:doc2'), []);
  store.write('alice:doc1', []); assert.deepEqual(store.read('alice:doc1'), []);
  storage.setItem('flowline.diagram-view.v1.' + encodeURIComponent('alice:doc1'), '{bad'); assert.deepEqual(store.read('alice:doc1'), []);
  const blocked = createFoldStateStore({ getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); }, removeItem() { throw new Error('blocked'); } });
  assert.deepEqual(blocked.read('alice:doc1'), []); assert.equal(blocked.write('alice:doc1', ['root']), false);
});

function uiHarness(t) {
  class Element {
    constructor() { this.children = []; this.elements = new Map(); this.handlers = new Map(); this.attributes = new Map(); this.value = ''; this.hidden = false; this.innerHTML = ''; this.className = ''; this.disabled = false; }
    append(element) { this.children.push(element); }
    setAttribute(key, value) { this.attributes.set(key, value); }
    addEventListener(type, listener) { this.handlers.set(type, listener); }
    removeEventListener(type) { this.handlers.delete(type); }
    querySelector(selector) { if (!this.elements.has(selector)) this.elements.set(selector, new Element()); return this.elements.get(selector); }
    insertAdjacentHTML(_where, html) { this.innerHTML += html; }
    focus() {} select() {} remove() {} scrollIntoView() {}
    contains(element) { return [...this.elements.values()].includes(element); }
  }
  const previous = globalThis.document, area = new Element(), toolbar = new Element(), fakeDocument = new Element();
  fakeDocument.createElement = () => new Element(); fakeDocument.body = { classList: { contains: () => false } };
  fakeDocument.querySelector = selector => selector === '.canvas-area' ? area : selector === '.edit-toolbar' ? toolbar : null;
  globalThis.document = fakeDocument;
  let scope = 'alice:doc1', doc = fixture(), collapsed = [], before = () => {}, calls = [];
  const storage = new Map(), canvas = { callbacks: {}, svg: new Element(), setCollapsed(ids) { collapsed = [...ids]; }, getCollapsed: () => [...collapsed], fit() {}, focusElements(value) { calls.push(value); return true; } };
  const ui = installDiagramNavigation({ canvas, getDocument: () => doc, getScope: () => scope, beforeNavigate: () => before(), storage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) } });
  t.after(() => { ui.destroy(); if (previous === undefined) delete globalThis.document; else globalThis.document = previous; });
  return { ui, canvas, storage, calls, area, toolbar, document: fakeDocument, panel: area.children[1], scope(value) { scope = value; }, doc(value) { doc = value; }, before(fn) { before = fn; } };
}

test('navigation clears a prior account search and restores only that viewer’s fold state', async t => {
  const h = uiHarness(t); h.canvas.callbacks.onFoldChange(['a']);
  await h.ui.openSearch(); const input = h.panel.querySelector('input'); input.value = '伏笔'; input.handlers.get('input')();
  assert.match(h.panel.querySelector('.diagram-search-results').innerHTML, /深层伏笔/);
  h.scope('bob:doc1'); h.ui.update(); assert.deepEqual(h.canvas.getCollapsed(), []); assert.equal(input.value, ''); assert.equal(h.panel.hidden, true);
  assert.equal(h.panel.querySelector('.diagram-search-results').innerHTML, '', 'prior account search text is removed even while hidden');
  h.scope('alice:doc1'); h.ui.update(); assert.deepEqual(h.canvas.getCollapsed(), ['a']);
});

test('pending navigation cannot select nodes in a replacement account or document', async t => {
  const h = uiHarness(t); let release; h.before(() => new Promise(resolve => { release = resolve; }));
  const pending = h.ui.focusNode('aaa'); h.scope('bob:doc1'); h.ui.update(); release();
  assert.equal(await pending, false); assert.equal(h.calls.length, 0);
});

test('unresolved outline edits block search opening, result jumps, direct focus and both folding actions', async t => {
  const h = uiHarness(t); h.before(async () => false);
  assert.equal(await h.ui.openSearch(), false); assert.equal(h.panel.hidden, true);
  assert.equal(await h.ui.focusNode('aaa'), false); assert.equal(h.calls.length, 0);
  h.before(async () => true); await h.ui.openSearch();
  const input = h.panel.querySelector('input'); input.value = '伏笔'; input.handlers.get('input')();
  h.before(async () => false);
  await h.panel.querySelector('[data-search-next]').handlers.get('click')(); assert.equal(h.calls.length, 0);
  const foldTools = h.area.children[0]; h.canvas.setCollapsed(['a']);
  for (const selector of ['[data-fold-all]', '[data-expand-all]']) {
    await foldTools.handlers.get('click')({ target: { closest: candidate => candidate === selector ? {} : null } });
    assert.deepEqual(h.canvas.getCollapsed(), ['a']);
  }
});

test('search result text is escaped and choosing it focuses the real ID rather than label content', async t => {
  const h = uiHarness(t), doc = fixture(); doc.nodes[4].label = '<img onerror="bad">'; h.doc(doc); await h.ui.openSearch();
  const input = h.panel.querySelector('input'); input.value = 'img'; input.handlers.get('input')();
  const resultList = h.panel.querySelector('.diagram-search-results'); assert.match(resultList.innerHTML, /&lt;img/); assert.doesNotMatch(resultList.innerHTML, /<img/);
  await h.panel.querySelector('[data-search-next]').handlers.get('click')();
  assert.deepEqual(h.calls, [{ nodes: ['aaa'] }]);
});
