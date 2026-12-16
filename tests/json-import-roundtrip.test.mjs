import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, createEdge, serializeDiagram, validateDiagram, clone, uid, SHAPES } from '../dist/model.js';
import { EDGE_ROUTES, EDGE_STYLES, EDGE_ARROWS } from '../dist/elements-ui.js';
import { validateWorkspace } from '../dist/workspace-schema.js';

const app = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
function section(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing application boundary: ${from}`);
  return app.slice(start, end);
}

// Synthetic equivalent of the nine-node approval diagram exported during UAT.
// The test deliberately does not depend on ignored output files or a real user workspace.
function approvalFixture() {
  const diagram = createDiagram('approval');
  diagram.name = 'UAT-1207-审批模板';
  diagram.updatedAt = '2026-12-07T02:00:00.000Z';
  diagram.nodes[0].fill = '#7864d9';
  diagram.nodes[0].textColor = '#ffffff';
  diagram.nodes[1].fill = '#f0edff';
  return diagram;
}

// Execute the production file-input listener, JSON exporter, persistence,
// inspector changes and history code; only DOM/storage/download surfaces are adapters.
// This is contract coverage, not a native file-chooser/browser UAT claim.
function harness(original = approvalFixture()) {
  const saved = new Map(), notices = [], downloads = [], inputHandlers = new Map();
  const status = { classList: { add() {}, remove() {} } };
  const fileInput = { addEventListener(type, handler) { inputHandlers.set(type, handler); } };
  const canvas = {
    doc: clone(original), selectedNodes: new Set(), selectedEdges: new Set(),
    cancelAction() {}, render() {},
    setDocument(next) { this.doc = next; },
    setSelection(nodes = [], edges = []) { this.selectedNodes = new Set(nodes); this.selectedEdges = new Set(edges); },
    getSelection() { return { nodes: [...this.selectedNodes], edges: [...this.selectedEdges] }; },
  };
  const c = vm.createContext({
    identityTask:null, homeVisible:false, enterEditor() {}, refreshDashboard:async()=>true,
    doc: canvas.doc, documents: [canvas.doc], histories: new Map(), canvas,
    document: { activeElement: null, querySelector: () => null }, enhancedUI: { suspend() {} }, activeRoom: null,
    workspaceMode: 'local', storageBlocked: false, KEY: 'flowline.workspace.v1',
    workspaceLocked: false, account: null, cloudTemplates: [], cloudLocalError: null, outlineUI: null, validateWorkspace,
    $: selector => selector === '#import-file' ? fileInput : status,
    localStorage: { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
    canEdit: () => true, createDiagram, validateDiagram, serializeDiagram, createNode, createEdge, clone, uid, SHAPES,
    EDGE_ROUTES, EDGE_STYLES, EDGE_ARROWS, Blob,
    icon: () => '', toast: message => notices.push(message), updateChrome() {}, renderInspector() {}, closeModal() {}, setLibrary() {},
    selectedNodes: () => c.doc.nodes.filter(node => canvas.selectedNodes.has(node.id)),
    download(blob, extension, name) { downloads.push({ blob, extension, name }); },
    importWorkspaceBackup() { assert.fail('Single-diagram fixture must not enter workspace-backup import'); },
  });
  vm.runInContext(section('function history()', 'function toast('), c);
  vm.runInContext(section('function persist()', 'const canvas ='), c);
  vm.runInContext(section('function switchDoc(', 'function addDocument('), c);
  vm.runInContext(section('function dashboardScope()', 'function dashboardState()'), c);
  vm.runInContext(section('function assertDashboardScope(', 'async function fetchDashboardRooms('), c);
  vm.runInContext(section('function workspaceSnapshot()', 'function renderCloudSaveStatus('), c);
  vm.runInContext(section('function flushEditors()', 'async function applyDocumentChange('), c);
  vm.runInContext(section('async function importExternalDocuments(', 'function renderEditingStatus('), c);
  vm.runInContext(section('function exportWorkspace()', 'function importLocalWorkspace()'), c);
  vm.runInContext(section('function updateProperty(', 'let lastFocus;'), c);
  vm.runInContext(section('function updateEdgeProperty(', 'function removeSelected('), c);
  vm.runInContext(section('async function exportDocument(', 'function confirmDeleteFile('), c);
  vm.runInContext(section("$('#import-file').addEventListener('change'", "$('#modal').addEventListener('click'"), c);
  c.history(); c.persist();
  async function importFile(file) {
    const target = { files: file ? [file] : [], value: file?.name || '' };
    await inputHandlers.get('change')({ target });
    assert.equal(target.value, '', 'allow reselecting the same file');
  }
  function reload() {
    const fresh = vm.createContext({ KEY: c.KEY, localStorage: c.localStorage, createDiagram, validateDiagram });
    vm.runInContext(section('function readLocalWorkspace(', 'function accountForNavigation('), fresh);
    return clone(vm.runInContext("(() => { const workspace = readLocalWorkspace({includeTemplates:false}); return {...workspace,doc:workspace.documents.find(item=>item.id===workspace.currentId)||workspace.documents[0],storageBlocked:false}; })()", fresh));
  }
  return { c, canvas, notices, downloads, importFile, reload, disk: () => saved.get(c.KEY) };
}
const fileFrom = value => new File([typeof value === 'string' ? value : JSON.stringify(value)], '导入测试.json', { type: 'application/json' });
const content = diagram => { const { id, updatedAt, ...rest } = clone(diagram); return rest; };

test('ordinary approval JSON export/import creates independent files and preserves the original', async () => {
  const source = approvalFixture(), original = clone(source), h = harness(source);
  assert.equal(source.nodes.length, 9); assert.equal(source.edges.length, 9);
  await h.c.exportDocument('json');
  assert.equal(h.downloads.length, 1); assert.equal(h.downloads[0].extension, 'json');
  const text = await h.downloads[0].blob.text();
  assert.deepEqual(JSON.parse(text), original);
  await h.importFile(new File([h.downloads[0].blob], 'UAT-1207-审批模板.json', { type: 'application/json' }));
  const firstImportedId = h.c.doc.id;
  assert.notEqual(firstImportedId, original.id); assert.deepEqual(content(h.c.doc), content(original));
  assert.deepEqual(clone(h.c.documents[0]), original); assert.equal(h.c.documents.length, 2);
  await h.importFile(fileFrom(text));
  assert.notEqual(h.c.doc.id, original.id); assert.notEqual(h.c.doc.id, firstImportedId);
  assert.equal(h.c.documents.length, 3); assert.deepEqual(clone(h.c.documents[0]), original);
  const reloaded = h.reload();
  assert.equal(reloaded.storageBlocked, false); assert.equal(reloaded.documents.length, 3);
  assert.equal(reloaded.currentId, h.c.doc.id); assert.deepEqual(content(reloaded.doc), content(original));
});

test('all 30 shape types and explicit connector/style values survive single-file JSON roundtrip', async () => {
  assert.equal(SHAPES.length, 30);
  const source = createDiagram('blank'); source.name = '全部图形合成样例';
  const arrows = ['auto', 'none', 'arrow', 'open', 'triangle', 'diamond', 'circle'];
  const sides = ['top', 'right', 'bottom', 'left'];
  source.nodes = SHAPES.map((shape, i) => createNode(shape, i * 24 - 100, i * 17 - 70, {
    id: `shape-${i}`, label: `${shape}\n中文与 emoji 🧭 <>&`, w: 100 + i * 3, h: 50 + i * 2,
    fill: ['#f0edff', '#abc', '#218579cc'][i % 3], stroke: '#123456', textColor: '#30364c', fontSize: 10 + i, bold: i % 2 === 0,
  }));
  source.edges = source.nodes.slice(1).map((node, i) => createEdge(source.nodes[i].id, node.id, {
    id: `edge-${i}`, label: `条件 ${i}`, color: '#8b5cf6', style: ['solid', 'dashed', 'dotted', 'dashdot'][i % 4],
    route: ['orthogonal', 'curve', 'straight'][i % 3], lineWidth: 1 + i % 8,
    sourceSide: sides[i % 4], targetSide: sides[(i + 2) % 4], startArrow: arrows[i % 7], endArrow: arrows[(i + 1) % 7],
  }));
  const before = validateDiagram(source), h = harness();
  await h.importFile(fileFrom(serializeDiagram(source)));
  assert.deepEqual(clone(h.c.doc.nodes), before.nodes); assert.deepEqual(clone(h.c.doc.edges), before.edges);
  await h.c.exportDocument('json');
  const exported = validateDiagram(JSON.parse(await h.downloads.at(-1).blob.text()));
  assert.deepEqual(exported.nodes, before.nodes); assert.deepEqual(exported.edges, before.edges);
  assert.deepEqual(content(h.reload().doc), content(before));
});

test('an imported graph remains editable, saves, and undoes/redoes without touching its original', async () => {
  const source = approvalFixture(), h = harness(source), original = clone(h.c.doc);
  await h.importFile(fileFrom(serializeDiagram(source)));
  const imported = clone(h.c.doc);
  h.canvas.setSelection([imported.nodes[0].id]);
  h.c.updateProperty('label', '导入后继续编辑 🧭');
  const textEdit = clone(h.c.doc);
  h.canvas.setSelection([], [imported.edges[0].id]);
  h.c.updateEdgeProperty('lineWidth', '5');
  const edgeEdit = clone(h.c.doc);
  assert.equal(h.c.saveWorkspace(), true); assert.deepEqual(h.reload().doc, edgeEdit);
  assert.deepEqual(clone(h.c.documents[0]), original);
  await h.c.restore('undo'); assert.deepEqual(h.reload().doc, textEdit);
  await h.c.restore('undo'); assert.deepEqual(h.reload().doc, imported);
  await h.c.restore('redo'); assert.deepEqual(h.reload().doc, textEdit);
  await h.c.restore('redo'); assert.deepEqual(h.reload().doc, edgeEdit);
  assert.deepEqual(h.reload().documents[0], original); assert.equal(h.reload().documents.length, 2);
});

const invalidCases = [
  ['invalid JSON', () => '{invalid', /文件不是有效 JSON/],
  ['unsupported version', () => ({ ...approvalFixture(), version: 99 }), /版本不受支持/],
  ['missing connector endpoint', () => { const d = approvalFixture(); d.edges[0].target = 'does-not-exist'; return d; }, /不存在的图形/],
  ['duplicate shape ID', () => { const d = approvalFixture(); d.nodes[1].id = d.nodes[0].id; return d; }, /为空或重复/],
  ['unsafe color', () => { const d = approvalFixture(); d.nodes[0].fill = 'url(https://example.invalid)'; return d; }, /十六进制/],
  ['1001 shapes', () => { const d = createDiagram('blank'); d.nodes = Array.from({ length: 1001 }, (_, i) => createNode('rect', 0, 0, { id: `n-${i}` })); return d; }, /1000 个图形/],
  ['3001 connectors', () => { const d = approvalFixture(); d.edges = Array.from({ length: 3001 }, (_, i) => createEdge(d.nodes[0].id, d.nodes[1].id, { id: `e-${i}` })); return d; }, /3000 条连线/],
];
for (const [name, fixture, message] of invalidCases) test(`single-file import rejects ${name} and preserves original files/history/storage`, async () => {
  const h = harness(), before = clone(h.c.documents), disk = h.disk(), history = clone(h.c.history());
  await h.importFile(fileFrom(fixture()));
  assert.deepEqual(clone(h.c.documents), before); assert.deepEqual(clone(h.c.history()), history);
  assert.equal(h.disk(), disk); assert.equal(h.c.doc.id, before[0].id);
  assert.ok(h.notices.some(text => message.test(text)));
  assert.equal(h.notices.some(text => text.includes('导入成功')), false);
});

test('ordinary JSON above 40 MiB is rejected without reading the whole file', async () => {
  const h = harness(), before = clone(h.c.documents), disk = h.disk();
  const file = new File([' '.repeat(40*1048576+1)], 'too-large.json', { type: 'application/json' });
  file.text = () => assert.fail('oversized file must be rejected before reading');
  await h.importFile(file);
  assert.deepEqual(clone(h.c.documents), before); assert.equal(h.disk(), disk);
  assert.ok(h.notices.some(text => text.includes('导入文件超过 40 MiB')));
});

test('workspace downloads are compact and old indented backups can cross the ordinary file limit', async () => {
  const h = harness();
  h.c.workspaceMode = 'cloud';
  h.c.exportWorkspace();
  const raw = await h.downloads[0].blob.text(), backup = JSON.parse(raw);
  assert.equal(raw, JSON.stringify(backup));
  const accepted = [];
  h.c.importWorkspaceBackup = value => accepted.push(validateWorkspace(value));
  await h.importFile(fileFrom(raw));
  // Exercise the file-size guard with the two historical key orders, without
  // allocating another large workspace in the unit test.
  for (const data of [backup, validateWorkspace(backup)]) {
    const old = fileFrom(JSON.stringify(data, null, 2));
    Object.defineProperty(old, 'size', { value: 40*1048576+1 });
    await h.importFile(old);
  }
  assert.equal(accepted.length, 3);
  for (const value of accepted) assert.deepEqual(value, validateWorkspace(backup));
  const enormous = { size: 193*1048576, name: 'large.json', slice: () => assert.fail('unexpected read') };
  await h.importFile(enormous);
  assert.match(h.notices.at(-1), /超过 40 MiB/);
  assert.equal(accepted.length, 3);
});

test('a valid diagram larger than the storage limit leaves the saved file and editor usable', async () => {
  const h = harness(), initial = h.c.doc, disk = h.disk();
  const large = createDiagram('blank');
  large.nodes = Array.from({ length: 400 }, () => createNode('rect', 0, 0, { label:'字'.repeat(1800) }));
  await h.importFile(fileFrom(large));
  assert.match(h.notices.at(-1), /2 MiB/);
  assert.equal(h.c.documents.length, 1);
  assert.equal(h.c.doc, initial); assert.equal(h.canvas.doc, initial);
  assert.equal(h.disk(), disk); assert.equal(h.c.histories.size, 1);
  h.c.doc.name = '继续编辑'; h.c.commit();
  assert.equal(h.reload().doc.name, '继续编辑');
});

test('a failed local write does not open or retain a phantom import', async () => {
  const h = harness(), initial = h.c.doc, disk = h.disk();
  h.c.localStorage.setItem = () => { throw Object.assign(new Error('quota'), {name:'QuotaExceededError'}); };
  await h.importFile(fileFrom(approvalFixture()));
  assert.match(h.notices.at(-1), /导入未能保存/);
  assert.equal(h.c.documents.length, 1); assert.equal(h.c.doc, initial);
  assert.equal(h.canvas.doc, initial); assert.equal(h.disk(), disk);
  assert.equal(h.notices.some(text => text.includes('导入成功')), false);
});

for (const outcome of ['confirmed', 'rejected', 'offline', 'newer-edit']) {
  test('cloud import waits for acknowledgement and protects drafts: ' + outcome, async () => {
    const h = harness(), previous = h.c.doc;
    const staged = Promise.withResolvers(), ack = Promise.withResolvers();
    let discarded = false;
    h.c.workspaceMode = 'cloud';
    h.c.cloud = {
      hasPending: () => false,
      getError: () => null,
      enqueue(candidate) {
        assert.equal(h.c.documents.length, 1);
        assert.equal(h.c.doc, previous);
        staged.resolve(validateWorkspace(candidate));
      },
      flush: () => ack.promise,
      discardRejected: () => { discarded = true; },
    };
    const importing = h.importFile(fileFrom(approvalFixture()));
    const candidate = await staged.promise;
    assert.equal(candidate.documents.length, 2);
    assert.equal(candidate.currentId, h.c.doc.id);
    assert.deepEqual(h.notices, []);
    if (outcome === 'confirmed') ack.resolve();
    else {
      if (outcome === 'newer-edit') h.c.doc.name = '正在编辑的标题';
      h.c.cloud.getError = () => ({discardable:outcome !== 'offline'});
      ack.reject(new Error('上传未完成'));
    }
    await importing;
    assert.equal(h.notices.some(text => text.includes('导入成功')), outcome === 'confirmed');
    assert.equal(discarded, outcome === 'rejected');
    assert.equal(h.c.documents.length, discarded ? 1 : 2);
    assert.equal(h.canvas.doc, h.c.doc);
    assert.equal(h.c.doc.id, discarded ? previous.id : candidate.currentId);
    if (outcome === 'newer-edit') assert.equal(h.c.doc.name, '正在编辑的标题');
  });
}

test('the 200-file workspace limit rejects import without changing originals or active file', async () => {
  const h = harness();
  h.c.documents = Array.from({ length: 200 }, () => createDiagram('blank'));
  h.c.doc = h.c.documents[0]; h.canvas.setDocument(h.c.doc); h.c.history(); h.c.persist();
  const before = clone(h.c.documents), disk = h.disk(), active = h.c.doc.id;
  await h.importFile(fileFrom(serializeDiagram(approvalFixture())));
  assert.deepEqual(clone(h.c.documents), before); assert.equal(h.disk(), disk); assert.equal(h.c.doc.id, active);
  assert.ok(h.notices.some(text => text.includes('最多保存 200 份文件')));
});

test('cancelling the file picker leaves the active document and storage untouched', async () => {
  const h = harness(), before = clone(h.c.doc), disk = h.disk();
  await h.importFile(null);
  assert.deepEqual(clone(h.c.doc), before); assert.equal(h.disk(), disk); assert.deepEqual(h.notices, []);
});
