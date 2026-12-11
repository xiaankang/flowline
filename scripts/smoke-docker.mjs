/**
 * Bounded, destructive-to-its-own-fixtures-only Docker acceptance run.
 * Run only against a NEW `flowline-uat` Compose project on localhost:4176:
 *   node scripts/smoke-docker.mjs --run
 * After an externally requested restart of that same disposable app container:
 *   node scripts/smoke-docker.mjs --verify-persistence
 * FLOWLINE_SMOKE_PROJECT/PORT/OUTPUT may select another dedicated UAT stack.
 *
 * Refuses an initialized service. Never restarts containers, deletes data,
 * touches the normal localhost:4173 deployment, or calls the AI provider.
 * Leaves test users/documents available for browser UAT. Passwords/cookies are
 * written only to an ignored, mode-0600 local artifact; never to stdout.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile, chmod, readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as Y from '../dist/vendor-yjs.js';
import { createDiagram, clone } from '../dist/model.js';
import { applyDiagramDiff, materializeCollabDocument, encodeBase64, decodeBase64 } from '../dist/collab-model.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function smokeTarget(env = {}, directory = root) {
  const project = env.FLOWLINE_SMOKE_PROJECT || 'flowline-uat', port = Number(env.FLOWLINE_SMOKE_PORT || 4176);
  if (!/^flowline-(?:[a-z0-9]+-)*uat(?:-[a-z0-9]+)*$/.test(project) || project.length > 80) throw new Error('Refusing: smoke project must be a dedicated flowline-…-uat project');
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535 || port === 4173) throw new Error('Refusing: smoke port must be a non-production unprivileged loopback port');
  const output = path.resolve(directory, env.FLOWLINE_SMOKE_OUTPUT || 'output/local-docker-20261207');
  if (!output.startsWith(path.join(directory, 'output') + path.sep)) throw new Error('Refusing: smoke artifacts must remain inside the ignored output directory');
  return { project, port, origin: `http://localhost:${port}`, output };
}
const { origin, project, port, output } = smokeTarget(process.env);
const privateFile = path.join(output, 'uat-accounts.json');
const reportFile = path.join(output, 'docker-smoke-report.json');
const persistenceReportFile = path.join(output, 'docker-smoke-persistence-report.json');
const records = { origin, project, createdAt: new Date().toISOString(), accounts: {} };
const report = { scope: 'isolated-local-docker', origin, project, startedAt: records.createdAt, checks: [], aiProviderCalled: false };
let ownsArtifacts = false;
const docs = [];

function docker(args) {
  return execFileSync('docker', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000 }).trim();
}
export function validateSmokeRuntime(metadata, target) {
  if (metadata.labels?.['com.docker.compose.project'] !== target.project || metadata.labels?.['com.docker.compose.service'] !== 'app') throw new Error('Refusing: Docker project/service did not match the isolated UAT target');
  const ports = Object.values(metadata.ports || {}).flat().filter(Boolean);
  if (ports.length !== 1 || !metadata.ports?.['4173/tcp']?.some(binding => binding.HostIp === '127.0.0.1' && binding.HostPort === String(target.port))) throw new Error('Refusing: expected exactly one isolated loopback port');
  const volumes = (metadata.mounts || []).filter(mount => mount.Destination === '/app/data');
  if (volumes.length !== 1 || volumes[0].Type !== 'volume' || volumes[0].Name !== target.project + '_flowline-data') throw new Error('Refusing: expected the disposable project-owned data volume');
  if (!metadata.running || !Number.isFinite(Date.parse(metadata.startedAt))) throw new Error('Refusing: expected a running UAT app with a known start time');
  return { startedAt: metadata.startedAt, volume: volumes[0].Name };
}
function inspectTarget() {
  const id = docker(['compose', '-p', project, 'ps', '-q', 'app']);
  if (!/^[a-f0-9]{12,64}$/.test(id)) throw new Error('Refusing: expected one running isolated UAT app container');
  const metadata = JSON.parse(docker(['inspect', '--format', '{"labels":{{json .Config.Labels}},"ports":{{json .NetworkSettings.Ports}},"mounts":{{json .Mounts}},"running":{{json .State.Running}},"startedAt":{{json .State.StartedAt}}}', id]));
  return { id, ...validateSmokeRuntime(metadata, { project, port }) };
}
async function savePrivate() {
  await writeFile(privateFile, JSON.stringify(records, null, 2) + '\n', { mode: 0o600 });
  await chmod(privateFile, 0o600);
}
async function call(route, user, body, { method = body === undefined ? 'GET' : 'POST', headers = {}, status = 200 } = {}) {
  assert.ok(route.startsWith('/api/'), 'Smoke requests must remain on local API paths');
  const response = await fetch(origin + route, {
    method, redirect: 'error', signal: AbortSignal.timeout(25_000),
    headers: {
      Origin: origin, 'Sec-Fetch-Site': 'same-origin', Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(user ? { Cookie: user.cookie, 'X-Flowline-Workspace-Owner': user.subject } : {}), ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  let data;
  try { data = await response.json(); } catch { throw new Error(`${method} ${route}: response was not JSON`); }
  if (status !== null) assert.equal(response.status, status, `${method} ${route}: unexpected HTTP status (${data?.error?.code || 'no error code'})`);
  return { data, status: response.status, cookie: response.headers.get('set-cookie')?.split(';')[0], headers: response.headers };
}
async function check(name, work) {
  const started = Date.now();
  try { await work(); report.checks.push({ name, passed: true, durationMs: Date.now() - started }); }
  catch (error) { report.checks.push({ name, passed: false, durationMs: Date.now() - started, error: error.message.slice(0, 500) }); throw error; }
}
function workspace(name, template = 'flow') {
  const document = createDiagram(template); document.name = name;
  return { version: 1, documents: [document], templates: [], currentId: document.id };
}
function replica(encoded) {
  const doc = new Y.Doc(); Y.applyUpdate(doc, decodeBase64(encoded)); docs.push(doc); return doc;
}
function edit(doc, index, label) {
  const before = materializeCollabDocument(doc), after = clone(before), vector = Y.encodeStateVector(doc);
  after.nodes[index].label = label; applyDiagramDiff(doc, before, after, 'local');
  return encodeBase64(Y.encodeStateAsUpdate(doc, vector));
}

async function run() {
  // Resolve only the explicitly named disposable Compose service, then verify
  // its loopback port before reading a bootstrap secret or writing any user.
  const runtime = inspectTarget(), id = runtime.id;
  const health = (await call('/api/health')).data;
  assert.equal(health.storage, 'sqlite');
  const initial = (await call('/api/auth/status')).data;
  if (initial.setupRequired !== true || initial.authenticated !== false) throw new Error('Refusing: UAT service is already initialized; no existing accounts may be modified');
  const bootstrap = docker(['compose', '-p', project, 'exec', '-T', 'app', 'cat', '/app/data/setup-token']);
  if (!/^[A-Za-z0-9_-]{43,128}$/.test(bootstrap)) throw new Error('Refusing: bootstrap token format is invalid');
  await mkdir(output, { recursive: true, mode: 0o700 });
  await writeFile(privateFile, JSON.stringify(records, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  ownsArtifacts = true;
  assert.equal(health.version, JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version, 'Health must identify the tested application version');
  report.container = id; report.version = health.version;
  records.runtime = { ...runtime, version: health.version };
  async function enroll(key, name, setup = false) {
    const email = `uat-${key}@example.test`, password = randomBytes(24).toString('base64url');
    const response = await call('/api/auth/' + (setup ? 'setup' : 'register'), null, { name, email, password, ...(setup ? { token: bootstrap } : {}) }, { status: 201 });
    assert.equal(response.data.ok, true); assert.match(response.cookie || '', /^flowline_session_[a-f0-9]{12}=/);
    const account = { ...response.data.account, email, password, cookie: response.cookie };
    records.accounts[key] = account; await savePrivate(); return account;
  }
  let admin, alice, bob;
  await check('independent admin bootstrap and two immediately available registrations', async () => {
    admin = await enroll('admin', 'UAT 管理员', true);
    alice = await enroll('alice', 'UAT 作者甲'); bob = await enroll('bob', 'UAT 作者乙');
    assert.equal(admin.role, 'owner'); assert.equal(admin.allowed, true);
    for (const user of [alice, bob]) {
      assert.equal(user.role, 'member'); assert.equal(user.allowed, true);
      const account = (await call('/api/account', user)).data;
      assert.equal(account.subject, user.subject); assert.equal(account.role, 'member');
      assert.equal(account.allowed, true); assert.equal(account.authProvider, 'local');
    }
    const status = (await call('/api/auth/status')).data;
    assert.equal(status.setupRequired, false); assert.equal(status.registration, 'open');
  });
  await check('anonymous callers and forged identity headers cannot access private storage or AI', async () => {
    const headers = { 'oai-authenticated-user-id': admin.subject, 'oai-authenticated-user-email': admin.email };
    await call('/api/workspace', null, undefined, { headers, status: 401 });
    await call('/api/ai/status', null, undefined, { headers, status: 401 });
    const forged = await call('/api/account', null, undefined, { headers });
    assert.equal(forged.data.authenticated, false);
  });
  await check('new members start with empty private spaces and cannot administer other accounts', async () => {
    for (const user of [alice, bob]) {
      const saved = (await call('/api/workspace', user)).data;
      assert.equal(saved.revision, 0); assert.deepEqual(saved.workspace.documents, []);
      assert.deepEqual(saved.workspace.templates, []); assert.equal(saved.workspace.currentId, null);
      assert.deepEqual((await call('/api/library', user)).data, { revision: 0, collections: [], placements: [] });
      assert.deepEqual((await call('/api/collab/rooms', user)).data.rooms, []);
      await call('/api/admin/members', user, undefined, { status: 403 });
    }
  });
  const a = workspace('UAT 作者甲 · 私有流程图'), b = workspace('UAT 作者乙 · 私有思维导图', 'mind');
  await check('private flowchart and mindmap save/readback remain isolated by account', async () => {
    await call('/api/workspace', alice, { expectedRevision: 0, workspace: a }, { method: 'PUT' });
    await call('/api/workspace', bob, { expectedRevision: 0, workspace: b }, { method: 'PUT' });
    assert.deepEqual((await call('/api/workspace', alice)).data.workspace, a);
    assert.deepEqual((await call('/api/workspace', bob)).data.workspace, b);
    await call('/api/workspace', bob, undefined, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
    await call('/api/workspace', admin, undefined, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
    assert.equal((await call('/api/workspace', admin)).data.workspace.documents.length, 0);
  });
  await check('two simultaneous saves accept one revision and reject the stale competing write', async () => {
    const first = clone(a), second = clone(a); first.documents[0].name += ' · 并发保存 A'; second.documents[0].name += ' · 并发保存 B';
    const results = await Promise.all([first, second].map(value => call('/api/workspace', alice, { expectedRevision: 1, workspace: value }, { method: 'PUT', status: null })));
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const stored = (await call('/api/workspace', alice)).data;
    assert.equal(stored.revision, 2); assert.deepEqual(stored.workspace, [first, second][results.findIndex(result => result.status === 200)]);
    records.expectedPrivate = { alice: stored, bob: (await call('/api/workspace', bob)).data }; await savePrivate();
  });
  const diagram = clone(a.documents[0]); diagram.name = 'UAT 双账号 · 协作与撤销';
  let room, base, da, db;
  await check('collaborative copy is private until explicitly shared; admin cannot bypass room ACL', async () => {
    room = (await call('/api/collab/rooms', alice, { diagram }, { status: 201 })).data; base = '/api/collab/rooms/' + room.room.id;
    await call(base, bob, undefined, { status: 403 }); await call(base, admin, undefined, { status: 403 });
    assert.equal((await call('/api/collab/rooms', bob)).data.rooms.length, 0);
    records.room = { id: room.room.id, url: origin + '/?collab=' + room.room.id }; await savePrivate();
    da = replica(room.state); db = replica(room.state);
  });
  const sync = (user, doc, update, status = 200) => call(base + '/sync', user, { clientId: user === alice ? 'smoke-alice' : 'smoke-bob', stateVector: encodeBase64(Y.encodeStateVector(doc)), ...(update ? { update } : {}) }, { status });
  let updateB;
  await check('viewer can read and poll, but cannot persist edits', async () => {
    await call(base + '/members', alice, { email: bob.email, role: 'viewer' }, { method: 'PUT' });
    assert.equal((await call(base, bob)).data.room.role, 'viewer'); await sync(bob, db);
    updateB = edit(db, 1, '作者乙保留的修改'); await sync(bob, db, updateB, 403);
    assert.equal((await call(base, alice)).data.revision, 1);
  });
  let undo;
  await check('two editors merge parallel updates and local undo preserves peer edits', async () => {
    await call(base + '/members', alice, { email: bob.email, role: 'editor' }, { method: 'PUT' });
    undo = new Y.UndoManager([da.getMap('meta'), da.getMap('nodes'), da.getMap('edges')], { trackedOrigins: new Set(['local']) });
    const oldText = materializeCollabDocument(da).nodes[0].label;
    const updateA = edit(da, 0, '作者甲即将撤销的修改');
    const responses = await Promise.all([sync(alice, da, updateA), sync(bob, db, updateB)]);
    Y.applyUpdate(da, decodeBase64(responses[0].data.update)); Y.applyUpdate(db, decodeBase64(responses[1].data.update));
    Y.applyUpdate(da, decodeBase64((await sync(alice, da)).data.update));
    const beforeUndo = materializeCollabDocument(da);
    assert.equal(beforeUndo.nodes[0].label, '作者甲即将撤销的修改'); assert.equal(beforeUndo.nodes[1].label, '作者乙保留的修改');
    const vector = Y.encodeStateVector(da); undo.undo(); await sync(alice, da, encodeBase64(Y.encodeStateAsUpdate(da, vector)));
    const persisted = (await call(base, bob)).data, verified = materializeCollabDocument(replica(persisted.state));
    assert.equal(verified.nodes[0].label, oldText); assert.equal(verified.nodes[1].label, '作者乙保留的修改');
    records.room.expectedRevision = persisted.revision; records.room.expectedDiagram = verified; await savePrivate(); undo.destroy(); undo = null;
  });
  await check('account suspension blocks private, collaboration and AI access; restoring preserves data', async () => {
    await call('/api/admin/members', admin, { subject: bob.subject, status: 'blocked' }, { method: 'PATCH' });
    await call('/api/workspace', bob, undefined, { status: 403 }); await call(base, bob, undefined, { status: 403 }); await call('/api/ai/status', bob, undefined, { status: 403 });
    await call('/api/admin/members', admin, { subject: bob.subject, status: 'member' }, { method: 'PATCH' });
    assert.deepEqual((await call('/api/workspace', bob)).data.workspace, b);
    assert.equal((await call(base, bob)).data.room.role, 'editor');
  });
  const collectionId = randomUUID(), library = {};
  await check('owner, editor and viewer have separate collection libraries without changing collaboration access', async () => {
    // The administrator is explicitly invited as a viewer; site ownership alone
    // was already proven insufficient to read the room above.
    await call(base + '/members', alice, { email: admin.email, role: 'viewer' }, { method: 'PUT' });
    records.room.expectedMembers = (await call(base + '/members', alice)).data.members;
    records.room.roles = { alice: 'owner', bob: 'editor', admin: 'viewer' };
    for (const [key, user] of Object.entries({ alice, bob, admin })) {
      assert.deepEqual((await call('/api/library', user)).data, { revision: 0, collections: [], placements: [] });
      library[key] = (await call('/api/library/collections', user, { id: collectionId, name: `UAT ${key} · 独立作品集`, expectedRevision: 0 }, { status: 201 })).data;
      assert.equal(library[key].collections[0].name, `UAT ${key} · 独立作品集`);
      assert.equal((await call(base, user)).data.room.role, records.room.roles[key]);
    }
    await call('/api/library', bob, undefined, { headers: { 'X-Flowline-Workspace-Owner': alice.subject }, status: 409 });
  });
  await check('private and collaborative classification is personal, and a viewer remains unable to edit', async () => {
    for (const [key, user] of Object.entries({ alice, bob })) {
      const document = records.expectedPrivate[key].workspace.documents[0];
      library[key] = (await call('/api/library/placements', user, { kind: 'private', documentId: document.id, collectionId, expectedRevision: library[key].revision }, { method: 'PUT' })).data;
    }
    await call('/api/library/placements', bob, { kind: 'private', documentId: records.expectedPrivate.alice.workspace.documents[0].id, collectionId, expectedRevision: library.bob.revision }, { method: 'PUT', status: 403 });
    for (const [key, user] of Object.entries({ alice, bob, admin })) {
      library[key] = (await call('/api/library/placements', user, { kind: 'collab', documentId: room.room.id, collectionId, expectedRevision: library[key].revision }, { method: 'PUT' })).data;
      assert.deepEqual(library[key].placements.find(item => item.kind === 'collab'), { kind: 'collab', documentId: room.room.id, collectionId });
      assert.deepEqual((await call('/api/library', user)).data, library[key]);
    }
    const viewer = replica((await call(base, admin)).data.state), forbiddenUpdate = edit(viewer, 0, '只读账号不得通过归类获得编辑权');
    await sync(admin, viewer, forbiddenUpdate, 403);
    assert.equal((await call(base, alice)).data.revision, records.room.expectedRevision);
    assert.deepEqual((await call(base + '/members', alice)).data.members, records.room.expectedMembers);
  });
  await check('collection CAS accepts one concurrent rename and rejects the competing stale revision', async () => {
    const revision = library.alice.revision, names = ['UAT CAS 标题 A', 'UAT CAS 标题 B'];
    const competing = await Promise.all(names.map(name => call('/api/library/collections/' + collectionId, alice, { name, expectedRevision: revision }, { method: 'PATCH', status: null })));
    assert.deepEqual(competing.map(item => item.status).sort(), [200, 409]);
    library.alice = (await call('/api/library', alice)).data;
    assert.equal(library.alice.revision, revision + 1);
    assert.equal(library.alice.collections[0].name, names[competing.findIndex(item => item.status === 200)]);
    assert.deepEqual((await call('/api/library', bob)).data, library.bob);
  });
  await check('deleting a collection removes only its relations and retains diagrams, other libraries and ACL', async () => {
    library.alice = (await call('/api/library/collections/' + collectionId, alice, { expectedRevision: library.alice.revision }, { method: 'DELETE' })).data;
    assert.deepEqual(library.alice.collections, []); assert.deepEqual(library.alice.placements, []);
    for (const [key, user] of Object.entries({ alice, bob })) assert.deepEqual((await call('/api/workspace', user)).data, records.expectedPrivate[key]);
    for (const [key, user] of Object.entries({ bob, admin })) assert.deepEqual((await call('/api/library', user)).data, library[key]);
    assert.deepEqual(materializeCollabDocument(replica((await call(base, alice)).data.state)), records.room.expectedDiagram);
    assert.deepEqual((await call(base + '/members', alice)).data.members, records.room.expectedMembers);
    // Leave a renamed collection in the owner's account too, for restart readback.
    library.alice = (await call('/api/library/collections', alice, { id: randomUUID(), name: 'UAT 重启后保留的作品集', expectedRevision: library.alice.revision }, { status: 201 })).data;
    library.alice = (await call('/api/library/placements', alice, { kind: 'private', documentId: records.expectedPrivate.alice.workspace.documents[0].id, collectionId: library.alice.collections[0].id, expectedRevision: library.alice.revision }, { method: 'PUT' })).data;
    records.expectedLibrary = library; records.expectedPrivate.admin = (await call('/api/workspace', admin)).data;
  });
  await check('AI status confirms provider configuration and durable quota without calling model', async () => {
    const ai = (await call('/api/ai/status', alice)).data;
    assert.equal(typeof ai.configured, 'boolean'); assert.equal(ai.limits.requestsPerMinute, 6);
    report.ai = { configured: ai.configured, model: ai.model, limits: ai.limits };
  });
  report.passed = true;
  report.browserUatRoom = records.room.url;
  records.fixtureComplete = true; await savePrivate();
}

async function verifyPersistence(upgrade = false) {
  const runtime = inspectTarget();
  const info = await lstat(privateFile);
  assert.ok(info.isFile() && !info.isSymbolicLink() && (info.mode & 0o077) === 0, 'Refusing: private fixture record must be a private regular file');
  const previous = JSON.parse(await readFile(privateFile, 'utf8'));
  assert.equal(previous.origin, origin); assert.equal(previous.project, project); assert.equal(previous.fixtureComplete, true);
  if (upgrade) assert.notEqual(runtime.id, previous.runtime.id, 'Refusing: upgrade has not recreated the container');
  else assert.equal(runtime.id, previous.runtime.id, 'Refusing: this is not the same test-owned container');
  assert.equal(runtime.volume, previous.runtime.volume);
  assert.ok(Date.parse(runtime.startedAt) > Date.parse(previous.runtime.startedAt), 'Refusing: restart has not occurred; persistence cannot be claimed');
  const health = (await call('/api/health')).data;
  const expectedVersion = upgrade ? JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version : previous.runtime.version;
  assert.equal(health.version, expectedVersion);
  report.scope = upgrade ? 'isolated-local-docker-post-upgrade' : 'isolated-local-docker-post-restart'; report.container = runtime.id; report.version = health.version;
  for (const key of ['alice', 'bob', 'admin']) {
    const user = previous.accounts[key];
    await check(`${key}: same session, private workspace and collection metadata survive restart`, async () => {
      assert.equal((await call('/api/account', user)).data.subject, user.subject);
      assert.deepEqual((await call('/api/workspace', user)).data, previous.expectedPrivate[key]);
      assert.deepEqual((await call('/api/library', user)).data, previous.expectedLibrary[key]);
      const room = (await call('/api/collab/rooms/' + previous.room.id, user)).data;
      assert.equal(room.room.role, previous.room.roles[key]); assert.equal(room.revision, previous.room.expectedRevision);
      assert.deepEqual(materializeCollabDocument(replica(room.state)), previous.room.expectedDiagram);
    });
  }
  await check('room membership survives restart without any classification-driven permission change', async () => {
    assert.deepEqual((await call('/api/collab/rooms/' + previous.room.id + '/members', previous.accounts.alice)).data.members, previous.room.expectedMembers);
  });
  report.passed = true;
}

const invoked = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invoked && (process.argv.length !== 3 || !['--run', '--verify-persistence', '--verify-upgrade'].includes(process.argv[2]))) {
  console.log('Isolated Docker smoke test. Use --run only against a NEW flowline-uat stack on localhost:4176; use --verify-persistence after explicitly restarting the same test container, or --verify-upgrade after recreating it with the same isolated data volume. Dedicated targets may use FLOWLINE_SMOKE_PROJECT/PORT/OUTPUT.');
} else if (invoked) {
  const persistence = process.argv[2] !== '--run', upgrade = process.argv[2] === '--verify-upgrade';
  const readbackReport = upgrade ? path.join(output, 'docker-smoke-upgrade-report.json') : persistenceReportFile;
  try {
    if (persistence) { await lstat(readbackReport).then(() => { throw new Error('Refusing: persistence evidence already exists'); }, error => { if (error.code !== 'ENOENT') throw error; }); await verifyPersistence(upgrade); }
    else await run();
    console.log(`Docker ${upgrade ? 'upgrade readback' : persistence ? 'restart readback' : 'smoke'} passed: ${report.checks.length} checks. Private credentials and sanitized evidence remain under the ignored output directory.`);
  }
  catch (error) {
    report.passed = false; report.error = error.message.slice(0, 500);
    console.error(`Docker smoke stopped: ${report.error}`); process.exitCode = 1;
  } finally {
    for (const doc of docs) doc.destroy();
    report.finishedAt = new Date().toISOString();
    if (ownsArtifacts) await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    if (persistence) await writeFile(readbackReport, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' }).catch(error => { if (error.code !== 'EEXIST' && error.code !== 'ENOENT') throw error; });
  }
}
