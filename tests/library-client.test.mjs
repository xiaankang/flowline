import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibraryClient } from '../dist/library-client.js';

const KEY = 'flowline.library.v1';
const idA = '10000000-0000-4000-8000-000000000001', idB = '10000000-0000-4000-8000-000000000002';
const roomId = '20000000-0000-4000-8000-000000000001';
const stamp = '2026-12-09T00:00:00.000Z';
const collection = (id = idA, name = '长篇大纲') => ({ id, name, createdAt: stamp, updatedAt: stamp });
const snapshot = (revision = 0, collections = [], placements = []) => ({ revision, collections, placements });
const copy = value => structuredClone(value);
function storage(initial = null) {
  const values = new Map(initial === null ? [] : [[KEY, initial]]), calls = [];
  return {
    values, calls,
    getItem: key => values.get(key) ?? null,
    setItem(key, value) { calls.push({ key, value }); values.set(key, value); },
  };
}
function local(initial = null, options = {}) {
  const store = storage(initial);
  let context = { scope: 'browser-local', mode: 'local', subject: null };
  const client = createLibraryClient({ getContext: () => context, storage: store, ...options });
  return { client, store, change: next => { context = next; } };
}
function remote(fetchImpl, options = {}) {
  let context = { scope: 'cloud:alice', mode: 'cloud', subject: 'alice' };
  const client = createLibraryClient({ getContext: () => context, fetchImpl, ...options });
  return { client, change: next => { context = next; } };
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const json = (value, status = 200, headers) => Response.json(value, { status, headers });
const error = (code, status, headers) => json({ error: { code } }, status, headers);
const code = expected => value => value?.code === expected;

test('empty local load does not persist a fake collection and requires load before a write', async () => {
  const { client, store } = local();
  assert.equal(client.getSnapshot(), null);
  await assert.rejects(client.createCollection('大纲'), code('library_not_loaded'));
  assert.deepEqual(await client.load(), snapshot());
  assert.equal(store.calls.length, 0);
});

test('local create, rename, move, ungroup and delete change only collection metadata', async () => {
  const { client, store } = local();
  const diagram = JSON.stringify({ documents: [{ id: 'novel-one', nodes: [{ label: '正文' }] }] });
  store.values.set('flowline.workspace.v1', diagram);
  await client.load();
  const created = await client.createCollection('  我的作品  '), firstId = created.collections[0].id;
  assert.match(firstId, /^[a-f0-9-]{36}$/); assert.equal(created.revision, 1); assert.equal(created.collections[0].name, '我的作品');
  await client.move({ kind: 'private', id: 'novel-one' }, firstId);
  const renamed = await client.renameCollection(firstId.toUpperCase(), '新书计划');
  assert.equal(renamed.collections[0].name, '新书计划'); assert.equal(renamed.revision, 3);
  assert.deepEqual(renamed.placements, [{ kind: 'private', documentId: 'novel-one', collectionId: firstId }]);
  await client.move({ kind: 'private', id: 'novel-one' }, null);
  assert.deepEqual(client.getSnapshot().placements, []);
  await client.move({ kind: 'private', id: 'novel-one' }, firstId);
  const deleted = await client.deleteCollection(firstId);
  assert.deepEqual(deleted, snapshot(6));
  assert.equal(store.values.get('flowline.workspace.v1'), diagram, 'removing a collection never deletes the diagram');
  assert.ok(store.calls.every(call => call.key === KEY));
  const reloaded = createLibraryClient({ getContext: () => ({ scope: 'browser-local', mode: 'local' }), storage: store });
  assert.deepEqual(await reloaded.load(), deleted);
});

test('local results and snapshots never expose mutable authoritative references', async () => {
  const { client } = local(); await client.load();
  const result = await client.createCollection('原稿'); result.collections[0].name = '外部修改'; result.placements.push({});
  const view = client.getSnapshot(); view.collections.length = 0;
  assert.equal(client.getSnapshot().collections[0].name, '原稿'); assert.deepEqual(client.getSnapshot().placements, []);
});

test('a system clock rollback cannot make a local rename unreadable or regress its update time', async t => {
  const raw = JSON.stringify({ version: 1, ...snapshot(1, [collection()]) }), { client } = local(raw);
  await client.load(); t.mock.method(Date, 'now', () => Date.parse(stamp) - 3600000);
  const renamed = await client.renameCollection(idA, '回拨后仍可编辑');
  assert.equal(renamed.collections[0].updatedAt, stamp);
  assert.equal((await client.load()).collections[0].name, '回拨后仍可编辑');
});

test('names count Unicode characters and invalid names, IDs and local collaboration never write', async () => {
  const { client, store } = local(); await client.load();
  const result = await client.createCollection('🌱'.repeat(60)), id = result.collections[0].id;
  for (const name of ['', '  ', '🌱'.repeat(61), '第一行\n第二行', '隐藏\u0000字符', null]) await assert.rejects(client.renameCollection(id, name), code('invalid_request'));
  await assert.rejects(client.renameCollection('../another', '标题'), code('invalid_request'));
  await assert.rejects(client.move({ kind: 'private', id: ' ' }, id), code('invalid_request'));
  await assert.rejects(client.move({ kind: 'private', id: 'doc', subject: 'another' }, id), code('invalid_request'));
  await assert.rejects(client.move({ kind: 'private', id: 'doc' }, undefined), code('invalid_request'));
  await assert.rejects(client.move({ kind: 'collab', id: roomId }, id), code('local_collaboration_unsupported'));
  assert.equal(store.calls.length, 1); assert.equal(client.getSnapshot().revision, 1);
});

test('local collection capacity refuses a 101st entry without changing the original data', async () => {
  const collections = Array.from({ length: 100 }, (_, i) => collection(`10000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
  const raw = JSON.stringify({ version: 1, ...snapshot(100, collections) }), { client, store } = local(raw);
  await client.load(); await assert.rejects(client.createCollection('超出限制'), code('collection_limit'));
  assert.equal(store.values.get(KEY), raw); assert.equal(store.calls.length, 0);
});

test('local raw-value CAS refreshes the confirmed snapshot but never overwrites another tab', async () => {
  const { client: a, store } = local(), b = createLibraryClient({ getContext: () => ({ scope: 'browser-local', mode: 'local' }), storage: store });
  await a.load(); await b.load();
  const latest = await b.createCollection('另一标签页的新作品');
  await assert.rejects(a.createCollection('旧页面的标题'), code('revision_conflict'));
  assert.deepEqual(a.getSnapshot(), latest); assert.equal(store.calls.length, 1);
  await a.createCollection('查看新列表后重新操作'); assert.equal(store.calls.length, 2);
});

test('browsers without Web Locks still check the last-read raw value before changing local data', async () => {
  const { client, store } = local(null, { locks: null }); await client.load();
  const other = JSON.stringify({ version: 1, ...snapshot(1, [collection()]) }); store.values.set(KEY, other);
  await assert.rejects(client.createCollection('旧标签页写入'), code('revision_conflict'));
  assert.equal(store.values.get(KEY), other); assert.equal(store.calls.length, 0);
});

test('raw storage changes trigger CAS even when the parsed revision is unchanged', async () => {
  const raw = JSON.stringify({ version: 1, ...snapshot() }), { client, store } = local(raw);
  await client.load(); store.values.set(KEY, raw + '\n');
  await assert.rejects(client.createCollection('不能直接覆盖'), code('revision_conflict'));
  assert.equal(store.values.get(KEY), raw + '\n'); assert.equal(store.calls.length, 0);
});

test('invalid local data is preserved at initial load and if corruption appears before a later write', async () => {
  const { client, store } = local('{broken');
  await assert.rejects(client.load(), code('local_data_invalid'));
  assert.equal(client.getSnapshot(), null); assert.equal(store.values.get(KEY), '{broken');
  await assert.rejects(client.createCollection('不可覆盖损坏数据'), code('library_not_loaded'));
  store.values.delete(KEY); await client.load(); await client.createCollection('确认的作品集'); const confirmed = client.getSnapshot();
  store.values.set(KEY, '{new-broken');
  await assert.rejects(client.load(), code('local_data_invalid'));
  await assert.rejects(client.createCollection('不能覆盖'), code('local_data_invalid'));
  assert.deepEqual(client.getSnapshot(), confirmed); assert.equal(store.values.get(KEY), '{new-broken');
});

test('local storage denial or quota failure never advances the confirmed revision', async () => {
  const { client, store } = local(); await client.load();
  store.setItem = () => { throw Object.assign(new Error(), { name: 'QuotaExceededError' }); };
  await assert.rejects(client.createCollection('不能假报成功'), code('storage_unavailable'));
  assert.deepEqual(client.getSnapshot(), snapshot()); assert.equal(store.values.has(KEY), false);
  store.getItem = () => { throw new Error('denied'); };
  await assert.rejects(client.load(), code('storage_unavailable'));
  assert.deepEqual(client.getSnapshot(), snapshot());
});

test('local writes use one exclusive Web Lock and recheck CAS after waiting for that lock', async () => {
  const acquired = deferred(); let execute;
  const { client, store } = local(null, { locks: { request(name, options, callback) { assert.equal(name, KEY); assert.deepEqual(options, { mode: 'exclusive' }); execute = callback; return acquired.promise; } } });
  await client.load(); const writing = client.createCollection('排队的操作');
  await assert.rejects(client.createCollection('重复提交'), code('library_busy'));
  store.values.set(KEY, JSON.stringify({ version: 1, ...snapshot(1, [collection()]) }));
  try { acquired.resolve(execute()); } catch (failure) { acquired.reject(failure); }
  await assert.rejects(writing, code('revision_conflict'));
  assert.equal(store.calls.length, 0); assert.equal(client.getSnapshot().collections[0].id, idA);
});

test('a local operation waiting on a Web Lock cannot write after its scope changes', async () => {
  const acquired = deferred(); let execute;
  const { client, store, change } = local(null, { locks: { request(name, options, callback) { execute = callback; return acquired.promise; } } });
  await client.load(); const writing = client.createCollection('旧空间操作');
  change({ scope: 'cloud:bob', mode: 'cloud', subject: 'bob' });
  try { acquired.resolve(execute()); } catch (failure) { acquired.reject(failure); }
  await assert.rejects(writing, code('cancelled')); assert.equal(store.calls.length, 0); assert.equal(client.getSnapshot(), null);
});

test('a rejected Web Lock request is actionable and leaves local storage untouched', async () => {
  const { client, store } = local(null, { locks: { request() { throw new DOMException('denied', 'SecurityError'); } } });
  await client.load(); await assert.rejects(client.createCollection('未锁定'), failure => failure.code === 'storage_unavailable' && /浏览器权限/.test(failure.message));
  assert.deepEqual(client.getSnapshot(), snapshot()); assert.equal(store.calls.length, 0);
});

test('cloud CRUD uses account-bound requests, canonical IDs and exact revision preconditions', async () => {
  let state = snapshot(), originalId;
  const requests = [], store = storage();
  const { client } = remote(async (route, options) => {
    const body = options.body ? JSON.parse(options.body) : null;
    requests.push({ route, method: options.method, body });
    assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store'); assert.equal(options.redirect, 'error');
    assert.equal(options.headers['X-Flowline-Workspace-Owner'], 'alice');
    if (options.method === 'GET') return json(state);
    assert.equal(body.expectedRevision, state.revision);
    assert.equal(options.headers['Content-Type'], 'application/json');
    if (options.method === 'POST') { originalId = body.id; state.collections.push(collection(body.id, body.name)); }
    if (options.method === 'PATCH') { assert.equal(route, '/api/library/collections/' + originalId); state.collections[0].name = body.name; }
    if (options.method === 'PUT') state.placements = body.collectionId === null ? [] : [{ kind: body.kind, documentId: body.documentId, collectionId: body.collectionId }];
    if (options.method === 'DELETE') { assert.equal(route, '/api/library/collections/' + originalId); state.collections = []; state.placements = []; }
    state.revision++; return json(state, options.method === 'POST' ? 201 : 200);
  }, { storage: store });
  await client.load(); await client.createCollection('书一'); await client.renameCollection(originalId.toUpperCase(), '书二');
  await client.move({ kind: 'collab', id: roomId.toUpperCase() }, originalId);
  await client.move({ kind: 'collab', id: roomId }, null); await client.deleteCollection(originalId);
  assert.deepEqual(requests.map(item => item.method), ['GET', 'POST', 'PATCH', 'PUT', 'PUT', 'DELETE']);
  assert.deepEqual(requests[3].body, { kind: 'collab', documentId: roomId, collectionId: originalId, expectedRevision: 2 });
  assert.deepEqual(requests[5].body, { expectedRevision: 4 });
  assert.deepEqual(client.getSnapshot(), snapshot(5)); assert.equal(store.calls.length, 0, 'cloud data is never copied into browser-local collections');
});

test('concurrent load callers share one request but receive independent immutable copies', async () => {
  const response = deferred(); let requests = 0;
  const { client } = remote(() => { requests++; return response.promise; });
  const first = client.load(), second = client.load(); await Promise.resolve();
  await assert.rejects(client.createCollection('加载未完成'), code('library_busy'));
  response.resolve(json(snapshot(1, [collection()]))); const [a, b] = await Promise.all([first, second]);
  a.collections[0].name = '修改返回值'; assert.equal(b.collections[0].name, '长篇大纲');
  assert.equal(client.getSnapshot().collections[0].name, '长篇大纲'); assert.equal(requests, 1);
});

test('cloud write exclusivity rejects double-submit and reload until the acknowledgement arrives', async () => {
  const response = deferred(); let requestBody;
  const { client } = remote((route, options) => options.method === 'GET' ? Promise.resolve(json(snapshot())) : (requestBody = JSON.parse(options.body), response.promise));
  await client.load(); const first = client.createCollection('第一次操作');
  await assert.rejects(client.createCollection('第二次操作'), code('library_busy'));
  await assert.rejects(client.load(), code('library_busy'));
  assert.deepEqual(client.getSnapshot(), snapshot());
  response.resolve(json(snapshot(1, [collection(requestBody.id, requestBody.name)]))); await first;
  assert.equal(client.getSnapshot().collections.length, 1);
});

test('409 refreshes the authoritative snapshot and rejects the action without retrying its write', async () => {
  const newer = snapshot(4, [collection(idB, '其他窗口的新集')]), methods = [];
  const { client } = remote(async (route, options) => {
    methods.push(options.method);
    return options.method === 'GET' ? json(methods.length === 1 ? snapshot() : newer) : error('revision_conflict', 409);
  });
  await client.load(); await assert.rejects(client.createCollection('不要覆盖'), code('revision_conflict'));
  assert.deepEqual(methods, ['GET', 'POST', 'GET']); assert.deepEqual(client.getSnapshot(), newer);
});

test('a failed conflict refresh preserves the last confirmation and reports that reload is still required', async () => {
  let requests = 0;
  const { client } = remote(async () => { requests++; return requests === 1 ? json(snapshot(2, [collection()])) : requests === 2 ? error('revision_conflict', 409) : error('storage_unavailable', 503); });
  await client.load(); const confirmed = client.getSnapshot();
  await assert.rejects(client.renameCollection(idA, '不可确认'), failure => failure.code === 'revision_conflict' && failure.refreshError === 'server_error' && /刷新未完成/.test(failure.message));
  assert.deepEqual(client.getSnapshot(), confirmed); assert.equal(requests, 3);
});

test('network load failure preserves earlier confirmed data without turning an initial failure into empty success', async () => {
  let unavailable = true;
  const { client } = remote(async () => { if (unavailable) throw new Error('offline'); return json(snapshot(1, [collection()])); });
  await assert.rejects(client.load(), code('network_error')); assert.equal(client.getSnapshot(), null);
  unavailable = false; const confirmed = await client.load(); unavailable = true;
  await assert.rejects(client.load(), code('network_error')); assert.deepEqual(client.getSnapshot(), confirmed);
});

for (const [label, mutate] of [
  ['negative revision', value => { value.revision = -1; }],
  ['unsafe revision', value => { value.revision = Number.MAX_SAFE_INTEGER + 1; }],
  ['foreign ownership field', value => { value.subject = 'other-account'; }],
  ['duplicate collection', value => { value.collections.push(copy(value.collections[0])); }],
  ['invalid timestamp', value => { value.collections[0].createdAt = 'yesterday'; }],
  ['control characters', value => { value.collections[0].name = 'invalid\nname'; }],
  ['missing collection target', value => { value.placements = [{ kind: 'private', documentId: 'one', collectionId: idB }]; }],
  ['duplicate placement', value => { value.placements = Array.from({ length: 2 }, () => ({ kind: 'private', documentId: 'one', collectionId: idA })); }],
  ['invalid collaboration id', value => { value.placements = [{ kind: 'collab', documentId: 'not-a-room', collectionId: idA }]; }],
]) {
  test(`cloud response validation rejects ${label} without replacing confirmed data`, async () => {
    const good = snapshot(1, [collection()]); let value = good;
    const { client } = remote(async () => json(value)); await client.load();
    value = copy(good); mutate(value);
    await assert.rejects(client.load(), code('invalid_response')); assert.deepEqual(client.getSnapshot(), good);
  });
}

test('a lower cloud revision or an unacknowledged mutation cannot become the confirmed snapshot', async () => {
  let value = snapshot(4, [collection()]);
  const { client } = remote(async () => json(value)); await client.load(); const confirmed = client.getSnapshot();
  value = snapshot(3, [collection()]); await assert.rejects(client.load(), code('invalid_response'));
  value = snapshot(5, [collection()]); await assert.rejects(client.renameCollection(idA, '请求的标题'), code('invalid_response'));
  value = snapshot(7, [collection(idA, '请求的标题')]); await assert.rejects(client.renameCollection(idA, '请求的标题'), code('invalid_response'));
  assert.deepEqual(client.getSnapshot(), confirmed);
});

for (const [label, next] of [
  ['account', { scope: 'cloud:bob', mode: 'cloud', subject: 'bob' }],
  ['subject with reused scope', { scope: 'cloud:alice', mode: 'cloud', subject: 'bob' }],
  ['mode', { scope: 'cloud:alice', mode: 'local', subject: 'alice' }],
]) {
  test(`changing ${label} clears the old snapshot and ignores an earlier cloud completion`, async () => {
    const late = deferred(); let requests = 0;
    const { client, change } = remote(() => ++requests === 1 ? Promise.resolve(json(snapshot(1, [collection()]))) : late.promise, { storage: storage() });
    await client.load(); const stale = client.load(); await Promise.resolve();
    change(next); assert.equal(client.getSnapshot(), null);
    late.resolve(json(snapshot(2, [collection(idB, '旧账号结果')])));
    await assert.rejects(stale, code('cancelled')); assert.equal(client.getSnapshot(), null);
  });
}

test('reset aborts a pending request, clears cached data and permits a fresh load', async () => {
  const late = deferred(); let signal, requests = 0;
  const { client } = remote((route, options) => { requests++; signal = options.signal; return requests === 1 ? late.promise : Promise.resolve(json(snapshot())); });
  const pending = client.load(); await Promise.resolve(); client.reset();
  assert.equal(signal.aborted, true); await assert.rejects(pending, code('cancelled'));
  assert.equal(client.getSnapshot(), null); assert.deepEqual(await client.load(), snapshot());
});

test('an earlier account write completion cannot clear a new account operation busy state', async () => {
  const alice = deferred(), bob = deferred(); let bobBody;
  const { client, change } = remote((route, options) => {
    if (options.method === 'GET') return Promise.resolve(json(snapshot()));
    if (options.headers['X-Flowline-Workspace-Owner'] === 'alice') return alice.promise;
    bobBody = JSON.parse(options.body); return bob.promise;
  });
  await client.load(); const old = client.createCollection('旧账号写入');
  // Attach rejection before switching, because switching cancels the old fetch.
  const rejected = assert.rejects(old, code('cancelled'));
  change({ scope: 'cloud:bob', mode: 'cloud', subject: 'bob' }); await client.load();
  const newer = client.createCollection('新账号写入'); await rejected;
  alice.resolve(json(snapshot(1, [collection()])));
  await assert.rejects(client.createCollection('不能重复写入'), code('library_busy'));
  bob.resolve(json(snapshot(1, [collection(bobBody.id, bobBody.name)]))); await newer;
  assert.equal(client.getSnapshot().collections[0].name, '新账号写入');
});

test('request timeout settles even when a transport ignores AbortSignal and keeps confirmed data', async () => {
  let hang = false, signal;
  const { client } = remote((route, options) => { signal = options.signal; return hang ? new Promise(() => {}) : Promise.resolve(json(snapshot(1, [collection()]))); }, { timeoutMs: 5 });
  await client.load(); hang = true;
  await assert.rejects(client.renameCollection(idA, '超时的修改'), code('network_timeout'));
  assert.equal(signal.aborted, true); assert.equal(client.getSnapshot().collections[0].name, '长篇大纲');
});

test('429 preserves data and refuses another write before Retry-After without making a request', async t => {
  let now = 1800000000000, requests = 0; t.mock.method(Date, 'now', () => now);
  const { client } = remote(async (route, options) => { requests++; return options.method === 'GET' ? json(snapshot(1, [collection()])) : error('library_rate_limited', 429, { 'Retry-After': '3' }); });
  await client.load(); await assert.rejects(client.renameCollection(idA, '等待'), code('library_rate_limited'));
  await assert.rejects(client.renameCollection(idA, '还在等待'), code('library_rate_limited')); assert.equal(requests, 2);
  assert.equal(client.getSnapshot().revision, 1); now += 3001;
  await assert.rejects(client.renameCollection(idA, '允许重试'), code('library_rate_limited')); assert.equal(requests, 3);
});

test('identity errors clear private cache while document permission failures retain the authorized library', async () => {
  for (const [httpStatus, reason, identityLost] of [[401, 'unauthorized', true], [403, 'membership_required', true], [409, 'account_changed', true], [403, 'document_access_denied', false]]) {
    let denied = false;
    const { client } = remote(async () => denied ? error(reason, httpStatus) : json(snapshot(1, [collection()])));
    await client.load(); denied = true;
    await assert.rejects(client.move({ kind: 'private', id: 'private-document' }, idA), failure => failure.status === httpStatus && failure.identityLost === identityLost);
    assert.equal(client.getSnapshot() === null, identityLost);
  }
});

test('real client and SQLite library API agree on CRUD, account isolation, CAS and collection-only deletion', async t => {
  const [{ openDatabase }, { createLibraryStorage }, { createWorkspaceStorage }, { createDiagram }] = await Promise.all([
    import('../server/sqlite.mjs'), import('../server/library.mjs'), import('../server/workspace.mjs'), import('../dist/model.js'),
  ]);
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const library = createLibraryStorage({ db }), workspace = createWorkspaceStorage({ db });
  const alice = { subject: 'a'.repeat(64), owner: false, name: 'Alice', email: 'alice@example.test' }, bob = { subject: 'b'.repeat(64), owner: false, name: 'Bob', email: 'bob@example.test' };
  for (const user of [alice, bob]) db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(user.subject, user.name, user.email, 'member', '', 0, 0, 'fixture');
  const env = user => ({ DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: user });
  function transport(user, handler) {
    return (route, options = {}) => {
      const headers = new Headers(options.headers); headers.set('Origin', 'http://localhost');
      return handler.handle(new Request('http://localhost' + route, { ...options, headers }), env(user));
    };
  }
  const diagram = createDiagram('mind'), persisted = { version: 1, documents: [diagram], templates: [], currentId: diagram.id };
  const saved = await transport(alice, workspace)('/api/workspace', { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': alice.subject }, body: JSON.stringify({ expectedRevision: 0, workspace: persisted }) });
  assert.equal(saved.status, 200);
  const client = user => createLibraryClient({ getContext: () => ({ scope: user.subject, mode: 'cloud', subject: user.subject }), fetchImpl: transport(user, library) });
  const a = client(alice), anotherTab = client(alice), b = client(bob);
  await Promise.all([a.load(), anotherTab.load(), b.load()]);
  const created = await a.createCollection('小说创作'), id = created.collections[0].id;
  await a.move({ kind: 'private', id: diagram.id }, id);
  await assert.rejects(anotherTab.createCollection('陈旧列表的写入'), code('revision_conflict'));
  assert.deepEqual(anotherTab.getSnapshot(), a.getSnapshot());
  assert.deepEqual(await b.load(), snapshot());
  const own = await b.createCollection('我的分类');
  await assert.rejects(b.move({ kind: 'private', id: diagram.id }, own.collections[0].id), code('document_access_denied'));
  await a.renameCollection(id, '第一部小说'); assert.equal((await a.load()).collections[0].name, '第一部小说');
  await a.deleteCollection(id); assert.deepEqual(a.getSnapshot(), snapshot(4));
  const readback = await transport(alice, workspace)('/api/workspace', { headers: { 'X-Flowline-Workspace-Owner': alice.subject } });
  assert.deepEqual((await readback.json()).workspace, persisted);
  assert.equal((await b.load()).collections[0].name, '我的分类');
});
