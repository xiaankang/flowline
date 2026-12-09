import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, clone, validateDiagram } from '../dist/model.js';
import { validateWorkspace } from '../dist/workspace-schema.js';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { instantiateTemplate, createTemplateStore } from '../dist/template-store.js';
import { openDatabase } from '../server/sqlite.mjs';
import { createWorkspaceStorage } from '../server/workspace.mjs';

const source = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const section = (from, to) => {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing application boundary: ${from}`); return source.slice(start, end);
};
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const workspace = (...documents) => ({ version: 1, documents, templates: [], currentId: documents[0]?.id || null });
function deferred() { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; }
const account = { authenticated: true, allowed: true, subject: 'a'.repeat(64), name: 'Alice', role: 'member' };

// Run the application navigation/save handlers with the real cloud queue.
// Browser surfaces are stubs; no copy of the implementation is tested.
async function harness(t, initial = workspace(createDiagram('flow')), { mode = 'cloud', fetchImpl } = {}) {
  initial = validateWorkspace(initial);
  const notices = [], routes = [], writes = [], stored = new Map(), elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { hidden: false, open: false, classList: { add() {}, remove() {}, toggle() {} }, replaceChildren() {} });
    return elements.get(selector);
  };
  let remote = clone(initial), revision = 1, cloud;
  const context = vm.createContext({
    URL, URLSearchParams, AbortSignal, Promise, Map, Set, JSON, Date, queueMicrotask, setTimeout, clearTimeout,
    createDiagram, clone, validateDiagram, validateWorkspace, instantiateTemplate, createTemplateStore,
    account: { ...account }, workspaceMode: mode, workspaceLocked: false, cloudTemplates: [], cloudLocalError: null,
    documents: clone(initial.documents), doc: clone(initial.documents[0] || createDiagram('blank')), currentId: initial.currentId,
    histories: new Map(), activeRoom: null, privateDocId: null, roomRecovery: null, lostRoomRecovery: null,
    homeVisible: true, dashboardEpoch: 0, dashboardNavigation: false, routing: false, pendingRoute: false, dashboardReady: false, newCollectionTarget: null,
    dashboardData: { rooms: [], collections: [], placements: [], loading: false, error: '', notice: '' },
    acceptedRoute: '/', location: { href: 'http://localhost/', pathname: '/', search: '', hash: '' },
    KEY: 'flowline.workspace.v1', TEMPLATE_KEY: 'flowline.templates.v1', storageBlocked: false,
    $: element, $$: () => [],
    document: { title: '', activeElement: null, body: { classList: { add() {}, remove() {}, toggle() {} } } },
    localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => { writes.push({ key, value }); stored.set(key, value); }, removeItem: key => stored.delete(key) },
    dashboardUI: { show() {}, hide() {}, render() {}, reset() {}, getView: () => 'recent' },
    dashboardLibrary: { reset() {}, load: async () => ({ revision: 0, collections: [], placements: [] }), getSnapshot: () => ({ revision: 0, collections: [], placements: [] }) },
    canvas: { doc: null, setDocument(value) { this.doc = value; }, setSelection() {}, cancelAction() {}, setReadOnly() {}, setTool() {} },
    enhancedUI: { suspend() {} }, outlineUI: { hasPending: () => false }, collabUI: { show() {}, update() {} },
    toast: value => notices.push(value), icon: () => '', updateChrome() {}, renderInspector() {}, renderCloudSaveStatus() {}, applyRoomReadOnly() {},
    closeModal() {}, setLibrary() {}, setTool() {}, openEdit() {}, accountUI: { update() {} },
    fetch: async () => response({ rooms: [] }), refreshAccount: async () => context.account,
    setWorkspaceLock(value) { context.workspaceLocked = value; },
    openRoom: async id => { context.activeRoom = { id, name: '协作作品', role: 'editor' }; context.doc = { ...createDiagram('flow'), id }; context.enterEditor(); context.canvas.setDocument(context.doc); return true; },
    flushBeforeLeaving: async () => true,
  });
  const navigate = value => { const next = new URL(value, context.location.href); Object.assign(context.location, { href: next.href, pathname: next.pathname, search: next.search, hash: next.hash }); routes.push(next.pathname + next.search + next.hash); };
  context.window = { history: { replaceState(_state, _name, value) { navigate(value); }, pushState(_state, _name, value) { navigate(value); } } };
  cloud = createCloudWorkspace({ debounceMs: 1000000, autoRetryDelays: [],
    fetchImpl: async (url, init) => {
      if (fetchImpl) return fetchImpl(url, init);
      if (init.method === 'GET') return response({ workspace: remote, revision });
      const body = JSON.parse(init.body); assert.equal(body.expectedRevision, revision);
      remote = clone(body.workspace); revision++; return response({ workspace: remote, revision });
    },
    onIdentityLost() { context.workspaceLocked = true; },
  });
  context.cloud = cloud;
  if (mode === 'cloud') await cloud.load(account);
  else stored.set(context.KEY, JSON.stringify({ version: 1, documents: clone(initial.documents), currentId: initial.currentId }));
  t.after(() => cloud.reset());
  vm.runInContext(section('function history()', 'function toast('), context);
  vm.runInContext(section('function persist()', 'function commit('), context);
  vm.runInContext(section('function commit(', 'async function restore('), context);
  vm.runInContext(section('async function restore(', 'const canvas ='), context);
  vm.runInContext(section('function switchDoc(', 'function applyAiDiagram('), context);
  vm.runInContext(section('function readLocalWorkspace(', 'async function fetchAccount('), context);
  vm.runInContext(section('function dashboardScope()', 'function renderCloudSaveStatus('), context);
  context.doc = context.documents[0] || context.doc; context.history(); context.canvas.setDocument(context.doc);
  return { context, notices, routes, writes, stored, getRemote: () => clone(remote), setRemote: (value, rev) => { remote = clone(value); revision = rev; } };
}

test('late dashboard refresh cannot replace an opened collaboration canvas or silently advance the private base', async t => {
  const old = workspace(createDiagram('flow')), incoming = clone(old); incoming.documents[0].name = '另一窗口的新名称';
  const fetched = deferred(), release = deferred(); let gets = 0;
  const h = await harness(t, old, { fetchImpl: async (_url, init) => {
    assert.equal(init.method, 'GET');
    if (++gets === 1) return response({ workspace: old, revision: 1 });
    fetched.resolve(); await release.promise; return response({ workspace: incoming, revision: 2 });
  } });
  const c = h.context, loading = c.refreshDashboard(); await fetched.promise;
  await c.openRoom(crypto.randomUUID()); const opened = clone(c.doc), room = { ...c.activeRoom };
  release.resolve(); assert.equal(await loading, false);
  assert.deepEqual(clone(c.doc), opened); assert.equal(c.activeRoom.id, room.id); assert.equal(c.canvas.doc.id, room.id); assert.equal(c.homeVisible, false);
  assert.deepEqual(c.cloud.getSnapshot(), old, 'a rejected page refresh must not advance only the cloud base');
  assert.deepEqual(clone(c.documents), old.documents);
});

test('a confirmed rejected dashboard deletion restores the cloud-confirmed original, including the last file', async t => {
  const initial = workspace(createDiagram('mind')); let calls = 0;
  const h = await harness(t, initial, { fetchImpl: async (_url, init) => {
    if (init.method === 'GET') return response({ workspace: initial, revision: 1 });
    calls++; return response({ error: { code: 'trash_full', message: '回收站已满' } }, 413);
  } });
  const c = h.context;
  await assert.rejects(c.dashboardDelete({ kind: 'private', id: initial.documents[0].id }), /回收站|保存/);
  assert.equal(calls, 1); assert.deepEqual(clone(c.documents), initial.documents); assert.equal(c.doc.id, initial.documents[0].id);
  assert.deepEqual(c.cloud.getSnapshot(), initial); assert.equal(c.cloud.hasPending(), false);
  assert.equal(c.cloud.getError(), null); assert.equal(c.homeVisible, true);
});

test('an uncertain dashboard deletion keeps the draft instead of silently replacing it with a stale confirmed copy', async t => {
  const initial = workspace(createDiagram('flow'));
  const h = await harness(t, initial, { fetchImpl: async (_url, init) => {
    if (init.method === 'GET') return response({ workspace: initial, revision: 1 });
    throw new Error('connection interrupted');
  } });
  const c = h.context;
  await assert.rejects(c.dashboardDelete({ kind: 'private', id: initial.documents[0].id }));
  assert.deepEqual(clone(c.documents), []); assert.deepEqual(c.cloud.getSnapshot().documents, []); assert.equal(c.cloud.hasPending(), true);
});

test('same-account refresh preserves unchanged document objects and undo history, invalidating only changed or deleted entries', async t => {
  const a = createDiagram('flow'), b = createDiagram('mind'), h = await harness(t, workspace(a, b)), c = h.context;
  const aObject = c.documents[0], aHistory = c.history(), earlier = clone(aObject); earlier.nodes[0].label = '上一次自己的文字'; aHistory.undo.push(JSON.stringify(earlier));
  c.histories.set(b.id, { snapshot: JSON.stringify(c.documents[1]), undo: ['old peer state'], redo: [] });
  h.setRemote(workspace(clone(a), clone(b)), 2); assert.equal(await c.refreshDashboard(), true);
  assert.equal(c.documents[0], aObject); assert.equal(c.histories.get(a.id), aHistory); assert.equal(aHistory.undo.length, 1);
  const changed = clone(b); changed.name = '另一窗口改名'; h.setRemote(workspace(clone(a), changed), 3); assert.equal(await c.refreshDashboard(), true);
  assert.equal(c.histories.get(a.id), aHistory); assert.equal(c.histories.has(b.id), false); assert.equal(c.documents[1].name, changed.name);
  c.enterEditor(); await c.restore('undo'); await c.cloud.flush();
  assert.equal(c.doc.nodes[0].label, '上一次自己的文字'); assert.equal(h.getRemote().documents[1].name, changed.name);
});

test('real workspace storage normalization preserves undo and redo after creating, saving and reopening a workbench document', async t => {
  const db = openDatabase(':memory:'), storage = createWorkspaceStorage({ db });
  t.after(() => db.close());
  const identity = { subject: account.subject, owner: true, name: 'Alice', email: 'alice@example.test' };
  const request = (url, init = {}) => storage.handle(new Request(new URL(url, 'http://localhost'), {
    ...init, headers: { Origin: 'http://localhost', 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': account.subject, ...init.headers },
  }), { DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: identity });
  const h = await harness(t, workspace(), { fetchImpl: request }), c = h.context;
  assert.equal(await c.createDashboardDocument('blank'), true);
  c.doc.name = '作品集里新建的流程图'; c.commit();
  c.doc.nodes.push(createNode('rect', 120, 140)); c.commit();
  await c.cloud.flush();
  const original = c.doc, localHistory = c.history(), undoBefore = [...localHistory.undo];
  const confirmed = (await (await request('/api/workspace')).json()).workspace;
  assert.notEqual(JSON.stringify(original), JSON.stringify(confirmed.documents[0]), 'fixture reproduces native createNode field-order normalization');
  assert.deepEqual(validateDiagram(original), confirmed.documents[0], 'the saved content is otherwise identical');
  assert.equal(await c.showDashboard(), true);
  await c.switchDoc(original.id);
  assert.equal(c.doc, original); assert.equal(c.history(), localHistory); assert.deepEqual([...c.history().undo], undoBefore);
  await c.restore('undo'); await c.cloud.flush();
  assert.equal(c.doc.nodes.length, 0); assert.equal(c.doc.name, original.name);
  assert.equal((await (await request('/api/workspace')).json()).workspace.documents[0].nodes.length, 0);
  assert.equal(await c.showDashboard(), true); await c.switchDoc(original.id);
  assert.equal(c.history().redo.length, 1, 'returning to the workbench must also retain redo');
  await c.restore('redo'); await c.cloud.flush();
  assert.equal(c.doc.nodes.length, 1);
  const peer = (await (await request('/api/workspace')).json());
  peer.workspace.documents[0].nodes[0].label = '另一窗口真正修改的文字';
  const saved = await request('/api/workspace', { method: 'PUT', body: JSON.stringify({ workspace: peer.workspace, expectedRevision: peer.revision }) });
  assert.equal(saved.status, 200);
  assert.equal(await c.showDashboard(), true); await c.switchDoc(original.id);
  assert.equal(c.doc.nodes[0].label, '另一窗口真正修改的文字');
  assert.equal(c.history().undo.length, 0); assert.equal(c.history().redo.length, 0, 'actual remote content changes must still invalidate local whole-document history');
});

test('an empty home page neither initializes a persisted document nor writes a fabricated currentId', async t => {
  const stored = new Map(), startup = vm.createContext({ KEY: 'flowline.workspace.v1', localStorage: { getItem: key => stored.get(key) ?? null, setItem() { throw new Error('home startup must not write'); } }, createDiagram, validateDiagram });
  vm.runInContext(section('let documents = [], currentId', 'let enhancedUI,'), startup);
  const result = clone(vm.runInContext('({documents,currentId,doc})', startup));
  assert.deepEqual(result.documents, []); assert.equal(result.currentId, null); assert.equal(result.doc.nodes.length, 0);
  const h = await harness(t, workspace(), { mode: 'local' });
  await h.context.routeDashboard({ initial: true });
  assert.equal(h.context.homeVisible, true); assert.deepEqual(clone(h.context.documents), []); assert.equal(h.writes.length, 0); assert.deepEqual(clone(h.context.workspaceSnapshot()), workspace());
});

test('private deep links open only documents of the current workspace and a missing initial link falls back to home', async t => {
  const doc = createDiagram('mind'), h = await harness(t, workspace(doc), { mode: 'local' }), c = h.context;
  Object.assign(c.location, { href: 'http://localhost/?doc=' + doc.id, search: '?doc=' + doc.id });
  await c.routeDashboard({ initial: true });
  assert.equal(c.homeVisible, false); assert.equal(c.doc.id, doc.id); assert.equal(c.location.search, '?doc=' + doc.id);
  const missing = await harness(t, workspace(doc), { mode: 'local' });
  Object.assign(missing.context.location, { href: 'http://localhost/?doc=another-users-id', search: '?doc=another-users-id' });
  await missing.context.routeDashboard({ initial: true });
  assert.equal(missing.context.homeVisible, true); assert.equal(missing.context.location.search, ''); assert.deepEqual(clone(missing.context.documents), [doc]);
  assert.ok(missing.notices.some(message => /不存在|当前空间/.test(message)));
});

test('failed save blocks returning home and preserves the current editor and route', async t => {
  const initial = workspace(createDiagram('flow')), h = await harness(t, initial), c = h.context;
  c.enterEditor(); const before = c.location.href;
  c.flushBeforeLeaving = async () => { throw new Error('当前修改保存失败'); };
  assert.equal(await c.showDashboard(), false);
  assert.equal(c.homeVisible, false); assert.equal(c.location.href, before); assert.equal(c.doc.id, initial.currentId);
  assert.ok(h.notices.includes('当前修改保存失败'));
});

test('late old-account dashboard response cannot repopulate a newly loaded account workspace', async t => {
  const original = workspace(createDiagram('flow')), bobWorkspace = workspace(createDiagram('mind'));
  bobWorkspace.documents[0].name = 'Bob 私人作品';
  const entered = deferred(), release = deferred(); let aliceGets = 0;
  const h = await harness(t, original, { fetchImpl: async (_url, init) => {
    if (init.headers['X-Flowline-Workspace-Owner'] === 'b'.repeat(64)) return response({ workspace: bobWorkspace, revision: 1 });
    if (++aliceGets === 1) return response({ workspace: original, revision: 1 });
    entered.resolve(); await release.promise; return response({ workspace: original, revision: 2 });
  } });
  const c = h.context, loading = c.refreshDashboard(); await entered.promise;
  c.account = { ...account, subject: 'b'.repeat(64), name: 'Bob' }; c.resetDashboard();
  const loaded = await c.cloud.load(c.account); c.adoptDashboardWorkspace(loaded.workspace);
  release.resolve(); assert.equal(await loading, false);
  assert.deepEqual(clone(c.documents), bobWorkspace.documents); assert.deepEqual(c.cloud.getSnapshot(), bobWorkspace); assert.equal(c.doc.name, 'Bob 私人作品');
});

for (const [status, code] of [[401, 'unauthorized'], [403, 'access_blocked'], [409, 'account_changed']]) {
  test(`dashboard refresh identity failure ${status}/${code} locks the app and clears the previous cloud session`, async t => {
    const initial = workspace(createDiagram('mind')); let calls = 0;
    const h = await harness(t, initial, { fetchImpl: async () => ++calls === 1 ? response({ workspace: initial, revision: 1 }) : response({ error: { code } }, status) });
    assert.equal(await h.context.refreshDashboard(), false);
    assert.equal(h.context.workspaceLocked, true); assert.equal(h.context.cloud.getSnapshot(), null);
  });
}

test('collection CAS failure exposes the refreshed client snapshot without retrying the rejected mutation', async t => {
  const h = await harness(t), c = h.context;
  c.dashboardData.collections = [{ id: 'stale', name: '旧集合' }];
  const newest = { collections: [{ id: crypto.randomUUID(), name: '另一窗口的新集合' }], placements: [] };
  c.dashboardLibrary.getSnapshot = () => clone(newest);
  await c.handleDashboardError(Object.assign(new Error('版本冲突'), { code: 'revision_conflict' }));
  assert.deepEqual(clone(c.dashboardData.collections), newest.collections); assert.deepEqual(clone(c.dashboardData.placements), []);
});
