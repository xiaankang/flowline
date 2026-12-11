import test from 'node:test';
import assert from 'node:assert/strict';
import { withRequestId } from '../dist/request-error.js';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { createCollabClient } from '../dist/collab-client.js';

const id = '0123456789abcdef'.repeat(2);
test('only a bounded opaque request ID augments an existing error without changing retry behavior', () => {
  const error = Object.assign(new Error('请稍后重试'), { retryable: true, code: 'server_error' });
  const response = new Response('', { headers: { 'X-Request-Id': id } });
  assert.equal(withRequestId(error, response, { error: { message: 'PRIVATE SERVER BODY', requestId: 'malicious' } }), error);
  assert.equal(error.requestId, id); assert.equal(error.retryable, true); assert.equal(error.code, 'server_error');
  assert.equal(error.message, `请稍后重试（请求编号：${id}）`);
  withRequestId(error, response); assert.equal(error.message.split('请求编号').length, 2);
  for (const candidate of ['<script>alert(1)</script>', 'a'.repeat(100000), '../secret', 123, null, { id }, 'A'.repeat(32)]) {
    const e = withRequestId(new Error('原提示'), null, { error: { requestId: candidate, message: 'SECRET' } });
    assert.equal(e.message, '原提示'); assert.equal(e.requestId, undefined);
  }
  const invalidHeader = withRequestId(new Error('原提示'), new Response('', { headers: { 'X-Request-Id': 'invalid' } }), { error: { requestId: id } });
  assert.equal(invalidHeader.requestId, undefined);
});

test('workspace and collaboration failures show server request IDs without raw 503 bodies or losing retry flags', async t => {
  const fetchImpl = async () => new Response(JSON.stringify({ error: { code: 'service_unavailable', message: 'PRIVATE-UPSTREAM-TOKEN', requestId: id } }), { status: 503, headers: { 'X-Request-Id': id } });
  const cloud = createCloudWorkspace({ fetchImpl, autoRetryDelays: [] }); t.after(() => cloud.reset());
  await assert.rejects(cloud.load({ authenticated: true, allowed: true, role: 'member', subject: 'a'.repeat(64) }), error => {
    assert.equal(error.requestId, id); assert.equal(error.retryable, true); assert.match(error.message, /请求编号/); assert.doesNotMatch(error.message, /PRIVATE/); return true;
  });
  const collab = createCollabClient({ fetchImpl, getAccount: () => ({ authenticated: true, allowed: true, subject: 'a'.repeat(64) }) }); t.after(() => collab.reset());
  await assert.rejects(collab.load('room-a'), error => {
    assert.equal(error.requestId, id); assert.equal(error.retryable, true); assert.match(error.message, /请求编号/); assert.doesNotMatch(error.message, /PRIVATE/); return true;
  });
});
