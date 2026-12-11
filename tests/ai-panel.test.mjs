import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, createEdge } from '../dist/model.js';
import { graphToDiagram, diagramToGraph, mergeExpansion } from '../dist/ai-graph.js';
import { validateReview } from '../dist/ai-schema.js';
import { reconcileReviewDiagram } from '../dist/ai-review.js';
import { withRequestId } from '../dist/request-error.js';
import { createReviewSession, buildSelectedReviewPrompt, formatAiLimits, retryAfterSeconds, AI_SIGN_IN_PATH, AI_SIGN_IN_DRAFT_KEY, storeAiSignInDraft, consumeAiSignInDraft } from '../dist/ai-panel.js';

function fixture() {
  const source = createDiagram('blank');
  const first = createNode('database', 270, 160, { id: 'first', label: '用户资料', fill: '#ffeecc', stroke: '#986644', bold: true });
  const second = createNode('rect', 590, 160, { id: 'second', label: '人工确认' });
  source.nodes = [first, second]; source.edges = [createEdge(first.id, second.id, { label: '提交', sourceSide: 'right', targetSide: 'left' })];
  const review = { summary: '摘要可能包含未选择的完整建议，不应提交', issues: [
    { severity: 'warning', nodeId: first.id, message: '资料含义不明确', suggestion: '改为客户资料' },
    { severity: 'info', nodeId: second.id, message: '未勾选的问题', suggestion: '未勾选的建议内容' },
  ] };
  const graph = diagramToGraph(source); graph.nodes[0].label = '客户资料';
  return { source, review, graph };
}
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const ready = () => json({ configured: true, model: 'glm-5.3', limits: { requestsPerMinute: 6, requestsPerDay: 40, globalRequestsPerDay: 300, concurrentRequests: 1, scope: 'durable' } });
const settle = () => new Promise(resolve => setImmediate(resolve));

test('review starts unselected; only selected issues enter the model prompt', () => {
  const { source, review } = fixture(), session = createReviewSession(source, review);
  assert.equal(session.selected.size, 0);
  assert.throws(() => session.prompt(), /至少勾选/);
  session.select([0]); const text = session.prompt();
  assert.match(text, /改为客户资料/); assert.match(text, /节点 ID/);
  assert.ok(!text.includes(review.summary)); assert.ok(!text.includes(review.issues[1].message)); assert.ok(!text.includes(review.issues[1].suggestion));
  session.select([0, 1]); assert.equal(session.selected.size, 2);
  session.select([]); assert.equal(session.proposal, null); assert.throws(() => session.prompt(), /至少勾选/);
});

test('review snapshot stays fixed, preserved styling is previewed, and selection invalidates late results', () => {
  const { source, review, graph } = fixture(), original = structuredClone(source), session = createReviewSession(source, review);
  source.nodes[0].x += 300; review.issues[0].suggestion = '外部改变';
  assert.deepEqual(session.source, original); assert.equal(session.matches(source), false);
  assert.throws(() => { session.source.nodes[0].x = 0; }, TypeError);
  session.select([0]); const revision = session.revision;
  assert.equal(session.accept(graph, revision), true);
  const node = session.proposal.diagram.nodes[0];
  assert.equal(node.label, '客户资料'); assert.equal(node.x, original.nodes[0].x); assert.equal(node.fill, original.nodes[0].fill); assert.equal(node.shape, 'database');
  assert.equal(session.proposal.diff.counts.changedNodes, 1);
  session.select([1]); assert.equal(session.proposal, null);
  assert.equal(session.accept(graph, revision), false);
});

test('oversized selected instructions fail without silently omitting selected advice', () => {
  const review = { issues: Array.from({ length: 12 }, () => ({ nodeId: null, message: '文'.repeat(500), suggestion: '字'.repeat(500) })) };
  assert.throws(() => buildSelectedReviewPrompt(review, new Set(review.issues.map((_, index) => index))), /减少勾选数量/);
});

test('sign-in and quota helpers use the local account route and bounded retry delays', () => {
  assert.equal(AI_SIGN_IN_PATH, '/auth');
  assert.equal(formatAiLimits({ requestsPerMinute: 6, requestsPerDay: 40, globalRequestsPerDay: 300, concurrentRequests: 1, scope: 'durable' }), '使用额度：每人每分钟 6 次，每人每天 40 次，全站每天 300 次，同时处理 1 个任务。');
  assert.equal(retryAfterSeconds('12'), 12); assert.equal(retryAfterSeconds('invalid'), 30);
  assert.equal(retryAfterSeconds('99999999'), 86400);
  assert.equal(retryAfterSeconds('Thu, 01 Jan 1970 00:01:00 GMT', 30000), 30);
});

// Execute the complete panel with real graph/schema code. Browser surfaces are
// replaced by simple elements, while requests, event handlers and epochs run.
const panelSource = fs.readFileSync(new URL('../dist/ai-panel.js', import.meta.url), 'utf8')
  .replace(/^import .*;\n/gm, '').replace(/^export /gm, '')
  .replace('return { show, cancel, reset, getDraftBackup };', 'return { show, cancel, reset, getDraftBackup, run, read: () => ({ reviewSession, reviewView, loading, service, error, notice, applying }) };');
function panelHarness(hooks = {}) {
  const { source, review, graph } = fixture();
  const handlers = new Map(), requests = [], responses = [], applied = [], created = [], previews = [];
  const classList = { add() {}, remove() {} };
  let panel, now = 100000, timerId = 0, applyResult = () => true;
  const timers = new Map();
  function element() { return { dataset: {}, hidden: false, disabled: false, textContent: '', innerHTML: '', isConnected: true, classList, focus() {}, querySelector() { return this.span ||= element(); } }; }
  const content = { innerHTML: '', addEventListener(type, callback) { handlers.set(type, callback); }, querySelector: () => panel };
  const modalHandlers = new Map();
  const modal = { open: false, classList, addEventListener(type, callback) { modalHandlers.set(type, callback); }, close() { this.open = false; modalHandlers.get('close')?.(); } };
  const browserDocument = { querySelector: selector => selector === '#modal' ? modal : content };
  const context = vm.createContext({
    document: browserDocument, graphToDiagram, diagramToGraph, mergeExpansion, validateReview, reconcileReviewDiagram, withRequestId,
    AbortController, ResizeObserver: class { observe() {} disconnect() {} }, MutationObserver: class { observe() {} },
    requestAnimationFrame() {}, Date: class extends Date { static now() { return now; } },
    setTimeout(callback, milliseconds) { const id = ++timerId; timers.set(id, { callback, at: now + milliseconds }); return id; }, clearTimeout(id) { timers.delete(id); },
    async fetch(url, options = {}) { requests.push({ url, ...options, payload: options.body ? JSON.parse(options.body) : null }); assert.ok(responses.length, 'Unexpected automatic request'); return await responses.shift()(options); },
  });
  vm.runInContext(panelSource, context);
  const options = {
    getDoc: () => source, getSelection: () => ({ nodes: ['first'], edges: [] }),
    onCreate: item => { created.push(item); return true; }, onApply: (item, snapshot) => { applied.push({ item, snapshot }); return applyResult(item, snapshot); },
    showModal(html) { const elements = new Map(); panel = { innerHTML: html, querySelector(selector) { if (!elements.has(selector)) elements.set(selector, element()); return elements.get(selector); }, querySelectorAll(selector) { return selector === '[data-ai-retry]' ? [this.querySelector(selector)] : []; } }; content.innerHTML = html; modal.open = true; },
    modalHeader: () => '', preview: diagram => { previews.push(structuredClone(diagram)); return '<svg></svg>'; }, icon: () => '', toast() {}, ...hooks,
  };
  const api = context.installAiPanel(options);
  const enqueue = response => responses.push(typeof response === 'function' ? response : () => response);
  async function show(mode = 'review', status = ready(), resume = null) { enqueue(status); api.show(mode, resume); await settle(); }
  async function check() { enqueue(json({ operation: 'review', review, model: 'glm-5.3' })); await api.run(); }
  function choose(index, checked = true) { handlers.get('change')({ target: { dataset: { aiReviewChoice: String(index) }, checked } }); }
  function click(key, value = '') { const button = { dataset: { [key]: value }, disabled: false, isConnected: true }; return handlers.get('click')({ target: { closest: () => button }, stopPropagation() {} }); }
  const html = () => panel.querySelector('[data-ai-result]').innerHTML;
  function advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); } }
  return { api, source, review, graph, requests, applied, created, previews, options, show, check, choose, click, enqueue, html, advance, panelMarkup: () => panel.innerHTML, input: value => handlers.get('input')({target: {id: 'ai-prompt', value}}), kind: value => handlers.get('change')({target: {dataset: {}, name: 'ai-kind', value}}), setApplyResult: callback => { applyResult = callback; }, element: selector => panel.querySelector(selector), content, modal };
}

// Wire the real account-refresh and workspace-replacement callbacks to the real
// AI panel; a transport failure can happen after the host has started a reset.
function wireAccountRefresh(h, initialAccount) {
  const source = fs.readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
  const context = vm.createContext({
    account: initialAccount, workspaceMode: 'local', workspaceLocked: false, identityTask: null, identityOptions: null,
    aiUI: h.api, activeRoom: null, roomOpening: null, expiredAccountRecovery: null, lostRoomRecovery: null, cloudLocalError: null,
    advancedUI: null, modelSettingsUI: null, workspaceLibraryUI: null, collabLibraryUI: null, outlineUI: null, navigationUI: null, templateUI: null,
    homeVisible: false, dashboardReady: true, location: {pathname:'/',search:'',hash:''}, signInDestination:()=>'/auth', documents: [h.source], doc: h.source, currentId: h.source.id, clipboard: null, histories: new Map(), fileFilters: {}, cloudTemplates: [],
    clone: value => structuredClone(value), createDiagram,
    clearedClipboardSubjects: [], graphClipboard: { clear(subject) { context.clearedClipboardSubjects.push(subject); } },
    cloud: { reset() {}, getSnapshot: () => null, load: async () => ({ workspace: { documents: [h.source], currentId: h.source.id, templates: [] } }) },
    collab: { resume() {} }, accountUI: { update() {} },
    enhancedUI: { finishEdit() {}, closeMenus() {} }, canvas: { cancelAction() {}, setFormatPainter() {}, setDocument() {}, setSelection() {} },
    document: { createElement: () => ({}) },
    $: selector => selector === '#modal' ? h.modal : selector === '#modal-content' ? { replaceChildren() { h.content.innerHTML = ''; } } : selector === '#workspace-lock' ? { append() {} } : { innerHTML: '' },
    resetRoom() {}, resetDashboard() {}, history() {}, setLibrary() {}, updateChrome() {}, renderInspector() {}, renderCloudSaveStatus() {}, updateRecoveryEntry() {},
    fetchAccount: async () => ({ ...initialAccount, allowed: true, role: 'member' }),
  });
  context.setWorkspaceLock = value => { context.workspaceLocked = value; };
  for (const [from, to] of [['function replaceWorkspace(', 'function readLocalWorkspace('], ['async function refreshAccount(', "window.addEventListener('beforeunload'"]]) {
    const start = source.indexOf(from), end = source.indexOf(to, start);
    assert.ok(start >= 0 && end > start, `Missing application boundary: ${from}`);
    vm.runInContext(source.slice(start, end), context);
  }
  return context;
}

test('anonymous status offers a normal top-level sign-in link without generating requests', async () => {
  const h = panelHarness(); await h.show('generate', json({ error: { code: 'unauthorized', message: '请登录' } }, 401));
  assert.equal(h.api.read().service.state, 'unauthorized');
  assert.equal(h.element('[data-ai-auth]').hidden, false);
  assert.match(h.content.innerHTML, /href="\/auth" target="_top"/);
  assert.equal(h.element('[data-ai-submit]').disabled, true); assert.equal(h.requests.length, 1);
});

test('panel submits selected advice only, shows a real diff and applies once with the original snapshot', async () => {
  const h = panelHarness(), before = structuredClone(h.source); await h.show(); await h.check();
  assert.equal(h.api.read().reviewSession.selected.size, 0);
  assert.equal(h.element('[data-ai-review-preview]').disabled, true);
  h.choose(0); h.enqueue(json({ operation: 'rewrite', graph: h.graph, model: 'glm-5.3' })); await h.api.run(true);
  const request = h.requests.at(-1).payload;
  assert.equal(request.operation, 'rewrite'); assert.match(request.text, /改为客户资料/); assert.ok(!request.text.includes('未勾选')); assert.ok(!request.text.includes(h.review.summary));
  assert.deepEqual(request.graph, diagramToGraph(before));
  assert.match(h.html(), /图形：新增 0 · 删除 0 · 修改 1/); assert.match(h.html(), /<del>用户资料<\/del><ins>客户资料<\/ins>/);
  await h.click('aiCompare', 'before'); assert.deepEqual(h.previews.at(-1), before);
  await h.click('aiCompare', 'after'); assert.equal(h.previews.at(-1).nodes[0].label, '客户资料');
  let resolveApply; h.setApplyResult(() => new Promise(resolve => { resolveApply = resolve; }));
  const pending = h.click('aiApply'); await h.click('aiApply');
  assert.equal(h.applied.length, 1); assert.deepEqual(structuredClone(h.applied[0].snapshot), before);
  resolveApply(true); await pending;
  assert.equal(h.applied[0].item.nodes[0].x, before.nodes[0].x); assert.deepEqual(h.source, before);
});

test('returning to suggestions keeps checks; changing them invalidates the old preview', async () => {
  const h = panelHarness(); await h.show(); await h.check(); h.choose(0);
  h.enqueue(json({ operation: 'rewrite', graph: h.graph })); await h.api.run(true);
  await h.click('aiReviewBack'); assert.ok(h.api.read().reviewSession.selected.has(0));
  h.choose(1); assert.equal(h.api.read().reviewSession.proposal, null);
  await h.click('aiApply'); assert.equal(h.applied.length, 0);
  await h.click('aiReviewClear'); assert.equal(h.api.read().reviewSession.selected.size, 0);
  await h.click('aiReviewAll'); assert.equal(h.api.read().reviewSession.selected.size, 2);
});

test('cancelled and late requests cannot replace suggestions or clear their selection', async () => {
  const h = panelHarness(); await h.show(); await h.check(); h.choose(0);
  let resolve; h.enqueue(() => new Promise(done => { resolve = done; }));
  const pending = h.api.run(true); assert.equal(h.api.read().loading, true);
  await h.click('aiStop'); assert.ok(h.requests.at(-1).signal.aborted);
  resolve(json({ operation: 'rewrite', graph: h.graph })); await pending;
  assert.equal(h.api.read().loading, false); assert.ok(h.api.read().reviewSession.selected.has(0)); assert.equal(h.api.read().reviewSession.proposal, null);
  assert.match(h.html(), /已保留建议和勾选/);
});

test('selection changes cancel in-flight previews and reject the previous selection result', async () => {
  const h = panelHarness(); await h.show(); await h.check(); h.choose(0);
  let resolve; h.enqueue(() => new Promise(done => { resolve = done; })); const pending = h.api.run(true);
  h.choose(1); resolve(json({ operation: 'rewrite', graph: h.graph })); await pending;
  assert.ok(h.requests.at(-1).signal.aborted); assert.equal(h.api.read().reviewSession.selected.size, 2); assert.equal(h.api.read().reviewSession.proposal, null);
});

test('429 retains selection, counts down without automatic resend, and allows explicit retry', async () => {
  const h = panelHarness(); await h.show(); await h.check(); h.choose(0);
  h.enqueue(json({ error: { code: 'rate_limited', message: '请求过于频繁' } }, 429, { 'Retry-After': '2' })); await h.api.run(true);
  assert.ok(h.api.read().reviewSession.selected.has(0)); assert.equal(h.element('[data-ai-review-preview]').disabled, true);
  assert.match(h.element('[data-ai-cooldown]').textContent, /2 秒/); const calls = h.requests.length;
  h.advance(2000); assert.equal(h.requests.length, calls); assert.equal(h.element('[data-ai-review-preview]').disabled, false);
  h.enqueue(json({ operation: 'rewrite', graph: h.graph })); await h.api.run(true); assert.ok(h.api.read().reviewSession.proposal);
});

test('failed output keeps suggestions; stale original cannot be applied and unsafe text is escaped', async () => {
  const h = panelHarness(); h.review.issues[0].message = '<img src=x onerror="bad()">'; await h.show(); await h.check(); h.choose(0);
  assert.ok(!h.html().includes('<img')); assert.match(h.html(), /&lt;img/);
  const requestId = '0123456789abcdef'.repeat(2);
  h.enqueue(json({ error: { message: '服务暂不可用', requestId } }, 503)); await h.api.run(true);
  assert.ok(h.api.read().reviewSession.selected.has(0)); assert.match(h.html(), /服务暂不可用/);
  assert.ok(h.html().includes(`请求编号：${requestId}`));
  h.enqueue(json({ error: { message: '服务暂不可用', requestId: '<img src=x onerror=bad()>' } }, 503)); await h.api.run(true);
  assert.ok(!h.html().includes('请求编号：'));
  h.enqueue(json({ operation: 'rewrite', graph: h.graph })); await h.api.run(true);
  h.source.nodes[0].label = '后续编辑'; await h.click('aiApply');
  assert.equal(h.applied.length, 0); assert.match(h.html(), /原图已发生变化/);
  await h.click('aiCreate'); assert.equal(h.created.length, 1); assert.equal(h.source.nodes[0].label, '后续编辑');
});


test('an asynchronous collaboration conflict keeps the AI preview and permits saving it as a new file',async()=>{
  const h=panelHarness();await h.show();await h.check();h.choose(0);
  h.enqueue(json({operation:'rewrite',graph:h.graph}));await h.api.run(true);
  h.setApplyResult(async()=>{throw new Error('原图已被其他成员更新，AI 修改未应用');});
  await h.click('aiApply');
  assert.match(h.element('[data-ai-apply-error]').textContent,/原图已被其他成员更新/);
  assert.equal(h.element('[data-ai-apply-error]').hidden,false);
  assert.ok(h.api.read().reviewSession.proposal);assert.equal(h.api.read().reviewView,'preview');
  await h.click('aiCreate');assert.equal(h.created.length,1);
});


const localMember = { authenticated: true, allowed: true, role: 'member', authProvider: 'local', subject: 'fixture-member' };
test('fresh installs offer model configuration and return with prompt and mind map type intact', async () => {
  let back;
  const h = panelHarness({ getAccount: () => localMember, onConfigureModel: options => { back = options.onBack; } });
  await h.show('generate', json({ configured: false, settingsAvailable: true, configurationSource: 'none' }));
  assert.equal(h.api.read().service.state, 'unconfigured');
  assert.equal(h.element('[data-ai-unconfigured]').hidden, false);
  assert.equal(h.element('[data-ai-submit]').disabled, true);
  assert.match(h.content.innerHTML, /配置我的模型/);
  assert.doesNotMatch(h.content.innerHTML, /联系维护者|公司提供的模型/);
  h.input('第一卷\n  进入秘境\n  意外重逢'); h.kind('mind');
  await h.click('aiConfigure'); assert.equal(typeof back, 'function');
  assert.equal(h.requests.length, 1);
  h.enqueue(ready()); back(); await settle();
  assert.match(h.content.innerHTML, /第一卷\n  进入秘境/);
  assert.match(h.content.innerHTML, /name="ai-kind" value="mind" checked/);
  assert.equal(h.element('[data-ai-configure-entry]').hidden, false);
  h.enqueue(json({ operation: 'generate', graph: { ...h.graph, kind: 'mind' } })); await h.api.run();
  assert.equal(h.requests.at(-1).payload.kind, 'mind');
  assert.match(h.requests.at(-1).payload.text, /第一卷/);
  assert.ok(h.requests.every(item => item.headers['X-Flowline-Workspace-Owner'] === localMember.subject));
  assert.ok(h.requests.every(item => item.credentials === 'same-origin' && item.redirect === 'error'));
});

test('opening configuration cancels in-flight AI and preserves review checks on return', async () => {
  let back, resolve;
  const h = panelHarness({ getAccount: () => localMember, onConfigureModel: options => { back = options.onBack; } });
  await h.show(); await h.check(); h.choose(0);
  h.enqueue(() => new Promise(done => { resolve = done; })); const pending = h.api.run(true);
  await h.click('aiConfigure'); assert.equal(h.requests.at(-1).signal.aborted, true);
  resolve(json({ operation: 'rewrite', graph: h.graph })); await pending;
  h.enqueue(ready()); back(); await settle();
  assert.ok(h.api.read().reviewSession.selected.has(0));
  assert.equal(h.api.read().reviewSession.proposal, null);
  assert.match(h.html(), /资料含义不明确/);
});

test('changing accounts invalidates model-settings return and clears the prior AI draft', async () => {
  let current = localMember, back;
  const h = panelHarness({ getAccount: () => current, onConfigureModel: options => { back = options.onBack; } });
  await h.show('generate'); h.input('only-original-account-private-prompt'); h.kind('mind');
  await h.click('aiConfigure'); const calls = h.requests.length;
  current = { ...localMember, subject: 'other-member' }; h.api.reset(); back(); await settle();
  assert.equal(h.requests.length, calls);
  assert.equal(h.panelMarkup(), '', 'reset removes old rendered prompts and previews before the next workspace finishes loading');
  await h.show('generate');
  assert.doesNotMatch(h.content.innerHTML, /only-original-account-private-prompt/);
  assert.match(h.content.innerHTML, /name="ai-kind" value="flow" checked/);
  assert.equal(h.requests.at(-1).headers['X-Flowline-Workspace-Owner'], 'other-member');
});

test('anonymous accounts never receive model configuration controls', async () => {
  let opened = 0;
  const h = panelHarness({ getAccount: () => ({ authenticated: false }), onConfigureModel: () => { opened++; } });
  await h.show('generate', json({ error: { code: 'unauthorized', message: '请登录' } }, 401));
  assert.equal(h.element('[data-ai-unconfigured]').hidden, true);
  assert.equal(h.element('[data-ai-configure-entry]').hidden, true);
  await h.click('aiConfigure'); assert.equal(opened, 0);
});

test('pending approval is actionable and never presented as a model connection problem', async () => {
  let current = { ...localMember, allowed: false, role: 'pending' }, refreshed = 0;
  const h = panelHarness({ getAccount: () => current, onAccountRefresh: async () => { refreshed++; current = localMember; }, onConfigureModel() {} });
  await h.show('generate', json({ error: { code: 'membership_required', message: '请先申请使用，等待管理员批准' } }, 403));
  assert.equal(h.api.read().service.state, 'pending');
  assert.equal(h.element('[data-ai-service]').textContent, '等待管理员批准');
  assert.match(h.element('[data-ai-access-description]').textContent, /申请已提交，无需重复申请/);
  assert.equal(h.element('[data-ai-account-status]').textContent, '查看审核结果');
  assert.equal(h.element('[data-ai-input-message]').hidden, true);
  assert.equal(h.element('[data-ai-auth]').hidden, true);
  assert.equal(h.element('[data-ai-configure-entry]').hidden, true);
  assert.equal(h.element('[data-ai-submit]').disabled, true);
  assert.doesNotMatch(h.html(), /重新连接服务|请先申请使用/);
  h.input('审核通过后继续的学习计划'); h.kind('mind'); h.enqueue(ready());
  await h.click('aiAccountStatus');
  assert.equal(refreshed, 1); assert.equal(h.api.read().service.state, 'ready');
  assert.equal(h.element('[data-ai-submit]').disabled, false);
  assert.equal(h.requests.filter(request => request.method === 'POST').length, 0);
  h.enqueue(json({ operation: 'generate', graph: { ...h.graph, kind: 'mind' } })); await h.api.run();
  assert.equal(h.requests.at(-1).payload.text, '审核通过后继续的学习计划');
  assert.equal(h.requests.at(-1).payload.kind, 'mind');
  assert.match(h.html(), /打开并编辑/);
});

test('server revocation replaces stale local access with a blocked state and no configuration action', async () => {
  let opened = 0;
  const h = panelHarness({ getAccount: () => localMember, onConfigureModel: () => { opened++; } });
  await h.show('generate', json({ error: { code: 'access_blocked', message: '当前账号的使用权限已停用' } }, 403));
  assert.equal(h.api.read().service.state, 'blocked');
  assert.match(h.element('[data-ai-access-description]').textContent, /联系站点管理员/);
  assert.equal(h.element('[data-ai-account-status]').textContent, '刷新访问状态');
  assert.equal(h.element('[data-ai-auth]').hidden, true);
  assert.equal(h.element('[data-ai-configure-entry]').hidden, true);
  assert.equal(h.element('[data-ai-submit]').disabled, true);
  await h.click('aiConfigure'); assert.equal(opened, 0);
  assert.doesNotMatch(h.html(), /重新连接服务/);
});

test('approval refresh resumes a new diagram after the host resets AI for the same account', async () => {
  let current = { ...localMember, allowed: false, role: 'pending' };
  const h = panelHarness({ getAccount: () => current, onAccountRefresh: async ({ keepAiPanel }) => {
    h.api.reset(); current = localMember;
    assert.equal(keepAiPanel(), true, 'host may preserve only the original open AI dialog during same-user approval');
    h.api.reset(); // replaceWorkspace resets AI again, but keeps this dialog's DOM shell.
  } });
  await h.show('generate', json({ error: { code: 'membership_required' } }, 403)); h.input('当前标签页的计划'); h.kind('mind');
  h.enqueue(ready()); await h.click('aiAccountStatus'); await settle();
  assert.match(h.content.innerHTML, /当前标签页的计划/);
  assert.match(h.content.innerHTML, /name="ai-kind" value="mind" checked/);
  assert.equal(h.api.read().service.state, 'ready');
  assert.equal(h.requests.length, 2); assert.ok(h.requests.every(request => request.url === '/api/ai/status'));
});

test('a late approval refresh cannot reopen a closed dialog, replace another dialog, or copy a prompt to another user', async () => {
  for (const change of ['closed', 'replaced', 'different-user']) {
    let current = { ...localMember, allowed: false, role: 'pending' }, finish;
    const h = panelHarness({ getAccount: () => current, onAccountRefresh: ({ keepAiPanel }) => new Promise(resolve => { finish = () => {
      h.api.reset(); current = change === 'different-user' ? { ...localMember, subject: 'another-member' } : localMember;
      if (change !== 'different-user') assert.equal(keepAiPanel(), false, change);
      resolve();
    }; }) });
    await h.show('generate', json({ error: { code: 'membership_required' } }, 403)); h.input('不得泄漏或抢焦点');
    const refreshing = h.click('aiAccountStatus');
    if (change === 'closed') h.modal.close();
    if (change === 'replaced') { h.content.querySelector = () => null; h.content.innerHTML = 'another-dialog'; }
    finish(); await refreshing; await settle();
    assert.equal(h.requests.length, 1, change);
    assert.equal(h.api.read().service.state, 'idle', change);
    if (change === 'replaced') assert.equal(h.content.innerHTML, 'another-dialog');
  }
});

test('an account that has never applied is offered the actual application action', async () => {
  let opened = 0;
  const h = panelHarness({ getAccount: () => ({ ...localMember, role: 'visitor', allowed: false }), onOpenAccount: () => { opened++; } });
  await h.show('generate', json({ error: { code: 'membership_required', message: '请先申请使用' } }, 403));
  assert.equal(h.api.read().service.state, 'membership_required');
  assert.equal(h.element('[data-ai-account-status]').textContent, '前往申请');
  assert.doesNotMatch(h.element('[data-ai-access-description]').textContent, /申请已提交/);
  await h.click('aiAccountStatus'); assert.equal(opened, 1); assert.equal(h.requests.length, 1);
});

test('account refresh failure preserves the prompt and does not generate or restart a model request', async () => {
  const h = panelHarness({ getAccount: () => ({ ...localMember, role: 'pending', allowed: false }), onAccountRefresh: async () => { throw new Error('offline'); } });
  await h.show('generate', json({ error: { code: 'membership_required' } }, 403)); h.input('暂存的想法');
  await h.click('aiAccountStatus');
  assert.match(h.html(), /暂时无法刷新账号状态/);
  assert.equal(h.api.read().service.state, 'pending');
  assert.equal(h.element('[data-ai-account-status]').disabled, false);
  assert.equal(h.requests.length, 1);
});

test('real host approval load failure keeps the prompt and a later retry restores the same generation task', async () => {
  let host;
  const h = panelHarness({ getAccount: () => host.account, onAccountRefresh: options => host.refreshAccount(options) });
  host = wireAccountRefresh(h, { ...localMember, role: 'pending', allowed: false });
  const load = host.cloud.load;
  host.cloud.load = async () => { throw new Error('cloud load offline'); };
  await h.show('generate', json({ error: { code: 'membership_required' } }, 403));
  h.input('审核期间保留的想法'); h.kind('mind');
  await h.click('aiAccountStatus');
  assert.equal(h.modal.open, true); assert.equal(host.workspaceLocked, true);
  assert.equal(h.api.read().service.state, 'pending');
  assert.match(h.html(), /暂时无法刷新账号状态/);
  assert.equal(h.element('[data-ai-account-status]').disabled, false);
  assert.equal(h.requests.length, 1, 'failed workspace loading must not start an AI request');
  host.cloud.load = load; h.enqueue(ready());
  await h.click('aiAccountStatus'); await settle();
  assert.equal(host.workspaceLocked, false); assert.equal(host.account.allowed, true);
  assert.equal(h.api.read().service.state, 'ready');
  assert.match(h.content.innerHTML, /审核期间保留的想法/);
  assert.match(h.content.innerHTML, /name="ai-kind" value="mind" checked/);
  assert.ok(h.requests.every(request => request.url === '/api/ai/status'));
  h.enqueue(json({ operation: 'generate', graph: { ...h.graph, kind: 'mind' } })); await h.api.run();
  assert.equal(h.requests.at(-1).payload.text, '审核期间保留的想法');
  assert.equal(h.requests.at(-1).payload.kind, 'mind');
});

test('real host account switch still clears AI input immediately even when the new workspace fails to load', async () => {
  let host;
  const h = panelHarness({ getAccount: () => host.account, onAccountRefresh: options => host.refreshAccount(options) });
  host = wireAccountRefresh(h, { ...localMember, role: 'pending', allowed: false });
  host.fetchAccount = async () => ({ ...localMember, subject: 'another-member' });
  host.cloud.load = async () => { throw new Error('new account workspace offline'); };
  await h.show('generate', json({ error: { code: 'membership_required' } }, 403)); h.input('不应交给另一个账号的想法');
  await h.click('aiAccountStatus');
  assert.equal(host.workspaceLocked, true);
  assert.deepEqual(host.clearedClipboardSubjects, [localMember.subject]);
  assert.equal(h.api.read().service.state, 'idle'); assert.equal(h.panelMarkup(), '');
  assert.equal(h.requests.length, 1);
  host.account = { ...localMember, subject: 'another-member' };
  await h.show('generate');
  assert.doesNotMatch(h.content.innerHTML, /不应交给另一个账号的想法/);
});

test('real model connection errors remain distinct from account permission states', async () => {
  const h = panelHarness({ getAccount: () => localMember });
  await h.show('generate', () => { throw new TypeError('Failed to fetch'); });
  assert.equal(h.api.read().service.state, 'error');
  assert.equal(h.element('[data-ai-access]').hidden, true);
  assert.match(h.element('[data-ai-input-message]').textContent, /检查网络/);
  assert.match(h.html(), /重新连接服务/);
});

test('sign-in hands off only the new-diagram prompt and never an existing graph or rewrite instructions', async () => {
  const handed = [];
  const h = panelHarness({ getAccount: () => ({ authenticated: false }), onSignIn: draft => handed.push(structuredClone(draft)) });
  const unauthorized = () => json({ error: { code: 'unauthorized', message: '请登录' } }, 401);
  await h.show('generate', unauthorized()); h.input('我的新想法'); h.kind('mind'); await h.click('aiSignin');
  assert.deepEqual(handed[0], { mode: 'generate', kind: 'mind', prompt: '我的新想法' });
  assert.doesNotMatch(JSON.stringify(handed), /用户资料|graph|nodes|snapshot/);
  await h.show('rewrite', unauthorized()); h.input('现有作品的私密修改要求'); await h.click('aiSignin');
  assert.equal(handed[1].mode, 'rewrite'); assert.equal(handed[1].prompt, '');
  assert.equal(h.requests.filter(request => request.method === 'POST').length, 0);
});

test('sign-in waits for the host save guard once and retains input if navigation fails', async () => {
  let calls = 0, fail;
  const h = panelHarness({ getAccount: () => ({ authenticated: false }), onSignIn: () => { calls++; return new Promise((resolve, reject) => { fail = reject; }); } });
  await h.show('generate', json({ error: { code: 'unauthorized' } }, 401)); h.input('不能丢失的输入');
  const opening = h.click('aiSignin'); await h.click('aiSignin'); assert.equal(calls, 1);
  assert.equal(h.element('[data-ai-signin]').disabled, true);
  fail(new Error('save failed')); await opening;
  assert.equal(h.element('[data-ai-signin]').disabled, false);
  assert.match(h.html(), /输入已保留/); assert.equal(h.requests.length, 1);
});

function draftStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key), values };
}

test('a sign-in handoff is one-use, expiring, size-bounded and strips all unrelated content', () => {
  const storage = draftStorage(), draft = { mode: 'generate', kind: 'mind', prompt: '新计划' };
  assert.equal(storeAiSignInDraft(storage, { ...draft, graph: { private: true }, apiKey: 'never-stored', selection: ['secret'] }, 1000), true);
  assert.doesNotMatch(storage.getItem(AI_SIGN_IN_DRAFT_KEY), /private|never-stored|selection/);
  assert.deepEqual(consumeAiSignInDraft(storage, 1001), draft);
  assert.equal(consumeAiSignInDraft(storage, 1001), null);
  assert.equal(storeAiSignInDraft(storage, draft, 1000), true);
  assert.equal(consumeAiSignInDraft(storage, 1000 + 30 * 60 * 1000 + 1), null);
  assert.equal(storage.getItem(AI_SIGN_IN_DRAFT_KEY), null);
  for (const bad of [{ ...draft, mode: 'rewrite' }, { ...draft, prompt: 'x'.repeat(6001) }, { ...draft, kind: 'unknown' }]) {
    storeAiSignInDraft(storage, draft, 1000); assert.equal(storeAiSignInDraft(storage, bad, 1000), false);
    assert.equal(consumeAiSignInDraft(storage, 1001), null);
  }
  storage.setItem(AI_SIGN_IN_DRAFT_KEY, '{invalid'); assert.equal(consumeAiSignInDraft(storage, 1001), null);
  assert.equal(storage.getItem(AI_SIGN_IN_DRAFT_KEY), null);
  storeAiSignInDraft(storage, draft, 2000); assert.equal(consumeAiSignInDraft(storage, 1000), null);
  const denied = { getItem() { throw new Error(); }, setItem() { throw new Error(); }, removeItem() { throw new Error(); } };
  assert.equal(storeAiSignInDraft(denied, draft), false); assert.equal(consumeAiSignInDraft(denied), null);
});

test('after sign-in a consumed draft opens editable input without automatic model generation', async () => {
  const h = panelHarness({ getAccount: () => localMember });
  const draft = { mode: 'generate', kind: 'mind', prompt: '<script>user input is text</script>\n展开计划' };
  await h.show('generate', ready(), draft);
  assert.match(h.content.innerHTML, /&lt;script&gt;user input is text&lt;\/script&gt;/);
  assert.match(h.content.innerHTML, /name="ai-kind" value="mind" checked/);
  assert.equal(h.element('[data-ai-submit]').disabled, false);
  assert.equal(h.requests.length, 1); assert.equal(h.requests[0].url, '/api/ai/status');
  assert.equal(h.created.length, 0); assert.equal(h.applied.length, 0);
});

test('AI input backup preserves authored text and is cleared on account reset', async () => {
  const h = panelHarness(); await h.show('generate'); h.input('尚未提交的生成提示'); h.kind('mind');
  const backup = h.api.getDraftBackup(); assert.match(backup, /尚未提交的生成提示/); assert.match(backup, /思维导图/);
  assert.ok(!backup.includes('glm-5.3')); assert.ok(!backup.includes('用户资料'));
  h.api.reset(); assert.equal(h.api.getDraftBackup(), null);
});
