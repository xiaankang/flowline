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
export function installAccountUI({ getAccount, getMode, showModal, closeModal, modalHeader, toast, onImportLocal, onExportWorkspace, onRetrySave, hasPending, getSaveState, onAccountRefresh, onBeforeSignOut, onSignedOut, onConfigureModel }) {
  const modal = document.querySelector('#modal');
  let panel = null, generation = 0, busy = '', error = '', notice = '';
  let members = [], membersLoaded = false, membersLoading = false, membersError = '', confirmation = null;
  let draft = { name: '', message: '' }, draftSubject = null, panelSubject = null;
  const expanded = new Set();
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
    const label = value?.authenticated ? (value.name || '我的账号') : '登录 / 注册';
    const detail = dirty ? '未保存' : value?.loading ? '正在确认账号' : value === null || value?.unavailable ? '账号暂不可用' : value?.authenticated ? '账号设置' : '登录后管理作品';
    document.querySelectorAll('[data-account-entry]').forEach(entry => {
      entry.querySelector('[data-account-mode]').textContent = label;
      entry.querySelector('[data-account-state]').textContent = detail;
      entry.querySelector('[data-account-avatar]').textContent = value?.authenticated ? [...(value.name || '我')][0] : '我';
      entry.classList.toggle('account-unsaved', dirty);
      entry.setAttribute('aria-label', value?.authenticated ? `${label}，${detail}，打开账号设置` : value?.authenticated === false && !value.unavailable ? '登录或注册' : '查看账号状态');
      entry.title = `${label} · ${detail}`;
    });
  }

  function identityMarkup(value) {
    if (value?.loading) return '<div class="account-identity"><div><h3>正在确认登录状态…</h3><p>本地文件仍保存在当前浏览器。</p></div></div>';
    if (value === null || value?.unavailable) return `<div class="account-notice account-warning" role="status"><strong>暂时无法获取账号状态</strong><p>请检查网络后重试，已保存的作品不会受到影响。</p>${onAccountRefresh ? button('重新获取账号', 'refresh', '', !!busy) : ''}</div>`;
    if (!value.authenticated) {
      const signIn = accountLink(value.signInUrl);
      return `<div class="account-identity"><span class="account-avatar-large" aria-hidden="true">我</span><div><h3>尚未登录</h3><p>登录后继续管理你的作品。</p></div>${signIn ? `<a class="button primary" href="${esc(signIn)}" target="_top" data-account-navigation="signin">登录账号</a>` : ''}</div>`;
    }
    const signOut = accountLink(value.signOutUrl);
    const local = value.authProvider === 'local';
    const passwordUrl = new URL('/auth?mode=password', window.location.href);
    if (local) { const current = new URL(window.location.href); passwordUrl.searchParams.set('return_to', current.pathname + current.search); }
    return `<div class="account-identity"><span class="account-avatar-large" aria-hidden="true">${esc([...(value.name || '我')][0])}</span><div><h3>${esc(value.name || '已登录账号')}</h3>${local && value.email ? `<p class="account-help">${esc(value.email)}</p>` : ''}<span class="account-role account-role-${esc(value.role || 'visitor')}">${local&&value.role==='member'?'普通成员':ROLE_LABELS[value.role] || '已登录'}</span></div></div><div class="account-profile-actions">${local ? `<a class="button" href="${esc(passwordUrl.href)}" target="_top" data-account-navigation="password">修改密码</a>` : ''}${signOut ? `<a class="button account-signout" href="${esc(signOut)}" target="_top" data-account-navigation="signout">退出登录</a>` : ''}</div>`;
  }

  function spacesMarkup(value) {
    if(!permitted(value))return '';
    return `<details class="account-section account-details" data-account-section="storage" ${expanded.has('storage') ? 'open' : ''}><summary>文件存储与备份<span>保存在账号中</span></summary><div class="account-details-body"><p class="account-help">作品保存在当前账号，仅自己可见，需要协作时再分享。</p>
      <div class="account-space-actions">${button('导出全部作品备份', 'export', '', !!busy || !onExportWorkspace)}${button('导入本浏览器旧作品', 'import', '', !!busy || !onImportLocal)}</div>
      <p class="account-help">旧版本保存在浏览器中的作品不会自动导入。导入前会显示数量并请你确认，原件会保留。</p></div></details>`;
  }

  function saveWarning() {
    if (!pending()) return '';
    return `<div class="account-notice account-warning"><strong>有修改尚未保存</strong><p>${getSaveState?.()?.backupAvailable ? '本标签页已保留恢复草稿；关闭标签页前仍需保存成功或下载备份。' : '退出前会先尝试保存，也可以先导出备份。'}</p>${onRetrySave ? button('重试保存', 'retry-save', 'primary-soft', !!busy) : ''}${button('下载备份', 'export', '', !!busy || !onExportWorkspace)}</div>`;
  }

  function requestMarkup(value) {
    if (!value?.authenticated || !['visitor', 'pending', 'blocked'].includes(value.role)) return '';
    if (value.role === 'blocked') return `<section class="account-section"><div class="account-section-heading"><h3>账号已停用</h3>${onAccountRefresh ? button('刷新访问状态', 'refresh', '', !!busy) : ''}</div><p class="account-help">如需恢复，请联系站点管理员。</p></section>`;
    if(value.authProvider==='local')return `<section class="account-section"><h3>账号状态需要刷新</h3><p class="account-help">注册后即可开始创作，请刷新账号状态后重试。</p>${onAccountRefresh ? button('刷新账号状态', 'refresh', '', !!busy) : ''}</section>`;
    return `<section class="account-section"><div class="account-section-heading"><h3>${value.role === 'pending' ? '申请正在等待审核' : '申请使用账号功能'}</h3>${value.role === 'pending' && onAccountRefresh ? button('查看审核结果', 'refresh', '', !!busy) : ''}</div><p class="account-help">${value.role === 'pending' ? '申请已提交，无需重复申请。管理员批准后即可使用账号存储、AI 和协作。' : '告诉管理员你是谁，批准后即可使用账号存储、AI 和协作。'}</p><details class="account-details account-request-details" data-account-section="request" ${expanded.has('request') || value.role === 'visitor' ? 'open' : ''}><summary>${value.role === 'pending' ? '补充申请说明' : '填写申请'}</summary><form data-account-request class="account-request-form"><label class="field">你的称呼<input name="name" aria-label="申请称呼" maxlength="80" autocomplete="name" required value="${esc(draft.name)}" ${busy ? 'disabled' : ''}></label><label class="field">申请说明<span class="account-optional">选填，最多 500 字</span><textarea name="message" aria-label="申请说明" maxlength="500" rows="3" placeholder="例如：我是小林，想用来整理学习笔记。" ${busy ? 'disabled' : ''}>${esc(draft.message)}</textarea></label><div class="account-request-footer"><span class="account-help">管理员可看到你的称呼与申请说明。</span><button class="button primary" type="submit" ${busy ? 'disabled' : ''}>${busy === 'request' ? '正在提交…' : value.role === 'pending' ? '更新申请' : '提交申请'}</button></div></form></details></section>`;
  }

  function memberMarkup(member) {
    const status = member.status, name = member.name || '未填写称呼', subject = esc(member.subject);
    const confirming = confirmation === member.subject;
    const approve = `<button type="button" class="button primary-soft" data-account-member="member" data-subject="${subject}" ${busy || membersLoading ? 'disabled' : ''}>${status === 'blocked' ? '恢复访问' : '批准访问'}</button>`;
    const block = `<button type="button" class="button account-block" data-account-member="confirm-block" data-subject="${subject}" ${busy || membersLoading ? 'disabled' : ''}>${status === 'pending' ? '拒绝申请' : '停用访问'}</button>`;
    return `<li class="account-member"><div class="account-member-info"><div class="account-member-name"><strong>${esc(name)}</strong><span class="account-role account-role-${esc(status)}">${account()?.authProvider==='local'&&status==='member'?'正常使用':MEMBER_LABELS[status]}</span></div>${member.email ? `<p>${esc(member.email)}</p>` : ''}${member.message ? `<p>${esc(member.message)}</p>` : ''}</div><div class="account-member-actions">${status === 'pending' || status === 'blocked' ? approve : ''}${status !== 'blocked' ? block : ''}</div>${confirming ? `<div class="account-member-confirm"><p>${status === 'pending' ? '拒绝' : '停用'}「${esc(name)}」的云空间访问？此操作不会删除对方的文件。</p><div>${button('取消', 'cancel-block', '', !!busy)}<button type="button" class="button danger" data-account-member="blocked" data-subject="${subject}" ${busy ? 'disabled' : ''}>确认${status === 'pending' ? '拒绝' : '停用'}</button></div></div>` : ''}</li>`;
  }

  function membersMarkup(value) {
    if (!permitted(value) || value.role !== 'owner') return '';
    const local=value.authProvider==='local',statuses=local?['member','blocked']:['pending','member','blocked'];
    return `<details class="account-section account-details account-members" data-account-section="members" ${expanded.has('members') ? 'open' : ''}><summary>成员管理${membersLoaded ? `<span>${local?members.length+' 位成员':members.filter(member => member.status === 'pending').length+' 个待审批'}</span>` : ''}</summary><div class="account-details-body"><div class="account-section-heading"><h3>${local?'账号与访问权限':'注册申请与访问权限'}</h3>${button(membersLoading ? '刷新中…' : '刷新列表', 'members', '', !!busy || membersLoading)}</div><p class="account-help">${local ? '注册后即可使用。成员各自管理作品，不会自动共享文件。邮箱尚未经邮件验证，请按需核实身份。' : '对方需先登录并提交申请。批准后各自管理作品，不会自动共享文件。'}</p>${membersError ? `<div class="account-notice account-warning" role="alert">${esc(membersError)}</div>` : ''}${membersLoading && !membersLoaded ? '<p class="account-loading" role="status">正在读取成员名单…</p>' : membersLoaded ? statuses.map(status => {
      const rows = members.filter(member => member.status === status && member.subject !== value.subject);
      return `<div class="account-member-group"><h4>${local&&status==='member'?'正常使用':MEMBER_LABELS[status]}<span>${rows.length}</span></h4>${rows.length ? `<ul>${rows.map(memberMarkup).join('')}</ul>` : '<p class="account-empty">暂无记录</p>'}</div>`;
    }).join('') : ''}</div></details>`;
  }

  function render() {
    if (!owns()) return;
    for (const section of panel.querySelectorAll?.('[data-account-section]') || []) {
      if (section.open) expanded.add(section.dataset.accountSection); else expanded.delete(section.dataset.accountSection);
    }
    const value = account();
    panel.innerHTML = `${identityMarkup(value)}${error ? `<div class="account-notice account-warning" role="alert">${esc(error)}</div>` : ''}${notice ? `<div class="account-notice" role="status">${esc(notice)}</div>` : ''}${saveWarning()}${requestMarkup(value)}${permitted(value) && value.authProvider === 'local' && onConfigureModel ? `<section class="account-section account-model-settings"><div class="account-section-heading"><div><h3>AI 模型</h3><p class="account-help">选择自己的模型服务或站点默认模型。</p></div>${button('我的模型', 'configure-model', 'primary-soft', !!busy)}</div></section>` : ''}${spacesMarkup(value)}${membersMarkup(value)}<p class="account-progress" role="status" aria-live="polite">${busy ? busy === 'member' ? '正在更新访问资格…' : busy === 'request' ? '正在提交申请…' : '正在处理，请稍候…' : ''}</p>`;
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
    }, status === 'member' ? account()?.authProvider==='local'?'已恢复账号访问。':'已批准云空间访问。' : '已停用账号访问，对方的文件未删除。');
    if (changed && owns()) await loadMembers();
  }

  async function navigate(event, link) {
    if (busy) { event.preventDefault(); return; }
    const destination = accountLink(link.href), managesIdentity = ['signin', 'signout', 'password'].includes(link.dataset.accountNavigation);
    if (!destination) { event.preventDefault(); return; }
    if (managesIdentity || pending()) {
      event.preventDefault();
      const subject = account()?.subject, ticket = generation;
      const ready = await run('navigation', async () => {
        if (await (onBeforeSignOut?.() ?? !pending()) === false) return false;
        if (!owns(ticket) || account()?.subject !== subject) return false;
        if (link.dataset.accountNavigation === 'signout' && account()?.authProvider === 'local') {
          const result = await api('/api/auth/logout', { method: 'POST', body: {} });
          if (result?.ok !== true) throw new Error('退出未完成，请重试。');
          onSignedOut?.(subject);
        }
        return true;
      });
      if (!ready || !owns()) return;
      try {
        if (link.dataset.accountNavigation === 'signout' && account()?.authProvider === 'local') window.top.location.replace('/auth?notice=logged-out');
        else window.top.location.href = destination;
      }
      catch { error = '无法完成页面跳转，请在独立浏览器页面打开本站后重试。'; render(); }
    }
    // Otherwise preserve the trusted link's native top-level navigation.
  }

  async function signIn(destination) {
    const ticket = generation, subject = account()?.subject;
    const current = () => ticket === generation && account()?.subject === subject && account()?.authenticated === false;
    busy = 'navigation'; updateEntry();
    try {
      const ready = await (onBeforeSignOut?.() ?? !pending());
      if (!current()) return;
      if (ready === false) throw new Error('当前修改尚未保存，请先重试保存或下载备份。');
      window.top.location.href = destination;
    } catch (failure) {
      if (!current()) return;
      show({ forcePanel: true }); error = failure.message || '无法打开登录页，请重试。'; render();
    } finally { if (ticket === generation) { busy = ''; updateEntry(); } }
  }

  function show({ forcePanel = false } = {}) {
    stop(); error = ''; notice = ''; members = []; membersLoaded = false; membersError = ''; confirmation = null;
    const value = account(), subject = value?.subject || null;
    const signInUrl = value?.authenticated === false && !value.loading && !value.unavailable ? accountLink(value.signInUrl) : '';
    if (signInUrl && !forcePanel) { void signIn(signInUrl); return; }
    expanded.clear();
    panelSubject = subject;
    if (draftSubject !== subject) { draft = { name: value?.name || '', message: '' }; draftSubject = subject; }
    showModal(modalHeader('账号设置', '') + '<div class="account-panel" data-account-panel></div>', false);
    panel = document.querySelector('[data-account-panel]');
    panel.addEventListener('toggle', event => {
      const name = event.target.dataset?.accountSection;
      if (!name || !owns() || !event.target.isConnected) return;
      if (event.target.open) expanded.add(name); else expanded.delete(name);
    }, true);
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
      const hooks = { import: onImportLocal, export: onExportWorkspace, 'retry-save': onRetrySave, refresh: onAccountRefresh };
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
      expanded.clear();
      panelSubject = subject; draftSubject = subject; draft = { name: value?.name || '', message: '' };
    }
    render();
    if (permitted(value) && value.role === 'owner' && !membersLoaded && !membersLoading) void loadMembers();
  }
  updateEntry();
  return { show, update };
}
