import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDiagram } from '../../dist/model.js';
import { pathToFileURL } from 'node:url';
import { prepareDesktopRuntime } from '../prepare-runtime.mjs';
import { startupAdvice } from '../startup.mjs';
import { prepareDesktopUI } from '../prepare-ui.mjs';
import { prepareDesktopAuth } from '../prepare-auth.mjs';

// Test the same staged server that ships in the installer. Never run a
// desktop setup transform in the source tree or open an actual app profile.
let startLocalService, stage;
before(async () => {
  stage = await mkdtemp(join(tmpdir(), 'flowline-desktop-stage-'));
  await mkdir(join(stage, 'desktop'));
  for (const name of ['package.json', 'desktop/service.mjs', 'server.mjs', 'server', 'drizzle', 'dist', 'worker']) {
    await cp(new URL('../../' + name, import.meta.url), join(stage, name), { recursive: true });
  }
  await prepareDesktopRuntime(stage);
  await prepareDesktopUI(stage);
  await prepareDesktopAuth(join(stage, 'dist'));
  ({ startLocalService } = await import(pathToFileURL(join(stage, 'desktop/service.mjs')).href));
});
after(async () => { if (stage) await rm(stage, { force: true, recursive: true }); });

const account = { name: '本机测试', email: 'owner@example.test', password: 'Desktop-local-test-2026' };
async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'flowline-desktop-'));
  const services = [];
  t.after(async () => {
    await Promise.all(services.map(service => service.close()));
    await rm(dataDir, { force: true, recursive: true, maxRetries: 4 });
  });
  return { dataDir, start: async () => {
    const service = await startLocalService({ dataDir });
    services.push(service);
    return service;
  } };
}

function call(service, path, body, headers = {}, method = body ? 'POST' : 'GET') {
  return fetch(service.origin + path, {
    method, redirect: 'manual',
    headers: { ...service.headers, Origin: service.origin, 'Content-Type': 'application/json', ...headers },
    body: body && JSON.stringify(body),
  });
}

test('desktop setup requires the current main process, remains same-origin and never exposes the setup token', async t => {
  const { dataDir, start } = await fixture(t);
  const app = await start();
  assert.match(app.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  const secret = (await readFile(join(dataDir, 'setup-token'), 'utf8')).trim();
  const stranger = { origin: app.origin };
  for (const path of ['/', '/auth', '/api/health', '/api/auth/status']) {
    assert.equal((await call(stranger, path)).status, 403);
  }
  assert.equal((await call(stranger, '/api/auth/setup', { ...account, token: secret })).status, 403);
  assert.equal((await call(app, '/api/auth/setup', account, { Origin: 'https://elsewhere.invalid' })).status, 403);
  assert.equal((await call(app, '/api/auth/setup', { ...account, name: 'x'.repeat(9000) })).status, 413);
  assert.equal((await call(app, '/api/auth/setup', { ...account, role: 'admin' })).status, 400);
  assert.equal((await call(app, '/api/auth/setup', { ...account, password: 'short' })).status, 400);
  const status = await (await call(app, '/api/auth/status')).json();
  assert.equal(status.setupRequired, true);
  assert.ok(!JSON.stringify(status).includes(secret));
  const response = await call(app, '/api/auth/setup', account);
  assert.equal(response.status, 201);
  assert.match(response.headers.get('set-cookie'), /HttpOnly/);
  const body = await response.json();
  assert.equal(body.account.role, 'owner');
  assert.ok(!JSON.stringify(body).includes(secret));
  assert.equal((await call(app, '/api/auth/setup', account)).status, 409);
});

test('desktop restart preserves work and login, rotates the private header and honors logout', async t => {
  const { start } = await fixture(t);
  const first = await start();
  const setup = await call(first, '/api/auth/setup', account);
  const subject = (await setup.json()).account.subject;
  const user = { Cookie: setup.headers.get('set-cookie').split(';')[0], 'X-Flowline-Workspace-Owner': subject };
  const diagram = createDiagram('blank-mind');
  diagram.name = '桌面作品';
  const workspace = { version: 1, documents: [diagram], templates: [], currentId: diagram.id };
  assert.equal((await call(first, '/api/workspace', { expectedRevision: 0, workspace }, user, 'PUT')).status, 200);
  await Promise.all([first.close(), first.close()]);
  const app = await start();
  assert.equal(app.origin, first.origin);
  assert.equal((await call(first, '/api/workspace', undefined, user)).status, 403);
  assert.equal((await call(app, '/', undefined, user)).status, 200);
  const saved = await call(app, '/api/workspace', undefined, user);
  assert.deepEqual((await saved.json()).workspace, workspace);
  assert.equal((await call(app, '/api/auth/logout', {}, user)).status, 200);
  assert.equal((await call(app, '/', undefined, user)).status, 302);
  assert.equal((await call(app, '/api/workspace', undefined, user)).status, 401);
  const login = await call(app, '/api/auth/login', { email: account.email, password: account.password });
  assert.equal((await login.json()).account.subject, subject);
});

test('if the old port is occupied, only a newly bound loopback origin receives desktop traffic', async t => {
  const { dataDir, start } = await fixture(t);
  let requests = 0;
  const other = createServer((_req, res) => { requests++; res.end(); });
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => new Promise(resolve => other.close(resolve)));
  const occupied = String(other.address().port);
  await writeFile(join(dataDir, 'desktop-port'), occupied);
  const app = await start();
  assert.notEqual(new URL(app.origin).port, occupied);
  assert.equal((await call(app, '/api/health')).status, 200);
  assert.equal(requests, 0);
});

test('desktop setup serves an account form with no terminal prompt', async t => {
  const { start } = await fixture(t);
  const app = await start();
  const html = await (await call(app, '/auth')).text();
  assert.doesNotMatch(html, /docker compose|setup-help|auth-token/);
  for (const id of ['name', 'email', 'password', 'confirmPassword', 'currentPassword']) assert.ok(html.includes('id="auth-' + id + '"'));
  const script = await (await call(app, '/auth.js')).text();
  assert.doesNotMatch(script, /fields\.token|setup-help/);
});

test('staged desktop runtime syncs the same model key on reopen and refuses damaged keys', async t => {
  const { dataDir, start } = await fixture(t);
  const key = join(dataDir, 'model-config-key');
  const app = await start();
  await app.close();
  const original = await readFile(key);
  assert.equal(original.length, 32);
  const next = await start();
  await next.close();
  assert.deepEqual(await readFile(key), original);
  await writeFile(key, 'damaged');
  await assert.rejects(start(), error => {
    assert.match(error.message, /Model encryption key is invalid/);
    assert.match(startupAdvice(error), /model-config-key 已损坏.*同一份备份/);
    return true;
  });
  assert.equal(await readFile(key, 'utf8'), 'damaged');
  await writeFile(key, original);
  const restored = await start();
  assert.equal((await call(restored, '/api/health')).status, 200);
});

test('only the staged personal client identifies this computer as the storage location', async () => {
  const local = file => readFile(join(stage, 'dist', file), 'utf8');
  assert.match(await local('index.html'), /<html [^>]*data-flowline-personal/);
  assert.match(await local('auth.js'), /登录本机工作台/);
  assert.match(await local('app.js'), /已保存到这台电脑/);
  assert.match(await local('account-ui.js'), /不.*自动同步到团队服务器/);
  assert.match(await local('dashboard-ui.js'), /本机工作台/);
  for (const file of ['app.js', 'cloud-workspace.js', 'library-client.js', 'account-ui.js']) {
    assert.doesNotMatch(await local(file), /云端|云空间/);
  }
  assert.doesNotMatch(await readFile(new URL('../../dist/index.html', import.meta.url), 'utf8'), /data-flowline-personal/);
  assert.match(await readFile(new URL('../../dist/app.js', import.meta.url), 'utf8'), /已保存到私有云空间/);
});

test('startup advice distinguishes key failures and SQLite errors without exposing raw messages', () => {
  for (const [error, pattern] of [
    [new Error('Model encryption key is missing'), /密钥.*缺失.*勿删除/],
    [new Error('Model encryption key cannot be safely opened'), /无法安全读取/],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 13 }, /空间不足/],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 5 + 256 }, /被占用/],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 26 }, /数据库可能已损坏/],
    [{ code: 'EACCES' }, /读写权限/],
    [{ code: 'ENOSPC' }, /空间不足/],
    [{}, /联系维护人员/],
  ]) {
    error.message = (error.message || '') + ' PRIVATE_CONTENT';
    assert.match(startupAdvice(error), pattern);
    assert.doesNotMatch(startupAdvice(error), /PRIVATE_CONTENT/);
  }
});
