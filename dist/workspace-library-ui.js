import { validateDiagram, diagramToSvg } from './model.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => new Date(value).toLocaleString('zh-CN');
const bytes = value => `${(Number(value || 0) / 1048576).toFixed(1)} MiB`;

export function describeDocumentChanges(before, after) {
  const count = (oldItems, newItems) => {
    const old = new Map(oldItems.map(item => [item.id, item])), next = new Map(newItems.map(item => [item.id, item]));
    return {
      added: newItems.filter(item => !old.has(item.id)).length,
      removed: oldItems.filter(item => !next.has(item.id)).length,
      changed: newItems.filter(item => old.has(item.id) && JSON.stringify(item) !== JSON.stringify(old.get(item.id))).length,
    };
  };
  return { renamed: before.name !== after.name, nodes: count(before.nodes, after.nodes), edges: count(before.edges, after.edges) };
}

/** Read-only history/trash preview; restoration uses the normal save queue. */
export function installWorkspaceLibraryUI({ getContext, getDocument, flush, applyVersion, restoreFile, showModal, modalHeader, closeModal, toast, fetchImpl = globalThis.fetch, root = document }) {
  let generation = 0, panel = null, controller = null, mode = 'history', selected = null, baseline = null, busy = false;
  let entries = [], context = null, failure = '';
  const owns = ticket => ticket === generation && panel?.isConnected && getContext().subject === context?.subject && getContext().id === context?.id && getContext().available;
  function reset() { generation++; controller?.abort(); controller = null; panel?.replaceChildren(); panel = null; selected = baseline = context = null; entries = []; busy = false; }
  async function api(path, options = {}) {
    const response = await fetchImpl(path, { credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store', ...options,
      headers: { Accept: 'application/json', 'X-Flowline-Workspace-Owner': context.subject, ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, signal: controller.signal });
    let data; try { data = await response.json(); } catch { throw new Error('暂时无法读取，请重试'); }
    if (!response.ok) throw new Error(data?.error?.message || '操作未完成，请重试');
    return data;
  }
  function summaryMarkup(next) {
    if (mode === 'trash') return `<p>恢复后回到“我的文件”，可继续编辑。不会替换其他文件。</p>`;
    const changes = describeDocumentChanges(baseline, next);
    return `<div class="version-change-summary"><strong>与当前文件比较</strong>${changes.renamed ? `<p>名称：${esc(baseline.name)} → ${esc(next.name)}</p>` : ''}${[['图形',changes.nodes],['连线',changes.edges]].map(([name,c]) => `<p>${name}：新增 ${c.added} · 删除 ${c.removed} · 修改 ${c.changed}</p>`).join('')}<p>应用后仍可编辑，点击工具栏“撤销”可恢复应用前的内容。</p></div>`;
  }
  function render() {
    if (!panel?.isConnected) return;
    panel.innerHTML = `<p class="library-retention">${mode === 'history' ? '每份文件保留最近 50 个已保存版本；账号历史容量 128 MiB，超出时移除最早版本。' : '已删除文件保留 30 天；回收站容量 64 MiB，满后需要先恢复或彻底删除。'}</p>${failure ? `<p class="library-error" role="alert">${esc(failure)}</p>` : ''}<div class="version-layout"><div class="version-list" aria-label="${mode === 'history' ? '历史版本' : '回收站文件'}">${entries.length ? entries.map(item => `<button type="button" class="version-item ${selected?.key === item.id ? 'active' : ''}" data-version="${esc(item.id)}" ${busy ? 'disabled' : ''}><strong>${esc(item.name)}</strong><span>${date(mode === 'history' ? item.createdAt : item.deletedAt)}</span><small>${item.nodeCount} 个图形 · ${item.edgeCount} 条连线 · ${bytes(item.bytes)}</small>${mode === 'trash' ? `<small>${date(item.expiresAt)} 到期</small>` : ''}</button>`).join('') : `<p class="library-empty">${busy ? '正在读取…' : mode === 'history' ? '文件保存后，这里会自动保留版本。' : '回收站是空的。'}</p>`}</div><div class="version-detail">${selected ? `<h3>${esc(selected.document.name)}</h3><div class="version-preview" aria-label="${mode === 'history' ? '历史版本' : '删除文件'}预览">${diagramToSvg(selected.document)}</div>${summaryMarkup(selected.document)}<div class="version-actions"><button type="button" class="button primary" data-library-restore ${busy ? 'disabled' : ''}>${mode === 'history' ? '恢复此版本' : '恢复文件'}</button>${mode === 'trash' ? `<button type="button" class="button quiet" data-library-purge ${busy ? 'disabled' : ''}>彻底删除…</button>` : ''}</div>` : `<p class="library-empty">选择左侧项目，先预览再恢复。</p>`}</div></div><p class="library-progress" role="status">${busy ? '正在处理，请稍候…' : ''}</p>`;
  }
  async function loadEntries(ticket) {
    const data = await api(mode === 'history' ? `/api/workspace/history/${encodeURIComponent(context.id)}` : '/api/workspace/trash');
    if (!owns(ticket)) return;
    entries = mode === 'history' ? data.versions : data.documents;
    if (!Array.isArray(entries)) throw new Error('列表格式异常，请重新打开');
  }
  async function select(id) {
    if (busy) return;
    const ticket = generation; busy = true; failure = ''; render();
    try {
      const data = await api(mode === 'history' ? `/api/workspace/history/${encodeURIComponent(context.id)}/${encodeURIComponent(id)}` : `/api/workspace/trash/${encodeURIComponent(id)}`);
      if (!owns(ticket)) return;
      selected = { key: id, document: validateDiagram(data.document), deletedAt: data.deletedAt, deletionToken:data.deletionToken };
    } catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  async function restore() {
    if (busy || !selected) return;
    const ticket = generation; busy = true; failure = ''; render();
    try {
      const result = await (mode === 'history' ? applyVersion(selected.document, baseline) : restoreFile(selected.document));
      if (result !== false && owns(ticket)) { closeModal(); toast(mode === 'history' ? '历史版本已恢复，可继续编辑或撤销' : '文件已从回收站恢复'); }
    } catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  function confirmPurge() {
    if (busy || !selected) return;
    const detail = panel.querySelector('.version-detail');
    const warning = document.createElement('div'); warning.className = 'library-purge-confirm';
    warning.innerHTML = '<p>彻底删除后，文件和它的历史版本都无法恢复。</p><button type="button" class="button danger" data-library-confirm-purge>确认彻底删除</button><button type="button" class="button" data-library-cancel-purge>取消</button>';
    detail.querySelector('.library-purge-confirm')?.remove(); detail.append(warning);
  }
  async function purge() {
    if (busy || !selected) return;
    const ticket = generation, id = selected.document.id; busy = true; failure = ''; render();
    try {
      await api(`/api/workspace/trash/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ expectedDeletedAt: selected.deletedAt, expectedDeletionToken:selected.deletionToken }) });
      if (!owns(ticket)) return;
      selected = null; await loadEntries(ticket);
    } catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  async function show(nextMode = 'history') {
    const next = getContext();
    if (!next.available) { toast(next.room ? '协作图请先保存私人副本，再使用版本历史；协作中可撤销自己的操作' : '版本历史与回收站需要进入已登录的 Docker 私人空间'); return; }
    reset(); context = { ...next }; mode = nextMode; controller = new AbortController();
    const ticket = generation;
    showModal(modalHeader(mode === 'history' ? '版本历史' : '回收站', mode === 'history' ? '查看已保存的内容，预览后恢复。' : '找回误删的文件。') + '<div class="modal-body" id="workspace-library-panel"></div>');
    root.querySelector('#modal').classList.add('workspace-library-dialog');
    panel = root.querySelector('#workspace-library-panel'); busy = true; render();
    panel.addEventListener('click', event => {
      const button = event.target.closest('button'); if (!button) return;
      if (button.dataset.version) select(button.dataset.version);
      if (button.hasAttribute('data-library-restore')) restore();
      if (button.hasAttribute('data-library-purge')) confirmPurge();
      if (button.hasAttribute('data-library-confirm-purge')) purge();
      if (button.hasAttribute('data-library-cancel-purge')) render();
    });
    try { if(mode==='history')await flush();else{try{await flush();}catch(error){if(owns(ticket))failure='当前保存未完成，仍可管理回收站：'+error.message;}} if (!owns(ticket)) return; baseline = structuredClone(getDocument()); await loadEntries(ticket); }
    catch (error) { if (owns(ticket)) failure = error.message; }
    finally { if (owns(ticket)) { busy = false; render(); } }
  }
  return { show, reset };
}
