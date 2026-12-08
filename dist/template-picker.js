import { TEMPLATES, createDiagram, clone } from './model.js';
import { createTemplateStore, instantiateTemplate } from './template-store.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const categories = [['all', '全部模板'], ['work', '工作效率'], ['life', '学习生活'], ['writing', '写作创作'], ['mine', '我的模板']];
const typeName = kind => kind === 'mind' ? '思维导图' : '流程图';

export function installTemplatePicker({ getDoc, onCreate, showModal, modalHeader, preview, icon, toast, storage = localStorage, getLocation = () => '此浏览器' }) {
  // Storage is read on demand, so a damaged personal library never blocks built-ins.
  const store = createTemplateStore(storage);
  const modal = document.querySelector('#modal');
  const content = document.querySelector('#modal-content');
  const graphs = new Map();
  let state = { category: 'all', kind: 'all', query: '' }, custom = [], storeError = '', pendingSnapshot, previewScale = 1;

  function graph(template) {
    if (template.personal) return template.diagram;
    if (!graphs.has(template.id)) graphs.set(template.id, createDiagram(template.id));
    return graphs.get(template.id);
  }
  function entries() {
    return [...TEMPLATES.filter(t => !t.blank), ...custom.map(t => ({ ...t, category: 'mine', tags: [], personal: true }))];
  }
  function find(id) { return entries().find(t => t.id === id); }
  function loadCustom() {
    try { custom = store.list(); storeError = ''; }
    catch (error) { custom = []; storeError = error.message || '个人模板读取失败，请保留浏览器数据后重试。'; }
  }
  function present(html, compact = false) {
    showModal(html, compact);
    modal.classList.toggle('template-dialog', !compact);
  }
  function show({ keepFilters = false } = {}) {
    if (!keepFilters) state = { category: 'all', kind: 'all', query: '' };
    loadCustom();
    present(modalHeader('新建画布', '从空白开始，或挑一张模板继续。') + `
      <div class="template-workbench">
        <div class="blank-starts">
          <button class="blank-start" data-tpl-start="blank">${icon('flow')}<div><strong>空白流程图</strong><span>自由放置图形，连接每一步</span></div>${icon('arrow')}</button>
          <button class="blank-start" data-tpl-start="blank-mind">${icon('branch')}<div><strong>空白思维导图</strong><span>从一个中心主题展开</span></div>${icon('arrow')}</button>
        </div>
        <div class="template-controls"><label class="template-search"><span class="sr-only">搜索模板</span><input id="template-search" type="search" placeholder="搜索模板，如：审批、读书、故事…" value="${esc(state.query)}" maxlength="100"></label><label class="template-kind"><span class="sr-only">模板类型</span><select id="template-kind" aria-label="模板类型"><option value="all">全部类型</option><option value="flow">流程图</option><option value="mind">思维导图</option></select></label></div>
        <nav class="template-filters" aria-label="模板分类">${categories.map(([key, label]) => `<button data-tpl-category="${key}" aria-pressed="${state.category === key}">${label}${key === 'mine' ? ` <span>${custom.length}</span>` : ''}</button>`).join('')}</nav>
        ${storeError ? `<p class="template-store-error" role="alert">${esc(storeError)} 内置模板仍可使用。</p>` : ''}
        <div id="template-results"></div>
      </div><div class="modal-footer template-footer"><span class="muted">新建会保留原文件。个人模板保存在${esc(getLocation())}。</span><button class="button" data-tpl-save ${!getDoc().nodes.length || storeError ? 'disabled' : ''}>${icon('plus')}保存当前图为模板</button></div>`);
    content.querySelector('#template-kind').value = state.kind;
    renderResults();
  }
  function renderResults() {
    const query = state.query.trim().toLocaleLowerCase();
    const matches = entries().filter(t => (state.category === 'all' || t.category === state.category) && (state.kind === 'all' || t.kind === state.kind) && query.split(/\s+/).every(term => [t.name, t.description, typeName(t.kind), ...(t.tags || [])].join(' ').toLocaleLowerCase().includes(term)));
    const heading = categories.find(([key]) => key === state.category)?.[1] || '全部模板';
    content.querySelector('#template-results').innerHTML = `<div class="template-results-line"><h3>${heading}</h3><span role="status">${matches.length} 个模板</span></div>` + (matches.length ? `<div class="template-catalog">${matches.map(t => `<article class="catalog-card"><button class="catalog-preview" data-tpl-preview="${esc(t.id)}" aria-label="预览 ${esc(t.name)}">${preview(graph(t))}</button><div class="catalog-info"><h3>${esc(t.name)}</h3><span class="template-tag">${typeName(t.kind)}</span><p>${esc(t.description || '你保存的专属绘图结构')}</p></div><div class="catalog-actions"><button class="text-button" data-tpl-preview="${esc(t.id)}">放大预览</button>${t.personal ? `<button class="icon-button" data-tpl-delete="${esc(t.id)}" aria-label="删除模板 ${esc(t.name)}" title="删除模板">${icon('trash')}</button>` : ''}<button class="button primary-soft" data-tpl-use="${esc(t.id)}">使用模板</button></div></article>`).join('')}</div>` : `<div class="template-empty">${icon(state.category === 'mine' && !custom.length ? 'folder' : 'grid')}<h3>${state.category === 'mine' && !custom.length ? '把常用结构留给下次' : '没有找到匹配的模板'}</h3><p>${state.category === 'mine' && !custom.length ? '将当前画布存为模板，之后一键新建。' : '换个关键词，或查看全部模板。'}</p><button class="button" data-tpl-reset>查看全部模板</button></div>`);
  }
  function details(id) {
    const t = find(id); if (!t) return;
    const d = graph(t);
    present(modalHeader(esc(t.name), `${typeName(t.kind)} · ${d.nodes.length} 个图形 · ${d.edges.length} 条连线`) + `<div class="template-detail"><div class="template-preview-controls"><span>放大后可滚动查看</span><button class="icon-button" data-tpl-preview-zoom="out" aria-label="缩小预览">${icon('minus')}</button><button class="preview-scale" data-tpl-preview-zoom="fit" aria-label="适应预览" title="适应预览">100%</button><button class="icon-button" data-tpl-preview-zoom="in" aria-label="放大预览图">${icon('plus')}</button></div><div class="template-large-preview"><div class="template-preview-stage">${preview(d)}</div></div><div class="template-detail-info"><h3>适合这样用</h3><p>${esc(t.description || '复用你保存的结构，自由修改内容。')}</p><div class="template-detail-tags">${(t.tags || []).map(tag => `<span>${esc(tag)}</span>`).join('')}</div></div></div><div class="modal-footer"><button class="button" data-tpl-back>返回模板库</button><button class="button primary" data-tpl-use="${esc(t.id)}">${icon('plus')}使用此模板新建</button></div>`);
    zoomPreview('fit');
  }
  function zoomPreview(direction) {
    const frame = content.querySelector('.template-large-preview'), svg = frame?.querySelector('svg');
    if (!svg) return;
    const bounds = svg.viewBox.baseVal;
    const fit = Math.min((frame.clientWidth - 32) / bounds.width, (frame.clientHeight - 32) / bounds.height);
    previewScale = direction === 'fit' ? fit : Math.min(3, Math.max(.1, previewScale * (direction === 'in' ? 1.5 : 1 / 1.5)));
    svg.style.width = `${bounds.width * previewScale}px`; svg.style.height = `${bounds.height * previewScale}px`;
    content.querySelector('.preview-scale').textContent = `${Math.round(previewScale * 100)}%`;
    if (direction === 'fit') { frame.scrollTop = 0; frame.scrollLeft = 0; }
  }
  function use(id) {
    try {
      const t = find(id); if (!t) return;
      // All IDs are regenerated and the stored template is never the editable instance.
      onCreate(t.personal ? instantiateTemplate(t.diagram, { name: t.name }) : createDiagram(t.id));
    } catch (error) { toast(error.message); }
  }
  function saveForm() {
    // Presenting a modal commits any inline edit before capturing the snapshot.
    present(modalHeader('存为我的模板', '保留结构与样式，下次直接复用。') + `<form id="save-template-form" class="template-save-form"><div class="modal-body"><label class="field">模板名称<input name="name" aria-label="模板名称" maxlength="80" required></label><label class="field">用途说明（可选）<textarea name="description" aria-label="用途说明" maxlength="200" rows="3" placeholder="例如：每周复盘时，替换内容即可使用"></textarea></label><p class="help-text">保存的是当前画布的独立副本，之后编辑文件不会改变模板。最多保存 30 个个人模板。</p><p id="template-save-error" class="template-store-error" role="alert" hidden></p></div><div class="modal-footer"><button type="button" class="button" data-tpl-back>取消</button><button type="submit" class="button primary">保存模板</button></div></form>`, true);
    pendingSnapshot = clone(getDoc());
    const form = content.querySelector('form');
    form.elements.name.value = pendingSnapshot.name.slice(0, 80);
    form.elements.name.focus(); form.elements.name.select();
    form.onsubmit = event => {
      event.preventDefault();
      try {
        store.save(pendingSnapshot, { name: form.elements.name.value, description: form.elements.description.value });
        state = { category: 'mine', kind: 'all', query: '' };
        pendingSnapshot = null; show({ keepFilters: true }); toast('已保存为个人模板，下次可直接复用');
      } catch (error) { const el = content.querySelector('#template-save-error'); el.textContent = error.message; el.hidden = false; }
    };
  }
  function confirmDelete(id) {
    const t = find(id); if (!t?.personal) return;
    present(modalHeader('删除这个模板？') + `<div class="modal-body confirm-message">删除“${esc(t.name)}”仅移除模板，已经创建的文件会保留。</div><div class="modal-footer"><button class="button" data-tpl-back>取消</button><button class="button danger" data-tpl-confirm-delete="${esc(id)}">删除模板</button></div>`, true);
  }
  content.addEventListener('click', event => {
    const b = event.target.closest('button'); if (!b) return;
    const d = b.dataset;
    if (!Object.keys(d).some(key => key.startsWith('tpl'))) return;
    event.stopPropagation();
    if (d.tplStart) onCreate(createDiagram(d.tplStart));
    else if (d.tplCategory) { state.category = d.tplCategory; content.querySelectorAll('[data-tpl-category]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.tplCategory === state.category))); renderResults(); }
    else if (d.tplPreview) details(d.tplPreview);
    else if (d.tplPreviewZoom) zoomPreview(d.tplPreviewZoom);
    else if (d.tplUse) use(d.tplUse);
    else if ('tplBack' in d) { pendingSnapshot = null; show({ keepFilters: true }); }
    else if ('tplReset' in d) show();
    else if ('tplSave' in d) saveForm();
    else if (d.tplDelete) confirmDelete(d.tplDelete);
    else if (d.tplConfirmDelete) { try { store.remove(d.tplConfirmDelete); show({ keepFilters: true }); toast('模板已删除，原文件仍然保留'); } catch (error) { toast(error.message); } }
  });
  content.addEventListener('input', event => { if (event.target.id === 'template-search') { state.query = event.target.value; renderResults(); } });
  content.addEventListener('change', event => { if (event.target.id === 'template-kind') { state.kind = event.target.value; renderResults(); } });
  return { show, save: saveForm, reset() {custom=[];pendingSnapshot=null;storeError='';state={category:'all',kind:'all',query:''};} };
}
