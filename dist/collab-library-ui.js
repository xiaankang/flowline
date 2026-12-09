import { validateDiagram, diagramToSvg } from './model.js';
import { describeDocumentChanges } from './workspace-library-ui.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => new Date(value).toLocaleString('zh-CN');

/** History is a previewed, revision-fenced edit. Trash restores the existing room. */
export function installCollabLibraryUI({ getAccount, getRoom, prepare, restoreVersion, deleteRoom, openRoom, showModal, modalHeader, closeModal, toast, fetchImpl = globalThis.fetch, root = document }) {
  let epoch = 0, controller = null, panel = null, context = null, mode = 'history', entries = [], selected = null, baseline = null, busy = false, failure = '', purgeConfirm = false;
  const owns = ticket => ticket === epoch && !!panel?.isConnected && root.querySelector('#modal')?.open && getAccount()?.subject === context?.subject && (mode === 'trash' || getRoom()?.id === context?.id);
  function reset() { epoch++; controller?.abort(); controller = null; panel = context = selected = baseline = null; entries = []; busy = false; purgeConfirm = false; }
  async function api(path, options = {}) {
    const response = await fetchImpl(path, { credentials:'same-origin', mode:'same-origin', redirect:'error', cache:'no-store', ...options,
      headers: { Accept:'application/json', 'X-Flowline-Workspace-Owner':context.subject, ...(options.body ? {'Content-Type':'application/json'} : {}) }, signal:controller.signal });
    let data; try { data = await response.json(); } catch { throw new Error('读取结果失败，请刷新确认后重试'); }
    if (!response.ok) throw new Error(data?.error?.message || '操作未完成，请刷新确认后重试');
    return data;
  }
  const path = id => `/api/collab/rooms/${encodeURIComponent(id)}`;
  function changesMarkup() {
    if (mode === 'trash') return '<p>恢复原协作文件及原有成员权限。删除前打开的页面需要重新打开文件，旧草稿不会自动回写。</p>';
    if (mode === 'delete') return '<p>移入回收站后，所有成员暂时无法访问。所有者可在 30 天内恢复；私人副本不受影响。</p>';
    const changes = describeDocumentChanges(baseline.diagram, selected.document);
    return `<div class="version-change-summary"><strong>与当前协作版本比较</strong>${changes.renamed ? `<p>名称：${esc(baseline.diagram.name)} → ${esc(selected.document.name)}</p>` : ''}${[['图形',changes.nodes],['连线',changes.edges]].map(([label,c]) => `<p>${label}：新增 ${c.added} · 删除 ${c.removed} · 修改 ${c.changed}</p>`).join('')}<p>恢复后可继续编辑，并可撤销本次恢复。同伴后续修改会保留；冲突操作会取消或跳过。</p><p>预览后若有人提交新修改，本次恢复会停止，请刷新预览。</p></div>`;
  }
  function render() {
    if (!panel?.isConnected) return;
    const viewer = getRoom()?.role === 'viewer';
    const title = mode === 'trash' ? '协作回收站' : mode === 'delete' ? '删除前预览' : '协作历史版本';
    panel.setAttribute('aria-busy', String(busy));
    panel.innerHTML = `<p class="library-retention">${mode === 'history' ? '自动保留最近 50 个已保存版本。只读成员可以查看；所有者和编辑成员可以恢复。' : mode === 'trash' ? '仅显示你作为所有者删除的协作图，保留 30 天。容量 64 MiB 或 100 份，满后可恢复或彻底删除。' : '删除前会再次核对版本；其他成员有新修改时不会删除。'}</p>${failure ? `<p class="library-error" role="alert">${esc(failure)}</p>` : ''}<div class="file-manager-links"><button type="button" class="button quiet" data-collab-library-refresh ${busy ? 'disabled' : ''}>刷新${mode === 'trash' ? '列表' : '预览'}</button></div><div class="version-layout"><div class="version-list" aria-label="${title}">${entries.length ? entries.map(item => `<button type="button" class="version-item ${selected?.key === item.id ? 'active' : ''}" data-collab-version="${esc(item.id)}" ${busy ? 'disabled' : ''}><strong>${esc(item.name)}</strong><span>${date(mode === 'trash' ? item.deletedAt : item.createdAt)}</span>${mode === 'history' ? `<small>版本 ${item.revision} · ${item.nodeCount} 个图形 · ${item.edgeCount} 条连线</small>` : mode === 'trash' ? `<small>${date(item.expiresAt)} 到期</small>` : ''}</button>`).join('') : mode === 'delete' ? '<p>当前协作文件</p>' : `<p class="library-empty">${busy ? '正在读取…' : mode === 'trash' ? '协作回收站是空的。' : '暂无已保存的版本。'}</p>`}</div><div class="version-detail">${selected && (mode !== 'history' || baseline) ? `<h3>${esc(selected.document.name)}</h3><div class="version-preview" aria-label="${title}预览">${diagramToSvg(selected.document)}</div>${changesMarkup()}<div class="version-actions">${mode === 'history' && viewer ? '<p>当前仅可查看，不能恢复历史版本。</p>' : `<button type="button" class="button ${mode === 'delete' ? 'danger' : 'primary'}" data-collab-library-apply ${busy ? 'disabled' : ''}>${mode === 'trash' ? '恢复协作文件' : mode === 'delete' ? '确认移入协作回收站' : '恢复此协作版本'}</button>`}${mode === 'trash' ? `<button type="button" class="button quiet" data-collab-library-purge ${busy ? 'disabled' : ''}>彻底删除…</button>` : ''}</div>${mode === 'trash' && purgeConfirm ? `<div class="library-purge-confirm"><p>彻底删除后，协作文件、成员权限和历史版本都无法恢复。</p><button type="button" class="button danger" data-collab-library-confirm-purge ${busy ? 'disabled' : ''}>确认彻底删除协作文件</button><button type="button" class="button" data-collab-library-cancel-purge ${busy ? 'disabled' : ''}>取消</button></div>` : ''}` : '<p class="library-empty">选择版本，预览后再恢复。</p>'}</div></div><p class="library-progress" role="status">${busy ? '正在处理，请稍候…' : ''}</p>`;
  }
  async function load(ticket) {
    if (mode !== 'trash') { const prepared = await prepare(); if (!owns(ticket)) return; baseline = prepared; }
    if (mode === 'delete') { selected = { document:baseline.diagram }; return; }
    const data = await api(mode === 'history' ? `${path(context.id)}/history` : '/api/collab/rooms/trash');
    if (!owns(ticket)) return;
    entries = mode === 'history' ? data.versions : data.rooms;
    if (!Array.isArray(entries)) throw new Error('列表格式异常，请重新打开');
  }
  async function refresh() {
    if (busy) return;
    const ticket = epoch; busy = true; failure = ''; purgeConfirm = false; selected = null; baseline = null; render();
    try { await load(ticket); } catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  async function select(id) {
    if (busy || !entries.some(item => item.id === id)) return;
    const ticket = epoch; busy = true; failure = ''; purgeConfirm = false; render();
    try {
      if (mode === 'history') { const prepared = await prepare(); if (!owns(ticket)) return; baseline = prepared; }
      const data = await api(mode === 'history' ? `${path(context.id)}/history/${encodeURIComponent(id)}` : `${path(id)}/trash`);
      if (!owns(ticket)) return;
      selected = { key:id, document:validateDiagram(data.document), deletionToken:data.deletionToken };
    } catch (error) { if (owns(ticket)) { selected = null; failure = error.message; } }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  async function apply() {
    if (busy || !selected || (mode === 'history' && getRoom()?.role === 'viewer')) return;
    const ticket = epoch, identity = context.subject, chosen = selected, view = mode; busy = true; failure = ''; render();
    try {
      if (view === 'history') await restoreVersion(baseline, chosen.document);
      else if (view === 'delete') await deleteRoom(baseline);
      else {
        await api(`${path(chosen.key)}/restore`, { method:'POST', body:JSON.stringify({deletionToken:chosen.deletionToken}) });
        if (!owns(ticket)) return;
        // Restoration is successful even if another open diagram cannot be left yet.
        selected = null; entries = entries.filter(item => item.id !== chosen.key);
        try { await openRoom(chosen.key); } catch (error) { if (owns(ticket)) failure = `文件已恢复。${error.message}；稍后可从协作列表打开。`; return; }
      }
      if (identity !== getAccount()?.subject) return;
      if (owns(ticket)) closeModal();
      toast(view === 'history' ? '协作版本已恢复，可继续编辑或撤销' : view === 'delete' ? '已移入协作回收站，30 天内可恢复' : '协作文件已恢复，成员权限保持不变');
    } catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  async function purge() {
    if (busy || mode !== 'trash' || !selected || !purgeConfirm) return;
    const ticket = epoch, chosen = selected; busy = true; failure = ''; render();
    try {
      await api(`${path(chosen.key)}/trash`, {method:'DELETE',body:JSON.stringify({deletionToken:chosen.deletionToken})});
      if (!owns(ticket)) return;
      selected = null; purgeConfirm = false; await load(ticket); if(owns(ticket))toast('协作文件已彻底删除');
    } catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  async function show(nextMode = 'history') {
    const account = getAccount(), room = getRoom();
    if (!account?.authenticated || !account.allowed) { toast('请先登录有权限的账号'); return; }
    if (nextMode !== 'trash' && !room) { toast('请先打开协作文件'); return; }
    if (nextMode === 'delete' && room?.role !== 'owner') { toast('只有所有者可以删除协作文件'); return; }
    reset(); context = {subject:account.subject,id:room?.id}; mode = nextMode; controller = new AbortController();
    showModal(modalHeader(mode === 'trash' ? '协作回收站' : mode === 'delete' ? '删除协作文件' : '协作版本历史', '先预览再操作，保留其他成员的修改。') + '<div class="modal-body" id="collab-library-panel"></div>');
    root.querySelector('#modal').classList.add('workspace-library-dialog'); panel = root.querySelector('#collab-library-panel');
    panel.addEventListener('click', event => {
      const button = event.target.closest('button'); if (!button || button.disabled) return;
      if (button.dataset.collabVersion) void select(button.dataset.collabVersion);
      if (button.hasAttribute('data-collab-library-refresh')) void refresh();
      if (button.hasAttribute('data-collab-library-apply')) void apply();
      if (button.hasAttribute('data-collab-library-purge')) { purgeConfirm = true; render(); }
      if (button.hasAttribute('data-collab-library-cancel-purge')) { purgeConfirm = false; render(); }
      if (button.hasAttribute('data-collab-library-confirm-purge')) void purge();
    });
    await refresh();
  }
  root.querySelector('#modal')?.addEventListener('close', reset);
  return { show, reset };
}
