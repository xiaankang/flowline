import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, validateDiagram, serializeDiagram } from '../dist/model.js';
import { validateWorkspace } from '../dist/workspace-schema.js';
import { createGraphClipboard } from '../dist/graph-clipboard.js';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const section = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing app boundary: ${from}`);
  return source.slice(start, end);
};
const copy = value => JSON.parse(JSON.stringify(value));
const empty = () => ({ version: 1, documents: [], currentId: null, templates: [] });
const member = subject => ({ authenticated: true, allowed: true, authProvider: 'local', subject, role: 'member', signInUrl: '/auth' });
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

function legacyWorkspace() {
  const doc = createDiagram('blank'); doc.name = '旧浏览器作品';
  doc.nodes.push(createNode('rect', 0, 0, { label: '旧浏览器内容，不属于新账号' }));
  return { ...empty(), documents: [doc], currentId: doc.id };
}

function harness(url = 'https://flowline.test/') {
  const legacy = legacyWorkspace(), stored = JSON.stringify(legacy), reads = [], writes = [], loads = [], redirects = [], routes = [], queued = [], notices = [], downloads = [], listeners = new Map();
  const elements = new Map(), modal = { open: false, close() { this.open = false; } };
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { isConnected: true, children: [], append(...children) { this.children.push(...children); }, replaceChildren() { this.children = []; }, innerHTML: '' });
    return elements.get(selector);
  };
  let remote = member('new-account'), loaded = empty(), snapshot = null, accountError = null, loadError = null, aiResets = 0;
  const location = new URL(url);
  const c = vm.createContext({
    URL, URLSearchParams, AbortSignal, JSON, Promise, queueMicrotask, location, Blob,
    KEY: 'flowline.workspace.v1', account: null, accountUI: null, workspaceMode: 'local', workspaceLocked: true, identityTask: null, identityOptions: null,
    documents: [], currentId: null, doc: createDiagram('blank'), cloudTemplates: [], cloudLocalError: null, clipboard: null, histories: new Map(), fileFilters: {},
    homeVisible: true, dashboardReady: false, activeRoom: null, roomOpening: null, expiredAccountRecovery: null, lostRoomRecovery: null,
    advancedUI: { reset() {} }, modelSettingsUI: { reset() {} }, workspaceLibraryUI: { reset() {} }, collabLibraryUI: { reset() {} }, outlineUI: { reset() {}, hasPending:()=>false }, navigationUI: { reset() {} }, templateUI: { reset() {} },
    aiUI: { reset() { aiResets++; } }, enhancedUI: { finishEdit() {}, closeMenus() {} }, canvas: { cancelAction() {}, setFormatPainter() {}, setDocument() {}, setSelection() {} },
    document: { createElement: tagName => ({ tagName }) }, $: selector => selector === '#modal' ? modal : element(selector),
    localStorage: { getItem(key) { reads.push(key); return key === 'flowline.workspace.v1' ? stored : null; }, setItem(...args) { writes.push(args); }, removeItem(...args) { writes.push(args); } },
    createTemplateStore: () => ({ list: () => [] }), clone: copy, createDiagram, validateDiagram, validateWorkspace, serializeDiagram, download: (blob, extension, name) => downloads.push({blob, extension, name}),
    collab: { resume() {}, hasPending:()=>false },
    cloud: {
      reset() { snapshot = null; }, getRevision: () => snapshot ? 0 : null, hasPending:()=>false,
      async load(value) { loads.push(copy(value)); if (loadError) throw loadError; const result = typeof loaded === 'function' ? await loaded() : loaded; snapshot = copy(result); return { workspace: copy(result) }; },
      enqueue(value) { queued.push(copy(value)); }, async flush() {},
    },
    fetchAccount: async () => { if (accountError) throw accountError; return copy(remote); },
    installAccountPanel() { c.accountUI = { update() {} }; },
    setWorkspaceLock(value, message) { c.workspaceLocked = value; element('#workspace-lock').children = []; element('#workspace-lock').message = message; },
    resetRoom() { c.activeRoom = null; c.roomOpening = null; c.roomRecovery = null; }, captureRoomDraft:()=>copy(c.doc), roomRecovery:null, roomBaseline:null,
    resetDashboard() { c.homeVisible = true; if (c.dashboardReady) { location.search = ''; location.hash = ''; } },
    async routeDashboard(options) { routes.push(options); c.dashboardReady = true; }, resumeAiAfterSignIn() {}, async refreshDashboard() {},
    history() {}, setLibrary() {}, updateChrome() {}, renderInspector() {}, renderCloudSaveStatus() {}, updateRecoveryEntry() {},
    workspaceSnapshot: () => ({ version: 1, documents: copy(c.documents), currentId: c.currentId, templates: copy(c.cloudTemplates) }),
    showModal(html) { modal.open = true; element('#modal-content').innerHTML = html; }, modalHeader: () => '', closeModal() { modal.close(); }, toast: message => notices.push(message),
  });
  const clipboardValues = new Map(), clipboardClears = [];
  const clipboardStore = { getItem: key => clipboardValues.get(key) ?? null, setItem: (key, value) => clipboardValues.set(key, value), removeItem: key => clipboardValues.delete(key) };
  c.graphClipboard = createGraphClipboard({ getSubject: () => c.account?.authenticated && c.account.allowed ? c.account.subject : null, storage: clipboardStore, clipboard: null });
  const clearClipboard = c.graphClipboard.clear;
  c.graphClipboard.clear = subject => { clipboardClears.push(subject); clearClipboard(subject); };
  c.window = { location: { replace: value => redirects.push(value) }, addEventListener:(name, callback)=>listeners.set(name, callback) };
  for (const [from, to] of [
    ['function replaceWorkspace(', 'function accountForNavigation('],
    ['function accountForNavigation(', 'async function signInForAi('],
    ['async function initializeAccount(', "window.addEventListener('beforeunload'"],
    ['function importLocalWorkspace(', 'function importWorkspaceBackup('],
  ]) vm.runInContext(section(from, to), c);
  vm.runInContext(section("window.addEventListener('beforeunload'", "window.addEventListener('online'"), c);
  return { downloads, listeners, c, legacy, stored, reads, writes, loads, redirects, routes, queued, notices, elements, modal, clipboardClears, clipboardStore,
    account(value) { remote = value; }, failAccount(error) { accountError = error; }, failLoad(error) { loadError = error; }, workspace(value) { loaded = value; }, aiResets: () => aiResets,
    retry: () => element('#workspace-lock').children.find(item => item.textContent === '重新确认账号').onclick(),
  };
}

test('startup does not read, render or overwrite legacy browser works before authentication', () => {
  const c = vm.createContext({ createDiagram, localStorage: { getItem() { throw new Error('startup must not read legacy works'); }, setItem() { throw new Error('startup must not write'); } } });
  vm.runInContext(section('let documents = [], currentId', 'let enhancedUI,'), c);
  const state = copy(vm.runInContext('({documents,currentId,doc})', c));
  assert.deepEqual(state.documents, []); assert.equal(state.currentId, null); assert.equal(state.doc.nodes.length, 0);
});

test('anonymous entry redirects to login with its deep link and never enters a workbench', async () => {
  const h = harness('https://flowline.test/?collab=private-link#topic'); h.account({ authenticated: false, allowed: false, signInUrl: '/auth' });
  await h.c.initializeAccount();
  assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.documents), []);
  assert.equal(h.loads.length, 0); assert.equal(h.routes.length, 0);
  assert.equal(new URL(h.redirects[0], h.c.location.origin).searchParams.get('return_to'), '/?collab=private-link#topic');
  assert.deepEqual(h.reads, []); assert.deepEqual(h.writes, []);
});

for (const failure of ['account', 'workspace']) {
  test(`initial ${failure} failure stays empty and locked; retry loads only the new account's empty workspace`, async () => {
    const h = harness();
    if (failure === 'account') h.failAccount(new Error('account offline')); else h.failLoad(new Error('workspace offline'));
    await h.c.initializeAccount();
    assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.documents), []); assert.equal(h.routes.length, 0); assert.equal(h.redirects.length, 0);
    assert.ok(h.elements.get('#workspace-lock').children.some(item => item.textContent === '重新确认账号'));
    h.failAccount(null); h.failLoad(null); await h.retry();
    assert.equal(h.c.workspaceLocked, false); assert.deepEqual(copy(h.c.documents), []); assert.equal(h.c.currentId, null);
    assert.equal(h.c.workspaceMode, 'cloud'); assert.equal(h.c.account.subject, 'new-account'); assert.equal(h.routes.length, 1);
    assert.deepEqual(h.reads, []); assert.deepEqual(h.writes, []); assert.deepEqual(h.queued, []);
  });
}

test('first registered account visit shows zero works and never adopts or persists a browser work', async () => {
  const h = harness(); await h.c.initializeAccount();
  assert.equal(h.c.account.subject, 'new-account'); assert.equal(h.loads.length, 1); assert.equal(h.loads[0].subject, 'new-account');
  assert.deepEqual(copy(h.c.documents), []); assert.equal(h.c.doc.nodes.length, 0); assert.equal(h.c.currentId, null);
  assert.equal(h.c.workspaceLocked, false); assert.equal(h.routes.length, 1);
  assert.deepEqual(h.reads, []); assert.deepEqual(h.writes, []); assert.deepEqual(h.queued, []);
});

test('a changed identity clears the previous works before the new load resolves and remains empty on failure', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  assert.equal(h.c.documents.length, 1);
  h.c.graphClipboard.write({nodes:copy(h.c.doc.nodes),edges:[]});
  assert.equal(h.c.graphClipboard.readLocal().nodes.length, 1);
  const pending = deferred(), started = deferred(); h.account(member('bob')); h.workspace(async () => { started.resolve(); return pending.promise; });
  const refreshing = h.c.refreshAccount(); await started.promise;
  assert.equal(h.c.account.subject, 'bob'); assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.documents), []); assert.equal(h.c.doc.nodes.length, 0);
  assert.ok(h.aiResets() > 0);
  assert.deepEqual(h.clipboardClears, ['alice']);
  assert.equal(createGraphClipboard({getSubject:()=> 'alice',storage:h.clipboardStore,clipboard:null}).readLocal(), null);
  assert.equal(h.c.graphClipboard.readLocal(), null);
  pending.reject(new Error('bob workspace offline')); await assert.rejects(refreshing, /bob workspace offline/);
  assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.documents), []);
  h.workspace(empty()); await h.retry();
  assert.equal(h.c.workspaceLocked, false); assert.deepEqual(copy(h.c.documents), []);
  assert.deepEqual(h.reads, []); assert.deepEqual(h.writes, []);
});

test('session expiration clears private and collaboration state before returning to login', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  h.c.graphClipboard.write({nodes:copy(h.c.doc.nodes),edges:[]});
  h.c.location.search = '?collab=shared-current'; h.c.activeRoom = { id: 'shared-current' };
  h.account({ authenticated: false, allowed: false, signInUrl: '/auth' }); await h.c.refreshAccount();
  assert.equal(h.c.workspaceLocked, true); assert.equal(h.c.activeRoom, null); assert.deepEqual(copy(h.c.documents), []);
  assert.equal(new URL(h.redirects[0], h.c.location.origin).searchParams.get('return_to'), '/?collab=shared-current');
  assert.deepEqual(h.reads, []); assert.deepEqual(h.writes, []);
  assert.deepEqual(h.clipboardClears, ['alice']);
  assert.equal(createGraphClipboard({getSubject:()=> 'alice',storage:h.clipboardStore,clipboard:null}).readLocal(), null);
});

test('a disabled account remains locked without showing browser works and can refresh after recovery', async () => {
  const h = harness(); h.account({ ...member('disabled'), allowed: false, role: 'blocked' }); await h.c.initializeAccount();
  assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.documents), []); assert.equal(h.routes.length, 0); assert.equal(h.loads.length, 0);
  assert.match(h.elements.get('#workspace-lock').message, /已停用/);
  h.account(member('disabled')); await h.retry(); assert.equal(h.c.workspaceLocked, false); assert.deepEqual(copy(h.c.documents), []);
  assert.deepEqual(h.reads, []); assert.deepEqual(h.writes, []);
});

test('legacy browser works are read only for explicit import and remain untouched after confirmation', async () => {
  const h = harness(); await h.c.initializeAccount(); assert.deepEqual(h.reads, []);
  assert.equal(h.c.importLocalWorkspace(), false);
  assert.equal(h.modal.open, true); assert.match(h.elements.get('#modal-content').innerHTML, /1 份文件/);
  assert.equal(h.queued.length, 0); assert.deepEqual(copy(h.c.documents), []);
  await h.elements.get('#confirm-migrate').onclick();
  assert.equal(h.queued.length, 1); assert.equal(h.queued[0].documents[0].id, h.legacy.documents[0].id);
  assert.equal(h.c.documents.length, 1); assert.equal(h.modal.open, false);
  assert.deepEqual(h.writes, []); assert.equal(h.c.localStorage.getItem('flowline.workspace.v1'), h.stored);
});

const recoveryButton = (h, text) => h.elements.get('#workspace-lock').children.find(item => item.textContent === text);
const isUnloadProtected = h => { let prevented = false; h.listeners.get('beforeunload')({ preventDefault() { prevented = true; } }); return prevented; };

for (const type of ['collaboration', 'private', 'AI input']) {
  test(`expired session keeps ${type} only in a locked backup until download, then permits login`, async () => {
    const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
    if (type === 'collaboration') h.c.lostRoomRecovery = { subject: 'alice', diagram: copy(h.c.doc) };
    if (type === 'private') h.c.cloudLocalError = new Error('local backup unavailable');
    if (type === 'AI input') { h.c.aiUI.getDraftBackup = () => '私有 AI 输入'; h.c.aiUI.reset = () => { h.c.aiUI.getDraftBackup = () => null; }; }
    h.account({ authenticated: false, allowed: false, signInUrl: '/auth' }); await h.c.refreshAccount();
    assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.documents), []); assert.deepEqual(h.redirects, []);
    assert.equal(h.c.expiredAccountRecovery.subject, 'alice'); assert.equal(isUnloadProtected(h), true);
    const login = recoveryButton(h, '重新登录'); assert.equal(login.disabled, true); login.onclick(); assert.deepEqual(h.redirects, []);
    await h.c.refreshAccount();
    assert.equal(h.c.expiredAccountRecovery.subject, 'alice'); assert.equal(isUnloadProtected(h), true);
    recoveryButton(h, '下载未同步修改备份').onclick();
    const output = await h.downloads[0].blob.text();
    if (type === 'AI input') { assert.equal(output, '私有 AI 输入'); assert.equal(h.downloads[0].extension, 'txt'); }
    else { const value = JSON.parse(output); assert.equal(type === 'private' ? value.documents[0].nodes[0].label : value.nodes[0].label, '旧浏览器内容，不属于新账号'); }
    assert.equal(recoveryButton(h, '重新登录').disabled, false); assert.equal(isUnloadProtected(h), false);
    recoveryButton(h, '重新登录').onclick(); assert.equal(h.redirects.length, 1); assert.equal(h.c.expiredAccountRecovery, null);
  });
}

test('repeated blocked-account refreshes preserve the original backup and download status', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  h.c.cloudLocalError = new Error('disk full'); h.account({ ...member('alice'), allowed: false, role: 'blocked' });
  await h.c.refreshAccount(); const original = copy(h.c.expiredAccountRecovery.workspace);
  await h.c.refreshAccount(); assert.deepEqual(copy(h.c.expiredAccountRecovery.workspace), original);
  recoveryButton(h, '下载未同步修改备份').onclick(); assert.equal(h.c.expiredAccountRecovery.downloaded, true);
  await h.c.refreshAccount(); assert.deepEqual(copy(h.c.expiredAccountRecovery.workspace), original); assert.equal(h.c.expiredAccountRecovery.downloaded, true);
  assert.equal(recoveryButton(h, '重新登录').disabled, false);
  h.account(member('alice')); h.workspace(empty()); await h.c.refreshAccount();
  assert.equal(h.c.workspaceLocked, true); assert.deepEqual(copy(h.c.expiredAccountRecovery.workspace), original);
  recoveryButton(h, '下载未同步修改备份').onclick(); assert.equal(JSON.parse(await h.downloads.at(-1).blob.text()).documents.length, 1);
});

test('a new unsaved draft invalidates a prior download and another identity cannot use stale backup buttons', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  h.c.expiredAccountRecovery = { subject:'alice', workspace:copy(h.legacy), downloaded:true };
  h.c.doc.nodes[0].label = '下载之后的新修改'; h.c.cloudLocalError = new Error('disk full');
  h.account({ authenticated:false, allowed:false, signInUrl:'/auth' }); await h.c.refreshAccount();
  assert.equal(h.c.expiredAccountRecovery.downloaded, false); assert.equal(recoveryButton(h, '重新登录').disabled, true);
  const backup = recoveryButton(h, '下载未同步修改备份'), login = recoveryButton(h, '重新登录');
  h.account(member('bob')); h.workspace(empty()); await h.c.refreshAccount();
  backup.onclick(); login.onclick(); assert.deepEqual(h.downloads, []); assert.deepEqual(h.redirects, []);
  assert.equal(h.c.expiredAccountRecovery, null); assert.deepEqual(copy(h.c.documents), []); assert.equal(h.c.workspaceLocked, false);
});

for (const outcome of ['resolve', 'reject']) {
  test(`an old room ${outcome} cannot unlock or navigate a different account's pending workspace load`, async () => {
    const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
    const room = deferred(), started = deferred(), workspace = deferred(), loading = deferred(); let closed = 0, navigated = 0;
    h.c.flushBeforeLeaving = async () => true; h.c.collab.load = async () => { started.resolve(); return room.promise; };
    h.c.enterEditor = () => { navigated++; }; h.c.closeModal = () => { closed++; };
    h.c.returnToPrivate = () => { throw new Error('stale request returned to private workspace'); };
    vm.runInContext(section('async function openRoom(', 'async function createRoom('), h.c);
    const opening = h.c.openRoom('alice-room'); await started.promise;
    h.account(member('bob')); h.workspace(async () => { loading.resolve(); return workspace.promise; });
    const refreshing = h.c.refreshAccount(); await loading.promise;
    assert.equal(h.c.workspaceLocked, true); assert.equal(h.c.account.subject, 'bob');
    if (outcome === 'reject') room.reject(new Error('old room failed')); else room.resolve({ room: {id:'alice-room'}, diagram:copy(h.legacy.documents[0]) });
    assert.equal(await opening, false); assert.equal(h.c.workspaceLocked, true); assert.equal(h.c.activeRoom, null);
    assert.equal(closed, 0); assert.equal(navigated, 0); assert.deepEqual(copy(h.c.documents), []);
    workspace.resolve(empty()); await refreshing; assert.equal(h.c.workspaceLocked, false);
  });
}

test('same-account focus recheck keeps a loading room locked until its own completion', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  const pending = deferred(), started = deferred(); h.c.flushBeforeLeaving = async () => true;
  h.c.collab.load = async () => { started.resolve(); return pending.promise; }; h.c.enterEditor = () => {};
  vm.runInContext(section('async function openRoom(', 'async function createRoom('), h.c);
  const opening = h.c.openRoom('same-account-room'); await started.promise; await h.c.refreshAccount();
  assert.equal(h.c.workspaceLocked, true); assert.ok(h.c.roomOpening);
  pending.resolve({room:{id:'same-account-room',role:'editor'},diagram:copy(h.legacy.documents[0])});
  assert.equal(await opening, true); assert.equal(h.c.workspaceLocked, false); assert.equal(h.c.roomOpening, null);
});

test('anonymous then disabled same-identity checks keep the backup and original login return route', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  h.c.location.search = '?doc=original-private'; h.c.cloudLocalError = new Error('disk full');
  h.account({authenticated:false,allowed:false,signInUrl:'/auth'}); await h.c.refreshAccount();
  h.account({...member('alice'),allowed:false,role:'blocked'}); await h.c.refreshAccount();
  assert.equal(h.c.expiredAccountRecovery.workspace.documents.length, 1); assert.equal(h.c.workspaceLocked, true);
  recoveryButton(h, '下载未同步修改备份').onclick(); recoveryButton(h, '重新登录').onclick();
  assert.equal(new URL(h.redirects[0],h.c.location.origin).searchParams.get('return_to'),'/?doc=original-private');
});

test('blocked-to-allowed-to-blocked checks never reload or replace an already captured backup', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  h.c.cloudLocalError = new Error('backup unavailable');
  h.account({...member('alice'),allowed:false,role:'blocked'}); await h.c.refreshAccount();
  const original = copy(h.c.expiredAccountRecovery.workspace), loads = h.loads.length;
  h.account(member('alice')); h.workspace(empty()); await h.c.refreshAccount();
  assert.equal(h.loads.length, loads); assert.deepEqual(copy(h.c.expiredAccountRecovery.workspace), original);
  h.account({...member('alice'),allowed:false,role:'blocked'}); await h.c.refreshAccount();
  assert.equal(h.loads.length, loads); assert.deepEqual(copy(h.c.expiredAccountRecovery.workspace), original);
  assert.equal(h.c.workspaceLocked, true); assert.equal(recoveryButton(h, '重新登录').disabled, true);
  recoveryButton(h, '下载未同步修改备份').onclick();
  assert.deepEqual(JSON.parse(await h.downloads[0].blob.text()), original);
});

test('a cloud identity-loss snapshot captures remaining AI input before a same-account recheck can reset it', async () => {
  const h = harness(); h.account(member('alice')); h.workspace(h.legacy); await h.c.initializeAccount();
  h.c.expiredAccountRecovery = {subject:'alice',workspace:copy(h.legacy),diagram:null,downloaded:false};
  h.c.aiUI.getDraftBackup = () => '尚未提交的AI输入'; h.c.aiUI.reset = () => {h.c.aiUI.getDraftBackup=()=>null;};
  const loads = h.loads.length; h.c.cloud.reset(); await h.c.refreshAccount();
  assert.equal(h.loads.length, loads); assert.equal(h.c.workspaceLocked, true);
  assert.equal(h.c.expiredAccountRecovery.aiText, '尚未提交的AI输入'); assert.deepEqual(copy(h.c.documents), []);
  recoveryButton(h, '下载未同步修改备份').onclick();
  assert.equal(await h.downloads.find(item=>item.extension==='txt').blob.text(),'尚未提交的AI输入');
});
