import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { MAX_WORKSPACE_BYTES, validateWorkspace } from '../dist/workspace-schema.js';
import { createDiagram, createNode } from '../dist/model.js';
import { createTemplateStore } from '../dist/template-store.js';

const copy = value => JSON.parse(JSON.stringify(value));
const account = subject => ({ authenticated: true, allowed: true, role: 'member', subject: subject.repeat(64) });
const empty = () => ({ version: 1, documents: [], templates: [], currentId: null });
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const pause = () => new Promise(resolve => setImmediate(resolve));
function workspace(label = '初稿') {
  const diagram = createDiagram('blank'); diagram.nodes = [createNode('rect', 40, 80, { label })];
  return { version: 1, documents: [diagram], templates: [], currentId: diagram.id };
}
function edited(original, label) { const next = copy(original); next.documents[0].nodes[0].label = label; return next; }
function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function harness(t, options = {}) {
  const calls = [], queue = [], statuses = [], identities = [], recoveries = [];
  const cloud = createCloudWorkspace({
    debounceMs: 500, timeoutMs: 20000, autoRetryDelays: [], ...options,
    onStatus: (state, message) => statuses.push({ state, message }), onIdentityLost: (error, recovery) => { identities.push(error); recoveries.push(recovery); },
    fetchImpl: async (url, init) => {
      const call = { url, ...init, payload: init.body ? JSON.parse(init.body) : null }; calls.push(call);
      assert.ok(queue.length, 'No unsolicited network requests');
      const next = queue.shift(); return typeof next === 'function' ? await next(call) : await next;
    },
  });
  t.after(() => cloud.reset());
  const ack = call => response({ workspace: call.payload.workspace, revision: call.payload.expectedRevision + 1 });
  const load = async (value = workspace(), revision = 0, identity = account('a')) => { queue.push(response({ workspace: value, revision })); await cloud.load(identity); return value; };
  return { cloud, calls, queue, statuses, identities, recoveries, ack, load };
}

test('workspace validation permits empty data and checks document/template structure without storage', () => {
  assert.deepEqual(validateWorkspace(empty()), empty()); assert.equal(MAX_WORKSPACE_BYTES, 32 * 1024 * 1024);
  const value = workspace(); let raw = null;
  value.templates = [createTemplateStore({ getItem: () => raw, setItem: (_, data) => { raw = data; } }).save(value.documents[0], { name: '个人模板' })];
  const checked = validateWorkspace(value); value.documents[0].nodes[0].label = '后续编辑';
  assert.notEqual(checked.documents[0].nodes[0].label, value.documents[0].nodes[0].label);
  assert.throws(() => validateWorkspace({ ...empty(), currentId: 'missing' }), error => error.code === 'workspace_invalid');
  assert.throws(() => validateWorkspace({ ...empty(), documents: [checked.documents[0], checked.documents[0]] }), /编号为空或重复/);
  assert.throws(() => validateWorkspace({ ...checked, templates: [{ ...checked.templates[0], kind: 'mind' }] }), /类型.*不一致/);
  assert.throws(() => validateWorkspace({ ...empty(), preferences: {} }), /字段不正确/);
  const owned = workspace(); owned.documents[0].nodes[0].owner_id = 'different';
  assert.throws(() => validateWorkspace(owned), /不能指定账号/);
  owned.documents[0].nodes[0].owner_id = undefined;
  assert.throws(() => validateWorkspace(owned), /不能指定账号/);
});

test('enqueue clones and debounces multiple edits into a single latest snapshot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), initial = await h.load();
  h.cloud.enqueue(edited(initial, '第一稿')); const latest = edited(initial, '第二稿');
  assert.equal(h.cloud.enqueue(latest), true); latest.documents[0].nodes[0].label = '调用者修改引用';
  const read = h.cloud.getSnapshot(); read.documents[0].nodes[0].label = '读者修改引用';
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '第二稿');
  assert.equal(h.cloud.hasPending(), true); h.queue.push(h.ack);
  t.mock.timers.tick(499); await pause(); assert.equal(h.calls.length, 1);
  t.mock.timers.tick(1); await pause(); const saved = await h.cloud.flush();
  assert.equal(h.calls.length, 2); assert.equal(h.calls[1].payload.workspace.documents[0].nodes[0].label, '第二稿');
  assert.equal(saved.revision, 1); assert.equal(h.cloud.hasPending(), false);
  assert.equal(h.statuses.at(-1).state, 'saved');
});

test('flush serializes edits arriving during a save and waits for the newest version', async t => {
  const h = harness(t), initial = await h.load(), first = deferred();
  h.cloud.enqueue(edited(initial, '保存中的修改')); h.queue.push(() => first.promise);
  const flushing = h.cloud.flush(); await pause();
  h.cloud.enqueue(edited(initial, '后续修改')); h.queue.push(h.ack);
  assert.equal(h.calls.length, 2); assert.equal(h.cloud.hasPending(), true);
  first.resolve(h.ack(h.calls[1])); const saved = await flushing;
  assert.equal(saved.workspace.documents[0].nodes[0].label, '后续修改'); assert.equal(saved.revision, 2);
  assert.deepEqual(h.calls.filter(call => call.method === 'PUT').map(call => call.payload.expectedRevision), [0, 1]);
  assert.equal(h.calls.filter(call => call.method === 'PUT').length, 2);
});

test('undoing back to the original during an in-flight write queues a compensating save', async t => {
  const h = harness(t), initial = await h.load(), pending = deferred();
  h.cloud.enqueue(edited(initial, '临时修改')); h.queue.push(() => pending.promise);
  const flushing = h.cloud.flush(); await pause(); h.cloud.enqueue(initial);
  assert.equal(h.cloud.hasPending(), true); h.queue.push(h.ack);
  pending.resolve(h.ack(h.calls[1])); await flushing;
  assert.equal(h.calls.length, 3); assert.equal(h.calls[2].payload.workspace.documents[0].nodes[0].label, '初稿');
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '初稿'); assert.equal(h.cloud.hasPending(), false);
});

test('revision conflicts preserve the latest dirty snapshot and prevent all automatic or manual retries', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), initial = await h.load(workspace(), 7);
  h.cloud.enqueue(edited(initial, '本地修改')); h.queue.push(response({ error: { code: 'revision_conflict' } }, 409));
  await assert.rejects(h.cloud.flush(), error => error.code === 'revision_conflict' && !error.retryable);
  assert.equal(h.cloud.getRevision(), 7); assert.equal(h.cloud.hasPending(), true);
  assert.throws(() => h.cloud.enqueue(edited(initial, '冲突后的编辑')), { code: 'revision_conflict' }); t.mock.timers.tick(30000); await pause();
  await assert.rejects(h.cloud.retry(), error => error.code === 'revision_conflict');
  await assert.rejects(h.cloud.flush(), error => error.code === 'revision_conflict');
  assert.equal(h.calls.length, 2); assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '本地修改');
  assert.equal(h.identities.length, 0);
});

test('network errors halt autosave even after new edits, and explicit retry sends only the latest snapshot', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), initial = await h.load();
  h.cloud.enqueue(edited(initial, '断网前')); h.queue.push(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(h.cloud.flush(), error => error.code === 'network_error' && error.retryable);
  h.cloud.enqueue(edited(initial, '断网后的修改')); t.mock.timers.tick(30000); await pause();
  assert.equal(h.calls.length, 2); assert.equal(h.cloud.hasPending(), true);
  h.queue.push(response({ workspace: initial, revision: 0 }), h.ack, h.ack); const result = await h.cloud.retry();
  assert.equal(result.workspace.documents[0].nodes[0].label, '断网后的修改'); assert.equal(result.revision, 2); assert.equal(h.cloud.hasPending(), false);
});

test('429 permits a manual retry only after Retry-After and never resends automatically', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const h = harness(t), initial = await h.load(); h.cloud.enqueue(edited(initial, '限流前'));
  h.queue.push(new Response(JSON.stringify({ error: { code: 'rate_limited' } }), { status: 429, headers: { 'Retry-After': '2' } }));
  await assert.rejects(h.cloud.flush(), error => error.code === 'rate_limited' && error.retryable);
  assert.equal(h.cloud.getError().retryAt, 102000);
  h.cloud.enqueue(edited(initial, '限流后最新内容'));
  await assert.rejects(h.cloud.retry(), error => error.code === 'rate_limited'); assert.equal(h.calls.length, 2);
  t.mock.timers.tick(2000); await pause(); assert.equal(h.calls.length, 2);
  h.queue.push(response({ workspace: initial, revision: 0 }), h.ack, h.ack); await h.cloud.retry();
  assert.equal(h.calls.at(-1).payload.workspace.documents[0].nodes[0].label, '限流后最新内容'); assert.equal(h.cloud.hasPending(), false);
});

test('storage_unavailable retry reconciles and refuses to overwrite another window', async t => {
  const h = harness(t), initial = await h.load(); h.cloud.enqueue(edited(initial, '等待恢复'));
  h.queue.push(response({ error: { code: 'storage_unavailable' } }, 503));
  await assert.rejects(h.cloud.flush(), error => error.code === 'storage_unavailable' && error.retryable);
  h.queue.push(response({ workspace: edited(initial, '其他窗口的新稿'), revision: 1 }));
  await assert.rejects(h.cloud.retry(), error => error.code === 'revision_conflict' && !error.retryable);
  assert.equal(h.calls.at(-1).method, 'GET'); assert.equal(h.cloud.hasPending(), true);
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '等待恢复');
});

test('request timeout aborts the transport and retains the pending workspace for explicit retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t, { timeoutMs: 50 }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '超时请求')); h.queue.push(() => new Promise(() => {}));
  const flushing = h.cloud.flush(); const failed = assert.rejects(flushing, error => error.code === 'network_timeout' && error.retryable);
  await pause(); t.mock.timers.tick(50); await failed;
  assert.equal(h.calls[1].signal.aborted, true); assert.equal(h.cloud.hasPending(), true);
  h.queue.push(response({ workspace: initial, revision: 0 }), h.ack, h.ack); await h.cloud.retry(); assert.equal(h.cloud.hasPending(), false);
});

for (const [status, code] of [[401, 'unauthorized'], [403, 'blocked'], [409, 'account_changed']]) {
  test(`${status} ${code} clears identity-bound state and never writes with a new account header`, async t => {
    const h = harness(t), initial = await h.load();
    h.cloud.enqueue(edited(initial, '身份失效前')); h.queue.push(response({ error: { code } }, status));
    await assert.rejects(h.cloud.flush());
    assert.equal(h.identities.length, 1); assert.equal(h.cloud.getSnapshot(), null); assert.equal(h.cloud.getRevision(), null); assert.equal(h.cloud.hasPending(), false);
    assert.equal(h.calls[1].headers['X-Flowline-Workspace-Owner'], account('a').subject);
    assert.equal(h.calls[1].credentials, 'same-origin'); assert.equal(h.calls[1].redirect, 'error');
    assert.throws(() => h.cloud.enqueue(initial), error => error.code === 'workspace_not_loaded');
  });
}

test('reset and a later account load prevent a late successful save from touching new data or status', async t => {
  const h = harness(t), first = await h.load(), pending = deferred();
  h.cloud.enqueue(edited(first, '账号 A 的内容')); h.queue.push(() => pending.promise);
  const oldFlush = h.cloud.flush(); const oldResult = oldFlush.catch(error => error); await pause();
  h.cloud.reset(); assert.equal(h.cloud.getSnapshot(), null); assert.equal(h.cloud.hasPending(), false);
  const second = workspace('账号 B 的内容'); await h.load(second, 4, account('b')); const statuses = copy(h.statuses);
  pending.resolve(h.ack(h.calls[1])); const error = await oldResult; await pause();
  assert.equal(error.name, 'AbortError'); assert.equal(error.code, 'cancelled');
  assert.deepEqual(h.cloud.getSnapshot(), validateWorkspace(second)); assert.equal(h.cloud.getRevision(), 4);
  assert.deepEqual(h.statuses, statuses); assert.equal(h.identities.length, 0);
  assert.equal(h.calls[1].headers['X-Flowline-Workspace-Owner'], account('a').subject);
  assert.equal(h.calls[2].headers['X-Flowline-Workspace-Owner'], account('b').subject);
});

test('a late load cannot expose an older account after a new load has succeeded', async t => {
  const h = harness(t), pending = deferred(); h.queue.push(() => pending.promise);
  const old = h.cloud.load(account('a')).catch(error => error); await pause();
  const second = workspace('B'); await h.load(second, 2, account('b')); const statuses = copy(h.statuses);
  pending.resolve(response({ workspace: workspace('A'), revision: 20 })); assert.equal((await old).code, 'cancelled'); await pause();
  assert.deepEqual(h.cloud.getSnapshot(), validateWorkspace(second)); assert.equal(h.cloud.getRevision(), 2); assert.deepEqual(h.statuses, statuses);
});

test('invalid or empty successful responses never become a writable workspace', async t => {
  for (const body of [null, {}, { workspace: empty(), revision: -1 }, { workspace: { ...empty(), currentId: 'unknown' }, revision: 0 }]) {
    const h = harness(t); h.queue.push(response(body));
    await assert.rejects(h.cloud.load(account('a')), error => error.code === 'invalid_response');
    assert.equal(h.cloud.getSnapshot(), null); assert.throws(() => h.cloud.enqueue(empty()), /尚未加载/);
  }
  const h = harness(t); h.queue.push(new Response('', { status: 200 }));
  await assert.rejects(h.cloud.load(account('a')), error => error.code === 'invalid_response');
  await h.load(empty(), 0); assert.deepEqual(h.cloud.getSnapshot(), empty()); assert.equal(h.cloud.hasPending(), false);
});

test('invalid save acknowledgements retain edits and cannot advance the local revision', async t => {
  const h = harness(t), initial = await h.load(); h.cloud.enqueue(edited(initial, '待确认修改'));
  h.queue.push(response({ workspace: empty(), revision: 0 }));
  await assert.rejects(h.cloud.flush(), error => error.code === 'invalid_response');
  assert.equal(h.cloud.getRevision(), 0); assert.equal(h.cloud.hasPending(), true);
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '待确认修改');
  await assert.rejects(h.cloud.retry(), error => error.code === 'invalid_response');
});

test('UTF-8 size checks are synchronous, leave pending state intact and never access localStorage', async t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('localStorage must not be touched'); } });
  t.after(() => { if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor); else delete globalThis.localStorage; });
  const h = harness(t), initial = await h.load(); h.cloud.enqueue(edited(initial, '允许的内容'));
  const oversized = copy(initial); oversized.documents[0].nodes = Array.from({ length: 200 }, () => createNode('rect', 0, 0, { label: '字'.repeat(4000) }));
  assert.throws(() => h.cloud.enqueue(oversized), error => error.code === 'document_too_large');
  const largeAccount = copy(initial);
  largeAccount.documents = Array.from({ length: 32 }, (_, index) => ({ ...copy(initial.documents[0]), id: `large-${index}`, nodes: Array.from({ length: 90 }, () => createNode('rect', 0, 0, { label: '字'.repeat(4000) })) }));
  largeAccount.currentId = largeAccount.documents[0].id;
  assert.throws(() => h.cloud.enqueue(largeAccount), error => error.code === 'workspace_too_large');
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '允许的内容');
  h.queue.push(h.ack); await h.cloud.flush(); assert.equal(h.cloud.getRevision(), 1);
});

function draftMemory() {
  const values = new Map();
  return { values, read: subject => values.has(subject) ? copy(values.get(subject)) : null,
    write: (subject, value) => { values.set(subject, copy(value)); }, remove: subject => { values.delete(subject); } };
}

test('a committed PUT with lost response is recognized without duplicate revision or false conflict', async t => {
  const h = harness(t), initial = await h.load(workspace(), 3), next = edited(initial, '服务端已保存');
  h.cloud.enqueue(next); h.queue.push(() => { throw new TypeError('response lost'); });
  await assert.rejects(h.cloud.flush(), { code: 'network_error' });
  h.queue.push(response({ workspace: next, revision: 4 }));
  await h.cloud.retry();
  assert.equal(h.calls.filter(call => call.method === 'PUT').length, 1);
  assert.equal(h.cloud.getRevision(), 4); assert.equal(h.cloud.hasPending(), false);
  assert.ok(h.cloud.getSaveState().lastSavedAt); assert.equal(h.cloud.getSaveState().state, 'saved');
});

test('reconciling a lost committed response saves newer edits with the recovered revision', async t => {
  const h = harness(t), initial = await h.load(workspace(), 3), sent = edited(initial, '已提交'), latest = edited(initial, '继续编辑');
  h.cloud.enqueue(sent); h.queue.push(() => { throw new TypeError('response lost'); });
  await assert.rejects(h.cloud.flush()); h.cloud.enqueue(latest);
  h.queue.push(response({ workspace: sent, revision: 4 }), h.ack);
  await h.cloud.retry();
  assert.equal(h.calls.at(-1).payload.expectedRevision, 4);
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '继续编辑');
  assert.equal(h.cloud.getRevision(), 5);
});

test('Undo during a timed-out committed PUT remains pending and persists the compensating edit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t, { timeoutMs: 50 }), initial = await h.load(), sent = edited(initial, '已被撤销的修改');
  h.cloud.enqueue(sent); h.queue.push(() => new Promise(() => {}));
  const pending = h.cloud.flush(); const failed = assert.rejects(pending, { code: 'network_timeout' });
  await pause(); h.cloud.enqueue(initial); t.mock.timers.tick(50); await failed;
  assert.equal(h.cloud.hasPending(), true);
  h.queue.push(response({ workspace: sent, revision: 1 }), h.ack);
  await h.cloud.retry();
  assert.equal(h.calls.at(-1).payload.expectedRevision, 1);
  assert.deepEqual(h.calls.at(-1).payload.workspace, initial);
  assert.equal(h.cloud.getRevision(), 2); assert.equal(h.cloud.hasPending(), false);
});

test('Undo after timeout fences a possibly late PUT even when a fresh GET still returns the base', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = draftMemory(), h = harness(t, { timeoutMs: 50, draftStore: store }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '延迟提交')); h.queue.push(() => new Promise(() => {}));
  const pending = h.cloud.flush(), failed = assert.rejects(pending);
  await pause(); h.cloud.enqueue(initial); t.mock.timers.tick(50); await failed;
  h.queue.push(response({ workspace: initial, revision: 0 }), call => {
    assert.equal(store.read(account('a').subject).sent.revision, 0);
    assert.deepEqual(call.payload.workspace, initial); return h.ack(call);
  });
  await h.cloud.retry();
  assert.equal(h.calls.filter(call => call.method === 'PUT').length, 2);
  assert.equal(h.cloud.getRevision(), 1); assert.equal(h.cloud.hasPending(), false);
  assert.equal(store.read(account('a').subject), null);
});

test('bounded automatic retries reconcile first and stop after their configured attempts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const h = harness(t, { autoRetryDelays: [100, 200] }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '重试内容')); h.queue.push(response({}, 502));
  await assert.rejects(h.cloud.flush(), error => error.retryable);
  assert.equal(h.cloud.getSaveState().retryAt, 10100);
  h.queue.push(response({}, 503)); t.mock.timers.tick(100); await pause();
  assert.equal(h.cloud.getSaveState().retryAt, 10300);
  h.queue.push(response({}, 504)); t.mock.timers.tick(200); await pause();
  assert.equal(h.cloud.getSaveState().retryAt, 0); assert.equal(h.cloud.hasPending(), true);
  t.mock.timers.tick(60000); await pause(); assert.equal(h.calls.length, 4);
  assert.deepEqual(h.calls.map(call => call.method), ['GET', 'PUT', 'GET', 'GET']);
});

test('automatic retry honors Retry-After and resumes saving the newest edit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 100000 });
  const h = harness(t, { autoRetryDelays: [100] }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '第一版'));
  h.queue.push(new Response('{}', { status: 429, headers: { 'Retry-After': '2' } }));
  await assert.rejects(h.cloud.flush()); h.cloud.enqueue(edited(initial, '限流后的最新版'));
  assert.equal(h.cloud.getSaveState().retryAt, 102000);
  t.mock.timers.tick(1999); await pause(); assert.equal(h.calls.length, 2);
  h.queue.push(response({ workspace: initial, revision: 0 }), h.ack, h.ack);
  t.mock.timers.tick(1); await pause();
  assert.equal(h.cloud.hasPending(), false);
  assert.equal(h.calls.at(-1).payload.workspace.documents[0].nodes[0].label, '限流后的最新版');
});

test('reset cancels scheduled retry and cannot send old data using a new account', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const store = draftMemory(), h = harness(t, { autoRetryDelays: [100], draftStore: store }), initial = await h.load();
  h.cloud.enqueue(edited(initial, 'A未同步稿')); h.queue.push(() => { throw new TypeError('offline'); });
  await assert.rejects(h.cloud.flush()); h.cloud.reset();
  await h.load(workspace('B已保存'), 4, account('b'));
  t.mock.timers.tick(10000); await pause();
  assert.equal(h.calls.length, 3); assert.equal(h.cloud.hasPending(), false);
  assert.ok(store.read(account('a').subject)); assert.equal(store.read(account('b').subject), null);
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, 'B已保存');
});

test('tab draft survives reset and restores only after authenticated cloud load before autosave', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load(workspace(), 4);
  const latest = edited(initial, '刷新前尚未发出的稿'); h.cloud.enqueue(latest); h.cloud.reset();
  h.queue.push(response({ workspace: initial, revision: 4 }));
  const restored = await h.cloud.load(account('a'));
  assert.equal(restored.recovery.recovered, true); assert.equal(h.cloud.hasPending(), true);
  assert.deepEqual(restored.workspace, latest); assert.equal(h.cloud.getSaveState().backupAvailable, true);
  h.queue.push(h.ack); await h.cloud.flush();
  assert.equal(store.read(account('a').subject), null); assert.equal(h.cloud.getSaveState().backupAvailable, false);
});

test('refresh recovers an uncertain committed PUT and continues with newer local edits', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load(workspace(), 4), sent = edited(initial, '已提交稿');
  h.cloud.enqueue(sent); h.queue.push(() => { throw new TypeError('lost response'); });
  await assert.rejects(h.cloud.flush()); const latest = edited(initial, '后续稿'); h.cloud.enqueue(latest); h.cloud.reset();
  h.queue.push(response({ workspace: sent, revision: 5 })); const restored = await h.cloud.load(account('a'));
  assert.deepEqual(restored.workspace, latest); assert.equal(restored.revision, 5);
  h.queue.push(h.ack); await h.cloud.flush(); assert.equal(h.cloud.getRevision(), 6);
});

test('refresh after in-flight Undo preserves the unknown-write fence even when remote is still the base', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '可能晚到的稿')); h.queue.push(() => { throw new TypeError('lost response'); });
  await assert.rejects(h.cloud.flush()); h.cloud.enqueue(initial); h.cloud.reset();
  h.queue.push(response({ workspace: initial, revision: 0 })); await h.cloud.load(account('a'));
  assert.equal(h.cloud.hasPending(), true);
  h.queue.push(response({ workspace: initial, revision: 0 }), h.ack); await h.cloud.flush(); assert.equal(h.cloud.getRevision(), 1);
});

test('conflicting draft loads cloud content without overwriting and remains exportable until explicit discard', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load(), latest = edited(initial, '我的未同步稿');
  h.cloud.enqueue(latest); h.cloud.reset(); const other = edited(initial, '其他窗口云端稿');
  h.queue.push(response({ workspace: other, revision: 1 })); const result = await h.cloud.load(account('a'));
  assert.deepEqual(result.workspace, other); assert.equal(result.recovery.conflict, true);
  assert.deepEqual(h.cloud.getRecovery(), latest); assert.equal(h.cloud.hasPending(), true);
  assert.throws(() => h.cloud.enqueue(edited(other, '不能抹掉草稿')), { code: 'revision_conflict' });
  await assert.rejects(h.cloud.retry(), { code: 'revision_conflict' });
  h.queue.push(response({ workspace: edited(other, '更新后的云端稿'), revision: 2 }));
  const chosen = await h.cloud.discardRecovery();
  assert.equal(chosen.workspace.documents[0].nodes[0].label, '更新后的云端稿');
  assert.equal(h.cloud.getRecovery(), null); assert.equal(h.cloud.hasPending(), false); assert.equal(store.values.size, 0);
});

test('failed conflict discard preserves the draft and never enables an automatic overwrite', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '保留的稿')); h.cloud.reset();
  h.queue.push(response({ workspace: edited(initial, '其他稿'), revision: 1 })); await h.cloud.load(account('a'));
  h.queue.push(() => { throw new TypeError('offline'); });
  await assert.rejects(h.cloud.discardRecovery());
  assert.equal(h.cloud.getSaveState().conflict, true); assert.equal(h.cloud.getRecovery().documents[0].nodes[0].label, '保留的稿');
  await assert.rejects(h.cloud.flush(), { code: 'revision_conflict' }); assert.equal(store.values.size, 1);
});

test('draft write failures do not stop saving or claim backup availability', async t => {
  const h = harness(t, { draftStore: { read: () => null, write: () => { throw new Error('quota'); }, remove: () => {} } });
  const initial = await h.load(); h.cloud.enqueue(edited(initial, '仍能保存'));
  assert.equal(h.cloud.getSaveState().backupAvailable, false); assert.ok(h.cloud.getSaveState().backupError);
  h.queue.push(h.ack); await h.cloud.flush(); assert.equal(h.cloud.hasPending(), false); assert.equal(h.cloud.getRevision(), 1);
});

test('another account or corrupt draft cannot expose data or interfere with its authenticated workspace', async t => {
  const foreign = workspace('A私有稿');
  const h = harness(t, { draftStore: { read: () => ({ version: 1, subject: account('a').subject, revision: 0, base: foreign, latest: foreign, sent: null }), write: () => {}, remove: () => {} } });
  const own = workspace('B私有稿'); await h.load(own, 0, account('b'));
  assert.deepEqual(h.cloud.getSnapshot(), own); assert.equal(h.cloud.getRecovery(), null);
  assert.equal(h.cloud.getSaveState().backupAvailable, false); assert.ok(h.cloud.getSaveState().backupError);
});

test('a successful but mismatched payload acknowledgement never replaces the pending local edit', async t => {
  const h = harness(t), initial = await h.load(), latest = edited(initial, '原样应被保存'); h.cloud.enqueue(latest);
  h.queue.push(response({ workspace: edited(initial, '错误回包'), revision: 1 }));
  await assert.rejects(h.cloud.flush(), { code: 'invalid_response' });
  assert.deepEqual(h.cloud.getSnapshot(), latest); assert.equal(h.cloud.getRevision(), 0); assert.equal(h.cloud.hasPending(), true);
});

test('a late original PUT winning the fence race is reconciled and Undo is saved without a false conflict', async t => {
  const h = harness(t), initial = await h.load(), sent = edited(initial, '旧写抢先完成');
  h.cloud.enqueue(sent); h.queue.push(() => { throw new TypeError('lost response'); }); await assert.rejects(h.cloud.flush());
  h.cloud.enqueue(initial);
  h.queue.push(response({ workspace: initial, revision: 0 }), response({ error: { code: 'revision_conflict' } }, 409), response({ workspace: sent, revision: 1 }), h.ack);
  await h.cloud.retry();
  assert.deepEqual(h.calls.map(call => call.method), ['GET', 'PUT', 'GET', 'PUT', 'GET', 'PUT']);
  assert.deepEqual(h.calls.at(-1).payload.workspace, initial); assert.equal(h.calls.at(-1).payload.expectedRevision, 1);
  assert.equal(h.cloud.getRevision(), 2); assert.equal(h.cloud.hasPending(), false); assert.equal(h.cloud.getSaveState().conflict, false);
});

test('a different window winning the fence race produces a real conflict without overwriting it', async t => {
  const h = harness(t), initial = await h.load();
  h.cloud.enqueue(edited(initial, '我的稿')); h.queue.push(() => { throw new TypeError('lost response'); }); await assert.rejects(h.cloud.flush());
  h.queue.push(response({ workspace: initial, revision: 0 }), response({ error: { code: 'revision_conflict' } }, 409), response({ workspace: edited(initial, '其他人的稿'), revision: 1 }));
  await assert.rejects(h.cloud.retry(), { code: 'revision_conflict' });
  assert.equal(h.calls.at(-1).method, 'GET'); assert.equal(h.cloud.getSaveState().conflict, true);
  assert.equal(h.cloud.getRecovery().documents[0].nodes[0].label, '我的稿');
});

test('a lost fence acknowledgement is resolved from the advanced base revision without a duplicate write', async t => {
  const h = harness(t), initial = await h.load();
  h.cloud.enqueue(edited(initial, '未知提交')); h.queue.push(() => { throw new TypeError('lost response'); }); await assert.rejects(h.cloud.flush());
  h.cloud.enqueue(initial); h.queue.push(response({ workspace: initial, revision: 0 }), () => { throw new TypeError('fence response lost'); });
  await assert.rejects(h.cloud.retry());
  h.queue.push(response({ workspace: initial, revision: 1 })); await h.cloud.retry();
  assert.equal(h.cloud.getRevision(), 1); assert.equal(h.cloud.hasPending(), false);
  assert.equal(h.calls.filter(call => call.method === 'PUT').length, 2);
});

test('refresh during the CAS fence retains the original sent evidence and the latest intended edit', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load(), sent = edited(initial, '原PUT'), latest = edited(initial, '最新意图');
  h.cloud.enqueue(sent); h.queue.push(() => { throw new TypeError('lost response'); }); await assert.rejects(h.cloud.flush());
  h.cloud.enqueue(latest); const fence = deferred();
  h.queue.push(response({ workspace: initial, revision: 0 }), () => fence.promise);
  const retry = h.cloud.retry(), interrupted = assert.rejects(retry, { code: 'cancelled' }); await pause();
  const stored = store.read(account('a').subject);
  assert.deepEqual(stored.sent.workspace, sent); assert.deepEqual(stored.latest, latest);
  h.cloud.reset(); await interrupted;
  h.queue.push(response({ workspace: sent, revision: 1 })); await h.cloud.load(account('a'));
  h.queue.push(h.ack); await h.cloud.flush();
  assert.equal(h.cloud.getRevision(), 2); assert.deepEqual(h.cloud.getSnapshot(), latest);
  fence.resolve(response({ error: { code: 'revision_conflict' } }, 409)); await pause();
  assert.equal(h.cloud.getRevision(), 2); assert.equal(h.cloud.hasPending(), false);
});

test('corrupt draft evidence and warning survive later edits and a successful cloud save', async t => {
  const corrupt = { version: 1, subject: account('a').subject, revision: -1, latest: 'broken' };
  let stored = copy(corrupt), writes = 0, removes = 0;
  const h = harness(t, { draftStore: { read: () => stored, write: (_, value) => { writes++; stored = value; }, remove: () => { removes++; stored = null; } } });
  const initial = await h.load(); assert.ok(h.cloud.getSaveState().backupError);
  h.cloud.enqueue(edited(initial, '仍保存到云端')); h.queue.push(h.ack); await h.cloud.flush();
  assert.equal(writes, 0); assert.equal(removes, 0); assert.deepEqual(stored, corrupt);
  assert.ok(h.cloud.getSaveState().backupError); assert.equal(h.cloud.getSaveState().backupAvailable, false); assert.equal(h.cloud.hasPending(), false);
});

test('identity loss while reconciling aborts recovery and preserves no readable private memory', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load();
  h.cloud.enqueue(edited(initial, 'A的未同步稿')); h.queue.push(() => { throw new TypeError('lost response'); }); await assert.rejects(h.cloud.flush());
  h.queue.push(response({ error: { code: 'unauthorized' } }, 401)); await assert.rejects(h.cloud.retry());
  assert.equal(h.cloud.getSnapshot(), null); assert.equal(h.cloud.getRecovery(), null); assert.equal(h.cloud.getRevision(), null);
  assert.equal(h.identities.length, 1); assert.ok(store.read(account('a').subject));
});

test('asynchronous draft writes report durable availability only for the latest active generation', async t => {
  const writes = [], store = { read: async () => null, write: () => { const task = deferred(); writes.push(task); return task.promise; }, remove: async () => true };
  const h = harness(t, { draftStore: store }), initial = await h.load();
  h.cloud.enqueue(edited(initial, '第一稿')); h.cloud.enqueue(edited(initial, '第二稿'));
  assert.equal(h.cloud.getSaveState().backupPending, true); assert.equal(h.cloud.getSaveState().backupAvailable, false);
  writes[0].resolve(true); await pause();
  assert.equal(h.cloud.getSaveState().backupPending, true); assert.equal(h.cloud.getSaveState().backupAvailable, false);
  writes[1].resolve(true); await h.cloud.awaitBackup();
  assert.equal(h.cloud.getSaveState().backupPending, false); assert.equal(h.cloud.getSaveState().backupAvailable, true);
  h.cloud.enqueue(edited(initial, '第三稿')); h.cloud.reset();
  await h.load(workspace('其他账号'), 0, account('b'));
  writes[2].resolve(false); await pause();
  assert.equal(h.cloud.getSaveState().backupError, null); assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '其他账号');
});

test('asynchronous draft load cannot reveal an account after an identity switch', async t => {
  const pending = deferred(), reads = [];
  const store = { read: subject => { reads.push(subject); return reads.length === 1 ? pending.promise : Promise.resolve(null); }, write: async () => true, remove: async () => true };
  const h = harness(t, { draftStore: store }), initial = workspace('甲的私有内容');
  h.queue.push(response({ workspace: initial, revision: 0 }));
  const first = h.cloud.load(account('a')); const rejected = assert.rejects(first, error => error.name === 'AbortError'); await pause();
  await h.load(workspace('乙的私有内容'), 0, account('b'));
  pending.resolve({ version: 1, subject: account('a').subject, revision: 0, base: initial, latest: edited(initial, '甲的私有草稿'), sent: null });
  await rejected;
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '乙的私有内容'); assert.equal(h.cloud.getSaveState().backupError, null);
});

test('asynchronous backup failure is surfaced but never blocks cloud persistence', async t => {
  const h = harness(t, { draftStore: { read: async () => null, write: async () => { throw new Error('quota'); }, remove: async () => true } });
  const initial = await h.load(); h.cloud.enqueue(edited(initial, '仍可云端保存')); await h.cloud.awaitBackup();
  assert.equal(h.cloud.getSaveState().backupAvailable, false); assert.ok(h.cloud.getSaveState().backupError);
  h.queue.push(h.ack); await h.cloud.flush(); await h.cloud.awaitBackup();
  assert.equal(h.cloud.hasPending(), false); assert.equal(h.cloud.getSaveState().backupError, null);
});

test('explicitly rejected deletion stays recoverable until discarded, then restores confirmed data and unblocks future saves', async t => {
  const store = draftMemory(), h = harness(t, { draftStore: store }), initial = await h.load(workspace('回收站满时保留文件'), 7);
  h.cloud.enqueue(empty()); h.queue.push(response({ error: { code: 'trash_full', message: '回收站已满' } }, 413));
  await assert.rejects(h.cloud.flush(), error => error.code === 'trash_full');
  assert.equal(h.cloud.getError().discardable, true); assert.equal(h.cloud.hasPending(), true);
  assert.deepEqual(store.read(account('a').subject).latest, empty());
  assert.deepEqual(store.read(account('a').subject).base, initial);
  const calls = h.calls.length, restored = h.cloud.discardRejected();
  assert.deepEqual(restored.workspace, initial); assert.equal(restored.revision, 7);
  assert.equal(h.calls.length, calls); assert.equal(h.cloud.getError(), null); assert.equal(h.cloud.hasPending(), false);
  assert.equal(store.read(account('a').subject), null);
  h.cloud.enqueue(edited(initial, '恢复后仍能修改保存')); h.queue.push(h.ack); await h.cloud.flush();
  assert.equal(h.cloud.getRevision(), 8);
});

test('discarding a rejected save cannot erase edits queued after that request started', async t => {
  const h = harness(t), initial = await h.load(), pending = deferred();
  h.cloud.enqueue(empty()); h.queue.push(() => pending.promise);
  const saving = h.cloud.flush(); await pause();
  const newer = edited(initial, '请求后新增内容'); h.cloud.enqueue(newer);
  pending.resolve(response({ error: { code: 'trash_full', message: '回收站已满' } }, 413));
  await assert.rejects(saving);
  assert.equal(h.cloud.getError().discardable, false);
  assert.throws(() => h.cloud.discardRejected(), error => error.code === 'rejection_not_discardable');
  assert.deepEqual(h.cloud.getSnapshot(), newer); assert.equal(h.cloud.hasPending(), true);
});

for (const [name, reply] of [
  ['network uncertainty', () => { throw new TypeError('offline'); }],
  ['CAS conflict', response({ error: { code: 'revision_conflict' } }, 409)],
  ['unknown response', response({ error: { code: 'unexpected_provider_error' } }, 413)],
]) test(`discardRejected preserves ${name} and its draft`, async t => {
  const h = harness(t), initial = await h.load(), latest = edited(initial, '不得丢弃');
  h.cloud.enqueue(latest); h.queue.push(reply); await assert.rejects(h.cloud.flush());
  assert.equal(h.cloud.getError().discardable, false);
  assert.throws(() => h.cloud.discardRejected(), error => error.code === 'rejection_not_discardable');
  assert.deepEqual(h.cloud.getSnapshot(), latest); assert.equal(h.cloud.hasPending(), true);
});

test('a rejected CAS fence cannot authorize discarding the original uncertain write', async t => {
  const h = harness(t), initial = await h.load(), latest = edited(initial, '可能已经保存');
  h.cloud.enqueue(latest); h.queue.push(() => { throw new TypeError('lost response'); }); await assert.rejects(h.cloud.flush());
  h.queue.push(response({ workspace: initial, revision: 0 }));
  h.queue.push(response({ error: { code: 'workspace_invalid', message: 'fence rejected' } }, 400));
  await assert.rejects(h.cloud.retry(), error => error.code === 'workspace_invalid');
  assert.equal(h.cloud.getError().discardable, false);
  assert.throws(() => h.cloud.discardRejected(), error => error.code === 'rejection_not_discardable');
  assert.deepEqual(h.cloud.getSnapshot(), latest); assert.equal(h.cloud.hasPending(), true);
});

test('home refresh adopts newer saved files without a write and keeps the session usable', async t => {
  const h = harness(t), initial = await h.load(workspace(), 3), remote = edited(initial, '另一窗口的修改');
  h.queue.push(response({ workspace: remote, revision: 4 }));
  const refreshed = await h.cloud.refresh();
  assert.equal(refreshed.revision, 4);
  assert.equal(refreshed.workspace.documents[0].nodes[0].label, '另一窗口的修改');
  assert.deepEqual(h.calls.map(call => call.method), ['GET', 'GET']);
  assert.equal(h.cloud.hasPending(), false);
  h.cloud.enqueue(edited(remote, '刷新后编辑')); h.queue.push(h.ack); await h.cloud.flush();
  assert.equal(h.calls.at(-1).payload.expectedRevision, 4);
});

test('home refresh cannot replace edits made while its read is in flight', async t => {
  const h = harness(t), initial = await h.load(workspace(), 3), pending = deferred();
  h.queue.push(() => pending.promise); const reading = h.cloud.refresh(); await pause();
  h.cloud.enqueue(edited(initial, '读取期间的新修改'));
  pending.resolve(response({ workspace: edited(initial, '远程稿'), revision: 4 }));
  await assert.rejects(reading, { code: 'refresh_superseded' });
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, '读取期间的新修改');
  assert.equal(h.cloud.getRevision(), 3); assert.equal(h.cloud.hasPending(), true);
});

test('home refresh preserves pending data, ignores an older account and rejects revision regression', async t => {
  const h = harness(t), initial = await h.load(workspace(), 3);
  h.cloud.enqueue(edited(initial, '尚未保存')); await assert.rejects(h.cloud.refresh(), { code: 'save_in_progress' });
  assert.equal(h.calls.length, 1);
  h.queue.push(h.ack); await h.cloud.flush();
  h.queue.push(response({ workspace: initial, revision: 2 }));
  await assert.rejects(h.cloud.refresh(), { code: 'invalid_response' });
  assert.equal(h.cloud.getRevision(), 4);
  const pending = deferred(); h.queue.push(() => pending.promise);
  const reading = h.cloud.refresh().catch(error => error); await pause();
  const second = workspace('B 的作品'); await h.load(second, 7, account('b'));
  pending.resolve(response({ workspace: initial, revision: 5 }));
  assert.equal((await reading).code, 'cancelled');
  assert.equal(h.cloud.getSnapshot().documents[0].nodes[0].label, 'B 的作品');
  assert.equal(h.cloud.getRevision(), 7);
});


test('navigation cancels a home refresh before either the confirmed base or working draft changes', async t => {
  const h = harness(t), initial = await h.load(workspace(), 3), pending = deferred();
  let home = true;
  h.queue.push(() => pending.promise); const reading = h.cloud.refresh({ shouldApply: () => home }); await pause();
  home = false;
  pending.resolve(response({ workspace: edited(initial, '新的私人图'), revision: 4 }));
  await assert.rejects(reading, { code: 'refresh_superseded' });
  assert.deepEqual(h.cloud.getSnapshot(), initial); assert.equal(h.cloud.getRevision(), 3);
  assert.equal(h.cloud.hasPending(), false);
});

for (const [status, code] of [[401, 'unauthorized'], [403, 'access_denied'], [409, 'account_changed']]) {
  test(`home refresh clears the old session and locks identity on ${status} ${code}`, async t => {
    const h = harness(t); await h.load();
    h.queue.push(response({ error: { code } }, status));
    await assert.rejects(h.cloud.refresh(), error => error.identityLost === true);
    assert.equal(h.identities.length, 1); assert.equal(h.cloud.getSnapshot(), null);
    assert.throws(() => h.cloud.enqueue(workspace()), { code: 'workspace_not_loaded' });
  });
}

test('identity loss hands the latest dirty workspace to the host before clearing memory even when durable backup fails', async t => {
  const h = harness(t, {draftStore:{read:()=>null,write:()=>{throw new Error('quota');},remove:()=>{}}});
  const initial = await h.load(), latest = edited(initial, '必须先备份的私人修改'); h.cloud.enqueue(latest);
  assert.equal(h.cloud.getSaveState().backupAvailable, false);
  h.queue.push(response({error:{code:'unauthorized'}},401)); await assert.rejects(h.cloud.flush());
  assert.equal(h.cloud.getSnapshot(), null); assert.equal(h.cloud.hasPending(), false);
  assert.equal(h.recoveries.length, 1); assert.equal(h.recoveries[0].subject, account('a').subject);
  assert.equal(h.recoveries[0].hasPending, true); assert.deepEqual(h.recoveries[0].workspace, latest);
  latest.documents[0].nodes[0].label='外部变更'; assert.equal(h.recoveries[0].workspace.documents[0].nodes[0].label,'必须先备份的私人修改');
});

test('clean identity loss does not create an unnecessary recovery backup', async t => {
  const h = harness(t); await h.load(); h.queue.push(response({error:{code:'unauthorized'}},401));
  await assert.rejects(h.cloud.refresh()); assert.equal(h.recoveries[0].hasPending, false); assert.equal(h.recoveries[0].workspace, null);
});

const incremental = (workspace, revision = 5) => response({ workspace, revision, capabilities: { incremental: true } });
const conflict409 = () => response({ error: { code: 'revision_conflict' } }, 409);
function twoWorks() {
  const value = workspace('本页');
  value.documents.push(workspace('另一页').documents[0]);
  return value;
}

test('single-document saves isolate caller mutations, preserve previous snapshots and reject invalid edits', async t => {
  const h = harness(t), original = twoWorks();
  h.queue.push(incremental(original));
  const loaded = await h.cloud.load(account('a'));
  const item = original.documents[0];
  item.nodes[0].label = '提交时的内容';
  h.cloud.enqueueDocument(item);
  item.nodes[0].label = '未提交的内容';
  const current = h.cloud.getSnapshot();
  assert.equal(current.documents[0].nodes[0].label, '提交时的内容');
  assert.throws(() => h.cloud.enqueueDocument({ ...item, owner: 'someone' }), /归属字段/);
  assert.throws(() => h.cloud.enqueueDocument({ ...item, id: 'missing' }), /不在工作区/);
  assert.deepEqual(h.cloud.getSnapshot(), current);
  h.queue.push(response({revision: 6}));
  const saved = await h.cloud.flush();
  assert.deepEqual(h.calls[1].payload.changes.upsertDocuments, [current.documents[0]]);
  assert.equal(loaded.workspace.documents[0].nodes[0].label, '本页');
  saved.workspace.documents[1].nodes[0].label = '外部写入';
  assert.deepEqual(h.cloud.getSnapshot(), current);
  h.cloud.enqueueDocument(current.documents[0]);
  assert.equal(h.cloud.hasPending(), false);
});

test('a stale single-document edit retries once with a newer base, keeping other works intact', async t => {
  const value = twoWorks(), remote = copy(value), applied = [];
  remote.documents[1].nodes[0].label = '同账号另一窗口';
  const h = harness(t, { onRemoteDocuments(id, updates) { applied.push({id, updates}); return true; } });
  h.queue.push(incremental(value), conflict409(), incremental(remote, 6), response({revision: 7}));
  await h.cloud.load(account('a'));
  h.cloud.enqueueDocument(edited(value, '当前窗口').documents[0]);
  const saved = await h.cloud.flush();
  assert.deepEqual(h.calls.map(c => c.method), ['GET', 'PATCH', 'GET', 'PATCH']);
  assert.equal(h.calls[3].payload.expectedRevision, 6);
  assert.equal(h.calls[3].payload.changes.upsertDocuments.length, 1);
  assert.deepEqual(saved.workspace.documents.map(d => d.nodes[0].label), ['当前窗口', '同账号另一窗口']);
  assert.equal(applied[0].id, value.currentId);
  applied[0].updates[0].name = '不能改变内部快照';
  assert.deepEqual(h.cloud.getSnapshot(), saved.workspace);
});

for (const reason of ['same document', 'reorder', 'delete', 'newer edit', 'second rejection', 'editor changed', 'unknown 409']) {
  test('single-document recovery stops safely on ' + reason, async t => {
    const value = twoWorks(), remote = copy(value);
    const h = harness(t, { onRemoteDocuments: () => reason !== 'editor changed' });
    remote.documents[reason === 'same document' ? 0 : 1].nodes[0].label = '窗口外修改';
    if (reason === 'reorder') remote.documents.reverse();
    if (reason === 'delete') remote.documents.pop();
    h.queue.push(incremental(value), reason === 'unknown 409' ? response({}, 409) : conflict409(), () => {
      if (reason === 'newer edit') h.cloud.enqueueDocument(edited(value, '后来输入').documents[0]);
      return incremental(remote, 6);
    }, conflict409());
    await h.cloud.load(account('a'));
    h.cloud.enqueueDocument(edited(value, '保留草稿').documents[0]);
    await assert.rejects(h.cloud.flush(), { code: 'revision_conflict' });
    assert.equal(h.calls.length, reason === 'unknown 409' ? 2 : reason === 'second rejection' ? 4 : 3);
    assert.equal(h.cloud.getRecovery().documents[0].nodes[0].label, reason === 'newer edit' ? '后来输入' : '保留草稿');
  });
}

test('document deltas require explicit negotiation and keep the same CAS on a server downgrade',async t=>{
  const value=workspace();
  for(let i=0;i<60;i++)value.documents[0].nodes.push(createNode('rect',i,i));
  const next=edited(value,'兼容旧版');
  for(const flag of [false,undefined,null,'true',true]){
    const h=harness(t);
    h.queue.push(response({workspace:value,revision:5,capabilities:{incremental:true,documentDelta:flag}}));
    await h.cloud.load(account('a'));
    if(flag===true) h.queue.push(response({error:{code:'invalid_request',message:'旧版请求格式'}},400));
    h.queue.push(response({revision:6}));
    h.cloud.enqueueDocument(next.documents[0]);await h.cloud.flush();
    assert.equal(h.calls.length,flag===true?3:2);
    assert.equal(Boolean(h.calls[1].payload.changes.documentDelta),flag===true);
    assert.equal(h.calls.at(-1).payload.expectedRevision,5);
    assert.deepEqual(h.calls.at(-1).payload.changes.upsertDocuments,next.documents);
    assert.equal(h.cloud.getCapabilities().documentDelta,false);
  }
});

test('later edits queued during a delta retry keep their own snapshot and revision',async t=>{
  const value=workspace();
  for(let i=0;i<60;i++)value.documents[0].nodes.push(createNode('rect',i,i));
  const first=edited(value,'第一次'), next=edited(first,'第二次');
  const h=harness(t), retry=deferred();
  h.queue.push(response({workspace:value,revision:4,capabilities:{incremental:true,documentDelta:true}}),
    ()=>{throw new TypeError('offline');},retry.promise,response({revision:6}));
  await h.cloud.load(account('a'));
  h.cloud.enqueueDocument(first.documents[0]);
  await assert.rejects(h.cloud.flush(),{code:'network_error'});
  const draining=h.cloud.retry();await pause();
  h.cloud.enqueueDocument(next.documents[0]);retry.resolve(response({revision:5}));
  await draining;
  assert.deepEqual(h.calls.slice(1).map(({payload})=>[payload.expectedRevision,payload.changes.documentDelta.nodes[0].label]),
    [[4,'第一次'],[4,'第一次'],[5,'第二次']]);
  assert.equal(h.cloud.getRevision(),6);assert.deepEqual(h.cloud.getSnapshot(),next);
});
