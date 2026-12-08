import { buildOutlineIndex, createOutlineSession, outlineSubtree } from './outline-model.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const actionButton = (action, label, title = label) => `<button type="button" data-outline-action="${action}" title="${escape(title)}">${escape(label)}</button>`;

export function outlineKeyboardAction(event) {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.key === 'Escape') return 'cancel-text';
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) return 'save-text';
  if (event.metaKey || event.ctrlKey) return null;
  if (event.key === 'Tab') return event.shiftKey ? 'outdent' : 'indent';
  if (event.key === 'Enter' && !event.shiftKey && !event.altKey) return 'add-sibling';
  if (event.altKey && event.key === 'ArrowUp') return 'move-up';
  if (event.altKey && event.key === 'ArrowDown') return 'move-down';
  return null;
}

/** One outline edits the live document; no independent document copy is persisted. */
export function installOutlineUI({ getDocument, getSelection, canEdit, apply, focusNode, toast = () => {}, root = document }) {
  const host = root.querySelector('.workspace'), library = root.querySelector('#mind-library');
  const panel = document.createElement('aside');
  panel.id = 'outline-panel'; panel.className = 'outline-panel'; panel.hidden = true; panel.setAttribute('aria-label', '思维导图大纲');
  panel.innerHTML = `<div class="outline-heading"><div><h2>大纲编辑</h2><span data-outline-count></span></div><button type="button" class="outline-close" data-outline-action="close" aria-label="关闭大纲">×</button></div>
    <p class="outline-intro">改文字、调层级，画布同步更新。层级调整会整理主题布局，可一次撤销。</p>
    <div class="outline-actions" role="toolbar" aria-label="大纲层级工具">${actionButton('add-child', '子主题', '添加子主题')}${actionButton('add-sibling', '同级', '添加同级主题（Enter）')}${actionButton('outdent', '升级', '升级主题（Shift + Tab）')}${actionButton('indent', '降级', '降级主题（Tab）')}${actionButton('move-up', '上移', '上移主题（Alt + ↑）')}${actionButton('move-down', '下移', '下移主题（Alt + ↓）')}${actionButton('delete', '删除分支')}</div>
    <div class="outline-message" data-outline-message role="status" hidden></div><div class="outline-conflict" data-outline-conflict hidden><span>输入还在这里。核对后选择：</span>${actionButton('keep-draft', '保留我的文字')}${actionButton('use-current', '采用画布文字')}</div>
    <div class="outline-delete-confirm" data-outline-delete hidden><p data-outline-delete-copy></p>${actionButton('confirm-delete', '确认删除分支')}${actionButton('cancel-delete', '取消')}</div>
    <div class="outline-list" data-outline-list role="tree" aria-label="主题大纲"></div>
    <div class="outline-empty" data-outline-empty hidden><p>写下第一个主题，开始搭建大纲。</p>${actionButton('add-root', '添加中心主题')}</div>
    <p class="outline-shortcuts">⌘ / Ctrl+Enter 保存文字 · Enter 新建同级<br>Tab 降级 · Shift+Tab 升级<br>Shift+Enter 换行 · Esc 取消文字修改</p>`;
  host.insertBefore(panel, host.querySelector('.canvas-area'));
  const toggle = document.createElement('button'); toggle.type = 'button'; toggle.className = 'button full primary-soft outline-toggle'; toggle.textContent = '大纲编辑'; toggle.setAttribute('aria-controls', 'outline-panel'); toggle.setAttribute('aria-expanded', 'false');
  library.prepend(toggle);
  const list = panel.querySelector('[data-outline-list]'), message = panel.querySelector('[data-outline-message]');
  let openState = false, documentId = null, signature = '', index = null, activeId = null, draft = null, notice = '', pendingDelete = null, restoringFocus = false;
  const session = createOutlineSession({ getDocument, canEdit, apply, onUpdate: update });
  const listeners = [];
  function listen(target, type, listener, options) { target.addEventListener(type, listener, options); listeners.push(() => target.removeEventListener(type, listener, options)); }
  function currentNode(id = activeId) { return getDocument()?.nodes.find(node => node.id === id); }
  function selectedId() { const selected = getSelection?.()?.nodes?.[0]; return selected && currentNode(selected) ? selected : currentNode(activeId) ? activeId : null; }
  function field(id) { return [...list.querySelectorAll('[data-outline-id]')].find(element => element.dataset.outlineId === id); }
  function setNotice(value) { notice = value; update(); }

  function reset() {
    session.reset(); draft = null; pendingDelete = null; activeId = null; documentId = null; signature = ''; notice = ''; index = null;
    list.replaceChildren(); message.textContent = ''; panel.querySelector('[data-outline-conflict]').hidden = true; panel.querySelector('[data-outline-delete]').hidden = true;
    close(false);
  }
  function open() { if (getDocument()?.kind !== 'mind') return toast('请先打开一份思维导图。'); openState = true; panel.hidden = false; host.classList.add('outline-open'); toggle.setAttribute('aria-expanded', 'true'); update(); }
  function close(commit = true) {
    if (commit && draft && draft.value !== draft.baseLabel) { commitDraft().then(ok => { if (ok) close(false); }); return; }
    openState = false; panel.hidden = true; host.classList.remove('outline-open'); toggle.setAttribute('aria-expanded', 'false');
  }

  function renderRows() {
    const focused = document.activeElement, focusedId = focused?.dataset?.outlineId;
    const caret = focusedId ? [focused.selectionStart, focused.selectionEnd, focused.selectionDirection] : null, scroll = list.scrollTop;
    const readOnly = !canEdit();
    list.innerHTML = index.rows.map(row => `<div class="outline-row" role="treeitem" aria-level="${row.depth + 1}" aria-selected="false" data-outline-row="${escape(row.id)}" style="--outline-depth:${Math.min(row.depth, 8)}"><button type="button" class="outline-locate" data-outline-locate="${escape(row.id)}" aria-label="定位主题：${escape(row.node.label.slice(0, 50) || '未命名主题')}" title="定位画布中的主题">${row.depth > 8 ? `<span>${row.depth + 1}</span>` : '•'}</button><textarea rows="1" maxlength="4000" data-outline-id="${escape(row.id)}" aria-label="主题文字：${escape(row.node.label.slice(0, 50) || '未命名主题')}" ${readOnly ? 'readonly' : ''} placeholder="主题文字">${escape(draft?.id === row.id ? draft.value : row.node.label)}</textarea></div>`).join('');
    if (focusedId && field(focusedId)) {
      restoringFocus = true; field(focusedId).focus({ preventScroll: true }); field(focusedId).setSelectionRange(...caret); restoringFocus = false;
    }
    list.scrollTop = scroll;
  }
  function update() {
    const doc = getDocument();
    if (documentId !== doc?.id) {
      session.reset(); documentId = doc?.id; signature = ''; draft = null; pendingDelete = null; notice = ''; activeId = null;
    }
    if (!openState) return;
    if (doc?.kind !== 'mind') { close(false); return; }
    if (draft && draft.value === draft.baseLabel) {
      const current = currentNode(draft.id);
      if (current) draft.baseLabel = draft.value = current.label;
      else draft = null;
    }
    const nextSignature = JSON.stringify([doc.id, doc.nodes.map(node => [node.id, node.label]), doc.edges.map(edge => [edge.id, edge.source, edge.target])]);
    if (nextSignature !== signature) { index = buildOutlineIndex(doc); signature = nextSignature; renderRows(); }
    if (!index) return;
    const selected = selectedId(); if (selected) activeId = selected;
    if (draft && !currentNode(draft.id)) { notice = '正在编辑的主题已被删除，未提交文字已保留。'; draft.conflict = true; }
    else if (draft && currentNode(draft.id)?.label !== draft.baseLabel && currentNode(draft.id)?.label !== draft.value) { notice = '这个主题的文字已被其他操作更新，未提交文字已保留。'; draft.conflict = true; }
    panel.setAttribute('aria-busy', String(session.busy));
    panel.querySelector('[data-outline-count]').textContent = `${doc.nodes.length} 个主题`;
    panel.querySelector('[data-outline-empty]').hidden = !!doc.nodes.length;
    panel.querySelector('[data-outline-conflict]').hidden = !draft?.conflict;
    panel.querySelector('[data-outline-delete]').hidden = !pendingDelete;
    panel.querySelector('[data-outline-delete-copy]').textContent = pendingDelete ? `删除“${currentNode(pendingDelete)?.label?.slice(0, 50) || '这个主题'}”及其 ${Math.max(0, outlineSubtree(index, pendingDelete).size - 1)} 个子主题？可用撤销恢复。` : '';
    const status = notice || (session.busy ? '正在应用大纲修改…' : !canEdit() ? '当前为只读，可浏览大纲并定位主题。' : !index.valid ? index.errors.join(' ') + ' 可继续编辑文字，层级调整暂不可用。' : '');
    message.textContent = status; message.hidden = !status;
    for (const row of list.querySelectorAll('[data-outline-row]')) row.setAttribute('aria-selected', String(row.dataset.outlineRow === activeId));
    for (const element of list.querySelectorAll('textarea')) { element.readOnly = !canEdit() || session.busy; }
    for (const button of panel.querySelectorAll('[data-outline-action]')) {
      const action = button.dataset.outlineAction;
      button.disabled = action === 'close' ? session.busy : ['cancel-delete', 'use-current'].includes(action) ? session.busy : !canEdit() || session.busy || (!index.valid && !['keep-draft'].includes(action)) || (!activeId && action !== 'add-root') || (action === 'keep-draft' && !currentNode(draft?.id));
    }
  }

  async function commitDraft(force = false) {
    if (!draft) return true;
    if (session.busy) return false;
    const pending = draft, node = currentNode(pending.id);
    if (!node) { pending.conflict = true; setNotice('主题已被删除，请先复制输入留存，再采用画布文字。'); return false; }
    if (pending.value === node.label) { draft = null; notice = ''; update(); return true; }
    if (!force && node.label !== pending.baseLabel) { pending.conflict = true; setNotice('这个主题的文字已变化。请核对后选择保留输入或采用画布文字。'); return false; }
    try {
      const result = await session.perform({ type: 'rename', id: pending.id, label: pending.value });
      if (result.stale) return false;
      if (draft === pending) draft = null;
      notice = ''; update(); return true;
    } catch (error) { pending.conflict = true; setNotice(error.message); return false; }
  }
  async function perform(type, id = selectedId()) {
    if (!await commitDraft()) return;
    try {
      const result = await session.perform({ type, id });
      if (result.stale) return;
      pendingDelete = null; notice = '';
      const nextFocus = result.focusId || null;
      // Synchronize canvas selection before redraw. Otherwise update() can
      // replace the newly-created topic with the old canvas selection.
      if (nextFocus) focusNode?.(nextFocus);
      activeId = nextFocus; signature = ''; update();
      if (nextFocus) {
        const target = field(nextFocus); target?.focus();
        if (type.startsWith('add-')) target?.select();
        target?.scrollIntoView({ block: 'nearest' });
      }
    } catch (error) { setNotice(error.message); }
  }

  listen(toggle, 'click', () => openState ? close() : open());
  listen(panel, 'pointerdown', event => { if (event.target.closest('button') && document.activeElement?.dataset?.outlineId) event.preventDefault(); });
  listen(panel, 'click', async event => {
    const locate = event.target.closest('[data-outline-locate]');
    if (locate) { if (await commitDraft()) { activeId = locate.dataset.outlineLocate; focusNode?.(activeId); field(activeId)?.focus(); update(); } return; }
    const control = event.target.closest('[data-outline-action]'); if (!control || control.disabled) return;
    const action = control.dataset.outlineAction;
    if (action === 'close') return close();
    if (action === 'keep-draft') return commitDraft(true);
    if (action === 'use-current') { draft = null; notice = ''; signature = ''; update(); return; }
    if (action === 'delete') { if (!await commitDraft()) return; pendingDelete = selectedId(); update(); return; }
    if (action === 'cancel-delete') { pendingDelete = null; update(); return; }
    if (action === 'confirm-delete') return perform('delete', pendingDelete);
    return perform(action);
  });
  listen(panel, 'focusin', async event => {
    const id = event.target.dataset.outlineId; if (!id || restoringFocus) return;
    if (draft && draft.id !== id && draft.value !== draft.baseLabel) {
      if (!await commitDraft()) { field(draft?.id)?.focus(); return; }
      if (!openState || !currentNode(id)) return;
    }
    activeId = id;
    if (!draft || draft.id !== id) draft = { id, baseLabel: currentNode(id)?.label || '', value: event.target.value, conflict: false };
    focusNode?.(id); update();
  });
  listen(panel, 'input', event => {
    const id = event.target.dataset.outlineId; if (!id || !canEdit() || session.busy) return;
    if (!draft) draft = { id, baseLabel: currentNode(id)?.label || '', value: event.target.value, conflict: false };
    if (draft.id === id) { draft.value = event.target.value; notice = ''; }
  });
  listen(panel, 'focusout', event => { if (event.target.dataset.outlineId && draft && event.relatedTarget?.closest?.('#outline-panel') !== panel) commitDraft(); });
  listen(panel, 'keydown', event => {
    const id = event.target.dataset.outlineId, action = outlineKeyboardAction(event); if (!id || !action) return;
    if (action === 'cancel-text') { event.preventDefault(); event.stopPropagation(); draft = null; notice = ''; signature = ''; update(); return; }
    if (action === 'save-text' && canEdit()) { event.preventDefault(); event.stopPropagation(); commitDraft().then(ok => { if (ok) toast('主题文字已更新'); }); return; }
    if (action && canEdit()) { event.preventDefault(); event.stopPropagation(); perform(action, id); }
  });
  return { update, open, close, reset,
    hasPending: () => session.busy || !!draft && draft.value !== draft.baseLabel,
    async flush() { await session.whenIdle(); return commitDraft(); },
    destroy() { reset(); listeners.forEach(remove => remove()); panel.remove(); toggle.remove(); } };
}
