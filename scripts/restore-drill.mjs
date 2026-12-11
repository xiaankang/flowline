import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFlowlineServer } from '../server.mjs';
import { createDiagram, clone } from '../dist/model.js';
import * as Y from '../dist/vendor-yjs.js';
import { materializeCollabDocument, applyDiagramDiff, encodeBase64, decodeBase64 } from '../dist/collab-model.js';
import { backupDatabase } from './backup.mjs';
import { verifyBackup } from './backup-set.mjs';
import { restoreBackup } from './restore.mjs';

/** A disposable, real-HTTP recovery drill. Never accepts a live data directory. */
export async function runRestoreDrill() {
  const started = Date.now(), directory = await mkdtemp(path.join(tmpdir(), 'flowline-recovery-drill-'));
  const source = path.join(directory, 'source'), restored = path.join(directory, 'restored');
  const password = 'Drill-only-' + randomUUID(), secret = 'synthetic-recovery-key-' + randomUUID();
  const origin = 'http://localhost';
  const checks = [], modelRequests = [];
  let app, endpoint, provider;
  async function start(dataDirectory, modelOrigin) {
    app = await createFlowlineServer({ env: { PORT: '0', FLOWLINE_PUBLIC_ORIGIN: origin, FLOWLINE_DATA_DIR: dataDirectory, FLOWLINE_LLM_ALLOWED_ORIGINS: modelOrigin }, diagnosticLogger: () => {} });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${app.server.address().port}`;
  }
  async function stop() { if (app) { await app.close(); app = null; } }
  async function call(route, user, body, { method = body === undefined ? 'GET' : 'POST', status = 200, headers = {} } = {}) {
    const text = body === undefined ? undefined : JSON.stringify(body);
    const result = await new Promise((resolve, reject) => {
      const req = http.request(endpoint + route, { method, headers: { Host: 'localhost', Origin: origin, 'Content-Type': 'application/json', ...(text ? { 'Content-Length': Buffer.byteLength(text) } : {}), ...(user ? { Cookie: user.cookie, 'X-Flowline-Workspace-Owner': user.subject } : {}), ...headers } }, response => {
        const chunks = []; response.on('data', chunk => chunks.push(chunk)); response.on('error', reject);
        response.on('end', () => { try { resolve({ status: response.statusCode, data: JSON.parse(Buffer.concat(chunks).toString('utf8')), cookie: response.headers['set-cookie']?.[0]?.split(';')[0] }); } catch (error) { reject(error); } });
      });
      req.setTimeout(15000, () => req.destroy(new Error('Recovery drill request timed out')));
      req.on('error', reject); req.end(text);
    });
    assert.equal(result.status, status, `${method} ${route} returned ${result.status}`);
    return result;
  }
  async function enroll(name, setup = false) {
    const result = await call('/api/auth/' + (setup ? 'setup' : 'register'), null, { name, email: `${name}@example.test`, password, ...(setup ? { token: (await readFile(path.join(source, 'setup-token'), 'utf8')).trim() } : {}) }, { status: 201 });
    return { ...result.data.account, cookie: result.cookie };
  }
  try {
    const graph = { kind: 'flow', title: 'Recovered model works', nodes: [{ id: 'start', type: 'start', label: '开始' }, { id: 'end', type: 'end', label: '结束' }], edges: [{ source: 'start', target: 'end' }] };
    provider = http.createServer(async (request, response) => {
      for await (const _ of request) { /* consume the bounded synthetic request */ }
      modelRequests.push(request.headers.authorization);
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(graph) } }] }));
    });
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
    const modelOrigin = `http://127.0.0.1:${provider.address().port}`;
    await start(source, modelOrigin);
    const admin = await enroll('drill-admin', true), alice = await enroll('drill-alice'), bob = await enroll('drill-bob');
    const documents = {};
    for (const [user, kind] of [[alice, 'flow'], [bob, 'mind']]) {
      const doc = createDiagram(kind); doc.name = user.name + ' private'; doc.nodes[0].label = user.name + ' saved node';
      documents[user.subject] = { version: 1, documents: [doc], templates: [], currentId: doc.id };
      await call('/api/workspace', user, { expectedRevision: 0, workspace: documents[user.subject] }, { method: 'PUT' });
    }
    const collectionId = randomUUID();
    let library = (await call('/api/library/collections', alice, { id: collectionId, name: '恢复演练作品集', expectedRevision: 0 }, { status: 201 })).data;
    library = (await call('/api/library/placements', alice, { kind: 'private', documentId: documents[alice.subject].currentId, collectionId, expectedRevision: library.revision }, { method: 'PUT' })).data;
    const room = (await call('/api/collab/rooms', alice, { diagram: documents[alice.subject].documents[0] }, { status: 201 })).data;
    const roomPath = '/api/collab/rooms/' + room.room.id;
    await call(roomPath + '/members', alice, { email: bob.email, role: 'viewer' }, { method: 'PUT' });
    const members = (await call(roomPath + '/members', alice)).data.members;
    await call('/api/model-settings', alice, { expectedRevision: 0, mode: 'personal', baseUrl: modelOrigin + '/v1', model: 'recovery-fixture', apiKey: secret }, { method: 'PUT' });
    // Take an online snapshot with committed WAL data still in the live app.
    app.db.sqlite.exec('PRAGMA wal_autocheckpoint=0');
    const snapshot = await backupDatabase(path.join(source, 'flowline.sqlite'), path.join(directory, 'backups', 'drill.sqlite'));
    const verified = await verifyBackup(snapshot);
    assert.ok(verified.key && verified.manifest); checks.push('online SQLite snapshot, manifest and matching encryption key');
    await stop();
    // Prove that recovery cannot accidentally read the original key or data.
    await rm(source, { recursive: true });
    await restoreBackup(snapshot, restored);
    await start(restored, modelOrigin);
    assert.equal((await call('/api/auth/status')).data.setupRequired, false);
    assert.equal((await call('/api/health')).data.storage, 'sqlite');
    checks.push('fresh server starts from the restored directory without bootstrap');
    const recovered = [];
    for (const user of [admin, alice, bob]) {
      const login = await call('/api/auth/login', null, { email: user.email, password });
      assert.equal(login.data.account.subject, user.subject);
      recovered.push({ ...login.data.account, cookie: login.cookie });
    }
    const [freshAdmin, freshAlice, freshBob] = recovered;
    checks.push('all three accounts can log in with their original passwords');
    for (const user of [freshAlice, freshBob]) assert.deepEqual((await call('/api/workspace', user)).data.workspace, documents[user.subject]);
    assert.deepEqual((await call('/api/workspace', freshAdmin)).data.workspace.documents, []);
    await call('/api/workspace', freshBob, undefined, { headers: { 'X-Flowline-Workspace-Owner': freshAlice.subject }, status: 409 });
    checks.push('private flowchart and mind map contents, revisions and account isolation');
    assert.deepEqual((await call('/api/library', freshAlice)).data, library);
    assert.deepEqual((await call('/api/library', freshBob)).data.collections, []);
    checks.push('collection names and document placements');
    const restoredRoom = (await call(roomPath, freshAlice)).data;
    assert.equal(restoredRoom.room.role, 'owner');
    assert.equal((await call(roomPath, freshBob)).data.room.role, 'viewer');
    await call(roomPath, freshAdmin, undefined, { status: 403 });
    assert.deepEqual((await call(roomPath + '/members', freshAlice)).data.members, members);
    const replica = new Y.Doc();
    try {
      Y.applyUpdate(replica, decodeBase64(restoredRoom.state));
      const before = materializeCollabDocument(replica);
      assert.equal(before.nodes[0].label, documents[alice.subject].documents[0].nodes[0].label);
      const after = clone(before), vector = Y.encodeStateVector(replica); after.nodes[0].label = 'Viewer cannot overwrite recovery';
      applyDiagramDiff(replica, before, after, 'drill');
      await call(roomPath + '/sync', freshBob, { clientId: 'recovery-viewer', stateVector: encodeBase64(vector), update: encodeBase64(Y.encodeStateAsUpdate(replica, vector)) }, { status: 403 });
    } finally { replica.destroy(); }
    checks.push('collaboration content, owner/viewer roles and denied writes');
    const settings = (await call('/api/model-settings', freshAlice)).data;
    assert.equal(settings.personal.hasApiKey, true);
    assert.ok(!JSON.stringify(settings).includes(secret));
    assert.equal((await call('/api/ai', freshAlice, { operation: 'generate', kind: 'flow', text: '开始，然后结束' })).data.graph.title, graph.title);
    assert.deepEqual(modelRequests, ['Bearer ' + secret]);
    assert.equal((await call('/api/ai/status', freshBob)).data.configured, false);
    checks.push('recovered personal model decrypts and calls an isolated local fixture');
    const changed = clone(documents[alice.subject]); changed.documents[0].name = '恢复后继续编辑';
    await call('/api/workspace', freshAlice, { expectedRevision: 1, workspace: changed }, { method: 'PUT' });
    await stop(); await start(restored, modelOrigin);
    const saved = (await call('/api/workspace', freshAlice)).data;
    assert.equal(saved.revision, 2); assert.deepEqual(saved.workspace, changed);
    checks.push('new edits remain after a second restart');
    return { ok: true, checks, elapsedMs: Date.now() - started };
  } finally {
    await stop();
    if (provider?.listening) await new Promise(resolve => provider.close(resolve));
    await rm(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) { console.error('Usage: node scripts/restore-drill.mjs (isolated test data only)'); process.exitCode = 1; }
  else try { console.log(JSON.stringify(await runRestoreDrill(), null, 2)); }
  catch (error) { console.error('Recovery drill failed: ' + error.message); process.exitCode = 1; }
}
