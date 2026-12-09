import test from 'node:test';
import assert from 'node:assert/strict';
import { installAccountUI } from '../dist/account-ui.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const visitor = { authenticated: true, subject: 'fixture-visitor', name: '测试访客', role: 'visitor', allowed: false, signOutUrl: '/signout' };
const owner = { authenticated: true, subject: 'fixture-owner', name: '测试管理员', role: 'owner', allowed: true, signOutUrl: '/signout' };
const applicant = { subject: 'fixture-applicant', name: '测试申请者', message: '整理学习笔记', status: 'pending' };
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };

test('independent accounts expose password management and verify unsaved work before navigating', async t => {
  let checks = 0;
  const h = harness(t, { ...visitor, authProvider: 'local', email: 'friend@example.test' }, { onBeforeSignOut: () => { checks++; return false; } });
  h.show();
  assert.match(h.html(), /修改密码/); assert.match(h.html(), /friend@example.test/);
  const event = h.navigation('password'); await settle();
  assert.equal(event.prevented, true); assert.equal(checks, 1);
  assert.equal(h.topLocation.href, 'https://flowline.test/');
});

test('independent account management exposes escaped claimed emails and omits self-management', async t => {
  const h = harness(t, { ...owner, authProvider: 'local' });
  h.enqueue(json({ members: [{ ...applicant, status: 'member', email: '<fake>@example.test' }, { ...owner, status: 'member' }] }));
  h.show(); await settle();
  assert.match(h.html(), /&lt;fake&gt;@example.test/); assert.doesNotMatch(h.html(), /<fake>/);
  assert.match(h.html(), /邮箱尚未经邮件验证/); assert.doesNotMatch(h.html(), /data-subject="fixture-owner"/);
});

function harness(t, initialAccount, hooks = {}) {
  let value = initialAccount, panel = null, mode = 'local', pending = false;
  const requests = [], responses = [], modalHandlers = new Map();
  const entryParts = new Map();
  const entry = { querySelector(selector) { if (!entryParts.has(selector)) entryParts.set(selector, { textContent: '' }); return entryParts.get(selector); }, classList: { toggle() {} }, setAttribute() {}, title: '' };
  const modal = { open: false, addEventListener(type, callback) { modalHandlers.set(type, callback); }, close() { this.open = false; modalHandlers.get('close')?.(); } };
  const original = { document: globalThis.document, window: globalThis.window, fetch: globalThis.fetch };
  const replacements = [];
  const topLocation = { href: 'https://flowline.test/', replace(value) { replacements.push(value); this.href = value; } };
  globalThis.window = { location: { href: 'https://flowline.test/' }, top: { location: topLocation } };
  globalThis.document = { querySelector: selector => selector === '#modal' ? modal : selector === '[data-account-panel]' ? panel : null, querySelectorAll: selector => selector === '[data-account-entry]' ? [entry] : [] };
  globalThis.fetch = async (url, options) => {
    requests.push({ url, ...options, payload: options.body ? JSON.parse(options.body) : null });
    assert.ok(responses.length, `Unexpected API request: ${url}`);
    return await responses.shift()(options);
  };
  const showModal = () => {
    if (panel) panel.isConnected = false;
    panel = { isConnected: true, innerHTML: '', handlers: new Map(), setAttribute() {}, addEventListener(type, callback) { this.handlers.set(type, callback); } };
    modal.open = true;
  };
  const options = {
    getAccount: () => value, getMode: () => mode, hasPending: () => pending,
    showModal, closeModal: () => modal.close(), modalHeader: () => '', toast() {},
    onUseLocal: () => true, onUseCloud: () => true, onImportLocal: () => true, onExportWorkspace: () => true,
    onRetrySave: () => true, onBeforeSignOut: () => true,
    onAccountRefresh: next => { if (next) value = next; return value; }, ...hooks,
  };
  const api = installAccountUI(options);
  t.after(() => { modal.close(); for (const [key, prior] of Object.entries(original)) { if (prior === undefined) delete globalThis[key]; else globalThis[key] = prior; } });
  function target(dataset, selector) { const item = { dataset, disabled: false, href: 'https://flowline.test/signout', closest: query => query === selector ? item : null }; return item; }
  const click = (dataset, selector = '[data-account-action]') => {
    const event = { target: target(dataset, selector), prevented: false, preventDefault() { this.prevented = true; } };
    panel.handlers.get('click')(event); return event;
  };
  return {
    api, options, requests, entryParts, topLocation, replacements, modal,
    enqueue: response => responses.push(typeof response === 'function' ? response : () => response),
    html: () => panel?.innerHTML || '',
    show: () => api.show(),
    input(name, inputValue) { panel.handlers.get('input')({ target: { name, value: inputValue, closest: () => ({}) } }); },
    submit: () => panel.handlers.get('submit')({ preventDefault() {} }),
    action: action => click({ accountAction: action }),
    member: (action, subject = applicant.subject) => click({ accountMember: action, subject }, '[data-account-member]'),
    navigation: action => click({ accountNavigation: action }, '[data-account-navigation]'),
    replace() { if (panel) panel.isConnected = false; panel = null; },
    account(next) { value = next; api.update(); },
    mode(next) { mode = next; api.update(); },
    pending(next) { pending = next; api.update(); },
  };
}

test('unknown account state stays distinct from anonymous and untrusted login protocols are omitted', t => {
  const h = harness(t, null); h.show();
  assert.match(h.html(), /暂时无法获取账号状态/); assert.doesNotMatch(h.html(), /尚未登录/);
  h.account({ authenticated: false, allowed: false, signInUrl: 'javascript:alert(1)' });
  assert.match(h.html(), /尚未登录/); assert.doesNotMatch(h.html(), /href="javascript/);
  assert.equal(h.requests.length, 0);
});

test('access request sends trimmed fields as same-origin JSON and refreshes the authoritative account', async t => {
  const h = harness(t, visitor); h.show(); h.input('name', '  测试称呼  '); h.input('message', '  学习笔记  ');
  h.enqueue(json({ ...visitor, name: '测试称呼', role: 'pending' }));
  await h.submit();
  assert.deepEqual(h.requests[0].payload, { name: '测试称呼', message: '学习笔记' });
  assert.equal(h.requests[0].url, '/api/access/request'); assert.equal(h.requests[0].method, 'POST');
  assert.equal(h.requests[0].credentials, 'same-origin'); assert.equal(h.requests[0].mode, 'same-origin'); assert.equal(h.requests[0].redirect, 'error');
  assert.equal(h.requests[0].headers['Content-Type'], 'application/json');
  assert.match(h.html(), /申请已提交/); assert.match(h.html(), /申请正在等待审核/);
});

test('request errors retain the draft, escape server text and allow a deliberate retry', async t => {
  const h = harness(t, visitor); h.show(); h.input('name', '测试称呼'); h.input('message', '<img src=x onerror=alert(1)>');
  h.enqueue(json({ error: { code: 'rate_limited', message: '<script>稍后再试</script>' } }, 429));
  await h.submit();
  assert.match(h.html(), /&lt;script&gt;稍后再试/); assert.match(h.html(), /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(h.html(), /<script>|<img /); assert.match(h.html(), /value="测试称呼"/);
  h.enqueue(json({ ...visitor, role: 'pending' })); await h.submit(); assert.equal(h.requests.length, 2);
});

test('failed member approval preserves its prior state; a success is read back before showing the refreshed list', async t => {
  const h = harness(t, owner); h.enqueue(json({ members: [applicant] })); h.show(); await settle();
  h.enqueue(json({ error: { code: 'unavailable', message: '保存访问资格失败' } }, 503)); h.member('member'); await settle();
  assert.match(h.html(), /保存访问资格失败/); assert.match(h.html(), /account-role-pending/); assert.match(h.html(), /批准访问/);
  h.enqueue(json({ member: { ...applicant, status: 'member' } })); h.enqueue(json({ members: [{ ...applicant, status: 'member' }] }));
  h.member('member'); await settle();
  assert.equal(h.requests.at(-1).method, 'GET'); assert.match(h.html(), /account-role-member/); assert.match(h.html(), /停用访问/);
  assert.deepEqual(h.requests.filter(request => request.method === 'PATCH').map(request => request.payload), [{ subject: applicant.subject, status: 'member' }, { subject: applicant.subject, status: 'member' }]);
});

test('blocking requires the explicit confirmation row and never deletes a friend workspace', async t => {
  const approved = { ...applicant, status: 'member' }, h = harness(t, owner);
  h.enqueue(json({ members: [approved] })); h.show(); await settle();
  h.member('blocked'); await settle(); assert.equal(h.requests.length, 1);
  h.member('confirm-block'); assert.match(h.html(), /此操作不会删除对方的文件/); assert.equal(h.requests.length, 1);
  h.enqueue(json({ member: { ...approved, status: 'blocked' } })); h.enqueue(json({ members: [{ ...approved, status: 'blocked' }] }));
  h.member('blocked'); await settle(); assert.match(h.html(), /account-role-blocked/);
  assert.equal(h.requests.filter(request => request.method === 'PATCH').length, 1);
  assert.ok(h.requests.every(request => request.url === '/api/admin/members'));
});

test('an old request cannot refresh the account or redraw a replacement modal', async t => {
  let resolve, refreshed = 0;
  const h = harness(t, visitor, { onAccountRefresh() { refreshed++; } }); h.show();
  h.enqueue(() => new Promise(done => { resolve = done; })); const submit = h.submit();
  h.replace(); resolve(json({ ...visitor, role: 'pending' })); await submit;
  assert.equal(refreshed, 0); assert.equal(h.html(), '');
});

test('a late owner list cannot populate a different account panel', async t => {
  let resolve;
  const h = harness(t, owner); h.enqueue(() => new Promise(done => { resolve = done; })); h.show();
  h.account({ ...visitor, name: '另一个测试账号' });
  resolve(json({ members: [{ ...applicant, name: '旧管理员的申请列表' }] })); await settle();
  assert.match(h.html(), /另一个测试账号/); assert.doesNotMatch(h.html(), /旧管理员的申请列表|好友访问管理/);
});

test('sign out waits for save and a failed save prevents navigation', async t => {
  const h = harness(t, visitor, { onBeforeSignOut: async () => false }); h.show();
  const event = h.navigation('signout'); await settle();
  assert.equal(event.prevented, true); assert.equal(h.topLocation.href, 'https://flowline.test/'); assert.match(h.html(), /操作未完成/);
});

test('anonymous account entry saves local edits then goes directly to login with its return path', async t => {
  let resolve;
  const h = harness(t, { authenticated: false, allowed: false, signInUrl: '/auth?return_to=%2F%3Fcollab%3Dfixture' }, { onBeforeSignOut: () => new Promise(done => { resolve = done; }) });
  h.show();
  assert.equal(h.modal.open, false); assert.equal(h.topLocation.href, 'https://flowline.test/');
  resolve(true); await settle();
  assert.equal(h.topLocation.href, 'https://flowline.test/auth?return_to=%2F%3Fcollab%3Dfixture');
  assert.equal(h.requests.length, 0);
});

test('anonymous login preserves unsaved work when its save hook fails', async t => {
  let attempts = 0;
  const h = harness(t, { authenticated: false, allowed: false, signInUrl: '/auth' }, { onBeforeSignOut: async () => { attempts++; return false; } });
  h.show(); await settle();
  assert.equal(h.topLocation.href, 'https://flowline.test/'); assert.equal(h.modal.open, true);
  assert.match(h.html(), /当前修改尚未保存/); assert.match(h.html(), /data-account-navigation="signin"/);
  const retry = h.navigation('signin'); await settle();
  assert.equal(retry.prevented, true); assert.equal(attempts, 2); assert.equal(h.topLocation.href, 'https://flowline.test/');
});

test('an anonymous login callback cannot navigate after a different account takes over', async t => {
  let resolve;
  const h = harness(t, { authenticated: false, allowed: false, signInUrl: '/auth' }, { onBeforeSignOut: () => new Promise(done => { resolve = done; }) });
  h.show(); h.account(visitor); resolve(true); await settle();
  assert.equal(h.topLocation.href, 'https://flowline.test/'); assert.equal(h.requests.length, 0);
});

test('local sign out posts only after saving and replaces the page with the normal login route', async t => {
  let resolve;
  const h = harness(t, { ...visitor, authProvider: 'local' }, { onBeforeSignOut: () => new Promise(done => { resolve = done; }) });
  h.show(); h.enqueue(json({ ok: true }));
  const event = h.navigation('signout');
  assert.equal(event.prevented, true); assert.equal(h.requests.length, 0);
  resolve(true); await settle();
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, '/api/auth/logout');
  assert.equal(h.requests[0].method, 'POST'); assert.equal(h.requests[0].mode, 'same-origin');
  assert.deepEqual(h.requests[0].payload, {}); assert.deepEqual(h.replacements, ['/auth?notice=logged-out']);
});

test('failed or unconfirmed sign out keeps the current account page and allows retry', async t => {
  const h = harness(t, { ...visitor, authProvider: 'local' }); h.show();
  h.enqueue(json({ error: { message: '暂时无法退出' } }, 503)); h.navigation('signout'); await settle();
  assert.match(h.html(), /暂时无法退出/); assert.deepEqual(h.replacements, []);
  h.enqueue(json({})); h.navigation('signout'); await settle();
  assert.match(h.html(), /退出未完成/); assert.deepEqual(h.replacements, []);
  h.enqueue(json({ ok: true })); h.navigation('signout'); await settle();
  assert.deepEqual(h.replacements, ['/auth?notice=logged-out']);
});

test('local sign out cannot submit if the account changed while saving', async t => {
  let resolve;
  const h = harness(t, { ...visitor, authProvider: 'local' }, { onBeforeSignOut: () => new Promise(done => { resolve = done; }) });
  h.show(); h.navigation('signout');
  h.account({ ...visitor, authProvider: 'local', subject: 'other-account' }); resolve(true); await settle();
  assert.equal(h.requests.length, 0); assert.deepEqual(h.replacements, []);
});

test('a successful hook may close the account panel without a late redraw', async t => {
  let h;
  h = harness(t, { ...visitor, role: 'member', allowed: true }, { onImportLocal: async () => { h.replace(); return true; } }); h.show();
  h.action('import'); await settle(); assert.equal(h.html(), '');
});


test('only approved independent accounts can open their personal model settings', async t => {
  let opened = 0;
  const member = { ...visitor, role: 'member', allowed: true, authProvider: 'local' };
  const h = harness(t, member, { onConfigureModel() { opened++; } });
  h.show(); assert.match(h.html(), /我的模型/);
  h.action('configure-model'); await settle(); assert.equal(opened, 1);
  h.account({ ...member, allowed: false, role: 'blocked' });
  assert.doesNotMatch(h.html(), /data-account-action="configure-model"/);
  h.action('configure-model'); await settle(); assert.equal(opened, 1);
  h.account({ ...member, authProvider: 'legacy' });
  assert.doesNotMatch(h.html(), /data-account-action="configure-model"/);
});

test('account storage offers explicit legacy import without local workspace switches or approval steps', async t => {
  let local = 0, cloud = 0, imported = 0;
  const h = harness(t, { ...visitor, role: 'member', allowed: true, authProvider: 'local' }, {
    onUseLocal() { local++; }, onUseCloud() { cloud++; }, onImportLocal() { imported++; },
  });
  h.mode('cloud'); h.show();
  assert.match(h.html(), /作品保存在当前账号/); assert.match(h.html(), /导入本浏览器旧作品/);
  assert.match(h.html(), /不会自动导入/); assert.doesNotMatch(h.html(), /data-account-action="(?:local|cloud)"|提交申请|等待管理员批准/);
  h.action('local'); h.action('cloud'); await settle(); assert.equal(local, 0); assert.equal(cloud, 0);
  h.action('import'); await settle(); assert.equal(imported, 1);
});
