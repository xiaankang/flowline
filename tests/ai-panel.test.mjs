import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createDiagram, createNode, createEdge } from '../dist/model.js';
import { graphToDiagram, diagramToGraph, mergeExpansion } from '../dist/ai-graph.js';
import { validateReview } from '../dist/ai-schema.js';
import { reconcileReviewDiagram } from '../dist/ai-review.js';
import { createReviewSession, buildSelectedReviewPrompt, formatAiLimits, retryAfterSeconds, AI_SIGN_IN_PATH } from '../dist/ai-panel.js';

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
  .replace('return { show, cancel, reset };', 'return { show, cancel, reset, run, read: () => ({ reviewSession, reviewView, loading, service, error, notice, applying }) };');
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
    document: browserDocument, graphToDiagram, diagramToGraph, mergeExpansion, validateReview, reconcileReviewDiagram,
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
  async function show(mode = 'review', status = ready()) { enqueue(status); api.show(mode); await settle(); }
  async function check() { enqueue(json({ operation: 'review', review, model: 'glm-5.3' })); await api.run(); }
  function choose(index, checked = true) { handlers.get('change')({ target: { dataset: { aiReviewChoice: String(index) }, checked } }); }
  function click(key, value = '') { const button = { dataset: { [key]: value }, disabled: false, isConnected: true }; return handlers.get('click')({ target: { closest: () => button }, stopPropagation() {} }); }
  const html = () => panel.querySelector('[data-ai-result]').innerHTML;
  function advance(ms) { now += ms; for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); } }
  return { api, source, review, graph, requests, applied, created, previews, options, show, check, choose, click, enqueue, html, advance, panelMarkup: () => panel.innerHTML, input: value => handlers.get('input')({target: {id: 'ai-prompt', value}}), kind: value => handlers.get('change')({target: {dataset: {}, name: 'ai-kind', value}}), setApplyResult: callback => { applyResult = callback; }, element: selector => panel.querySelector(selector), content };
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
  h.enqueue(json({ error: { message: '服务暂不可用' } }, 503)); await h.api.run(true);
  assert.ok(h.api.read().reviewSession.selected.has(0)); assert.match(h.html(), /服务暂不可用/);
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
