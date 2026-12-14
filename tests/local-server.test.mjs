import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createFlowlineServer } from '../server.mjs';
import { createDiagram, clone } from '../dist/model.js';
import * as Y from '../dist/vendor-yjs.js';
import { materializeCollabDocument, applyDiagramDiff, encodeBase64, decodeBase64 } from '../dist/collab-model.js';

const origin = 'http://localhost';
const password = 'Local-test-only-2026!';
async function fixture(t, extraEnv = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-http-'));
  let app, endpoint;
  async function start() {
    app = await createFlowlineServer({ env: { PORT: '0', FLOWLINE_PUBLIC_ORIGIN: origin, FLOWLINE_DATA_DIR: directory, ...extraEnv } });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${app.server.address().port}`;
  }
  await start();
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return {
    get db() { return app.db; },
    async restart() { await app.close(); await start(); },
    async call(route, user, body, { method = body === undefined ? 'GET' : 'POST', headers = {}, status = 200 } = {}) {
      // fetch intentionally prevents Host override; use actual HTTP to verify
      // the server's configured-authority boundary on an ephemeral local port.
      const result = await new Promise((resolve, reject) => {
        const request = http.request(endpoint + route, { method, headers: { Host: 'localhost', Origin: origin, 'Content-Type': 'application/json', ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(JSON.stringify(body)) }), ...(user ? { Cookie: user.cookie, 'X-Flowline-Workspace-Owner': user.subject } : {}), ...headers } }, response => {
          const chunks = []; response.on('data', part => chunks.push(part)); response.on('end', () => resolve({ status: response.statusCode, headers: new Headers(Object.entries(response.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join('; ') : value])), text: Buffer.concat(chunks).toString('utf8') }));
        }); request.on('error', reject); request.end(body === undefined ? undefined : JSON.stringify(body));
      });
      const text = result.text; let data; try { data = JSON.parse(text); } catch { data = text; }
      if (status !== null) assert.equal(result.status, status, JSON.stringify(data));
      return { data, status: result.status, headers: result.headers, cookie: result.headers.get('set-cookie')?.split(';')[0] };
    },
    async enroll(name, setup = false) {
      const body = { name, email: `${name}@example.test`, password, ...(setup ? { token: (await readFile(path.join(directory, 'setup-token'), 'utf8')).trim() } : {}) };
      const response = await this.call('/api/auth/' + (setup ? 'setup' : 'register'), null, body, { status: 201 });
      return { ...response.data.account, cookie: response.cookie };
    },
  };
}
const workspace = name => { const doc = createDiagram('flow'); doc.name = name; return { version: 1, documents: [doc], templates: [], currentId: doc.id }; };

test('personal models traverse real HTTP with isolated credentials, editable output and persistent settings', async t => {
  const calls = [];
  const graph = { kind: 'flow', title: '可继续编辑的流程', nodes: [{ id: 'start', type: 'start', label: '开始' }, { id: 'end', type: 'end', label: '结束' }], edges: [{ source: 'start', target: 'end' }] };
  const provider = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    calls.push({ authorization: req.headers.authorization, path: req.url, body });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: body.max_tokens === 16 ? 'OK' : JSON.stringify(graph) } }] }));
  });
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => provider.close(resolve)));
  const providerOrigin = `http://127.0.0.1:${provider.address().port}`;
  const s = await fixture(t, { FLOWLINE_LLM_ALLOWED_ORIGINS: providerOrigin });
  const alice = await s.enroll('alice', true), bob = await s.enroll('bob');
  await s.call('/api/admin/members', alice, { subject: bob.subject, status: 'member' }, { method: 'PATCH' });
  const input = { operation: 'generate', kind: 'flow', text: '开始，然后结束' };
  assert.equal((await s.call('/api/ai/status', alice)).data.configured, false);
  assert.equal((await s.call('/api/model-settings', alice)).data.source, 'none');
  await s.call('/api/ai', alice, input, { status: 503 });
  assert.equal(calls.length, 0);
  const draft = { expectedRevision: 0, mode: 'personal', baseUrl: providerOrigin + '/v1', model: 'fixture-model', apiKey: 'synthetic-alice-key' };
  await s.call('/api/model-settings/test', alice, draft);
  assert.equal((await s.call('/api/model-settings', alice)).data.source, 'none');
  const saved = (await s.call('/api/model-settings', alice, draft, { method: 'PUT' })).data;
  assert.equal(saved.personal.hasApiKey, true); assert.ok(!JSON.stringify(saved).includes(draft.apiKey));
  await s.call('/api/model-settings', bob, { ...draft, apiKey: 'synthetic-bob-key' }, { method: 'PUT' });
  const generated = (await s.call('/api/ai', alice, input)).data;
  assert.equal(generated.graph.title, graph.title);
  await s.call('/api/ai', bob, input);
  assert.deepEqual(calls.map(call => call.authorization), ['Bearer synthetic-alice-key', 'Bearer synthetic-alice-key', 'Bearer synthetic-bob-key']);
  for (const call of calls) { assert.equal(call.path, '/v1/chat/completions'); assert.equal(call.body.model, 'fixture-model'); assert.equal(call.body.stream, false); assert.equal(call.body.reasoning_effort, undefined); assert.equal(call.body.response_format, undefined); }
  const beforeRejected = calls.length;
  await s.call('/api/ai', bob, input, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
  await s.call('/api/model-settings', bob, undefined, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
  await s.call('/api/model-settings', alice, { ...draft, expectedRevision: 1, baseUrl: providerOrigin + '/other', apiKey: '' }, { method: 'PUT', status: 400 });
  assert.equal(calls.length, beforeRejected);
  await s.restart();
  assert.equal((await s.call('/api/model-settings', alice)).data.revision, 1);
  await s.call('/api/ai', alice, input);
  assert.equal(calls.at(-1).authorization, 'Bearer synthetic-alice-key');
  const { graphToDiagram } = await import('../dist/ai-graph.js');
  const diagram = graphToDiagram(generated.graph); diagram.nodes[0].label = '生成后修改并保存';
  const personal = { version: 1, documents: [diagram], templates: [], currentId: diagram.id };
  await s.call('/api/workspace', alice, { expectedRevision: 0, workspace: personal }, { method: 'PUT' });
  assert.equal((await s.call('/api/workspace', alice)).data.workspace.documents[0].nodes[0].label, '生成后修改并保存');
  await s.call('/api/model-settings', alice, { expectedRevision: 1 }, { method: 'DELETE' });
  assert.equal((await s.call('/api/ai/status', alice)).data.configured, false);
  assert.equal((await s.call('/api/ai/status', bob)).data.configurationSource, 'personal');
});

test('local HTTP boundary rejects spoofed identities, foreign hosts/origins and private files', async t => {
  const s = await fixture(t);
  assert.equal((await s.call('/api/health')).data.storage, 'sqlite');
  assert.equal((await s.call('/api/auth/status')).data.setupRequired, true);
  const forged = { 'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': 'admin@example.test', 'x-forwarded-host': 'evil.test' };
  assert.equal((await s.call('/api/account', null, undefined, { headers: forged })).data.authenticated, false);
  assert.equal((await s.call('/api/ai/status', null, undefined, { headers: forged, status: 401 })).data.signInPath, '/auth');
  assert.equal((await s.call('/api/collab/rooms', null, undefined, { headers: forged, status: 401 })).data.signInUrl, '/auth');
  await s.call('/api/account', null, undefined, { headers: { Host: 'evil.test' }, status: 421 });
  await s.call('/api/auth/setup', null, { token: 'bad', name: 'bad', email: 'bad@example.test', password }, { headers: { Origin: 'https://evil.test' }, status: 403 });
  for (const file of ['/data/setup-token', '/.env.local', '/server.mjs', '/server/auth.mjs', '/.openai/hosting.json']) await s.call(file, null, undefined, { status: 404 });
  const page = await s.call('/auth'); assert.match(page.data, /auth.js/); assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const secure = await s.call('/api/account'); assert.equal(secure.headers.get('x-content-type-options'), 'nosniff'); assert.equal(secure.headers.get('cache-control'), 'no-store');
  const admin = await s.enroll('admin', true);
  assert.equal((await s.call('/api/account', admin)).data.authProvider, 'local');
  await s.call('/api/auth/logout', admin, undefined, { status: 405 });
  await s.call('/api/auth/logout', admin, {}, { headers: { Origin: '' }, status: 403 });
  assert.equal((await s.call('/api/account', admin)).data.authenticated, true);
});

test('real sessions preserve account isolation, save CAS, collaborative access and persistence after restart', async t => {
  const s = await fixture(t), admin = await s.enroll('admin', true), alice = await s.enroll('alice'), bob = await s.enroll('bob');
  for (const user of [alice, bob]) {
    assert.equal(user.allowed, true);
    assert.deepEqual((await s.call('/api/workspace', user)).data.workspace.documents, []);
  }
  await s.call('/api/admin/members', alice, undefined, { status: 403 });
  const a = workspace('Alice private'), b = workspace('Bob private');
  await s.call('/api/workspace', alice, { expectedRevision: 0, workspace: a }, { method: 'PUT' });
  await s.call('/api/workspace', bob, { expectedRevision: 0, workspace: b }, { method: 'PUT' });
  assert.deepEqual((await s.call('/api/workspace', bob)).data.workspace, b);
  await s.call('/api/workspace', bob, undefined, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
  const first = clone(a), second = clone(a); first.documents[0].name = 'Candidate 1'; second.documents[0].name = 'Candidate 2';
  const race = await Promise.all([first, second].map(value => s.call('/api/workspace', alice, { expectedRevision: 1, workspace: value }, { method: 'PUT', status: null })));
  assert.deepEqual(race.map(value => value.status).sort(), [200, 409]);
  const stored = (await s.call('/api/workspace', alice)).data; assert.equal(stored.revision, 2);
  const room = (await s.call('/api/collab/rooms', alice, { diagram: a.documents[0] }, { status: 201 })).data;
  const base = '/api/collab/rooms/' + room.room.id;
  await s.call(base, admin, undefined, { status: 403 });
  await s.call(base, bob, undefined, { status: 403 });
  await s.call(base + '/members', alice, { email: bob.email, role: 'viewer' }, { method: 'PUT' });
  const da = new Y.Doc(), db = new Y.Doc(); t.after(() => { da.destroy(); db.destroy(); });
  Y.applyUpdate(da, decodeBase64(room.state)); Y.applyUpdate(db, decodeBase64(room.state));
  const edit = (doc, index, text) => { const before = materializeCollabDocument(doc), after = clone(before), vector = Y.encodeStateVector(doc); after.nodes[index].label = text; applyDiagramDiff(doc, before, after, 'local'); return encodeBase64(Y.encodeStateAsUpdate(doc, vector)); };
  const updateB = edit(db, 1, 'Bob collaborative edit');
  const sync = (user, doc, update, status = 200) => s.call(base + '/sync', user, { clientId: user.name + '-tab', stateVector: encodeBase64(Y.encodeStateVector(doc)), ...(update ? { update } : {}) }, { status });
  await sync(bob, db, updateB, 403);
  await s.call(base + '/members', alice, { email: bob.email, role: 'editor' }, { method: 'PUT' });
  const undo = new Y.UndoManager([da.getMap('meta'), da.getMap('nodes'), da.getMap('edges')], { trackedOrigins: new Set(['local']) });
  const oldText = materializeCollabDocument(da).nodes[0].label;
  const updateA = edit(da, 0, 'Alice collaborative edit');
  const synced = await Promise.all([sync(alice, da, updateA), sync(bob, db, updateB)]);
  Y.applyUpdate(da, decodeBase64(synced[0].data.update)); Y.applyUpdate(db, decodeBase64(synced[1].data.update));
  Y.applyUpdate(da, decodeBase64((await sync(alice, da)).data.update));
  const vector = Y.encodeStateVector(da); undo.undo();
  await sync(alice, da, encodeBase64(Y.encodeStateAsUpdate(da, vector)));
  const checked = new Y.Doc(); t.after(() => checked.destroy());
  Y.applyUpdate(checked, decodeBase64((await s.call(base, bob)).data.state));
  assert.equal(materializeCollabDocument(checked).nodes[0].label, oldText);
  assert.equal(materializeCollabDocument(checked).nodes[1].label, 'Bob collaborative edit');
  undo.destroy();
  const limits = (await s.call('/api/ai/status', alice)).data.limits; assert.equal(limits.requestsPerMinute, 6); assert.equal(limits.scope, 'persistent-sqlite');
  await s.restart();
  assert.equal((await s.call('/api/auth/status')).data.setupRequired, false);
  assert.equal((await s.call('/api/account', alice)).data.subject, alice.subject);
  assert.deepEqual((await s.call('/api/workspace', alice)).data, stored);
  assert.deepEqual((await s.call('/api/workspace', bob)).data.workspace, b);
  assert.equal((await s.call(base, bob)).data.room.role, 'editor');
  const changed = await s.call('/api/auth/password', alice, { currentPassword: password, newPassword: password + '-changed' });
  assert.equal((await s.call('/api/account', alice)).data.authenticated, false);
  const fresh = { ...alice, cookie: changed.cookie };
  assert.equal((await s.call('/api/account', fresh)).data.subject, alice.subject);
  await s.call('/api/auth/logout', fresh, {});
  await s.call('/api/workspace', fresh, undefined, { status: 401 });
  await s.call('/api/admin/members', admin, { subject: bob.subject, status: 'blocked' }, { method: 'PATCH' });
  await s.call(base, bob, undefined, { status: 403 });
  await s.call('/api/ai/status', bob, undefined, { status: 403 });
});

test('JS and CSS revalidate privately, including HEAD, without caching HTML, APIs or errors', async t => {
  const s = await fixture(t);
  for (const path of ['/auth.js', '/styles.css']) {
    const first = await s.call(path);
    const tag = first.headers.get('etag');
    assert.match(tag, /^"[^"]+"$/);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache');
    assert.ok(first.data.length > 0);
    const head = await s.call(path, null, undefined, { method: 'HEAD' });
    assert.equal(head.data, '');
    assert.equal(head.headers.get('etag'), tag);
    for (const [method, validator] of [['GET', tag], ['GET', `"old", W/${tag}`], ['HEAD', tag], ['GET', '*']]) {
      const result = await s.call(path, null, undefined, { method, headers: { 'If-None-Match': validator }, status: 304 });
      assert.equal(result.data, '');
      for (const header of ['etag', 'cache-control', 'content-type', 'content-security-policy', 'x-content-type-options']) {
        assert.ok(result.headers.get(header));
        assert.equal(result.headers.get(header), first.headers.get(header));
      }
      assert.notEqual(result.headers.get('x-request-id'), first.headers.get('x-request-id'));
    }
    const changed = await s.call(path, null, undefined, { headers: { 'If-None-Match': '"old"' } });
    assert.equal(changed.data, first.data);
    assert.equal(changed.headers.get('etag'), tag);
  }
  for (const [path, status, method = 'GET'] of [
    ['/auth', 200], ['/auth-night.svg', 200], ['/', 302], ['/api/account', 200],
    ['/missing.js', 404], ['/auth.js', 405, 'POST'], ['/api/missing.css', 404],
  ]) {
    const result = await s.call(path, null, undefined, { method, headers: { 'If-None-Match': '*' }, status });
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.has('etag'), false);
  }
});

test('workspace entry requires a session and retains private or collaboration destinations across login', async t => {
  const s = await fixture(t);
  for (const route of ['/', '/?doc=private-test', '/?collab=shared-test', '/index.html?doc=private-test', '/INDEX.html?collab=shared-test']) {
    const result = await s.call(route, null, undefined, { status: 302 });
    const target = new URL(result.headers.get('location'), origin);
    assert.equal(target.pathname, '/auth');
    assert.equal(target.searchParams.get('return_to'), '/' + new URL(route, origin).search);
    assert.equal(result.data, '');
    assert.equal(result.headers.get('cache-control'), 'no-store');
  }
  await s.call('/', null, undefined, { method: 'HEAD', status: 302 });
  await s.call('/', null, undefined, { headers: { Cookie: 'flowline_session=fake', 'oai-authenticated-user-id': 'owner' }, status: 302 });
  assert.match((await s.call('/auth')).data, /auth.js/);
  assert.match((await s.call('/auth.html')).data, /auth.js/);
  await s.call('/auth.css');
  assert.equal((await s.call('/auth-night.svg')).headers.get('content-type'), 'image/svg+xml');
  const admin = await s.enroll('admin', true);
  assert.match((await s.call('/?doc=private-test', admin)).data, /app.js/);
  await s.call('/index.html', admin, undefined, { method: 'HEAD' });
  await s.call('/api/auth/logout', admin, {});
  await s.call('/?doc=private-test', admin, undefined, { status: 302 });
  const expired = await s.enroll('expired');
  s.db.sqlite.prepare('UPDATE flowline_auth_sessions SET expires_at=? WHERE subject=?').run(Date.now() - 1, expired.subject);
  assert.equal((await s.call('/api/auth/status', expired)).data.authenticated, false);
  for (const route of ['/?doc=private-test', '/index.html?collab=shared-test']) {
    const result = await s.call(route, expired, undefined, { status: 302 });
    assert.equal(new URL(result.headers.get('location'), origin).searchParams.get('return_to'), '/' + new URL(route, origin).search);
  }
});
