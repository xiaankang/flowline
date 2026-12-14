const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const ROLES = { owner: '所有者', editor: '可编辑', viewer: '仅查看' };
const STATES = { loading: '正在连接', synced: '已同步', pending: '有修改待同步', syncing: '正在同步', reconnecting: '正在重新连接', offline: '离线，改动尚未同步', error: '同步遇到问题', paused: '同步已暂停' };
const messageOf = error => typeof error === 'string' ? error : error?.message || '';

export function installCollabUI({ getAccount, getRoomState, getDoc, showModal, closeModal, modalHeader, toast, onCreate, onOpen, onLeave, onRetry, onRecoverCopy, onExportRecovery, onOpenAccount, onHistory, onTrash, onDelete }) {
  const modal = document.querySelector('#modal'), bar = document.querySelector('#collab-bar');
  const personal = document.documentElement?.hasAttribute('data-flowline-personal');
  let panel = null, epoch = 0, view = 'create', panelScope = '', panelRole = '', busy = '', loading = false, error = '', notice = '';
  let rooms = [], members = [], loaded = false, removeSubject = null, linkFallback = false, barMarkup = '', liveMarkupCache = '';
  let draft = { name: '', email: '', role: 'editor' }, roleDrafts = new Map(), recoveryExpanded = false;
  const controllers = new Set();
  const account = () => getAccount?.() ?? null;
  const room = () => getRoomState?.() ?? null;
  const allowed = () => !!(account()?.authenticated && account()?.allowed && !account()?.loading && !account()?.unavailable);
  const scope = () => `${account()?.subject || ''}\n${room()?.id || ''}`;
  const owns = (ticket = epoch, element = panel, identity = panelScope) => ticket === epoch && identity === scope() && !!element?.isConnected && modal?.open && document.querySelector('[data-collab-panel]') === element;
  const isOwner = () => allowed() && room()?.role === 'owner';
  const button = (label, action, style = '', disabled = false) => `<button type="button" class="button ${style}" data-collab-action="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  const roomPath = id => `/api/collab/rooms/${encodeURIComponent(id)}`;
  const roomLink = () => !personal && room()?.id ? `${window.location.origin}/?collab=${encodeURIComponent(room().id)}` : '';
  const syncLabel = current => current.hasPending && current.syncState === 'synced' ? STATES.pending : STATES[current.syncState] || '正在确认同步状态';
  const needsRecovery = current => !!current && (!!current.hasPending || !!messageOf(current.error) || ['error', 'offline', 'paused'].includes(current.syncState));

  function stopPanel() {
    epoch++; for (const controller of controllers) controller.abort(); controllers.clear();
    panel = null; busy = ''; loading = false;
  }
  // close is queued by the browser. Creation may already have reopened the
  // shared dialog for invitations before that previous close event arrives.
  modal?.addEventListener('close', () => { if (!modal.open) stopPanel(); });

  function peersMarkup(current) {
    const users = new Map(), nodes = new Map((getDoc?.()?.nodes || []).map(node => [node.id, node.label || '未命名图形']));
    for (const peer of Array.isArray(current.peers) ? current.peers : []) {
      const id = peer.subject || peer.clientId;
      if (!id) continue;
      const user = users.get(id) || { name: peer.name || '协作者', subject: peer.subject, selection: new Set() };
      for (const nodeId of Array.isArray(peer.selection) ? peer.selection : []) if (nodes.has(nodeId)) user.selection.add(nodeId);
      users.set(id, user);
    }
    // The initial room snapshot arrives before the first presence poll.
    if (!users.size) return '';
    return `<span class="collab-online-count">${users.size} 人在线</span><div class="collab-peers">${[...users.values()].slice(0, 8).map(user => {
      const selected = [...user.selection], labels = selected.slice(0, 2).map(id => nodes.get(id)).join('、');
      const suffix = selected.length > 2 ? ` 等 ${selected.length} 个图形` : '';
      const name = user.name + (user.subject === account()?.subject ? '（我）' : '');
      return `<span class="collab-peer" title="${esc(name + (labels ? ` · 选中 ${labels}${suffix}` : ''))}"><span class="collab-peer-dot" aria-hidden="true"></span><strong>${esc(name)}</strong>${labels ? `<small>选中 ${esc(labels + suffix)}</small>` : ''}</span>`;
    }).join('')}</div>`;
  }

  function liveMarkup(current) {
    const issue = messageOf(current.error);
    const pendingText = current.hasPending ? current.role === 'viewer' ? '你现在仅可查看，未同步内容不会继续提交。请先保存私人副本或导出备份。' : '还有内容尚未同步。离开前请等待同步完成，或先保存私人副本、导出备份。' : '';
    return `<div class="collab-room-summary"><span class="collab-role collab-role-${esc(current.role)}">${ROLES[current.role] || '访问状态已变化'}</span><span class="collab-sync-label">${esc(syncLabel(current))}</span></div>${issue || pendingText ? `<div class="collab-notice collab-warning" role="status">${issue ? `<p>${esc(issue)}</p>` : ''}${pendingText ? `<p>${esc(pendingText)}</p>` : ''}</div>` : ''}<div class="collab-live-peers">${peersMarkup(current)}</div>`;
  }

  function updateBar() {
    if (!bar) return;
    const current = room(); bar.hidden = !current;
    document.body.classList.toggle('collab-active', !!current);
    if (!current) { bar.innerHTML = ''; barMarkup = ''; return; }
    const html = `<div class="collab-bar-state"><span class="collab-bar-title">协作</span><span class="collab-role collab-role-${esc(current.role)}">${ROLES[current.role] || '访问已变化'}</span><span class="collab-sync-label" role="status">${esc(syncLabel(current))}</span></div>${peersMarkup(current)}<button type="button" class="collab-bar-manage" data-collab-bar-manage aria-label="协作详情与成员">${current.role === 'owner' ? '管理成员' : '协作详情'}</button>`;
    if (barMarkup !== html) { bar.innerHTML = html; barMarkup = html; }
    bar.classList.toggle('collab-bar-pending', !!current.hasPending || ['error', 'offline', 'paused'].includes(current.syncState));
  }
  bar?.addEventListener('click', event => { if (event.target.closest('[data-collab-bar-manage]')) show('members'); });

  function gateMarkup() {
    const value = account();
    const [heading, text, action] = value?.loading
      ? ['正在确认登录状态', '请稍候…', '正在确认…']
      : value === null || value?.unavailable
        ? ['暂时无法连接账号服务', '重新连接后即可继续分享与协作。', '重新连接']
        : !value.authenticated
          ? ['登录后一起创作', '登录账号后，即可邀请成员或打开与你共享的作品。', '登录账号']
          : value.role === 'blocked'
            ? ['账号已停用', '请联系站点管理员恢复访问。', '查看账号']
            : value.authProvider === 'local'
              ? ['请刷新账号状态', '注册后即可使用协作。请刷新账号状态后重试。', '查看账号']
              : value.role === 'pending'
              ? ['等待管理员批准', '你的申请已提交。批准后即可邀请成员和加入协作。', '查看申请状态']
              : ['申请使用协作功能', '向站点管理员申请访问，批准后即可开始协作。', '申请使用'];
    return `<div class="collab-empty"><h3>${heading}</h3><p>${text}</p>${button(action, 'account', 'primary', !onOpenAccount || !!value?.loading)}</div>`;
  }
  function teamMarkup() {
    return `<section class="collab-section">
      <h3>把这份作品带到团队</h3>
      <p class="collab-help">先导出 JSON 文件，再连接团队服务器并登录。在团队窗口导入文件，点击「协作」创建副本并邀请成员。</p>
      <p class="collab-help">连接时不会上传作品。本机原件与团队副本分别保存，后续修改互不同步。</p>
      <div class="collab-form-actions"><button type="button" class="button" data-export="json" ${busy ? 'disabled' : ''}>导出 JSON 文件</button>${button('连接团队服务器', 'connect-team', 'primary', !!busy)}</div>
    </section>`;
  }
  function createMarkup() {
    if (personal) return teamMarkup() + `<div class="collab-form-actions">${button('查看本机协作副本', 'list', '', !!busy)}</div>`;
    if (room()) return `<div class="collab-empty"><h3>当前正在协作文件中</h3><p>返回私人文件后，再选择需要创建协作副本的图。</p>${button('返回私人文件', 'leave', 'primary', !!busy || !onLeave)}</div>`;
    const doc = getDoc?.();
    return `<form data-collab-create class="collab-create-form"><div class="collab-source"><span>当前私人文件</span><strong>${esc(doc?.name || '未命名文件')}</strong><small>${doc?.nodes?.length || 0} 个图形 · ${doc?.edges?.length || 0} 条连线</small></div><label class="field">协作副本名称<input name="roomName" aria-label="协作副本名称" maxlength="120" required value="${esc(draft.name)}" ${busy ? 'disabled' : ''}></label><p class="collab-help">创建独立的协作副本，原文件保留。之后的协作修改不会改动私人原件。</p><p class="collab-help">适合最多 8 人的小型协作，创建后即可添加成员并分享链接。</p><div class="collab-form-actions">${button('查看协作文件', 'list', '', !!busy)}<button class="button primary" type="submit" ${busy || !onCreate ? 'disabled' : ''}>${busy === 'create' ? '正在创建…' : '创建并邀请'}</button></div></form>`;
  }
  function listMarkup() {
    const empty = personal ? '这台电脑上没有旧的协作副本。团队文件请在团队窗口查看。' : '从当前私人文件创建副本，或让所有者用你的登录邮箱添加你。';
    return `<div class="collab-section-heading"><p class="collab-help">这里只显示你有权访问的协作文件。</p>${button('协作回收站', 'trash', '', !!busy || !onTrash)}${button(loading ? '刷新中…' : '刷新列表', 'refresh-list', '', !!busy || loading)}</div>${loading && !loaded ? '<p class="collab-loading" role="status">正在读取协作文件…</p>' : loaded ? rooms.length ? `<ul class="collab-room-list">${rooms.map(item => `<li><button type="button" class="collab-room-open" data-collab-open="${esc(item.id)}" ${busy ? 'disabled' : ''}><span class="collab-room-icon" aria-hidden="true">↗</span><span class="collab-room-info"><strong>${esc(item.name)}</strong><small>${ROLES[item.role] || '协作者'}${Number.isFinite(Date.parse(item.updatedAt)) ? ` · ${esc(new Date(item.updatedAt).toLocaleDateString('zh-CN'))}更新` : ''}</small></span><span class="collab-role collab-role-${esc(item.role)}">${ROLES[item.role] || '协作者'}</span></button></li>`).join('')}</ul>` : `<div class="collab-empty"><h3>还没有协作文件</h3><p>${empty}</p></div>` : ''}<div class="collab-form-actions">${room() ? button('返回当前协作', 'members', '', !!busy) : button(personal ? '团队协作' : '从当前图创建协作副本', 'create', 'primary-soft', !!busy)}</div>`;
  }
  function memberRow(member) {
    const subject = esc(member.subject), next = roleDrafts.get(member.subject) || member.role;
    const self = member.subject === account()?.subject;
    return `<li class="collab-member"><div class="collab-member-info"><strong>${esc(member.name || '协作者')}${self ? '（我）' : ''}</strong><small>${esc(member.email || '')}</small><span class="collab-role collab-role-${esc(member.role)}">${ROLES[member.role]}</span></div>${member.role === 'owner' ? '' : `<div class="collab-member-controls"><select data-collab-role="${subject}" aria-label="${esc(member.name || '协作者')}的新权限" ${busy || loading ? 'disabled' : ''}><option value="editor" ${next === 'editor' ? 'selected' : ''}>可编辑</option><option value="viewer" ${next === 'viewer' ? 'selected' : ''}>仅查看</option></select><button type="button" class="button primary-soft" data-collab-save-role="${subject}" ${busy || loading || next === member.role ? 'disabled' : ''}>保存权限</button><button type="button" class="button collab-remove" data-collab-remove="${subject}" ${busy || loading ? 'disabled' : ''}>移除</button></div>`}${removeSubject === member.subject ? `<div class="collab-remove-confirm"><p>移除「${esc(member.name || '协作者')}」后，对方将无法继续打开或修改此协作文件。私人文件不受影响。</p><div>${button('取消', 'cancel-remove', '', !!busy)}<button type="button" class="button danger" data-collab-confirm-remove="${subject}" ${busy ? 'disabled' : ''}>确认移除</button></div></div>` : ''}</li>`;
  }
  function membersMarkup() {
    const current = room();
    if (!current) return '<div class="collab-empty"><h3>当前未打开协作文件</h3><p>请从协作文件列表选择一份文件。</p></div>';
    const inviteDisabled = busy || loading || !loaded || members.length >= 8;
    return `<div data-collab-live>${liveMarkup(current)}</div>
      ${isOwner() ? `<section class="collab-section collab-invite">${personal ? '' : `<h3>邀请成员</h3><p class="collab-help">填写对方在本站注册的邮箱。添加成功后，把链接发给对方；不会发送邮件。</p>
        <form data-collab-add class="collab-add-form"><label class="field">邮箱<input name="email" type="email" aria-label="好友登录邮箱" autocomplete="off" maxlength="320" required placeholder="name@example.com" value="${esc(draft.email)}" ${inviteDisabled ? 'disabled' : ''}></label><label class="field">权限<select name="role" aria-label="新增成员权限" ${inviteDisabled ? 'disabled' : ''}><option value="editor" ${draft.role === 'editor' ? 'selected' : ''}>可编辑</option><option value="viewer" ${draft.role === 'viewer' ? 'selected' : ''}>仅查看</option></select></label><button class="button primary" type="submit" ${inviteDisabled ? 'disabled' : ''}>添加成员</button></form>
        ${members.length >= 8 ? '<p class="collab-help">已达到 8 人上限。如需更换成员，请先移除一位。</p>' : '<p class="collab-help">最多 8 人（含你）。添加后，对方可在“与我协作”中找到作品。</p>'}`}
        <div class="collab-section-heading collab-members-heading"><h3>已加入的成员 <span>${members.length} / 8</span></h3>${button(loading ? '刷新中…' : '刷新成员', 'refresh-members', '', !!busy || loading)}</div>
        ${loading && !loaded ? '<p class="collab-loading" role="status">正在读取成员…</p>' : loaded ? `<ul class="collab-member-list">${members.map(memberRow).join('')}</ul>` : ''}</section>` : personal ? '' : '<p class="collab-help">只有所有者可以邀请成员和调整权限。</p>'}
      ${personal ? teamMarkup() : `<section class="collab-section collab-share-link"><div><h3>分享链接</h3><p class="collab-help">仅已添加的成员可以访问。</p></div>${button('复制协作链接', 'copy-link', 'primary-soft', !!busy)}${linkFallback ? `<label class="field collab-link-fallback">请选择并复制下面的链接<input data-collab-link readonly aria-label="协作文件链接" value="${esc(roomLink())}"></label>` : ''}</section>`}
      <details class="collab-more" data-collab-recovery ${recoveryExpanded || needsRecovery(current) ? 'open' : ''}><summary>版本与恢复</summary><div class="collab-more-body"><div class="collab-recovery-actions">${button('协作版本历史', 'history', '', !!busy || !onHistory)}${button('协作回收站', 'trash', '', !!busy || !onTrash)}</div><p class="collab-help">私人副本与协作文件独立，备份也会保留尚未同步的修改。</p><div class="collab-recovery-actions">${button('保存为私人副本', 'recover', '', !!busy || !onRecoverCopy)}${button('导出当前副本备份', 'export-recovery', '', !!busy || !onExportRecovery)}${button('重新连接 / 重试同步', 'retry', '', !!busy || !onRetry)}${isOwner() ? button('移入协作回收站', 'delete-room', 'danger', !!busy || !onDelete) : ''}</div></div></details>
      <div class="collab-form-actions">${button('协作文件列表', 'list', '', !!busy)}${button('返回私人文件', 'leave', '', !!busy || !onLeave)}${button('完成', 'done', 'primary', !!busy)}</div>`;
  }
  function render() {
    if (!owns()) return;
    panelRole = room()?.role || '';
    panel.innerHTML = `${error ? `<div class="collab-notice collab-warning" role="alert">${esc(error)}</div>` : ''}${notice ? `<div class="collab-notice" role="status">${esc(notice)}</div>` : ''}${!allowed() ? gateMarkup() : view === 'create' ? createMarkup() : view === 'list' ? listMarkup() : membersMarkup()}<p class="collab-progress" role="status" aria-live="polite">${busy ? '正在处理，请稍候…' : ''}</p>`;
    liveMarkupCache = room() ? liveMarkup(room()) : '';
    panel.setAttribute('aria-busy', String(!!busy || loading));
  }

  async function api(path, { method = 'GET', body } = {}) {
    const subject = account()?.subject;
    if (!allowed() || !subject) throw new Error('请先确认账号与访问资格。');
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(path, { method, credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', signal: controller.signal, headers: { Accept: 'application/json', 'X-Flowline-Workspace-Owner': subject, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      let data; try { data = await response.json(); } catch { throw new Error('协作服务返回异常，请稍后重试。'); }
      if (!response.ok) throw new Error(typeof data?.error?.message === 'string' ? data.error.message.slice(0, 350) : ({ 401: '登录状态已失效，请重新登录。', 403: '你没有此协作文件的相应权限，请刷新访问状态。', 429: '操作过于频繁，请稍后再试。' })[response.status] || '协作操作未完成，请稍后重试。');
      return data;
    } catch (failure) {
      if (failure.name === 'AbortError') throw new Error('请求超时，请刷新列表确认结果后再试。');
      if (failure instanceof TypeError) throw new Error('网络连接失败，请检查网络后重试。');
      throw failure;
    } finally { clearTimeout(timer); controllers.delete(controller); }
  }
  function readMembers(data) {
    if (!Array.isArray(data?.members) || data.members.some(member => !member || typeof member.subject !== 'string' || !Object.hasOwn(ROLES, member.role))) throw new Error('成员列表返回异常，请刷新成员确认最新权限。');
    return data.members;
  }
  async function loadList(type) {
    if (!owns() || !allowed() || loading || busy || (type === 'members' && !isOwner())) return;
    const ticket = epoch, element = panel, identity = panelScope, id = room()?.id;
    loading = true; error = ''; render();
    try {
      const data = await api(type === 'members' ? `${roomPath(id)}/members` : '/api/collab/rooms');
      if (!owns(ticket, element, identity)) return;
      if (type === 'members') { members = readMembers(data); roleDrafts.clear(); }
      else {
        if (!Array.isArray(data?.rooms)) throw new Error('协作文件列表返回异常，请重试。');
        rooms = data.rooms.filter(item => item && typeof item.id === 'string' && typeof item.name === 'string' && Object.hasOwn(ROLES, item.role));
      }
      loaded = true;
    } catch (failure) { if (owns(ticket, element, identity)) error = failure.message || '读取失败，请重试。'; }
    finally { if (owns(ticket, element, identity)) { loading = false; render(); } }
  }
  async function run(action, callback, { close = false, success = '' } = {}) {
    if (!owns() || busy || typeof callback !== 'function') return false;
    const ticket = epoch, element = panel, identity = panelScope;
    busy = action; error = ''; notice = ''; render();
    try {
      const result = await callback();
      if (!owns(ticket, element, identity)) return false;
      if (result === false) { error = '操作未完成。请查看同步或保存状态后再试。'; return false; }
      notice = success;
      if (close) closeModal();
      return true;
    } catch (failure) { if (owns(ticket, element, identity)) error = failure?.message || '操作未完成，请稍后重试。'; return false; }
    finally { if (owns(ticket, element, identity)) { busy = ''; render(); updateBar(); } }
  }
  async function saveMember(email, role, subject = null) {
    if (!isOwner() || loading || !['editor', 'viewer'].includes(role)) return;
    email = String(email || '').trim().toLowerCase();
    if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(email)) { error = '请填写好友登录本站所用的完整邮箱。'; render(); return; }
    const ticket = epoch, element = panel, identity = panelScope, id = room().id;
    await run('member', async () => {
      const data = await api(`${roomPath(id)}/members`, { method: 'PUT', body: { email, role } });
      if (!owns(ticket, element, identity)) return false;
      members = readMembers(data); loaded = true; removeSubject = null;
      if (subject) roleDrafts.delete(subject); else draft.email = '';
      return true;
    }, { success: subject ? '成员权限已更新。' : '成员已添加。对方可从“与我协作”打开，也可以使用你分享的链接。' });
  }
  async function removeMember(subject) {
    const member = members.find(item => item.subject === subject);
    if (!isOwner() || loading || !member || member.role === 'owner' || removeSubject !== subject) return;
    const ticket = epoch, element = panel, identity = panelScope, id = room().id;
    await run('member', async () => {
      const data = await api(`${roomPath(id)}/members/${encodeURIComponent(subject)}`, { method: 'DELETE' });
      if (!owns(ticket, element, identity)) return false;
      members = readMembers(data); removeSubject = null; roleDrafts.delete(subject); return true;
    }, { success: '成员已移除，私人文件不受影响。' });
  }
  async function copyLink() {
    const ticket = epoch, element = panel, identity = panelScope, url = roomLink();
    if (!url || busy) return;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(url);
      if (owns(ticket, element, identity)) { notice = '链接已复制；对方仍需被加入此文件。'; linkFallback = false; render(); }
    } catch {
      if (owns(ticket, element, identity)) { linkFallback = true; notice = ''; render(); panel.querySelector('[data-collab-link]')?.select(); }
    }
  }

  function show(next = 'auto') {
    stopPanel();
    view = next === 'auto' ? room() ? 'members' : 'create' : ['list', 'create', 'members'].includes(next) ? next : 'list';
    panelScope = scope(); error = ''; notice = ''; rooms = []; members = []; loaded = false; roleDrafts = new Map(); removeSubject = null; linkFallback = false; recoveryExpanded = false;
    draft = { name: `${getDoc?.()?.name || '未命名文件'} · 协作`.slice(0, 120), email: '', role: 'editor' };
    const title = personal ? (view === 'create' ? '团队协作' : '本机协作副本') : view === 'create' ? '邀请协作' : view === 'list' ? '协作文件' : '分享与协作';
    showModal(modalHeader(title, view === 'members' ? esc(room()?.name || '当前协作文件') : personal ? '本机作品仅保存在这台电脑上。' : '独立副本，与已加入的好友一起绘图。') + '<div class="collab-panel" data-collab-panel></div>', false);
    panel = document.querySelector('[data-collab-panel]');
    panel.addEventListener('toggle', event => { if (event.target.matches?.('[data-collab-recovery]')) recoveryExpanded = event.target.open; }, true);
    panel.addEventListener('input', event => { if (event.target.name === 'roomName') draft.name = event.target.value; if (event.target.name === 'email') draft.email = event.target.value; });
    panel.addEventListener('change', event => {
      if (!owns() || busy) return;
      if (event.target.name === 'role') draft.role = event.target.value;
      if (event.target.dataset.collabRole) {
        roleDrafts.set(event.target.dataset.collabRole, event.target.value);
        const member = members.find(item => item.subject === event.target.dataset.collabRole);
        const save = event.target.closest('.collab-member')?.querySelector('[data-collab-save-role]');
        if (save) save.disabled = !!busy || loading || member?.role === event.target.value;
      }
    });
    panel.addEventListener('submit', event => {
      event.preventDefault(); if (personal || !owns() || busy || !allowed()) return;
      if (event.target.matches('[data-collab-create]')) {
        const name = draft.name.trim(); if (!name || name.length > 120) { error = '请填写 1 至 120 字的协作副本名称。'; render(); return; }
        // The host opens the created room and its invitation panel. A completed
        // creation must not close that next step in the user's sharing flow.
        if (typeof onCreate === 'function') void run('create', () => onCreate({ name }));
      } else if (event.target.matches('[data-collab-add]')) void saveMember(draft.email, draft.role);
    });
    panel.addEventListener('click', event => {
      if (!owns() || busy) return;
      const control = event.target.closest('button'); if (!control || control.disabled) return;
      const data = control.dataset;
      if (data.collabOpen && rooms.some(item => item.id === data.collabOpen)) { if (typeof onOpen === 'function') void run('open', () => onOpen(data.collabOpen), { close: true }); return; }
      if (data.collabSaveRole) { const member = members.find(item => item.subject === data.collabSaveRole); if (member && member.role !== 'owner') void saveMember(member.email, roleDrafts.get(member.subject) || member.role, member.subject); return; }
      if (data.collabRemove && isOwner() && !loading) { const member = members.find(item => item.subject === data.collabRemove); if (member?.role !== 'owner') { removeSubject = member?.subject || null; render(); } return; }
      if (data.collabConfirmRemove) { void removeMember(data.collabConfirmRemove); return; }
      const action = data.collabAction;
      if (['list', 'create', 'members'].includes(action)) { show(action); return; }
      if (action === 'done') { closeModal(); return; }
      if (action === 'account') { onOpenAccount?.(); return; }
      if (action === 'history') { onHistory?.(); return; }
      if (action === 'trash') { onTrash?.(); return; }
      if (action === 'delete-room') { if(isOwner())onDelete?.(); return; }
      if (action === 'refresh-list') { void loadList('list'); return; }
      if (action === 'refresh-members') { void loadList('members'); return; }
      if (action === 'cancel-remove') { removeSubject = null; render(); return; }
      if (personal && action === 'connect-team') {
        void run(action, async () => {
          if (!await window.flowlineDesktop?.openTeamWindow?.()) throw new Error('请从「文件 → 连接团队服务器」打开连接窗口。');
        });
        return;
      }
      if (action === 'copy-link') { void copyLink(); return; }
      const handlers = { leave: onLeave, retry: onRetry, recover: onRecoverCopy, 'export-recovery': onExportRecovery };
      if (handlers[action]) void run(action, handlers[action], { close: action === 'leave' || action === 'recover' });
    });
    render(); updateBar();
    if (allowed() && view === 'list') void loadList('list');
    if (isOwner() && view === 'members') void loadList('members');
  }
  function update() {
    updateBar();
    if (panel && panelScope !== scope()) { const previous = panel; stopPanel(); if (previous.isConnected && modal?.open && document.querySelector('[data-collab-panel]') === previous) closeModal(); return; }
    if (!owns()) return;
    if (!allowed() || panelRole !== (room()?.role || '')) {
      for (const controller of controllers) controller.abort(); controllers.clear();
      epoch++; busy = ''; loading = false; members = []; loaded = false; removeSubject = null; roleDrafts.clear(); render();
      if (allowed() && view === 'members' && isOwner()) void loadList('members');
      return;
    }
    const live = panel.querySelector('[data-collab-live]'), current = room();
    // Expose recovery immediately without replacing an in-progress invitation.
    const recovery = panel.querySelector('[data-collab-recovery]');
    if (recovery && needsRecovery(current)) { recovery.open = true; recoveryExpanded = true; }
    if (live && current) { const html = liveMarkup(current); if (liveMarkupCache !== html) { live.innerHTML = html; liveMarkupCache = html; } }
  }
  function reset() { const previous = panel; stopPanel(); rooms = []; members = []; roleDrafts.clear(); draft = { name: '', email: '', role: 'editor' }; barMarkup = ''; liveMarkupCache = ''; if (bar) { bar.hidden = true; bar.innerHTML = ''; } document.body.classList.remove('collab-active'); if (previous?.isConnected && modal?.open && document.querySelector('[data-collab-panel]') === previous) closeModal(); }
  updateBar();
  return { show, update, reset };
}
