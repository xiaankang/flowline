const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const icons = {
  import: '<path d="M12 15V3m-5 5 5-5 5 5M4 14v6h16v-6"/>',
  recent: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
  works: '<path d="M3 6h6l2 2h10v12H3zM3 6V4h6l2 2h10"/>',
  people: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 3a5 5 0 0 1 4 5v2"/>',
  collection: '<path d="M4 6h16v15H4zM7 3h10M4 10h16"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>',
  plus: '<path d="M12 4v16M4 12h16"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
  grid: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
  list: '<path d="M9 5h12M9 12h12M9 19h12M3 5h1M3 12h1M3 19h1"/>',
  flow: '<path d="M8 3h8v5H8zM8 16h8v5H8zM12 8v8"/>',
  mind: '<path d="M3 10h6v5H3zM17 3h5v5h-5zM17 17h5v5h-5zM9 12h4V5h4M13 12v7h4"/>',
  template: '<path d="M3 3h8v18H3zM15 3h6v7h-6zM15 14h6v7h-6z"/>',
  ai: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  refresh: '<path d="M20 8a8 8 0 1 0 0 8M20 3v5h-5"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.works}</svg>`;
const dateValue = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
const dateLabel = value => dateValue(value) ? new Date(value).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '尚无更新记录';
const typeLabel = kind => kind === 'mind' ? '思维导图' : kind === 'flow' ? '流程图' : '协作图';
const roleLabel = role => ({ owner: '所有者', editor: '可编辑', viewer: '仅查看' })[role] || '协作成员';
let instanceCount = 0;

/** The host owns persistence and permissions. Scope must change with identity or
 * workspace. Successful management callbacks are followed by a scoped refresh;
 * stale completions never update a newer dashboard or dialog. */
export function installDashboardUI({ root, getState, onOpen, onCreate, onImport, onRestoreResults, onDismissRestore, onRename, onCopy, onDelete, onMove, onCreateCollection, onRenameCollection, onDeleteCollection, onRefresh, onTrash, onAccount, onError, preview }) {
  if (!root || typeof getState !== 'function') throw new TypeError('作品工作台需要 root 和 getState');
  const dom = root.ownerDocument || document, prefix = `dashboard-${++instanceCount}`;
  const personal = dom.documentElement?.hasAttribute('data-flowline-personal');
  const shell = dom.createElement('div'), dialog = dom.createElement('dialog');
  shell.className = 'dashboard-shell'; dialog.className = 'dashboard-dialog';
  dialog.setAttribute('aria-labelledby', `${prefix}-dialog-title`);
  root.classList.add('dashboard-root'); root.hidden = true; root.replaceChildren(shell, dialog);
  let visible = false, view = 'recent', query = '', type = 'all', layout = 'grid', limit = 48;
  let generation = 0, scope, initialized = false, busy = null, failure = '', notice = '', dialogContext = null, composing = false;
  const previewCache = new Map();

  function state() {
    const value = getState() || {};
    return { ...value, documents: Array.isArray(value.documents) ? value.documents : [], rooms: Array.isArray(value.rooms) ? value.rooms : [], collections: Array.isArray(value.collections) ? value.collections : [], placements: Array.isArray(value.placements) ? value.placements : [] };
  }
  function accountPresentation(value) {
    const account = value.accountState;
    if (account?.loading || account?.unavailable) return { name: value.accountName || '账号状态', detail: account.loading ? '正在确认账号' : '暂时无法连接', action: '查看账号状态', title: '暂时无法确认账号', description: '请重新确认账号状态，再打开协作作品。' };
    const authenticated = account ? account.authenticated : value.mode === 'cloud' || !!value.accountName;
    if (!authenticated) return { name: '登录 / 注册', detail: '保存作品，开启协作', action: '登录 / 注册', title: '和朋友一起创作', description: '登录后可打开与你共享的流程图和思维导图。' };
    if (account?.role === 'pending' || account?.role === 'visitor') return { name: value.accountName || '我的账号', detail: account.role === 'pending' ? '等待管理员批准' : '尚未申请账号访问', action: account.role === 'pending' ? '查看审核结果' : '申请账号访问', title: account.role === 'pending' ? '等待管理员批准' : '申请使用协作功能', description: account.role === 'pending' ? '注册申请已提交。批准后即可使用协作和账号存储，无需重复注册。' : '提交申请后，管理员批准即可使用协作和账号存储。' };
    if (account?.role === 'blocked') return { name: value.accountName || '我的账号', detail: '账号访问已停用', action: '查看账号状态', title: '账号访问已停用', description: '请联系管理员恢复访问。此浏览器中的作品仍可继续编辑。' };
    return { name: value.accountName || '我的账号', detail: value.mode === 'cloud' ? '账号设置' : '本浏览器作品', action: '打开账号设置', title: '打开账号中的协作作品', description: '在账号设置中返回账号作品，即可查看与你共享的流程图和思维导图。' };
  }
  function sameScope(ticket) { return state().scope === ticket.scope; }
  function owns(ticket) { return visible && ticket.generation === generation && sameScope(ticket); }
  function capture() { return { generation, scope }; }
  function items(value) {
    return [
      ...value.documents.map(diagram => ({ kind: 'private', id: diagram.id, name: diagram.name || '未命名作品', type: diagram.kind, updatedAt: diagram.updatedAt, diagram })),
      ...value.rooms.map(room => ({ kind: 'collab', id: room.id, name: room.name || '未命名协作图', type: room.kind, role: room.role, updatedAt: room.updatedAt })),
    ].sort((a, b) => dateValue(b.updatedAt) - dateValue(a.updatedAt) || a.name.localeCompare(b.name, 'zh-CN'));
  }
  function reference(item) { return { kind: item.kind, id: item.id }; }
  function findItem(kind, id) { return items(state()).find(item => item.kind === kind && item.id === id); }
  function focus(key) { [...shell.querySelectorAll('[data-dash-focus]')].find(element => element.dataset.dashFocus === key)?.focus(); }
  function closeMenus() { shell.querySelectorAll('details[open]').forEach(element => { element.open = false; }); }
  function closeDialog(restore = true) {
    const previous = dialogContext; dialogContext = null;
    if (dialog.open) dialog.close();
    if (restore && previous && visible) focus(previous.focusKey);
  }
  function smallPreview(item) {
    if (item.diagram && typeof preview === 'function') {
      const key = `${item.id}:${item.updatedAt || ''}:${item.diagram.nodes?.length}:${item.diagram.edges?.length}`;
      if (!previewCache.has(key)) {
        let markup = '';
        try { markup = preview(item.diagram) || ''; } catch { /* A broken thumbnail must not hide an editable work. */ }
        if (previewCache.size >= 160) previewCache.delete(previewCache.keys().next().value);
        previewCache.set(key, markup);
      }
      const markup = previewCache.get(key);
      if (markup) return `<div class="dash-preview-graphic" aria-hidden="true">${markup}</div>`;
    }
    return `<div class="dash-preview-placeholder ${item.type === 'mind' ? 'is-mind' : ''}" aria-hidden="true"><svg viewBox="0 0 240 108"><path d="${item.type === 'mind' ? 'M92 54h37V23h34M129 54h34M129 54v31h34' : 'M70 54h36M134 54h36'}"/><rect x="24" y="39" width="68" height="30" rx="7"/><rect x="163" y="${item.type === 'mind' ? '11' : '39'}" width="53" height="26" rx="5"/>${item.type === 'mind' ? '<rect x="163" y="42" width="53" height="26" rx="5"/><rect x="163" y="73" width="53" height="26" rx="5"/>' : '<path d="m120 40 14 14-14 14-14-14z"/>'}</svg>${item.kind === 'collab' ? '<span>打开查看协作内容</span>' : ''}</div>`;
  }
  function itemAttributes(item) { return `data-dash-kind="${item.kind}" data-dash-id="${escapeHtml(item.id)}"`; }
  function actionButton(action, label, item, className = '', disabled = false) {
    return `<button type="button" class="${className}" data-dash-action="${action}" ${item ? itemAttributes(item) : ''} ${disabled || busy ? 'disabled' : ''}>${label}</button>`;
  }
  function itemMarkup(item, value) {
    const attrs = itemAttributes(item), privateItem = item.kind === 'private';
    const collection = value.collections.find(entry => value.placements.some(place => place.kind === item.kind && place.documentId === item.id && place.collectionId === entry.id));
    const metadata = `${typeLabel(item.type)}${privateItem ? '' : ' / ' + roleLabel(item.role)}`;
    const controls = [
      privateItem && onRename ? actionButton('rename', '重命名', item) : '',
      privateItem && onCopy ? actionButton('copy', '创建副本', item) : '',
      onMove ? actionButton('move', '移动到作品集…', item) : '',
      privateItem && onDelete ? actionButton('delete', value.mode === 'cloud' ? '移入回收站…' : '删除作品…', item, 'is-danger') : '',
    ].join('');
    return `<article class="dash-work" aria-label="${escapeHtml(item.name)}"><button type="button" class="dash-work-open" data-dash-action="open" ${attrs} data-dash-focus="open:${item.kind}:${escapeHtml(item.id)}" aria-label="打开${escapeHtml(item.name)}" ${busy ? 'disabled' : ''}><div class="dash-work-preview">${smallPreview(item)}</div><div class="dash-work-info"><h3 title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3><span class="dash-work-type">${icon(item.type === 'mind' ? 'mind' : 'flow')}${escapeHtml(metadata)}</span><time datetime="${escapeHtml(item.updatedAt || '')}" title="最后更新">${dateLabel(item.updatedAt)}</time>${collection ? `<span class="dash-work-collection" title="${escapeHtml(collection.name)}">${icon('collection')}${escapeHtml(collection.name)}</span>` : ''}</div></button>${controls ? `<details class="dash-work-menu dash-menu"><summary aria-label="${escapeHtml(item.name)}的更多操作" data-dash-focus="menu:${item.kind}:${escapeHtml(item.id)}">${icon('more')}</summary><div class="dash-menu-panel">${controls}</div></details>` : ''}</article>`;
  }
  function nav(viewName, label, glyph, count, active = view === viewName) {
    return `<button type="button" class="dash-nav-item ${active ? 'is-active' : ''}" data-dash-view="${escapeHtml(viewName)}" data-dash-focus="view:${escapeHtml(viewName)}" ${active ? 'aria-current="page"' : ''}>${icon(glyph)}<span>${escapeHtml(label)}</span>${typeof count === 'number' ? `<small>${count}</small>` : ''}</button>`;
  }
  function newMenu() {
    return `<details class="dash-create dash-menu"><summary class="dash-primary" data-dash-focus="create">${icon('plus')}新建作品${icon('chevron')}</summary><div class="dash-menu-panel">${[['flow', '空白流程图', '连接步骤，梳理流程'], ['mind', '空白思维导图', '展开主题，整理想法'], ['template', '从模板开始', '选择适合的结构'], ['ai', '用 AI 生成', '描述想法或粘贴大纲']].map(([id, label, description]) => `<button type="button" data-dash-create="${id}" ${busy ? 'disabled' : ''}>${icon(id)}<span><strong>${label}</strong><small>${description}</small></span></button>`).join('')}${actionButton('import', icon('import') + '<span><strong>导入文件</strong><small>作品、大纲或空间备份</small></span>', null, 'dash-import', state().loading)}</div></details>`;
  }
  function restoreSummary(value) {
    const result = value.restored;
    if (!result || !onRestoreResults || !['recent','private'].includes(view)) return '';
    const {documents, templates} = result;
    const count = [documents.length && `${documents.length} 份作品`, templates.length && `${templates.length} 个模板`].filter(Boolean).join('、');
    const only = documents.length === 1 && !templates.length ? documents[0] : null;
    return `<section class="dash-restore" aria-label="本次恢复">
      <div role="status">${icon('import')}<span>已恢复 ${count}</span></div>
      ${only ? actionButton('open-restored','打开副本',{kind:'private',id:only.id},'dash-restore-link',value.loading) : ''}
      ${actionButton('restore-results','查看清单',null,'dash-restore-link',value.loading)}
      <button type="button" class="dash-icon-button" data-dash-action="dismiss-restore"
        aria-label="关闭恢复提示，保留副本" title="关闭提示，保留副本">${icon('close')}</button>
    </section>`;
  }
  function emptyMarkup(value, error) {
    if (value.loading) return '<div class="dash-empty" role="status"><div class="dash-loading-mark" aria-hidden="true"></div><h3>正在读取作品…</h3><p>稍等片刻，你的作品马上就绪。</p></div>';
    if (error) return '<div class="dash-empty"><h3>作品列表暂时无法显示</h3><p>请重新加载，再继续整理作品。</p></div>';
    if (view === 'collab' && value.mode === 'local') { const account = accountPresentation(value); return `<div class="dash-empty">${icon('people')}<h3>${escapeHtml(account.title)}</h3><p>${escapeHtml(account.description)}</p>${actionButton('account', account.action, null, 'dash-primary')}</div>`; }
    if (query || type !== 'all') return `<div class="dash-empty">${icon('search')}<h3>没有找到匹配的作品</h3><p>试试其他关键词，或清除筛选。</p>${actionButton('clear-filters', '清除筛选', null, 'dash-secondary')}</div>`;
    if (personal && view === 'collab') return `<div class="dash-empty">${icon('people')}<h3>在团队窗口一起创作</h3><p>登录团队账号查看共享作品。连接时不会上传本机作品。</p>${actionButton('connect-team', '连接团队服务器', null, 'dash-primary')}</div>`;
    const isCollection = view.startsWith('collection:');
    return `<div class="dash-empty">${icon(isCollection ? 'collection' : 'works')}<h3>${isCollection ? '作品集还是空的' : view === 'collab' ? '暂时没有协作作品' : '从第一张图开始'}</h3><p>${isCollection ? '在作品的“更多操作”中，选择移动到这个作品集。' : view === 'collab' ? '朋友将你添加为协作成员后，作品就会出现在这里。' : '画一个流程，或把脑海中的想法展开。'}</p>${isCollection ? actionButton('show-mine', '查看我的作品', null, 'dash-secondary') : view === 'collab' ? '' : `<div class="dash-empty-actions"><button type="button" class="dash-primary" data-dash-create="flow">${icon('plus')}新建流程图</button>${actionButton('import', icon('import') + '导入文件', null, 'dash-secondary')}</div>`}</div>`;
  }
  function render() {
    if (!visible) return;
    const value = state();
    if (!initialized || scope !== value.scope) {
      if (initialized) { generation++; busy = null; failure = ''; notice = ''; view = 'recent'; query = ''; type = 'all'; limit = 48; composing = false; closeDialog(false); }
      scope = value.scope; initialized = true; previewCache.clear();
    }
    value.loading = !!(value.loading || busy?.loading);
    let collection = value.collections.find(entry => view === `collection:${entry.id}`);
    if (view.startsWith('collection:') && !collection) { view = 'private'; notice = '作品集已不存在，作品仍保留在我的作品中。'; }
    const all = items(value), placed = collection ? new Set(value.placements.filter(place => place.collectionId === collection.id).map(place => `${place.kind}:${place.documentId}`)) : null;
    const base = all.filter(item => view === 'private' ? item.kind === 'private' : view === 'collab' ? item.kind === 'collab' : placed ? placed.has(`${item.kind}:${item.id}`) : true);
    if (view === 'collab') type = 'all';
    const matching = base.filter(item => (type === 'all' || item.kind === 'collab' || item.type === type) && item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
    const title = collection?.name || ({ recent: '最近编辑', private: '我的作品', collab: '与我协作', trash: '回收站' })[view] || '我的作品';
    const resume = all.find(item => item.kind === 'private' && item.id === value.currentId) || all[0];
    const active = dom.activeElement, searchFocused = active?.matches?.('[data-dash-search]'), selection = searchFocused ? active.selectionStart : null, focusKey = active?.dataset?.dashFocus;
    if (composing && searchFocused) return;
    const error = failure || (value.error instanceof Error ? value.error.message : value.error), account = accountPresentation(value);
    shell.innerHTML = `<aside class="dash-sidebar" aria-label="作品导航"><div class="dash-sidebar-top"><strong>创作空间</strong>${actionButton('refresh', icon('refresh'), null, 'dash-icon-button', value.loading)}</div><nav class="dash-main-nav" aria-label="作品范围">${nav('recent', '最近编辑', 'recent')}${nav('private', '我的作品', 'works', value.documents.length)}${nav('collab', '与我协作', 'people', value.rooms.length)}</nav><div class="dash-collection-heading"><span>作品集</span><button type="button" class="dash-icon-button" data-dash-action="new-collection" aria-label="新建作品集" title="新建作品集" ${busy ? 'disabled' : ''}>${icon('plus')}</button></div><nav class="dash-collection-nav" aria-label="作品集">${value.collections.length ? value.collections.map(entry => nav(`collection:${entry.id}`, entry.name, 'collection')).join('') : '<p class="dash-nav-empty">把相关作品收在一起</p>'}</nav><nav class="dash-bottom-nav">${nav('trash', '回收站', 'trash')}</nav><button type="button" class="dash-account" data-dash-action="account"><span class="dash-account-avatar" aria-hidden="true">${escapeHtml([...(value.accountName || '我')][0])}</span><span><strong>${escapeHtml(account.name)}</strong><small>${escapeHtml(account.detail)}</small></span>${icon('chevron')}</button></aside><section class="dash-main" aria-labelledby="${prefix}-title"><div class="dash-content"><header class="dash-heading"><div><h1 id="${prefix}-title" title="${escapeHtml(title)}">${escapeHtml(title)}</h1><p>${view === 'trash' ? '找回误删的作品' : collection ? '让相关的想法待在一起' : view === 'collab' ? '与你共享的作品，保持同一份进度' : '流程与灵感，都在这里'}</p></div><div class="dash-heading-actions">${view === 'recent' && resume && !query && !error ? `<button type="button" class="dash-resume" data-dash-action="open" ${itemAttributes(resume)} aria-label="${resume.kind === 'collab' && resume.role === 'viewer' ? '继续查看' : '继续编辑'}：${escapeHtml(resume.name)}" ${busy ? 'disabled' : ''}><span class="dash-resume-preview">${smallPreview(resume)}</span><span class="dash-resume-copy"><span>继续上次创作</span><strong title="${escapeHtml(resume.name)}">${escapeHtml(resume.name)}</strong></span>${icon('arrow')}</button>` : ''}${collection ? `<details class="dash-menu dash-collection-menu"><summary class="dash-icon-button" aria-label="作品集操作">${icon('more')}</summary><div class="dash-menu-panel"><button type="button" data-dash-action="rename-collection" data-dash-collection="${escapeHtml(collection.id)}">重命名作品集</button><button type="button" data-dash-action="delete-collection" data-dash-collection="${escapeHtml(collection.id)}" class="is-danger">删除作品集…</button></div></details>` : ''}${view !== 'trash' ? newMenu() : ''}</div></header>${restoreSummary(value)}${notice || value.notice ? `<p class="dash-notice" role="status">${escapeHtml(notice || value.notice)}</p>` : ''}${error ? `<div class="dash-error" role="alert"><div><strong>暂时无法完成操作</strong><p>${escapeHtml(error)}</p></div>${actionButton('refresh', '重新加载', null, 'dash-secondary', value.loading)}</div>` : ''}${view === 'trash' ? `<div class="dash-trash-choices"><section>${icon('works')}<h2>我的作品回收站</h2><p>${value.mode === 'cloud' ? '查看已删除的私人作品，预览后恢复。' : '此浏览器中的作品暂不支持回收站。账号作品删除后可在这里恢复。'}</p>${actionButton(value.mode === 'cloud' ? 'trash-private' : 'account', value.mode === 'cloud' ? '打开回收站' : account.action, null, 'dash-secondary')}</section><section>${icon('people')}<h2>协作作品回收站</h2><p>所有者可查看和恢复已删除的协作作品。</p>${actionButton(value.mode === 'cloud' ? 'trash-collab' : 'account', value.mode === 'cloud' ? '打开协作回收站' : account.action, null, 'dash-secondary')}</section></div>` : `<div class="dash-toolbar"><label class="dash-search">${icon('search')}<input type="search" data-dash-search aria-label="搜索作品" placeholder="搜索作品名称" value="${escapeHtml(query)}" maxlength="200"></label><div class="dash-filters">${view !== 'collab' ? `<label><span class="dash-sr-only">作品类型</span><select data-dash-type data-dash-focus="type" aria-label="作品类型"><option value="all" ${type === 'all' ? 'selected' : ''}>全部类型</option><option value="flow" ${type === 'flow' ? 'selected' : ''}>流程图</option><option value="mind" ${type === 'mind' ? 'selected' : ''}>思维导图</option></select></label>` : ''}<div class="dash-view-switch" aria-label="显示方式"><button type="button" data-dash-layout="grid" data-dash-focus="layout:grid" aria-label="网格视图" aria-pressed="${layout === 'grid'}">${icon('grid')}</button><button type="button" data-dash-layout="list" data-dash-focus="layout:list" aria-label="列表视图" aria-pressed="${layout === 'list'}">${icon('list')}</button></div></div></div><div class="dash-result-status" role="status">${value.loading ? '正在更新…' : `${matching.length} 份作品`}${busy ? '，正在处理…' : ''}${type !== 'all' ? ' · 类型筛选仅用于私人作品，协作作品仍显示' : ''}</div>${matching.length ? `<div class="dash-works is-${layout}" aria-busy="${!!value.loading}">${matching.slice(0, limit).map(item => itemMarkup(item, value)).join('')}</div>${matching.length > limit ? actionButton('more', `显示更多（还有 ${matching.length - limit} 份）`, null, 'dash-load-more') : ''}` : emptyMarkup(value, error)}`}</div></section>`;
    shell.querySelector('[data-dash-action="refresh"]')?.setAttribute('aria-label', '刷新作品列表');
    if (searchFocused) { const input = shell.querySelector('[data-dash-search]'); input?.focus(); try { input?.setSelectionRange(selection, selection); } catch { /* Search inputs may not expose text selection. */ } }
    else if (focusKey && !dialog.open) focus(focusKey);
  }

  async function perform(callback, args = [], { refresh = false, loading = false, success = '', context = null } = {}) {
    if (busy || typeof callback !== 'function' || !visible || state().scope !== scope) return false;
    const ticket = capture(), operation = { loading }; busy = operation; failure = ''; notice = '';
    let applied = false;
    if (context) { context.pending = true; renderDialog(); } render();
    try {
      const result = await callback(...args);
      applied = result !== false;
      if (result !== false && refresh && sameScope(ticket) && typeof onRefresh === 'function') await onRefresh();
      if (!owns(ticket)) return result !== false;
      if (result !== false) { if (context && dialogContext === context) closeDialog(false); notice = success; }
      return result !== false;
    } catch (error) {
      // The host can recheck identity or adopt a 409 response before we decide
      // whether this view still owns the error. Do not replay the mutation.
      if (sameScope(ticket) && typeof onError === 'function') {
        try { await onError(error); } catch { /* Keep the original operation error. */ }
      }
      if (owns(ticket)) {
        if (refresh && applied) {
          if (context && dialogContext === context) closeDialog(false);
          failure = '操作已完成，但列表更新失败。请重新加载：' + (error?.message || '网络暂不可用');
        } else if (context && dialogContext === context && dialog.open) { context.error = error?.message || '操作未完成，请重试'; }
        else failure = error?.message || '操作未完成，请重试';
      }
      return false;
    } finally {
      if (owns(ticket) && busy === operation) { busy = null; if (context && dialogContext === context) { context.pending = false; renderDialog(); } render(); if (context && !dialogContext) focus(context.focusKey); }
    }
  }
  function openDialog(next) {
    closeMenus(); closeDialog(false);
    dialogContext = { ...next, ticket: capture(), pending: false, error: '' };
    renderDialog(); dialog.showModal();
    dialog.querySelector('input,select,[data-dash-confirm]')?.focus();
    dialog.querySelector('input')?.select();
  }
  function renderDialog() {
    const context = dialogContext; if (!context) return;
    const { action, item, collection, pending } = context, value = state();
    let title, description = '', field = '', confirm = '保存';
    if (action === 'new-collection' || action === 'rename-collection' || action === 'rename') {
      title = action === 'new-collection' ? '新建作品集' : action === 'rename-collection' ? '重命名作品集' : '重命名作品';
      field = `<label class="dash-form-field" for="${prefix}-name">${action === 'rename' ? '作品名称' : '作品集名称（最多 60 个字）'}<input id="${prefix}-name" name="name" autocomplete="off" maxlength="${action === 'rename' ? 100 : 120}" required value="${escapeHtml(context.value ?? (action === 'rename' ? item.name : collection?.name || ''))}" ${pending ? 'disabled' : ''}></label>`;
      if (action === 'new-collection') confirm = '创建';
    } else if (action === 'move') {
      title = '移动到作品集'; description = item.name;
      const placement = value.placements.find(place => place.kind === item.kind && place.documentId === item.id);
      if (context.createCollection) {
        field = `<label class="dash-form-field" for="${prefix}-name">新作品集名称（最多 60 个字）<input id="${prefix}-name" name="name" autocomplete="off" maxlength="120" required value="${escapeHtml(context.newCollectionName || '')}" ${pending || context.createdCollection ? 'disabled' : ''}></label>${context.createdCollection ? '<p class="dash-dialog-note">作品集已创建，重试将继续移动，不会重复创建。</p>' : !value.collections.length ? '<p class="dash-dialog-note">创建作品集后，这份作品会自动移入其中。</p>' : ''}<button type="button" class="dash-inline-action" data-dash-move-existing ${pending ? 'disabled' : ''}>${value.collections.length ? '选择已有作品集' : '暂不归入作品集'}</button>`;
        confirm = context.createdCollection ? '继续移动' : '创建并移动';
      } else {
        const collections = context.createdCollection && !value.collections.some(entry => entry.id === context.createdCollection.id) ? [...value.collections, context.createdCollection] : value.collections;
        field = `<label class="dash-form-field" for="${prefix}-collection">选择作品集<select id="${prefix}-collection" name="collection" ${pending ? 'disabled' : ''}><option value="">不归入作品集</option>${collections.map(entry => `<option value="${escapeHtml(entry.id)}" ${(context.value ?? placement?.collectionId) === entry.id ? 'selected' : ''}>${escapeHtml(entry.name)}</option>`).join('')}</select></label>${typeof onCreateCollection === 'function' ? `<button type="button" class="dash-inline-action" data-dash-move-create ${pending ? 'disabled' : ''}>${icon('plus')}新建作品集</button>` : ''}`;
        confirm = '移动';
      }
    } else if (action === 'delete-collection') {
      title = '删除作品集'; description = `删除“${collection.name}”后，里面的作品仍会保留，只解除归类。`; confirm = '删除作品集';
    } else {
      title = value.mode === 'cloud' ? '移入回收站' : '删除作品'; description = value.mode === 'cloud' ? `“${item.name}”将移入私人回收站，之后可以恢复。` : `确定删除“${item.name}”？本地作品删除后无法从回收站恢复。`; confirm = value.mode === 'cloud' ? '移入回收站' : '删除作品';
    }
    dialog.innerHTML = `<form class="dash-dialog-form"><header><h2 id="${prefix}-dialog-title">${title}</h2><button type="button" class="dash-icon-button" data-dash-close aria-label="关闭">${icon('close')}</button></header>${description ? `<p class="dash-dialog-description">${escapeHtml(description)}</p>` : ''}${field}${context.error ? `<p class="dash-dialog-error" role="alert">${escapeHtml(context.error)}</p>` : ''}<footer><button type="button" class="dash-secondary" data-dash-close>取消</button><button type="submit" class="${action.startsWith('delete') ? 'dash-danger' : 'dash-primary'}" data-dash-confirm ${pending ? 'disabled' : ''}>${pending ? '正在处理…' : confirm}</button></footer></form>`;
  }
  function dialogFor(action, button) {
    const value = state(), item = findItem(button.dataset.dashKind, button.dataset.dashId), collection = value.collections.find(entry => entry.id === button.dataset.dashCollection);
    if (['rename', 'delete', 'move'].includes(action) && !item) return;
    if (['rename', 'delete'].includes(action) && item.kind !== 'private') return;
    if (['rename-collection', 'delete-collection'].includes(action) && !collection) return;
    openDialog({ action, item, collection, createCollection: action === 'move' && !value.collections.length && typeof onCreateCollection === 'function', focusKey: item ? `menu:${item.kind}:${item.id}` : collection ? `view:collection:${collection.id}` : 'view:' + view });
  }
  async function createCollectionAndMove(context, name) {
    const current = () => owns(context.ticket) && dialogContext === context && dialog.open;
    if (!current()) return false;
    if (!context.createdCollection) {
      if (context.creationConfirmed) throw new Error('作品集已创建，但无法确认目标。请关闭此窗口，刷新列表后选择作品集。');
      const knownIds = new Set(state().collections.map(entry => entry.id));
      const result = await onCreateCollection(name);
      if (result === false) throw new Error('作品集未创建，请重试。');
      context.creationConfirmed = true;
      const created = result?.collections?.filter(entry => !knownIds.has(entry.id) && entry.name === name);
      if (created?.length !== 1 || typeof created[0].id !== 'string') throw new Error('作品集已创建，但无法确认目标。请关闭此窗口，刷新列表后选择作品集。');
      context.createdCollection = created[0];
    }
    if (!current()) {
      // Creation was already acknowledged. A cancelled dialog must not move the
      // work, but its collection still belongs in the current account's list.
      if (sameScope(context.ticket) && typeof onRefresh === 'function') await onRefresh();
      return false;
    }
    const result = await onMove(reference(context.item), context.createdCollection.id);
    if (result === false) throw new Error('作品集已创建，作品尚未移入，请重试。');
    return result;
  }
  shell.addEventListener('click', event => {
    if (!visible || state().scope !== scope) { render(); return; }
    const summary = event.target.closest('summary');
    if (summary) { shell.querySelectorAll('details[open]').forEach(element => { if (element !== summary.parentElement) element.open = false; }); return; }
    const button = event.target.closest('button'); if (!button) { closeMenus(); return; } if (button.disabled) return;
    const data = button.dataset;
    if (data.dashView) {
      show(data.dashView);
      // Refresh on deliberate entry, including a second click on this view.
      // Host-driven show/render calls already refresh their data and must not
      // start another request while processing the response.
      if (view === 'collab' && state().mode === 'cloud') perform(onRefresh, [], { loading: true });
      return;
    }
    if (data.dashLayout) { layout = data.dashLayout; render(); focus('layout:' + layout); return; }
    if (data.dashCreate) { closeMenus(); perform(onCreate, [data.dashCreate]); return; }
    const action = data.dashAction;
    if (['new-collection', 'rename-collection', 'delete-collection', 'rename', 'delete', 'move'].includes(action)) { if (!busy) dialogFor(action, button); return; }
    closeMenus();
    const item = findItem(data.dashKind, data.dashId);
    if (action === 'import') { if (!busy) onImport?.(); return; }
    if (action === 'restore-results') { if (!busy) onRestoreResults?.(); return; }
    if (action === 'dismiss-restore') {
      onDismissRestore?.(); render(); shell.querySelector('[data-dash-search]')?.focus(); return;
    }
    if ((action === 'open' || action === 'open-restored') && item) perform(onOpen, [reference(item)]);
    if (action === 'copy' && item?.kind === 'private') perform(onCopy, [reference(item)], { refresh: true, success: '副本已创建。' });
    if (action === 'refresh') perform(onRefresh, [], { loading: true });
    if (action === 'account') perform(onAccount);
    if (personal && action === 'connect-team') perform(async () => {
      if (!await window.flowlineDesktop?.openTeamWindow?.()) throw new Error('请从「文件 → 连接团队服务器」打开连接窗口。');
    });
    if (action === 'trash-private' || action === 'trash-collab') perform(onTrash, [action === 'trash-private' ? 'private' : 'collab']);
    if (action === 'show-mine') show('private');
    if (action === 'clear-filters') { query = ''; type = 'all'; limit = 48; render(); }
    if (action === 'more') { limit += 48; render(); }
  });
  shell.addEventListener('compositionstart', event => { if (event.target.matches('[data-dash-search]')) composing = true; });
  shell.addEventListener('compositionend', event => { if (event.target.matches('[data-dash-search]')) { composing = false; query = event.target.value; limit = 48; render(); } });
  shell.addEventListener('input', event => { if (event.target.matches('[data-dash-search]')) { query = event.target.value; limit = 48; if (!composing && !event.isComposing) render(); } });
  shell.addEventListener('change', event => { if (event.target.matches('[data-dash-type]')) { type = event.target.value; limit = 48; render(); } });
  dialog.addEventListener('input', event => { if (dialogContext && event.target.name === 'name') { if (dialogContext.action === 'move' && dialogContext.createCollection) dialogContext.newCollectionName = event.target.value; else dialogContext.value = event.target.value; } });
  dialog.addEventListener('change', event => { if (dialogContext && event.target.name === 'collection') dialogContext.value = event.target.value; });
  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-dash-close]')) { closeDialog(); return; }
    const context = dialogContext;
    if (!context || context.pending || context.action !== 'move' || !owns(context.ticket)) return;
    if (event.target.closest('[data-dash-move-create]') && typeof onCreateCollection === 'function') context.createCollection = true;
    else if (event.target.closest('[data-dash-move-existing]')) { context.createCollection = false; if (context.createdCollection) context.value = context.createdCollection.id; }
    else return;
    context.error = ''; renderDialog(); dialog.querySelector('input,select,[data-dash-confirm]')?.focus();
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
  dialog.addEventListener('close', () => { if (!dialog.open) dialogContext = null; });
  dialog.addEventListener('submit', event => {
    event.preventDefault(); const context = dialogContext;
    if (!context || context.pending || !owns(context.ticket)) return;
    const name = dialog.querySelector('[name="name"]')?.value.trim();
    const creatingOnMove = context.action === 'move' && context.createCollection;
    if ((['new-collection', 'rename-collection', 'rename'].includes(context.action) || creatingOnMove) && !name) { context.error = '请输入名称'; renderDialog(); dialog.querySelector('input')?.focus(); return; }
    if ((['new-collection', 'rename-collection'].includes(context.action) || creatingOnMove) && [...name].length > 60) { context.error = '作品集名称最多 60 个字'; renderDialog(); dialog.querySelector('input')?.focus(); return; }
    if (creatingOnMove) {
      context.newCollectionName = name;
      perform(() => createCollectionAndMove(context, name), [], { refresh: true, success: '作品已移入新作品集。', context });
      return;
    }
    const { action, item, collection } = context;
    const operations = {
      rename: [onRename, [item && reference(item), name], '作品已重命名。'],
      delete: [onDelete, [item && reference(item)], state().mode === 'cloud' ? '作品已移入回收站。' : '作品已删除。'],
      move: [onMove, [item && reference(item), dialog.querySelector('[name="collection"]')?.value || null], '作品归类已更新。'],
      'new-collection': [onCreateCollection, [name], '作品集已创建。'],
      'rename-collection': [onRenameCollection, [collection?.id, name], '作品集已重命名。'],
      'delete-collection': [onDeleteCollection, [collection?.id], '作品集已删除，作品仍保留。'],
    };
    const operation = operations[action];
    if (operation) perform(operation[0], operation[1], { refresh: true, success: operation[2], context });
  });
  root.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key === 'Escape' && !dialog.open) { const menu = shell.querySelector('details[open]'); if (menu) { event.preventDefault(); menu.open = false; menu.querySelector('summary')?.focus(); } }
  });
  dom.addEventListener?.('pointerdown', event => { if (visible && !root.contains(event.target)) closeMenus(); });
  function show(nextView = 'recent') {
    nextView = ({ mine: 'private', shared: 'collab' })[nextView] || nextView;
    if (!visible || nextView !== view) { generation++; busy = null; failure = ''; notice = ''; query = ''; type = 'all'; limit = 48; closeDialog(false); }
    view = ['recent', 'private', 'collab', 'trash'].includes(nextView) || nextView.startsWith('collection:') ? nextView : 'recent';
    visible = true; root.hidden = false; render();
  }
  function hide() { visible = false; root.hidden = true; generation++; busy = null; closeDialog(false); closeMenus(); }
  function reset() { hide(); initialized = false; scope = undefined; view = 'recent'; query = ''; type = 'all'; layout = 'grid'; failure = ''; notice = ''; previewCache.clear(); }
  return { render, show, hide, reset, isVisible: () => visible, getView: () => view };
}
