import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { createD1AiRateLimiter, AiQuotaUnavailableError, AI_LIMITS, hashAiUser } from '../worker/ai-rate-limit.js';
import { handleAiRequest } from '../worker/ai-api.js';
import { hashOwnerEmail } from '../worker/account-api.js';

const DAY = 86_400_000, BASE = 20_000 * DAY + 30_000;
const ENV = { FLOWLINE_OWNER_EMAIL_HASH: await hashOwnerEmail('owner@example.invalid'), FLOWLINE_LLM_BASE_URL: 'https://provider.invalid/v1', FLOWLINE_LLM_API_KEY: 'synthetic-only', FLOWLINE_LLM_MODEL: 'glm-5.3' };
const graph = { title: '流程', kind: 'flow', summary: '', nodes: [{ id: 'a', label: '开始', type: 'start' }, { id: 'b', label: '结束', type: 'end' }], edges: [{ source: 'a', target: 'b', label: '' }] };
function completion() { return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(graph) } }] })); }
function request({ signal, user = 'test-user', method = 'POST', path = '/api/ai' } = {}) { return new Request('https://flowline.invalid' + path, { method, signal, headers: { Origin: 'https://flowline.invalid', 'Content-Type': 'application/json', 'oai-authenticated-user-id': user, 'oai-authenticated-user-email': 'owner@example.invalid', 'Sec-Fetch-Site': 'same-origin' }, ...(method === 'POST' ? { body: JSON.stringify({ operation: 'generate', kind: 'flow', text: '请画一张流程图' }) } : {}) }); }
function setup(t, time = BASE) {
  let timestamp = time; const db = sqliteD1(); t.after(() => db.close());
  return { db, limiter: createD1AiRateLimiter(db, { now: () => timestamp }), setTime(value) { timestamp = value; }, advance(ms) { timestamp += ms; }, get time() { return timestamp; } };
}

async function accepted(limiter, user) { const lease = await limiter.acquire(user); assert.equal(lease.allowed, true); await lease.release(); return lease; }

test('D1 status reports durable limits and missing/mismatched schema fails closed', async t => {
  const { db, limiter } = setup(t); assert.deepEqual(await limiter.status(), AI_LIMITS);
  assert.throws(() => createD1AiRateLimiter(), AiQuotaUnavailableError);
  db.sqlite.exec('DROP TABLE ai_request_leases');
  await assert.rejects(limiter.status(), AiQuotaUnavailableError);
  await assert.rejects(limiter.acquire('a'), AiQuotaUnavailableError);
});

test('D1 releases retain the rolling-minute count and both daily counters', async t => {
  const state = setup(t, BASE + 29_000);
  for (let i = 0; i < 6; i++) await accepted(state.limiter, 'private-identity');
  const denied = await state.limiter.acquire('private-identity'); assert.equal(denied.code, 'rate_limited'); assert.equal(denied.retryAfter, 60);
  state.advance(2000); assert.equal((await state.limiter.acquire('private-identity')).code, 'rate_limited');
  state.advance(58_000); await accepted(state.limiter, 'private-identity');
  const rows = state.db.sqlite.prepare('SELECT * FROM ai_usage_days').all(); assert.equal(rows.length, 2); assert.ok(rows.every(row => row.requests === 7));
  const leaseRows = state.db.sqlite.prepare('SELECT * FROM ai_request_leases').all(); assert.equal(leaseRows.length, 1); assert.equal(leaseRows[0].expires_at, 0);
  const stored = JSON.stringify([...rows, ...leaseRows]); assert.ok(!stored.includes('private-identity')); assert.match(leaseRows[0].user_hash, /^[a-f0-9]{64}$/);
});

test('the rolling minute remains enforced across midnight while UTC daily allowance resets', async t => {
  const state = setup(t, 20_001 * DAY - 1000);
  for (let i = 0; i < 6; i++) await accepted(state.limiter, 'user');
  state.advance(2000); assert.equal((await state.limiter.acquire('user')).code, 'rate_limited');
  state.advance(58_000); await accepted(state.limiter, 'user');
  const rows = state.db.sqlite.prepare('SELECT utc_day, requests FROM ai_usage_days').all();
  assert.ok(rows.filter(row => row.utc_day === 20_001).every(row => row.requests === 1));
  assert.ok(rows.filter(row => row.utc_day === 20_000).every(row => row.requests === 6));
});

test('forty per-user requests cannot be bypassed by a new limiter or rolling minute reset', async t => {
  const state = setup(t);
  for (let i = 0; i < 40; i++) { await accepted(state.limiter, 'one'); state.advance(60_001); }
  const differentWorker = createD1AiRateLimiter(state.db, { now: () => state.time });
  const denied = await differentWorker.acquire('one'); assert.equal(denied.code, 'daily_limit'); assert.ok(denied.retryAfter > 0);
  await accepted(differentWorker, 'two');
  state.setTime(20_001 * DAY + 1); await accepted(differentWorker, 'one');
});

test('global daily budget is shared across distinct identities and limiter instances', async t => {
  const state = setup(t);
  for (let i = 0; i < 300; i++) await accepted(createD1AiRateLimiter(state.db, { now: () => state.time }), `person-${i}`);
  assert.equal((await createD1AiRateLimiter(state.db, { now: () => state.time }).acquire('another-person')).code, 'global_daily_limit');
  assert.equal(state.db.sqlite.prepare("SELECT requests FROM ai_usage_days WHERE subject='global'").get().requests, 300);
  state.setTime(20_001 * DAY); await accepted(state.limiter, 'another-person');
});

test('simultaneous acquisitions across limiter instances obey one user and four global leases', async t => {
  const state = setup(t);
  const sameUser = await Promise.all(Array.from({ length: 20 }, () => createD1AiRateLimiter(state.db, { now: () => state.time }).acquire('same')));
  assert.equal(sameUser.filter(x => x.allowed).length, 1); assert.ok(sameUser.filter(x => !x.allowed).every(x => x.code === 'busy'));
  await Promise.all(sameUser.filter(x => x.allowed).map(x => x.release()));
  const differentUsers = await Promise.all(Array.from({ length: 20 }, (_, i) => createD1AiRateLimiter(state.db, { now: () => state.time }).acquire(`u-${i}`)));
  assert.equal(differentUsers.filter(x => x.allowed).length, 4); assert.ok(differentUsers.filter(x => !x.allowed).every(x => x.code === 'global_busy'));
  assert.equal(state.db.sqlite.prepare("SELECT requests FROM ai_usage_days WHERE subject='global'").get().requests, 5);
  await Promise.all(differentUsers.filter(x => x.allowed).map(x => x.release()));
});

test('independent Node worker threads contend on real SQLite transactions without exceeding global concurrency', async t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'flowline-ai-quota-')); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = path.join(directory, 'quota.sqlite'); const db = sqliteD1(filename); db.close();
  const moduleUrl = new URL('../worker/ai-rate-limit.js', import.meta.url).href;
  const adapterUrl = new URL('./helpers/sqlite-d1.mjs', import.meta.url).href;
  const source = `const {parentPort,workerData}=await import('node:worker_threads'); const {sqliteD1}=await import(workerData.adapter); const {createD1AiRateLimiter}=await import(workerData.module); const db=sqliteD1(workerData.file,{initialize:false}); parentPort.postMessage('ready'); parentPort.once('message',async()=>{try{const lease=await createD1AiRateLimiter(db,{now:()=>workerData.now}).acquire(workerData.user);parentPort.postMessage({allowed:lease.allowed,code:lease.code});}catch(e){parentPort.postMessage({error:e.name});}finally{db.close();}});`;
  const workers = Array.from({ length: 12 }, (_, i) => new Worker(source, { eval: true, workerData: { adapter: adapterUrl, module: moduleUrl, file: filename, now: BASE, user: `thread-${i}` } }));
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  await Promise.all(workers.map(worker => new Promise((resolve, reject) => { worker.once('error', reject); worker.once('message', message => { assert.equal(message, 'ready'); resolve(); }); })));
  const pending = workers.map(worker => new Promise((resolve, reject) => { worker.once('error', reject); worker.once('message', resolve); }));
  workers.forEach(worker => worker.postMessage('start'));
  const results = await Promise.all(pending); assert.equal(results.filter(result => result.allowed).length, 4); assert.ok(results.filter(result => !result.allowed).every(result => result.code === 'global_busy'));
  const check = sqliteD1(filename, { initialize: false }); assert.equal(check.sqlite.prepare("SELECT requests FROM ai_usage_days WHERE subject='global'").get().requests, 4); check.close();
});

test('a failed statement rolls back both the lease and all quota increments', async t => {
  const { db, limiter } = setup(t); db.state.failBatchAt = 4;
  await assert.rejects(limiter.acquire('a'), AiQuotaUnavailableError);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_request_leases').get().n, 0);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_usage_days').get().n, 0);
  db.state.failBatchAt = null; await accepted(limiter, 'a');
});

test('leases last beyond the provider deadline, expire after crashes, and release is idempotent', async t => {
  const state = setup(t); assert.ok(AI_LIMITS.leaseSeconds * 1000 > 80_000);
  const first = await state.limiter.acquire('a'); assert.equal(first.allowed, true);
  state.advance(80_001); assert.equal((await state.limiter.acquire('a')).code, 'busy');
  state.advance(40_000); const next = await state.limiter.acquire('a'); assert.equal(next.allowed, true);
  await first.release(); assert.equal((await state.limiter.acquire('a')).code, 'busy');
  await next.release(); await next.release(); await accepted(state.limiter, 'a');
});

test('an overdue DB response fails closed instead of starting a provider beyond its lease lifetime', async t => {
  const state = setup(t); state.db.state.afterBatch = () => state.advance(36_000);
  await assert.rejects(state.limiter.acquire('a'), AiQuotaUnavailableError);
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_request_leases WHERE expires_at > 0').get().n, 1);
});

test('release failure fails closed and cannot open a concurrency slot', async t => {
  const { db, limiter } = setup(t); const lease = await limiter.acquire('a'); db.state.failRelease = true;
  await assert.rejects(lease.release(), AiQuotaUnavailableError);
  assert.equal((await limiter.acquire('a')).code, 'busy');
  db.state.failRelease = false; await lease.release(); await accepted(limiter, 'a');
});

test('production never falls back to memory when DB is absent or unavailable', async t => {
  let calls = 0; const options = { fetchImpl: async () => { calls++; return completion(); } };
  for (const env of [ENV, { ...ENV, DB: { prepare() { throw new Error('private-db-info'); }, batch() {} } }]) {
    const result = await handleAiRequest(request(), env, options); assert.equal(result.status, 503); assert.equal((await result.json()).error.code, 'quota_unavailable');
  }
  assert.equal(calls, 0);
  const { db } = setup(t); db.state.failBatchAt = 0;
  const status = await handleAiRequest(request({ method: 'GET', path: '/api/ai/status' }), { ...ENV, DB: db }, options); assert.equal(status.status, 503);
  assert.ok(!(await status.text()).includes('PRIVATE_DATABASE'));
});

test('API cancellation after D1 acquisition releases the lease without calling the provider', async t => {
  const state = setup(t), controller = new AbortController(); let calls = 0;
  state.db.state.afterBatch = () => controller.abort();
  const response = await handleAiRequest(request({ signal: controller.signal }), { ...ENV, DB: state.db }, { rateLimiter: state.limiter, fetchImpl: async () => { calls++; return completion(); } });
  assert.equal(response.status, 499); assert.equal(calls, 0);
  assert.equal(state.db.sqlite.prepare('SELECT expires_at FROM ai_request_leases').get().expires_at, 0);
});

test('API failure, cancellation and timeout release persistent leases; failed release yields safe 503', async t => {
  const state = setup(t); let signal;
  const failed = await handleAiRequest(request(), ENV, { rateLimiter: state.limiter, fetchImpl: async () => new Response('secret-upstream', { status: 503 }) }); assert.equal(failed.status, 503);
  const timeout = await handleAiRequest(request(), ENV, { rateLimiter: state.limiter, timeoutMs: 2, fetchImpl: (_, init) => { signal = init.signal; return new Promise(() => {}); } }); assert.equal(timeout.status, 504); assert.equal(signal.aborted, true);
  const controller = new AbortController(); let start; const ready = new Promise(resolve => { start = resolve; });
  const pending = handleAiRequest(request({ signal: controller.signal }), ENV, { rateLimiter: state.limiter, fetchImpl: () => { start(); return new Promise(() => {}); } }); await ready; controller.abort(); assert.equal((await pending).status, 499);
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_request_leases WHERE expires_at > 0').get().n, 0);
  state.db.state.failRelease = true;
  const safe = await handleAiRequest(request(), ENV, { rateLimiter: state.limiter, fetchImpl: async () => completion() }); assert.equal(safe.status, 503);
  const error = await safe.json(); assert.equal(error.error.code, 'quota_unavailable'); assert.ok(!JSON.stringify(error).includes('PRIVATE_DATABASE'));
});


test('a late pre-midnight transaction cannot regain a spent daily quota after a next-day acquisition', async t => {
  const state = setup(t);
  for (let index = 0; index < 40; index++) { await accepted(state.limiter, 'at-daily-limit'); state.advance(60_001); }
  const midnight = 20_001 * DAY;
  state.setTime(midnight - 1);
  let queued, resume;
  const ready = new Promise(resolve => { queued = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const delayedDb = { prepare: state.db.prepare, async batch(statements) { queued(); await gate; return state.db.batch(statements); } };
  const oldWorker = createD1AiRateLimiter(delayedDb, { now: () => state.time });
  const previousDayRequest = oldWorker.acquire('at-daily-limit');
  await ready;
  state.setTime(midnight + 1);
  await accepted(state.limiter, 'next-day-user');
  resume();
  const denied = await previousDayRequest;
  assert.equal(denied.allowed, false); assert.equal(denied.code, 'daily_limit');
  const hash = await hashAiUser('at-daily-limit');
  assert.equal(state.db.sqlite.prepare('SELECT requests FROM ai_usage_days WHERE subject = ? AND utc_day = ?').get(`user:${hash}`, 20_000).requests, 40);
  await accepted(state.limiter, 'at-daily-limit');
});

test('out-of-order midnight transactions cannot reset the previous global cap; older days are eventually removed', async t => {
  const state = setup(t);
  for (let index = 0; index < 300; index++) await accepted(state.limiter, `previous-day-person-${index}`);
  const midnight = 20_001 * DAY;
  state.setTime(midnight - 1);
  let queued, resume;
  const ready = new Promise(resolve => { queued = resolve; });
  const gate = new Promise(resolve => { resume = resolve; });
  const delayedDb = { prepare: state.db.prepare, async batch(statements) { queued(); await gate; return state.db.batch(statements); } };
  const oldWorker = createD1AiRateLimiter(delayedDb, { now: () => state.time });
  const previousDayRequest = oldWorker.acquire('late-previous-day-person');
  await ready;
  state.setTime(midnight + 1);
  await accepted(state.limiter, 'next-day-person');
  resume();
  const denied = await previousDayRequest;
  assert.equal(denied.allowed, false); assert.equal(denied.code, 'global_daily_limit');
  assert.equal(state.db.sqlite.prepare("SELECT requests FROM ai_usage_days WHERE subject='global' AND utc_day=20000").get().requests, 300);
  state.setTime(20_002 * DAY + 1); await accepted(state.limiter, 'cleanup-person');
  assert.equal(state.db.sqlite.prepare('SELECT COUNT(*) AS n FROM ai_usage_days WHERE utc_day < 20001').get().n, 0);
});
