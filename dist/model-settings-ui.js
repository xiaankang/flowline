const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const emptyDraft = () => ({ mode: 'personal', baseUrl: '', model: '', apiKey: '' });
const canConfigure = account => !!(account?.authenticated && account.allowed && !account.loading && !account.unavailable && ['owner', 'member'].includes(account.role));
const normalizeBase = value => { try { return new URL(value.trim()).toString().replace(/\/+$/, ''); } catch { return value.trim(); } };

/** Build only the declared write contract; never include masked placeholders. */
export function modelSettingsPayload(draft, saved) {
  if (!saved || !Number.isSafeInteger(saved.revision) || saved.revision < 0) throw new Error('请先读取当前模型配置。');
  if (draft.mode === 'default') {
    if (!saved.default?.configured) throw new Error('此实例尚未配置默认模型，请配置个人模型。');
    return { expectedRevision: saved.revision, mode: 'default' };
  }
  const baseUrl = draft.baseUrl.trim(), model = draft.model.trim(), apiKey = draft.apiKey.trim();
  if (!baseUrl || !model) throw new Error('请填写接口地址和模型名称。');
  if (baseUrl.length > 2048 || model.length > 128 || apiKey.length > 2048) throw new Error('配置内容过长，请检查接口地址、模型名和密钥。');
  let parsed;
  try { parsed = new URL(baseUrl); } catch { throw new Error('接口地址格式不正确，请填写完整的 http:// 或 https:// 地址。'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || /[\\\s\u0000-\u001f\u007f]/.test(baseUrl)) throw new Error('请填写不含账号、查询参数或片段的 API 基础地址。');
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(model)) throw new Error('请填写服务商提供的准确模型名称。');
  if (!apiKey && (!saved.personal?.hasApiKey || normalizeBase(baseUrl) !== normalizeBase(saved.personal.baseUrl || ''))) throw new Error(saved.personal?.hasApiKey ? '接口地址已变化，请重新填写 API Key，避免把原密钥发送给其他服务。' : '请填写 API Key。');
  return { expectedRevision: saved.revision, mode: 'personal', baseUrl, model, ...(apiKey ? { apiKey } : {}) };
}

export function installModelSettingsUI({ getAccount, showModal, modalHeader, closeModal, toast }) {
  const modal = document.querySelector('#modal'), content = document.querySelector('#modal-content');
  let panel = null, epoch = 0, subject = null, controller = null, busy = '', saved = null, draft = emptyDraft();
  let error = '', notice = '', conflict = false, denied = false, confirmDelete = false, back = null, cooldownUntil = 0, timer = null;
  const currentSubject = () => getAccount?.()?.subject || null;
  const attached = () => !!panel && modal.open && content.querySelector('[data-model-settings]') === panel;
  const owns = (ticket = epoch) => attached() && ticket === epoch && currentSubject() === subject;
  const button = (label, action, classes = '', disabled = false) => `<button type="button" class="button ${classes}" data-model-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  const remaining = () => Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));

  function stop(clear = true) {
    epoch++; controller?.abort(); controller = null; clearTimeout(timer); timer = null; busy = '';
    if (clear) { draft = emptyDraft(); saved = null; back = null; subject = null; }
    modal.classList.remove('model-settings-dialog');
  }
  function reset() {
    const visible = !!panel; stop();
    if (visible) panel.innerHTML = '<div class="model-message model-warning" role="status">账号状态已变化，请重新打开“我的模型”。未保存的密钥已清除。</div>';
    panel = null;
  }
  function enforceIdentity() {
    if (currentSubject() !== subject || !canConfigure(getAccount?.())) { reset(); return false; }
    return true;
  }
  function updateControls() {
    if (!owns()) return;
    panel.querySelectorAll('input').forEach(element => { element.disabled = !!busy || denied || conflict; });
    const test = panel.querySelector('[data-model-action="test"]');
    if (test) { test.disabled = !!busy || denied || conflict || !saved || !!remaining(); test.textContent = busy === 'test' ? '正在测试…' : remaining() ? `稍后重试（${remaining()} 秒）` : '测试连接'; }
    const save = panel.querySelector('[data-model-action="save"]');
    if (save) { save.disabled = !!busy || denied || conflict || !saved; save.textContent = busy === 'save' ? '正在保存…' : back ? '保存并返回 AI 绘图' : '保存配置'; }
    panel.querySelectorAll('[data-model-action="back"], [data-model-action="remove"], [data-model-action="confirm-remove"], [data-model-action="reload"], [data-model-action="cancel-remove"]').forEach(element => { element.disabled = !!busy; });
    panel.setAttribute('aria-busy', String(!!busy));
    clearTimeout(timer); timer = null;
    if (remaining()) timer = setTimeout(updateControls, 1000);
  }
  function render() {
    if (!owns()) return;
    const setup = saved && !saved.configured && !saved.personal?.hasApiKey;
    panel.innerHTML = `<div class="model-settings-body">
      ${setup ? '<div class="model-intro"><span class="model-intro-symbol" aria-hidden="true">✦</span><div><h3>连接你的第一个模型</h3><p>Flowline 不附带大模型额度。填写你有权使用的服务，即可把文字变成可编辑的图。</p></div></div>' : ''}
      ${error ? `<div class="model-message model-warning" data-model-feedback role="alert">${escape(error)}</div>` : ''}
      ${notice ? `<div class="model-message" data-model-feedback role="status">${escape(notice)}</div>` : ''}
      ${conflict ? `<p class="model-help">当前输入已保留。读取最新配置后，请核对再保存；不会自动覆盖其他窗口的修改。</p>${button('读取最新配置', 'reload')}` : ''}
      ${!saved ? busy ? '<p class="model-help" role="status">正在读取模型配置…</p>' : denied ? '<p class="model-help">请确认当前账号已登录并获准访问。</p>' : button('重新读取配置', 'reload') : `<form data-model-form>
        <fieldset class="model-mode"><legend>使用哪个模型服务</legend><label><input type="radio" name="mode" value="personal" ${draft.mode === 'personal' ? 'checked' : ''}><span><strong>我的模型</strong><small>仅当前账号使用，费用由你的服务商收取</small></span></label>${saved.default?.configured ? `<label><input type="radio" name="mode" value="default" ${draft.mode === 'default' ? 'checked' : ''}><span><strong>实例默认模型</strong><small>${escape(saved.default.model || '管理员已配置')}</small></span></label>` : '<p class="model-help">此实例没有默认模型，请填写自己的配置。</p>'}</fieldset>
        ${draft.mode === 'personal' ? `<div class="model-fields"><label class="model-field">接口地址<input name="baseUrl" aria-label="接口地址" type="url" maxlength="2048" spellcheck="false" autocomplete="off" placeholder="https://api.example.com/v1" value="${escape(draft.baseUrl)}"><span>填写兼容 OpenAI Chat Completions 的 API 基础地址；系统会补上 /chat/completions。</span></label>
        <label class="model-field">API Key<input name="apiKey" aria-label="API Key" type="password" maxlength="2048" autocomplete="new-password" spellcheck="false" placeholder="${saved.personal?.hasApiKey ? '已保存密钥；留空保留' : '填写你的服务密钥'}" value="${escape(draft.apiKey)}"><span>${saved.personal?.hasApiKey ? '密钥已加密保存，不会回显。更改接口地址时须重新填写密钥。' : '密钥在服务端加密保存；其他账号无法查看。'}</span></label>
        <label class="model-field">模型名称<input name="model" aria-label="模型名称" maxlength="128" spellcheck="false" autocomplete="off" placeholder="服务商提供的准确模型 ID" value="${escape(draft.model)}"><span>支持 Chat Completions 的文本模型；请核对服务商的模型名称。</span></label></div>` : '<div class="model-default-info"><strong>使用管理员配置的模型</strong><p>这不会公开默认服务的密钥。个人配置会保留，之后可切换回来。</p></div>'}
        <p class="model-help">默认允许公网 HTTPS 服务。内网或本地模型地址需由部署管理员明确允许。</p>
        <div class="model-test-row">${button('测试连接', 'test')}<p>发送一条简短测试消息，可能产生少量费用并计入 AI 使用额度。测试不会保存配置。</p></div>
        ${saved.personal?.hasApiKey ? `<div class="model-remove-row">${button('删除个人配置', 'remove', 'model-danger-link')}${confirmDelete ? `<div class="model-message model-warning"><p>删除已保存的个人地址、模型和密钥？${saved.default?.configured ? '删除后改为使用实例默认模型。' : '删除后 AI 将暂停，直到重新配置。'}绘图文件不受影响。</p><div>${button('取消', 'cancel-remove')}${button('确认删除个人配置', 'confirm-remove', 'danger')}</div></div>` : ''}</div>` : ''}
      </form>`}
      </div><div class="model-settings-footer"><p>配置仅属于当前账号；切换页面不会提交未保存的内容。</p><div>${button(back ? '返回 AI 绘图' : '返回工作台', 'back')}${saved ? button(back ? '保存并返回 AI 绘图' : '保存配置', 'save', 'primary') : ''}</div></div>`;
    updateControls();
  }
  async function request(path, method, payload) {
    if (!enforceIdentity()) throw Object.assign(new Error('账号状态已变化，请重新打开模型设置。'), { code: 'account_changed' });
    const requestController = new AbortController(); controller = requestController;
    const captured = subject;
    const timeout = setTimeout(() => requestController.abort(), 25000);
    try {
      const response = await fetch(path, { method, signal: requestController.signal, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json', 'X-Flowline-Workspace-Owner': captured, ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }) });
      let result; try { result = await response.json(); } catch { throw new Error('服务返回了无法读取的结果，请重新读取配置后核对。'); }
      if (!response.ok) {
        const failure = Object.assign(new Error(typeof result?.error?.message === 'string' ? result.error.message.slice(0, 400) : '操作未完成，请稍后重试。'), { status: response.status, code: result?.error?.code });
        if (response.status === 429 && subject === captured && currentSubject() === captured && controller === requestController) {
          const seconds = Number(response.headers.get('Retry-After'));
          cooldownUntil = Date.now() + (Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 86400) : 30) * 1000;
        }
        throw failure;
      }
      return result;
    } finally { clearTimeout(timeout); if (controller === requestController) controller = null; }
  }
  function accept(value) {
    if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !value.personal || !value.default || typeof value.personal.hasApiKey !== 'boolean' || !['none', 'personal', 'default'].includes(value.source)) throw new Error('模型配置返回格式异常，请重新读取。');
    // Copy only documented public fields. A malformed server response must not
    // accidentally turn a secret field into form data or a rendered message.
    saved = { revision: value.revision, configured: value.configured === true, source: value.source, personal: { baseUrl: String(value.personal.baseUrl || ''), model: String(value.personal.model || ''), hasApiKey: value.personal.hasApiKey, enabled: value.personal.enabled === true }, default: { configured: value.default.configured === true, model: String(value.default.model || '') } };
  }
  function syncDraft() { draft = { mode: saved.source === 'default' && saved.default.configured ? 'default' : 'personal', baseUrl: saved.personal.baseUrl, model: saved.personal.model, apiKey: '' }; }
  async function load(keepDraft = false) {
    if (!owns() || busy || !enforceIdentity()) return;
    const ticket = epoch; busy = 'load'; error = ''; notice = ''; render();
    try {
      const data = await request('/api/model-settings', 'GET');
      if (!owns(ticket)) return;
      accept(data); if (!keepDraft) syncDraft();
      conflict = false; denied = false; notice = keepDraft ? '已读取最新配置，当前输入仍保留。请核对后再保存。' : '';
    } catch (failure) {
      if (!owns(ticket)) return;
      handleFailure(failure, false);
    } finally { if (owns(ticket)) { busy = ''; render(); } }
  }
  function handleFailure(failure, uncertain) {
    if ([401, 403].includes(failure.status) || failure.code === 'account_changed') {
      draft = emptyDraft(); saved = null; denied = true; error = '账号或访问权限已变化，未保存的密钥已清除。请重新登录或刷新账号后再试。';
    } else {
      error = failure.name === 'AbortError' ? '请求超时，请稍后重试。' : failure.message === 'Failed to fetch' ? '网络连接失败，请检查网络后重试。' : failure.message || '操作未完成，请重试。';
      if (failure.status === 409 || uncertain && !failure.status) { conflict = true; if (uncertain) error += ' 保存结果尚未确认，请读取最新配置后核对。'; }
    }
  }
  async function perform(action) {
    if (!owns() || busy || denied || !enforceIdentity() || !saved) return;
    if (conflict || action === 'test' && remaining()) return;
    let payload;
    try { payload = action === 'remove' ? { expectedRevision: saved.revision } : modelSettingsPayload(draft, saved); }
    catch (failure) { error = failure.message; notice = ''; render(); return; }
    if (action === 'remove' && !confirmDelete) return;
    const ticket = epoch; busy = action; error = ''; notice = ''; render();
    let returnAfterSave = false;
    try {
      const result = await request(action === 'test' ? '/api/model-settings/test' : '/api/model-settings', action === 'remove' ? 'DELETE' : action === 'test' ? 'POST' : 'PUT', payload);
      if (!owns(ticket)) return;
      if (action === 'test') {
        if (result?.ok !== true) throw new Error('连接测试未返回成功结果，请检查配置。');
        notice = '连接测试通过。当前填写内容尚未保存，点击保存后才会用于 AI 绘图。';
      } else {
        accept(result); syncDraft(); conflict = false; confirmDelete = false;
        notice = action === 'remove' ? '个人配置已删除。' : '模型配置已保存，后续 AI 操作将使用新配置。';
        returnAfterSave = action === 'save' && !!back;
      }
    } catch (failure) { if (owns(ticket)) handleFailure(failure, action !== 'test'); }
    finally { if (owns(ticket)) { busy = ''; render(); } }
    if (returnAfterSave && owns(ticket)) goBack();
  }
  function goBack() {
    if (busy) return;
    if (!enforceIdentity()) { closeModal?.(); return; }
    const callback = back; stop(); if (panel) panel.innerHTML = ''; panel = null;
    if (callback) callback(); else closeModal?.();
  }
  function show({ onBack } = {}) {
    stop(); subject = currentSubject(); back = typeof onBack === 'function' ? onBack : null;
    error = ''; notice = ''; denied = false; conflict = false; confirmDelete = false; cooldownUntil = 0;
    showModal(modalHeader('我的模型', '连接你自己的大模型服务，配置只对当前账号生效。') + '<div data-model-settings class="model-settings-panel"></div>', false);
    modal.classList.remove('ai-dialog', 'template-dialog'); modal.classList.add('model-settings-dialog');
    panel = content.querySelector('[data-model-settings]');
    if (!canConfigure(getAccount?.())) { denied = true; error = '请先登录并获准访问，再配置自己的模型。'; render(); return; }
    render(); void load();
  }
  content.addEventListener('input', event => {
    if (!owns() || busy || denied || conflict || !enforceIdentity()) return;
    if (['baseUrl', 'model', 'apiKey'].includes(event.target.name)) { draft[event.target.name] = event.target.value; error = ''; notice = ''; confirmDelete = false; panel.querySelectorAll('[data-model-feedback]').forEach(element => { element.hidden = true; }); }
  });
  content.addEventListener('change', event => {
    if (!owns() || busy || denied || conflict || !enforceIdentity()) return;
    if (event.target.name === 'mode' && ['personal', 'default'].includes(event.target.value)) {
      if (event.target.value === 'default' && !saved?.default.configured) return;
      draft.mode = event.target.value; error = ''; notice = ''; confirmDelete = false; render();
    }
  });
  content.addEventListener('submit', event => { if (owns() && event.target.matches?.('[data-model-form]')) { event.preventDefault(); void perform('save'); } });
  content.addEventListener('click', event => {
    if (!attached()) return;
    const control = event.target.closest('[data-model-action]'); if (!control || control.disabled) return;
    event.stopPropagation();
    if (control.dataset.modelAction === 'back') { goBack(); return; }
    if (!enforceIdentity() || busy) return;
    const action = control.dataset.modelAction;
    if (action === 'reload') void load(!!saved);
    else if (action === 'remove') { confirmDelete = true; render(); }
    else if (action === 'cancel-remove') { confirmDelete = false; render(); }
    else if (action === 'confirm-remove') void perform('remove');
    else if (['save', 'test'].includes(action)) void perform(action);
  });
  modal.addEventListener('close', reset);
  modal.addEventListener('cancel', reset);
  new MutationObserver(() => { if (panel && !attached()) reset(); }).observe(content, { childList: true });
  return { show, reset };
}
