import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, createEdge, clone, validateDiagram } from '../dist/model.js';
import { createGraphClipboard, createGraphFragment, insertGraphFragment } from '../dist/graph-clipboard.js';
import { descendants } from '../dist/graph-structure.js';
import { reflowMindTree, buildOutlineIndex, outlineSelection } from '../dist/outline-model.js';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const section = (from, to, text = source) => {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing app boundary: ${from}`);
  return text.slice(start, end);
};
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const settle = () => new Promise(resolve => setImmediate(resolve));
const memoryStorage = () => { const values = new Map(); return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }; };
const transfer = () => { const values = new Map(); return { setData: (type, value) => values.set(type, value), getData: type => values.get(type) || '' }; };
const fixture = () => {
  const doc = createDiagram('blank');
  doc.nodes = [createNode('rect', 100, 100, { id: 'first', label: '甲' }), createNode('rect', 400, 100, { id: 'second', label: '乙' })];
  doc.edges = [createEdge('first', 'second', { id: 'edge' })];
  return doc;
};
const mindFixture = () => ({ ...createDiagram('blank-mind'),
  nodes: ['root','branch','leaf','sibling'].map((id,index)=>createNode('round',index*220,0,{id,label:id})),
  edges: [createEdge('root','branch',{id:'root-branch'}),createEdge('branch','leaf',{id:'branch-leaf'}),createEdge('root','sibling',{id:'root-sibling'})],
});
function useMind(h){h.c.doc=mindFixture();h.c.documents=[h.c.doc];h.c.history().snapshot=JSON.stringify(h.c.doc);h.select({nodes:['branch'],edges:[]});return h;}

function target(tag = 'canvas', editing = false) {
  const value = { tagName: tag.toUpperCase(), isContentEditable: editing !== false,
    closest(selector) {
      if (['input','textarea','select'].includes(tag) && selector.split(',').includes(tag)) return value;
      if (editing === true && selector.includes('[contenteditable="true"]')) return value;
      return null;
    },
  };
  return value;
}

// Runs the shipped app functions and event listeners. DOM, account and browser
// clipboard are adapters; graph validation/remapping and canEdit are production.
function harness({ storage = memoryStorage(), browserClipboard = null, account = 'alice' } = {}) {
  const handlers = new Map(), commits = [], notices = [], modal = { open: false };
  let selection = { nodes: ['first', 'second'], edges: [] }, historyBusy = false, snapshotBusy = false;
  const c = vm.createContext({
    account: { subject: account, authenticated: true, allowed: true }, workspaceMode: 'cloud', activeRoom: null, doc: fixture(), clipboard: null,
    homeVisible: false, workspaceLocked: false, JSON, Promise,
    createGraphFragment, insertGraphFragment, validateDiagram, descendants, reflowMindTree, buildOutlineIndex, outlineSelection,
    enhancedUI: { suspend() {} },
    collab: { isHistoryBusy: () => historyBusy, isSnapshotBusy: () => snapshotBusy },
    canvas: { cancelAction() {}, setDocument() {}, getSelection: () => clone(selection), setSelection: (nodes = [], edges = []) => { selection = { nodes: [...nodes], edges: [...edges] }; } },
    document: { addEventListener: (name, handler) => handlers.set(name, handler) },
    $: selector => { assert.equal(selector, '#modal'); return modal; },
    toast: message => notices.push(message), commit: () => commits.push(clone(c.doc)),
    persist: () => { commits.push(clone(c.doc)); return true; }, commitRoom: () => { commits.push(clone(c.doc)); return true; },
    updateChrome() {}, renderInspector() {},
  });
  c.documents=[c.doc];const history={undo:[],redo:[],snapshot:JSON.stringify(c.doc)};c.history=()=>history;
  c.graphClipboard = createGraphClipboard({ getSubject: () => c.account?.authenticated && c.account.allowed ? c.account.subject : null, storage, clipboard: browserClipboard });
  vm.runInContext(section('function canEdit()', 'function applyRoomReadOnly()'), c);
  vm.runInContext(section('function removeSelected(', 'function clipboardScope()'), c);
  vm.runInContext(section('function clipboardScope()', 'async function addBranch('), c);
  return { c, commits, notices, modal, storage, select: value => { selection = value; }, selection: () => clone(selection),
    historyBusy: value => { historyBusy = value; }, snapshotBusy: value => { snapshotBusy = value; },
    event(type, { dataTransfer = transfer(), element = target() } = {}) {
      const event = { target: element, clipboardData: dataTransfer, prevented: false, preventDefault() { this.prevented = true; } };
      handlers.get(type)(event); return event;
    },
  };
}

test('actual native copy/paste handlers transfer an independent graph between two tabs', () => {
  const a = harness(), b = harness({ storage: a.storage }), data = transfer();
  const copied = a.event('copy', { dataTransfer: data }); assert.equal(copied.prevented, true);
  const pasted = b.event('paste', { dataTransfer: data }); assert.equal(pasted.prevented, true);
  assert.equal(b.c.doc.nodes.length, 4); assert.equal(b.c.doc.edges.length, 2); assert.equal(a.c.doc.nodes.length, 2);
  const [first, second] = b.c.doc.nodes.slice(2); assert.notEqual(first.id, 'first'); assert.notEqual(second.id, 'second');
  assert.equal(b.c.doc.edges[1].source, first.id); assert.equal(b.c.doc.edges[1].target, second.id);
  assert.equal(b.commits.length, 1);
});

for (const change of ['document', 'account', 'readonly', 'workspace-lock', 'home', 'history', 'snapshot']) {
  test(`an asynchronous paste is discarded after a ${change} transition`, async () => {
    const wait = deferred(), h = harness({ browserClipboard: { readText: () => wait.promise } }), data = transfer();
    h.event('copy', { dataTransfer: data });
    const pending = h.c.pasteSelection();
    if (change === 'document') h.c.doc = fixture();
    if (change === 'account') h.c.account = { ...h.c.account, subject: 'bob' };
    if (change === 'readonly') h.c.activeRoom = { id: 'room', role: 'viewer' };
    if (change === 'workspace-lock') h.c.workspaceLocked = true;
    if (change === 'home') h.c.homeVisible = true;
    if (change === 'history') { h.c.activeRoom = { id: 'room', role: 'editor' }; h.historyBusy(true); }
    if (change === 'snapshot') { h.c.activeRoom = { id: 'room', role: 'editor' }; h.snapshotBusy(true); }
    const before = clone(h.c.doc); wait.resolve(data.getData('text/plain'));
    assert.equal(await pending, false); assert.deepEqual(h.c.doc, before); assert.equal(h.commits.length, 0);
  });
}

test('async clipboard read on the same document appends to the newest graph rather than overwriting it', async () => {
  const wait = deferred(), h = harness({ browserClipboard: { readText: () => wait.promise } }), data = transfer();
  h.event('copy', { dataTransfer: data }); const pending = h.c.pasteSelection();
  h.c.doc.nodes[0].label = '同伴刚刚更新'; wait.resolve(data.getData('text/plain'));
  assert.equal(await pending, true); assert.equal(h.c.doc.nodes[0].label, '同伴刚刚更新'); assert.equal(h.c.doc.nodes.length, 4);
});

test('read-only collaboration permits copy but never cut or paste', () => {
  const h = harness(), data = transfer(); h.c.activeRoom = { id: 'room', role: 'viewer' };
  assert.equal(h.event('copy', { dataTransfer: data }).prevented, true);
  const before = clone(h.c.doc);
  assert.equal(h.event('cut', { dataTransfer: data }).prevented, false); assert.equal(h.event('paste', { dataTransfer: data }).prevented, false);
  assert.deepEqual(h.c.doc, before); assert.equal(h.commits.length, 0);
});

for (const [tag, editing] of [['input', false], ['textarea', false], ['select', false], ['div', true], ['div', ''], ['span', 'inherited'], ['div', 'plaintext-only']]) {
  test(`native editing stays untouched for ${tag}/${String(editing)}`, () => {
    const h = harness(), data = transfer(); h.event('copy', { dataTransfer: data }); const before = clone(h.c.doc);
    for (const type of ['copy', 'cut', 'paste']) assert.equal(h.event(type, { dataTransfer: data, element: target(tag, editing) }).prevented, false);
    assert.deepEqual(h.c.doc, before); assert.equal(h.commits.length, 0);
  });
}

test('modal, workspace lock and dashboard do not intercept native clipboard events', () => {
  for (const state of ['modal', 'locked', 'home']) {
    const h = harness(), data = transfer(); h.event('copy', { dataTransfer: data });
    if (state === 'modal') h.modal.open = true; if (state === 'locked') h.c.workspaceLocked = true; if (state === 'home') h.c.homeVisible = true;
    for (const type of ['copy', 'cut', 'paste']) assert.equal(h.event(type, { dataTransfer: data }).prevented, false);
    assert.equal(h.commits.length, 0);
  }
});

test('unrelated text paste does not paste the last copied diagram', () => {
  const h = harness(), data = transfer(); h.event('copy', { dataTransfer: data });
  const ordinary = transfer(); ordinary.setData('text/plain', '普通文本');
  assert.equal(h.event('paste', { dataTransfer: ordinary }).prevented, false); assert.equal(h.commits.length, 0);
});

test('failed clipboard write preserves all original content on cut', async () => {
  const unavailable = { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); }, removeItem() { throw new Error('disabled'); } };
  const h = harness({ storage: unavailable, browserClipboard: { writeText: async () => { throw new Error('denied'); } } }), before = clone(h.c.doc);
  assert.equal(await h.c.cutSelection(), false); assert.deepEqual(h.c.doc, before); assert.equal(h.commits.length, 0); assert.match(h.notices.at(-1), /原图形已保留/);
});

test('cut failure or changed document during delayed system write never deletes current content', async () => {
  for (const change of ['content', 'document', 'account', 'readonly']) {
    const wait = deferred(), h = harness({ storage: null, browserClipboard: { writeText: () => wait.promise } });
    const pending = h.c.cutSelection();
    if (change === 'content') h.c.doc.nodes[0].label = '刚更新';
    if (change === 'document') h.c.doc = fixture();
    if (change === 'account') h.c.account = { ...h.c.account, subject: 'bob' };
    if (change === 'readonly') h.c.activeRoom = { id: 'room', role: 'viewer' };
    const before = clone(h.c.doc); wait.resolve();
    assert.equal(await pending, false); assert.deepEqual(h.c.doc, before); assert.equal(h.commits.length, 0);
  }
});

test('native cut removes only the copied nodes; an explicitly selected outside edge never adds a hidden node', async () => {
  const h = harness(), data = transfer(); h.select({ nodes: ['first'], edges: ['edge'] });
  assert.equal(h.event('cut', { dataTransfer: data }).prevented, true); await settle();
  assert.equal(h.c.doc.nodes.length, 1); assert.equal(h.c.doc.nodes[0].id, 'second'); assert.equal(h.c.doc.edges.length, 0);
  assert.equal(h.c.graphClipboard.readEvent(data).nodes.length, 1); assert.equal(h.commits.length, 1);
});

test('duplicate is synchronous and independent of system clipboard permissions or contents', () => {
  let reads = 0, writes = 0;
  const h = harness({ browserClipboard: { readText() { reads++; throw new Error('must not read'); }, writeText() { writes++; throw new Error('must not write'); } } });
  assert.equal(h.c.duplicateSelection(), true); assert.equal(h.c.doc.nodes.length, 4); assert.equal(h.commits.length, 1);
  assert.equal(reads, 0); assert.equal(writes, 0); assert.equal(h.c.doc.nodes[2].x, 130);
});

test('copy and paste transfer the complete mind branch across tabs while excluding its former parent and siblings',()=>{
  const a=useMind(harness()),b=harness({storage:a.storage}),data=transfer(),original=clone(a.c.doc);
  a.event('copy',{dataTransfer:data});const fragment=a.c.graphClipboard.readEvent(data);
  assert.deepEqual(fragment.nodes.map(n=>n.id),['branch','leaf']);assert.deepEqual(fragment.edges.map(e=>e.id),['branch-leaf']);
  b.c.doc={...createDiagram('blank-mind'),nodes:[],edges:[]};b.event('paste',{dataTransfer:data});
  assert.deepEqual(b.c.doc.nodes.map(n=>n.label),['branch','leaf']);assert.equal(b.c.doc.edges.length,1);assert.equal(buildOutlineIndex(b.c.doc).roots.length,1);assert.equal(buildOutlineIndex(b.c.doc).valid,true);
  assert.ok(b.c.doc.nodes.every(n=>!['branch','leaf'].includes(n.id)));assert.deepEqual(a.c.doc,original);assert.equal(b.commits.length,1);
});

test('duplicate and cut use the same complete mind-branch closure and preserve unrelated topics',async()=>{
  const duplicate=useMind(harness()),original=clone(duplicate.c.doc);assert.equal(duplicate.c.duplicateSelection(),true);
  assert.deepEqual(duplicate.c.doc.nodes.slice(0,4),original.nodes);assert.deepEqual(duplicate.c.doc.nodes.slice(4).map(n=>n.label),['branch','leaf']);assert.equal(duplicate.c.doc.edges.length,4);assert.equal(buildOutlineIndex(duplicate.c.doc).valid,true);assert.equal(duplicate.commits.length,1);
  const cut=useMind(harness()),data=transfer();assert.equal(await cut.c.cutSelection({dataTransfer:data}),true);
  assert.deepEqual(cut.c.doc.nodes.map(n=>n.id),['root','sibling']);assert.deepEqual(cut.c.doc.edges.map(e=>e.id),['root-sibling']);
  assert.deepEqual(cut.c.graphClipboard.readEvent(data).nodes.map(n=>n.id),['branch','leaf']);assert.deepEqual(cut.selection().nodes,['root']);assert.equal(cut.commits.length,1);
});

test('delayed branch cut preserves collaborator edits and newly attached descendants instead of deleting uncopied content',async()=>{
  for(const change of ['label','child','relation','edge-label']){
    const wait=deferred(),h=useMind(harness({storage:null,browserClipboard:{writeText:()=>wait.promise}}));h.c.activeRoom={id:'room',role:'editor'};
    const pending=h.c.cutSelection();
    if(change==='label')h.c.doc.nodes.find(n=>n.id==='leaf').label='同伴更新的子主题';
    if(change==='child'){h.c.doc.nodes.push(createNode('round',600,100,{id:'new-child'}));h.c.doc.edges.push(createEdge('leaf','new-child'));}
    if(change==='relation')h.c.doc.edges.find(e=>e.id==='branch-leaf').source='sibling';
    if(change==='edge-label')h.c.doc.edges.find(e=>e.id==='branch-leaf').label='同伴更新的关系';
    const latest=clone(h.c.doc);wait.resolve();assert.equal(await pending,false);assert.deepEqual(h.c.doc,latest);assert.equal(h.commits.length,0);assert.match(h.notices.at(-1),/画布已变化.*已保留/);
  }
});

test('delayed cut deletes its copied branch even if selection moves, while a failed save preserves the original branch',async()=>{
  const wait=deferred(),h=useMind(harness({storage:null,browserClipboard:{writeText:()=>wait.promise}}));
  const pending=h.c.cutSelection();h.select({nodes:['sibling'],edges:[]});wait.resolve();assert.equal(await pending,true);assert.deepEqual(h.c.doc.nodes.map(n=>n.id),['root','sibling']);
  const failed=useMind(harness()),original=failed.c.doc,selection=failed.selection();failed.c.persist=()=>false;
  assert.equal(await failed.c.cutSelection({dataTransfer:transfer()}),false);assert.equal(failed.c.doc,original);assert.deepEqual(failed.selection(),selection);assert.equal(failed.commits.length,0);assert.ok(!failed.notices.some(text=>text.includes('已剪切')));
});

test('an inline draft started during delayed cut is committed before checking whether the copied snapshot is still current',async()=>{
  const wait=deferred(),h=useMind(harness({storage:null,browserClipboard:{writeText:()=>wait.promise}}));
  const pending=h.c.cutSelection();h.c.enhancedUI.suspend=()=>{h.c.doc.nodes.find(n=>n.id==='leaf').label='等待剪贴板时输入的新文字';};
  wait.resolve();assert.equal(await pending,false);assert.equal(h.c.doc.nodes.length,4);assert.equal(h.c.doc.nodes.find(n=>n.id==='leaf').label,'等待剪贴板时输入的新文字');assert.match(h.notices.at(-1),/画布已变化.*已保留/);
});

test('invalid mind graphs refuse branch copy, cut and duplicate without mutating the graph or clipboard',async()=>{
  let writes=0;const h=useMind(harness({storage:null,browserClipboard:{writeText(){writes++;return Promise.resolve();}}}));h.c.doc.edges.push(createEdge('sibling','leaf'));
  const original=clone(h.c.doc);assert.equal(h.c.copySelection(),false);assert.equal(h.c.duplicateSelection(),false);assert.equal(await h.c.cutSelection(),false);
  assert.deepEqual(h.c.doc,original);assert.equal(writes,0);assert.equal(h.commits.length,0);assert.match(h.notices.at(-1),/多个上级/);
});

test('repeated native paste offsets each copy and resets on a different target document', () => {
  const h = harness(), data = transfer(); h.event('copy', { dataTransfer: data });
  h.event('paste', { dataTransfer: data }); h.event('paste', { dataTransfer: data });
  assert.equal(h.c.doc.nodes[2].x, 130); assert.equal(h.c.doc.nodes[4].x, 160);
  h.c.doc = fixture(); h.event('paste', { dataTransfer: data }); assert.equal(h.c.doc.nodes[2].x, 130);
});

test('logout cleanup uses the identity captured when the request started', async () => {
  const accountSource = readFileSync(new URL('../dist/account-ui.js', import.meta.url), 'utf8'), wait = deferred(), cleared = [];
  let account = { subject: 'alice', authProvider: 'local' };
  const c = vm.createContext({ busy: '', generation: 1, account: () => account, accountLink: value => value,
    pending: () => false, onBeforeSignOut: () => true, owns: () => true,
    run: async (_action, handler) => handler(), api: () => wait.promise, onSignedOut: subject => cleared.push(subject),
    window: { top: { location: { replace() {} } } }, render() {},
  });
  vm.runInContext(section('  async function navigate(', '  async function signIn(', accountSource), c);
  const pending = c.navigate({ preventDefault() {} }, { href: '/auth?mode=logout', dataset: { accountNavigation: 'signout' } });
  await settle(); account = { subject: 'bob', authProvider: 'local' }; wait.resolve({ ok: true }); await pending;
  assert.deepEqual(cleared, ['alice']);
});
