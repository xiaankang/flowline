import { graphToDiagram, diagramToGraph, mergeExpansion } from './ai-graph.js';
import { validateReview } from './ai-schema.js';
import { reconcileReviewDiagram } from './ai-review.js';
import { withRequestId } from './request-error.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const copy = value => JSON.parse(JSON.stringify(value));
const modes = [
  ['generate', '文字生成', '描述你想画的内容，或粘贴已有大纲。'],
  ['expand', '扩展主题', '围绕选中的主题补充分支，保留已有内容。'],
  ['rewrite', '按要求改图', '说明想调整的结构，先预览，再决定是否应用。'],
  ['review', '检查遗漏', '检查当前图的分支、关系和表达，给出修改建议。']
];
const examples = [
  ['审批流程', 'flow', '画一个请假审批流程：员工提交申请，直属主管审批；超过 3 天还需要部门负责人审批。审批不通过时退回员工修改；通过后通知人事登记，流程结束。请清楚标注判断条件。'],
  ['学习大纲', 'mind', '整理一份 Python 入门学习思维导图，中心主题为 Python 学习计划。分为基础语法、数据处理、项目实践与复习，每个方向展开 2 到 3 个具体主题。'],
  ['故事构思', 'mind', '围绕“年轻铁匠寻找父亲失踪的真相”制作故事构思思维导图。分别展开主角目标、人物关系、核心冲突、关键线索和剧情转折。只提供可调整的创意，不预设最终结局。']
];
const buttons = { generate: '生成图形预览', expand: '扩展所选主题', rewrite: '生成修改预览', review: '检查当前图' };
// Local authentication uses the same-origin account page.
export const AI_SIGN_IN_PATH = '/auth';
export const AI_SIGN_IN_DRAFT_KEY = 'flowline.ai-sign-in-draft.v1';
const AI_SIGN_IN_DRAFT_TTL = 30 * 60 * 1000;

// Only a new diagram's explicitly entered prompt may cross the sign-in step.
// Existing diagrams, selections, previews and rewrite instructions stay private.
function signInDraft(value) {
  if (!value || value.mode !== 'generate' || !['flow', 'mind'].includes(value.kind) || typeof value.prompt !== 'string' || value.prompt.length > 6000) return null;
  return { mode: 'generate', kind: value.kind, prompt: value.prompt };
}
export function storeAiSignInDraft(storage, value, now = Date.now()) {
  try {
    storage.removeItem(AI_SIGN_IN_DRAFT_KEY);
    const draft = signInDraft(value);
    if (!draft || !Number.isFinite(now)) return false;
    storage.setItem(AI_SIGN_IN_DRAFT_KEY, JSON.stringify({ ...draft, version: 1, createdAt: now }));
    return true;
  } catch { return false; }
}
export function consumeAiSignInDraft(storage, now = Date.now()) {
  try {
    const raw = storage.getItem(AI_SIGN_IN_DRAFT_KEY);
    storage.removeItem(AI_SIGN_IN_DRAFT_KEY);
    if (!raw || raw.length > 40000) return null;
    const value = JSON.parse(raw);
    if (value.version !== 1 || !Number.isFinite(value.createdAt) || !Number.isFinite(now) || value.createdAt > now || now - value.createdAt > AI_SIGN_IN_DRAFT_TTL) return null;
    return signInDraft(value);
  } catch { return null; }
}

const accessMessages = {
  pending: ['等待管理员批准', '申请已提交，无需重复申请。管理员批准后即可使用 AI；现在可以继续手动绘图。', '查看审核结果'],
  blocked: ['AI 使用权限已停用', '如需恢复，请联系站点管理员。已保存的作品不会因此删除。', '刷新访问状态'],
  membership_required: ['申请使用 AI', '管理员批准后即可使用 AI。请先在账号设置中提交申请。', '前往申请'],
  account_error: ['暂时无法确认账号', '请检查网络后刷新账号状态。你的输入已保留。', '刷新账号状态'],
};
function accountAccess(value) {
  if (value?.unavailable) return 'account_error';
  if (value?.loading) return 'checking';
  if (value?.authenticated === false) return 'unauthorized';
  if (value?.authenticated && !value.allowed) return value.role === 'blocked' ? 'blocked' : value.role === 'pending' ? 'pending' : 'membership_required';
  return null;
}

export function buildSelectedReviewPrompt(review, selected) {
  const issues = review.issues.filter((_, index) => selected.has(index));
  if (!issues.length) throw new Error('请至少勾选一条建议，再预览修改。');
  const text = '只落实以下用户勾选的检查建议。保留未涉及的内容、节点和连线，不顺带修改其他问题。保留所有继续存在的节点 ID，仅为真正新增的节点使用新 ID；只删除建议明确要求删除的内容。返回完整图形 JSON。\n勾选的建议：\n' + JSON.stringify(issues.map(({ nodeId, message, suggestion }) => ({ nodeId, message, suggestion })));
  if (text.length > 6000) throw new Error('所选建议的文字过长，请减少勾选数量后分次修改。');
  return text;
}
function freezeCopy(value) {
  const result = copy(value);
  function freeze(item) { if (item && typeof item === 'object') { Object.values(item).forEach(freeze); Object.freeze(item); } }
  freeze(result); return result;
}
export function createReviewSession(source, review, model = '') {
  const snapshot = freezeCopy(source), checked = freezeCopy(validateReview(review, source.nodes.map(node => node.id)));
  return {
    source: snapshot, review: checked, model, selected: new Set(), revision: 0, proposal: null,
    select(indexes) {
      const next = new Set([...indexes].filter(index => Number.isInteger(index) && index >= 0 && index < checked.issues.length));
      if (next.size === this.selected.size && [...next].every(index => this.selected.has(index))) return false;
      this.selected = next; this.revision++; this.proposal = null; return true;
    },
    prompt() { return buildSelectedReviewPrompt(checked, this.selected); },
    matches(document) { return JSON.stringify(document) === JSON.stringify(snapshot); },
    accept(graph, revision) {
      if (revision !== this.revision || !this.selected.size) return false;
      this.proposal = { ...reconcileReviewDiagram(snapshot, graph), revision }; return true;
    },
  };
}
export function formatAiLimits(limits) {
  const valid = key => Number.isInteger(limits?.[key]) && limits[key] > 0;
  const parts = [];
  if (valid('requestsPerMinute')) parts.push(`每人每分钟 ${limits.requestsPerMinute} 次`);
  if (valid('requestsPerDay')) parts.push(`每人每天 ${limits.requestsPerDay} 次`);
  if (valid('globalRequestsPerDay')) parts.push(`全站每天 ${limits.globalRequestsPerDay} 次`);
  if (valid('concurrentRequests')) parts.push(`同时处理 ${limits.concurrentRequests} 个任务`);
  const reset = limits?.dayTimezone === 'UTC' ? '每日额度在北京时间 08:00 重置。' : '';
  return parts.length ? `使用额度：${parts.join('，')}。${reset}` : '';
}
export function retryAfterSeconds(value, now = Date.now()) {
  const seconds = /^\d+$/.test(String(value ?? '').trim()) ? Number(value) : Math.ceil((Date.parse(value) - now) / 1000);
  return Number.isFinite(seconds) ? Math.max(1, Math.min(86400, seconds)) : 30;
}

export function installAiPanel({ getDoc, getSelection, getAccount, onSignIn, onAccountRefresh, onOpenAccount, onConfigureModel, onCreate, onApply, showModal, modalHeader, preview, icon, toast }) {
  const modal = document.querySelector('#modal');
  const content = document.querySelector('#modal-content');
  const drafts = { generate: '', expand: '', rewrite: '', review: '' };
  let mode = 'generate', kind = 'flow', panel = null, active = false;
  let accountSubject = null, configurationEpoch = 0;
  let epoch = 0, controller = null, statusController = null, statusEpoch = 0;
  let service = { state: 'checking', model: '', message: '' };
  let loading = false, error = '', notice = '', result = null, snapshot = null;
  let previewScale = 1, fitPreviewMode = true, previewObserver = null;
  let reviewSession = null, reviewView = 'suggestions', reviewBusy = '', compareView = 'after', applying = false;
  let cooldownUntil = 0, cooldownTimer = null;
  let refreshingAccount = false, signingIn = false;

  const sameAccount = () => !getAccount || (getAccount()?.subject || null) === accountSubject;
  const ownsPanel = () => active && sameAccount() && modal.open && panel && content.querySelector('[data-ai-panel]') === panel;
  const accountHeaders = () => accountSubject ? { 'X-Flowline-Workspace-Owner': accountSubject } : {};
  const canConfigureModel = () => typeof onConfigureModel === 'function' && (!getAccount || !!(getAccount()?.authenticated && getAccount()?.allowed && getAccount()?.authProvider === 'local')) && service.state !== 'unauthorized' && !accessMessages[service.state];
  const find = selector => panel?.querySelector(selector);
  const waitSeconds = () => Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
  const waitLabel = () => { const seconds = waitSeconds(); return seconds >= 3600 ? `约 ${Math.ceil(seconds / 3600)} 小时` : seconds >= 60 ? `约 ${Math.ceil(seconds / 60)} 分钟` : `${seconds} 秒`; };
  function tickCooldown() {
    clearTimeout(cooldownTimer); cooldownTimer = null;
    if (!ownsPanel()) return;
    updateControls();
    if (waitSeconds()) cooldownTimer = setTimeout(tickCooldown, 1000);
  }
  function noteResponseFailure(response, data) {
    if (response.status === 401 && data.error?.code === 'unauthorized') service = { ...service, state: 'unauthorized', message: '请先登录后使用 AI 绘图。' };
    if (data.error?.code === 'membership_required') service = { ...service, state: getAccount?.()?.role === 'pending' ? 'pending' : 'membership_required', message: '' };
    if (data.error?.code === 'access_blocked') service = { ...service, state: 'blocked', message: '' };
    if (data.error?.code === 'not_configured') service = { ...service, state: 'unconfigured', message: '请先连接自己的模型服务，再使用 AI 绘图。' };
    if (data.error?.code === 'account_changed') service = { ...service, state: 'unauthorized', message: '账号已变化，请重新确认登录状态。' };
    if (response.status === 429) { cooldownUntil = Date.now() + retryAfterSeconds(response.headers.get('Retry-After')) * 1000; tickCooldown(); }
    return withRequestId(new Error(accessMessages[service.state]?.[1] || data.error?.message || `模型请求未成功（${response.status}），请稍后重试。`), response, data);
  }
  function abortRequest() { epoch++; controller?.abort(); controller = null; loading = false; reviewBusy = ''; }
  function cancel() {
    abortRequest(); statusEpoch++; statusController?.abort(); statusController = null;
    refreshingAccount = false; signingIn = false;
    clearTimeout(cooldownTimer); cooldownTimer = null;
    previewObserver?.disconnect(); previewObserver = null; active = false;
    modal.classList.remove('ai-dialog');
  }
  function contextProblem(operation = mode, document = getDoc()) {
    if (operation === 'generate') return '';
    if (!document?.nodes?.length) return '当前画布没有图形。先创建图形，或切换到“文字生成”。';
    if (document.nodes.length > 60) return '当前图超过 60 个图形。请先拆分为较小的图，再使用此功能。';
    if (document.edges.length > 120) return '当前图超过 120 条连线。请先拆分为较小的图，再使用此功能。';
    if (operation === 'expand') {
      const selection = getSelection();
      if (selection.nodes?.length !== 1 || selection.edges?.length) return '请关闭面板，在画布中只选中一个主题，再打开“扩展主题”。';
      if (!document.nodes.some(node => node.id === selection.nodes[0])) return '所选主题已变化，请重新选择主题后再试。';
    }
    return '';
  }
  function present() {
    previewObserver?.disconnect();
    const document = getDoc();
    const anchor = document.nodes.find(node => node.id === getSelection().nodes?.[0]);
    const description = modes.find(item => item[0] === mode)[2];
    showModal(modalHeader('AI 绘图助手', '把文字变成可编辑的图，也让已有想法更完整。') + `<div class="ai-panel" data-ai-panel>
      <nav class="ai-tabs" role="tablist" aria-label="AI 绘图功能">${modes.map(([value, label]) => `<button type="button" role="tab" data-ai-mode="${value}" aria-selected="${mode === value}">${label}</button>`).join('')}</nav>
      <div class="ai-workbench"><section class="ai-input-section" aria-label="绘图要求"><div class="ai-section-heading"><h3>${esc(modes.find(item => item[0] === mode)[1])}</h3><span class="ai-service-state" data-ai-service role="status"></span></div><p class="ai-description">${esc(description)}</p>
      ${mode === 'generate' ? `<fieldset class="ai-kind-field"><legend>图形类型</legend><div class="ai-kind-options"><label><input type="radio" name="ai-kind" value="flow" ${kind === 'flow' ? 'checked' : ''}><span>${icon('flow')}流程图</span></label><label><input type="radio" name="ai-kind" value="mind" ${kind === 'mind' ? 'checked' : ''}><span>${icon('branch')}思维导图</span></label></div></fieldset>` : `<div class="ai-source-card">${icon(mode === 'expand' ? 'branch' : 'file')}<div><span>${mode === 'expand' ? '选中主题' : '当前文件'}</span><strong>${esc(mode === 'expand' ? anchor?.label || '尚未选中主题' : document.name)}</strong><small>${document.kind === 'mind' ? '思维导图' : '流程图'} · ${document.nodes.length} 个图形</small></div></div>`}
      ${mode !== 'review' ? `<label class="ai-prompt-label" for="ai-prompt">${mode === 'generate' ? '你的文字或大纲' : mode === 'expand' ? '想补充哪些内容（可选）' : '希望怎样修改'}</label><textarea id="ai-prompt" class="ai-prompt" maxlength="6000" spellcheck="false" placeholder="${mode === 'generate' ? '例如：从客户提交需求到项目交付的流程，包含评审、开发、测试和验收…' : mode === 'expand' ? '例如：增加具体执行步骤，并标明需要准备的材料…' : '例如：补上审批不通过后的处理分支，简化重复步骤…'}">${esc(drafts[mode])}</textarea><div class="ai-input-meta"><span>支持中文描述与多行大纲</span><span data-ai-count>${drafts[mode].length} / 6000</span></div>${mode === 'generate' ? `<div class="ai-examples"><span>试试这些</span>${examples.map(([name], index) => `<button type="button" data-ai-example="${index}">${esc(name)}</button>`).join('')}</div>` : ''}` : `<div class="ai-review-intro"><p>会检查这些方面：</p><ul><li>流程是否有遗漏或无法继续的分支</li><li>判断条件、节点与连线是否清楚</li><li>思维导图的主题层级是否完整</li></ul><p>检查不会直接修改画布，你可以选择是否采纳建议。</p></div>`}
      <div class="ai-input-message" data-ai-input-message role="alert" hidden></div>
      <div class="ai-auth-notice" data-ai-auth hidden><p>登录后继续使用 AI${mode === 'generate' && onSignIn ? '，当前输入会保留' : ''}。</p>${onSignIn ? '<button type="button" class="ai-primary-button" data-ai-signin>登录后继续</button>' : `<a class="ai-primary-button" href="${AI_SIGN_IN_PATH}" target="_top">登录后使用 AI</a>`}</div>
      <div class="ai-auth-notice" data-ai-access hidden><strong data-ai-access-title></strong><p data-ai-access-description></p><button type="button" class="ai-secondary-button" data-ai-account-status></button></div>
      <div class="ai-config-notice" data-ai-unconfigured hidden><strong>先连接你的模型</strong><p>Flowline 不附带大模型服务。配置接口地址、API Key 和模型名称后，就可以开始生成；当前输入会保留。</p><button type="button" class="ai-primary-button" data-ai-configure>配置我的模型</button></div><button type="button" class="ai-model-settings-entry" data-ai-configure-entry data-ai-configure hidden>模型设置</button>
      <p class="ai-limit-note" data-ai-limits hidden></p><p class="ai-cooldown" data-ai-cooldown hidden></p>
      <div class="ai-submit-row"><button type="button" class="ai-primary-button" data-ai-submit>${icon('spark')}<span>${buttons[mode]}</span></button><button type="button" class="ai-secondary-button" data-ai-stop hidden>取消请求</button></div>
      <p class="ai-privacy-note">小提示：内容会发送到你选择的模型服务；生成后可修改每个图形与连线。</p></section>
      <section class="ai-result-section" aria-label="AI 结果预览"><div data-ai-result></div></section></div></div>`, false);
    modal.classList.remove('template-dialog'); modal.classList.add('ai-dialog');
    panel = content.querySelector('[data-ai-panel]');
    updateControls(); renderResult();
  }
  function show(operation = 'generate', resume = null) {
    configurationEpoch++;
    const nextSubject = getAccount?.()?.subject || null;
    if (getAccount && accountSubject !== nextSubject) { Object.keys(drafts).forEach(key => drafts[key] = ''); kind = 'flow'; }
    accountSubject = nextSubject;
    abortRequest(); statusController?.abort(); statusEpoch++;
    mode = modes.some(item => item[0] === operation) ? operation : 'generate';
    const resumed = mode === 'generate' ? signInDraft(resume) : null;
    if (resumed) { drafts.generate = resumed.prompt; kind = resumed.kind; }
    active = true; error = ''; notice = ''; result = null; snapshot = null;
    reviewSession = null; reviewView = 'suggestions'; applying = false;
    service = { state: accountAccess(getAccount?.()) || 'checking', model: '', message: '' };
    present(); checkService(); tickCooldown();
  }
  async function checkService() {
    const id = ++statusEpoch; statusController?.abort(); statusController = new AbortController();
    service = { ...service, state: accountAccess(getAccount?.()) || 'checking', message: '' }; updateControls();
    try {
      const response = await fetch('/api/ai/status', { signal: statusController.signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json', ...accountHeaders() } });
      const data = await response.json();
      if (id !== statusEpoch || !ownsPanel()) return;
      if (!response.ok) throw noteResponseFailure(response, data);
      service = data.configured === true
        ? { state: 'ready', model: typeof data.model === 'string' ? data.model.slice(0, 100) : '', message: '', limits: data.limits }
        : { state: 'unconfigured', model: '', message: '请先连接自己的模型服务，再使用 AI 绘图。', limits: data.limits };
    } catch (failure) {
      if (id !== statusEpoch || !ownsPanel() || failure.name === 'AbortError') return;
      if (service.state !== 'unauthorized' && !accessMessages[service.state] && service.state !== 'unconfigured') service = { ...service, state: 'error', message: failure.message === 'Failed to fetch' ? '暂时无法连接模型服务，请检查网络后重试。' : failure.message || '模型服务暂时不可用。' };
    }
    if (ownsPanel()) { updateControls(); if (!result && !loading) renderResult(); }
  }
  function updateControls() {
    if (!ownsPanel()) return;
    const status = find('[data-ai-service]');
    status.textContent = accessMessages[service.state]?.[0] || (service.state === 'checking' ? '正在连接服务' : service.state === 'ready' ? service.model || '模型已连接' : service.state === 'unauthorized' ? '登录后使用' : service.state === 'unconfigured' ? '尚未配置模型' : '服务暂不可用');
    status.dataset.state = service.state;
    const problem = contextProblem();
    const message = find('[data-ai-input-message]');
    const text = problem || (service.state === 'error' ? service.message : '');
    message.textContent = text; message.hidden = !text;
    find('[data-ai-auth]').hidden = service.state !== 'unauthorized';
    const signInButton = find('[data-ai-signin]');
    if (signInButton) { signInButton.disabled = signingIn; signInButton.textContent = signingIn ? '正在打开登录…' : '登录后继续'; }
    const access = accessMessages[service.state];
    find('[data-ai-access]').hidden = !access;
    find('[data-ai-access-title]').textContent = access?.[0] || '';
    find('[data-ai-access-description]').textContent = access?.[1] || '';
    const accountButton = find('[data-ai-account-status]');
    accountButton.textContent = refreshingAccount ? '正在刷新…' : access?.[2] || '';
    accountButton.disabled = refreshingAccount;
    accountButton.hidden = service.state === 'membership_required' && !onOpenAccount;
    find('[data-ai-unconfigured]').hidden = service.state !== 'unconfigured' || !canConfigureModel();
    find('[data-ai-configure-entry]').hidden = service.state === 'unconfigured' || !canConfigureModel();
    for (const configure of panel.querySelectorAll('[data-ai-configure]')) configure.disabled = applying;
    const limits = find('[data-ai-limits]'); limits.textContent = formatAiLimits(service.limits); limits.hidden = !limits.textContent;
    const cooldown = find('[data-ai-cooldown]'); cooldown.textContent = waitSeconds() ? `请等待${waitLabel()}后手动重试，不会自动发起请求。` : ''; cooldown.hidden = !waitSeconds();
    const submit = find('[data-ai-submit]');
    submit.disabled = loading || applying || !!waitSeconds() || service.state !== 'ready' || !!problem || (['generate', 'rewrite'].includes(mode) && !drafts[mode].trim());
    submit.querySelector('span').textContent = loading ? (reviewBusy === 'rewrite' ? '正在预览修改…' : mode === 'review' ? '正在检查…' : '正在生成…') : mode === 'review' && reviewSession ? '重新检查当前图' : buttons[mode];
    find('[data-ai-stop]').hidden = !loading;
    const counter = find('[data-ai-count]'); if (counter) counter.textContent = `${drafts[mode].length} / 6000`;
    const changed = find('[data-ai-draft-changed]'); if (changed) changed.hidden = !result || result.inputText === drafts[mode];
    const selected = find('[data-ai-review-count]'); if (selected) selected.textContent = `已选择 ${reviewSession?.selected.size || 0} / ${reviewSession?.review.issues.length || 0} 条建议`;
    const rewrite = find('[data-ai-review-preview]');
    if (rewrite) rewrite.disabled = loading || applying || !!waitSeconds() || service.state !== 'ready' || !reviewSession?.selected.size || !reviewSession.matches(getDoc());
    for (const retry of panel.querySelectorAll('[data-ai-retry]')) retry.disabled = !!waitSeconds() || service.state === 'unauthorized' || !!accessMessages[service.state];
  }
  function renderResult() {
    if (!ownsPanel()) return;
    previewObserver?.disconnect(); previewObserver = null;
    const output = find('[data-ai-result]');
    if (mode === 'review' && reviewSession && reviewBusy !== 'check') { renderReview(output); return; }
    if (loading) {
      output.innerHTML = `<div class="ai-result-empty ai-loading" role="status"><span class="ai-loading-mark">${icon('spark')}</span><h3>${mode === 'review' ? '正在检查图形与关系' : '正在整理你的想法'}</h3><p>${mode === 'review' ? '模型会结合当前图的内容，检查可能的遗漏。' : '模型正在生成结构，完成后会在这里展示可编辑的预览。'}</p><span class="ai-progress-line"></span><p class="ai-small-note">你可以继续编辑输入，或取消本次请求。</p></div>`; return;
    }
    if (error) {
      output.innerHTML = `<div class="ai-result-empty ai-error" role="alert">${icon('help')}<h3>这次没有完成</h3><p>${esc(error)}</p><button type="button" class="ai-secondary-button" data-ai-retry ${waitSeconds() || service.state === 'unauthorized' ? 'disabled' : ''}>重试</button><p class="ai-small-note">输入内容已保留，当前画布没有改变。</p></div>`; return;
    }
    if (!result) {
      output.innerHTML = `<div class="ai-result-empty">${icon(mode === 'review' ? 'shield' : 'flow')}<h3>${notice ? '请求已取消' : mode === 'review' ? '先检查，再决定怎么改' : '先看预览，再放进画布'}</h3><p>${esc(notice || (mode === 'review' ? '检查结果与建议会显示在这里。' : '生成的图形会出现在这里。确认后，每个图形与连线都可以继续编辑。'))}</p>${service.state === 'error' ? '<button type="button" class="ai-secondary-button" data-ai-service-retry>重新连接服务</button>' : ''}</div>`; return;
    }
    const diagram = result.diagram;
    output.innerHTML = `<div class="ai-result-heading"><div><h3>${esc(diagram.name)}</h3><p>${diagram.kind === 'mind' ? '思维导图' : '流程图'} · ${diagram.nodes.length} 个图形 · ${diagram.edges.length} 条连线</p></div><span class="ai-result-badge">待确认</span></div>${result.summary ? `<p class="ai-result-summary">${esc(result.summary)}</p>` : ''}<p class="ai-draft-changed" data-ai-draft-changed ${result.inputText === drafts[mode] ? 'hidden' : ''}>预览来自上一次提交；修改输入后可再次生成。</p><div class="ai-preview-toolbar"><span>预览可缩放、滚动</span><div><button type="button" class="ai-icon-button" data-ai-zoom="out" aria-label="缩小 AI 预览">${icon('minus')}</button><button type="button" class="ai-zoom-value" data-ai-zoom="fit" aria-label="适应 AI 预览">适应</button><button type="button" class="ai-icon-button" data-ai-zoom="in" aria-label="放大 AI 预览">${icon('plus')}</button></div></div><div class="ai-preview-frame"><div class="ai-preview-stage">${preview(diagram)}</div></div><div class="ai-result-actions"><span class="ai-small-note">${mode === 'generate' ? '创建后可自由修改和导出。' : '保存为新文件会保留当前图。'}</span><div class="ai-action-buttons">${mode !== 'generate' ? '<button type="button" class="ai-secondary-button" data-ai-apply>应用到当前图</button>' : ''}<button type="button" class="ai-primary-button" data-ai-create>${mode === 'generate' ? '打开并编辑' : '保存为新文件'}</button></div></div><p class="ai-apply-error" data-ai-apply-error role="alert" hidden></p>`;
    fitPreviewMode = true;
    requestAnimationFrame(() => { if (ownsPanel() && result?.diagram === diagram) zoomPreview('fit'); });
    previewObserver = new ResizeObserver(() => { if (ownsPanel() && fitPreviewMode) zoomPreview('fit'); });
    previewObserver.observe(find('.ai-preview-frame'));
  }
  function diffMarkup(diff, before, after) {
    const word = value => esc(value || '（无文字）');
    const shapeName = value => ({ rect: '矩形', round: '圆角矩形', diamond: '判断', ellipse: '椭圆', database: '数据库', note: '便签', text: '文字' }[value] || value);
    const edgeName = (edge, diagram) => `${diagram.nodes.find(node => node.id === edge.source)?.label || '未命名节点'} → ${diagram.nodes.find(node => node.id === edge.target)?.label || '未命名节点'}`;
    const counts = diff.counts;
    const groups = [
      ['修改图形', diff.nodes.changed.map(change => `<li><span class="ai-diff-tag changed">修改</span><div>${change.fields.includes('label') ? `<del>${word(change.before.label)}</del><ins>${word(change.after.label)}</ins>` : `<strong>${word(change.after.label)}</strong>`}${change.fields.includes('shape') ? `<small>图形类型：${word(shapeName(change.before.shape))} → ${word(shapeName(change.after.shape))}</small>` : ''}</div></li>`)],
      ['新增图形', diff.nodes.added.map(node => `<li><span class="ai-diff-tag added">新增</span><div><ins>${word(node.label)}</ins></div></li>`)],
      ['删除图形', diff.nodes.removed.map(node => `<li><span class="ai-diff-tag removed">删除</span><div><del>${word(node.label)}</del></div></li>`)],
      ['修改连线', diff.edges.changed.map(change => `<li><span class="ai-diff-tag changed">修改</span><div><strong>${word(edgeName(change.after, after))}</strong><del>${word(change.before.label)}</del><ins>${word(change.after.label)}</ins></div></li>`)],
      ['新增连线', diff.edges.added.map(edge => `<li><span class="ai-diff-tag added">新增</span><div><strong>${word(edgeName(edge, after))}</strong><ins>${word(edge.label)}</ins></div></li>`)],
      ['删除连线', diff.edges.removed.map(edge => `<li><span class="ai-diff-tag removed">删除</span><div><strong>${word(edgeName(edge, before))}</strong><del>${word(edge.label)}</del></div></li>`)],
    ];
    return `<section class="ai-diff" aria-label="实际修改明细"><div class="ai-diff-counts"><span>图形：新增 ${counts.addedNodes} · 删除 ${counts.removedNodes} · 修改 ${counts.changedNodes}</span><span>连线：新增 ${counts.addedEdges} · 删除 ${counts.removedEdges} · 修改 ${counts.changedEdges}</span></div>${diff.hasChanges ? `<div class="ai-diff-details">${groups.filter(([, rows]) => rows.length).map(([title, rows]) => `<details open><summary>${title} · ${rows.length}</summary><ul>${rows.join('')}</ul></details>`).join('')}</div>` : '<p class="ai-review-clear">模型没有产生实际修改。可返回建议，调整选择后再试。</p>'}</section>`;
  }
  function renderReview(output) {
    const session = reviewSession, proposal = session.proposal;
    const stale = !session.matches(getDoc());
    const message = stale ? '原图已发生变化。请重新检查当前图；此预览也可保存为新文件。' : error || notice;
    if (reviewView === 'preview' && proposal) {
      const shown = compareView === 'before' ? session.source : proposal.diagram;
      output.innerHTML = `<div class="ai-result-heading"><div><h3>所选建议的修改预览</h3><p>基于 ${session.selected.size} 条建议 · 先核对实际变化</p></div><button type="button" class="ai-secondary-button" data-ai-review-back>返回建议</button></div>${message ? `<p class="ai-apply-error" role="status">${esc(message)}</p>` : ''}${diffMarkup(proposal.diff, session.source, proposal.diagram)}<div class="ai-compare-tabs" role="group" aria-label="前后对比"><button type="button" data-ai-compare="before" aria-pressed="${compareView === 'before'}">修改前</button><button type="button" data-ai-compare="after" aria-pressed="${compareView === 'after'}">修改后</button></div><div class="ai-preview-toolbar"><span>${compareView === 'before' ? '检查时的原图' : '应用后的图形'} · 可缩放、滚动</span><div><button type="button" class="ai-icon-button" data-ai-zoom="out" aria-label="缩小 AI 预览">${icon('minus')}</button><button type="button" class="ai-zoom-value" data-ai-zoom="fit" aria-label="适应 AI 预览">适应</button><button type="button" class="ai-icon-button" data-ai-zoom="in" aria-label="放大 AI 预览">${icon('plus')}</button></div></div><div class="ai-preview-frame"><div class="ai-preview-stage">${preview(shown)}</div></div><div class="ai-result-actions"><span class="ai-small-note">确认后一次应用，可撤销恢复原图。</span><div class="ai-action-buttons"><button type="button" class="ai-secondary-button" data-ai-create ${!proposal.diff.hasChanges || applying ? 'disabled' : ''}>保存为新文件</button><button type="button" class="ai-primary-button" data-ai-apply ${stale || !proposal.diff.hasChanges || applying ? 'disabled' : ''}>应用所选建议的修改</button></div></div><p class="ai-apply-error" data-ai-apply-error role="alert" hidden></p>`;
      fitPreviewMode = true;
      const expectedView = compareView;
      requestAnimationFrame(() => { if (ownsPanel() && reviewSession === session && session.proposal === proposal && reviewView === 'preview' && compareView === expectedView) zoomPreview('fit'); });
      previewObserver = new ResizeObserver(() => { if (ownsPanel() && fitPreviewMode) zoomPreview('fit'); });
      previewObserver.observe(find('.ai-preview-frame'));
    } else {
      output.innerHTML = `<div class="ai-result-heading"><div><h3>检查建议</h3><p>${session.review.issues.length} 条建议${session.model ? ` · ${esc(session.model)}` : ''}</p></div><button type="button" class="ai-icon-button" data-ai-copy-review title="复制检查建议" aria-label="复制检查建议">${icon('copy')}</button></div><p class="ai-review-summary">${esc(session.review.summary)}</p><div class="ai-review-selection"><strong data-ai-review-count></strong><div><button type="button" class="ai-text-button" data-ai-review-all>全选</button><button type="button" class="ai-text-button" data-ai-review-clear>清空</button></div></div>${message ? `<p class="ai-apply-error" role="status">${esc(message)}</p>` : ''}${loading ? '<div class="ai-review-progress" role="status">正在预览所选建议的修改，当前画布不会改变。<button type="button" class="ai-text-button" data-ai-stop>取消</button></div>' : ''}<div class="ai-review-issues">${session.review.issues.map((issue, index) => {
        const node = session.source.nodes.find(item => item.id === issue.nodeId);
        return `<label class="ai-review-issue ai-review-choice ${session.selected.has(index) ? 'is-selected' : ''}"><input type="checkbox" data-ai-review-choice="${index}" aria-label="选择建议 ${index + 1}：${esc(issue.message)}" ${session.selected.has(index) ? 'checked' : ''}><span class="ai-review-choice-body"><span class="ai-issue-heading"><span class="ai-severity ai-severity-${issue.severity}">${issue.severity === 'warning' ? '需留意' : '建议'}</span>${node ? `<span class="ai-issue-node">${esc(node.label)}</span>` : ''}</span><strong>${esc(issue.message)}</strong>${issue.suggestion ? `<span class="ai-issue-suggestion">${esc(issue.suggestion)}</span>` : ''}</span></label>`;
      }).join('') || '<p class="ai-review-clear">没有发现明确问题，仍建议结合实际使用场景检查。</p>'}</div><div class="ai-result-actions"><span class="ai-small-note">只把勾选的建议交给模型修改。</span><button type="button" class="ai-primary-button" data-ai-review-preview>${proposal ? '查看修改预览' : '预览所选建议修改'}</button></div>`;
    }
    updateControls();
  }
  function zoomPreview(direction) {
    const frame = find('.ai-preview-frame'), svg = frame?.querySelector('svg');
    if (!svg) return;
    const bounds = svg.viewBox.baseVal; if (!bounds.width || !bounds.height) return;
    fitPreviewMode = direction === 'fit';
    previewScale = fitPreviewMode ? Math.max(.01, Math.min((frame.clientWidth - 28) / bounds.width, (frame.clientHeight - 28) / bounds.height)) : Math.max(.02, Math.min(4, previewScale * (direction === 'in' ? 1.4 : 1 / 1.4)));
    svg.style.width = `${bounds.width * previewScale}px`; svg.style.height = `${bounds.height * previewScale}px`;
    find('.ai-zoom-value').textContent = `${Math.round(previewScale * 100)}%`;
    if (fitPreviewMode) { frame.scrollTop = 0; frame.scrollLeft = 0; }
  }
  async function run(reviewRewrite = false) {
    if (!ownsPanel() || loading || applying || waitSeconds()) return;
    const enteredMode = mode, enteredPanel = panel, enteredEpoch = epoch;
    const session = reviewRewrite ? reviewSession : null, revision = session?.revision;
    if (reviewRewrite && (!session || !session.selected.size)) return;
    if (reviewRewrite && !session.matches(getDoc())) { error = '原图已发生变化，请重新检查后再修改。'; renderResult(); return; }
    const problem = contextProblem(reviewRewrite ? 'rewrite' : mode, session?.source || getDoc()); if (problem) { updateControls(); return; }
    if (service.state !== 'ready') { await checkService(); if (!ownsPanel() || service.state !== 'ready' || enteredMode !== mode || enteredPanel !== panel || enteredEpoch !== epoch) return; }
    if (session && (session !== reviewSession || session.revision !== revision)) return;
    let submittedDraft;
    try { submittedDraft = session ? session.prompt() : drafts[mode]; }
    catch (failure) { error = failure.message; renderResult(); return; }
    const inputText = submittedDraft.trim();
    if (['generate', 'rewrite'].includes(mode) && !inputText) { find('#ai-prompt')?.focus(); return; }
    if (inputText.length > 6000) { error = '文字最多 6000 字，请精简后重试。'; renderResult(); return; }
    const operation = session ? 'rewrite' : mode, requestKind = operation === 'generate' ? kind : (session?.source || getDoc()).kind;
    const source = operation === 'generate' ? null : copy(session?.source || getDoc());
    const focusId = operation === 'expand' ? getSelection().nodes[0] : undefined;
    const payload = { operation, kind: requestKind, text: operation === 'expand' && !inputText ? '围绕选中的主题补充有用、具体的子主题，避免重复已有内容。' : inputText };
    try { if (source) payload.graph = diagramToGraph(source); if (focusId) payload.focusId = focusId; }
    catch (failure) { error = failure.message || '当前图无法用于此操作，请检查图形内容。'; renderResult(); return; }
    abortRequest(); controller = new AbortController(); const id = epoch, currentPanel = panel;
    loading = true; error = ''; notice = ''; result = null; snapshot = source;
    reviewBusy = session ? 'rewrite' : operation === 'review' ? 'check' : '';
    if (session) reviewView = 'suggestions';
    updateControls(); renderResult();
    try {
      const response = await fetch('/api/ai', { method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...accountHeaders() }, body: JSON.stringify(payload), signal: controller.signal });
      let data; try { data = await response.json(); } catch { throw new Error('模型服务返回了无法读取的结果，请重试。'); }
      if (id !== epoch || currentPanel !== panel || !ownsPanel()) return;
      if (!response.ok) throw noteResponseFailure(response, data);
      if (data.operation !== operation) throw new Error('返回的操作类型不一致，请重试。');
      const model = typeof data.model === 'string' ? data.model.slice(0, 100) : service.model;
      if (session) {
        if (reviewSession !== session || !session.accept(data.graph, revision)) return;
        reviewView = 'preview'; compareView = 'after';
      } else if (operation === 'review') {
        const review = validateReview(data.review, source.nodes.map(node => node.id));
        reviewSession = createReviewSession(source, review, model); reviewView = 'suggestions';
      } else {
        const diagram = operation === 'expand' ? mergeExpansion(source, data.graph, focusId) : operation === 'rewrite' ? reconcileReviewDiagram(source, data.graph).diagram : graphToDiagram(data.graph);
        if (diagram.kind !== requestKind) throw new Error('返回的图形类型与选择不一致，请重试。');
        result = { diagram, summary: typeof data.graph.summary === 'string' ? data.graph.summary.slice(0, 1000) : '', model, inputText: submittedDraft };
      }
    } catch (failure) {
      if (id !== epoch || currentPanel !== panel || !ownsPanel() || failure.name === 'AbortError') return;
      error = accessMessages[service.state] ? '' : failure.message === 'Failed to fetch' ? '网络连接中断，请检查网络后重试。' : failure.message || '模型请求失败，请稍后重试。';
    } finally {
      if (id === epoch && currentPanel === panel && ownsPanel()) { loading = false; controller = null; reviewBusy = ''; updateControls(); renderResult(); }
    }
  }
  function reviewText() {
    if (!reviewSession) return '';
    return [reviewSession.review.summary, ...reviewSession.review.issues.map((issue, index) => `${index + 1}. ${issue.message}${issue.suggestion ? `\n建议：${issue.suggestion}` : ''}`)].join('\n\n');
  }
  function switchMode(operation) {
    if (operation === mode) return;
    abortRequest(); mode = operation; error = ''; notice = ''; result = null; snapshot = null;
    reviewSession = null; reviewView = 'suggestions';
    present();
  }
  function changeReviewSelection(indexes) {
    if (!reviewSession || applying || !reviewSession.select(indexes)) return;
    abortRequest(); reviewView = 'suggestions'; error = ''; notice = '选择已更新，请预览本次勾选的建议。';
    renderResult();
  }
  content.addEventListener('click', async event => {
    if (!ownsPanel()) return;
    const button = event.target.closest('button'); if (!button) return;
    if (button.dataset.action === 'close-modal') { cancel(); return; }
    if (button.disabled || applying) return;
    const data = button.dataset;
    if (!Object.keys(data).some(key => key.startsWith('ai'))) return;
    event.stopPropagation();
    if ('aiSignin' in data) {
      if (service.state !== 'unauthorized' || !onSignIn || signingIn) return;
      const currentPanel = panel;
      signingIn = true; updateControls();
      try { await onSignIn({ mode, kind, prompt: mode === 'generate' ? drafts.generate : '' }); }
      catch { if (ownsPanel() && currentPanel === panel) { error = '暂时无法打开登录，请稍后重试。你的输入已保留。'; renderResult(); } }
      finally { if (ownsPanel() && currentPanel === panel) { signingIn = false; updateControls(); } }
    }
    else if ('aiAccountStatus' in data) {
      if (refreshingAccount || !accessMessages[service.state]) return;
      if (service.state === 'membership_required') { onOpenAccount?.(); return; }
      const currentPanel = panel, refreshSubject = accountSubject;
      const resume = signInDraft({ mode, kind, prompt: drafts.generate });
      refreshingAccount = true; updateControls();
      try {
        await onAccountRefresh?.({ keepAiPanel: () => !!resume && modal.open && content.querySelector('[data-ai-panel]') === currentPanel });
        if (ownsPanel() && currentPanel === panel) await checkService();
        // The host resets AI state when approval changes. Restore only this
        // explicit new-diagram task, for the same user and the same open dialog.
        else if (resume && modal.open && content.querySelector('[data-ai-panel]') === currentPanel && getAccount?.()?.subject === refreshSubject && getAccount?.()?.allowed) show('generate', resume);
      } catch {
        if (ownsPanel() && currentPanel === panel) { error = '暂时无法刷新账号状态，请稍后重试。你的输入已保留。'; renderResult(); }
      } finally {
        if (ownsPanel() && currentPanel === panel) { refreshingAccount = false; updateControls(); }
      }
    }
    else if ('aiConfigure' in data) {
      if (!canConfigureModel()) return;
      cancel(); const ticket = ++configurationEpoch;
      onConfigureModel({ onBack: () => {
        if (ticket !== configurationEpoch || !sameAccount()) return;
        active = true; error = ''; notice = ''; service = { state: 'checking', model: '', message: '' };
        present(); checkService(); tickCooldown();
      } });
    }
    else if (data.aiMode) switchMode(data.aiMode);
    else if ('aiExample' in data) { const example = examples[Number(data.aiExample)]; if (!example) return; const kindChanged = kind !== example[1]; if (kindChanged) { abortRequest(); result = null; error = ''; notice = ''; } drafts.generate = example[2]; kind = example[1]; find('#ai-prompt').value = drafts.generate; panel.querySelectorAll('[name="ai-kind"]').forEach(input => { input.checked = input.value === kind; }); updateControls(); if (kindChanged) renderResult(); }
    else if ('aiSubmit' in data || 'aiRetry' in data) run();
    else if ('aiStop' in data) { abortRequest(); error = ''; notice = reviewSession ? '本次请求已取消，已保留建议和勾选。' : '本次请求已取消，输入内容已保留。'; updateControls(); renderResult(); }
    else if ('aiServiceRetry' in data) checkService();
    else if (data.aiZoom) zoomPreview(data.aiZoom);
    else if ('aiCopyReview' in data) { try { await navigator.clipboard.writeText(reviewText()); toast('已复制检查建议'); } catch { toast('无法访问剪贴板，请选中建议文字手动复制。'); } }
    else if ('aiReviewAll' in data) changeReviewSelection(reviewSession?.review.issues.map((_, index) => index) || []);
    else if ('aiReviewClear' in data) changeReviewSelection([]);
    else if ('aiReviewBack' in data) { reviewView = 'suggestions'; error = ''; notice = ''; renderResult(); }
    else if ('aiReviewPreview' in data) {
      if (reviewSession?.proposal) { reviewView = 'preview'; renderResult(); }
      else run(true);
    }
    else if (data.aiCompare && ['before', 'after'].includes(data.aiCompare)) { compareView = data.aiCompare; renderResult(); }
    else if (('aiCreate' in data || 'aiApply' in data) && (mode === 'review' ? reviewSession?.proposal?.diagram : result?.diagram)) {
      const proposal = mode === 'review' ? reviewSession.proposal : result;
      if (mode === 'review' && (reviewView !== 'preview' || !proposal.diff.hasChanges || proposal.revision !== reviewSession.revision)) return;
      const item = copy(proposal.diagram), source = mode === 'review' ? copy(reviewSession.source) : snapshot ? copy(snapshot) : null;
      if ('aiApply' in data && (!source || JSON.stringify(source) !== JSON.stringify(getDoc()))) { error = '原图已发生变化，请重新生成，或保存为新文件。'; renderResult(); return; }
      button.disabled = true; applying = true;
      try {
        const accepted = 'aiCreate' in data ? await onCreate(item) : await onApply(item, source);
        if (accepted === false && ownsPanel()) { const message = find('[data-ai-apply-error]'); message.textContent = 'aiApply' in data ? '当前图已经变化或暂时无法保存。请重新生成，或保存为新文件。' : '暂时无法创建文件，请处理提示后重试。'; message.hidden = false; }
        else if (accepted !== false && ownsPanel()) { cancel(); modal.close(); }
      } catch (failure) { if (ownsPanel()) { const message = find('[data-ai-apply-error]'); message.textContent = failure.message || '保存失败，请重试。'; message.hidden = false; } }
      finally { applying = false; if (button.isConnected) button.disabled = false; }
    }
  });
  content.addEventListener('input', event => { if (ownsPanel() && event.target.id === 'ai-prompt') { drafts[mode] = event.target.value; updateControls(); } });
  content.addEventListener('change', event => {
    if (!ownsPanel() || applying) return;
    if (event.target.dataset.aiReviewChoice !== undefined && reviewSession) {
      const index = Number(event.target.dataset.aiReviewChoice), next = new Set(reviewSession.selected);
      if (event.target.checked) next.add(index); else next.delete(index);
      changeReviewSelection(next); find(`[data-ai-review-choice="${index}"]`)?.focus({ preventScroll: true });
    } else if (event.target.name === 'ai-kind' && kind !== event.target.value) { abortRequest(); kind = event.target.value; result = null; error = ''; notice = ''; updateControls(); renderResult(); }
  });
  modal.addEventListener('close', cancel);
  modal.addEventListener('cancel', cancel);
  new MutationObserver(() => { if (active && panel && content.querySelector('[data-ai-panel]') !== panel) cancel(); }).observe(content, { childList: true });
  function reset() {configurationEpoch++;cancel();accountSubject=null;Object.keys(drafts).forEach(key=>drafts[key]='');result=null;snapshot=null;reviewSession=null;error='';notice='';service={state:'idle'};if(panel)panel.innerHTML='';panel=null;cooldownUntil=0;}
  function getDraftBackup() {
    const names = { generate: '生成新图', expand: '扩展内容', rewrite: '修改图表', review: '检查图表' };
    const text = Object.entries(drafts).filter(([, value]) => value.trim()).map(([key, value]) => `${names[key]}\n${value}`).join('\n\n');
    return text ? `Flowline AI 输入备份\n图表类型：${kind === 'mind' ? '思维导图' : '流程图'}\n\n${text}` : null;
  }
  return { show, cancel, reset, getDraftBackup };
}
