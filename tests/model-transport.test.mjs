import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { createSafeModelFetch, normalizeModelBaseUrl, ModelTransportError } from '../server/model-transport.mjs';

const payload = JSON.stringify({ model: 'fixture', messages: [{ role: 'user', content: 'OK' }] });
const options = { method: 'POST', headers: { Authorization: 'Bearer fixture-secret', 'Content-Type': 'application/json' }, body: payload };
const rejectsCode = code => error => error instanceof ModelTransportError && error.code === code && !error.message.includes('fixture-secret');
async function service(t, handler) {
  const requests = [];
  const server = http.createServer((request, response) => { requests.push(request); handler(request, response); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return { server, requests, origin };
}

test('model base canonicalization only accepts safe API roots and explicit origin exceptions', () => {
  assert.equal(normalizeModelBaseUrl(' HTTPS://API.EXAMPLE.COM:443/v1/// '), 'https://api.example.com/v1');
  assert.equal(normalizeModelBaseUrl('https://8.8.8.8/v1'), 'https://8.8.8.8/v1');
  assert.equal(normalizeModelBaseUrl('https://[2001:4860:4860::8888]/v1'), 'https://[2001:4860:4860::8888]/v1');
  for (const value of [
    'file:///etc/passwd', 'http://api.example.com/v1', 'https://user:pass@api.example.com/v1',
    'https://api.example.com/v1?key=fixture-secret', 'https://api.example.com/v1#secret',
    'https://api.example.com\\@127.0.0.1/v1', 'https://api.example.com/\npath',
    'https://api.example.com/v1/chat/completions', 'https://api.example.com/space here',
  ]) assert.throws(() => normalizeModelBaseUrl(value), ModelTransportError, value);
  assert.equal(normalizeModelBaseUrl('http://localhost:11434/v1/', { allowedOrigins: ['http://localhost:11434'] }), 'http://localhost:11434/v1');
  assert.throws(() => normalizeModelBaseUrl('http://localhost:11435/v1', { allowedOrigins: ['http://localhost:11434'] }), rejectsCode('unsafe_model_url'));
  assert.throws(() => normalizeModelBaseUrl('https://api.example.com/v1', { allowedOrigins: ['http://localhost:11434/v1'] }), rejectsCode('invalid_allowed_origins'));
});

test('literal numeric, mapped and transition addresses cannot reach local or reserved services', () => {
  const denied = ['0.0.0.0', '10.5.0.1', '100.64.0.1', '127.0.0.1', '127.1', '2130706433', '0177.0.0.1', '0x7f000001', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '192.0.0.9', '192.0.2.1', '192.88.99.1', '198.19.0.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255', '[::]', '[::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[64:ff9b::7f00:1]', '[fc00::1]', '[fe80::1]', '[ff02::1]', '[2001::1]', '[2001:db8::1]', '[2002:7f00:1::]', '[3fff::1]', 'localhost', 'localhost.', 'child.localhost'];
  for (const host of denied) assert.throws(() => normalizeModelBaseUrl(`https://${host}/v1`), ModelTransportError, host);
});

test('every DNS answer is validated and mixed public/private resolution fails before network I/O', async () => {
  for (const address of ['127.0.0.1', '169.254.169.254', '10.0.0.8', '::ffff:169.254.169.254', 'fe80::1', '2002:0a00:0008::']) {
    const fetch = createSafeModelFetch({ lookup: async () => [{ address: '8.8.8.8', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }] });
    await assert.rejects(fetch('https://api.example.test/v1/chat/completions', options), rejectsCode('unsafe_model_url'));
  }
  const unresolved = createSafeModelFetch({ lookup: async () => { throw new Error('fixture-secret should stay private'); } });
  await assert.rejects(unresolved('https://api.example.test/v1/chat/completions', options), rejectsCode('model_dns_error'));
});

test('public DNS result is pinned into request lookup rather than resolved again', async t => {
  let resolutions = 0, requests = 0;
  const requestMock = t.mock.method(https, 'request', (url, requestOptions) => {
    requests++; assert.equal(url.hostname, 'api.example.test'); assert.equal(requestOptions.servername, 'api.example.test');
    assert.equal(requestOptions.rejectUnauthorized, true); assert.equal(requestOptions.agent, false);
    requestOptions.lookup('api.example.test', { all: true }, (error, addresses) => { assert.equal(error, null); assert.deepEqual(addresses, [{ address: '8.8.8.8', family: 4 }, { address: '2001:4860:4860::8888', family: 6 }]); });
    requestOptions.lookup('api.example.test', { family: 4 }, (error, address, family) => { assert.equal(error, null); assert.equal(address, '8.8.8.8'); assert.equal(family, 4); });
    const request = new EventEmitter(); request.destroy = () => {}; request.end = () => queueMicrotask(() => request.emit('error', Object.assign(new Error('connection fixture'), { code: 'ECONNREFUSED' }))); return request;
  });
  const fetch = createSafeModelFetch({ lookup: async () => { resolutions++; return resolutions === 1 ? [{ address: '8.8.8.8', family: 4 }, { address: '2001:4860:4860::8888', family: 6 }] : [{ address: '127.0.0.1', family: 4 }]; } });
  await assert.rejects(fetch('https://api.example.test/v1/chat/completions', options), rejectsCode('model_network_error'));
  assert.equal(resolutions, 1); assert.equal(requests, 1); requestMock.mock.restore();
});

test('explicit local service works through a real connection and preserves hostname/auth/body', async t => {
  let observed, resolutions = 0;
  const local = await service(t, (request, response) => {
    const chunks = []; request.on('data', chunk => chunks.push(chunk)); request.on('end', () => {
      observed = { host: request.headers.host, authorization: request.headers.authorization, body: Buffer.concat(chunks).toString() };
      response.setHeader('Content-Type', 'application/json'); response.end('{"choices":[{"message":{"content":"OK"}}]}');
    });
  });
  const host = `http://model.fixture.test:${local.server.address().port}`;
  const fetch = createSafeModelFetch({ allowedOrigins: [host], lookup: async () => { resolutions++; return [{ address: '127.0.0.1', family: 4 }]; } });
  const response = await fetch(host + '/v1/chat/completions', options);
  assert.equal(response.status, 200); assert.equal((await response.json()).choices[0].message.content, 'OK'); assert.equal(resolutions, 1);
  assert.deepEqual(observed, { host: new URL(host).host, authorization: 'Bearer fixture-secret', body: payload });
  const blocked = createSafeModelFetch({ allowedOrigins: [local.origin] });
  await assert.rejects(blocked(host + '/v1/chat/completions', options), rejectsCode('unsafe_model_url'));
});

test('redirect responses never follow Location or forward credentials', async t => {
  let received = 0;
  const destination = await service(t, (_request, response) => { received++; response.end('secret destination'); });
  const source = await service(t, (_request, response) => { response.writeHead(302, { Location: destination.origin + '/steal' }); response.end('redirect'); });
  const fetch = createSafeModelFetch({ allowedOrigins: [source.origin, destination.origin] });
  const response = await fetch(source.origin + '/v1/chat/completions', options);
  assert.equal(response.status, 302); assert.equal(response.headers.get('Location'), destination.origin + '/steal'); assert.equal(received, 0);
});

test('response/request/header limits reject boundedly and do not expose credentials', async t => {
  const local = await service(t, (request, response) => {
    if (request.url === '/declared') { response.writeHead(200, { 'Content-Length': String(600000) }); response.end(); }
    else { response.writeHead(200); response.write(Buffer.alloc(300000)); response.end(Buffer.alloc(300000)); }
  });
  const fetch = createSafeModelFetch({ allowedOrigins: [local.origin] });
  for (const route of ['/declared', '/chunked']) await assert.rejects(fetch(local.origin + route, options), rejectsCode('model_response_too_large'));
  await assert.rejects(fetch(local.origin + '/v1', { ...options, body: 'x'.repeat(600000) }), rejectsCode('model_request_too_large'));
  await assert.rejects(fetch(local.origin + '/v1', { ...options, headers: { Host: 'evil.test' } }), rejectsCode('invalid_model_request'));
  await assert.rejects(fetch(local.origin + '/v1', { ...options, method: 'GET' }), rejectsCode('invalid_model_request'));
});

test('cancellation during DNS never opens a request, and overall timeout bounds DNS', async () => {
  const controller = new AbortController(); let resolveLookup;
  const fetch = createSafeModelFetch({ lookup: () => new Promise(resolve => { resolveLookup = resolve; }) });
  const result = fetch('https://api.example.test/v1/chat/completions', { ...options, signal: controller.signal }); controller.abort();
  await assert.rejects(result, { name: 'AbortError' }); resolveLookup([{ address: '8.8.8.8', family: 4 }]);
  const limited = createSafeModelFetch({ lookup: () => new Promise(() => {}), timeoutMs: 20 });
  await assert.rejects(limited('https://api.example.test/v1/chat/completions', options), rejectsCode('model_timeout'));
});

test('abort and timeout terminate real response streams; TLS errors remain sanitized', async t => {
  const local = await service(t, (_request, response) => { response.writeHead(200); response.write('pending'); });
  const controller = new AbortController();
  const fetch = createSafeModelFetch({ allowedOrigins: [local.origin], timeoutMs: 500 });
  const request = fetch(local.origin + '/v1', { ...options, signal: controller.signal });
  const abortTimer = setTimeout(() => controller.abort(), 30); t.after(() => clearTimeout(abortTimer));
  await assert.rejects(request, { name: 'AbortError' });
  const limited = createSafeModelFetch({ allowedOrigins: [local.origin], timeoutMs: 30 });
  await assert.rejects(limited(local.origin + '/v1', options), rejectsCode('model_timeout'));
  const tlsOrigin = local.origin.replace('http:', 'https:');
  const tls = createSafeModelFetch({ allowedOrigins: [tlsOrigin], timeoutMs: 500 });
  await assert.rejects(tls(tlsOrigin + '/v1', options), rejectsCode('model_tls_error'));
});
