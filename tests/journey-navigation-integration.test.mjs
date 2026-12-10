import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { storeAiSignInDraft, consumeAiSignInDraft, AI_SIGN_IN_DRAFT_KEY } from '../dist/ai-panel.js';
import { createGraphClipboard } from '../dist/graph-clipboard.js';
import { createNode } from '../dist/model.js';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const section = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing application boundary: ${from}`);
  return source.slice(start, end);
};
const copy = value => JSON.parse(JSON.stringify(value));
const signedIn = { authenticated: true, allowed: true, subject: 'journey-alice', role: 'member', signInUrl: '/auth' };
const draft = { mode: 'generate', kind: 'mind', prompt: '整理一份读书计划' };
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { resolve, promise }; };

// Exercise the application's actual orchestration. Only browser widgets and
// transport are adapters; routing, draft transfer and save barriers are real.
function harness(url = 'http://localhost/?doc=private-one') {
  const storage = new Map(), assigned = [], routes = [], shown = [], notices = [], operations = [], requests = [];
  const clipboardValues = new Map(), clipboardClears = [];
  const clipboardStorage = { getItem: key => clipboardValues.get(key) ?? null, setItem: (key, value) => clipboardValues.set(key, value), removeItem: key => clipboardValues.delete(key) };
  const location = {};
  const navigate = value => { const next = new URL(value, location.href || 'http://localhost/'); Object.assign(location, { href: next.href, origin: next.origin, pathname: next.pathname, search: next.search, hash: next.hash }); routes.push(next.pathname + next.search + next.hash); };
  navigate(url);
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal, Promise, JSON, queueMicrotask,
    storeAiSignInDraft, consumeAiSignInDraft, location,
    account: { ...signedIn }, sessionStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    workspaceMode: 'cloud', workspaceLocked: false, cloudLocalError: null, activeRoom: null, roomOpening: null, expiredAccountRecovery: null, roomRecovery: null,
    outlineUI: { hasPending: () => false }, canvas: { cancelAction() { operations.push('cancel-canvas'); } }, enhancedUI: { suspend() { operations.push('finish-edit'); } },
    cloud: { async retry() { operations.push('save-private'); } }, collab: { async flush() { operations.push('save-room'); } },
    commit() { operations.push('commit-private'); }, commitRoom() { operations.push('commit-room'); }, persist: () => true,
    closeModal() { operations.push('close-modal'); },
    returnToPrivate(options) { operations.push(['return-private', copy(options)]); context.activeRoom = null; },
    aiUI: { show: (...args) => shown.push(copy(args)) },
    clone: copy, doc: { id: 'private-one', name: '私人作品', nodes: [], edges: [], kind: 'mind' },
    documents: [{ id: 'private-one', name: '私人作品', nodes: [], edges: [], kind: 'mind' }],
    collabUI: { show(view) { operations.push(['collab-panel', view]); } },
    openRoom: async id => { operations.push(['open-room', id]); context.activeRoom = { id, role: 'owner' }; return true; },
    fetch: async (url, init) => { requests.push({ url, ...init, payload: JSON.parse(init.body) }); return response({ room: { id: 'created-room' } }); },
    dashboardNavigation: false, homeVisible: false, routing: false, pendingRoute: false, dashboardReady: false, acceptedRoute: '/',
    dashboardScope: () => 'cloud:journey-alice', assertDashboardScope() {},
    setHomeChrome: value => { context.homeVisible = value; }, applyRoomReadOnly() {},
    dashboardUI: { show() {} }, refreshDashboard: async () => true,
    switchDoc: async id => { context.doc = context.documents.find(item => item.id === id); context.writeViewRoute('private', id); },
    enterEditor: () => { context.homeVisible = false; context.writeViewRoute('private', context.doc.id); },
    toast: message => notices.push(message),
  });
  context.graphClipboard = createGraphClipboard({ getSubject: () => context.account?.authenticated && context.account.allowed ? context.account.subject : null, storage: clipboardStorage, clipboard: null });
  const clearClipboard = context.graphClipboard.clear;
  context.graphClipboard.clear = subject => { clipboardClears.push(subject); return clearClipboard(subject); };
  context.window = { location: { assign(value) { assigned.push(value); } }, history: { replaceState(_state, _title, value) { navigate(value); }, pushState(_state, _title, value) { navigate(value); } } };
  for (const [from, to] of [
    ['function accountForNavigation()', 'async function fetchAccount('],
    ['async function flushBeforeLeaving()', 'function exportWorkspace('],
    ['async function leaveRoom(', 'async function openRoom('],
    ['async function createRoom(', 'async function recoverRoomCopy('],
    ['function writeViewRoute(', 'function enterEditor('],
    ['async function showDashboard(', 'async function beforeDashboardMutation('],
  ]) vm.runInContext(section(from, to), context);
  return { context, storage, assigned, routes, shown, notices, operations, requests, navigate, clipboardStorage, clipboardClears };
}

test('account sign-in destination follows the current route instead of a stale account response', () => {
  const h = harness(), c = h.context;
  c.account.signInUrl = '/auth?return_to=%2F%3Fdoc%3Dprevious';
  h.navigate('/?collab=current-room#selected-node');
  const value = c.accountForNavigation();
  assert.equal(new URL(value.signInUrl, c.location.origin).searchParams.get('return_to'), '/?collab=current-room#selected-node');
  assert.equal(c.account.signInUrl, '/auth?return_to=%2F%3Fdoc%3Dprevious');
  h.navigate('/');
  assert.equal(new URL(c.accountForNavigation().signInUrl, c.location.origin).searchParams.get('return_to'), '/');
});

test('AI sign-in first saves edits, then carries only the explicit generation prompt and return target', async () => {
  const h = harness('http://localhost/?doc=private-one#topic'), c = h.context;
  c.account = { authenticated: false, allowed: false, signInUrl: '/auth' };
  assert.equal(await c.signInForAi({ ...draft, diagram: { secret: 'not transferred' }, selection: ['private-node'] }), true);
  assert.deepEqual(h.operations, ['cancel-canvas', 'finish-edit', 'commit-private', 'save-private']);
  const login = new URL(h.assigned[0], c.location.origin), target = new URL(login.searchParams.get('return_to'), c.location.origin);
  assert.equal(login.pathname, '/auth'); assert.equal(target.searchParams.get('doc'), 'private-one'); assert.equal(target.searchParams.get('ai'), 'resume'); assert.equal(target.hash, '#topic');
  const stored = JSON.parse(h.storage.get(AI_SIGN_IN_DRAFT_KEY));
  assert.equal(stored.prompt, draft.prompt); assert.equal(stored.kind, 'mind'); assert.equal(stored.diagram, undefined); assert.equal(stored.selection, undefined);
});

test('AI sign-in uses the existing worker provider and preserves the current route for continuation', async () => {
  const h = harness('https://flowline.test/?collab=shared-one#selected-node'), c = h.context;
  c.account = { authenticated: false, allowed: false, signInUrl: '/signin-with-chatgpt?return_to=%2F&provider_hint=existing' };
  const accountLink = new URL(c.accountForNavigation().signInUrl, c.location.origin);
  assert.equal(accountLink.pathname, '/signin-with-chatgpt');
  assert.equal(accountLink.searchParams.get('return_to'), '/?collab=shared-one#selected-node');
  assert.equal(await c.signInForAi(draft), true);
  const login = new URL(h.assigned[0], c.location.origin), target = new URL(login.searchParams.get('return_to'), c.location.origin);
  assert.equal(login.pathname, '/signin-with-chatgpt'); assert.equal(login.searchParams.get('provider_hint'), 'existing');
  assert.equal(target.searchParams.get('collab'), 'shared-one'); assert.equal(target.searchParams.get('ai'), 'resume'); assert.equal(target.hash, '#selected-node');
  assert.equal(JSON.parse(h.storage.get(AI_SIGN_IN_DRAFT_KEY)).prompt, draft.prompt);
});

for (const signInUrl of ['https://identity.example/signin?return_to=%2Fprovider-callback&state=opaque#provider-step', '/custom-provider?return_to=%2Fcallback&state=opaque#provider-step']) {
  test(`AI sign-in leaves an external or unrecognized provider destination intact: ${signInUrl}`, async () => {
    const h = harness('https://flowline.test/?doc=private-one'), c = h.context;
    c.account = { authenticated: false, allowed: false, signInUrl };
    assert.equal(c.accountForNavigation().signInUrl, signInUrl);
    assert.equal(await c.signInForAi(draft), true);
    assert.deepEqual(h.assigned, [signInUrl]);
  });
}

for (const signInUrl of ['javascript:alert(1)', 'data:text/html,login', 'https://name:secret@identity.example/signin', 'http://[invalid', '']) {
  test(`AI sign-in rejects an invalid provider destination without saving or navigating: ${signInUrl}`, async () => {
    const h = harness(), c = h.context;
    c.account = { authenticated: false, allowed: false, signInUrl };
    assert.equal(await c.signInForAi(draft), false);
    assert.deepEqual(h.assigned, []); assert.deepEqual(h.operations, []); assert.equal(h.storage.size, 0);
    assert.match(h.notices.at(-1), /无法获取登录地址/);
  });
}

test('a blocked save or identity change while saving prevents both login navigation and draft transfer', async () => {
  const h = harness(), c = h.context;
  c.workspaceLocked = true; assert.equal(await c.signInForAi(draft), false);
  assert.deepEqual(h.assigned, []); assert.equal(h.storage.size, 0);
  const saving = deferred(); c.workspaceLocked = false; c.cloud.retry = () => saving.promise;
  const pending = c.signInForAi(draft); c.account = { ...signedIn, subject: 'journey-bob' }; saving.resolve();
  assert.equal(await pending, false); assert.deepEqual(h.assigned, []); assert.equal(h.storage.size, 0);
});

for (const failure of ['write', 'getter']) {
  test(`unavailable session storage (${failure}) keeps a generation prompt on the current page`, async () => {
    const h = harness(), c = h.context;
    if (failure === 'getter') Object.defineProperty(c, 'sessionStorage', { configurable: true, get() { throw new Error('storage disabled'); } });
    else c.sessionStorage.setItem = () => { throw new Error('quota exceeded'); };
    assert.equal(await c.signInForAi(draft), false); assert.deepEqual(h.assigned, []);
    assert.match(h.notices.at(-1), /复制你的文字/);
  });
}

for (const url of ['http://localhost/?ai=resume', 'http://localhost/?doc=private-one&ai=resume', 'http://localhost/?doc=missing-browser-work&ai=resume']) {
  test(`initial routing retains the explicit AI continuation, then consumes it once: ${url}`, async () => {
    const h = harness(url), c = h.context;
    storeAiSignInDraft(c.sessionStorage, draft);
    await c.routeDashboard({ initial: true });
    assert.equal(new URL(c.location.href).searchParams.get('ai'), 'resume');
    c.resumeAiAfterSignIn();
    assert.deepEqual(h.shown, [['generate', draft]]); assert.equal(h.storage.size, 0); assert.equal(new URL(c.location.href).searchParams.has('ai'), false);
    c.resumeAiAfterSignIn(); assert.equal(h.shown.length, 1);
  });
}

test('visiting an AI continuation without authentication cannot expose the stored prompt', () => {
  const h = harness('http://localhost/?ai=resume'), c = h.context;
  c.account = { authenticated: false, allowed: false };
  storeAiSignInDraft(c.sessionStorage, draft); c.resumeAiAfterSignIn();
  assert.deepEqual(h.shown, []); assert.equal(h.storage.size, 0); assert.equal(c.location.search, '');
});

test('account navigation flushes and leaves collaboration while preserving the account modal', async () => {
  const h = harness('http://localhost/?collab=shared-one'), c = h.context; c.activeRoom = { id: 'shared-one' };
  assert.equal(await c.flushBeforeLeaving(), true);
  assert.deepEqual(h.operations, ['save-private', 'cancel-canvas', 'finish-edit', 'commit-room', 'save-room', ['return-private', { navigate: false }]]);
  assert.equal(c.activeRoom, null); assert.equal(c.location.search, '?collab=shared-one');
});

test('failed collaboration synchronization leaves both the room and account modal available for recovery', async () => {
  const h = harness(), c = h.context; c.activeRoom = { id: 'shared-one' };
  c.collab.flush = async () => { throw new Error('sync unavailable'); };
  await assert.rejects(c.flushBeforeLeaving(), /sync unavailable/);
  assert.equal(c.activeRoom.id, 'shared-one'); assert.ok(!h.operations.includes('close-modal')); assert.ok(!h.operations.some(item => Array.isArray(item) && item[0] === 'return-private'));
});

test('creating collaboration opens the new room and immediately advances to member invitations', async () => {
  const h = harness(), c = h.context, original = copy(c.doc);
  assert.equal(await c.createRoom({ name: '读书计划协作' }), true);
  assert.deepEqual(h.operations.slice(-2), [['open-room', 'created-room'], ['collab-panel', 'members']]);
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].headers['X-Flowline-Workspace-Owner'], signedIn.subject);
  assert.equal(h.requests[0].payload.diagram.name, '读书计划协作'); assert.deepEqual(copy(c.doc), original);
});

test('a late collaboration creation response cannot open a room or invitation panel for another account', async () => {
  const h = harness(), c = h.context, pending = deferred(), sent = deferred();
  c.fetch = async () => { sent.resolve(); return pending.promise; };
  const creating = c.createRoom(); await sent.promise; c.account = { ...signedIn, subject: 'journey-bob' }; pending.resolve(response({ room: { id: 'created-room' } }));
  await assert.rejects(creating, /账号已切换/);
  assert.ok(!h.operations.some(item => Array.isArray(item) && ['open-room', 'collab-panel'].includes(item[0])));
});

function enableAccountRefresh(h) {
  const c = h.context, modal = { open: true, close() { this.open = false; h.operations.push('close-modal'); } };
  let currentPanel = 'ai-panel';
  const elements = {
    '#modal': modal,
    '#modal-content': { replaceChildren() { currentPanel = null; h.operations.push('clear-modal'); } },
    '.local-note span': { innerHTML: '' },
    '#workspace-lock': { append() {} },
  };
  Object.assign(c, {
    account: { ...signedIn, allowed: false, role: 'pending' }, workspaceMode: 'local', identityTask: null, identityOptions: null, dashboardReady: true,
    lostRoomRecovery: null, clipboard: {}, histories: new Map(), fileFilters: {}, cloudTemplates: [], currentId: 'private-one',
    modelSettingsUI: { reset() {} }, workspaceLibraryUI: { reset() {} }, collabLibraryUI: { reset() {} }, navigationUI: { reset() {} },
    outlineUI: { reset() {} }, templateUI: { reset() {} }, accountUI: { update() {} },
    $: selector => elements[selector],
    document: { createElement: () => ({}) },
    createDiagram: () => ({ id: 'blank', name: '空白流程图', nodes: [], edges: [], kind: 'flow' }),
    resetRoom() { c.activeRoom = null; }, resetDashboard() {}, history() {}, setLibrary() {}, updateChrome() {}, renderInspector() {}, renderCloudSaveStatus() {}, updateRecoveryEntry() {},
    setWorkspaceLock(value) { c.workspaceLocked = value; },
    fetchAccount: async () => ({ ...signedIn }),
  });
  Object.assign(c.canvas, { setFormatPainter() {}, setDocument() {}, setSelection() {} });
  Object.assign(c.enhancedUI, { finishEdit() {}, closeMenus() {} });
  c.aiUI.reset = () => { h.operations.push('reset-ai'); };
  c.collab.resume = () => {};
  Object.assign(c.cloud, { reset() {}, getSnapshot: () => ({}), load: async () => ({ workspace: { documents: copy(c.documents), currentId: 'private-one', templates: [] } }) });
  vm.runInContext(section('function replaceWorkspace(', 'function readLocalWorkspace('), c);
  vm.runInContext(section('async function refreshAccount(', "window.addEventListener('beforeunload'"), c);
  return { modal, keepAiPanel: () => modal.open && currentPanel === 'ai-panel', replacePanel() { currentPanel = 'account-panel'; } };
}

test('same-user approval refresh keeps the explicitly requested AI panel while clearing old workspace state', async () => {
  const h = harness(), c = h.context, ui = enableAccountRefresh(h);
  await c.refreshAccount({ keepAiPanel: ui.keepAiPanel });
  assert.equal(c.account.allowed, true); assert.equal(c.workspaceMode, 'cloud');
  assert.equal(ui.modal.open, true); assert.ok(h.operations.includes('reset-ai'));
  assert.ok(!h.operations.includes('clear-modal')); assert.equal(c.identityTask, null);
});

test('an AI refresh can join an already-running focus refresh without losing its continuation guard', async () => {
  const h = harness(), c = h.context, ui = enableAccountRefresh(h), pending = deferred();
  c.fetchAccount = () => pending.promise;
  const focusRefresh = c.refreshAccount(), explicitRefresh = c.refreshAccount({ keepAiPanel: ui.keepAiPanel });
  pending.resolve({ ...signedIn }); await Promise.all([focusRefresh, explicitRefresh]);
  assert.equal(ui.modal.open, true); assert.ok(!h.operations.includes('clear-modal'));
  assert.equal(c.identityTask, null); assert.equal(c.identityOptions, null);
});

for (const action of ['close', 'replace', 'switch-account']) {
  test(`approval cannot reopen a dismissed or unrelated AI task: ${action}`, async () => {
    const h = harness(), c = h.context;
    c.graphClipboard.write({ nodes: [createNode('rect', 0, 0, { label: 'Alice private copy' })], edges: [] });
    const ui = enableAccountRefresh(h), pending = deferred(), loading = deferred();
    c.cloud.load = async () => { loading.resolve(); return pending.promise; };
    if (action === 'switch-account') c.fetchAccount = async () => ({ ...signedIn, subject: 'journey-bob' });
    const refreshing = c.refreshAccount({ keepAiPanel: ui.keepAiPanel }); await loading.promise;
    if (action === 'close') ui.modal.close();
    if (action === 'replace') ui.replacePanel();
    pending.resolve({ workspace: { documents: copy(c.documents), currentId: 'private-one', templates: [] } }); await refreshing;
    assert.equal(ui.modal.open, false); assert.ok(h.operations.includes('clear-modal'));
    assert.deepEqual(h.shown, []);
    if (action === 'switch-account') {
      assert.deepEqual(h.clipboardClears, ['journey-alice']);
      assert.equal(c.graphClipboard.readLocal(), null);
      assert.equal(createGraphClipboard({ getSubject: () => 'journey-alice', storage: h.clipboardStorage, clipboard: null }).readLocal(), null);
    } else {
      assert.deepEqual(h.clipboardClears, []);
      assert.equal(c.graphClipboard.readLocal().nodes[0].label, 'Alice private copy');
    }
  });
}

test('ordinary same-account refresh does not reset an active AI task or its dialog', async () => {
  const h = harness(), c = h.context, ui = enableAccountRefresh(h); c.account = { ...signedIn }; c.workspaceMode = 'cloud';
  await c.refreshAccount();
  assert.equal(ui.modal.open, true); assert.ok(!h.operations.includes('reset-ai')); assert.ok(!h.operations.includes('clear-modal'));
});

test('a stale dashboard route rejection cannot replace the next identity route or show its error', async () => {
  const h = harness('http://localhost/?collab=old-room'), c = h.context;
  let subject = 'journey-alice', reject; c.dashboardScope = () => subject;
  c.openRoom = () => new Promise((_resolve, fail) => { reject = fail; });
  const routing = c.routeDashboard({initial:true});
  subject = 'journey-bob'; c.account = {...signedIn,subject}; c.pendingRoute = '/?doc=stale-private'; h.navigate('/?doc=bob-private');
  reject(new Error('old Alice room rejected')); await routing;
  assert.equal(c.location.search, '?doc=bob-private'); assert.deepEqual(h.notices, []);
  assert.equal(c.dashboardReady, false); assert.equal(c.pendingRoute, false);
});
