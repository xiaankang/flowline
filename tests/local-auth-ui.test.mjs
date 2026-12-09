import test from 'node:test';
import assert from 'node:assert/strict';
import { installAuthPage, safeReturnTo } from '../dist/auth.js';

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
const readyStatus = { provider: 'local', setupRequired: false, registrationOpen: true, authenticated: false };

function harness(search = '', responses = [json(readyStatus)]) {
  const elements = new Map(), containers = new Map(), requests = [], destinations = [], replacements = [], history = [];
  const timers = new Map(); let now = 0, timerId = 0;
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      id, value: '', textContent: '', hidden: ['auth-toast', 'auth-back'].includes(id), disabled: false, readOnly: false,
      attributes: new Map(), handlers: new Map(), reportValidity: () => true,
      addEventListener(name, callback) { this.handlers.set(name, callback); },
      setAttribute(name, value) { this.attributes.set(name, value); },
      focus() { this.focused = true; },
    });
    return elements.get(id);
  }
  const document = {
    title: '', getElementById: element,
    querySelector(selector) { if (!containers.has(selector)) containers.set(selector, { hidden: false }); return containers.get(selector); },
  };
  const window = { location: { search, origin: 'http://localhost:4173', assign: value => destinations.push(value), replace: value => replacements.push(value) }, history: { replaceState: (_state, _title, url) => history.push(url) }, setTimeout: (callback, delay) => { const id = ++timerId; timers.set(id, { callback, at: now + delay }); return id; } };
  const fetch = async (path, options) => {
    requests.push({ path, ...options, payload: options.body === undefined ? undefined : JSON.parse(options.body) });
    assert.ok(responses.length, `Unexpected request ${path}`);
    const next = responses.shift(); return typeof next === 'function' ? await next() : next;
  };
  const page = installAuthPage({ document, window, fetch });
  return {
    ...page, requests, destinations, replacements, history, document, el: element, enqueue: response => responses.push(response),
    set(values) { for (const [key, value] of Object.entries(values)) element(`auth-${key}`).value = value; },
    submit: () => element('auth-form').handlers.get('submit')({ preventDefault() {} }),
    click: id => element(id).handlers.get('click')({ currentTarget: element(id) }),
    advance(ms) { now += ms; for (const [id, timer] of timers) if (timer.at <= now) { timers.delete(id); timer.callback(); } },
  };
}

test('auth return path preserves shared links and rejects external, executable, API and auth loops', () => {
  assert.equal(safeReturnTo('/?collab=abc#node', 'http://localhost:4173'), '/?collab=abc#node');
  for (const value of [null, '', 'https://evil.example/', '//evil.example', '/\\evil.example', '/\nevil', 'javascript:alert(1)', '/auth?mode=logout', '/login', '/logout', '/api/workspace']) {
    assert.equal(safeReturnTo(value, 'http://localhost:4173'), '/', String(value));
  }
});

test('setup takes precedence, requires all fields and does not submit on page load', async () => {
  const h = harness('?mode=register', [json({ ...readyStatus, setupRequired: true, registrationOpen: false })]);
  await h.ready;
  assert.equal(h.el('auth-title').textContent, '创建管理员账号');
  assert.equal(h.el('auth-token').required, true); assert.equal(h.el('setup-help').hidden, false);
  assert.equal(h.el('auth-switch').hidden, true); assert.equal(h.requests.length, 1);
  h.set({ token: ' fixture-token ', name: ' 作者 ', email: ' author@example.test ', password: 'fixture password 123', confirmPassword: 'fixture password 123' });
  h.enqueue(json({ ok: true, account: { authenticated: true, role: 'owner' } })); await h.submit();
  assert.equal(h.requests[1].path, '/api/auth/setup');
  assert.deepEqual(h.requests[1].payload, { token: 'fixture-token', name: '作者', email: 'author@example.test', password: 'fixture password 123' });
  assert.deepEqual(h.destinations, ['/']);
});

test('registration confirms passwords locally and enters the requested work immediately after server confirmation', async () => {
  const h = harness('?mode=register&return_to=%2F%3Fcollab%3Dtest'); await h.ready;
  h.set({ name: '好友', email: 'friend@example.test', password: 'fixture password 123', confirmPassword: 'different password' });
  await h.submit(); assert.equal(h.requests.length, 1); assert.match(h.el('auth-error').textContent, /不一致/);
  h.set({ confirmPassword: 'fixture password 123' }); h.enqueue(json({ ok: true, account: { authenticated: true, role: 'member' } })); await h.submit();
  assert.equal(h.requests[1].path, '/api/auth/register'); assert.equal(h.requests[1].credentials, 'same-origin');
  assert.equal(h.requests[1].redirect, 'error'); assert.equal(h.requests[1].mode, 'same-origin');
  assert.equal(h.el('auth-actions').hidden, true); assert.deepEqual(h.destinations, ['/?collab=test']);
  assert.doesNotMatch(h.el('auth-title').textContent, /等待|批准/);
});

test('registration without a return path enters the workbench, and rejected registration keeps the form', async () => {
  const h = harness('?mode=register'); await h.ready;
  h.set({ name: '好友', email: 'friend@example.test', password: 'fixture password 123', confirmPassword: 'fixture password 123' });
  h.enqueue(json({ error: { message: '此邮箱已注册' } }, 409)); await h.submit();
  assert.deepEqual(h.destinations, []); assert.equal(h.el('auth-email').value, 'friend@example.test');
  assert.equal(h.el('auth-form').hidden, false); assert.equal(h.el('auth-back').hidden, true);
  h.enqueue(json({ ok: true })); await h.submit(); assert.deepEqual(h.destinations, ['/']);
});

test('failed login retains form values and retries without stale errors, then navigates to the shared file', async () => {
  const h = harness('?return_to=%2F%3Fcollab%3Dfixture'); await h.ready;
  h.set({ email: 'author@example.test', password: 'fixture password 123' });
  h.enqueue(json({ error: { code: 'invalid_credentials', message: '邮箱或密码不正确' } }, 401)); await h.submit();
  assert.equal(h.el('auth-error').hidden, false); assert.equal(h.el('auth-password').value, 'fixture password 123');
  assert.equal(h.el('auth-email').value, 'author@example.test'); assert.equal(h.el('auth-submit').disabled, false);
  assert.equal(h.el('auth-password').readOnly, false); assert.deepEqual(h.destinations, []);
  h.enqueue(json({ ok: true })); await h.submit(); assert.deepEqual(h.destinations, ['/?collab=fixture']);
  assert.equal(h.el('auth-error').hidden, true);
});

test('duplicate submissions are suppressed while a login is pending', async () => {
  const h = harness(); await h.ready;
  let resolve;
  h.enqueue(() => new Promise(done => { resolve = done; })); h.set({ email: 'author@example.test', password: 'fixture password' });
  const pending = h.submit(); await h.submit();
  assert.equal(h.requests.length, 2); assert.equal(h.el('auth-submit').disabled, true);
  resolve(json({ ok: true })); await pending; assert.deepEqual(h.destinations, ['/']);
});

test('password visibility preserves the value and accessible state, and resets when switching auth mode', async () => {
  const h = harness(); await h.ready;
  h.set({ password: 'fixture password 123' });
  const password = h.el('auth-password'), toggle = h.el('password-visibility');
  assert.equal(password.type, 'password');
  assert.equal(toggle.attributes.get('aria-label'), '显示密码');
  assert.equal(toggle.attributes.get('aria-pressed'), 'false');
  await h.click('password-visibility');
  assert.equal(password.type, 'text'); assert.equal(password.value, 'fixture password 123');
  assert.equal(toggle.attributes.get('aria-label'), '隐藏密码');
  assert.equal(toggle.attributes.get('aria-pressed'), 'true');
  await h.click('password-visibility');
  assert.equal(password.type, 'password'); assert.equal(password.value, 'fixture password 123');
  await h.click('password-visibility'); await h.click('switch-button');
  assert.equal(password.type, 'password'); assert.equal(password.value, '');
  assert.equal(toggle.attributes.get('aria-label'), '显示密码');
  assert.equal(toggle.attributes.get('aria-pressed'), 'false');
  assert.equal(h.requests.length, 1); assert.deepEqual(h.destinations, []);
});

test('logout GET only prepares confirmation; explicit submission is a same-origin POST', async () => {
  const h = harness('?mode=logout', [json({ ...readyStatus, authenticated: true }), json({ authenticated: true, name: '作者' })]); await h.ready;
  assert.equal(h.requests.length, 2); assert.ok(h.requests.every(request => request.method === 'GET'));
  assert.equal(h.el('auth-submit').textContent, '确认退出登录'); assert.match(h.el('auth-description').textContent, /作者/);
  h.enqueue(json({ ok: true })); await h.submit();
  assert.equal(h.requests[2].path, '/api/auth/logout'); assert.equal(h.requests[2].method, 'POST');
  assert.deepEqual(h.replacements, ['/auth?notice=logged-out']); assert.deepEqual(h.destinations, []);
});

test('password change sends current and new password and clears secrets only after confirmed success', async () => {
  const h = harness('?mode=password', [json({ ...readyStatus, authenticated: true }), json({ authenticated: true })]); await h.ready;
  h.set({ currentPassword: 'old fixture password', password: 'new fixture password', confirmPassword: 'new fixture password' });
  h.enqueue(json({ error: { message: '当前密码不正确' } }, 401)); await h.submit();
  assert.equal(h.el('auth-currentPassword').value, 'old fixture password');
  h.enqueue(json({ ok: true })); await h.submit();
  assert.deepEqual(h.requests.at(-1).payload, { currentPassword: 'old fixture password', newPassword: 'new fixture password' });
  assert.equal(h.requests.at(-1).path, '/api/auth/password'); assert.equal(h.el('auth-title').textContent, '密码已更新');
  assert.equal(h.el('auth-currentPassword').value, ''); assert.equal(h.el('auth-password').value, '');
});

test('expired password session shows a usable login form instead of a dead-end status page', async () => {
  const h = harness('?mode=password', [json(readyStatus), json({ authenticated: false })]); await h.ready;
  assert.equal(h.el('auth-form').hidden, false); assert.equal(h.el('auth-actions').hidden, true);
  assert.equal(h.el('auth-title').textContent, '登录你的空间'); assert.equal(h.requests.length, 2);
  assert.match(h.el('auth-notice').textContent, /请先登录/); assert.deepEqual(h.history, ['/auth']);
  h.set({ email: 'friend@example.test', password: 'fixture password' }); h.enqueue(json({ ok: true })); await h.submit();
  assert.equal(h.requests.at(-1).path, '/api/auth/login');
});

test('password session expiry or concurrent change returns to login without reusing either password', async () => {
  for (const [status, code] of [[401, 'unauthorized'], [409, 'account_changed']]) {
    const h = harness('?mode=password&return_to=%2F%3Fdoc%3Dprivate-test', [json({ ...readyStatus, authenticated: true }), json({ authenticated: true, email: 'author@example.test' })]); await h.ready;
    h.set({ currentPassword: 'old fixture password', password: 'new fixture password', confirmPassword: 'new fixture password' });
    h.enqueue(json({ error: { code, message: '请重新登录' } }, status)); await h.submit();
    assert.equal(h.el('auth-title').textContent, '登录你的空间'); assert.equal(h.el('auth-back').hidden, true);
    assert.equal(h.el('auth-email').value, 'author@example.test');
    for (const field of ['currentPassword', 'password', 'confirmPassword']) assert.equal(h.el('auth-' + field).value, '');
    assert.deepEqual(h.history, ['/auth?return_to=%2F%3Fdoc%3Dprivate-test']);
    assert.match(h.el('auth-notice').textContent, /重新登录/); assert.equal(h.el('auth-error').hidden, true);
    h.set({ password: 'reentered fixture password' }); h.enqueue(json({ ok: true })); await h.submit();
    assert.equal(h.requests.at(-1).path, '/api/auth/login'); assert.deepEqual(h.destinations, ['/?doc=private-test']);
  }
});

test('anonymous logout route returns to login without posting logout or showing a success page', async () => {
  const h = harness('?mode=logout&return_to=%2F%3Fcollab%3Dfixture', [json(readyStatus), json({ authenticated: false })]); await h.ready;
  assert.equal(h.el('auth-form').hidden, false); assert.equal(h.el('auth-submit').textContent, '登录');
  assert.ok(h.requests.every(request => request.method === 'GET'));
  assert.deepEqual(h.history, ['/auth?return_to=%2F%3Fcollab%3Dfixture']);
});

test('logout toast lasts two seconds and is consumed once without changing the login form', async () => {
  const h = harness('?notice=logged-out&return_to=%2F%3Fcollab%3Dfixture'); await h.ready;
  assert.equal(h.el('auth-form').hidden, false); assert.equal(h.el('auth-actions').hidden, true);
  assert.equal(h.el('auth-notice').hidden, true); assert.equal(h.el('auth-toast').textContent, '已退出登录');
  assert.deepEqual(h.history, ['/auth?return_to=%2F%3Fcollab%3Dfixture']);
  h.advance(1999); assert.equal(h.el('auth-toast').hidden, false);
  h.advance(1); assert.equal(h.el('auth-toast').hidden, true); assert.equal(h.el('auth-toast').textContent, '');
  h.enqueue(json(readyStatus)); await h.retry(); assert.equal(h.el('auth-toast').hidden, true); assert.equal(h.history.length, 1);
  const refreshed = harness(new URL(h.history[0], 'http://localhost:4173').search); await refreshed.ready;
  assert.equal(refreshed.el('auth-toast').hidden, true); assert.deepEqual(refreshed.history, []);
});

test('logout toast is still consumed when account status fails and retry does not show it again', async () => {
  const h = harness('?notice=logged-out', [json({ error: { message: '服务暂不可用' } }, 503)]); await h.ready;
  assert.deepEqual(h.history, ['/auth']); assert.equal(h.el('auth-toast').hidden, false);
  h.advance(2000); h.enqueue(json(readyStatus)); await h.retry();
  assert.equal(h.el('auth-toast').hidden, true); assert.equal(h.history.length, 1);
});

test('workbench return link appears only for a confirmed signed-in account and hides during rechecking', async () => {
  const anonymous = harness(); await anonymous.ready;
  assert.equal(anonymous.el('auth-back').hidden, true); assert.equal(anonymous.el('auth-actions').hidden, true);
  const signedIn = harness('', [json({ ...readyStatus, authenticated: true })]); await signedIn.ready;
  assert.equal(signedIn.el('auth-back').hidden, false);
  let resolve;
  signedIn.enqueue(() => new Promise(done => { resolve = done; })); const checking = signedIn.retry();
  assert.equal(signedIn.el('auth-back').hidden, true);
  resolve(json(readyStatus)); await checking; assert.equal(signedIn.el('auth-back').hidden, true);
});

test('status failure has a deliberate retry and text-only server errors', async () => {
  const h = harness('', [json({ error: { message: '<script>error</script>' } }, 503)]); await h.ready;
  assert.equal(h.el('auth-retry').hidden, false); assert.equal(h.el('auth-form').hidden, true);
  assert.equal(h.el('auth-error').textContent, '<script>error</script>');
  h.enqueue(json(readyStatus)); await h.click('auth-retry');
  assert.equal(h.el('auth-retry').hidden, true); assert.equal(h.el('auth-form').hidden, false);
  assert.equal(h.el('auth-error').hidden, true);
});
