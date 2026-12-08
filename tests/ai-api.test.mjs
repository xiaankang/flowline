import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { handleAiRequest, createAiRateLimiter, parseModelJson } from '../worker/ai-api.js';
import { hashOwnerEmail } from '../worker/account-api.js';

const AUTH_ENV = { FLOWLINE_OWNER_EMAIL_HASH: await hashOwnerEmail('owner@example.invalid') };
const ENV = { ...AUTH_ENV, FLOWLINE_LLM_BASE_URL: 'https://model.example.invalid/v1', FLOWLINE_LLM_API_KEY: 'synthetic-test-key', FLOWLINE_LLM_MODEL: 'glm-5.3' };
const ORIGIN = 'https://flowline.example.invalid';
const graph = (kind = 'flow') => ({ title: '测试结构', kind, summary: '用于验证请求契约', nodes: [{ id: 'a', label: '开始', type: kind === 'mind' ? 'topic' : 'start' }, { id: 'b', label: '结束', type: kind === 'mind' ? 'topic' : 'end' }], edges: [{ source: 'a', target: 'b', label: '' }] });
function request(body = { operation: 'generate', kind: 'flow', text: '生成一个简单流程' }, { headers = {}, signal, path = '/api/ai', method = 'POST', rawBody } = {}) {
  return new Request(ORIGIN + path, { method, headers: { 'Content-Type': 'application/json', 'oai-authenticated-user-id': 'synthetic-user', 'oai-authenticated-user-email': 'owner@example.invalid', Origin: ORIGIN, ...headers }, ...(method === 'POST' ? { body: rawBody ?? JSON.stringify(body) } : {}), ...(signal ? { signal } : {}), ...(rawBody instanceof ReadableStream ? { duplex: 'half' } : {}) });
}
function completion(value = graph(), overrides = {}) {
  return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: typeof value === 'string' ? value : JSON.stringify(value) }, ...overrides }] }), { headers: { 'Content-Type': 'application/json' } });
}
function opts(fetchImpl = async () => completion(), extra = {}) { return { fetchImpl, rateLimiter: createAiRateLimiter(), ...extra }; }
async function checkError(response, status, code) { assert.equal(response.status, status); const data = await response.json(); assert.equal(data.error.code, code); assert.equal(typeof data.error.message, 'string'); return data; }

test('both status and generation require the trusted authenticated-user header', async () => {
  for (const [path, method] of [['/api/ai/status', 'GET'], ['/api/ai', 'POST']]) {
    let called = false;
    const result = await handleAiRequest(request(undefined, { path, method, headers: { 'oai-authenticated-user-id': '' } }), ENV, opts(async () => { called = true; }));
    await checkError(result, 401, 'unauthorized'); assert.equal(called, false);
  }
});

test('status discloses readiness and model, never credentials or provider endpoint', async () => {
  const result = await handleAiRequest(request(undefined, { path: '/api/ai/status', method: 'GET' }), ENV, opts());
  const data = await result.json(); assert.equal(data.configured, true); assert.equal(data.model, 'glm-5.3');
  assert.equal(result.headers.get('Cache-Control'), 'no-store');
  const serialized = JSON.stringify(data); assert.ok(!serialized.includes(ENV.FLOWLINE_LLM_API_KEY)); assert.ok(!serialized.includes(ENV.FLOWLINE_LLM_BASE_URL));
  const unavailable = await handleAiRequest(request(undefined, { path: '/api/ai/status', method: 'GET' }), AUTH_ENV, opts());
  assert.equal((await unavailable.json()).configured, false);
  await checkError(await handleAiRequest(request(), AUTH_ENV, opts()), 503, 'not_configured');
});

test('cross-origin and non-JSON requests never reach the provider', async () => {
  let calls = 0; const options = opts(async () => { calls++; return completion(); });
  await checkError(await handleAiRequest(request(undefined, { headers: { Origin: 'https://other.example.invalid' } }), ENV, options), 403, 'forbidden_origin');
  await checkError(await handleAiRequest(request(undefined, { headers: { 'Content-Type': 'text/plain' } }), ENV, options), 415, 'invalid_request');
  assert.equal(calls, 0);
  await checkError(await handleAiRequest(request(undefined, { headers: { Origin: '' } }), ENV, options), 403, 'forbidden_origin');
  const metadataFree = request(); metadataFree.headers.delete('Origin');
  assert.equal((await handleAiRequest(metadataFree, ENV, options)).status, 200);
});

test('method and pathname boundaries return explicit errors', async () => {
  const wrongMethod = await handleAiRequest(request(undefined, { method: 'GET' }), ENV, opts());
  await checkError(wrongMethod, 405, 'method_not_allowed'); assert.equal(wrongMethod.headers.get('Allow'), 'POST');
  await checkError(await handleAiRequest(request(undefined, { path: '/not-ai' }), ENV, opts()), 404, 'not_found');
});

test('streaming request size is bounded at 64KB independently of Content-Length', async () => {
  let calls = 0;
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(32 * 1024)); controller.enqueue(new Uint8Array(32 * 1024 + 1)); controller.close(); } });
  await checkError(await handleAiRequest(request(undefined, { rawBody: stream }), ENV, opts(async () => { calls++; })), 413, 'request_too_large');
  await checkError(await handleAiRequest(request(undefined, { headers: { 'Content-Length': '999999' } }), ENV, opts(async () => { calls++; })), 413, 'request_too_large');
  assert.equal(calls, 0);
});

test('input operation, text, graph caps and focus IDs are validated before any model call', async () => {
  let calls = 0; const options = opts(async () => { calls++; return completion(); });
  const cases = [
    [{ operation: 'generate', kind: 'flow', text: '字'.repeat(6001) }, 'invalid_request'],
    [{ operation: 'generate', kind: 'flow', text: '   ' }, 'invalid_request'],
    [{ operation: 'delete', kind: 'flow', text: 'test' }, 'invalid_request'],
    [{ operation: 'generate', kind: 'flow', text: 'test', model: 'client-controlled' }, 'invalid_request'],
    [{ operation: 'rewrite', kind: 'flow', text: 'test' }, 'invalid_graph'],
    [{ operation: 'expand', kind: 'flow', graph: graph(), focusId: 'missing' }, 'invalid_focus'],
    [{ operation: 'expand', kind: 'flow', graph: graph() }, 'invalid_focus'],
    [{ operation: 'review', kind: 'flow', graph: { ...graph(), nodes: Array.from({ length: 61 }, (_, i) => ({ id: `n${i}`, label: '步骤', type: 'step' })), edges: [] } }, 'invalid_graph'],
    [{ operation: 'review', kind: 'flow', graph: { ...graph(), edges: Array.from({ length: 121 }, () => ({ source: 'a', target: 'b', label: '' })) } }, 'invalid_graph'],
  ];
  for (const [body, code] of cases) await checkError(await handleAiRequest(request(body), ENV, options), 400, code);
  await checkError(await handleAiRequest(request(undefined, { rawBody: '{malformed' }), ENV, options), 400, 'invalid_request');
  assert.equal(calls, 0);
});

test('provider request uses the company Chat Completions contract and returns validated full graph', async () => {
  let received;
  const result = await handleAiRequest(request(), ENV, opts(async (url, init) => { received = { url, init, body: JSON.parse(init.body) }; return completion(); }));
  assert.equal(result.status, 200); const body = await result.json(); assert.equal(body.operation, 'generate'); assert.equal(body.model, 'glm-5.3'); assert.deepEqual(body.graph, graph());
  assert.equal(received.url, ENV.FLOWLINE_LLM_BASE_URL + '/chat/completions'); assert.equal(received.init.headers.Authorization, 'Bearer synthetic-test-key'); assert.equal(received.init.redirect, 'manual');
  assert.equal(received.body.model, 'glm-5.3'); assert.equal(received.body.temperature, 0); assert.equal(received.body.max_tokens, 6000); assert.equal(received.body.stream, false); assert.equal(received.body.reasoning_effort, 'low'); assert.deepEqual(received.body.response_format, { type: 'json_object' });
  assert.equal('max_completion_tokens' in received.body, false); assert.equal('tools' in received.body, false);
  assert.equal(received.body.messages[0].role, 'system'); assert.equal(JSON.parse(received.body.messages[1].content).text, '生成一个简单流程');
});

test('only complete JSON or one complete enclosing JSON fence is parsed', async () => {
  assert.deepEqual(parseModelJson(' \n```json\n{"value":1}\n```\n '), { value: 1 });
  for (const bad of ['Here is {"value":1}', '{"value":1} trailing', '```json\n{}\n```\n```json\n{}\n```', '```json\n{', '<think>reasoning</think>{}']) assert.throws(() => parseModelJson(bad));
  assert.equal((await handleAiRequest(request(), ENV, opts(async () => completion('```json\n' + JSON.stringify(graph()) + '\n```')))).status, 200);
});

test('truncation, tools, wrong kinds, malformed schema and oversized provider payloads are rejected', async () => {
  const results = [
    () => completion(graph(), { finish_reason: 'length' }),
    () => completion(graph(), { message: { content: JSON.stringify(graph()), tool_calls: [{ id: 'tool' }] } }),
    () => completion(graph('mind')),
    () => completion({ ...graph(), nodes: [{ id: 'a', label: '开始', type: 'unknown' }], edges: [] }),
    () => new Response('x'.repeat(512 * 1024 + 1)),
  ];
  for (const make of results) await checkError(await handleAiRequest(request(), ENV, opts(async () => make())), 502, 'invalid_output');
});

test('expand returns only a rooted branch with the unchanged anchor and new node IDs', async () => {
  const original = graph();
  const branch = { ...original, nodes: [original.nodes[0], { id: 'new-topic', label: '新增步骤', type: 'step' }], edges: [{ source: 'a', target: 'new-topic', label: '' }] };
  const body = { operation: 'expand', kind: 'flow', graph: original, focusId: 'a' };
  const result = await handleAiRequest(request(body), ENV, opts(async () => completion(branch)));
  assert.equal(result.status, 200); assert.deepEqual((await result.json()).graph, branch);
  const invalid = [
    { ...branch, nodes: [{ ...original.nodes[0], label: '改掉锚点' }, branch.nodes[1]] },
    original,
    { ...branch, edges: [{ source: 'new-topic', target: 'a', label: '' }] },
    { ...branch, nodes: [original.nodes[0]], edges: [] },
  ];
  for (const output of invalid) await checkError(await handleAiRequest(request(body), ENV, opts(async () => completion(output))), 502, 'invalid_output');
});

test('review accepts at most twelve issues referencing only original node IDs', async () => {
  const body = { operation: 'review', kind: 'flow', graph: graph(), text: '' };
  const review = { summary: '结构清楚', issues: [{ severity: 'info', nodeId: 'a', message: '可增加说明', suggestion: '补充开始条件' }, { severity: 'warning', nodeId: null, message: '缺少分支', suggestion: '考虑异常路径' }] };
  const result = await handleAiRequest(request(body), ENV, opts(async () => completion(review)));
  assert.equal(result.status, 200); assert.deepEqual((await result.json()).review, review);
  for (const output of [{ ...review, issues: [{ ...review.issues[0], nodeId: 'not-original' }] }, { ...review, issues: Array.from({ length: 13 }, () => review.issues[0]) }]) await checkError(await handleAiRequest(request(body), ENV, opts(async () => completion(output))), 502, 'invalid_output');
});

test('provider failures have Chinese safe messages and never echo upstream bodies', async () => {
  for (const [status, expected, code] of [[429, 429, 'provider_rate_limited'], [503, 503, 'provider_unavailable'], [401, 502, 'provider_auth_failed'], [403, 502, 'provider_auth_failed'], [404, 502, 'provider_not_found']]) {
    const result = await handleAiRequest(request(), ENV, opts(async () => new Response('DO_NOT_ECHO_UPSTREAM_SECRET', { status })));
    const data = await checkError(result, expected, code); assert.ok(!JSON.stringify(data).includes('DO_NOT_ECHO')); assert.ok(!JSON.stringify(data).includes(ENV.FLOWLINE_LLM_BASE_URL));
  }
});

test('a real provider redirect is rejected safely without following it or forwarding credentials', async t => {
  let upstreamCalls = 0, redirectedCalls = 0;
  const server = createServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      upstreamCalls++;
      res.writeHead(302, { Location: '/must-not-follow', 'Content-Type': 'text/plain' });
      res.end('UPSTREAM_REDIRECT_BODY_SHOULD_STAY_PRIVATE');
    } else {
      redirectedCalls++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{}');
    }
  });
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const env = { ...ENV, FLOWLINE_LLM_BASE_URL: `http://127.0.0.1:${server.address().port}/v1` };
  const result = await handleAiRequest(request(), env, opts(fetch));
  const data = await checkError(result, 502, 'provider_error');
  assert.equal(upstreamCalls, 1); assert.equal(redirectedCalls, 0);
  const output = JSON.stringify(data);
  assert.ok(!output.includes('UPSTREAM_REDIRECT_BODY'));
  assert.ok(!output.includes('/must-not-follow'));
  assert.ok(!output.includes(env.FLOWLINE_LLM_BASE_URL));
  assert.ok(!output.includes(env.FLOWLINE_LLM_API_KEY));
});

test('explicit memory limiter allows six accepted requests per user and expires after one minute', () => {
  let now = 1000; const limiter = createAiRateLimiter({ now: () => now });
  for (let i = 0; i < 6; i++) { const slot = limiter.acquire('a'); assert.equal(slot.allowed, true); slot.release(); }
  const denied = limiter.acquire('a'); assert.equal(denied.allowed, false); assert.equal(denied.code, 'rate_limited');
  const other = limiter.acquire('b'); assert.equal(other.allowed, true); other.release();
  now += 60000; const next = limiter.acquire('a'); assert.equal(next.allowed, true); next.release();
});

test('a user can have one active request; completion and failures release the lease', async () => {
  const rateLimiter = createAiRateLimiter(); let finish, started;
  const ready = new Promise(resolve => { started = resolve; });
  const first = handleAiRequest(request(), ENV, { rateLimiter, fetchImpl: () => { started(); return new Promise(resolve => { finish = resolve; }); } });
  await ready;
  await checkError(await handleAiRequest(request(), ENV, opts(undefined, { rateLimiter })), 429, 'busy');
  finish(completion()); assert.equal((await first).status, 200);
  await checkError(await handleAiRequest(request(), ENV, opts(async () => new Response('', { status: 503 }), { rateLimiter })), 503, 'provider_unavailable');
  assert.equal((await handleAiRequest(request(), ENV, opts(undefined, { rateLimiter }))).status, 200);
});

test('timeout aborts the provider, performs no retry, and releases concurrency', async () => {
  const rateLimiter = createAiRateLimiter(); let calls = 0, signal;
  const result = await handleAiRequest(request(), ENV, { rateLimiter, timeoutMs: 5, fetchImpl: (_, init) => { calls++; signal = init.signal; return new Promise(() => {}); } });
  await checkError(result, 504, 'timeout'); assert.equal(signal.aborted, true); assert.equal(calls, 1);
  assert.equal((await handleAiRequest(request(), ENV, opts(undefined, { rateLimiter }))).status, 200);
});

test('request cancellation propagates to upstream and releases concurrency', async () => {
  const controller = new AbortController(), rateLimiter = createAiRateLimiter(); let started, upstreamSignal;
  const ready = new Promise(resolve => { started = resolve; });
  const pending = handleAiRequest(request(undefined, { signal: controller.signal }), ENV, { rateLimiter, fetchImpl: (_, init) => { upstreamSignal = init.signal; started(); return new Promise(() => {}); } });
  await ready; controller.abort();
  await checkError(await pending, 499, 'cancelled'); assert.equal(upstreamSignal.aborted, true);
  assert.equal((await handleAiRequest(request(), ENV, opts(undefined, { rateLimiter }))).status, 200);
});

test('the same deadline bounds a provider body that never finishes', async () => {
  let cancelled = false;
  const stream = new ReadableStream({ cancel() { cancelled = true; } });
  const result = await handleAiRequest(request(), ENV, opts(async () => new Response(stream), { timeoutMs: 5 }));
  await checkError(result, 504, 'timeout'); assert.equal(cancelled, true);
});


test('rewrite sends the current graph and returns an independent full validated graph', async () => {
  const original = graph(), updated = { ...graph(), title: '重写后的流程', nodes: [{ id: 'new-a', label: '准备', type: 'start' }, { id: 'new-b', label: '完成', type: 'end' }], edges: [{ source: 'new-a', target: 'new-b', label: '' }] };
  let sent;
  const result = await handleAiRequest(request({ operation: 'rewrite', kind: 'flow', text: '把文字改得更简洁', graph: original }), ENV, opts(async (_, init) => { sent = JSON.parse(JSON.parse(init.body).messages[1].content); return completion(updated); }));
  assert.equal(result.status, 200); const output = await result.json();
  assert.equal(output.operation, 'rewrite'); assert.deepEqual(output.graph, updated); assert.deepEqual(sent.graph, original);
});

test('public anonymous callers get a same-origin top-level sign-in path before any DB/model work', async () => {
  let calls = 0;
  const result = await handleAiRequest(request(undefined, { headers: { 'oai-authenticated-user-id': '' } }), { ...ENV, DB: { prepare() { throw new Error('must not query'); } } }, { fetchImpl: async () => { calls++; } });
  const data = await checkError(result, 401, 'unauthorized'); assert.equal(data.signInPath, '/signin-with-chatgpt?return_to=%2F'); assert.equal(calls, 0);
});

test('exact Origin and Fetch Metadata both protect status and generation', async () => {
  let calls = 0; const options = opts(async () => { calls++; return completion(); });
  const cases = [
    { Origin: 'null' }, { Origin: ORIGIN + '/' }, { Origin: ORIGIN + '.evil.invalid' },
    { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }, { 'Sec-Fetch-Site': 'none' }, { 'Sec-Fetch-Site': '' },
  ];
  for (const headers of cases) await checkError(await handleAiRequest(request(undefined, { headers }), ENV, options), 403, 'forbidden_origin');
  assert.equal(calls, 0);
  for (const headers of [{ Origin: 'https://other.invalid' }, { 'Sec-Fetch-Site': 'cross-site' }, { 'Sec-Fetch-Site': 'same-site' }]) await checkError(await handleAiRequest(request(undefined, { path: '/api/ai/status', method: 'GET', headers }), ENV, options), 403, 'forbidden_origin');
  assert.equal((await handleAiRequest(request(undefined, { headers: { 'Sec-Fetch-Site': 'same-origin' } }), ENV, options)).status, 200);
  const navigation = request(undefined, { path: '/api/ai/status', method: 'GET', headers: { 'Sec-Fetch-Site': 'none' } }); navigation.headers.delete('Origin');
  assert.equal((await handleAiRequest(navigation, ENV, options)).status, 200);
});

test('invalid declared body lengths fail before reaching the model', async () => {
  let calls = 0;
  for (const declared of ['-1', '1.5', 'NaN']) await checkError(await handleAiRequest(request(undefined, { headers: { 'Content-Length': declared } }), ENV, opts(async () => { calls++; return completion(); })), 400, 'invalid_request');
  assert.equal(calls, 0);
});

test('rewrite instructions preserve existing IDs and limit changes to explicitly requested scope', async () => {
  let system;
  const result = await handleAiRequest(request({ operation: 'rewrite', kind: 'flow', text: '仅把开始改为接收申请，其他不动', graph: graph() }), ENV, opts(async (_, init) => { system = JSON.parse(init.body).messages[0].content; return completion(graph()); }));
  assert.equal(result.status, 200);
  assert.match(system, /现有节点必须保留原 ID/); assert.match(system, /只有确实新增的节点才使用全新 ID/); assert.match(system, /其余节点、文字、连线及业务含义保持原样/); assert.match(system, /只修改该范围/);
});
