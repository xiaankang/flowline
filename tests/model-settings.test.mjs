import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, unlink, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openDatabase } from '../server/sqlite.mjs';
import { createModelSettings, ModelSettingsError } from '../server/model-settings.mjs';
import { ModelTransportError } from '../server/model-transport.mjs';

const ORIGIN = 'http://localhost:4173', SECRET = 'fixture-personal-secret-not-real', BASE = 'https://model.example.test/v1';
const id = value => createHash('sha256').update(value).digest('hex');
const candidate = (expectedRevision = 0, more = {}) => ({ expectedRevision, mode: 'personal', baseUrl: BASE, model: 'test/model-1', apiKey: SECRET, ...more });
const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }));
async function fixture(t, options = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-model-settings-'));
  const db = openDatabase(path.join(directory, 'flowline.sqlite'));
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  const users = {};
  for (const [name, status] of [['alice', 'member'], ['bob', 'member'], ['admin', 'member'], ['pending', 'pending'], ['blocked', 'blocked']]) {
    const subject = id(name);
    users[name] = { subject, name, email: `${name}@example.test`, owner: name === 'admin' };
    db.sqlite.prepare('INSERT INTO flowline_auth_users VALUES(?,?,?,?,?,?,?)').run(subject, `${name}@example.test`, name, 'fixture-only', name === 'admin' ? 'admin' : 'user', 0, 0);
    db.sqlite.prepare('INSERT INTO flowline_members VALUES(?,?,?,?,?,?,?,?)').run(subject, name, `${name}@example.test`, status, '', 0, 0, 'fixture');
  }
  const calls = [], env = options.env || {};
  const transport = options.transport || (async (endpoint, init) => { calls.push({ endpoint, init }); return ok(); });
  const service = await createModelSettings({ db, dataDirectory: directory, env, transport, timeoutMs: options.timeoutMs });
  const context = name => ({ ...env, DB: db, AUTH_PROVIDER: 'local', AUTH_IDENTITY: users[name] || null });
  const account = name => ({ ...users[name], allowed: true, role: name === 'admin' ? 'owner' : 'member' });
  return { directory, db, service, calls, users, context, account,
    async call(method = 'GET', body, { user = 'alice', headers = {}, route = '/api/model-settings', signal } = {}) {
      const request = new Request(ORIGIN + route, { method, signal, headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': users[user]?.subject || '', ...headers }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) });
      return service.handle(request, context(user));
    },
  };
}
async function json(response, status = 200, code) {
  const result = await response.json(); assert.equal(response.status, status, JSON.stringify(result));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  if (code) assert.equal(result.error?.code, code);
  assert.ok(!JSON.stringify(result).includes(SECRET), 'Public responses never include API keys');
  return result;
}

test('fresh selfhost has clear unconfigured DTO; personal API key is encrypted, masked and isolated', async t => {
  const s = await fixture(t);
  assert.deepEqual(await json(await s.call()), { source: 'none', configured: false, revision: 0, personal: { baseUrl: '', model: '', hasApiKey: false, enabled: false }, default: { configured: false, model: '' } });
  const saved = await json(await s.call('PUT', candidate()));
  assert.equal(saved.source, 'personal'); assert.equal(saved.configured, true); assert.equal(saved.revision, 1); assert.equal(saved.personal.hasApiKey, true);
  assert.deepEqual(await json(await s.call()), saved);
  const row = s.db.sqlite.prepare('SELECT * FROM flowline_model_settings').get();
  assert.ok(!JSON.stringify(row).includes(SECRET)); assert.match(row.api_key_encrypted, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  const keyfile = path.join(s.directory, 'model-config-key'); assert.equal((await readFile(keyfile)).length, 32); assert.equal((await stat(keyfile)).mode & 0o777, 0o600);
  const resolved = await s.service.resolveProvider(s.account('alice'));
  assert.equal(resolved.config.key, SECRET); assert.equal(resolved.config.endpoint, BASE + '/chat/completions');
  assert.equal((await json(await s.call('GET', undefined, { user: 'bob' }))).personal.hasApiKey, false);
  assert.equal((await s.service.resolveProvider(s.account('bob'))).source, 'none');
  await json(await s.call('GET', undefined, { headers: { 'X-Flowline-Workspace-Owner': s.users.bob.subject } }), 409, 'account_changed');
  await json(await s.call('PUT', candidate(1, { subject: s.users.bob.subject })), 400, 'invalid_request');
});

test('retained key only follows the same normalized endpoint; default selection and deletion retain CAS tombstones', async t => {
  const s = await fixture(t, { env: { FLOWLINE_LLM_BASE_URL: 'http://operator.example.test/v1', FLOWLINE_LLM_API_KEY: 'operator-private-key', FLOWLINE_LLM_MODEL: 'default-model' } });
  assert.equal((await json(await s.call())).source, 'default');
  await json(await s.call('PUT', candidate()));
  await json(await s.call('PUT', candidate(1, { baseUrl: BASE + '/', model: 'new-model', apiKey: '' })));
  assert.equal((await s.service.resolveProvider(s.account('alice'))).config.key, SECRET);
  await json(await s.call('PUT', candidate(2, { baseUrl: 'https://other.example.test/v1', apiKey: '' })), 400, 'invalid_request');
  await json(await s.call('PUT', { expectedRevision: 2, mode: 'default' }));
  const defaults = await s.service.resolveProvider(s.account('alice')); assert.equal(defaults.source, 'default'); assert.equal(defaults.config.key, 'operator-private-key');
  await json(await s.call('PUT', candidate(3, { apiKey: undefined })));
  const cleared = await json(await s.call('DELETE', { expectedRevision: 4 })); assert.equal(cleared.revision, 5); assert.equal(cleared.personal.hasApiKey, false); assert.equal(cleared.source, 'default');
  await json(await s.call('PUT', candidate(0)), 409, 'model_settings_conflict');
  await json(await s.call('PUT', candidate(5, { apiKey: '' })), 400, 'invalid_request');
  assert.equal(s.db.sqlite.prepare('SELECT api_key_encrypted FROM flowline_model_settings').get().api_key_encrypted, null);
});

test('settings survive reopening with their original key; lost or invalid key fails closed and AAD rejects cross-account swaps', async t => {
  const s = await fixture(t); await json(await s.call('PUT', candidate()));
  const masterPath = path.join(s.directory, 'model-config-key'), master = await readFile(masterPath);
  const reopened = await createModelSettings({ db: s.db, dataDirectory: s.directory });
  assert.equal((await reopened.resolveProvider(s.account('alice'))).config.key, SECRET);
  // A fresh process must recover from disk alone, without the original
  // service's in-memory master key. No request to a model service is needed.
  const recovery = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { openDatabase } from ${JSON.stringify(new URL('../server/sqlite.mjs', import.meta.url).href)};
    import { createModelSettings } from ${JSON.stringify(new URL('../server/model-settings.mjs', import.meta.url).href)};
    const db = openDatabase(${JSON.stringify(path.join(s.directory, 'flowline.sqlite'))});
    try {
      const service = await createModelSettings({ db, dataDirectory: ${JSON.stringify(s.directory)} });
      const provider = await service.resolveProvider(${JSON.stringify(s.account('alice'))});
      assert.equal(provider.config.key, ${JSON.stringify(SECRET)});
      process.stdout.write('restored');
    } finally { await db.close(); }
  `], { timeout: 10000, maxBuffer: 4096 });
  assert.equal(recovery.stdout, 'restored');
  assert.deepEqual(await readFile(masterPath), master, 'Restart must preserve the original encryption key');
  await unlink(masterPath); await assert.rejects(createModelSettings({ db: s.db, dataDirectory: s.directory }), /encryption key is missing/);
  await writeFile(masterPath, Buffer.alloc(3), { mode: 0o600 }); await assert.rejects(createModelSettings({ db: s.db, dataDirectory: s.directory }), /key is invalid/);
  await writeFile(masterPath, master, { mode: 0o600 });
  const row = s.db.sqlite.prepare('SELECT * FROM flowline_model_settings').get();
  s.db.sqlite.prepare('INSERT INTO flowline_model_settings VALUES(?,?,?,?,?,?,?)').run(s.users.bob.subject, 'personal', row.base_url, row.model, row.api_key_encrypted, 1, 0);
  await assert.rejects(reopened.resolveProvider(s.account('bob')), error => error instanceof ModelSettingsError && error.code === 'model_key_unavailable');
});

test('concurrent save writes exactly one revision and stale deletes cannot replace the winner', async t => {
  const s = await fixture(t);
  const writes = await Promise.all([s.call('PUT', candidate()), s.call('PUT', candidate(0, { model: 'different-model' }))]);
  assert.deepEqual(writes.map(r => r.status).sort(), [200, 409]);
  const current = await json(await s.call()); assert.equal(current.revision, 1);
  await json(await s.call('DELETE', { expectedRevision: 0 }), 409, 'model_settings_conflict');
  assert.deepEqual(await json(await s.call()), current);
  const races = await Promise.all([s.call('DELETE', { expectedRevision: 1 }), s.call('PUT', candidate(1))]);
  assert.deepEqual(races.map(r => r.status).sort(), [200, 409]);
  assert.equal((await json(await s.call())).revision, 2);
});

test('connection test uses only draft credentials, no fallback or persisted mutation, and shares durable AI quota', async t => {
  const s = await fixture(t);
  const tested = await json(await s.call('POST', candidate(), { route: '/api/model-settings/test' }));
  assert.deepEqual(tested, { ok: true, model: 'test/model-1', source: 'personal' });
  assert.equal((await json(await s.call())).revision, 0); assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].init.headers.Authorization, 'Bearer ' + SECRET); assert.equal(s.calls[0].init.redirect, 'manual');
  assert.equal(JSON.parse(s.calls[0].init.body).max_tokens, 16);
  assert.equal(s.db.sqlite.prepare("SELECT requests FROM ai_usage_days WHERE subject='global'").get().requests, 1);
  await json(await s.call('PUT', candidate()));
  await json(await s.call('POST', candidate(1, { apiKey: '' }), { route: '/api/model-settings/test' }));
  await json(await s.call('POST', candidate(0, { apiKey: '' }), { route: '/api/model-settings/test' }), 409, 'model_settings_conflict');
  for (let i = 0; i < 4; i++) await json(await s.call('POST', candidate(1), { route: '/api/model-settings/test' }));
  const limited = await s.call('POST', candidate(1), { route: '/api/model-settings/test' }); await json(limited, 429, 'rate_limited'); assert.ok(Number(limited.headers.get('retry-after')) > 0);
  assert.equal(s.calls.length, 6); assert.equal((await json(await s.call())).revision, 1);
});

test('connection errors never disclose upstream responses, keys or endpoints and do not change saved settings', async t => {
  for (const [status, code] of [[401, 'model_auth_failed'], [404, 'model_endpoint_not_found'], [429, 'provider_rate_limited'], [302, 'model_redirect_blocked'], [500, 'model_test_failed']]) {
    const s = await fixture(t, { transport: async () => new Response('UPSTREAM_SECRET ' + SECRET, { status }) });
    await json(await s.call('PUT', candidate()));
    const response = await s.call('POST', candidate(1), { route: '/api/model-settings/test' });
    const body = await json(response, status === 429 ? 429 : status === 500 ? 502 : 400, code);
    assert.ok(!JSON.stringify(body).includes('UPSTREAM_SECRET')); assert.ok(!JSON.stringify(body).includes(BASE));
    assert.equal((await s.service.resolveProvider(s.account('alice'))).config.key, SECRET);
    assert.equal((await json(await s.call())).revision, 1);
  }
});

test('test timeout, cancellation, malformed response and transport safety rejection release leases', async t => {
  const timeout = await fixture(t, { timeoutMs: 10, transport: async () => new Promise(() => {}) });
  await json(await timeout.call('POST', candidate(), { route: '/api/model-settings/test' }), 504, 'model_test_timeout');
  assert.equal(timeout.db.sqlite.prepare('SELECT COUNT(*) n FROM ai_request_leases WHERE expires_at>?').get(Date.now()).n, 0);
  const cancelledState = await fixture(t), controller = new AbortController(); controller.abort();
  await json(await cancelledState.call('POST', candidate(), { route: '/api/model-settings/test', signal: controller.signal }), 499, 'cancelled');
  assert.equal(cancelledState.calls.length, 0);
  const malformed = await fixture(t, { transport: async () => new Response('NOT JSON ' + SECRET) });
  await json(await malformed.call('POST', candidate(), { route: '/api/model-settings/test' }), 502, 'model_test_invalid_response');
  const blocked = await fixture(t, { transport: async () => { throw new ModelTransportError('unsafe_model_url', 'Unsafe fixture target'); } });
  await json(await blocked.call('POST', candidate(), { route: '/api/model-settings/test' }), 400, 'unsafe_model_url');
});

test('settings require approved identity and same origin and reject unsafe or excessive input', async t => {
  const s = await fixture(t);
  for (const user of ['pending', 'blocked', 'anonymous']) {
    await json(await s.call('GET', undefined, { user }), user === 'anonymous' ? 401 : 403);
    await json(await s.call('PUT', candidate(), { user }), user === 'anonymous' ? 401 : 403);
  }
  await json(await s.call('PUT', candidate(), { headers: { Origin: 'https://evil.example' } }), 403, 'forbidden_origin');
  await json(await s.call('PUT', candidate(), { headers: { 'Sec-Fetch-Site': 'same-site' } }), 403, 'forbidden_origin');
  await json(await s.call('POST', candidate()), 405, 'method_not_allowed');
  await json(await s.call('GET', undefined, { route: '/api/model-settings?subject=x' }), 400, 'invalid_request');
  await json(await s.call('PUT', candidate(), { headers: { 'Content-Type': 'text/plain' } }), 415, 'invalid_request');
  await json(await s.call('PUT', candidate(), { headers: { 'Content-Length': '20000' } }), 413, 'request_too_large');
  for (const patch of [{ apiKey: 'A'.repeat(2049) }, { apiKey: 'bad\nkey' }, { model: 'invalid model' }, { expectedRevision: -1 }, { baseUrl: 'https://user:pass@model.example/v1' }, { baseUrl: 'https://model.example/v1?secret=foo' }, { baseUrl: 'https://model.example/v1/chat/completions' }]) await json(await s.call('PUT', candidate(0, patch)), 400);
  for (const baseUrl of ['http://127.0.0.1:9999/v1', 'https://127.0.0.1/v1', 'http://internal.example.test/v1']) await json(await s.call('PUT', candidate(0, { baseUrl })), 400, 'unsafe_model_url');
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_model_settings').get().n, 0);
});

test('explicit operator allowed origins enable local compatible models without exposing their configuration to others', async t => {
  const s = await fixture(t, { env: { FLOWLINE_LLM_ALLOWED_ORIGINS: 'http://127.0.0.1:11434' } });
  await json(await s.call('PUT', candidate(0, { baseUrl: 'http://127.0.0.1:11434/v1', model: 'local-model' })));
  assert.equal((await s.service.resolveProvider(s.account('alice'))).config.endpoint, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal((await json(await s.call('GET', undefined, { user: 'bob' }))).configured, false);
});
