import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

// Bundle the actual worker with synthetic local assets; no deployed endpoint or
// credentials are needed to exercise its public-page and protected-API boundary.
const compiled = await build({ entryPoints: [new URL('../worker/index.js', import.meta.url).pathname], bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', plugins: [{ name: 'test-assets', setup(builder) {
  builder.onResolve({ filter: /^flowline:assets$/ }, () => ({ path: 'assets', namespace: 'fixture' }));
  builder.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({ contents: 'export default {"/index.html":{type:"text/html",body:"<html>Flowline</html>"},"/app.js":{type:"text/javascript",body:"export {};"}}', loader: 'js' }));
} }] });
const { default: worker } = await import(`data:text/javascript;base64,${Buffer.from(compiled.outputFiles[0].contents).toString('base64')}`);

test('public static assets work anonymously while API remains authenticated', async () => {
  const page = await worker.fetch(new Request('https://flowline.invalid/'), {}); assert.equal(page.status, 200); assert.match(await page.text(), /Flowline/);
  const script = await worker.fetch(new Request('https://flowline.invalid/app.js'), {}); assert.equal(script.status, 200);
  const api = await worker.fetch(new Request('https://flowline.invalid/api/ai/status'), {}); assert.equal(api.status, 401); assert.equal((await api.json()).error.code, 'unauthorized');
  assert.equal((await worker.fetch(new Request('https://flowline.invalid/', { method: 'POST' }), {})).status, 405);
});

test('security headers apply to pages, API errors and misses without breaking SVG-to-PNG export', async () => {
  for (const path of ['/', '/missing', '/api/ai/status']) {
    const response = await worker.fetch(new Request('https://flowline.invalid' + path), {});
    assert.equal(response.headers.get('X-Content-Type-Options'), 'nosniff'); assert.equal(response.headers.get('Referrer-Policy'), 'same-origin');
    const policy = response.headers.get('Content-Security-Policy');
    assert.match(policy, /script-src 'self'/); assert.match(policy, /connect-src 'self'/); assert.match(policy, /object-src 'none'/); assert.match(policy, /style-src 'self' 'unsafe-inline'/); assert.match(policy, /img-src 'self' data: blob:/);
    assert.ok(!policy.includes("script-src 'self' 'unsafe-inline'")); assert.ok(!policy.includes("'unsafe-eval'"));
  }
  const head = await worker.fetch(new Request('https://flowline.invalid/', { method: 'HEAD' }), {}); assert.equal(head.status, 200); assert.equal(await head.text(), '');
});
