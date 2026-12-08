import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../server/sqlite.mjs';
import { createAuth } from '../server/auth.mjs';
import { resetPassword, readTerminalPasswords } from '../scripts/reset-password.mjs';

const ORIGIN = 'http://127.0.0.1:4173', OLD = 'Reset fixture old password!', NEXT = 'Reset fixture new password!';
const script = fileURLToPath(new URL('../scripts/reset-password.mjs', import.meta.url));
async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flowline-reset-'));
  const db = openDatabase(path.join(directory, 'flowline.sqlite'));
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  const auth = createAuth({ db, origin: ORIGIN, setupToken: 'fixture-bootstrap' });
  const request = (route, body, cookie) => new Request(ORIGIN + route, { method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  const ownerResponse = await auth.handle(request('/api/auth/setup', { token: 'fixture-bootstrap', name: 'Owner', email: 'owner@example.test', password: OLD }));
  assert.equal(ownerResponse.status, 201);
  const owner = (await ownerResponse.json()).account, ownerCookie = ownerResponse.headers.get('Set-Cookie').split(';')[0];
  const friendResponse = await auth.handle(request('/api/auth/register', { name: 'Friend', email: 'friend@example.test', password: OLD }));
  assert.equal(friendResponse.status, 201);
  const friend = (await friendResponse.json()).account, friendCookie = friendResponse.headers.get('Set-Cookie').split(';')[0];
  for (const [subject, payload] of [[owner.subject, '{"owner":"keep this"}'], [friend.subject, '{"friend":"preserve this"}']]) db.sqlite.prepare('INSERT INTO flowline_workspaces(subject,payload,revision,updated_at,write_token) VALUES(?,?,3,1,?)').run(subject, payload, 'fixture-token');
  const identity = cookie => auth.authenticate(new Request(ORIGIN + '/api/account', { headers: { Cookie: cookie } }));
  return { directory, db, auth, request, owner, ownerCookie, friend, friendCookie, identity };
}
function cli(directory, args, stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env: { ...process.env, FLOWLINE_DATA_DIR: directory }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', reject); child.once('close', code => resolve({ code, stdout, stderr }));
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.stdin.end(stdin);
  });
}

test('password recovery changes only the target password and revokes its sessions without changing roles or files', async t => {
  const s = await fixture(t);
  const before = s.db.sqlite.prepare('SELECT * FROM flowline_workspaces ORDER BY subject').all();
  const memberBefore = s.db.sqlite.prepare('SELECT * FROM flowline_members ORDER BY subject').all();
  const changed = await resetPassword({ db: s.db, email: 'OWNER@EXAMPLE.TEST', password: NEXT });
  assert.equal(changed.subject, s.owner.subject); assert.equal(changed.revokedSessions, 1);
  assert.equal(await s.identity(s.ownerCookie), null); assert.ok(await s.identity(s.friendCookie));
  assert.deepEqual(s.db.sqlite.prepare('SELECT * FROM flowline_workspaces ORDER BY subject').all(), before);
  assert.deepEqual(s.db.sqlite.prepare('SELECT * FROM flowline_members ORDER BY subject').all(), memberBefore);
  assert.equal(s.db.sqlite.prepare('SELECT role FROM flowline_auth_users WHERE subject=?').get(s.owner.subject).role, 'admin');
  assert.equal((await s.auth.handle(s.request('/api/auth/login', { email: 'owner@example.test', password: OLD }))).status, 401);
  assert.equal((await s.auth.handle(s.request('/api/auth/login', { email: 'owner@example.test', password: NEXT }))).status, 200);
  assert.equal((await s.auth.handle(s.request('/api/auth/login', { email: 'friend@example.test', password: OLD }))).status, 200);
});

test('simultaneous recovery uses password CAS and one winner; unknown users are never created', async t => {
  const s = await fixture(t);
  await assert.rejects(resetPassword({ db: s.db, email: 'missing@example.test', password: NEXT }), /不会创建/);
  const responses = await Promise.allSettled([NEXT, 'Another reset fixture password!'].map(password => resetPassword({ db: s.db, email: 'friend@example.test', password })));
  assert.equal(responses.filter(result => result.status === 'fulfilled').length, 1);
  const failure = responses.find(result => result.status === 'rejected'); assert.match(failure.reason.message, /同时发生变化/);
  assert.equal(s.db.sqlite.prepare('SELECT COUNT(*) n FROM flowline_auth_users').get().n, 2);
  assert.equal(s.db.sqlite.prepare('SELECT role FROM flowline_auth_users WHERE subject=?').get(s.friend.subject).role, 'user');
  assert.ok(await s.identity(s.ownerCookie)); assert.equal(await s.identity(s.friendCookie), null);
});

test('session revocation failure rolls back the password update atomically', async t => {
  const s = await fixture(t), oldHash = s.db.sqlite.prepare('SELECT password_hash FROM flowline_auth_users WHERE subject=?').get(s.owner.subject).password_hash;
  s.db.sqlite.exec("CREATE TRIGGER fixture_reject_revoke BEFORE DELETE ON flowline_auth_sessions BEGIN SELECT RAISE(ABORT, 'PRIVATE_REVOKE_FAILURE'); END");
  await assert.rejects(resetPassword({ db: s.db, email: 'owner@example.test', password: NEXT }), /PRIVATE_REVOKE_FAILURE/);
  assert.equal(s.db.sqlite.prepare('SELECT password_hash FROM flowline_auth_users WHERE subject=?').get(s.owner.subject).password_hash, oldHash);
  assert.ok(await s.identity(s.ownerCookie));
});

test('CLI reads two password lines from stdin, keeps secrets out of output, and refuses password arguments', async t => {
  const s = await fixture(t);
  const response = await cli(s.directory, ['owner@example.test'], `${NEXT}\n${NEXT}\n`);
  assert.equal(response.code, 0, response.stderr); assert.match(response.stdout, /密码已重置/);
  assert.ok(!(response.stdout + response.stderr).includes(NEXT));
  assert.equal(await s.identity(s.ownerCookie), null); assert.ok(await s.identity(s.friendCookie));
  const badArgs = await cli(s.directory, ['owner@example.test', NEXT], '');
  assert.equal(badArgs.code, 1); assert.ok(!(badArgs.stdout + badArgs.stderr).includes(NEXT));
  assert.equal((await s.auth.handle(s.request('/api/auth/login', { email: 'owner@example.test', password: NEXT }))).status, 200);
});

test('CLI rejects mismatch, weak passwords and oversized stdin without modifying accounts', async t => {
  const s = await fixture(t), oldHash = s.db.sqlite.prepare('SELECT password_hash FROM flowline_auth_users WHERE subject=?').get(s.owner.subject).password_hash;
  for (const stdin of [`${NEXT}\nnot matching\n`, 'short\nshort\n', 'x'.repeat(1025), `${NEXT}\n${NEXT}\nextra\n`]) {
    const response = await cli(s.directory, ['owner@example.test'], stdin);
    assert.equal(response.code, 1); assert.ok(!(response.stdout + response.stderr).includes(NEXT));
    assert.equal(s.db.sqlite.prepare('SELECT password_hash FROM flowline_auth_users WHERE subject=?').get(s.owner.subject).password_hash, oldHash);
  }
  assert.ok(await s.identity(s.ownerCookie));
});

test('terminal prompt disables echo, handles corrections and restores terminal mode on success or cancel', async () => {
  const input = new PassThrough(); input.isTTY = true; input.isRaw = false; const modes = [];
  input.setRawMode = mode => { modes.push(mode); input.isRaw = mode; return input; };
  let visible = ''; const output = { write(value) { visible += value; } };
  const done = readTerminalPasswords(input, output);
  input.write(`${NEXT}x\u007f\r\n${NEXT}\r\n`);
  assert.deepEqual(await done, [NEXT, NEXT]); assert.deepEqual(modes, [true, false]);
  assert.ok(!visible.includes(NEXT)); assert.match(visible, /不回显/);
  const cancelled = readTerminalPasswords(input, output);
  input.write('\u0003');
  await assert.rejects(cancelled, /已取消/); assert.equal(input.isRaw, false);
  input.destroy();
});
