import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createAuth } from '../server/auth.mjs';
import { openDatabase } from '../server/sqlite.mjs';

const ORIGIN = 'http://127.0.0.1:4173';
const TOKEN = 'local-fixture-bootstrap-token-not-a-deployed-secret';
const PASSWORD = 'fixture-only password 2026!';
const OWNER = { token: TOKEN, name: '本地管理员', email: 'owner@example.test', password: PASSWORD };
const digest = value => createHash('sha256').update(value).digest('hex');
function fixture(t, options = {}) {
  const db = openDatabase(':memory:'); t.after(() => db.close());
  const fixtureOrigin = options.origin || ORIGIN;
  let time = 2_000_000_000_000;
  const auth = createAuth({ db, origin: ORIGIN, setupToken: TOKEN, now: () => time, ...options });
  const request = (path, { method = path.endsWith('/status') ? 'GET' : 'POST', body = method === 'GET' ? undefined : {}, cookie, headers = {} } = {}) => new Request(fixtureOrigin + path, {
    method, headers: { Origin: fixtureOrigin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
  });
  return { db, auth, request, now: () => time, advance(ms) { time += ms; },
    call(path, options = {}) { return auth.handle(request(path, options), { ip: options.ip || '127.0.0.1' }); },
    identity(cookie, headers) { return auth.authenticate(request('/api/auth/status', { cookie, headers })); },
  };
}
async function result(response, status = 200, code) {
  const body = await response.json(); assert.equal(response.status, status, JSON.stringify(body));
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  if (code) assert.equal(body.error?.code, code);
  return { body, cookie: response.headers.get('Set-Cookie')?.split(';')[0], response };
}
const setup = state => state.call('/api/auth/setup', { body: OWNER }).then(response => result(response, 201));
const register = (state, name = 'Alice', email = `${name.toLowerCase()}@example.test`) => state.call('/api/auth/register', { body: { name, email, password: PASSWORD } }).then(response => result(response, 201));
const login = (state, email = OWNER.email, password = PASSWORD) => state.call('/api/auth/login', { body: { email, password } }).then(response => result(response));

test('local setup requires its private token, never trusts Sites headers, and cannot be repeated', async t => {
  const s = fixture(t), spoof = { 'oai-authenticated-user-id': 'admin', 'oai-authenticated-user-email': OWNER.email, 'oai-authenticated-user-full-name': encodeURIComponent(OWNER.name) };
  const status = await result(await s.call('/api/auth/status', { headers: spoof }));
  assert.deepEqual(status.body, { authProvider: 'local', setupRequired: true, registrationOpen: false, registration: 'approval', authenticated: false });
  assert.equal(await s.identity(undefined, spoof), null);
  await result(await s.call('/api/auth/register', { body: { name: 'first', email: 'first@example.test', password: PASSWORD } }), 409, 'setup_required');
  await result(await s.call('/api/auth/setup', { body: { ...OWNER, token: 'wrong' } }), 403, 'invalid_setup_token');
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_users').get().n, 0);
  const owner = await setup(s);
  assert.equal(owner.body.account.role, 'owner'); assert.equal(owner.body.account.allowed, true);
  assert.equal(owner.body.account.authProvider, 'local'); assert.equal(owner.body.account.signInUrl, '/auth');
  assert.match(owner.body.account.subject, /^[0-9a-f]{64}$/);
  assert.equal(s.auth.adminEmailHash(), digest(OWNER.email));
  assert.equal((await s.identity(owner.cookie, spoof)).owner, true);
  const row = s.db.sqlite.prepare('SELECT * FROM flowline_auth_users').get();
  assert.notEqual(row.password_hash, PASSWORD); assert.match(row.password_hash, /^scrypt\$32768\$8\$3\$/);
  assert.equal(s.db.sqlite.prepare('SELECT status FROM flowline_members').get().status, 'member');
  await result(await s.call('/api/auth/setup', { body: { ...OWNER, email: 'other@example.test' } }), 409, 'setup_complete');
  const ready = await result(await s.call('/api/auth/status', { cookie: owner.cookie }));
  assert.equal(ready.body.registrationOpen, true); assert.equal(ready.body.authenticated, true);
});

test('concurrent initialization and duplicate signup are atomic, with no orphan member or session', async t => {
  const s = fixture(t);
  const responses = await Promise.all([
    s.call('/api/auth/setup', { body: OWNER }),
    s.call('/api/auth/setup', { body: { ...OWNER, email: 'other@example.test' } }),
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_users').get().n, 1);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_members').get().n, 1);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_sessions').get().n, 1);
  const registrations = await Promise.all(Array.from({ length: 2 }, () => s.call('/api/auth/register', { body: { name: 'Alice', email: 'alice@example.test', password: PASSWORD } })));
  assert.deepEqual(registrations.map(r => r.status).sort(), [201, 409]);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_users').get().n, 2);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_members').get().n, 2);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_sessions').get().n, 2);
});

test('registration creates separate pending identities, unique salts, and no privilege from caller data', async t => {
  const s = fixture(t); await setup(s);
  const alice = await register(s), bob = await register(s, 'Bob');
  assert.equal(alice.body.account.role, 'pending'); assert.equal(alice.body.account.allowed, false);
  assert.notEqual(alice.body.account.subject, bob.body.account.subject);
  const a = await s.identity(alice.cookie, { 'oai-authenticated-user-id': 'owner', 'oai-authenticated-user-email': OWNER.email });
  assert.equal(a.email, 'alice@example.test'); assert.equal(a.owner, false);
  assert.equal((await s.identity(bob.cookie)).email, 'bob@example.test');
  const hashes = s.db.sqlite.prepare('SELECT password_hash FROM flowline_auth_users').all();
  assert.equal(new Set(hashes.map(row => row.password_hash)).size, 3);
  for (const extra of [{ role: 'admin' }, { subject: alice.body.account.subject }, { verified: true }]) {
    await result(await s.call('/api/auth/register', { body: { name: 'Eve', email: 'eve@example.test', password: PASSWORD, ...extra } }), 400, 'invalid_request');
  }
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_users').get().n, 3);
});

test('CSRF, methods, query parameters and bounded request parsing fail before mutations', async t => {
  const s = fixture(t);
  await result(await s.call('/api/auth/setup', { body: OWNER, headers: { Origin: 'https://evil.test' } }), 403, 'forbidden_origin');
  await result(await s.call('/api/auth/setup', { body: OWNER, headers: { 'Sec-Fetch-Site': 'cross-site' } }), 403, 'forbidden_origin');
  const noOrigin = s.request('/api/auth/setup', { body: OWNER }); noOrigin.headers.delete('Origin');
  await result(await s.auth.handle(noOrigin), 403, 'forbidden_origin');
  const get = await result(await s.call('/api/auth/setup', { method: 'GET', body: undefined }), 405, 'method_not_allowed'); assert.equal(get.response.headers.get('Allow'), 'POST');
  await result(await s.call('/api/auth/setup?role=admin', { body: OWNER }), 400, 'invalid_request');
  await result(await s.call('/api/auth/setup', { body: OWNER, headers: { 'Content-Type': 'text/plain' } }), 415, 'invalid_request');
  await result(await s.call('/api/auth/setup', { body: 'x'.repeat(8193) }), 413, 'request_too_large');
  await result(await s.call('/api/auth/setup', { body: '{' }), 400, 'invalid_request');
  await result(await s.call('/api/auth/setup', { body: { ...OWNER, password: 'short' } }), 400, 'invalid_request');
  await result(await s.call('/api/auth/setup', { body: { ...OWNER, name: '\n' } }), 400, 'invalid_request');
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_users').get().n, 0);
  assert.equal(await s.auth.handle(s.request('/api/unknown')), null);
});

test('session cookies are opaque, hashed at rest, non-fixable, expiring, and revoked on logout', async t => {
  const s = fixture(t), owner = await setup(s);
  assert.match(owner.response.headers.get('Set-Cookie'), /; HttpOnly; SameSite=Strict;/);
  assert.doesNotMatch(owner.response.headers.get('Set-Cookie'), /; Secure/);
  const stored = s.db.sqlite.prepare('SELECT token_hash FROM flowline_auth_sessions').get().token_hash;
  const raw = owner.cookie.split('=')[1]; assert.notEqual(raw, stored); assert.equal(digest(raw), stored);
  assert.equal(await s.identity(`${owner.cookie}; ${owner.cookie}`), null);
  assert.equal(await s.identity(`${owner.cookie.split('=')[0]}=attacker-chosen-session`), null);
  const again = await login(s); assert.notEqual(again.cookie, owner.cookie);
  assert.equal((await s.identity(again.cookie)).subject, owner.body.account.subject);
  await result(await s.call('/api/auth/logout', { cookie: owner.cookie }));
  assert.equal(await s.identity(owner.cookie), null); assert.ok(await s.identity(again.cookie));
  s.advance(7 * 86400000 + 1); assert.equal(await s.identity(again.cookie), null);
});

test('different localhost ports use independent cookie names and select only their own session from a shared jar', async t => {
  const production = fixture(t), qa = fixture(t, { origin: 'http://127.0.0.1:4176' });
  const owner = await setup(production);
  const qaOwner = await result(await qa.call('/api/auth/setup', { body: { ...OWNER, email: 'qa-owner@example.test' } }), 201);
  assert.notEqual(owner.cookie.split('=')[0], qaOwner.cookie.split('=')[0]);
  assert.match(owner.cookie, /^flowline_session_[a-f0-9]{12}=/);
  const cookieJar = `${owner.cookie}; ${qaOwner.cookie}`;
  assert.equal((await production.identity(cookieJar)).subject, owner.body.account.subject);
  assert.equal((await qa.identity(cookieJar)).subject, qaOwner.body.account.subject);
  assert.equal(await production.identity(qaOwner.cookie), null);
  assert.equal(await qa.identity(owner.cookie), null);
  await result(await qa.call('/api/auth/logout', { cookie: cookieJar }));
  assert.equal(await qa.identity(cookieJar), null);
  assert.equal((await production.identity(cookieJar)).subject, owner.body.account.subject);
});

test('password changes rotate own session and revoke all other sessions, preserving other accounts', async t => {
  const s = fixture(t), owner = await setup(s), ownerSecond = await login(s), alice = await register(s);
  await result(await s.call('/api/auth/password', { cookie: owner.cookie, body: { currentPassword: 'wrong', newPassword: 'A different password 2026!' } }), 401, 'invalid_credentials');
  assert.ok(await s.identity(ownerSecond.cookie));
  const changed = await result(await s.call('/api/auth/password', { cookie: owner.cookie, body: { currentPassword: PASSWORD, newPassword: 'A different password 2026!' } }));
  assert.notEqual(changed.cookie, owner.cookie);
  assert.equal(await s.identity(owner.cookie), null); assert.equal(await s.identity(ownerSecond.cookie), null);
  assert.ok(await s.identity(changed.cookie)); assert.ok(await s.identity(alice.cookie));
  await result(await s.call('/api/auth/login', { body: { email: OWNER.email, password: PASSWORD } }), 401, 'invalid_credentials');
  assert.ok((await login(s, OWNER.email, 'A different password 2026!')).cookie);
});

test('simultaneous password changes use one winner and never issue a stale valid session', async t => {
  const s = fixture(t), owner = await setup(s);
  const responses = await Promise.all(['Password choice alpha!', 'Password choice beta!'].map(newPassword => s.call('/api/auth/password', { cookie: owner.cookie, body: { currentPassword: PASSWORD, newPassword } })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const winner = await result(responses.find(r => r.status === 200));
  assert.ok(await s.identity(winner.cookie)); assert.equal(await s.identity(owner.cookie), null);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_sessions').get().n, 1);
});

test('login failure is generic and durable per-email limiting survives service reconstruction', async t => {
  const s = fixture(t); await setup(s);
  const missing = await result(await s.call('/api/auth/login', { body: { email: 'missing@example.test', password: PASSWORD } }), 401, 'invalid_credentials');
  const wrong = await result(await s.call('/api/auth/login', { body: { email: OWNER.email, password: 'wrong password' } }), 401, 'invalid_credentials');
  assert.deepEqual(missing.body, wrong.body);
  for (let i = 0; i < 7; i++) await result(await s.call('/api/auth/login', { body: { email: OWNER.email, password: 'wrong password' }, ip: `192.0.2.${i}` }), 401, 'invalid_credentials');
  const restarted = createAuth({ db: s.db, origin: ORIGIN, setupToken: TOKEN, now: s.now });
  const blocked = await result(await restarted.handle(s.request('/api/auth/login', { body: { email: OWNER.email, password: PASSWORD } }), { ip: '198.51.100.1' }), 429, 'rate_limited');
  assert.ok(Number(blocked.response.headers.get('Retry-After')) > 0);
  const limits = s.db.sqlite.prepare('SELECT key_hash FROM flowline_auth_limits').all();
  assert.ok(limits.every(row => /^[0-9a-f]{64}$/.test(row.key_hash)));
  s.advance(900000); assert.ok((await login(s)).cookie);
});

test('failed enrollment transaction rolls back credentials, membership, and sessions together', async t => {
  const s = fixture(t);
  s.db.sqlite.exec("CREATE TRIGGER fixture_reject_session BEFORE INSERT ON flowline_auth_sessions BEGIN SELECT RAISE(ABORT, 'PRIVATE_STORAGE_FAILURE'); END");
  const failed = await result(await s.call('/api/auth/setup', { body: OWNER }), 503, 'auth_unavailable');
  assert.doesNotMatch(JSON.stringify(failed.body), /PRIVATE_STORAGE_FAILURE/);
  for (const table of ['flowline_auth_users', 'flowline_members', 'flowline_auth_sessions']) assert.equal(s.db.sqlite.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0);
  s.db.sqlite.exec('DROP TRIGGER fixture_reject_session');
  await setup(s);
});

test('an exhausted global login budget rejects changing emails without growing quota keys', async t => {
  const s = fixture(t); await setup(s);
  const bucket = Math.floor(s.now() / 900000);
  s.db.sqlite.prepare('INSERT INTO flowline_auth_limits(scope,key_hash,bucket,attempts,expires_at) VALUES(?,?,?,?,?)').run('login-global', digest('flowline-auth-limit-v1\0global'), bucket, 600, (bucket + 1) * 900000);
  const before = s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_limits').get().n;
  for (let i = 0; i < 20; i++) await result(await s.call('/api/auth/login', { body: { email: `random-${i}@example.test`, password: PASSWORD }, ip: `192.0.2.${i}` }), 429, 'rate_limited');
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_limits').get().n, before);
});

test('HTTPS cookies require Secure and session retention is bounded per account', async t => {
  const s = fixture(t); await setup(s);
  assert.throws(() => createAuth({ db: s.db, origin: 'https://flowline.test', secureCookies: false }), /secure/);
  const secure = createAuth({ db: s.db, origin: 'https://flowline.test' });
  const response = await secure.handle(new Request('https://flowline.test/api/auth/login', { method: 'POST', headers: { Origin: 'https://flowline.test', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: OWNER.email, password: PASSWORD }) }), { ip: '192.0.2.1' });
  await result(response); assert.match(response.headers.get('Set-Cookie'), /; Secure$/);
  // This directly seeds old opaque sessions to exercise retention without 11 expensive logins.
  for (let i = 0; i < 12; i++) s.db.sqlite.prepare('INSERT INTO flowline_auth_sessions(token_hash,subject,created_at,expires_at) VALUES(?,?,?,?)').run(digest(`old-${i}`), s.db.sqlite.prepare('SELECT subject FROM flowline_auth_users').get().subject, s.now() - 1000 - i, s.now() + 100000);
  const newest = await login(s); assert.ok(await s.identity(newest.cookie));
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_sessions').get().n, 10);
});
