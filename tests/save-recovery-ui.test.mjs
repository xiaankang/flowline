import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { createCloudDraftStore } from '../dist/cloud-draft-store.js';
import { createDiagram, createNode, clone } from '../dist/model.js';

const app = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const account = { authenticated: true, allowed: true, role: 'member', subject: 'owner-a' };
function section(from, to) {
  const start = app.indexOf(from), end = app.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing source section ${from}`);
  return app.slice(start, end);
}
function fixture() {
  const doc = createDiagram('flow');
  return { version: 1, currentId: doc.id, documents: [doc], templates: [] };
}
function harness(cloud) {
  const elements = new Map(), downloads = [], notices = [], replacements = [], listeners = new Map();
  const node = () => ({ textContent: '', innerHTML: '', title: '', hidden: false, disabled: false, children: [], classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {}, append(...items) { this.children.push(...items); }, replaceChildren(...items) { this.children = items; } });
  for (const id of ['#app', '#modal', '#save-status', '#workspace-lock', '#retry-cloud-save', '#export-cloud-draft']) elements.set(id, node());
  const document = { title: '', body: node(), createElement: () => node() };
  const context = vm.createContext({
    cloud, account: { ...account }, accountUI: null, workspaceMode: 'cloud', activeRoom: null, workspaceLocked: false, cloudLocalError: null,
    memoryWorkspace: clone(cloud.getSnapshot()),
    workspaceSnapshot: () => clone(context.memoryWorkspace),
    collab: null, roomRecovery: null, lostRoomRecovery: null,
    window: { addEventListener(type, listener) { listeners.set(type, listener); } },
    document, doc: { name: '测试稿' }, Blob, Date,
    $: selector => elements.get(selector) || null,
    esc: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]),
    canvas: { cancelAction() {} }, enhancedUI: { suspend() {} }, commit() {},
    modalHeader: () => '',
    showModal() { elements.set('#save-panel', node()); elements.get('#modal').open = true; },
    closeModal() { elements.delete('#save-panel'); elements.get('#modal').open = false; },
    download(blob, extension, name) { downloads.push({ blob, extension, name }); },
    toast: message => notices.push(message),
    replaceWorkspace: next => replacements.push(clone(next)),
  });
  vm.runInContext(section('function setWorkspaceLock(', 'setWorkspaceLock(true);'), context);
  vm.runInContext(section('function persist()', 'function commit('), context);
  vm.runInContext(section('function renderCloudSaveStatus(', 'const templateStorage='), context);
  vm.runInContext(section("window.addEventListener('beforeunload'", "window.addEventListener('online'"), context);
  return { context, elements, downloads, notices, replacements, listeners, status: () => elements.get('#save-status').textContent, panel: () => elements.get('#save-panel')?.innerHTML || '', overlay: () => elements.get('#workspace-lock') };
}
function draftStore() {
  const data = new Map();
  return createCloudDraftStore({ getStorage: () => ({ getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }) });
}
function cloudOptions(workspace, store, overrides = {}) {
  return { draftStore: store, debounceMs: 60000, autoRetryDelays: [], fetchImpl: async () => Response.json({ workspace, revision: 3 }), ...overrides };
}

test('restored unsynced draft remains visibly pending until a cloud acknowledgement', async t => {
  const workspace = fixture(), store = draftStore();
  const first = createCloudWorkspace(cloudOptions(workspace, store));
  await first.load(account);
  const edited = clone(workspace); edited.documents[0].name = '刷新前尚未同步'; first.enqueue(edited); first.reset();
  const reloaded = createCloudWorkspace(cloudOptions(workspace, store)); t.after(() => reloaded.reset());
  await reloaded.load(account);
  const h = harness(reloaded); h.context.renderCloudSaveStatus(); h.context.showSaveStatus();
  assert.equal(reloaded.hasPending(), true);
  assert.match(h.status(), /未同步|等待保存|待保存/);
  assert.doesNotMatch(h.status(), /已保存到/);
  assert.match(h.panel(), /已找回本标签页上次未同步/);
  assert.match(h.panel(), /标签页草稿不等同于云端保存/);
});

test('session backup failure is visible and never reports that a backup exists', async t => {
  const workspace = fixture();
  const store = { read: () => null, write() { throw new Error('quota'); }, remove() {} };
  const cloud = createCloudWorkspace(cloudOptions(workspace, store)); t.after(() => cloud.reset());
  await cloud.load(account); const edited = clone(workspace); edited.documents[0].name = '存储已满仍待保存'; cloud.enqueue(edited);
  const h = harness(cloud); h.context.renderCloudSaveStatus(); h.context.showSaveStatus();
  assert.match(h.panel(), /role="alert"/); assert.match(h.panel(), /草稿备份失败/);
  assert.match(h.panel(), /当前修改仍在页面中，请先导出备份/);
  assert.doesNotMatch(h.status(), /草稿已保留/);
  h.elements.get('#export-cloud-draft').onclick();
  assert.equal(JSON.parse(await h.downloads[0].blob.text()).documents[0].name, '存储已满仍待保存');
});

test('workspace quota rejection exports current memory and keeps unsaved and leave protection active', async t => {
  const workspace = fixture(), cloud = createCloudWorkspace(cloudOptions(workspace, draftStore()));
  t.after(() => cloud.reset()); await cloud.load(account);
  const h = harness(cloud), current = clone(workspace);
  current.documents[0].name = '超配额但不能丢掉的最新稿';
  for (let index = 0; index < 400; index++) current.documents[0].nodes.push(createNode('rect', index, index, { label: '文'.repeat(2000) + '最新修改' + index }));
  h.context.memoryWorkspace = current;
  assert.equal(h.context.persist(), false);
  assert.ok(h.context.cloudLocalError, 'an enqueue rejection must remain an app-level unsaved error');
  assert.equal(h.context.cloudLocalError.code, 'document_too_large');
  assert.equal(cloud.hasPending(), false, 'the rejected workspace never entered the cloud queue');
  assert.equal(cloud.getSnapshot().documents[0].name, workspace.documents[0].name);
  h.context.renderCloudSaveStatus('saved', '已保存到云端'); h.context.showSaveStatus();
  assert.doesNotMatch(h.status(), /已保存到/); assert.match(h.panel(), /当前修改仍在页面中，请先导出备份/);
  h.elements.get('#export-cloud-draft').onclick();
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()), current, 'backup must not substitute the older cloud queue');
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  h.listeners.get('beforeunload')(event); assert.equal(event.prevented, true);
  h.context.memoryWorkspace = clone(workspace); assert.equal(h.context.persist(), true);
  assert.equal(h.context.cloudLocalError, null);
  const settled = { prevented: false, preventDefault() { this.prevented = true; } };
  h.listeners.get('beforeunload')(settled); assert.equal(settled.prevented, false);
});

async function conflictHarness(t) {
  const workspace = fixture(), store = draftStore();
  const first = createCloudWorkspace(cloudOptions(workspace, store)); await first.load(account);
  const edited = clone(workspace); edited.documents[0].name = '需要单独保留的稿件'; first.enqueue(edited); first.reset();
  const remote = clone(workspace); remote.documents[0].name = '另一窗口的新稿';
  const cloud = createCloudWorkspace(cloudOptions(remote, store, { fetchImpl: async () => Response.json({ workspace: remote, revision: 4 }) }));
  t.after(() => cloud.reset()); await cloud.load(account);
  return { ...harness(cloud), cloud, remote, edited };
}

test('conflict recovery locks the canvas, requires backup, and then uses a fresh cloud version', async t => {
  const h = await conflictHarness(t); h.context.setWorkspaceLock(false);
  assert.equal(h.context.workspaceLocked, true);
  const backup = h.overlay().children[1], adopt = h.overlay().children[2];
  assert.equal(adopt.disabled, true);
  backup.onclick(); assert.equal(adopt.disabled, false);
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()), h.edited);
  await adopt.onclick();
  assert.deepEqual(h.replacements, [h.remote]);
  assert.equal(h.cloud.hasPending(), false); assert.equal(h.context.workspaceLocked, false);
  assert.match(h.status(), /已保存到私有云空间/);
});

test('failed backup download never enables discarding the conflicted draft', async t => {
  const h = await conflictHarness(t); h.context.download = () => { throw new Error('download unavailable'); };
  h.context.showCloudConflict(); const backup = h.overlay().children[1], adopt = h.overlay().children[2];
  assert.throws(() => backup.onclick(), /download unavailable/);
  assert.equal(adopt.disabled, true); assert.equal(h.cloud.hasPending(), true);
  assert.deepEqual(h.cloud.getRecovery(), h.edited);
});

test('stale conflict buttons cannot export or adopt a previous account draft after an identity change', async t => {
  const h = await conflictHarness(t); h.context.showCloudConflict();
  const backup = h.overlay().children[1], adopt = h.overlay().children[2];
  h.context.account = { ...account, subject: 'owner-b' };
  backup.onclick(); await adopt.onclick();
  assert.equal(h.downloads.length, 0); assert.equal(h.replacements.length, 0);
  assert.equal(h.cloud.hasPending(), true); assert.deepEqual(h.cloud.getRecovery(), h.edited);
});

test('a stale save-panel backup handler cannot export data after an identity change', async t => {
  const workspace = fixture(), cloud = createCloudWorkspace(cloudOptions(workspace, draftStore()));
  t.after(() => cloud.reset()); await cloud.load(account);
  const h = harness(cloud); h.context.showSaveStatus();
  const exportHandler = h.elements.get('#export-cloud-draft').onclick;
  h.context.account = { ...account, subject: 'owner-b' }; exportHandler();
  assert.equal(h.downloads.length, 0);
});

test('a cloud reconciliation completed after an account change cannot replace the new account UI', async t => {
  const h = await conflictHarness(t); let resolve;
  h.cloud.discardRecovery = () => new Promise(done => { resolve = done; });
  h.context.showCloudConflict(); h.overlay().children[1].onclick();
  const completion = h.overlay().children[2].onclick();
  h.context.account = { ...account, subject: 'owner-b' };
  resolve({ workspace: h.remote, revision: 4 }); await completion;
  assert.equal(h.replacements.length, 0); assert.equal(h.notices.length, 0);
});
