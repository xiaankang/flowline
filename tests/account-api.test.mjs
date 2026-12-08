import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { handleAccountRequest, hashAccountSubject, hashOwnerEmail } from '../worker/account-api.js';
import { handleAiRequest, createAiRateLimiter } from '../worker/ai-api.js';
import { createDiagram, createNode, clone } from '../dist/model.js';

const ORIGIN = 'https://flowline.invalid', OWNER_EMAIL = 'owner@example.invalid';
const OWNER_HASH = await hashOwnerEmail(OWNER_EMAIL);
const EMPTY = { version: 1, documents: [], templates: [], currentId: null };
function request(path, user = null, { method = 'GET', body, headers = {}, email, signal } = {}) {
  return new Request(ORIGIN + path, { method, signal, headers: {
    Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json',
    ...(user ? { 'oai-authenticated-user-id': user, 'oai-authenticated-user-email': email ?? (user === 'owner' ? OWNER_EMAIL : `${user}@example.invalid`) } : {}), ...headers,
  }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function setup(t) {
  const db = sqliteD1(); t.after(() => db.close()); let time = 20000 * 86400000 + 120000;
  const env = { DB: db, FLOWLINE_OWNER_EMAIL_HASH: OWNER_HASH };
  return { db, env, advance(ms) { time += ms; }, get time() { return time; },
    call(path, user, options = {}) { return handleAccountRequest(request(path, user, options), env, { now: () => time }); } };
}
async function json(response, status = 200, code) {
  const body = await response.json(); assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  if (code) assert.equal(body.error.code, code); return body;
}
async function member(state, user) {
  const pending = await json(await state.call('/api/access/request', user, { method: 'POST', body: { name: `成员 ${user}`, message: '用于个人绘图' } }));
  assert.equal(pending.role, 'pending');
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject: pending.subject, status: 'member' } }));
  return pending.subject;
}
const ownerHeader = subject => ({ 'X-Flowline-Workspace-Owner': subject });
function workspace(name) { const doc = createDiagram('blank'); doc.name = name; return { version: 1, documents: [doc], templates: [], currentId: doc.id }; }
async function put(state, user, subject, value, expectedRevision = 0, extra = {}) {
  return state.call('/api/workspace', user, { method: 'PUT', headers: ownerHeader(subject), body: { workspace: value, expectedRevision, ...extra } });
}

test('anonymous, signed-in visitor and configured owner are distinct; first visitor never becomes admin', async t => {
  const state = setup(t);
  const anon = await json(await handleAccountRequest(request('/api/account'), {}));
  assert.equal(anon.authenticated, false); assert.equal(anon.subject, null); assert.equal(anon.role, 'visitor'); assert.equal(anon.allowed, false);
  const visitor = await json(await state.call('/api/account', 'first'));
  assert.equal(visitor.authenticated, true); assert.equal(visitor.role, 'visitor'); assert.equal(visitor.allowed, false);
  assert.match(visitor.subject, /^[a-f0-9]{64}$/); assert.notEqual(visitor.subject, 'first');
  const owner = await json(await state.call('/api/account', 'owner', { email: ' OWNER@EXAMPLE.INVALID ', headers: { 'oai-authenticated-user-full-name': encodeURIComponent('工具主人'), 'oai-authenticated-user-full-name-encoding': 'percent-encoded-utf-8' } }));
  assert.equal(owner.role, 'owner'); assert.equal(owner.allowed, true); assert.equal(owner.name, '工具主人'); assert.equal(owner.email, OWNER_EMAIL);
  assert.equal(owner.signInUrl, '/signin-with-chatgpt?return_to=%2F'); assert.equal(owner.signOutUrl, '/signout-with-chatgpt?return_to=%2F');
  const unset = await json(await handleAccountRequest(request('/api/account', 'owner'), { DB: state.db })); assert.equal(unset.role, 'visitor');
  const missingId = await json(await handleAccountRequest(request('/api/account', null, { headers: { 'oai-authenticated-user-email': OWNER_EMAIL } }), state.env)); assert.equal(missingId.authenticated, false);
});

test('only owner can list or approve requests, and blocked users cannot reapply', async t => {
  const state = setup(t);
  await json(await state.call('/api/admin/members', null), 401, 'unauthorized');
  await json(await state.call('/api/admin/members', 'friend'), 403, 'owner_required');
  const pending = await json(await state.call('/api/access/request', 'friend', { method: 'POST', body: { name: '朋友', message: '<script>这是普通说明</script>' } }));
  assert.equal(pending.role, 'pending'); assert.equal(pending.allowed, false);
  const list = await json(await state.call('/api/admin/members', 'owner'));
  assert.equal(list.members.length, 1); assert.equal(list.members[0].subject, pending.subject); assert.equal(list.members[0].email, 'friend@example.invalid'); assert.equal(list.members[0].message, '<script>这是普通说明</script>');
  assert.ok(Number.isFinite(Date.parse(list.members[0].createdAt)));
  await json(await state.call('/api/admin/members', 'friend', { method: 'PATCH', body: { subject: pending.subject, status: 'member' } }), 403, 'owner_required');
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject: pending.subject, status: 'member' } }));
  assert.equal((await json(await state.call('/api/account', 'friend'))).allowed, true);
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject: pending.subject, status: 'blocked' } }));
  assert.equal((await json(await state.call('/api/account', 'friend'))).role, 'blocked');
  await json(await state.call('/api/access/request', 'friend', { method: 'POST', body: { name: '换个名字', message: '' } }), 403, 'access_blocked');
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject: pending.subject, status: 'member' } }));
  assert.equal((await json(await state.call('/api/account', 'friend'))).role, 'member');
});

test('unknown fields, forged roles and invalid approval targets never grant privileges', async t => {
  const state = setup(t), subject = await hashAccountSubject('friend');
  for (const body of [{ name: '朋友', role: 'owner' }, { name: '朋友', email: OWNER_EMAIL }, { name: '朋友', subject: await hashAccountSubject('owner') }, { name: '', message: '' }, { name: '朋友', message: '字'.repeat(501) }]) {
    await json(await state.call('/api/access/request', 'friend', { method: 'POST', body }), 400, 'invalid_request');
  }
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject, status: 'owner' } }), 400, 'invalid_request');
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject, status: 'member' } }), 404, 'member_not_found');
  assert.equal((await json(await state.call('/api/account', 'friend'))).role, 'visitor');
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_members').get().n, 0);
});

test('access requests are atomically rate-limited, update one request, and retain creation time', async t => {
  const state = setup(t), body = { name: '朋友', message: '第一版' };
  const results = await Promise.all(Array.from({ length: 12 }, () => state.call('/api/access/request', 'friend', { method: 'POST', body })));
  assert.equal(results.filter(result => result.status === 200).length, 1); assert.equal(results.filter(result => result.status === 429).length, 11);
  assert.equal(state.db.sqlite.prepare("SELECT requests FROM flowline_access_attempts WHERE subject='global'").get().requests, 1);
  const created = state.db.sqlite.prepare('SELECT created_at FROM flowline_members').get().created_at;
  for (let i = 1; i < 5; i++) { state.advance(60000); await json(await state.call('/api/access/request', 'friend', { method: 'POST', body: { ...body, message: `更新 ${i}` } })); }
  state.advance(60000);
  await json(await state.call('/api/access/request', 'friend', { method: 'POST', body }), 429, 'rate_limited');
  const row = state.db.sqlite.prepare('SELECT * FROM flowline_members').get(); assert.equal(row.created_at, created); assert.equal(row.message, '更新 4');
  state.advance(86400000);
  await json(await state.call('/api/access/request', 'friend', { method: 'POST', body }));
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_members').get().n, 1);
});

test('public applications have a global daily cap and a bounded membership table', async t => {
  const state = setup(t);
  state.db.sqlite.prepare('INSERT INTO flowline_access_attempts(subject,utc_day,requests,last_at) VALUES(?,?,?,?)').run('global', Math.floor(state.time / 86400000), 100, state.time);
  await json(await state.call('/api/access/request', 'new', { method: 'POST', body: { name: '新朋友' } }), 429, 'rate_limited');
  state.advance(86400000);
  const insert = state.db.sqlite.prepare("INSERT INTO flowline_members VALUES(?,?,'','blocked','',0,0,?)");
  for (let i = 0; i < 1000; i++) insert.run(String(i), '已停用账号', String(i));
  await json(await state.call('/api/access/request', 'new', { method: 'POST', body: { name: '新朋友' } }), 429, 'access_requests_full');
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_members').get().n, 1000);
});

test('two users and the owner have separate spaces; owner cannot read others by header or query', async t => {
  const state = setup(t), a = await member(state, 'alice'), b = await member(state, 'bob'), owner = await hashAccountSubject('owner');
  const first = workspace('Alice 私有图'), second = workspace('Bob 私有图');
  await json(await put(state, 'alice', a, first)); await json(await put(state, 'bob', b, second));
  assert.deepEqual((await json(await state.call('/api/workspace', 'alice', { headers: ownerHeader(a) }))).workspace, first);
  assert.deepEqual((await json(await state.call('/api/workspace', 'bob', { headers: ownerHeader(b) }))).workspace, second);
  assert.deepEqual(await json(await state.call('/api/workspace', 'owner', { headers: ownerHeader(owner) })), { workspace: EMPTY, revision: 0 });
  for (const user of ['owner', 'bob']) await json(await state.call('/api/workspace', user, { headers: ownerHeader(a) }), 409, 'account_changed');
  await json(await state.call('/api/workspace?subject=' + a, 'owner', { headers: ownerHeader(owner) }), 400, 'invalid_request');
  await json(await state.call('/api/workspace', 'alice'), 409, 'account_changed');
  await json(await put(state, 'owner', a, workspace('伪造覆盖')), 409, 'account_changed');
  assert.deepEqual((await json(await state.call('/api/workspace', 'alice', { headers: ownerHeader(a) }))).workspace, first);
});

test('anonymous, visitor, pending and blocked identities cannot read or write workspaces', async t => {
  const state = setup(t), subject = await hashAccountSubject('friend');
  for (const user of [null, 'friend']) {
    await json(await state.call('/api/workspace', user, { headers: ownerHeader(subject) }), user ? 403 : 401);
    await json(await put(state, user, subject, EMPTY), user ? 403 : 401);
  }
  await json(await state.call('/api/access/request', 'friend', { method: 'POST', body: { name: '朋友' } }));
  await json(await state.call('/api/workspace', 'friend', { headers: ownerHeader(subject) }), 403, 'membership_required');
  await json(await put(state, 'friend', subject, EMPTY), 403, 'membership_required');
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject, status: 'blocked' } }));
  await json(await state.call('/api/workspace', 'friend', { headers: ownerHeader(subject) }), 403, 'access_blocked');
  await json(await put(state, 'friend', subject, EMPTY), 403, 'access_blocked');
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_workspaces').get().n, 0);
});

test('workspace compare-and-swap rejects stale and competing writers without overwriting accepted data', async t => {
  const state = setup(t), subject = await member(state, 'alice');
  const first = workspace('第一版');
  await json(await put(state, 'alice', subject, first, 3), 409, 'revision_conflict');
  const initial = await json(await put(state, 'alice', subject, first)); assert.equal(initial.revision, 1);
  const candidates = [workspace('并发 A'), workspace('并发 B')];
  const responses = await Promise.all(candidates.map(value => put(state, 'alice', subject, value, 1)));
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409]);
  const winner = candidates[responses.findIndex(response => response.status === 200)];
  const current = await json(await state.call('/api/workspace', 'alice', { headers: ownerHeader(subject) }));
  assert.equal(current.revision, 2); assert.deepEqual(current.workspace, winner);
  await json(await put(state, 'alice', subject, first, 0), 409, 'revision_conflict');
  const cleared = await json(await put(state, 'alice', subject, EMPTY, 2)); assert.equal(cleared.revision, 3); assert.deepEqual(cleared.workspace, EMPTY);
});

test('workspace validation preserves templates, blocks forged ownership and enforces UTF8 capacity', async t => {
  const state = setup(t), subject = await member(state, 'alice'), value = workspace('有模板');
  const diagram = createDiagram('mind');
  value.templates.push({ id: 'custom-template', name: '个人模板', description: '说明', kind: 'mind', createdAt: new Date().toISOString(), diagram });
  const saved = await json(await put(state, 'alice', subject, value)); assert.deepEqual(saved.workspace, value);
  for (const extra of [{ subject }, { owner: subject }, { userId: 'other' }]) await json(await put(state, 'alice', subject, value, 1, extra), 400, 'invalid_request');
  for (const bad of [
    { ...value, owner: subject }, { ...value, documents: [{ ...value.documents[0], ownerId: 'other' }] },
    { ...value, currentId: 'missing' }, { ...value, documents: [value.documents[0], value.documents[0]] },
    { ...value, templates: [...value.templates, ...value.templates] },
    { ...value, documents: Array.from({ length: 201 }, () => createDiagram('blank')) },
  ]) await json(await put(state, 'alice', subject, bad, 1), 400, 'workspace_invalid');
  const large = workspace('太大');
  const sample = createDiagram('mind'); sample.edges = []; sample.nodes = Array.from({ length: 15 }, () => createNode('rect', 0, 0, { label: '字'.repeat(4000) }));
  large.documents = Array.from({ length: 200 }, (_, i) => ({ ...clone(sample), id: 'large-' + i })); large.currentId = 'large-0';
  await json(await put(state, 'alice', subject, large, 1), 413);
  assert.deepEqual((await json(await state.call('/api/workspace', 'alice', { headers: ownerHeader(subject) }))).workspace, value);
});

test('all mutations reject foreign or absent Origin and unexpected methods before writes', async t => {
  const state = setup(t), subject = await member(state, 'alice');
  for (const [path, user, method, body] of [
    ['/api/access/request', 'new', 'POST', { name: '朋友' }], ['/api/admin/members', 'owner', 'PATCH', { subject, status: 'blocked' }],
    ['/api/workspace', 'alice', 'PUT', { workspace: EMPTY, expectedRevision: 0 }],
  ]) {
    const req = request(path, user, { method, body, headers: { ...ownerHeader(subject), Origin: 'https://attacker.invalid' } });
    await json(await handleAccountRequest(req, state.env), 403, 'forbidden_origin');
    req.headers.delete('Origin'); await json(await handleAccountRequest(req, state.env), 403, 'forbidden_origin');
  }
  await json(await state.call('/api/account', 'alice', { method: 'POST', body: {} }), 405, 'method_not_allowed');
  assert.equal((await json(await state.call('/api/account', 'alice'))).role, 'member');
});

test('storage and transaction failures fail closed and leave accepted cloud data unchanged', async t => {
  const state = setup(t), subject = await member(state, 'alice'), initial = workspace('已保存');
  await json(await put(state, 'alice', subject, initial));
  state.db.state.failBatchAt = 0;
  const denied = await json(await state.call('/api/account', 'alice'), 503, 'storage_unavailable');
  assert.ok(!JSON.stringify(denied).includes('SYNTHETIC_PRIVATE'));
  await json(await put(state, 'alice', subject, workspace('不应保存'), 1), 503, 'storage_unavailable');
  await json(await state.call('/api/workspace', 'owner', { headers: ownerHeader(await hashAccountSubject('owner')) }), 503, 'storage_unavailable');
  state.db.state.failBatchAt = null;
  assert.deepEqual((await json(await state.call('/api/workspace', 'alice', { headers: ownerHeader(subject) }))).workspace, initial);
  // Fail after the application INSERT and verify the full batch rolls back.
  state.db.state.failBatchAt = 2;
  await json(await state.call('/api/access/request', 'new', { method: 'POST', body: { name: '新申请' } }), 503, 'storage_unavailable');
  state.db.state.failBatchAt = null;
  assert.equal((await json(await state.call('/api/account', 'new'))).role, 'visitor');
});

test('membership revocation during a workspace write is rechecked atomically before CAS', async t => {
  const state = setup(t), subject = await member(state, 'alice');
  await json(await put(state, 'alice', subject, workspace('初始版本')));
  let calls = 0; const db = state.db;
  const wrapped = { prepare: sql => db.prepare(sql), async batch(statements) {
    if (++calls === 2) db.sqlite.prepare("UPDATE flowline_members SET status='blocked' WHERE subject=?").run(subject);
    return db.batch(statements);
  } };
  const response = await handleAccountRequest(request('/api/workspace', 'alice', { method: 'PUT', headers: ownerHeader(subject), body: { workspace: workspace('竞态写入'), expectedRevision: 1 } }), { ...state.env, DB: wrapped });
  await json(response, 403, 'membership_required');
  assert.equal(db.sqlite.prepare('SELECT revision FROM flowline_workspaces WHERE subject=?').get(subject).revision, 1);
});

test('the standalone AI handler checks membership before provider or quota work for every operation', async t => {
  const state = setup(t), subject = await hashAccountSubject('friend'); let calls = 0;
  const env = { ...state.env, FLOWLINE_LLM_BASE_URL: 'https://provider.invalid/v1', FLOWLINE_LLM_API_KEY: 'synthetic-only', FLOWLINE_LLM_MODEL: 'test-model' };
  const options = { rateLimiter: createAiRateLimiter(), fetchImpl: async () => { calls++; return new Response('', { status: 503 }); } };
  for (const user of [null, 'friend']) for (const [path, method] of [['/api/ai/status', 'GET'], ['/api/ai', 'POST']]) {
    await json(await handleAiRequest(request(path, user, { method, ...(method === 'POST' ? { body: { operation: 'generate', kind: 'flow', text: '测试' } } : {}) }), env, options), user ? 403 : 401);
  }
  await json(await state.call('/api/access/request', 'friend', { method: 'POST', body: { name: '朋友' } }));
  await json(await handleAiRequest(request('/api/ai/status', 'friend'), env, options), 403, 'membership_required');
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject, status: 'blocked' } }));
  await json(await handleAiRequest(request('/api/ai/status', 'friend'), env, options), 403, 'access_blocked');
  assert.equal(calls, 0);
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject, status: 'member' } }));
  assert.equal((await json(await handleAiRequest(request('/api/ai/status', 'friend'), env, options))).configured, true);
  assert.equal((await json(await handleAiRequest(request('/api/ai/status', 'owner'), env, options))).configured, true);
});

test('workspace write quota is durable across handlers and permits 120 successful writes per fixed minute', async t => {
  const state = setup(t), subject = await member(state, 'alice');
  for (let revision = 0; revision < 120; revision++) {
    const saved = await json(await put(state, 'alice', subject, EMPTY, revision)); assert.equal(saved.revision, revision + 1);
  }
  const fresh = await handleAccountRequest(request('/api/workspace', 'alice', { method: 'PUT', headers: ownerHeader(subject), body: { workspace: workspace('不应覆盖'), expectedRevision: 120 } }), { ...state.env }, { now: () => state.time });
  const denied = await json(fresh, 429, 'workspace_rate_limited'); assert.ok(denied.error.message.includes('尚未覆盖')); assert.equal(fresh.headers.get('Retry-After'), '60');
  const read = await json(await state.call('/api/workspace', 'alice', { headers: ownerHeader(subject) }));
  assert.equal(read.revision, 120); assert.deepEqual(read.workspace, EMPTY);
  state.advance(60000);
  assert.equal((await json(await put(state, 'alice', subject, EMPTY, 120))).revision, 121);
  state.advance(60000);
  await json(await put(state, 'alice', subject, EMPTY, 121));
  const oldest = state.db.sqlite.prepare('SELECT MIN(minute) AS minute FROM flowline_workspace_write_limits').get().minute;
  assert.ok(oldest >= Math.floor(state.time / 60000) - 1);
});

test('global workspace limit permits only one concurrent write into the last remaining slot', async t => {
  const state = setup(t), alice = await member(state, 'alice'), bob = await member(state, 'bob');
  state.db.sqlite.prepare('INSERT INTO flowline_workspace_write_limits(subject,minute,requests) VALUES(?,?,?)').run('global', Math.floor(state.time / 60000), 999);
  const responses = await Promise.all([put(state, 'alice', alice, workspace('Alice')), put(state, 'bob', bob, workspace('Bob'))]);
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 429]);
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM flowline_workspaces').get().n, 1);
  assert.equal(state.db.sqlite.prepare("SELECT requests FROM flowline_workspace_write_limits WHERE subject='global'").get().requests, 1000);
  const loser = responses[0].status === 429 ? ['alice', alice] : ['bob', bob];
  assert.deepEqual(await json(await state.call('/api/workspace', loser[0], { headers: ownerHeader(loser[1]) })), { workspace: EMPTY, revision: 0 });
});

test('CAS conflicts, revoked users and failed quota transactions never consume successful-write quota', async t => {
  const state = setup(t), subject = await member(state, 'alice');
  await json(await put(state, 'alice', subject, EMPTY));
  await json(await put(state, 'alice', subject, EMPTY, 0), 409, 'revision_conflict');
  const count = () => state.db.sqlite.prepare("SELECT requests FROM flowline_workspace_write_limits WHERE subject='global'").get().requests;
  assert.equal(count(), 1);
  state.db.state.failBatchAt = 2;
  await json(await put(state, 'alice', subject, workspace('事务必须回滚'), 1), 503, 'storage_unavailable');
  state.db.state.failBatchAt = null;
  assert.equal(count(), 1); assert.equal(state.db.sqlite.prepare('SELECT revision FROM flowline_workspaces').get().revision, 1);
  await json(await state.call('/api/admin/members', 'owner', { method: 'PATCH', body: { subject, status: 'blocked' } }));
  await json(await put(state, 'alice', subject, EMPTY, 1), 403, 'access_blocked'); assert.equal(count(), 1);
});
