import { createGraphClipboard } from './graph-clipboard.js';
/** Auth redirects are limited to application paths, including shared-document links. */
export function safeReturnTo(value, origin) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020\u007f]/.test(value)) return '/';
  try {
    const url = new URL(value, origin);
    if (url.origin !== origin || /^\/(?:auth|login|logout)(?:\/|$)/i.test(url.pathname) || url.pathname.startsWith('/api/')) return '/';
    return url.pathname + url.search + url.hash;
  } catch { return '/'; }
}

export function installAuthPage({ document, window, fetch: request = globalThis.fetch }) {
  const ids = ['card', 'kicker', 'title', 'description', 'error', 'notice', 'toast', 'back', 'form', 'submit', 'switch', 'actions', 'continue', 'login', 'retry', 'progress'];
  const el = Object.fromEntries(ids.map(id => [id, document.getElementById(`auth-${id}`)]));
  const fieldNames = ['token', 'name', 'email', 'currentPassword', 'password', 'confirmPassword'];
  const fields = Object.fromEntries(fieldNames.map(name => [name, document.getElementById(`auth-${name}`)]));
  const params = new URLSearchParams(window.location.search);
  const returnTo = safeReturnTo(params.get('return_to'), window.location.origin);
  const modes = new Set(['login', 'register', 'password', 'logout']);
  let mode = modes.has(params.get('mode')) ? params.get('mode') : 'login';
  let status = null, account = null, busy = false, generation = 0;
  let logoutNoticePending = params.get('notice') === 'logged-out';
  const loginPath = notice => {
    const query = new URLSearchParams();
    if (returnTo !== '/') query.set('return_to', returnTo);
    if (notice) query.set('notice', notice);
    return '/auth' + (query.size ? '?' + query : '');
  };
  const title = {
    setup: ['初次见面', '创建管理员账号', '完成初始化后，就可以邀请好友注册使用。'],
    login: ['欢迎回来', '登录你的空间', '继续整理灵感，接着上次的进度创作。'],
    register: ['建立自己的空间', '注册 Flowline 账号', '使用邮箱和密码登录，不需要第三方账号。'],
    password: ['账号安全', '修改登录密码', '修改成功后，其他设备上的登录将失效。'],
    logout: ['账号安全', '确认退出登录', '退出不会删除已保存的文件，也不会退出其他设备。'],
  };
  function message(key, text) { el[key].textContent = text || ''; el[key].hidden = !text; }
  function consumeLogoutNotice() {
    if (!logoutNoticePending) return;
    logoutNoticePending = false;
    params.delete('notice');
    const query = new URLSearchParams();
    if (mode !== 'login') query.set('mode', mode);
    if (returnTo !== '/') query.set('return_to', returnTo);
    window.history?.replaceState(null, '', '/auth' + (query.size ? '?' + query : ''));
    message('toast', '已退出登录');
    window.setTimeout(() => message('toast', ''), 2000);
  }
  function showFields(names) {
    for (const name of fieldNames) {
      const visible = names.includes(name);
      document.querySelector(`[data-field="${name}"]`).hidden = !visible;
      fields[name].required = visible;
      fields[name].disabled = !visible;
    }
  }
  function setBusy(value, progress = '') {
    busy = value;
    el.card.setAttribute('aria-busy', String(value));
    el.submit.disabled = value;
    el.retry.disabled = value;
    document.getElementById('switch-button').disabled = value;
    // Keep form values mounted throughout requests, including rejected writes.
    for (const name of fieldNames) fields[name].readOnly = value;
    el.progress.textContent = progress;
  }
  function setPasswordVisible(visible) {
    fields.password.type = visible ? 'text' : 'password';
    const control = document.getElementById('password-visibility');
    const label = visible ? '隐藏密码' : '显示密码';
    control.setAttribute('aria-label', label);
    control.setAttribute('title', label);
    control.setAttribute('aria-pressed', String(visible));
  }
  function render() {
    const [kicker, heading, description] = title[mode];
    el.kicker.textContent = kicker; el.title.textContent = heading; el.description.textContent = description;
    el.kicker.hidden = ['login', 'register'].includes(mode);
    document.title = `${heading} · Flowline 流线`;
    el.back.hidden = !(account?.authenticated ?? status?.authenticated);
    el.form.hidden = false; el.actions.hidden = true; el.retry.hidden = true;
    el.switch.hidden = !['login', 'register'].includes(mode) || !status?.registrationOpen;
    document.getElementById('switch-description').textContent = mode === 'login' ? '还没有账号？' : '已经有账号？';
    document.getElementById('switch-button').textContent = mode === 'login' ? '注册账号' : '登录账号';
    document.getElementById('setup-help').hidden = mode !== 'setup';
    document.getElementById('password-help').hidden = mode === 'login';
    document.getElementById('password-label').textContent = mode === 'password' ? '新密码' : '密码';
    fields.password.autocomplete = mode === 'login' ? 'current-password' : 'new-password';
    fields.password.minLength = mode === 'login' ? 1 : 12;
    fields.confirmPassword.minLength = 12;
    setPasswordVisible(false);
    showFields(mode === 'setup' ? ['token', 'name', 'email', 'password', 'confirmPassword'] : mode === 'register' ? ['name', 'email', 'password', 'confirmPassword'] : mode === 'password' ? ['currentPassword', 'password', 'confirmPassword'] : mode === 'login' ? ['email', 'password'] : []);
    el.submit.textContent = { setup: '创建管理员并进入', login: '登录', register: '创建账号', password: '更新密码', logout: '确认退出登录' }[mode];
    if (mode === 'logout' && account?.authenticated) el.description.textContent = `即将退出 ${account.name || account.email || '当前账号'}。已保存的文件会保留在你的账号中。`;
  }
  async function api(path, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await request(path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal });
      let data;
      try { data = await response.json(); } catch { throw new Error('账号服务暂时没有返回有效结果，请稍后再试。'); }
      if (!response.ok) throw Object.assign(new Error(typeof data?.error?.message === 'string' ? data.error.message.slice(0, 300) : '操作未完成，请稍后重试。'), { status: response.status, code: data?.error?.code });
      return data;
    } catch (error) {
      if (error.name === 'AbortError') throw new Error('请求超时，操作可能已经完成。请重试登录，或刷新页面确认账号状态。');
      if (error instanceof TypeError) throw new Error('无法连接账号服务，请检查网络后重试。');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  function success(heading, description, { login = false, continueLabel = '进入工作台' } = {}) {
    el.title.textContent = heading; el.description.textContent = description;
    document.title = `${heading} · Flowline 流线`;
    el.form.hidden = true; el.switch.hidden = true; el.actions.hidden = false;
    document.getElementById('setup-help').hidden = true;
    el.continue.href = returnTo; el.continue.textContent = continueLabel; el.login.hidden = !login; el.login.href = loginPath();
    el.title.focus();
    for (const field of Object.values(fields)) field.value = '';
  }
  async function initialize() {
    const ticket = ++generation;
    message('error', ''); message('notice', ''); setBusy(true, '正在确认账号状态…');
    account = null; el.back.hidden = true;
    el.form.hidden = true; el.actions.hidden = true; el.retry.hidden = true;
    consumeLogoutNotice();
    try {
      const nextStatus = await api('/api/auth/status');
      if (ticket !== generation) return;
      if (typeof nextStatus?.setupRequired !== 'boolean' || typeof nextStatus?.registrationOpen !== 'boolean') throw new Error('账号服务状态异常，请重试。');
      status = nextStatus;
      if (status.setupRequired) mode = 'setup';
      else if (mode === 'setup') mode = 'login';
      if (mode === 'register' && !status.registrationOpen) mode = 'login';
      if (['password', 'logout'].includes(mode)) {
        account = await api('/api/account');
        if (ticket !== generation) return;
        if (!account?.authenticated) {
          const wasPassword = mode === 'password';
          mode = 'login'; render();
          window.history?.replaceState(null, '', loginPath());
          if (wasPassword) message('notice', '请先登录，再修改密码。');
          return;
        }
      }
      render();
    } catch (error) {
      if (ticket !== generation) return;
      el.title.textContent = '暂时无法连接账号服务';
      el.description.textContent = '重新连接账号服务后，即可继续登录或注册。';
      message('error', error.message); el.retry.hidden = false;
    } finally { if (ticket === generation) setBusy(false); }
  }
  async function submit(event) {
    event.preventDefault();
    if (busy || !status || !el.form.reportValidity()) return;
    message('error', ''); message('notice', '');
    if (['setup', 'register', 'password'].includes(mode) && fields.password.value !== fields.confirmPassword.value) {
      message('error', '两次输入的密码不一致，请检查后重试。'); fields.confirmPassword.focus(); return;
    }
    let body;
    if (mode === 'logout') body = {};
    else if (mode === 'password') body = { currentPassword: fields.currentPassword.value, newPassword: fields.password.value };
    else body = { email: fields.email.value.trim(), password: fields.password.value, ...(['register', 'setup'].includes(mode) ? { name: fields.name.value.trim() } : {}), ...(mode === 'setup' ? { token: fields.token.value.trim() } : {}) };
    setBusy(true, '正在处理，请稍候…');
    try {
      const result = await api(`/api/auth/${mode}`, body);
      if (result?.ok !== true) throw new Error('账号服务没有确认操作完成，请刷新后检查登录状态。');
      if (mode === 'password') success('密码已更新', '其他设备的登录已失效，当前设备可以继续使用。');
      else if (mode === 'logout') {createGraphClipboard({getSubject:()=>account?.subject}).clear();window.location.replace(loginPath('logged-out'));}
      else window.location.assign(returnTo);
    } catch (error) {
      if (mode === 'password' && ((error.status === 401 && error.code === 'unauthorized') || (error.status === 409 && error.code === 'account_changed'))) {
        const email = account?.email;
        account = null; status = { ...status, authenticated: false }; mode = 'login';
        fields.currentPassword.value = ''; fields.password.value = ''; fields.confirmPassword.value = '';
        if (email) fields.email.value = email;
        render(); window.history?.replaceState(null, '', loginPath());
        message('notice', '登录状态已变化，请重新登录。'); fields.email.focus();
      } else { message('error', error.message); el.error.focus?.(); }
    }
    finally { setBusy(false); }
  }
  el.form.addEventListener('submit', submit);
  el.retry.addEventListener('click', initialize);
  document.getElementById('switch-button').addEventListener('click', () => {
    if (busy || !status?.registrationOpen) return;
    mode = mode === 'login' ? 'register' : 'login';
    fields.password.value = ''; fields.confirmPassword.value = '';
    message('error', ''); message('notice', ''); render(); el.title.focus();
  });
  document.getElementById('password-visibility').addEventListener('click', () => setPasswordVisible(fields.password.type === 'password'));
  return { ready: initialize(), retry: initialize };
}

if (typeof document !== 'undefined' && document.getElementById('auth-form')) installAuthPage({ document, window });
