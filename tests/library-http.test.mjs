import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';
import { createFlowlineServer } from '../server.mjs';
import { createDiagram, clone } from '../dist/model.js';

const origin = 'http://localhost';
async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'flowline-library-http-'));
  let app, endpoint;
  async function start() {
    app = await createFlowlineServer({ env: { PORT: '0', FLOWLINE_PUBLIC_ORIGIN: origin, FLOWLINE_DATA_DIR: directory } });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve)); endpoint = `http://127.0.0.1:${app.server.address().port}`;
  }
  await start();
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }); });
  return {
    async restart() { await app.close(); await start(); },
    async call(route, user, body, { method = body === undefined ? 'GET' : 'POST', status = 200, headers = {} } = {}) {
      const result = await new Promise((resolve, reject) => {
        const req = http.request(endpoint + route, { method, headers: { Host: 'localhost', Origin: origin, 'Content-Type': 'application/json', ...(body === undefined ? {} : { 'Content-Length': Buffer.byteLength(JSON.stringify(body)) }), ...(user ? { Cookie: user.cookie, 'X-Flowline-Workspace-Owner': user.subject } : {}), ...headers } }, response => {
          const chunks = []; response.on('data', c => chunks.push(c)); response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
        }); req.on('error', reject); req.end(body === undefined ? undefined : JSON.stringify(body));
      });
      const data = JSON.parse(result.text); assert.equal(result.status, status, JSON.stringify(data));
      assert.equal(result.headers['cache-control'], 'no-store');
      return { data, cookie: result.headers['set-cookie']?.[0]?.split(';')[0] };
    },
    async enroll(name, setup = false) {
      const response = await this.call('/api/auth/' + (setup ? 'setup' : 'register'), null, { email: name + '@example.test', name, password: 'Fixture-only-library-2026!', ...(setup ? { token: (await readFile(path.join(directory, 'setup-token'), 'utf8')).trim() } : {}) }, { status: 201 });
      return { ...response.data.account, cookie: response.cookie };
    },
  };
}
const workspace = document => ({ version: 1, documents: [document], templates: [], currentId: document.id });

test('library routes traverse real local authentication, private/collab classification and restart persistence without changing content or permissions', async t => {
  const s = await fixture(t), alice = await s.enroll('alice', true), bob = await s.enroll('bob');
  await s.call('/api/library', bob, undefined, { status: 403 });
  await s.call('/api/admin/members', alice, { subject: bob.subject, status: 'member' }, { method: 'PATCH' });
  const doc = createDiagram('mind'), collectionId = crypto.randomUUID();
  await s.call('/api/workspace', alice, { expectedRevision: 0, workspace: workspace(doc) }, { method: 'PUT' });
  const collection = await s.call('/api/library/collections', alice, { id: collectionId, name: '作品卷一', expectedRevision: 0 }, { status: 201 });
  assert.equal(collection.data.revision, 1);
  const placed = await s.call('/api/library/placements', alice, { kind: 'private', documentId: doc.id, collectionId, expectedRevision: 1 }, { method: 'PUT' });
  assert.equal(placed.data.placements[0].documentId, doc.id);
  const bCollection = await s.call('/api/library/collections', bob, { id: collectionId, name: '我的共享资料', expectedRevision: 0 }, { status: 201 });
  assert.deepEqual(bCollection.data.placements, []);
  await s.call('/api/library/placements', bob, { kind: 'private', documentId: doc.id, collectionId, expectedRevision: 1 }, { method: 'PUT', status: 403 });
  await s.call('/api/library', bob, undefined, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
  await s.call('/api/library', null, undefined, { headers: { 'oai-authenticated-user-id': alice.subject, 'X-Flowline-Workspace-Owner': alice.subject }, status: 401 });
  await s.call('/api/library', alice, undefined, { headers: { Origin: 'https://foreign.invalid' }, status: 403 });
  const room = (await s.call('/api/collab/rooms', alice, { diagram: clone(doc) }, { status: 201 })).data.room;
  await s.call('/api/collab/rooms/' + room.id + '/members', alice, { email: bob.email, role: 'viewer' }, { method: 'PUT' });
  const shared = (await s.call('/api/library/placements', bob, { kind: 'collab', documentId: room.id, collectionId, expectedRevision: 1 }, { method: 'PUT' })).data;
  assert.equal((await s.call('/api/collab/rooms/' + room.id, bob)).data.room.role, 'viewer');
  const modified = clone(doc); modified.name = '旧客户端继续更新作品';
  await s.call('/api/workspace', alice, { expectedRevision: 1, workspace: workspace(modified) }, { method: 'PUT' });
  await s.restart();
  assert.deepEqual((await s.call('/api/library', alice)).data, placed.data);
  assert.deepEqual((await s.call('/api/library', bob)).data, shared);
  assert.deepEqual((await s.call('/api/workspace', alice)).data.workspace, workspace(modified));
  const renamed = (await s.call('/api/library/collections/' + collectionId, alice, { name: '改名后', expectedRevision: 2 }, { method: 'PATCH' })).data;
  assert.equal(renamed.revision, 3); assert.equal(renamed.collections[0].name, '改名后');
  await s.call('/api/library/collections/' + collectionId, alice, { expectedRevision: 2 }, { method: 'DELETE', status: 409 });
  const deleted = (await s.call('/api/library/collections/' + collectionId, alice, { expectedRevision: 3 }, { method: 'DELETE' })).data;
  assert.deepEqual(deleted.collections, []); assert.deepEqual(deleted.placements, []);
  assert.deepEqual((await s.call('/api/workspace', alice)).data.workspace, workspace(modified));
  assert.deepEqual((await s.call('/api/library', bob)).data, shared);
  assert.equal((await s.call('/api/collab/rooms/' + room.id, bob)).data.room.role, 'viewer');
});
