import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDiagnostics, DIAGNOSTIC_LIMITS } from '../server/diagnostics.mjs';
import { createFlowlineServer } from '../server.mjs';
import { createDiagram } from '../dist/model.js';
import { diagnose } from '../scripts/diagnose.mjs';

const origin = 'http://localhost';
async function fixture(t, logger) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-diagnostics-')), lines = [];
  const app = await createFlowlineServer({ env: { PORT: '0', FLOWLINE_PUBLIC_ORIGIN: origin, FLOWLINE_DATA_DIR: directory }, diagnosticLogger: logger || (line => lines.push(line)) });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  async function call(route, user, body, { method = body === undefined ? 'GET' : 'POST', headers = {} } = {}) {
    const serialized = body === undefined ? undefined : JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const request = http.request({ hostname: '127.0.0.1', port: app.server.address().port, path: route, method,
        headers: { Host: 'localhost', Origin: origin, 'Content-Type': 'application/json', ...(serialized ? { 'Content-Length': Buffer.byteLength(serialized) } : {}), ...(user ? { Cookie: user.cookie, 'X-Flowline-Workspace-Owner': user.subject } : {}), ...headers } }, response => {
        const chunks = []; response.on('data', part => chunks.push(part)); response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8'); let data; try { data = JSON.parse(text); } catch { data = text; }
          resolve({ status: response.statusCode, data, headers: response.headers, text, cookie: response.headers['set-cookie']?.[0]?.split(';')[0] });
        });
      }); request.on('error', reject); request.end(serialized);
    });
  }
  async function enroll(name, setup = false) {
    const response = await call('/api/auth/' + (setup ? 'setup' : 'register'), null, { name, email: `${name}@example.test`, password: 'Diagnostics-only-2026!', ...(setup ? { token: (await readFile(path.join(directory, 'setup-token'), 'utf8')).trim() } : {}) });
    assert.equal(response.status, 201); return { ...response.data.account, cookie: response.cookie };
  }
  return { app, directory, lines, call, enroll };
}

test('diagnostics require a real administrator, obey origin/account checks, and do not enrich public health', async t => {
  const s = await fixture(t), admin = await s.enroll('private-admin', true), member = await s.enroll('private-member');
  for (const headers of [{}, { 'oai-authenticated-user-id': admin.subject, 'oai-authenticated-user-email': admin.email }]) assert.equal((await s.call('/api/diagnostics', null, undefined, { headers })).status, 401);
  assert.equal((await s.call('/api/diagnostics', member)).status, 403);
  for (const headers of [{ Origin: 'https://foreign.example' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) assert.equal((await s.call('/api/diagnostics', admin, undefined, { headers })).status, 403);
  assert.equal((await s.call('/api/diagnostics', admin, undefined, { headers: { 'X-Flowline-Workspace-Owner': member.subject } })).status, 409);
  assert.equal((await s.call('/api/diagnostics', admin, {}, { method: 'POST' })).status, 405);
  const report = await s.call('/api/diagnostics', admin, undefined, { headers: { 'Sec-Fetch-Site': 'none' } });
  assert.equal(report.status, 200); assert.equal(report.data.sqlite.readable, true);
  assert.match(report.data.version, /^\d+\.\d+\.\d+/); assert.ok(report.data.uptimeSeconds >= 0);
  assert.equal(report.data.capacity.workspace.historyPerDocument, 50);
  assert.equal(report.headers['cache-control'], 'no-store');
  for (const privateValue of [admin.email, admin.subject, member.email, s.directory, admin.cookie]) assert.ok(!report.text.includes(privateValue));
  assert.deepEqual((await s.call('/api/health')).data, { ok: true, version: JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version, storage: 'sqlite', authentication: 'local' });
  const probe = await diagnose({ env: { PORT: s.app.server.address().port, FLOWLINE_PUBLIC_ORIGIN: origin } });
  assert.equal(probe.ok, true); assert.equal(probe.checks.service.sqliteReadable, true);
});

test('HTTP failures carry fresh server request IDs and bounded logs exclude private request data', async t => {
  const s = await fixture(t), admin = await s.enroll('diagnostic-admin', true);
  const doc = createDiagram('flow'); doc.name = 'PRIVATE-DOCUMENT-TITLE';
  const workspace = { version: 1, documents: [doc], templates: [], currentId: doc.id };
  const saved = await s.call('/api/workspace', admin, { expectedRevision: 0, workspace }, { method: 'PUT' });
  assert.equal(saved.status, 200); assert.match(saved.headers['x-request-id'], /^[a-f0-9]{32}$/);
  const injected = 'deadbeef'.repeat(4);
  const conflict = await s.call('/api/workspace', admin, { expectedRevision: 0, workspace }, { method: 'PUT', headers: { 'X-Request-Id': injected, Authorization: 'Bearer PRIVATE-API-KEY', 'User-Agent': 'PRIVATE-USER-AGENT' } });
  assert.equal(conflict.status, 409); assert.equal(conflict.data.error.requestId, conflict.headers['x-request-id']);
  assert.notEqual(conflict.data.error.requestId, injected); assert.notEqual(conflict.data.error.requestId, saved.headers['x-request-id']);
  const ai = await s.call('/api/ai', admin, { operation: 'generate', kind: 'flow', text: 'PRIVATE-PROMPT' });
  assert.equal(ai.status, 503); assert.equal(ai.data.error.requestId, ai.headers['x-request-id']);
  // Real collaboration creation and sync polls must not produce normal polling logs.
  const created = await s.call('/api/collab/rooms', admin, { diagram: doc }); assert.equal(created.status, 201);
  const before = s.lines.length;
  for (let i = 0; i < 4; i++) assert.equal((await s.call('/api/collab/rooms/' + created.data.room.id + '/sync', admin, { clientId: 'diagnostic-poll', stateVector: 'AA==' })).status, 200);
  assert.equal(s.lines.length, before);
  for (let i = 0; i < 25; i++) assert.equal((await s.call(`/api/private-file-${i}?secret=PRIVATE-QUERY`, admin)).status, 404);
  const report = (await s.call('/api/diagnostics', admin)).data;
  assert.equal(report.categories.save.requests, 2); assert.equal(report.categories.save.failures, 1);
  assert.equal(report.categories.ai.failures, 1); assert.equal(report.categories.collab.requests, 5);
  assert.equal(report.recentFailures.length, DIAGNOSTIC_LIMITS.recentFailures);
  assert.equal(Object.keys(report.categories).length, DIAGNOSTIC_LIMITS.categories);
  assert.ok(s.lines.some(line => JSON.parse(line).requestId === conflict.data.error.requestId));
  const encoded = JSON.stringify({ report, logs: s.lines });
  for (const privateValue of [doc.id, doc.name, admin.email, admin.subject, admin.cookie, created.data.room.id, injected, 'PRIVATE-PROMPT', 'PRIVATE-QUERY', 'PRIVATE-API-KEY', 'PRIVATE-USER-AGENT', '/api/private-file-', '/api/workspace']) assert.ok(!encoded.includes(privateValue), privateValue);
  for (const line of s.lines) assert.deepEqual(Object.keys(JSON.parse(line)).sort(), ['category', 'durationMs', 'errorKind', 'event', 'method', 'requestId', 'status'].sort());
});

test('unexpected faults are sanitized and a failed logging sink never invalidates saved data', async t => {
  const s = await fixture(t, () => { throw new Error('BROKEN-SINK-SECRET'); }), admin = await s.enroll('sink-admin', true);
  const doc = createDiagram('flow'), workspace = { version: 1, documents: [doc], templates: [], currentId: doc.id };
  assert.equal((await s.call('/api/workspace', admin, { expectedRevision: 0, workspace }, { method: 'PUT' })).status, 200);
  assert.equal((await s.call('/api/workspace', admin, { expectedRevision: 0, workspace }, { method: 'PUT' })).status, 409);
  assert.deepEqual((await s.call('/api/workspace', admin)).data.workspace, workspace);
  const prepare = s.app.db.sqlite.prepare;
  s.app.db.sqlite.prepare = () => { throw new Error('SQLITE-SECRET-PATH-AND-STACK'); };
  const failure = await s.call('/api/health');
  s.app.db.sqlite.prepare = prepare;
  assert.equal(failure.status, 503); assert.equal(failure.data.error.code, 'service_unavailable');
  assert.equal(failure.data.error.requestId, failure.headers['x-request-id']);
  assert.ok(!failure.text.includes('SECRET')); assert.equal((await s.call('/api/health')).status, 200);
});

test('diagnostic cardinality stays fixed, completions are idempotent, and slow writes survive logging errors', () => {
  let time = 0; const lines = [], diagnostics = createDiagnostics({ now: () => time, writeLog: line => { lines.push(line); throw new Error('sink failed'); } });
  const save = diagnostics.start('PUT', '/api/workspace'); time += 1500; save.finish(200); save.finish(503);
  for (let i = 0; i < 10000; i++) diagnostics.start('PRIVATE-VERB-' + i, '/api/unknown-private-' + i).finish(404);
  const state = diagnostics.snapshot();
  assert.equal(state.categories.save.requests, 1); assert.equal(state.categories.save.failures, 0);
  assert.equal(state.categories.save.averageDurationMs, 1500); assert.equal(JSON.parse(lines[0]).event, 'api_slow');
  assert.equal(state.totals.requests, 10001); assert.equal(state.errors.not_found, 10000);
  assert.equal(state.recentFailures.length, 20); assert.equal(Object.keys(state.categories).length, 10);
  assert.ok(!JSON.stringify(state).includes('PRIVATE'));
  state.recentFailures[0].category = 'tampered'; assert.equal(diagnostics.snapshot().recentFailures[0].category, 'other');
});

test('health probe reports failures without exposing unexpected service bodies or invalid URLs', async t => {
  const service = http.createServer((req, res) => { res.writeHead(503, { 'X-Request-Id': 'PRIVATE-BAD-ID' }); res.end('SECRET API KEY AND STACK'); });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => service.close(resolve)));
  const report = await diagnose({ url: `http://127.0.0.1:${service.address().port}` });
  assert.equal(report.ok, false); assert.equal(report.checks.service.status, 503);
  assert.ok(!JSON.stringify(report).includes('SECRET')); assert.ok(!JSON.stringify(report).includes('PRIVATE'));
  const invalid = await diagnose({ url: 'https://private-user:SECRET@example.test' });
  assert.equal(invalid.checks.service.reason, 'invalid_origin'); assert.ok(!JSON.stringify(invalid).includes('SECRET'));
});
