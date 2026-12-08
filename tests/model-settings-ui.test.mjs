import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { modelSettingsPayload } from '../dist/model-settings-ui.js';

const member = { authenticated: true, allowed: true, role: 'member', authProvider: 'local', subject: 'fixture-model-owner' };
const unconfigured = () => ({ configured: false, source: 'none', revision: 0, personal: { baseUrl: '', model: '', enabled: false, hasApiKey: false }, default: { configured: false, model: '' } });
const configured = (revision = 1) => ({ configured: true, source: 'personal', revision, personal: { baseUrl: 'https://model.example.test/v1', model: 'fixture-model', enabled: true, hasApiKey: true }, default: { configured: false, model: '' } });
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); await new Promise(resolve => setImmediate(resolve)); };

test('configuration writes omit blank stored keys and require a new key for another endpoint', () => {
  const draft = { mode: 'personal', baseUrl: 'https://model.example.test/v1/', model: 'another-model', apiKey: '' };
  assert.deepEqual(modelSettingsPayload(draft, configured()), { mode: 'personal', expectedRevision: 1, baseUrl: draft.baseUrl, model: 'another-model' });
  assert.throws(() => modelSettingsPayload({ ...draft, baseUrl: 'https://other.example.test/v1' }, configured()), /接口地址已变化/);
  assert.throws(() => modelSettingsPayload(draft, unconfigured()), /API Key/);
  assert.throws(() => modelSettingsPayload({ ...draft, mode: 'default' }, unconfigured()), /尚未配置默认模型/);
  assert.throws(() => modelSettingsPayload({ ...draft, baseUrl: 'https://user:pass@example.test/v1' }, configured()), /不含账号/);
});

const source = fs.readFileSync(new URL('../dist/model-settings-ui.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '')
  .replace('return { show, reset };', 'return { show, reset, read: () => ({draft,saved,busy,conflict,denied,notice,error}) };');

function harness() {
  let account = member, panel = null, now = 1000, timerId = 0, notifyReplacement;
  const requests = [], responses = [], handlers = new Map(), modalHandlers = new Map(), timers = new Map();
  const classes = new Set(), classList = { add(...values) { values.forEach(value => classes.add(value)); }, remove(...values) { values.forEach(value => classes.delete(value)); } };
  const modal = { open: false, classList, addEventListener(type, callback) { modalHandlers.set(type, callback); }, close() { this.open = false; modalHandlers.get('close')?.(); } };
  const content = { querySelector: () => panel, addEventListener(type, callback) { handlers.set(type, callback); } };
  function makePanel() {
    const elements = new Map();
    return { innerHTML: '', setAttribute() {}, querySelector(selector) {
      const action = selector.match(/data-model-action="([^"]+)"/)?.[1];
      if (action && !this.innerHTML.includes(`data-model-action="${action}"`)) return null;
      if (!elements.has(selector)) elements.set(selector, { disabled: false, hidden: false, textContent: '', dataset: { modelAction: action } });
      return elements.get(selector);
    }, querySelectorAll(selector) { return selector.startsWith('[data-model-action=') ? selector.split(', ').map(item => this.querySelector(item)).filter(Boolean) : []; } };
  }
  const storage = { getItem() { assert.fail('Model settings must not read browser storage'); }, setItem() { assert.fail('Model settings must not persist browser storage'); } };
  const context = vm.createContext({
    document: { querySelector: selector => selector === '#modal' ? modal : content }, URL, AbortController,
    MutationObserver: class { constructor(callback) { notifyReplacement = callback; } observe() {} }, localStorage: storage, sessionStorage: storage,
    Date: class extends Date { static now() { return now; } },
    setTimeout(callback, milliseconds) { const id = ++timerId; timers.set(id, { callback, at: now + milliseconds }); return id; }, clearTimeout(id) { timers.delete(id); },
    async fetch(url, options) { requests.push({ url, ...options, payload: options.body ? JSON.parse(options.body) : null }); assert.ok(responses.length, `Unexpected request: ${url}`); return await responses.shift()(options); },
  });
  vm.runInContext(source, context);
  const api = context.installModelSettingsUI({ getAccount: () => account, showModal() { panel = makePanel(); modal.open = true; }, closeModal: () => modal.close(), modalHeader: () => '', toast() {} });
  const enqueue = response => responses.push(typeof response === 'function' ? response : () => response);
  async function show(dto = unconfigured(), options = {}) { enqueue(json(dto)); api.show(options); await settle(); }
  function input(name, value) { handlers.get('input')({ target: { name, value } }); }
  function click(action) { const control = panel.querySelector(`[data-model-action="${action}"]`) || { dataset: { modelAction: action }, disabled: false }; handlers.get('click')({ target: { closest: () => control }, stopPropagation() {} }); }
  return { api, requests, enqueue, show, input, click, html: () => panel.innerHTML, account: value => { account = value; }, modal, classes,
    replace() { const oldPanel = panel; panel = makePanel(); panel.innerHTML = 'ordinary-dialog-content'; notifyReplacement(); return oldPanel; },
    fields() { input('baseUrl', 'https://model.example.test/v1'); input('model', 'fixture-model'); input('apiKey', 'fixture-only-secret'); },
    advance(milliseconds) { now += milliseconds; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); } },
    changeMode(value) { handlers.get('change')({ target: { name: 'mode', value } }); },
    element: action => panel.querySelector(`[data-model-action="${action}"]`),
  };
}

test('fresh setup explains configuration and connection testing is separate from saving', async () => {
  const h = harness(); let returned = 0;
  await h.show(unconfigured(), { onBack: () => returned++ });
  assert.match(h.html(), /连接你的第一个模型/); assert.match(h.html(), /此实例没有默认模型/);
  assert.match(h.html(), /type="password"/); assert.doesNotMatch(h.html(), /value="default"/);
  h.fields(); h.enqueue(json({ ok: true, model: 'fixture-model' })); h.click('test'); await settle();
  assert.equal(h.requests.at(-1).url, '/api/model-settings/test'); assert.equal(h.requests.at(-1).method, 'POST');
  assert.match(h.html(), /尚未保存/); assert.equal(returned, 0);
  assert.equal(h.api.read().draft.apiKey, 'fixture-only-secret'); assert.equal(h.api.read().saved.configured, false);
  h.enqueue(json(configured())); h.click('save'); await settle();
  assert.equal(h.requests.at(-1).method, 'PUT'); assert.equal(returned, 1);
  assert.equal(h.api.read().draft.apiKey, ''); assert.equal(h.html(), '');
  assert.ok(h.requests.every(item => item.headers['X-Flowline-Workspace-Owner'] === member.subject));
  assert.ok(h.requests.every(item => item.credentials === 'same-origin' && item.mode === 'same-origin' && item.redirect === 'error'));
  assert.ok(h.requests.every(item => !item.url.includes('fixture-only-secret')));
});

test('stored keys never return to the form and a failed test retains editable inputs', async () => {
  const h = harness(); await h.show({ ...configured(), apiKey: 'must-never-render', personal: { ...configured().personal, apiKey: 'also-never-render' } });
  assert.doesNotMatch(h.html(), /must-never-render|also-never-render/);
  assert.equal(h.api.read().draft.apiKey, ''); assert.equal('apiKey' in h.api.read().saved.personal, false);
  h.input('model', 'new-model'); h.enqueue(json({ error: { code: 'model_auth_failed', message: '认证失败，请检查配置' } }, 400)); h.click('test'); await settle();
  assert.equal('apiKey' in h.requests.at(-1).payload, false);
  assert.equal(h.api.read().draft.model, 'new-model'); assert.equal(h.element('test').disabled, false);
  assert.match(h.html(), /认证失败/);
});

test('conflicting saves preserve the draft until an explicit refresh and never retry automatically', async () => {
  const h = harness(); await h.show(configured()); h.input('model', 'my-unsaved-model'); h.input('apiKey', 'my-new-key');
  h.enqueue(json({ error: { code: 'model_settings_conflict', message: '另一窗口已修改' } }, 409)); h.click('save'); await settle();
  assert.equal(h.api.read().conflict, true); assert.equal(h.api.read().draft.apiKey, 'my-new-key');
  const count = h.requests.length; h.click('save'); await settle(); assert.equal(h.requests.length, count);
  h.enqueue(json(configured(2))); h.click('reload'); await settle();
  assert.equal(h.api.read().draft.model, 'my-unsaved-model'); assert.equal(h.api.read().saved.revision, 2);
  h.enqueue(json(configured(3))); h.click('save'); await settle();
  assert.equal(h.requests.at(-1).payload.expectedRevision, 2); assert.equal(h.api.read().draft.apiKey, '');
});

test('uncertain saves require reconciliation while transient connection tests permit retry', async () => {
  const h = harness(); await h.show(unconfigured()); h.fields();
  h.enqueue(() => { throw new TypeError('Failed to fetch'); }); h.click('test'); await settle();
  assert.equal(h.api.read().conflict, false); assert.equal(h.api.read().draft.apiKey, 'fixture-only-secret');
  h.enqueue(() => { throw new TypeError('Failed to fetch'); }); h.click('save'); await settle();
  assert.equal(h.api.read().conflict, true); assert.match(h.html(), /保存结果尚未确认/);
});

test('test quota cooldown preserves input without automatically resubmitting', async () => {
  const h = harness(); await h.show(unconfigured()); h.fields();
  h.enqueue(json({ error: { code: 'rate_limited', message: '请求过于频繁' } }, 429, { 'Retry-After': '2' })); h.click('test'); await settle();
  assert.equal(h.element('test').disabled, true); assert.match(h.element('test').textContent, /2 秒/);
  assert.equal(h.api.read().draft.apiKey, 'fixture-only-secret'); const count = h.requests.length;
  h.advance(2000); assert.equal(h.requests.length, count); assert.equal(h.element('test').disabled, false);
});

test('leaving or changing identity clears secret drafts and ignores late responses', async () => {
  const h = harness(); await h.show(unconfigured()); h.fields();
  let resolve; h.enqueue(() => new Promise(done => { resolve = done; })); h.click('test');
  const request = h.requests.at(-1); h.account({ ...member, subject: 'other-account' }); h.api.reset();
  assert.equal(request.signal.aborted, true); assert.equal(h.api.read().draft.apiKey, ''); assert.doesNotMatch(h.html(), /fixture-only-secret/);
  resolve(json({ ok: true, model: 'fixture-model' })); await settle();
  assert.doesNotMatch(h.html(), /连接测试通过|fixture-only-secret/);
  await h.show(unconfigured()); h.fields(); h.modal.close();
  assert.equal(h.api.read().draft.apiKey, ''); assert.doesNotMatch(h.html(), /fixture-only-secret/);
});

test('server-side account changes clear drafts and block further mutation', async () => {
  const h = harness(); await h.show(unconfigured()); h.fields();
  h.enqueue(json({ error: { code: 'account_changed', message: 'Account changed' } }, 409)); h.click('save'); await settle();
  assert.equal(h.api.read().denied, true); assert.equal(h.api.read().draft.apiKey, ''); assert.doesNotMatch(h.html(), /fixture-only-secret/);
  const count = h.requests.length; h.click('save'); await settle(); assert.equal(h.requests.length, count);
});

test('a late quota response from a previous account cannot lock the new account settings', async () => {
  const h = harness(); await h.show(unconfigured()); h.fields();
  let resolve; h.enqueue(() => new Promise(done => { resolve = done; })); h.click('test');
  h.account({ ...member, subject: 'new-account' }); h.api.reset(); await h.show(unconfigured());
  resolve(json({ error: { code: 'rate_limited', message: 'Old request' } }, 429, { 'Retry-After': '600' })); await settle();
  assert.equal(h.element('test').disabled, false);
  assert.doesNotMatch(h.html(), /Old request/);
});

test('replacing the shared dialog clears secret state and styles without erasing its replacement', async () => {
  const h = harness(); await h.show(unconfigured()); h.fields();
  assert.ok(h.classes.has('model-settings-dialog'));
  const previousPanel = h.replace();
  assert.equal(h.api.read().draft.apiKey, ''); assert.equal(h.classes.has('model-settings-dialog'), false);
  assert.doesNotMatch(previousPanel.innerHTML, /fixture-only-secret/);
  assert.equal(h.html(), 'ordinary-dialog-content');
});

test('deletion requires explicit confirmation and default mode never includes personal credentials', async () => {
  const h = harness(), dto = { ...configured(), default: { configured: true, model: 'instance-default' } };
  await h.show(dto); h.input('apiKey', 'never-sent-in-default-mode'); h.changeMode('default');
  h.enqueue(json({ ...dto, source: 'default', revision: 2 })); h.click('save'); await settle();
  assert.deepEqual(h.requests.at(-1).payload, { expectedRevision: 1, mode: 'default' });
  const count = h.requests.length; h.click('confirm-remove'); await settle(); assert.equal(h.requests.length, count);
  h.click('remove'); assert.match(h.html(), /绘图文件不受影响/); assert.equal(h.requests.length, count);
  h.enqueue(json({ ...unconfigured(), source: 'default', configured: true, revision: 3, default: dto.default })); h.click('confirm-remove'); await settle();
  assert.equal(h.requests.at(-1).method, 'DELETE'); assert.deepEqual(h.requests.at(-1).payload, { expectedRevision: 2 });
  assert.equal(h.api.read().saved.personal.hasApiKey, false);
});
