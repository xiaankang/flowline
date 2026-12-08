import { branchIndex, createFoldStateStore, searchDiagram } from './diagram-navigation-model.js';

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const searchIcon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="10" cy="10" r="6.5"/><path d="m15 15 6 6"/></svg>';

/** Fold/search state belongs to the viewer, never to a shared diagram snapshot. */
export function installDiagramNavigation({ canvas, getDocument, getScope, beforeNavigate = () => {}, onStatus = () => {}, storage } = {}) {
  if (storage === undefined) { try { storage = window.localStorage; } catch { storage = null; } }
  const store = createFoldStateStore(storage), listeners = [];
  let scope = null, busy = false, open = false, results = [], active = -1, request = 0, warned = false;
  const area = document.querySelector('.canvas-area'), toolbar = document.querySelector('.edit-toolbar');
  const searchButton = document.createElement('button');
  searchButton.className = 'icon-button diagram-search-toggle'; searchButton.type = 'button';
  searchButton.setAttribute('aria-label', '搜索图中内容'); searchButton.title = '搜索图中内容 ⌘ / Ctrl F';
  searchButton.setAttribute('aria-expanded', 'false'); searchButton.innerHTML = searchIcon;
  toolbar.append(searchButton);
  const foldTools = document.createElement('div'); foldTools.className = 'diagram-fold-tools'; foldTools.hidden = true;
  foldTools.innerHTML = '<button type="button" data-fold-all title="仅收起当前视图，不改变文件">全部折叠</button><span aria-hidden="true"></span><button type="button" data-expand-all>全部展开</button>';
  area.append(foldTools);
  const panel = document.createElement('section'); panel.className = 'diagram-search-panel'; panel.hidden = true;
  panel.setAttribute('aria-label', '图中搜索');
  panel.innerHTML = '<div class="diagram-search-header"><label for="diagram-search-input">搜索图中内容</label><button type="button" class="icon-button" data-close-search aria-label="关闭图中搜索">×</button></div><input id="diagram-search-input" type="search" maxlength="2000" placeholder="查找主题或连线文字…" autocomplete="off"><div class="diagram-search-summary"><span role="status" aria-live="polite" data-search-count></span><div><button type="button" data-search-previous aria-label="上一个搜索结果" title="上一个 Shift + Enter">↑</button><button type="button" data-search-next aria-label="下一个搜索结果" title="下一个 Enter">↓</button></div></div><div class="diagram-search-results" role="list" aria-label="搜索结果"></div><p class="diagram-search-help">Enter 定位下一个 · Esc 关闭<br>隐藏主题会自动展开，文件内容保持不变</p>';
  area.append(panel);
  const input = panel.querySelector('input'), count = panel.querySelector('[data-search-count]'), list = panel.querySelector('.diagram-search-results');
  const on = (target, type, fn, options) => { target.addEventListener(type, fn, options); listeners.push(() => target.removeEventListener(type, fn, options)); };
  const currentScope = () => { const value = getScope(); return typeof value === 'string' && value ? value : null; };
  const enabled = () => !!scope && !document.body.classList.contains('workspace-locked');
  function remember(ids) {
    if (!scope || busy) return;
    if (!store.write(scope, ids) && !warned) { warned = true; onStatus('当前浏览器无法保存折叠视图；文件内容仍会正常保存'); }
  }
  const previousFoldChange = canvas.callbacks.onFoldChange;
  canvas.callbacks.onFoldChange = ids => { previousFoldChange?.(ids); remember(ids); update(); };
  function renderResults() {
    const previousId = results[active] ? `${results[active].type}:${results[active].id}` : null;
    results = searchDiagram(getDocument(), input.value);
    const matching = results.findIndex(result => `${result.type}:${result.id}` === previousId);
    active = matching >= 0 ? matching : -1;
    count.textContent = !input.value.trim() ? '输入文字开始查找' : !results.length ? '没有找到匹配内容' : `${results.length} 处匹配${active >= 0 ? ` · 第 ${active + 1} 处` : ''}`;
    panel.querySelector('[data-search-previous]').disabled = !results.length;
    panel.querySelector('[data-search-next]').disabled = !results.length;
    // Keep the result list bounded while retaining all matches for keyboard navigation.
    const start = active >= 100 ? Math.max(0, active - 50) : 0;
    list.innerHTML = results.slice(start, start + 100).map((result, index) => `<div role="listitem"><button type="button" data-search-result="${start + index}" class="diagram-search-result${active === start + index ? ' active' : ''}" aria-current="${active === start + index}"><span>${result.type === 'edge' ? '连线' : '主题'}</span><strong>${escapeHtml(result.label)}</strong><small>${escapeHtml(result.detail)}</small></button></div>`).join('');
    if (results.length > 100) list.insertAdjacentHTML('beforeend', '<p class="diagram-search-more">结果较多，可用上下按钮继续逐项定位</p>');
  }
  function closeSearch({ focus = true } = {}) {
    open = false; request++; panel.hidden = true; searchButton.setAttribute('aria-expanded', 'false');
    if (focus && enabled()) canvas.svg.focus({ preventScroll: true });
  }
  async function openSearch() {
    update(); if (!enabled() || document.querySelector('dialog[open]')) return;
    const generation = ++request, originalScope = scope;
    if (await beforeNavigate() === false) return false;
    if (generation !== request || originalScope !== currentScope() || !enabled()) return;
    open = true; panel.hidden = false; searchButton.setAttribute('aria-expanded', 'true'); renderResults(); input.focus(); input.select();
  }
  async function locate(index) {
    if (!enabled() || !results.length) return false;
    const item = results[(index + results.length) % results.length], originalScope = scope, generation = ++request;
    if (await beforeNavigate() === false) return false;
    if (generation !== request || originalScope !== currentScope() || !enabled()) return false;
    const found = canvas.focusElements(item.type === 'node' ? { nodes: [item.id] } : { edges: [item.id] });
    if (!found) { renderResults(); return false; }
    active = results.findIndex(result => result.type === item.type && result.id === item.id); renderResults();
    list.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }); return true;
  }
  async function focusNode(id) {
    update(); if (!enabled()) return false;
    const originalScope = scope, generation = ++request;
    if (await beforeNavigate() === false) return false;
    if (generation !== request || originalScope !== currentScope() || !enabled()) return false;
    return canvas.focusElements({ nodes: [id] });
  }
  function update() {
    if (busy) return;
    busy = true;
    try {
      const nextScope = currentScope(), diagram = getDocument();
      if (nextScope !== scope) {
        scope = nextScope; warned = false; input.value = ''; results = []; active = -1; closeSearch({ focus: false });
        list.innerHTML = ''; count.textContent = '';
        canvas.setCollapsed(scope ? store.read(scope) : []);
        if (canvas.getCollapsed().length) canvas.fit();
      }
      const index = branchIndex(diagram), hasBranches = index.valid && [...index.descendants.values()].some(value => value > 0);
      searchButton.disabled = !scope;
      foldTools.hidden = diagram?.kind !== 'mind' || !scope;
      foldTools.querySelector('[data-fold-all]').disabled = !hasBranches;
      foldTools.querySelector('[data-expand-all]').disabled = !canvas.getCollapsed().length;
      foldTools.title = index.valid ? '折叠仅影响你自己的视图' : '存在循环或多个父主题，请先整理为树状结构再折叠';
      if (open) renderResults();
    } finally { busy = false; }
  }
  function reset() {
    scope = null; warned = false; input.value = ''; results = []; active = -1;
    list.innerHTML = ''; count.textContent = '';
    closeSearch({ focus: false }); busy = true; try { canvas.setCollapsed([]); } finally { busy = false; }
    foldTools.hidden = true; searchButton.disabled = true;
  }
  on(searchButton, 'click', () => { if (open) closeSearch(); else openSearch().catch(error => onStatus(error.message)); });
  // Buttons here are navigation controls. Their Enter/Delete/arrows must not
  // fall through to the editor's document-wide shape shortcuts.
  for (const element of [searchButton, panel, foldTools]) on(element, 'keydown', event => event.stopPropagation());
  on(panel.querySelector('[data-close-search]'), 'click', () => closeSearch());
  on(input, 'input', () => { active = -1; results = []; renderResults(); });
  on(panel.querySelector('[data-search-previous]'), 'click', () => locate(active < 0 ? results.length - 1 : active - 1).catch(error => onStatus(error.message)));
  on(panel.querySelector('[data-search-next]'), 'click', () => locate(active + 1).catch(error => onStatus(error.message)));
  on(list, 'click', event => { const item = event.target.closest('[data-search-result]'); if (item) locate(Number(item.dataset.searchResult)).catch(error => onStatus(error.message)); });
  on(foldTools, 'click', async event => {
    const collapse = event.target.closest('[data-fold-all]'), expand = event.target.closest('[data-expand-all]');
    if ((!collapse && !expand) || !enabled()) return;
    const originalScope = scope, generation = ++request;
    try {
      if (await beforeNavigate() === false) return false;
      if (generation !== request || originalScope !== currentScope() || !enabled()) return;
      const index = branchIndex(getDocument());
      canvas.setCollapsed(collapse ? index.roots : [], { notify: true }); canvas.fit(); update();
    } catch (error) { onStatus(error.message); }
  });
  on(document, 'keydown', event => {
    if (event.isComposing || document.body.classList.contains('workspace-locked') || document.querySelector('dialog[open]')) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && event.target.closest('#app')) {
      event.preventDefault(); event.stopImmediatePropagation(); openSearch().catch(error => onStatus(error.message));
    } else if (open && event.key === 'Escape') {
      event.preventDefault(); event.stopImmediatePropagation(); closeSearch();
    } else if (open && panel.contains(event.target) && event.target === input && event.key === 'Enter') {
      event.preventDefault(); event.stopImmediatePropagation(); locate(event.shiftKey ? active < 0 ? results.length - 1 : active - 1 : active + 1).catch(error => onStatus(error.message));
    }
  }, true);
  update();
  return { update, reset, focusNode, openSearch, closeSearch, destroy() { reset(); listeners.forEach(remove => remove()); canvas.callbacks.onFoldChange = previousFoldChange; searchButton.remove(); foldTools.remove(); panel.remove(); } };
}
