import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { singleChangedDocument } from '../dist/conflict-copy.js';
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
function harness(cloud, { actualToast = false } = {}) {
  const elements = new Map(), downloads = [], notices = [], replacements = [], readOnlyUpdates = [], listeners = new Map(), timers = new Map();
  let now = Date.now(), nextTimer = 1;
  class ClockDate extends Date { static now() { return now; } }
  function node(tagName = 'div') {
    let html = '';
    const classes = new Set(), attributes = new Map();
    return {
      tagName: tagName.toUpperCase(), id: '', textContent: '', title: '', hidden: false, disabled: false, isConnected: true, children: [], renderCount: 0, open: false,
      showModal() { assert.equal(this.tagName, 'DIALOG'); this.open = true; },
      close() { assert.equal(this.tagName, 'DIALOG'); this.open = false; },
      addEventListener() {},
      classList: {
        toggle(name, force) { const add = force ?? !classes.has(name); if (add) classes.add(name); else classes.delete(name); return add; },
        add(...names) { names.forEach(name => classes.add(name)); }, remove(...names) { names.forEach(name => classes.delete(name)); }, contains(name) { return classes.has(name); },
      },
      get innerHTML() { return html; },
      set innerHTML(value) {
        html = value; this.renderCount++;
        for (const child of this.children) child.remove();
        this.children = [];
        // Only controls that exist in this render may receive handlers. In particular,
        // a healthy save panel has no retry button.
        for (const match of value.matchAll(/<button\b([^>]*)>([^<]*)<\/button>/g)) {
          const id = /\bid="([^"]+)"/.exec(match[1])?.[1];
          if (!id) continue;
          const child = node(); child.id = id; child.disabled = /\bdisabled\b/.test(match[1]); child.textContent = match[2];
          this.append(child);
        }
      },
      setAttribute(name, value) { attributes.set(name, String(value)); }, getAttribute(name) { return attributes.get(name) ?? null; },
      append(...items) { for (const item of items) { this.children.push(item); if (item.id) elements.set('#' + item.id, item); } },
      after(item) { if (item.id) elements.set('#' + item.id, item); },
      replaceChildren(...items) { for (const child of this.children) child.remove(); this.children = []; this.append(...items); },
      remove() { this.isConnected = false; for (const child of this.children) child.remove(); if (this.id && elements.get('#' + this.id) === this) elements.delete('#' + this.id); },
    };
  }
  for (const id of ['#app', '#modal', '#save-status', '#toast', '#modal-content .modal-header', '#document-name', '.local-note span']) elements.set(id, node(id === '#modal' ? 'dialog' : 'div'));
  const document = { title: '', body: node(), createElement: tagName => node(tagName) };
  const context = vm.createContext({
    singleChangedDocument, mountConflictReview() {}, identityTask:null, dashboardReady:true,
    cloud, account: { ...account }, accountUI: null, workspaceMode: 'cloud', activeRoom: null, workspaceLocked: false, homeVisible: false, cloudLocalError: null,
    memoryWorkspace: clone(cloud.getSnapshot()),
    workspaceSnapshot: () => clone(context.memoryWorkspace),
    collab: null, roomRecovery: null, lostRoomRecovery: null, expiredAccountRecovery: null,
    window: { addEventListener(type, listener) { listeners.set(type, listener); } },
    document, doc: { name: '测试稿' }, Blob, Date: ClockDate,
    setTimeout(callback, delay) { const id = nextTimer++; timers.set(id, { callback, at: now + delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
    $: selector => elements.get(selector) || null,
    $$: () => [], renderToolState() {},
    esc: value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]),
    canvas: { cancelAction() {}, setReadOnly(value) { readOnlyUpdates.push(value); } }, enhancedUI: { suspend() {} }, commit() {},
    modalHeader: () => '',
    showModal() { elements.get('#save-panel')?.remove(); const panel = node(); panel.id = 'save-panel'; elements.set('#save-panel', panel); elements.get('#modal').open = true; },
    closeModal() { elements.get('#modal').open = false; },
    download(blob, extension, name) { downloads.push({ blob, extension, name }); },
    toast: message => notices.push(message),
    replaceWorkspace: next => replacements.push(clone(next)),
  });
  vm.runInContext(section('function setWorkspaceLock(', 'setWorkspaceLock(true);'), context);
  vm.runInContext(section('function canEdit()', 'function captureRoomDraft()'), context);
  vm.runInContext(section('function persist()', 'function commit('), context);
  vm.runInContext(section('function renderCloudSaveStatus(', 'const templateStorage='), context);
  vm.runInContext(section("window.addEventListener('beforeunload'", "window.addEventListener('online'"), context);
  if (actualToast) vm.runInContext('let toastTimer;\n' + section('function toast(', 'function persist('), context);
  function advance(milliseconds) {
    now += milliseconds;
    for (let turns = 0; turns < 100; turns++) {
      const due = [...timers].find(([, timer]) => timer.at <= now);
      if (!due) return;
      timers.delete(due[0]); due[1].callback();
    }
    throw new Error('timer did not settle');
  }
  return { context, elements, downloads, notices, replacements, readOnlyUpdates, listeners, timers, advance, now: () => now, status: () => elements.get('#save-status').textContent, panel: () => elements.get('#save-panel')?.innerHTML || '', overlay: () => elements.get('#workspace-lock') };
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
  assert.match(h.panel(), /未同步修改已保留在本标签页/);
  assert.doesNotMatch(h.panel(), /所有修改已保存|<h3>已保存<\/h3>/);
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
  assert.equal(h.overlay().tagName, 'DIALOG'); assert.equal(h.overlay().open, true);
  const backup = h.elements.get('#download-conflict-backup'), adopt = h.elements.get('#adopt-cloud-version');
  assert.equal(adopt.disabled, true);
  backup.onclick(); assert.equal(adopt.disabled, false);
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()), h.edited);
  await adopt.onclick();
  assert.deepEqual(h.replacements, [h.remote]);
  assert.equal(h.cloud.hasPending(), false); assert.equal(h.context.workspaceLocked, false);
  assert.equal(h.overlay().open, false);
  assert.deepEqual(h.readOnlyUpdates, [false], 'reconciled workspace restores canvas editing');
  assert.equal(h.elements.get('#document-name').disabled, false);
  assert.equal(h.status(), '已保存');
  assert.match(h.elements.get('#save-status').title, /已保存到私有云空间/);
});

test('failed backup download never enables discarding the conflicted draft', async t => {
  const h = await conflictHarness(t); h.context.download = () => { throw new Error('download unavailable'); };
  h.context.showCloudConflict(); const backup = h.elements.get('#download-conflict-backup'), adopt = h.elements.get('#adopt-cloud-version');
  assert.throws(() => backup.onclick(), /download unavailable/);
  assert.equal(adopt.disabled, true); assert.equal(h.cloud.hasPending(), true);
  assert.deepEqual(h.cloud.getRecovery(), h.edited);
});

test('stale conflict buttons cannot export or adopt a previous account draft after an identity change', async t => {
  const h = await conflictHarness(t); h.context.showCloudConflict();
  const backup = h.elements.get('#download-conflict-backup'), adopt = h.elements.get('#adopt-cloud-version');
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
  h.context.showCloudConflict(); h.elements.get('#download-conflict-backup').onclick();
  const completion = h.elements.get('#adopt-cloud-version').onclick();
  h.context.account = { ...account, subject: 'owner-b' };
  resolve({ workspace: h.remote, revision: 4 }); await completion;
  assert.equal(h.replacements.length, 0); assert.equal(h.notices.length, 0);
});

function controlledCloud(overrides = {}) {
  const data = { workspace: fixture(), state: 'saved', pending: false, error: null, lastSavedAt: null, ...overrides };
  const calls = { retry: 0 };
  const cloud = {
    getSnapshot: () => clone(data.workspace),
    getRecovery: () => data.pending ? clone(data.workspace) : null,
    hasPending: () => data.pending,
    getError: () => data.error,
    getSaveState: () => ({ state: data.state, lastSavedAt: data.lastSavedAt, conflict: false, backupAvailable: data.pending, ...data.detail }),
    retry: async () => { calls.retry++; },
  };
  return { cloud, data, calls };
}

test('a confirmed cloud read shows a compact healthy panel without retry or an invented save time', async t => {
  const workspace = fixture(), cloud = createCloudWorkspace(cloudOptions(workspace, draftStore()));
  t.after(() => cloud.reset()); await cloud.load(account);
  assert.equal(cloud.getSaveState().state, 'saved');
  assert.equal(cloud.getSaveState().lastSavedAt, null, 'loading confirmed content is not a newly acknowledged write');
  const h = harness(cloud); h.context.renderCloudSaveStatus(); h.context.showSaveStatus();
  assert.equal(h.status(), '已保存');
  assert.match(h.panel(), /<h3>已保存<\/h3>/);
  assert.doesNotMatch(h.panel(), /<time>|重试|立即保存|未同步修改|等待保存/);
  assert.equal(h.elements.has('#retry-cloud-save'), false);
  assert.equal(h.elements.get('#close-save-panel').textContent, '完成');
  h.elements.get('#export-cloud-draft').onclick();
  assert.equal(h.downloads[0].name, 'Flowline-空间备份');
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()), workspace);
  const panel = h.elements.get('#save-panel'); h.elements.get('#close-save-panel').onclick();
  assert.equal(h.elements.get('#modal').open, false);
  assert.equal(h.elements.get('#save-panel'), panel, 'closing a dialog does not remove its content');
});

for (const state of ['idle', 'pending', 'saving', 'error']) {
  test(`${state} without queued changes must not claim a confirmed cloud save`, () => {
    const { cloud } = controlledCloud({ state }), h = harness(cloud);
    h.context.renderCloudSaveStatus(); h.context.showSaveStatus();
    assert.notEqual(h.status(), '已保存');
    assert.doesNotMatch(h.elements.get('#save-status').title, /已保存/);
    assert.doesNotMatch(h.panel(), /is-saved|<h3>已保存<\/h3>|所有修改已保存|<time>/);
    assert.equal(h.elements.has('#close-save-panel'), false);
  });
}

test('a cloud acknowledgement updates the open panel without another success notification', async t => {
  const workspace = fixture(), edited = clone(workspace); edited.documents[0].name = '等待确认的最新标题';
  let h, acknowledge, writes = 0;
  const cloud = createCloudWorkspace(cloudOptions(workspace, draftStore(), {
    onStatus: (...args) => h?.context.renderCloudSaveStatus(...args),
    fetchImpl: async (_, options) => {
      if (options.method === 'GET') return Response.json({ workspace, revision: 3 });
      writes++;
      assert.deepEqual(JSON.parse(options.body).workspace, edited);
      return new Promise(resolve => { acknowledge = () => resolve(Response.json({ workspace: edited, revision: 4 })); });
    },
  }));
  t.after(() => cloud.reset()); await cloud.load(account); cloud.enqueue(edited);
  h = harness(cloud); h.context.showSaveStatus();
  const panel = h.elements.get('#save-panel'), completion = h.elements.get('#retry-cloud-save').onclick();
  assert.equal(h.elements.get('#retry-cloud-save').disabled, true);
  await Promise.resolve(); await Promise.resolve();
  assert.equal(writes, 1); assert.match(h.panel(), /保存中/);
  acknowledge(); await completion;
  assert.equal(cloud.hasPending(), false); assert.equal(h.status(), '已保存');
  assert.equal(h.elements.get('#save-panel'), panel, 'saving does not replace or close the dialog');
  assert.equal(h.elements.get('#modal').open, true);
  assert.match(h.panel(), /<h3>已保存<\/h3>/); assert.match(h.panel(), /<time>/);
  assert.equal(h.elements.has('#retry-cloud-save'), false);
  assert.deepEqual(h.notices, [], 'the panel itself is the success feedback');
});

test('confirmed cloud data with a failed local backup remains saved without offering an irrelevant retry', () => {
  const { cloud } = controlledCloud({ detail: { backupError: 'quota' } }), h = harness(cloud);
  h.context.renderCloudSaveStatus(); h.context.showSaveStatus();
  assert.equal(h.status(), '已保存');
  assert.match(h.panel(), /云端内容已保存；本地恢复备份不可用/);
  assert.equal(h.elements.has('#retry-cloud-save'), false);
  assert.ok(h.elements.get('#export-cloud-draft'));
});

const invalidatePanel = {
  closed: h => h.context.closeModal(),
  replaced: h => h.context.showSaveStatus(),
  account: h => { h.context.account = { ...account, subject: 'owner-b' }; },
  local: h => { h.context.workspaceMode = 'local'; },
  collaboration: h => { h.context.activeRoom = { id: 'room-a' }; },
  disconnected: h => { h.elements.get('#save-panel').isConnected = false; },
};
for (const [reason, invalidate] of Object.entries(invalidatePanel)) {
  test(`retained save-panel handlers cannot retry or export after ${reason} invalidation`, async () => {
    const { cloud, calls } = controlledCloud({ state: 'pending', pending: true }), h = harness(cloud);
    h.context.showSaveStatus();
    const retry = h.elements.get('#retry-cloud-save').onclick, backup = h.elements.get('#export-cloud-draft').onclick;
    invalidate(h);
    const panel = h.elements.get('#save-panel'), renders = panel.renderCount;
    await retry(); backup();
    assert.equal(calls.retry, 0); assert.deepEqual(h.downloads, []); assert.deepEqual(h.notices, []);
    assert.equal(panel.renderCount, renders);
  });

  test(`a retry finishing after ${reason} invalidation cannot alter or notify the current UI`, async () => {
    const { cloud } = controlledCloud({ state: 'pending', pending: true });
    let reject;
    cloud.retry = () => new Promise((_, fail) => { reject = fail; });
    const h = harness(cloud); h.context.showSaveStatus();
    const completion = h.elements.get('#retry-cloud-save').onclick();
    invalidate(h);
    const panel = h.elements.get('#save-panel'), renders = panel.renderCount;
    reject(new Error('previous request failed')); await completion;
    assert.deepEqual(h.notices, []); assert.equal(panel.renderCount, renders);
  });
}

test('an older retry cannot clear the busy state of a reopened panel with its own request', async () => {
  const { cloud } = controlledCloud({ state: 'pending', pending: true }), completions = [];
  cloud.retry = () => new Promise(resolve => completions.push(resolve));
  const h = harness(cloud); h.context.showSaveStatus();
  const first = h.elements.get('#retry-cloud-save').onclick();
  h.context.showSaveStatus();
  const second = h.elements.get('#retry-cloud-save').onclick();
  completions[0](); await first;
  assert.equal(h.elements.get('#retry-cloud-save').disabled, true);
  assert.match(h.panel(), /保存中/);
  completions[1](); await second;
  assert.equal(h.elements.get('#retry-cloud-save').disabled, false);
  assert.deepEqual(h.notices, []);
});

test('rate-limit cooldown blocks early retries and enables the visible action when the deadline expires', async () => {
  const { cloud, data, calls } = controlledCloud({ state: 'error', pending: true }), h = harness(cloud);
  data.error = { code: 'rate_limited', retryable: true, retryAt: h.now() + 3000, message: '请求过于频繁，请稍后重试' };
  h.context.showSaveStatus();
  const earlyHandler = h.elements.get('#retry-cloud-save').onclick;
  assert.equal(h.elements.get('#retry-cloud-save').disabled, true);
  assert.equal(h.elements.get('#retry-cloud-save').textContent, '稍后重试');
  await earlyHandler(); h.advance(2999); await earlyHandler();
  assert.equal(calls.retry, 0);
  assert.equal(h.elements.get('#retry-cloud-save').disabled, true);
  h.advance(51);
  assert.equal(h.elements.get('#retry-cloud-save').disabled, false);
  assert.equal(h.elements.get('#retry-cloud-save').textContent, '重试保存');
  await h.elements.get('#retry-cloud-save').onclick();
  assert.equal(calls.retry, 1);
});

test('a cooldown timer cannot redraw a dialog after it has closed', () => {
  const { cloud, data } = controlledCloud({ state: 'error', pending: true }), h = harness(cloud);
  data.error = { code: 'rate_limited', retryable: true, retryAt: h.now() + 1000, message: '稍后重试' };
  h.context.showSaveStatus(); const panel = h.elements.get('#save-panel'), renders = panel.renderCount;
  h.context.closeModal(); h.advance(2000);
  assert.equal(panel.renderCount, renders);
});

test('notifications use only the active modal channel and replace earlier feedback', () => {
  const { cloud } = controlledCloud(), h = harness(cloud, { actualToast: true });
  const globalToast = h.elements.get('#toast');
  h.context.toast('画布提示');
  assert.equal(globalToast.classList.contains('visible'), true);
  assert.equal(h.elements.has('#modal-notice'), false);
  h.context.showSaveStatus(); h.context.toast('面板提示');
  const first = h.elements.get('#modal-notice');
  assert.equal(globalToast.classList.contains('visible'), false);
  assert.equal(first.textContent, '面板提示'); assert.equal(first.getAttribute('role'), 'status');
  h.context.toast('新的面板提示');
  assert.equal(first.isConnected, false);
  assert.equal(h.elements.get('#modal-notice').textContent, '新的面板提示');
  assert.equal(h.timers.size, 1, 'replacing feedback cancels the earlier dismissal timer');
  h.advance(5000);
  assert.equal(h.elements.has('#modal-notice'), false);
  assert.equal(globalToast.classList.contains('visible'), false);
});

test('after a modal closes, notification feedback returns to the canvas without a stale modal notice', () => {
  const { cloud } = controlledCloud(), h = harness(cloud, { actualToast: true });
  h.context.showSaveStatus(); h.context.toast('旧面板提示');
  const oldNotice = h.elements.get('#modal-notice'); h.context.closeModal(); h.context.toast('新的画布提示');
  const globalToast = h.elements.get('#toast');
  assert.equal(oldNotice.isConnected, false); assert.equal(h.elements.has('#modal-notice'), false);
  assert.equal(globalToast.classList.contains('visible'), true); assert.equal(globalToast.textContent, '新的画布提示');
  assert.equal(h.timers.size, 1);
  h.advance(5000); assert.equal(globalToast.classList.contains('visible'), false);
});

test('conflict export uses the detached draft, even after reload shows a different remote document', async t => {
  const h = await conflictHarness(t);
  h.context.showCloudConflict();
  const single = h.overlay().children.find(button => button.id === 'download-conflict-document');
  assert.ok(single);
  single.onclick();
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()), h.edited.documents[0]);
  assert.equal(h.cloud.hasPending(), true);
  h.context.account = { ...account, subject: 'other-user' };
  single.onclick();
  assert.equal(h.downloads.length, 1);
});

test('a restored multi-document conflict cannot be dismissed with only one diagram', async t => {
  const base = fixture(), second = createDiagram('blank'), store = draftStore();
  base.documents.push(second);
  const first = createCloudWorkspace(cloudOptions(base, store)); await first.load(account);
  const edited=clone(base);
  edited.documents[0].name='草稿甲'; edited.documents[1].name='草稿乙';
  first.enqueue(edited);first.reset();
  const remote=clone(base);remote.documents[0].name='线上';
  const cloud=createCloudWorkspace(cloudOptions(remote, store));t.after(()=>cloud.reset());
  await cloud.load(account);
  const h=harness(cloud);h.context.showCloudConflict();
  assert.equal(h.elements.get('#download-conflict-document'),undefined);
  assert.equal(h.elements.get('#adopt-cloud-version').disabled,true);
  h.elements.get('#download-conflict-backup').onclick();
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()),edited);
});
