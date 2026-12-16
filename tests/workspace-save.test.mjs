import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRestoreLog, planBackupRestore } from '../dist/backup-selection.js';
import { DiagramCanvas } from '../dist/canvas.js';
import { createDiagram, createNode, createEdge, clone, uid, validateDiagram } from '../dist/model.js';
import { EDGE_ROUTES, EDGE_STYLES, EDGE_ARROWS, edgePreset, connectionPreview } from '../dist/elements-ui.js';
import { instantiateTemplate, createTemplateStore } from '../dist/template-store.js';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import * as Y from '../dist/vendor-yjs.js';
import { createCollabDocument, encodeBase64 } from '../dist/collab-model.js';
import { createCollabClient } from '../dist/collab-client.js';
import { validateWorkspace } from '../dist/workspace-schema.js';
import { applyOutlineOperation } from '../dist/outline-model.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleCollabRequest } from '../worker/collab-api.js';
import { hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';

const app = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const enhancements = fs.readFileSync(new URL('../dist/enhancements.js', import.meta.url), 'utf8');
function section(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing application boundary: ${from}`);
  return source.slice(start, end);
}

// Run the real persistence/history, keyboard, editor and canvas cancellation
// code, replacing only browser surfaces. No copy of the save implementation.
function harness(initialDoc) {
  const doc = initialDoc ? clone(initialDoc) : createDiagram('blank');
  if (!initialDoc) doc.nodes.push(createNode('rect', 10, 20, { label: '原始文字' }));
  const stored = new Map(), notices = [], listeners = [], uiEvents = [];
  const modal = { open: false }, status = { classList: { add() {}, remove() {}, toggle() {} } };
  const document = {
    activeElement: null, body: { classList: { remove() {} } },
    querySelector: () => null,
    addEventListener(type, handler, capture) { listeners.push({ type, handler, capture: !!capture }); },
  };
  const canvas = Object.create(DiagramCanvas.prototype);
  Object.assign(canvas, {
    doc, action: null, hover: null, hoverTimer: null, hoverFrame: null,
    guides: [], pendingConnection: null, lastClick: null, formatPainter: null,
    selectedNodes: new Set([doc.nodes[0].id]), selectedEdges: new Set(),
    svg: { releasePointerCapture() {}, focus() {} }, render() {}, fit() { uiEvents.push('fit'); }, callbacks: {},
  });
  const context = vm.createContext({
    homeVisible:false, enterEditor() {}, refreshDashboard:async()=>true,
    doc, activeRoom:null, canEdit:()=>true, documents: [doc], histories: new Map(), canvas, document, editor: null,
    KEY: 'flowline.workspace.v1', storageBlocked: false, workspaceMode:'local',workspaceLocked:false,cloudLocalError:null,accountUI:null,
    $: selector => selector === '#modal' ? modal : status,
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    validateDiagram, validateWorkspace, createDiagram, clone, instantiateTemplate, icon: () => '', toast: message => notices.push(message),
    updateChrome() {}, renderInspector() {}, closeMenus() {}, renderCloudSaveStatus() {},
    closeModal() { modal.open = false; uiEvents.push('close'); },
    setLibrary(kind) { uiEvents.push(`library:${kind}`); },
    setTool(tool) { canvas.setTool(tool); }, openEdit(item) { uiEvents.push(`edit:${item.id}`); },
    getDoc: () => context.doc,
    workspaceSnapshot: () => ({version:1,currentId:context.doc.id,documents:context.documents,templates:[]}),
  });
  vm.runInContext(section(app, 'function history()', 'function toast('), context);
  vm.runInContext(section(app, 'function persist()', 'const canvas ='), context);
  vm.runInContext(section(app, 'function addDocument(', 'function setTool('), context);
  vm.runInContext("let field=null, editing=false; const onEditingChange=()=>{};" +
    section(enhancements, '  function hasPendingText()', '  // Property fields'), context);
  vm.runInContext(section(enhancements, '  function finishEdit(', "  document.addEventListener('pointerdown'"), context);
  context.enhancedUI = { suspend: () => context.suspend() };
  vm.runInContext(section(app, "document.addEventListener('keydown',e=>{", "window.addEventListener('storage'"), context);
  context.history(); context.persist();
  const readWorkspace = () => JSON.parse(stored.get(context.KEY));
  const read = () => { const workspace = readWorkspace(); return workspace.documents.find(item => item.id === workspace.currentId); };
  function reload() {
    const fresh = vm.createContext({ KEY: context.KEY, localStorage: context.localStorage, createDiagram, validateDiagram });
    // Legacy browser persistence is now read only through the explicit import path.
    vm.runInContext(section(app, 'function readLocalWorkspace(', 'function accountForNavigation('), fresh);
    return clone(vm.runInContext("(() => { const workspace = readLocalWorkspace({includeTemplates:false}); return {...workspace,doc:workspace.documents.find(item=>item.id===workspace.currentId)||workspace.documents[0],storageBlocked:false,loadNotice:''}; })()", fresh));
  }
  function save({ metaKey = true, ctrlKey = false, isComposing = false } = {}) {
    const event = {
      key: 's', metaKey, ctrlKey, isComposing,
      target: document.activeElement || { closest: () => null },
      prevented: false, stopped: false,
      preventDefault() { this.prevented = true; },
      stopPropagation() { this.stopped = true; },
    };
    // Capturing listeners must run even when the editor stops bubbling.
    for (const listener of listeners.filter(item => item.capture)) listener.handler(event);
    if (!event.stopped && !document.activeElement?.stopsBubbling) {
      for (const listener of listeners.filter(item => !item.capture)) listener.handler(event);
    }
    return event;
  }
  function edit(value) {
    const node = context.doc.nodes[0];
    const input = { value, matches: () => false, closest: () => ({}), stopsBubbling: true };
    document.activeElement = input;
    context.editor = { docId: context.doc.id, type: 'node', id: node.id, original: node.label, input, element: { remove() { document.activeElement = null; } } };
  }
  return { context, canvas, stored, notices, document, modal, uiEvents, read, readWorkspace, reload, save, edit };
}

for (const gesture of ['drag', 'resize']) {
  test(`save cancels an unfinished ${gesture}, keeps redo, and reload never restores the preview`, () => {
    const h = harness(), c = h.context;
    c.doc.nodes[0].label = '已提交修改'; c.commit(); c.restore('undo');
    const before = h.read(), node = c.doc.nodes[0];
    if (gesture === 'drag') {
      h.canvas.action = { type: 'drag', pointerId: 1, moved: true, origins: [{ id: node.id, x: node.x, y: node.y }] };
      node.x += 250; node.y += 100;
    } else {
      h.canvas.action = { type: 'resize', pointerId: 1, moved: true, handle: 'nw', origins: [{ id: node.id, x: node.x, y: node.y, w: node.w, h: node.h }], edgeOrigins: [], contained: [] };
      node.x -= 250; node.y -= 100; node.w += 250; node.h += 100;
    }
    assert.equal(h.save().prevented, true);
    h.canvas.cancelAction(); // Escape or pointer-cancel after the save.
    assert.deepEqual(h.read(), before);
    assert.deepEqual(JSON.parse(JSON.stringify(c.doc)), before);
    assert.equal(c.history().undo.length, 0);
    assert.equal(c.history().redo.length, 1);
    c.restore('redo');
    assert.equal(h.read().nodes[0].label, '已提交修改');
    assert.equal(h.read().nodes[0].x, before.nodes[0].x);
    assert.equal(h.read().nodes[0].w, before.nodes[0].w);
  });
}

test('Ctrl+S reaches the inline editor and persists one undoable text edit', () => {
  const h = harness(), c = h.context;
  h.edit('保存的编辑文字');
  const event = h.save({ metaKey: false, ctrlKey: true });
  assert.equal(event.prevented, true);
  assert.equal(c.editor, null);
  assert.equal(h.read().nodes[0].label, '保存的编辑文字');
  assert.equal(c.history().undo.length, 1);
  h.save(); assert.equal(c.history().undo.length, 1);
  c.restore('undo'); assert.equal(h.read().nodes[0].label, '原始文字');
  c.restore('redo'); assert.equal(h.read().nodes[0].label, '保存的编辑文字');
});

test('save flushes a pending sidebar field through blur before taking its history snapshot', () => {
  const h = harness(), c = h.context;
  h.document.activeElement = {
    closest: () => ({}), matches: () => true,
    blur() { c.doc.name = '尚未失焦的文件名'; c.commit(); h.document.activeElement = null; },
  };
  h.save();
  assert.equal(h.read().name, '尚未失焦的文件名');
  assert.equal(c.history().undo.length, 1);
  c.restore('undo'); assert.notEqual(h.read().name, '尚未失焦的文件名');
});

test('composition and an open modal do not commit pending editor content', () => {
  const h = harness(); h.edit('尚未完成的输入');
  assert.equal(h.save({ isComposing: true }).prevented, false);
  h.modal.open = true;
  assert.equal(h.save().prevented, false);
  assert.equal(h.read().nodes[0].label, '原始文字');
  assert.ok(h.context.editor);
});

test('failed persistence does not report success and the committed edit remains undoable', () => {
  const h = harness(), c = h.context;
  c.localStorage.setItem = () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); };
  h.edit('当前会话的修改'); h.save();
  assert.equal(c.doc.nodes[0].label, '当前会话的修改');
  assert.equal(h.read().nodes[0].label, '原始文字');
  assert.equal(c.history().undo.length, 1);
  assert.ok(h.notices.some(message => message.includes('存储空间不足')));
  assert.ok(!h.notices.includes('已保存到此浏览器'));
  c.restore('undo'); assert.equal(c.doc.nodes[0].label, '原始文字');
});

function batchProposal(source) {
  const proposal = clone(source);
  proposal.nodes[0].label = '核对提交材料';
  proposal.nodes[1].label = '填写明确的验收标准';
  const removed = proposal.nodes.pop();
  proposal.edges = proposal.edges.filter(edge => edge.source !== removed.id && edge.target !== removed.id);
  const added = createNode('diamond', 1100, 220, { label: '是否符合标准？' });
  proposal.nodes.push(added);
  proposal.edges.push(createEdge(proposal.nodes[1].id, added.id, { label: '完成后检查' }));
  return proposal;
}

test('a multi-node AI batch is persisted atomically and undone/redone as one history entry', () => {
  const h = harness(createDiagram('flow')), c = h.context, source = clone(c.doc);
  const proposal = batchProposal(source), untouchedProposal = clone(proposal);
  h.modal.open = true;
  assert.equal(c.applyAiDiagram(proposal, source), true);
  const applied = clone(c.doc);
  assert.deepEqual(proposal, untouchedProposal); assert.equal(applied.id, source.id); assert.equal(applied.name, source.name);
  assert.deepEqual(applied.nodes, proposal.nodes); assert.deepEqual(applied.edges, proposal.edges);
  assert.equal(c.history().undo.length, 1); assert.equal(c.history().redo.length, 0);
  assert.deepEqual(h.read(), applied); assert.strictEqual(h.canvas.doc, c.doc);
  assert.equal(h.modal.open, false);
  const refreshed = h.reload();
  assert.deepEqual(refreshed.doc, applied); assert.equal(refreshed.storageBlocked, false); assert.equal(refreshed.documents.length, 1);
  c.restore('undo');
  assert.deepEqual(clone(c.doc), source); assert.deepEqual(h.read(), source);
  assert.equal(c.history().undo.length, 0); assert.equal(c.history().redo.length, 1);
  c.restore('redo');
  assert.deepEqual(clone(c.doc), applied); assert.deepEqual(h.reload().doc, applied);
  assert.equal(c.history().undo.length, 1); assert.equal(c.history().redo.length, 0);
});

test('editing after AI apply produces a separate undo step without flattening the AI batch', () => {
  const h = harness(createDiagram('flow')), c = h.context, source = clone(c.doc);
  assert.equal(c.applyAiDiagram(batchProposal(source), source), true);
  const applied = clone(c.doc);
  h.edit('应用后继续手动编辑'); h.save();
  const edited = clone(c.doc);
  assert.equal(c.history().undo.length, 2); assert.equal(h.read().nodes[0].label, '应用后继续手动编辑');
  c.restore('undo'); assert.deepEqual(clone(c.doc), applied);
  c.restore('undo'); assert.deepEqual(clone(c.doc), source);
  c.restore('redo'); assert.deepEqual(clone(c.doc), applied);
  c.restore('redo'); assert.deepEqual(clone(c.doc), edited); assert.deepEqual(h.reload().doc, edited);
});

test('AI apply rejects a changed snapshot without consuming history, dismissing preview or saving', () => {
  const h = harness(createDiagram('flow')), c = h.context, source = clone(c.doc), proposal = batchProposal(source);
  c.doc.nodes[0].label = '已在别处改动'; c.commit();
  const current = clone(c.doc), history = clone(c.history()), stored = h.stored.get(c.KEY);
  h.modal.open = true;
  assert.equal(c.applyAiDiagram(proposal, source), false);
  assert.deepEqual(clone(c.doc), current); assert.deepEqual(clone(c.history()), history);
  assert.equal(h.stored.get(c.KEY), stored); assert.equal(h.modal.open, true);
  assert.ok(h.notices.some(message => message.includes('原图已发生变化')));
});

test('AI persistence failure preserves the source, selection, redo and preview for a successful retry', () => {
  const h = harness(createDiagram('flow')), c = h.context;
  c.doc.nodes[0].label = '以后可重做的修改'; c.commit(); c.restore('undo');
  const source = clone(c.doc), originalObject = c.doc, history = clone(c.history()), selection = h.canvas.getSelection();
  const proposal = batchProposal(source), proposalBefore = clone(proposal), stored = h.stored.get(c.KEY);
  const setItem = c.localStorage.setItem;
  c.localStorage.setItem = () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); };
  h.modal.open = true;
  assert.equal(c.applyAiDiagram(proposal, source), false);
  assert.strictEqual(c.doc, originalObject); assert.strictEqual(c.documents[0], originalObject); assert.strictEqual(h.canvas.doc, originalObject);
  assert.deepEqual(clone(c.doc), source); assert.deepEqual(clone(c.history()), history); assert.deepEqual(h.canvas.getSelection(), selection);
  assert.deepEqual(proposal, proposalBefore); assert.equal(h.stored.get(c.KEY), stored); assert.equal(h.modal.open, true);
  assert.ok(h.notices.some(message => message.includes('存储空间不足')));
  assert.ok(!h.notices.some(message => message.includes('AI 修改已应用')));
  c.localStorage.setItem = setItem;
  assert.equal(c.applyAiDiagram(proposal, source), true);
  assert.equal(c.history().undo.length, 1); assert.equal(c.history().redo.length, 0); assert.equal(h.modal.open, false);
  assert.deepEqual(h.reload().doc, clone(c.doc));
  c.restore('undo'); assert.deepEqual(clone(c.doc), source);
});

test('blocked storage and a no-change AI result do not consume history or close the preview', () => {
  const h = harness(createDiagram('flow')), c = h.context, source = clone(c.doc), history = clone(c.history());
  h.modal.open = true;
  assert.equal(c.applyAiDiagram(clone(source), source), false);
  c.storageBlocked = true;
  assert.equal(c.applyAiDiagram(batchProposal(source), source), false);
  assert.deepEqual(clone(c.doc), source); assert.deepEqual(clone(c.history()), history);
  assert.equal(h.modal.open, true); assert.deepEqual(h.read(), source);
});

test('saving an AI preview as a new file rolls back on storage failure and can retry safely', () => {
  const h = harness(createDiagram('flow')), c = h.context, source = clone(c.doc), history = clone(c.history());
  const proposal = batchProposal(source), proposalBefore = clone(proposal), originalObject = c.doc;
  const stored = h.stored.get(c.KEY), setItem = c.localStorage.setItem;
  c.localStorage.setItem = () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); };
  h.modal.open = true;
  assert.equal(c.addDocument(proposal), false);
  assert.strictEqual(c.doc, originalObject); assert.strictEqual(h.canvas.doc, originalObject);
  assert.equal(c.documents.length, 1); assert.equal(c.histories.size, 1); assert.deepEqual(clone(c.history()), history);
  assert.equal(h.stored.get(c.KEY), stored); assert.equal(h.modal.open, true); assert.deepEqual(proposal, proposalBefore);
  assert.ok(!h.notices.some(message => message.startsWith('已创建')));
  c.localStorage.setItem = setItem;
  assert.equal(c.addDocument(proposal), true);
  assert.equal(c.documents.length, 2); assert.notEqual(c.doc.id, source.id); assert.notEqual(c.doc.name, source.name);
  assert.deepEqual(clone(c.documents[0]), source); assert.deepEqual(proposal, proposalBefore);
  assert.ok(c.doc.nodes.every(node => !source.nodes.some(previous => previous.id === node.id)));
  assert.equal(c.history().undo.length, 0); assert.equal(h.modal.open, false);
  const refreshed = h.reload(); assert.equal(refreshed.documents.length, 2); assert.deepEqual(refreshed.doc, clone(c.doc));
  assert.ok(h.notices.some(message => message.startsWith('已创建')));
});

// Exercise the same sidebar handlers through real workspace history/persistence.
function edgeWorkspace(){
  const diagram=createDiagram('blank');diagram.nodes.push(createNode('document',0,0),createNode('parallelogram',300,0));
  diagram.edges.push(createEdge(diagram.nodes[0].id,diagram.nodes[1].id,{label:'保留说明',sourceSide:'right',targetSide:'left'}));
  const h=harness(diagram),c=h.context;h.canvas.selectedNodes.clear();h.canvas.selectedEdges.add(c.doc.edges[0].id);
  Object.assign(c,{EDGE_ROUTES,EDGE_STYLES,EDGE_ARROWS,edgePreset,connectionPreview});
  vm.runInContext(section(app,'function applyEdgePreset(', 'function selectedNodes()'),c);
  return h;
}
test('sidebar line width and endpoint markers survive save/reload and undo independently',()=>{
  const h=edgeWorkspace(),c=h.context,original=h.read();
  c.updateEdgeProperty('lineWidth','4');c.updateEdgeProperty('style','dotted');c.updateEdgeProperty('startArrow','diamond');c.updateEdgeProperty('route','straight');
  const saved=h.reload().doc.edges[0];
  assert.equal(saved.lineWidth,4);assert.equal(saved.style,'dotted');assert.equal(saved.startArrow,'diamond');assert.equal(saved.route,'straight');
  c.restore('undo');assert.equal(h.read().edges[0].route,'orthogonal');assert.equal(h.read().edges[0].startArrow,'diamond');
  c.restore('undo');c.restore('undo');c.restore('undo');
  assert.deepEqual(h.read().edges,original.edges);
  const before=JSON.stringify(c.doc);c.updateEdgeProperty('lineWidth','100');c.updateEdgeProperty('route','unsafe');c.updateEdgeProperty('source','other');
  assert.equal(JSON.stringify(c.doc),before);
});
test('applying a preset is one undo step and reversing swaps endpoints without changing labels',()=>{
  const h=edgeWorkspace(),c=h.context,original=h.read();
  c.applyEdgePreset('both');
  assert.equal(h.read().edges[0].startArrow,'arrow');assert.equal(h.read().edges[0].endArrow,'arrow');assert.equal(h.read().edges[0].label,'保留说明');assert.equal(c.history().undo.length,1);
  c.reverseEdges();assert.equal(h.read().edges[0].source,original.edges[0].target);assert.equal(h.read().edges[0].sourceSide,original.edges[0].targetSide);
  c.restore('undo');assert.equal(h.read().edges[0].source,original.edges[0].source);
  c.restore('undo');assert.deepEqual(h.read().edges,original.edges);
});


test('cloud AI apply, editing and undo save the actual workspace without writing browser-local files', async () => {
  const h=harness(),c=h.context,localBefore=h.stored.get(c.KEY);
  let server={workspace:{version:1,currentId:c.doc.id,documents:clone(c.documents),templates:[]},revision:0};
  const writes=[];
  c.cloud=createCloudWorkspace({debounceMs:60000,fetchImpl:async(url,options)=>{
    assert.equal(options.headers['X-Flowline-Workspace-Owner'],'account-a');
    if(options.method==='PUT'){
      const body=JSON.parse(options.body);assert.equal(body.expectedRevision,server.revision);
      server={workspace:body.workspace,revision:server.revision+1};writes.push(clone(server));
    }
    return Response.json(server);
  }});
  await c.cloud.load({authenticated:true,allowed:true,role:'member',subject:'account-a'});
  c.workspaceMode='cloud';c.workspaceSnapshot=()=>({version:1,currentId:c.doc.id,documents:c.documents,templates:[]});
  const original=clone(c.doc),proposed=clone(original);proposed.nodes[0].label='AI修改';
  assert.equal(c.applyAiDiagram(proposed,original),true);await c.cloud.flush();
  assert.equal(server.workspace.documents[0].nodes[0].label,'AI修改');
  c.doc.nodes[0].label='继续编辑';c.commit();await c.cloud.flush();
  assert.equal(server.workspace.documents[0].nodes[0].label,'继续编辑');
  c.restore('undo');await c.cloud.flush();assert.equal(server.workspace.documents[0].nodes[0].label,'AI修改');
  c.restore('undo');await c.cloud.flush();assert.deepEqual(server.workspace.documents[0],original);
  assert.equal(h.stored.get(c.KEY),localBefore);assert.equal(writes.length,4);c.cloud.reset();
});

test('cloud network failure retains editable AI result and undo, reports unsaved, then retries', async () => {
  const h=harness(),c=h.context,statuses=[],localBefore=h.stored.get(c.KEY),original=clone(c.doc);
  let unavailable=true,server={workspace:{version:1,currentId:c.doc.id,documents:clone(c.documents),templates:[]},revision:0};
  c.cloud=createCloudWorkspace({debounceMs:60000,onStatus:state=>statuses.push(state),fetchImpl:async(url,options)=>{
    if(options.method==='PUT'){
      if(unavailable)throw new Error('offline');
      const body=JSON.parse(options.body);server={workspace:body.workspace,revision:server.revision+1};
    }
    return Response.json(server);
  }});
  await c.cloud.load({authenticated:true,allowed:true,role:'member',subject:'account-a'});
  c.workspaceMode='cloud';c.workspaceSnapshot=()=>({version:1,currentId:c.doc.id,documents:c.documents,templates:[]});
  const proposed=clone(original);proposed.nodes[0].label='离线仍可编辑';
  c.applyAiDiagram(proposed,original);await assert.rejects(c.cloud.flush(),error=>error.code==='network_error');
  assert.equal(c.doc.nodes[0].label,'离线仍可编辑');assert.equal(c.history().undo.length,1);
  assert.equal(c.cloud.hasPending(),true);assert.equal(statuses.at(-1),'error');
  c.restore('undo');unavailable=false;await c.cloud.retry();assert.deepEqual(server.workspace.documents[0],original);
  assert.equal(c.cloud.hasPending(),false);assert.equal(h.stored.get(c.KEY),localBefore);c.cloud.reset();
});

function workspaceBackupHarness() {
  const h = harness(), c = h.context, downloads = [], confirm = { disabled: false, isConnected: true };
  const select = c.$, links = [], storage = new Map();
  c.document.createElement = tagName => ({ tagName });
  Object.assign(c, {
    Blob, createTemplateStore, validateWorkspace, uid, planBackupRestore, dashboardData: {},
    restoreLog: createRestoreLog(() => ({
      getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
    })),
    mountBackupSelection(plan) {
      h.modal.open = true;
      // Existing whole-backup cases explicitly include identical content.
      for (const row of plan.rows) row.selected = true;
      confirm.disabled = false;
      return {button:confirm, busy(value) { confirm.disabled = value; }};
    },
    cloudTemplates: [], TEMPLATE_KEY: 'flowline.templates.v1', account: { subject: 'fixture-account' },
    download(blob, extension, name) { downloads.push({ blob, extension, name }); },
    showModal() { h.modal.open = true; }, modalHeader: () => '',
    $: selector => selector === '#confirm-backup-import' ? confirm :
      selector === '#toast' ? { append: link => links.push(link) } : select(selector),
  });
  vm.runInContext(section(app, 'function workspaceSnapshot()', 'const templateStorage='), c);
  vm.runInContext(section(app, 'function exportWorkspace()', 'function importLocalWorkspace()'), c);
  vm.runInContext(section(app, 'function dashboardScope()', 'function showRestoreResults()'), c);
  vm.runInContext(section(app, 'function importWorkspaceBackup(', 'function installAccountPanel()'), c);
  return { ...h, downloads, confirm, links };
}

test('whole local backup exports the latest memory and inline edit after quota failure, never stale disk', async () => {
  const h = workspaceBackupHarness(), c = h.context;
  const template = createTemplateStore(c.localStorage).save(c.doc, { name: '测试模板', description: '本地结构' });
  const diskBefore = h.stored.get(c.KEY);
  c.localStorage.setItem = () => { throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); };
  h.edit('磁盘未保存的最新内容');
  assert.equal(c.exportWorkspace(), true);
  assert.equal(h.downloads.length, 1);
  const backup = JSON.parse(await h.downloads[0].blob.text());
  assert.equal(backup.documents[0].nodes[0].label, '磁盘未保存的最新内容');
  assert.equal(backup.currentId, c.doc.id); assert.deepEqual(backup.templates, [template]);
  assert.equal(h.stored.get(c.KEY), diskBefore);
  assert.equal(h.read().nodes[0].label, '原始文字');
  assert.match(h.downloads[0].name, /本地.*备份/);
});

test('whole backup retains unsaved cloud edits without flushing them or changing local files', async t => {
  const h = workspaceBackupHarness(), c = h.context, localBefore = h.stored.get(c.KEY);
  const server = { workspace: { version: 1, currentId: c.doc.id, documents: clone(c.documents), templates: [] }, revision: 0 };
  const methods = [];
  c.cloud = createCloudWorkspace({ debounceMs: 60000, fetchImpl: async (url, options) => { methods.push(options.method); return Response.json(server); } });
  t.after(() => c.cloud.reset());
  await c.cloud.load({ authenticated: true, allowed: true, role: 'member', subject: 'fixture-account' });
  c.workspaceMode = 'cloud'; c.doc.nodes[0].label = '等待云端保存的修改'; c.commit();
  assert.equal(c.cloud.hasPending(), true);
  assert.equal(c.exportWorkspace(), true);
  const backup = JSON.parse(await h.downloads[0].blob.text());
  assert.equal(backup.documents[0].nodes[0].label, '等待云端保存的修改');
  assert.equal(server.workspace.documents[0].nodes[0].label, '原始文字');
  assert.deepEqual(methods, ['GET']); assert.equal(c.cloud.hasPending(), true);
  assert.equal(h.stored.get(c.KEY), localBefore); assert.match(h.downloads[0].name, /云端.*备份/);
});

test('a damaged template library does not prevent current-file backup and is exported separately without mutation', async () => {
  const h = workspaceBackupHarness(), c = h.context, raw = '{"invalid template data"';
  h.stored.set(c.TEMPLATE_KEY, raw); c.doc.nodes[0].label = '需要保留的文件';
  assert.equal(c.exportWorkspace(), true);
  assert.equal(h.downloads.length, 2);
  const recovery = h.downloads.find(item => item.name.includes('原始模板'));
  const workspace = h.downloads.find(item => item.name.includes('空间备份'));
  assert.equal(await recovery.blob.text(), raw);
  const backup = JSON.parse(await workspace.blob.text());
  assert.equal(backup.documents[0].nodes[0].label, '需要保留的文件'); assert.deepEqual(backup.templates, []);
  assert.equal(h.stored.get(c.TEMPLATE_KEY), raw);
  assert.ok(h.notices.some(message => message.includes('模板库无法读取') && message.includes('另行导出')));
});

test('restoring a near-limit workspace document preserves compact element IDs and all connections', async () => {
  const h = workspaceBackupHarness(), c = h.context, incoming = createDiagram('blank');
  incoming.nodes = Array.from({ length: 400 }, (_, i) =>
    createNode('rect', 0, i * 70, { id: 'n' + i, label: '汉'.repeat(1590) }));
  incoming.edges = incoming.nodes.slice(1).map((target, i) => createEdge('n' + i, target.id, { id: 'e' + i }));
  const backup = validateWorkspace({ version: 1, currentId: incoming.id, documents: [incoming], templates: [] });
  c.importWorkspaceBackup(backup);
  await h.confirm.onclick();
  const saved = h.readWorkspace(), copy = saved.documents[1];
  assert.equal(saved.currentId, c.doc.id);
  assert.notEqual(copy.id, incoming.id);
  assert.deepEqual(copy.nodes, backup.documents[0].nodes);
  assert.deepEqual(copy.edges, backup.documents[0].edges);
});

test('repeated backup restores keep same-name files, groups and template snapshots independent', async () => {
  const h = workspaceBackupHarness(), c = h.context, templates = createTemplateStore(c.localStorage);
  c.doc.nodes = [createNode('container', 0, 0, { id: 'p' }),
    ...['a', 'b'].map((id, i) => createNode('rect', 10, 40 + i * 80, { id, parentId: 'p', groupId: 'g' }))];
  c.doc.edges = [createEdge('a', 'b', { id: 'line' })];
  const template = templates.save(c.doc, { name: '原始模板' });
  c.exportWorkspace();
  const backup = JSON.parse(await h.downloads[0].blob.text());
  for (let i = 0; i < 2; i++) {
    c.importWorkspaceBackup(backup);
    await h.confirm.onclick();
  }
  const saved = h.readWorkspace(), entries = templates.list();
  assert.equal(saved.documents.length, 3);
  assert.equal(new Set(saved.documents.map(d => d.id)).size, 3);
  assert.equal(entries.length, 3);
  assert.equal(new Set(entries.map(t => t.id)).size, 3);
  const latest = c.currentRestoration();
  assert.equal(latest.documents.length, 1); assert.equal(latest.documents[0].id, saved.documents.at(-1).id);
  assert.equal(latest.templates.length, 1); assert.equal(latest.templates[0].id, entries.at(-1).id);
  assert.deepEqual(h.links.map(link => link.textContent), ['查看清单', '查看清单']);
  for (const copy of saved.documents) {
    assert.equal(copy.name, c.doc.name);
    assert.deepEqual(copy.nodes, template.diagram.nodes);
    assert.deepEqual(copy.edges, template.diagram.edges);
  }
  c.documents[1].nodes[1].label = '仅更改第一份副本';
  assert.deepEqual(c.doc.nodes, template.diagram.nodes);
  assert.deepEqual(c.documents[2].nodes, template.diagram.nodes);
  assert.deepEqual(backup.documents[0].nodes, template.diagram.nodes);
  for (const entry of entries) assert.deepEqual(entry.diagram, template.diagram);
});

for (const outcome of ['confirmed', 'rejected', 'offline', 'conflict', 'prior-draft', 'new-edit', 'typing', 'changed-title', 'changed-account']) {
  test('cloud backup restore only rolls back an isolated, rejected save: ' + outcome, async t => {
    const h = workspaceBackupHarness(), c = h.context, before = c.documents, templates = c.cloudTemplates;
    const base = validateWorkspace(c.workspaceSnapshot());
    const template = createTemplateStore(c.localStorage).save(c.doc, { name: '导入模板' });
    const backup = { ...base, templates: [template] };
    c.workspaceMode = 'cloud'; c.outlineUI = null;
    c.cloud = createCloudWorkspace({ debounceMs: 60000, retryDelays: [], fetchImpl: async (url, options) => {
      if (options.method === 'GET') return Response.json({ workspace: base, revision: 1 });
      if (outcome === 'confirmed') return Response.json({ workspace: JSON.parse(options.body).workspace, revision: 2 });
      if (outcome === 'offline') throw new Error('dropped response');
      if (outcome === 'conflict') return Response.json({ error: { code: 'revision_conflict' } }, { status: 409 });
      if (outcome === 'new-edit') { c.doc.name = '已排队的编辑'; c.cloud.enqueueDocument(c.doc); }
      if (outcome === 'typing') c.enhancedUI.hasPendingText = () => true;
      if (outcome === 'changed-title') c.doc.name = '尚未排队的编辑';
      if (outcome === 'changed-account') c.account.subject = 'another-account';
      return Response.json({ error: { code: 'workspace_too_large', message: '服务器拒绝了导入' } }, { status: 413 });
    } });
    t.after(() => c.cloud.reset());
    await c.cloud.load({ authenticated: true, allowed: true, role: 'member', subject: c.account.subject });
    if (outcome === 'prior-draft') { c.doc.name = '导入前的草稿'; c.cloud.enqueueDocument(c.doc); }
    c.importWorkspaceBackup(backup);
    await h.confirm.onclick();
    assert.equal(h.notices.includes('备份已恢复为独立副本'), outcome === 'confirmed');
    assert.equal(h.links.length, outcome === 'confirmed' ? 1 : 0);
    const restored = c.currentRestoration();
    if (outcome === 'confirmed') {
      assert.equal(restored.documents[0], c.documents[1]);
      assert.equal(restored.templates[0], c.cloudTemplates[0]);
    } else assert.equal(restored, null);
    assert.equal(c.restoreLog.pending('cloud:fixture-account'), !['confirmed', 'rejected'].includes(outcome));
    assert.equal(c.cloud.hasPending(), !['confirmed', 'rejected'].includes(outcome));
    if (outcome === 'rejected') {
      assert.equal(c.documents, before); assert.equal(c.cloudTemplates, templates);
      assert.deepEqual(c.cloud.getSnapshot(), base); assert.equal(c.cloud.getError(), null);
      assert.ok(h.notices.includes('服务器拒绝了导入'));
    } else {
      assert.equal(c.documents.length, 2); assert.equal(c.cloudTemplates.length, 1);
      assert.equal(c.cloud.getSnapshot().documents.length, 2);
      if (outcome === 'prior-draft') assert.equal(c.cloud.getSnapshot().documents[0].name, '导入前的草稿');
      if (outcome === 'new-edit') assert.equal(c.cloud.getSnapshot().documents[0].name, '已排队的编辑');
      if (outcome === 'changed-title') assert.equal(c.doc.name, '尚未排队的编辑');
    }
  });
}

for (const changedKey of ['workspace', 'templates', 'blocked']) {
  test(`backup import refuses ${changedKey} changes from another window after the confirmation preview`, async () => {
    const h = workspaceBackupHarness(), c = h.context, beforeDoc = clone(c.doc);
    const incoming = createDiagram('blank'); incoming.nodes.push(createNode('note', 40, 40, { label: '待导入文件' }));
    c.importWorkspaceBackup({ version: 1, currentId: incoming.id, documents: [incoming], templates: [] });
    if (changedKey === 'workspace') {
      const updated = h.readWorkspace(); updated.documents[0].nodes[0].label = '另一窗口刚保存的内容';
      h.stored.set(c.KEY, JSON.stringify(updated));
    } else if (changedKey === 'templates') {
      createTemplateStore(c.localStorage).save(c.doc, { name: '另一窗口的新模板' });
    } else c.storageBlocked = true;
    const currentDisk = new Map(h.stored);
    await h.confirm.onclick();
    assert.deepEqual(h.stored, currentDisk, 'both local keys retain their newest values');
    assert.deepEqual(clone(c.doc), beforeDoc); assert.equal(c.documents.length, 1);
    assert.ok(h.notices.some(message => message.includes('其他窗口已更新')));
    assert.equal(h.modal.open, true); assert.equal(h.confirm.disabled, false);
  });
}


test('AI batch and subsequent edit in a collaboration room use local CRDT undo without saving into private files',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(createDiagram('flow')),c=h.context,privateBefore=clone(c.documents),disk=h.stored.get(c.KEY);
  const room=createDiagram('flow'), shared=createCollabDocument(room);c.activeRoom={id:room.id,role:'editor'};c.roomRecovery=null;c.collabUI={update(){}};
  c.collab=createCollabClient({getAccount:()=>({authenticated:true,allowed:true,subject:'owner'}),pollMs:1000000,
    fetchImpl:async(url,init)=>{
      const body=init.body?JSON.parse(init.body):null;if(body?.update)Y.applyUpdate(shared,Uint8Array.from(atob(body.update),char=>char.charCodeAt(0)));
      return Response.json({room:{id:room.id,name:room.name,role:'editor'},state:encodeBase64(Y.encodeStateAsUpdate(shared)),revision:1,peers:[],update:encodeBase64(Y.encodeStateAsUpdate(shared))});
    },
    onDocument(next){c.doc=next;c.roomBaseline=clone(next);h.canvas.setDocument(next);}});
  t.after(()=>{c.collab.reset();shared.destroy();});
  vm.runInContext(section(app,'function commitRoom()', 'function resetRoom()'),c);
  await c.collab.load(room.id);const original=clone(c.doc);
  assert.equal(await c.applyAiDiagram(batchProposal(original),original),true);const applied=clone(c.doc);
  c.doc.nodes[0].label='协作AI后继续编辑';c.commit();assert.equal(c.doc.nodes[0].label,'协作AI后继续编辑');
  await c.restore('undo');assert.deepEqual(clone(c.doc),applied);
  await c.restore('undo');assert.deepEqual(clone(c.doc),original);
  await c.restore('redo');assert.deepEqual(clone(c.doc),applied);
  assert.deepEqual(clone(c.documents),privateBefore);assert.equal(h.stored.get(c.KEY),disk);assert.equal(c.collab.hasPending(),false);
});


test('outline and version restoration use one undoable normal save without replacing IDs or unrelated documents', async () => {
  const h = harness(), c = h.context, before = clone(c.doc);
  const unrelated = createDiagram('blank'); c.documents.push(unrelated); c.persist();
  const next = clone(before); next.nodes[0].label = '从大纲修改'; next.nodes.push(createNode('round', 300, 10, {label:'子主题'}));
  next.edges.push(createEdge(next.nodes[0].id, next.nodes[1].id));
  assert.equal(await c.applyDocumentChange(next,before),true);
  assert.equal(h.read().nodes.length,2); assert.equal(h.read().id,before.id);
  assert.equal(c.history().undo.length,1); assert.deepEqual(clone(c.documents[1]),unrelated);
  await c.restore('undo'); assert.deepEqual(h.read(),before);
  await c.restore('redo'); assert.equal(h.read().nodes[0].label,'从大纲修改');
});

test('outline/history previews cannot overwrite later edits and rejected oversized applications leave original intact', async () => {
  const h = harness(), c = h.context, original = clone(c.doc), next=clone(original);
  next.nodes[0].label='旧预览'; c.doc.nodes[0].label='新的画布修改'; c.commit();
  await assert.rejects(c.applyDocumentChange(next,original),/文件已变化/);
  const before=clone(c.doc), undo=c.history().undo.length;
  const huge=clone(before); huge.nodes=Array.from({length:400},(_,i)=>createNode('rect',i,i,{label:'文'.repeat(2000)}));
  await assert.rejects(c.applyDocumentChange(huge,before),/2 MiB/);
  assert.deepEqual(h.read(),before); assert.equal(c.history().undo.length,undo);
});

test('manual save waits for an outline draft and refuses account changes during its async commit', async () => {
  const h=harness(),c=h.context; c.account={subject:'alice'};
  let release; c.outlineUI={hasPending:()=>true,flush:()=>new Promise(resolve=>{release=resolve;})};
  const work=c.saveWorkspace(); c.account={subject:'bob'}; release(true);
  assert.equal(await work,false); assert.equal(c.history().undo.length,0);
});

/** Exercise the real app handler, two Yjs clients and production collaboration
 * API/SQL together. Only HTTP transport and browser surfaces are substituted. */
async function outlineCollaborationFixture(t, controllerUser = 'alice') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const db = sqliteD1(), clients = [], subjects = {}, origin = 'https://flowline.invalid', basePath = '/api/collab/rooms';
  const time = 20000 * 86400000 + 120000, requests = [], hooks = { beforeSnapshotWrite: null };
  const env = { DB: db, FLOWLINE_OWNER_EMAIL_HASH: await hashOwnerEmail('fixture-owner@example.invalid') };
  t.after(() => { clients.forEach(client => client.reset()); db.close(); });
  for (const user of ['alice', 'bob']) {
    subjects[user] = await hashAccountSubject(user);
    db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(subjects[user], user, `${user}@example.invalid`, 'member', '', time, time, 'fixture');
  }
  async function api(user, url, options = {}) {
    const headers = new Headers(options.headers);
    for (const [key, value] of Object.entries({ Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'oai-authenticated-user-id': user, 'oai-authenticated-user-email': `${user}@example.invalid`, 'X-Flowline-Workspace-Owner': subjects[user] })) headers.set(key, value);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    const payload = options.body ? JSON.parse(options.body) : null;
    const guarded = payload?.snapshotRevision !== undefined;
    const storage = guarded ? { prepare: sql => db.prepare(sql), async batch(statements) {
      if (hooks.beforeSnapshotWrite && statements.some(statement => statement.sql.startsWith('UPDATE flowline_collab_rooms AS r SET state='))) {
        const race = hooks.beforeSnapshotWrite; hooks.beforeSnapshotWrite = null; await race();
      }
      return db.batch(statements);
    } } : db;
    const response = await handleCollabRequest(new Request(origin + url, { ...options, headers }), { ...env, DB: storage }, { now: () => time });
    if (guarded) requests.push({ user, revision: payload.snapshotRevision, status: response.status });
    return response;
  }
  async function json(user, url, method = 'GET', body) {
    const response = await api(user, url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json(); assert.ok(response.ok, `${response.status}: ${JSON.stringify(value)}`); return value;
  }
  const room = createDiagram('blank'); room.kind = 'mind';
  room.nodes = [createNode('round', 0, 0, { id: 'root-topic', label: '作品大纲' }), createNode('round', 320, 0, { id: 'peer-topic', label: '同伴主题' })];
  room.edges = [createEdge('root-topic', 'peer-topic', { id: 'original-branch', route: 'curve' })];
  const { room: created } = await json('alice', basePath, 'POST', { diagram: room }), id = created.id;
  await json('alice', `${basePath}/${id}/members`, 'PUT', { email: 'bob@example.invalid', role: 'editor' });
  function client(user, options = {}) {
    const value = createCollabClient({ ...options, pollMs: 1000000, getAccount: () => ({ authenticated: true, allowed: true, subject: subjects[user] }), fetchImpl: (url, init) => api(user, url, init) });
    clients.push(value); return value;
  }
  const h = harness(createDiagram('flow')), c = h.context;
  c.activeRoom = { id, role: controllerUser === 'alice' ? 'owner' : 'editor' }; c.roomRecovery = null; c.collabUI = { update() {} };
  c.collab = client(controllerUser, { onDocument(next) { c.doc = next; c.roomBaseline = clone(next); h.canvas.setDocument(next); } });
  c.canEdit = () => ['owner', 'editor'].includes(c.collab.getRoom()?.role) && !c.collab.isSnapshotBusy() && !c.collab.isHistoryBusy();
  vm.runInContext(section(app, 'function commitRoom()', 'function resetRoom()'), c);
  await c.collab.load(id);
  const peer = client(controllerUser === 'alice' ? 'bob' : 'alice'); await peer.load(id);
  return { h, c, peer, client, hooks, requests, id, json, basePath, privateBefore: clone(c.documents), diskBefore: h.stored.get(c.KEY) };
}

test('outline app changes use acknowledged snapshot CAS and own-user undo preserves a peer edit', async t => {
  const s = await outlineCollaborationFixture(t), { c, peer } = s, original = clone(c.doc);
  const proposal = applyOutlineOperation(original, { type: 'add-child', id: 'root-topic' });
  assert.equal(await c.applyDocumentChange(proposal.document, original), true);
  await peer.retry();
  assert.deepEqual(s.requests.map(request => request.status), [200]); assert.ok(Number.isSafeInteger(s.requests[0].revision));
  assert.equal(peer.getDoc().nodes.some(node => node.id === proposal.focusId), true);
  const peerBase = peer.getDoc(), peerNext = clone(peerBase); peerNext.nodes.find(node => node.id === 'peer-topic').label = '同伴刚补充的剧情';
  peer.commit(peerBase, peerNext); await peer.flush(); await c.collab.retry();
  await c.restore('undo'); await c.collab.flush(); await peer.retry();
  assert.equal(c.doc.nodes.length, original.nodes.length); assert.equal(c.doc.nodes.some(node => node.id === proposal.focusId), false);
  assert.equal(peer.getDoc().nodes.find(node => node.id === 'peer-topic').label, '同伴刚补充的剧情');
  await c.restore('redo'); await c.collab.flush(); await peer.retry();
  assert.equal(peer.getDoc().nodes.some(node => node.id === proposal.focusId), true);
  assert.equal(peer.getDoc().nodes.find(node => node.id === 'peer-topic').label, '同伴刚补充的剧情');
  const continued = clone(c.doc), renamed = applyOutlineOperation(continued, { type: 'rename', id: proposal.focusId, label: '大纲生成后继续编辑' });
  assert.equal(await c.applyDocumentChange(renamed.document, continued), true); await peer.retry();
  assert.equal(peer.getDoc().nodes.find(node => node.id === proposal.focusId).label, '大纲生成后继续编辑');
  await c.restore('undo'); await c.collab.flush();
  const fresh = s.client('bob'); await fresh.load(s.id);
  assert.equal(fresh.getDoc().nodes.find(node => node.id === proposal.focusId).label, '新主题');
  assert.equal(fresh.getDoc().nodes.find(node => node.id === 'peer-topic').label, '同伴刚补充的剧情');
  assert.deepEqual(clone(c.documents), s.privateBefore); assert.equal(s.h.stored.get(c.KEY), s.diskBefore);
});

test('outline app CAS refuses a peer write after preflight without leaking a partial hierarchy or undo entry', async t => {
  const s = await outlineCollaborationFixture(t), { c, peer } = s, original = clone(c.doc);
  const proposal = applyOutlineOperation(original, { type: 'add-child', id: 'root-topic' });
  s.hooks.beforeSnapshotWrite = async () => {
    const base = peer.getDoc(), next = clone(base); next.nodes.find(node => node.id === 'peer-topic').label = 'CAS 间隙的同伴新内容';
    peer.commit(base, next); await peer.flush();
  };
  await assert.rejects(c.applyDocumentChange(proposal.document, original), error => error.code === 'snapshot_conflict');
  assert.deepEqual(s.requests.map(request => request.status), [409]);
  assert.equal(c.collab.hasPending(), false); assert.equal(c.collab.canUndo(), false);
  const fresh = s.client('bob'); await fresh.load(s.id);
  for (const document of [clone(c.doc), fresh.getDoc()]) {
    assert.equal(document.nodes.length, original.nodes.length); assert.equal(document.edges.length, original.edges.length);
    assert.equal(document.nodes.some(node => node.id === proposal.focusId), false);
    assert.equal(document.nodes.find(node => node.id === 'peer-topic').label, 'CAS 间隙的同伴新内容');
  }
  assert.deepEqual(clone(c.documents), s.privateBefore); assert.equal(s.h.stored.get(c.KEY), s.diskBefore);
});

test('outline app handler rejects read-only edits before any CRDT or persisted/private mutation', async t => {
  const s = await outlineCollaborationFixture(t, 'bob'), { c } = s;
  await s.json('alice', `${s.basePath}/${s.id}/members`, 'PUT', { email: 'bob@example.invalid', role: 'viewer' });
  await c.collab.retry(); assert.equal(c.canEdit(), false);
  const before = clone(c.doc), revision = (await s.json('alice', `${s.basePath}/${s.id}`)).revision;
  const proposal = applyOutlineOperation(before, { type: 'add-child', id: 'root-topic' });
  assert.equal(await c.applyDocumentChange(proposal.document, before), false);
  assert.deepEqual(clone(c.doc), before); assert.equal(c.collab.hasPending(), false); assert.equal(c.collab.canUndo(), false);
  assert.equal(s.requests.length, 0); assert.equal((await s.json('alice', `${s.basePath}/${s.id}`)).revision, revision);
  const fresh = s.client('alice'); await fresh.load(s.id); assert.deepEqual(fresh.getDoc(), before);
  assert.deepEqual(clone(c.documents), s.privateBefore); assert.equal(s.h.stored.get(c.KEY), s.diskBefore);
});

test('AI extension opens just the folded parent that gained a child and undo restores the document', () => {
  const source = createDiagram('mind');
  const [a, b] = source.edges.filter(e => e.source === source.nodes[0].id).map(e => e.target);
  const h = harness(source), c = h.context;
  h.canvas.setCollapsed([a, b]);
  const proposal = clone(source), child = createNode('round', 1400, 20, { label: '本周行动' });
  proposal.nodes.push(child);
  proposal.edges.push(createEdge(a, child.id, { sourceSide:'right', targetSide:'left', route:'curve' }));
  assert.equal(c.applyAiDiagram(proposal, source), true);
  assert.deepEqual(h.canvas.getCollapsed(), [b]);
  assert.ok(h.canvas.getVisibleDocument().nodes.some(n => n.id === child.id));
  c.restore('undo');
  assert.deepEqual(clone(c.doc.nodes), source.nodes);
});
