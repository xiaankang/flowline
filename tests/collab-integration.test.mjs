import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as Y from '../dist/vendor-yjs.js';
import { createDiagram, createNode, clone, serializeDiagram, validateDiagram } from '../dist/model.js';
import { createCollabDocument, encodeBase64, decodeBase64 } from '../dist/collab-model.js';
import { createCollabClient } from '../dist/collab-client.js';
import { createGraphClipboard } from '../dist/graph-clipboard.js';

const source = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const enhancements = fs.readFileSync(new URL('../dist/enhancements.js', import.meta.url), 'utf8');
function section(from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing app boundary: ${from}`);
  return source.slice(start, end);
}
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const identity = subject => ({ authenticated: true, allowed: true, subject, role: 'member' });

// Execute the real app integration callbacks and identity/visibility transitions.
// The provider and Yjs document are real; only network and browser surfaces are stubbed.
function harness(t) {
  const privateDoc = createDiagram('blank'); privateDoc.name = '私人原件';
  privateDoc.nodes.push(createNode('rect', 0, 0, { label: '私人内容' }));
  const originalPrivate = clone(privateDoc);
  const diagram = createDiagram('blank'); diagram.id = 'room-test'; diagram.name = '协作图';
  diagram.nodes.push(createNode('rect', 0, 0, { id: 'shared-node', label: '原始协作文字' }));
  const shared = createCollabDocument(diagram), tasks = [], notices = [], downloads = [], locks = [], listeners = new Map();
  const clipboardValues = new Map(), clipboardClears = [];
  const clipboardStorage = { getItem: key => clipboardValues.get(key) ?? null, setItem: (key, value) => clipboardValues.set(key, value), removeItem: key => clipboardValues.delete(key) };
  let remoteAccount = identity('alice'), accountFailure = null, denied = false, resetCalls = 0, role = 'editor';
  const requests = [];
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, { hidden: false, open: false, children: [], classList: { toggle() {}, add() {}, remove() {} },
      addEventListener() {}, append(child) { this.children.push(child); }, focus() {} });
    return elements.get(selector);
  };
  const document = { hidden: false, activeElement: null, body: { classList: { toggle() {} } },
    createElement: () => ({}), addEventListener(type, handler) { listeners.set(type, handler); } };
  const c = vm.createContext({
    homeVisible:false, dashboardReady:true, signInDestination:()=>'/auth', enterEditor() {}, refreshDashboard:async()=>true,
    aiUI:null,modelSettingsUI:null,workspaceLibraryUI:null,collabLibraryUI:null,outlineUI:null,navigationUI:null,cloudLocalError:null,renderCloudSaveStatus(){},account: identity('alice'), accountUI: { update() {} }, workspaceMode: 'cloud', workspaceLocked: false, identityTask: null, identityOptions: null,
    documents: [privateDoc], doc: privateDoc, roomOpening: null, expiredAccountRecovery: null, activeRoom: { id: diagram.id, name: diagram.name, role: 'editor' },
    privateDocId: privateDoc.id, roomBaseline: null, roomRecovery: null, lostRoomRecovery: null, receivingRoom: false,
    collab: null, collabUI: null, document, Blob, URL, clone, serializeDiagram, validateDiagram,
    editor: null, selection: { nodes: [], edges: [] }, getDoc: () => c.doc,
    location: { href: `https://flowline.example/?collab=${diagram.id}`, pathname:'/',search:'',hash:'' },
    window: { history: { replaceState() {} }, addEventListener(type, handler) { listeners.set(`window:${type}`, handler); } },
    $: element, $$: () => [], queueMicrotask: callback => tasks.push(callback),
    canvas: { action: null, cancelAction() {}, setDocument() {}, setSelection() {}, setReadOnly(value) { this.readOnly = value; }, getSelection: () => c.selection },
    enhancedUI: { suspend() {}, finishEdit() { c.editor = null; } }, history() {}, setLibrary() {}, updateChrome() {}, renderInspector() {},
    cloud: { hasPending: () => false, getRevision: () => 0, reset() {}, load: async () => ({ workspace: { documents: [clone(privateDoc)] } }) },
    fetchAccount: async () => { if (accountFailure) throw accountFailure; return clone(remoteAccount); },
    replaceWorkspace(next) { c.resetRoom(); c.documents = next.documents; c.doc = next.documents[0]; },
    flushEditors() {}, readLocalWorkspace: () => ({ documents: [clone(privateDoc)] }), persist: () => true,
    setWorkspaceLock(locked, message) { c.workspaceLocked = locked; locks.push({ locked, message }); },
    toast: message => notices.push(message), modalHeader: title => title,
    showModal(html) { element('#modal').open = true; element('#modal').html = html; },
    closeModal() { element('#modal').open = false; },
    download: (blob, extension, name) => downloads.push({ blob, extension, name }),
    createRoom() {}, openRoom() {}, leaveRoom() {}, recoverRoomCopy() {},
    installCollabUI: () => ({ reset() {}, update() {} }),
    createCollabClient(options) {
      const client = createCollabClient({ ...options, pollMs: 1000000,
        fetchImpl: async (url, init) => {
          requests.push({ url, method: init.method });
          if (denied) return response({ error: { code: 'access_denied' } }, 403);
          const room = { id: diagram.id, name: diagram.name, role };
          if (init.method === 'GET') return response({ room, revision: 0, state: encodeBase64(Y.encodeStateAsUpdate(shared)) });
          const body = JSON.parse(init.body);
          assert.equal(body.update, undefined, 'unsubmitted field input must never be uploaded');
          return response({ room, revision: 0, peers: [], update: encodeBase64(Y.encodeStateAsUpdate(shared, decodeBase64(body.stateVector))) });
        } });
      const reset = client.reset; client.reset = () => { resetCalls++; reset(); };
      return client;
    },
  });
  c.graphClipboard = createGraphClipboard({ getSubject: () => c.account?.authenticated && c.account.allowed ? c.account.subject : null, storage: clipboardStorage, clipboard: null });
  const clearClipboard = c.graphClipboard.clear;
  c.graphClipboard.clear = subject => { clipboardClears.push(subject); return clearClipboard(subject); };
  const getterStart = enhancements.indexOf('getDraft(){'), getterEnd = enhancements.indexOf(',edit,finishEdit', getterStart);
  assert.ok(getterStart >= 0 && getterEnd > getterStart, 'Missing enhancements getDraft boundary');
  c.enhancedUI.getDraft = vm.runInContext(`({${enhancements.slice(getterStart, getterEnd)}}).getDraft`, c);
  vm.runInContext(section('function commit(', 'async function restore('), c);
  vm.runInContext(section('async function refreshAccount(', '// Collaboration is a separate'), c);
  vm.runInContext(section('function updateRecoveryEntry()', 'async function leaveRoom('), c);
  vm.runInContext(section('function installCollaboration()', '\nenhancedUI=installEnhancements'), c);
  c.installCollaboration();
  t.after(() => { c.collab.reset(); shared.destroy(); });
  return { c, privateDoc, originalPrivate, diagram, document, elements, locks, notices, downloads, listeners, requests, clipboardStorage, clipboardClears,
    account(value) { remoteAccount = value; }, failAccount(error) { accountFailure = error; }, deny() { denied = true; },
    role(value) { role = value; },
    resetCalls: () => resetCalls,
    async drainTasks() { while (tasks.length) await tasks.shift()(); },
  };
}

async function rejectedPendingEdit(h) {
  await h.c.collab.load(h.diagram.id);
  h.c.doc.nodes[0].label = '断线前尚未同步的新内容';
  assert.equal(h.c.commitRoom(), true);
  h.deny();
  await assert.rejects(h.c.collab.flush(), error => error.accessLost);
}

test('revoked access preserves an exportable same-account draft without writing the private original', async t => {
  const h = harness(t); await rejectedPendingEdit(h);
  assert.equal(h.c.activeRoom, null);
  assert.equal(h.c.collab.getDoc(), null);
  assert.ok(h.resetCalls() >= 1, 'the root reset is safe after the provider already reset itself');
  assert.deepEqual(h.c.documents, [h.originalPrivate]);
  assert.equal(h.c.doc.id, h.privateDoc.id);
  assert.equal(h.c.lostRoomRecovery.subject, 'alice');
  assert.equal(h.c.lostRoomRecovery.diagram.nodes[0].label, '断线前尚未同步的新内容');
  assert.equal(h.c.workspaceLocked, true);
  await h.drainTasks();
  assert.equal(h.c.workspaceLocked, false);
  assert.equal(h.elements.get('[data-action="recover-collab"]').hidden, false);
  assert.match(h.elements.get('#modal').html, /未同步协作草稿/);
  h.elements.get('#export-lost-room').onclick();
  const exported = JSON.parse(await h.downloads[0].blob.text());
  assert.equal(exported.nodes[0].label, '断线前尚未同步的新内容');
  assert.equal(h.c.lostRoomRecovery, null);
  assert.equal(h.elements.get('[data-action="recover-collab"]').hidden, true);
  assert.deepEqual(h.c.documents, [h.originalPrivate]);
});

test('a newly confirmed account cannot see or export the previous account recovery', async t => {
  const h = harness(t);
  h.c.graphClipboard.write({ nodes: h.privateDoc.nodes, edges: [] });
  await rejectedPendingEdit(h); h.account(identity('bob'));
  await h.drainTasks();
  assert.equal(h.c.account.subject, 'bob');
  assert.deepEqual(h.clipboardClears, ['alice']);
  assert.equal(h.c.graphClipboard.readLocal(), null);
  assert.equal(createGraphClipboard({ getSubject: () => 'alice', storage: h.clipboardStorage, clipboard: null }).readLocal(), null);
  assert.equal(h.c.lostRoomRecovery, null);
  assert.equal(h.elements.get('[data-action="recover-collab"]').hidden, true);
  h.c.showLostRoomRecovery();
  assert.equal(h.downloads.length, 0);
  assert.equal(h.elements.get('#modal').open, false);
});

test('failed identity lookup retains recovery behind a lock until a same-account retry succeeds', async t => {
  const h = harness(t); await rejectedPendingEdit(h); h.failAccount(new Error('offline'));
  await h.drainTasks();
  assert.equal(h.c.workspaceLocked, true);
  assert.equal(h.c.lostRoomRecovery.subject, 'alice');
  assert.equal(h.elements.get('#modal').open, false);
  const retry = h.elements.get('#workspace-lock').children.find(item => item.textContent === '重新确认账号');
  assert.equal(retry.textContent, '重新确认账号');
  h.failAccount(null); await retry.onclick();
  assert.equal(h.c.workspaceLocked, false);
  assert.equal(h.elements.get('[data-action="recover-collab"]').hidden, false);
});

test('account-workspace collaboration gets an actionable retry after returning offline from the background', async t => {
  const h = harness(t); await h.c.collab.load(h.diagram.id);
  h.document.hidden = true; h.listeners.get('visibilitychange')();
  assert.equal(h.c.workspaceLocked, true);
  h.document.hidden = false; h.failAccount(new Error('offline'));
  await assert.rejects(h.c.refreshAccount(), /offline/);
  assert.equal(h.c.workspaceLocked, true);
  assert.match(h.locks.at(-1).message, /恢复连接后重试/);
  const retry = h.elements.get('#workspace-lock').children.find(item => item.textContent === '重新确认账号');
  assert.equal(retry.textContent, '重新确认账号');
  h.failAccount(null); await retry.onclick();
  assert.equal(h.c.workspaceLocked, false);
  assert.equal(h.c.activeRoom.id, h.diagram.id);
  assert.deepEqual(h.c.documents, [h.originalPrivate]);
});

for (const transition of ['viewer', 'revoked']) {
  for (const surface of ['inline', 'inspector', 'title']) {
    test(`${transition} preserves unsubmitted ${surface} text without uploading it`, async t => {
      const h = harness(t); await h.c.collab.load(h.diagram.id);
      const before = clone(h.c.doc), typed = `尚未提交的${surface}文字`;
      if (surface === 'inline') {
        h.c.editor = { docId: h.c.doc.id, type: 'node', id: 'shared-node', input: { value: typed } };
      } else {
        h.c.selection = { nodes: ['shared-node'], edges: [] };
        h.document.activeElement = { value: typed, dataset: surface === 'inspector' ? { prop: 'label' } : {},
          matches: selector => surface === 'title' && selector === '#document-name',
          closest: selector => surface === 'inspector' && selector.includes('#inspector-content') ? {} : null };
      }
      assert.equal(h.c.collab.hasPending(), false);
      if (transition === 'viewer') { h.role('viewer'); await h.c.collab.retry(); }
      else { h.deny(); await assert.rejects(h.c.collab.retry(), error => error.accessLost); }
      const saved = transition === 'viewer' ? h.c.roomRecovery : h.c.lostRoomRecovery?.diagram;
      assert.ok(saved, 'uncommitted input has its own recovery snapshot');
      assert.equal(surface === 'title' ? saved.name : saved.nodes[0].label, typed);
      if (transition === 'viewer') {
        assert.equal(h.c.activeRoom.role, 'viewer');
        assert.equal(h.c.canvas.readOnly, true);
        assert.equal(h.c.editor, null);
        assert.deepEqual(h.c.doc, before, 'the visible/shared model remains unchanged');
        assert.equal(h.c.collab.hasPending(), false);
      } else {
        assert.equal(h.c.activeRoom, null);
        assert.equal(h.c.lostRoomRecovery.subject, 'alice');
      }
      assert.deepEqual(h.c.documents, [h.originalPrivate]);
    });
  }
}

test('saving with an unsubmitted recovery never flushes or reports successful synchronization', async t => {
  const h = harness(t); await h.c.collab.load(h.diagram.id);
  h.c.roomRecovery = clone(h.c.doc); h.c.roomRecovery.nodes[0].label = '需要手动恢复的文字';
  let flushCalls = 0;
  h.c.collab.flush = async () => { flushCalls++; };
  assert.equal(h.c.saveWorkspace(), false);
  await Promise.resolve();
  assert.equal(flushCalls, 0);
  assert.match(h.notices.at(-1), /未提交草稿/);
  assert.equal(h.notices.includes('协作内容已同步'), false);
  assert.equal(h.c.roomRecovery.nodes[0].label, '需要手动恢复的文字');
});


test('confirmed account switch clears AI secrets and recovery before a new workspace load can fail', async t => {
  const h = harness(t); h.c.activeRoom = null;
  h.c.graphClipboard.write({ nodes: h.privateDoc.nodes, edges: [] });
  h.c.workspaceMode = 'local'; h.c.workspaceLocked = false;
  h.c.lostRoomRecovery = { subject: 'alice', diagram: h.diagram };
  let aiReset = 0, modelsReset = 0;
  h.c.aiUI = { reset() { aiReset++; } }; h.c.modelSettingsUI = { reset() { modelsReset++; } };
  h.account(identity('bob'));
  h.c.cloud.load = async () => {
    assert.ok(aiReset >= 1); assert.equal(modelsReset, 1);
    assert.deepEqual(h.clipboardClears, ['alice']);
    assert.equal(createGraphClipboard({ getSubject: () => 'alice', storage: h.clipboardStorage, clipboard: null }).readLocal(), null);
    assert.equal(h.c.workspaceLocked, true); assert.equal(h.c.lostRoomRecovery, null);
    throw new Error('new workspace unavailable');
  };
  await assert.rejects(h.c.refreshAccount(), /new workspace unavailable/);
  assert.equal(h.c.workspaceLocked, true); assert.equal(h.c.lostRoomRecovery, null);
  assert.equal(h.elements.get('#workspace-lock').children.find(item => item.textContent === '重新确认账号').textContent, '重新确认账号');
});
