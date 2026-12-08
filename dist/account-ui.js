const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const ROLE_LABELS = { owner: '管理员', member: '已获准访问', pending: '申请待审核', blocked: '访问已停用', visitor: '尚未申请' };
const MEMBER_LABELS = { pending: '待审批', member: '已批准', blocked: '已停用' };

function accountLink(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const url = new URL(value, window.location.href);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

/** Account controls have no workspace cache; the application owns all data/mode changes. */
export function installAccountUI({ getAccount, getMode, showModal, closeModal, modalHeader, toast, onUseLocal, onUseCloud, onImportLocal, onExportWorkspace, onRetrySave, hasPending, getSaveState, onAccountRefresh, onBeforeSignOut, onConfigureModel }) {
  const modal = document.querySelector('#modal');
  let panel = null, generation = 0, busy = '', error = '', notice = '';
  let members = [], membersLoaded = false, membersLoading = false, membersError = '', confirmation = null;
  let draft = { name: '', message: '' }, draftSubject = null, panelSubject = null;
  const controllers = new Set();
  const account = () => getAccount?.() ?? null;
  const cloud = () => getMode?.() === 'cloud';
  const pending = () => !!hasPending?.();
  const permitted = value => !!(value?.authenticated && !value.loading && !value.unavailable && value.allowed && ['owner', 'member'].includes(value.role));
  const owns = (ticket = generation, element = panel) => ticket === generation && !!element?.isConnected && modal?.open && document.querySelector('[data-account-panel]') === element;
  const button = (label, action, className = '', disabled = false) => `<button type="button" class="button ${className}" data-account-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;

  function stop() {
    generation++;
    for (const controller of controllers) controller.abort();
    controllers.clear(); panel = null; busy = ''; membersLoading = false;
  }
  modal?.addEventListener('close', stop);

  function updateEntry() {
    const value = account(), dirty = pending();
    const label = cloud() ? '云端空间' : '本地工作台';
    const detail = dirty ? '未保存' : value?.loading ? '正在确认账号' : value === null || value?.unavailable ? '账号暂不可用' : value?.authenticated ? (value.name || '已登录') : '登录 / 申请访问';
    document.querySelectorAll('[data-account-entry]').forEach(entry => {
      entry.querySelector('[data-account-mode]').textContent = label;
      entry.querySelector('[data-account-state]').textContent = detail;
      entry.querySelector('[data-account-avatar]').textContent = value?.authenticated ? [...(value.name || '我')][0] : '我';
      entry.classList.toggle('account-unsaved', dirty);
      entry.setAttribute('aria-label', `${label}，${detail}，打开账号与空间`);
      entry.title = `${label} · ${detail}`;
    });
  }

  function identityMarkup(value) {
    if (value?.loading) return '<div class="account-identity"><div><h3>正在确认登录状态…</h3><p>本地文件仍保存在当前浏览器。</p></div></div>';
    if (value === null || value?.unavailable) return `<div class="account-notice account-warning" role="status"><strong>暂时无法获取账号状态</strong><p>请检查网络后重试。本地文件仍可继续使用。</p>${onAccountRefresh ? button('重新获取账号', 'refresh', '', !!busy) : ''}</div>`;
    if (!value.authenticated) {
      const signIn = accountLink(value.signInUrl);
      return `<div class="account-identity"><span class="account-avatar-large" aria-hidden="true">我</span><div><h3>尚未登录</h3><p>登录后可申请私有云空间；本地绘图无需登录。</p></div>${signIn ? `<a class="button primary" href="${esc(signIn)}" target="_top" data-account-navigation="signin">登录账号</a>` : ''}</div>`;
    }
    const signOut = accountLink(value.signOutUrl);
    const local = value.authProvider === 'local';
    const passwordUrl = new URL('/auth?mode=password', window.location.href);
    if (local) { const current = new URL(window.location.href); passwordUrl.searchParams.set('return_to', current.pathname + current.search); }
    return `<div class="account-identity"><span class="account-avatar-large" aria-hidden="true">${esc([...(value.name || '我')][0])}</span><div><h3>${esc(value.name || '已登录账号')}</h3><span class="account-role account-role-${esc(value.role || 'visitor')}">${ROLE_LABELS[value.role] || '已登录'}</span>${local && value.email ? `<p class="account-help">${esc(value.email)}</p>` : ''}</div>${signOut ? `<a class="account-signout" href="${esc(signOut)}" target="_top" data-account-navigation="signout">退出登录</a>` : ''}</div>${local ? `<div class="account-space-actions"><a class="button" href="${esc(passwordUrl.href)}" target="_top" data-account-navigation="password">修改密码</a></div>` : ''}`;
  }

  function spacesMarkup(value) {
    const allowed = permitted(value), inCloud = cloud(), saveState = getSaveState?.();
    return `<section class="account-section" aria-labelledby="account-space-heading"><h3 id="account-space-heading">文件保存在哪里</h3><div class="account-spaces">
      <div class="account-space ${!inCloud ? 'account-space-current' : ''}"><div class="account-space-title"><strong>本地工作台</strong>${!inCloud ? '<span class="account-current">正在使用</span>' : ''}</div><p>文件保存在当前浏览器。换设备前，请先导出备份。</p>${button(!inCloud ? '当前工作台' : '切换到本地', 'local', 'full', !!busy || !inCloud || !onUseLocal)}</div>
      <div class="account-space ${inCloud ? 'account-space-current' : ''}"><div class="account-space-title"><strong>私有云空间</strong>${inCloud ? '<span class="account-current">正在使用</span>' : ''}</div><p>登录且获准访问后，文件保存到你的账号。每位用户拥有独立空间。</p>${allowed ? button(inCloud ? '当前空间' : '使用云端空间', 'cloud', 'full primary-soft', !!busy || inCloud || !onUseCloud) : `<span class="account-space-locked">${value?.role === 'blocked' ? '当前账号的云空间访问已停用' : value?.role === 'pending' ? '申请审核通过后可用' : '登录并获准访问后可用'}</span>`}</div>
      </div><p class="account-help">切换空间不会自动搬移文件。好友访问资格不代表可以查看彼此的文件。</p>
      ${pending() ? `<div class="account-notice account-warning"><strong>有修改尚未保存</strong><p>${saveState?.backupAvailable ? '本标签页已保留恢复草稿；关闭标签页前仍需保存成功或下载备份。' : '切换空间或退出前会先尝试保存，也可以先导出备份。'}</p>${onRetrySave ? button('重试保存', 'retry-save', 'primary-soft', !!busy) : ''}</div>` : ''}
      <div class="account-space-actions">${button(`导出${inCloud ? '云端' : '本地'}空间备份`, 'export', '', !!busy || !onExportWorkspace)}${allowed && inCloud ? button('导入本浏览器文件', 'import', 'primary-soft', !!busy || !onImportLocal) : ''}</div>
      ${allowed && inCloud ? '<p class="account-help">导入前会显示本浏览器的文件数量，由你确认后再添加到云空间。</p>' : ''}</section>`;
  }

  function requestMarkup(value) {
    if (!value?.authenticated || !['visitor', 'pending', 'blocked'].includes(value.role)) return '';
    if (value.role === 'blocked') return `<section class="account-section"><div class="account-section-heading"><h3>云空间访问已停用</h3>${onAccountRefresh ? button('刷新访问状态', 'refresh', '', !!busy) : ''}</div><p class="account-help">如需恢复，请联系站点管理员。你仍可使用本地工作台。</p></section>`;
    return `<section class="account-section"><div class="account-section-heading"><h3>${value.role === 'pending' ? '申请正在等待审核' : '申请使用云空间'}</h3>${value.role === 'pending' && onAccountRefresh ? button('刷新审核状态', 'refresh', '', !!busy) : ''}</div><p class="account-help">填写方便管理员辨认的称呼和说明。审核通过后，你可以使用自己的私有云空间。</p><form data-account-request class="account-request-form"><label class="field">你的称呼<input name="name" aria-label="申请称呼" maxlength="80" autocomplete="name" required value="${esc(draft.name)}" ${busy ? 'disabled' : ''}></label><label class="field">申请说明<span class="account-optional">选填，最多 500 字</span><textarea name="message" aria-label="申请说明" maxlength="500" rows="3" placeholder="例如：我是小林，想用来整理学习笔记。" ${busy ? 'disabled' : ''}>${esc(draft.message)}</textarea></label><div class="account-request-footer"><span class="account-help">管理员可看到你的称呼与申请说明。</span><button class="button primary" type="submit" ${busy ? 'disabled' : ''}>${busy === 'request' ? '正在提交…' : value.role === 'pending' ? '更新申请' : '提交申请'}</button></div></form></section>`;
  }

  function memberMarkup(member) {
    const status = member.status, name = member.name || '未填写称呼', subject = esc(member.subject);
    const confirming = confirmation === member.subject;
    const approve = `<button type="button" class="button primary-soft" data-account-member="member" data-subject="${subject}" ${busy || membersLoading ? 'disabled' : ''}>${status === 'blocked' ? '恢复访问' : '批准访问'}</button>`;
    const block = `<button type="button" class="button account-block" data-account-member="confirm-block" data-subject="${subject}" ${busy || membersLoading ? 'disabled' : ''}>${status === 'pending' ? '拒绝申请' : '停用访问'}</button>`;
    return `<li class="account-member"><div class="account-member-info"><div class="account-member-name"><strong>${esc(name)}</strong><span class="account-role account-role-${esc(status)}">${MEMBER_LABELS[status]}</span></div>${member.email ? `<p>${esc(member.email)}</p>` : ''}${member.message ? `<p>${esc(member.message)}</p>` : ''}</div><div class="account-member-actions">${status === 'pending' || status === 'blocked' ? approve : ''}${status !== 'blocked' ? block : ''}</div>${confirming ? `<div class="account-member-confirm"><p>${status === 'pending' ? '拒绝' : '停用'}「${esc(name)}」的云空间访问？此操作不会删除对方的文件。</p><div>${button('取消', 'cancel-block', '', !!busy)}<button type="button" class="button danger" data-account-member="blocked" data-subject="${subject}" ${busy ? 'disabled' : ''}>确认${status === 'pending' ? '拒绝' : '停用'}</button></div></div>` : ''}</li>`;
  }

  function membersMarkup(value) {
    if (!permitted(value) || value.role !== 'owner') return '';
    return `<section class="account-section account-members"><div class="account-section-heading"><h3>好友访问管理</h3>${button(membersLoading ? '刷新中…' : '刷新列表', 'members', '', !!busy || membersLoading)}</div><p class="account-help">这里只管理云空间访问资格，不会展示好友的文件。${value.authProvider === 'local' ? '注册会自动提交申请。邮箱尚未经邮件验证，请与本人核实身份后批准。' : '对方需先登录并提交申请。'}</p>${membersError ? `<div class="account-notice account-warning" role="alert">${esc(membersError)}</div>` : ''}${membersLoading && !membersLoaded ? '<p class="account-loading" role="status">正在读取申请与访问名单…</p>' : membersLoaded ? ['pending', 'member', 'blocked'].map(status => {
      const rows = members.filter(member => member.status === status && member.subject !== value.subject);
      return `<div class="account-member-group"><h4>${MEMBER_LABELS[status]}<span>${rows.length}</span></h4>${rows.length ? `<ul>${rows.map(memberMarkup).join('')}</ul>` : '<p class="account-empty">暂无记录</p>'}</div>`;
    }).join('') : ''}</section>`;
  }

  function render() {
    if (!owns()) return;
    const value = account();
    panel.innerHTML = `${identityMarkup(value)}${error ? `<div class="account-notice account-warning" role="alert">${esc(error)}</div>` : ''}${notice ? `<div class="account-notice" role="status">${esc(notice)}</div>` : ''}${spacesMarkup(value)}${permitted(value) && value.authProvider === 'local' && onConfigureModel ? `<section class="account-section account-model-settings"><div class="account-section-heading"><h3>AI 模型</h3>${button('我的模型', 'configure-model', 'primary-soft', !!busy)}</div><p class="account-help">连接你自己的模型服务，或使用此实例提供的默认模型。配置仅对当前账号生效。</p></section>` : ''}${requestMarkup(value)}${membersMarkup(value)}<p class="account-progress" role="status" aria-live="polite">${busy ? busy === 'member' ? '正在更新访问资格…' : busy === 'request' ? '正在提交申请…' : '正在处理，请稍候…' : ''}</p>`;
    panel.setAttribute('aria-busy', String(!!busy));
  }

  async function api(path, { method = 'GET', body } = {}) {
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await fetch(path, { method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal });
      let data;
      try { data = await response.json(); } catch { throw new Error('服务暂时没有返回有效结果，请稍后重试。'); }
      if (!response.ok) {
        const defaults = { 401: '登录已过期，请重新登录后再试。', 403: '当前账号没有这项操作权限。', 429: '操作过于频繁，请稍后再试。', 503: '账号服务暂时不可用，请稍后重试。' };
        const message = typeof data?.error?.message === 'string' ? data.error.message.slice(0, 300) : defaults[response.status] || '操作未完成，请稍后重试。';
        throw new Error(message);
      }
      return data;
    } catch (failure) {
      if (failure.name === 'AbortError') throw new Error('请求超时，请稍后重试。');
      if (failure instanceof TypeError) throw new Error('网络连接失败，请检查网络后重试。');
      throw failure;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }

  async function loadMembers() {
    const value = account();
    if (!owns() || !permitted(value) || value.role !== 'owner' || membersLoading) return;
    const ticket = generation, element = panel;
    membersLoading = true; membersError = ''; render();
    try {
      const data = await api('/api/admin/members');
      if (!owns(ticket, element)) return;
      if (!Array.isArray(data?.members)) throw new Error('访问名单格式异常，请重试刷新。');
      members = data.members.filter(member => member && typeof member.subject === 'string' && ['pending', 'member', 'blocked'].includes(member.status));
      membersLoaded = true;
    } catch (failure) { if (owns(ticket, element)) membersError = failure.message || '访问名单读取失败，请重试。'; }
    finally { if (owns(ticket, element)) { membersLoading = false; render(); } }
  }

  async function run(action, handler, success = '') {
    if (!owns() || busy || typeof handler !== 'function') return false;
    const ticket = generation, element = panel;
    busy = action; error = ''; notice = ''; render();
    try {
      const result = await handler();
      if (!owns(ticket, element)) return false;
      if (result === false) { error = '操作未完成，当前空间保持不变。请查看保存状态后重试。'; return false; }
      if (success) notice = success;
      return true;
    } catch (failure) { if (owns(ticket, element)) error = failure?.message || '操作未完成，请稍后重试。'; return false; }
    finally { if (owns(ticket, element)) { busy = ''; updateEntry(); render(); } }
  }

  async function submitRequest(event) {
    event.preventDefault();
    if (busy) return;
    const name = draft.name.trim(), message = draft.message.trim();
    if (!name || name.length > 80 || message.length > 500) { error = '请填写 1 至 80 字的称呼，申请说明不超过 500 字。'; render(); return; }
    await run('request', async () => {
      const ticket = generation, element = panel;
      const nextAccount = await api('/api/access/request', { method: 'POST', body: { name, message } });
      if (!owns(ticket, element)) return false;
      try { await onAccountRefresh?.(nextAccount); }
      catch { throw new Error('申请已提交，但账号状态刷新失败。请稍后重新打开账号面板确认。'); }
      return true;
    }, '申请已提交。你可以继续使用本地工作台，稍后刷新账号查看审核结果。');
  }

  async function changeMember(subject, status) {
    const current = members.find(member => member.subject === subject);
    if (!permitted(account()) || account().role !== 'owner' || membersLoading || !current || !['member', 'blocked'].includes(status) || (status === 'blocked' && confirmation !== subject)) return;
    const changed = await run('member', async () => {
      const ticket = generation, element = panel;
      const result = await api('/api/admin/members', { method: 'PATCH', body: { subject, status } });
      if (!owns(ticket, element)) return false;
      if (result?.member?.subject === subject && ['pending', 'member', 'blocked'].includes(result.member.status)) members = members.map(member => member.subject === subject ? result.member : member);
      confirmation = null;
      return true;
    }, status === 'member' ? '已批准云空间访问。' : '已停用云空间访问，对方的文件未删除。');
    if (changed && owns()) await loadMembers();
  }

  async function navigate(event, link) {
    if (busy) { event.preventDefault(); return; }
    const destination = accountLink(link.href), managesIdentity = ['signout', 'password'].includes(link.dataset.accountNavigation);
    if (!destination) { event.preventDefault(); return; }
    if (managesIdentity || pending()) {
      event.preventDefault();
      const ready = await run('navigation', onBeforeSignOut || (() => !pending()));
      if (!ready || !owns()) return;
      try { window.top.location.href = destination; }
      catch { error = '无法完成页面跳转，请在独立浏览器页面打开本站后重试。'; render(); }
    }
    // Otherwise preserve the trusted link's native top-level navigation.
  }

  function show() {
    stop(); error = ''; notice = ''; members = []; membersLoaded = false; membersError = ''; confirmation = null;
    const value = account(), subject = value?.subject || null;
    panelSubject = subject;
    if (draftSubject !== subject) { draft = { name: value?.name || '', message: '' }; draftSubject = subject; }
    showModal(modalHeader('账号与空间', '本地工作台与私有云空间，各自保存你的文件。') + '<div class="account-panel" data-account-panel></div>', false);
    panel = document.querySelector('[data-account-panel]');
    panel.addEventListener('input', event => { if (event.target.closest('[data-account-request]') && ['name', 'message'].includes(event.target.name)) draft[event.target.name] = event.target.value; });
    panel.addEventListener('submit', submitRequest);
    panel.addEventListener('click', event => {
      const navigation = event.target.closest('[data-account-navigation]');
      if (navigation) { void navigate(event, navigation); return; }
      const member = event.target.closest('[data-account-member]');
      if (member && !member.disabled && !busy && !membersLoading) {
        if (member.dataset.accountMember === 'confirm-block') { confirmation = member.dataset.subject; render(); }
        else void changeMember(member.dataset.subject, member.dataset.accountMember);
        return;
      }
      const control = event.target.closest('[data-account-action]');
      if (!control || control.disabled || busy) return;
      const action = control.dataset.accountAction;
      if (action === 'configure-model') { if (permitted(account()) && account().authProvider === 'local') onConfigureModel?.(); return; }
      if (action === 'members') { void loadMembers(); return; }
      if (action === 'cancel-block') { confirmation = null; render(); return; }
      const hooks = { local: onUseLocal, cloud: onUseCloud, import: onImportLocal, export: onExportWorkspace, 'retry-save': onRetrySave, refresh: onAccountRefresh };
      void run(action, hooks[action]);
    });
    render(); updateEntry();
    if (permitted(value) && value.role === 'owner') void loadMembers();
  }

  function update() {
    updateEntry();
    if (!owns()) return;
    const value = account(), subject = value?.subject || null;
    if (subject !== panelSubject) {
      // A late response from another identity must never populate this panel.
      generation++;
      for (const controller of controllers) controller.abort();
      controllers.clear(); busy = ''; error = ''; notice = ''; confirmation = null;
      members = []; membersLoaded = false; membersLoading = false; membersError = '';
      panelSubject = subject; draftSubject = subject; draft = { name: value?.name || '', message: '' };
    }
    render();
    if (permitted(value) && value.role === 'owner' && !membersLoaded && !membersLoading) void loadMembers();
  }
  updateEntry();
  return { show, update };
}
