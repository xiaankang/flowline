import test from 'node:test';
import assert from 'node:assert/strict';
import { installCollabUI } from '../dist/collab-ui.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const user = { authenticated: true, allowed: true, subject: 'fixture-user', name: '测试用户', role: 'member' };
const room = { id: 'fixture-room', name: '测试协作图', role: 'owner', peers: [], syncState: 'synced', hasPending: false, error: null };
const owner = { subject: user.subject, name: user.name, email: 'owner@example.invalid', role: 'owner' };
const friend = { subject: 'fixture-friend', name: '测试好友', email: 'friend@example.invalid', role: 'editor' };
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };

function harness(t, currentRoom = null, extra = {}) {
  let identity = { ...user }, state = currentRoom ? structuredClone(currentRoom) : null, panel = null;
  let closes = 0, selectedLink = false, panelWrites = 0, barWrites = 0;
  const requests = [], responses = [], modalHandlers = new Map(), copied = [], notices = [];
  const prior = Object.fromEntries(['document', 'window', 'navigator', 'fetch'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const classList = { toggle() {}, remove() {} };
  const modal = { open: false, addEventListener(type, callback) { modalHandlers.set(type, callback); }, close() { this.open = false; closes++; modalHandlers.get('close')?.(); } };
  const bar = { hidden: true, value: '', handlers: new Map(), classList, set innerHTML(value) { this.value = value; barWrites++; }, get innerHTML() { return this.value; }, addEventListener(type, callback) { this.handlers.set(type, callback); } };
  const document = { body: { classList }, querySelector: selector => selector === '#modal' ? modal : selector === '#collab-bar' ? bar : selector === '[data-collab-panel]' ? panel : null };
  const navigator = { clipboard: { async writeText(value) { copied.push(value); } } };
  const fetch = async (url, options) => {
    requests.push({ url, ...options, payload: options.body ? JSON.parse(options.body) : null });
    assert.ok(responses.length, `Unexpected request ${url}`); return await responses.shift()(options);
  };
  for (const [key, value] of Object.entries({ document, window: { location: { origin: 'https://flowline.test' } }, navigator, fetch })) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const options = {
    getAccount: () => identity, getRoomState: () => state,
    getDoc: () => ({ name: '私人测试图', nodes: [{ id: 'node-1', label: '<script>节点名称</script>' }, { id: 'node-2', label: '另一个节点' }], edges: [] }),
    showModal() {
      if (panel) panel.isConnected = false;
      const live = { innerHTML: '' }, recovery = { open: false };
      panel = { isConnected: true, value: '', handlers: new Map(), set innerHTML(value) { this.value = value; recovery.open = /data-collab-recovery\s+open/.test(value); panelWrites++; }, get innerHTML() { return this.value; }, setAttribute() {}, addEventListener(type, callback) { this.handlers.set(type, callback); }, querySelector(selector) { return selector === '[data-collab-live]' && this.value.includes('data-collab-live') ? live : selector === '[data-collab-recovery]' && this.value.includes('data-collab-recovery') ? recovery : selector === '[data-collab-link]' ? { select() { selectedLink = true; } } : null; } };
      modal.open = true;
    },
    closeModal: () => modal.close(), modalHeader: () => '', toast: message => notices.push(message),
    onCreate: () => true, onOpen: () => true, onLeave: () => true, onRetry: () => true, onRecoverCopy: () => true, onExportRecovery: () => true, onOpenAccount() {}, ...extra,
  };
  const api = installCollabUI(options);
  t.after(() => { modal.close(); for (const [key, descriptor] of Object.entries(prior)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
  return {
    api, options, requests, copied, notices, bar, navigator, modal,
    enqueue: response => responses.push(typeof response === 'function' ? response : () => response),
    html: () => panel?.innerHTML || '',
    show: view => api.show(view),
    input(name, value) { panel.handlers.get('input')({ target: { name, value } }); },
    change(name, value, dataset = {}) { const save = { disabled: true }; panel.handlers.get('change')({ target: { name, value, dataset, closest: () => ({ querySelector: () => save }) } }); return save; },
    submit(type) { panel.handlers.get('submit')({ preventDefault() {}, target: { matches: selector => selector === `[data-collab-${type}]` } }); },
    click(dataset) { const target = { dataset, disabled: false, closest: selector => selector === 'button' ? target : null }; panel.handlers.get('click')({ target }); },
    replace() { if (panel) panel.isConnected = false; panel = null; },
    setRoom(value) { state = value; api.update(); },
    setAccount(value) { identity = value; api.update(); },
    counts: () => ({ closes, panelWrites, barWrites, selectedLink }),
    recoveryOpen: () => panel?.querySelector('[data-collab-recovery]')?.open,
  };
}

test('creating collaboration explicitly preserves the private original and delegates the requested name', async t => {
  const created = [], h = harness(t, null, { onCreate: data => { created.push(data); return false; } });
  h.show(); assert.match(h.html(), /创建独立的协作副本，原文件保留/); assert.equal(h.requests.length, 0);
  h.input('roomName', ' 测试协作副本 '); h.submit('create'); await settle();
  assert.deepEqual(created, [{ name: '测试协作副本' }]); assert.match(h.html(), /操作未完成/); assert.equal(h.modal.open, true);
});

test('anonymous users get an account entry and do not issue room requests', t => {
  let navigated = 0;
  const h = harness(t, null, { onOpenAccount() { navigated++; } }); h.setAccount({ authenticated: false, allowed: false }); h.show('list');
  assert.match(h.html(), /登录后一起创作/); assert.match(h.html(), /登录账号/); assert.equal(h.requests.length, 0);
  h.click({ collabAction: 'account' }); assert.equal(navigated, 1);
});

test('pending and blocked users see their actual access state without requesting rooms', t => {
  const h = harness(t);
  h.setAccount({ ...user, allowed: false, role: 'pending' }); h.show('list');
  assert.match(h.html(), /你的申请已提交/); assert.doesNotMatch(h.html(), /申请使用协作功能/);
  h.setAccount({ ...user, allowed: false, role: 'blocked' });
  assert.match(h.html(), /账号已停用/); assert.doesNotMatch(h.html(), /申请使用协作功能/);
  assert.equal(h.requests.length, 0);
});

test('creating a room can advance directly to invitations without closing the new panel', async t => {
  let h;
  h = harness(t, null, { onCreate: async () => {
    h.setRoom({ ...room });
    h.enqueue(json({ members: [owner] })); h.show('members');
    return true;
  } });
  h.show(); h.submit('create'); await settle();
  assert.equal(h.modal.open, true); assert.match(h.html(), /data-collab-add/);
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, `/api/collab/rooms/${room.id}/members`);
});

test('room listing is identity-bound and escapes names, and an open hook may replace the modal', async t => {
  let h, opened;
  h = harness(t, null, { onOpen: async id => { opened = id; h.replace(); return true; } });
  h.enqueue(json({ rooms: [{ ...room, name: '<img src=x>', updatedAt: '2026-12-07T00:00:00Z' }] })); h.show('list'); await settle();
  assert.equal(h.requests[0].headers['X-Flowline-Workspace-Owner'], user.subject);
  assert.equal(h.requests[0].credentials, 'same-origin'); assert.equal(h.requests[0].mode, 'same-origin'); assert.equal(h.requests[0].redirect, 'error');
  assert.match(h.html(), /&lt;img src=x&gt;/); assert.doesNotMatch(h.html(), /<img /);
  h.click({ collabOpen: room.id }); await settle(); assert.equal(opened, room.id); assert.equal(h.counts().closes, 0); assert.equal(h.html(), '');
});

test('owner adds an approved friend by email, with the returned member list as authority', async t => {
  const h = harness(t, room); h.enqueue(json({ members: [owner] })); h.show(); await settle();
  assert.match(h.html(), /不会发送邮件/);
  h.input('email', ' Friend@Example.invalid '); h.change('role', 'viewer');
  h.enqueue(json({ members: [owner, { ...friend, role: 'viewer' }] })); h.submit('add'); await settle();
  const request = h.requests.at(-1);
  assert.equal(request.method, 'PUT'); assert.equal(request.url, `/api/collab/rooms/${room.id}/members`);
  assert.deepEqual(request.payload, { email: friend.email, role: 'viewer' });
  assert.match(h.html(), /collab-role-viewer/); assert.match(h.html(), /value=""/);
});

test('failed member additions retain input and previous permissions', async t => {
  const h = harness(t, room); h.enqueue(json({ members: [owner, friend] })); h.show(); await settle();
  h.input('email', 'missing@example.invalid'); h.enqueue(json({ error: { code: 'recipient_unavailable', message: '无法添加该账号' } }, 400));
  h.submit('add'); await settle();
  assert.match(h.html(), /无法添加该账号/); assert.match(h.html(), /value="missing@example.invalid"/); assert.match(h.html(), /测试好友/); assert.match(h.html(), /collab-role-editor/);
});

test('role changes require save, and removal requires a separate explicit confirmation', async t => {
  const h = harness(t, room); h.enqueue(json({ members: [owner, friend] })); h.show(); await settle();
  const control = h.change('', 'viewer', { collabRole: friend.subject }); assert.equal(control.disabled, false); assert.equal(h.requests.length, 1);
  h.enqueue(json({ members: [owner, { ...friend, role: 'viewer' }] })); h.click({ collabSaveRole: friend.subject }); await settle();
  assert.deepEqual(h.requests.at(-1).payload, { email: friend.email, role: 'viewer' });
  h.click({ collabConfirmRemove: friend.subject }); await settle(); assert.equal(h.requests.length, 2);
  h.click({ collabRemove: friend.subject }); assert.match(h.html(), /对方将无法继续打开或修改/); assert.equal(h.requests.length, 2);
  h.enqueue(json({ members: [owner] })); h.click({ collabConfirmRemove: friend.subject }); await settle();
  assert.equal(h.requests.at(-1).method, 'DELETE'); assert.equal(h.requests.at(-1).url, `/api/collab/rooms/${room.id}/members/${friend.subject}`);
  assert.doesNotMatch(h.html(), /friend@example.invalid/);
});

for (const role of ['editor', 'viewer']) {
  test(`${role} never requests the owner-only member list and can copy a non-authorizing link`, async t => {
    const h = harness(t, { ...room, role }); h.show(); await settle();
    assert.equal(h.requests.length, 0); assert.doesNotMatch(h.html(), /data-collab-add|data-collab-save-role|data-collab-remove/);
    h.click({ collabAction: 'copy-link' }); await settle();
    assert.deepEqual(h.copied, ['https://flowline.test/?collab=fixture-room']); assert.match(h.html(), /对方仍需被加入此文件/);
  });
}

test('clipboard failure exposes selectable link text without adding tokens or authority', async t => {
  const h = harness(t, { ...room, role: 'viewer' }); h.navigator.clipboard.writeText = async () => { throw new Error('denied'); }; h.show();
  h.click({ collabAction: 'copy-link' }); await settle();
  assert.match(h.html(), /readonly aria-label="协作文件链接"/); assert.match(h.html(), /https:\/\/flowline.test\/\?collab=fixture-room/); assert.equal(h.counts().selectedLink, true);
});

test('presence updates do not replace the member form, and duplicate devices render one escaped person', async t => {
  const peers = [{ subject: user.subject, clientId: 'one', name: "O'Brien <test>", selection: ['node-1'] }, { subject: user.subject, clientId: 'two', name: 'same user', selection: ['node-2'] }];
  const h = harness(t, { ...room, peers }); h.enqueue(json({ members: [owner] })); h.show(); await settle();
  h.input('email', 'typing@example.invalid'); const before = h.counts();
  h.api.update(); h.api.update();
  assert.equal(h.counts().panelWrites, before.panelWrites); assert.equal(h.counts().barWrites, before.barWrites);
  assert.match(h.bar.innerHTML, /1 人在线/); assert.match(h.bar.innerHTML, /&lt;script&gt;节点名称&lt;\/script&gt;/); assert.doesNotMatch(h.bar.innerHTML, /<script>/);
  h.setRoom({ ...room, peers, syncState: 'syncing', hasPending: true });
  assert.equal(h.counts().panelWrites, before.panelWrites); assert.match(h.bar.innerHTML, /正在同步/);
});

test('a role downgrade invalidates an in-flight owner response and removes management controls', async t => {
  let resolve;
  const h = harness(t, room); h.enqueue(() => new Promise(done => { resolve = done; })); h.show();
  h.setRoom({ ...room, role: 'viewer', hasPending: true });
  resolve(json({ members: [owner, friend] })); await settle();
  assert.doesNotMatch(h.html(), /data-collab-add|friend@example.invalid/); assert.match(h.html(), /你现在仅可查看，未同步内容不会继续提交/);
});

test('scope changes and replacement modals prevent late room responses from writing or closing other UI', async t => {
  let resolve;
  const h = harness(t, room); h.enqueue(() => new Promise(done => { resolve = done; })); h.show();
  h.replace(); h.setAccount({ ...user, subject: 'different-fixture-account' });
  resolve(json({ members: [owner, friend] })); await settle();
  assert.equal(h.html(), ''); assert.equal(h.counts().closes, 0);
});

test('blocked departure preserves the panel and recovery remains available', async t => {
  const h = harness(t, { ...room, role: 'editor', syncState: 'offline', hasPending: true }, { onLeave: async () => false }); h.show();
  h.click({ collabAction: 'leave' }); await settle();
  assert.equal(h.modal.open, true); assert.match(h.html(), /操作未完成/); assert.match(h.html(), /保存为私人副本/); assert.match(h.html(), /导出当前副本备份/);
});

test('recovery is secondary until a sync problem occurs and opening it preserves invitation input', async t => {
  const h = harness(t, room); h.enqueue(json({ members: [owner] })); h.show('members'); await settle();
  assert.equal(h.recoveryOpen(), false);
  h.input('email', 'typing@example.invalid'); const before = h.counts().panelWrites;
  h.setRoom({ ...room, syncState: 'offline', hasPending: true, error: '连接已断开' });
  assert.equal(h.recoveryOpen(), true); assert.equal(h.counts().panelWrites, before);
  h.enqueue(json({ members: [owner, { ...friend, email: 'typing@example.invalid' }] }));
  h.submit('add'); await settle();
  assert.equal(h.requests.at(-1).payload.email, 'typing@example.invalid');
});

test('done closes sharing without leaving the current collaborative document', async t => {
  let leaves = 0;
  const h = harness(t, { ...room, role: 'editor' }, { onLeave() { leaves++; return true; } }); h.show('members');
  h.click({ collabAction: 'done' }); await settle();
  assert.equal(h.modal.open, false); assert.equal(leaves, 0); assert.equal(h.bar.hidden, false);
});

test('the room hides a pending presence count, then counts users independently of the avatar limit', t => {
  const h = harness(t, { ...room, peers: [] });
  h.api.update();
  assert.doesNotMatch(h.bar.innerHTML, /0 人在线/);
  const peers = Array.from({ length: 9 }, (_, i) => ({ subject: 'user'+i, name: '伙伴'+i }));
  h.setRoom({ ...room, peers });
  assert.match(h.bar.innerHTML, /9 人在线/);
  assert.equal(h.bar.innerHTML.match(/class="collab-peer"/g).length, 8);
});
