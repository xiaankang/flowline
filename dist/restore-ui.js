import { diagramToSvg } from './model.js';
import { describeConflict } from './conflict-copy.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c =>
  ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));

function drawPreview(root, diagram) {
  if (!diagram?.nodes.length) {
    root.textContent = diagram ? '空白画布' : '暂无预览';
    return;
  }
  // Do not use the dashboard's count-only thumbnail for large diagrams.
  root.innerHTML = diagramToSvg(diagram).replace(/<\?xml[^>]*>/, '')
    .replace(/width="[^"]*"/, 'width="100%"').replace(/height="[^"]*"/, 'height="100%"');
}

function details(doc) {
  return `${doc.kind === 'mind' ? '思维导图' : '流程图'} · ${doc.nodes.length} 个图形 · ${doc.edges.length} 条连线`;
}

function bindRestorePreview(rows) {
  const root = document.querySelector('#modal-content');
  const get = selector => root.querySelector(selector);
  const items = [...root.querySelectorAll('.restore-row')];
  let active = null;
  function preview(index) {
    if (active !== null) items[active].querySelector('button').setAttribute('aria-pressed','false');
    active = index;
    const row = rows[index], doc = row?.template ? row.copy.diagram : row?.copy;
    if (row) items[index].querySelector('button').setAttribute('aria-pressed','true');
    get('figcaption strong').textContent = row?.copy.name || '';
    get('figcaption span').textContent = doc ? details(doc) : '';
    drawPreview(get('.restore-image'), doc);
  }
  function filter(predicate) {
    items.forEach((item, i) => { item.hidden = !predicate(rows[i]); });
    const first = items.findIndex(item => !item.hidden);
    get('.restore-empty').hidden = first >= 0;
    get('.restore-empty').textContent = rows.length ? '没有匹配的内容' : '备份中没有作品或模板';
    if (active === null || items[active].hidden) {
      const selected = items.findIndex((item,i) => !item.hidden && rows[i].selected);
      preview(selected >= 0 ? selected : first >= 0 ? first : null);
    }
    const matched = items.filter(item => !item.hidden);
    get('#restore-matches').textContent = `${matched.length} 项`;
    const list = get('.restore-list');
    if (active === null) list.scrollTop = 0;
    else {
      const item = items[active].getBoundingClientRect(), box = list.getBoundingClientRect();
      if (item.top < box.top || item.bottom > box.bottom) list.scrollTop += item.top - box.top;
    }
  }
  items.forEach((item,i) => { item.querySelector('button').onclick = () => preview(i); });
  return {root, get, items, preview, filter, current: () => rows[active]};
}

export function mountBackupSelection(plan, { showModal, modalHeader }) {
  const {rows} = plan;
  const skipped = rows.filter(row => row.identical).length;
  const description = '所选内容将保存为独立副本，原件保留。' +
    (skipped ? `已跳过 ${skipped} 项相同内容，可手动勾选。` : '');
  showModal(modalHeader('恢复空间备份', description) + `
    <div class="restore-panel">
      <section class="restore-choices" aria-label="备份内容">
        <input type="search" id="restore-search" aria-label="搜索备份" placeholder="搜索作品或模板">
        <div class="restore-tools"><span id="restore-matches"></span>
          <button type="button" id="restore-all">全选</button>
          <button type="button" id="restore-none">取消全选</button>
        </div>
        <div class="restore-list">${rows.map((row,i) => {
          const name = escape(row.copy.name), label = row.template ? '模板' : '作品';
          const badge = row.identical ? '内容相同' : row.sameName ? '同名，内容不同' : '';
          return `<div class="restore-row" data-restore-row="${i}">
            <label><input type="checkbox" aria-label="恢复${label} ${name}" ${row.selected ? 'checked' : ''}></label>
            <button type="button" data-restore-preview="${i}" aria-label="预览${label} ${name}" aria-pressed="false">
              <strong>${name}</strong><small>${label}${badge ? ' · '+badge : ''}</small>
            </button></div>`;
        }).join('')}<p class="restore-empty" hidden></p></div>
      </section>
      <figure class="restore-figure"><div class="restore-image"></div>
        <figcaption><strong></strong><span></span></figcaption>
      </figure>
    </div>
    <div class="modal-footer restore-footer">
      <div class="restore-count" role="status"><strong></strong><span></span><span class="restore-warning"></span></div>
      <button class="button" data-action="close-modal">取消</button>
      <button class="button primary" id="confirm-backup-import">确认导入备份</button>
    </div>`);
  const {root, get, items, preview, filter:filterList, current} = bindRestorePreview(rows);
  const confirm = get('#confirm-backup-import'), search = get('#restore-search');
  let pending = false;
  function update() {
    const info = plan.estimate(), count = info.documents + info.templates;
    const matched = items.filter(item => !item.hidden);
    get('#restore-all').disabled = pending || !matched.some(item => !item.querySelector('input').checked);
    get('#restore-none').disabled = pending || !matched.some(item => item.querySelector('input').checked);
    get('.restore-count strong').textContent = `已选 ${info.documents} 份作品 · ${info.templates} 个模板`;
    get('.restore-count span').textContent = `恢复后  作品 ${info.fileCount}/200 · 模板 ${info.templateCount}/30 · ${(info.total/1048576).toFixed(2)}/32 MiB`;
    get('.restore-warning').textContent = count ? info.reason : '';
    confirm.disabled = pending || Boolean(info.reason);
    confirm.textContent = pending ? '正在恢复…' : `恢复所选${count ? '（'+count+'）' : ''}`;
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    filterList(row => row.copy.name.toLowerCase().includes(query));
    update();
  }
  function select(checked) {
    items.forEach((item,i) => {
      if (!item.hidden) rows[i].selected = item.querySelector('input').checked = checked;
    });
    update();
  }
  items.forEach((item,i) => {
    item.querySelector('input').onchange = event => {
      rows[i].selected = event.target.checked;
      if (current() !== rows[i]) preview(i);
      update();
    };
  });
  search.oninput = filter;
  get('#restore-all').onclick = () => select(true);
  get('#restore-none').onclick = () => select(false);
  filter();
  return {button:confirm, busy(value) {
    if (!confirm.isConnected) return;
    pending = value;
    for (const control of root.querySelectorAll('input,button')) control.disabled = pending;
    update();
  }};
}

export function mountRestoreResults(result, {showModal, modalHeader, open}) {
  const rows = [...result.documents.map(copy => ({copy, template:false})),
    ...result.templates.map(copy => ({copy, template:true}))];
  showModal(modalHeader('本次恢复', '只显示最近恢复的副本，原件已保留。') + `
    <div class="restore-panel restore-results">
      <section class="restore-choices" aria-label="恢复结果">
        <input type="search" id="restore-search" aria-label="搜索恢复结果" placeholder="搜索作品或模板">
        <div class="restore-tools"><span id="restore-matches" role="status"></span>
          <select aria-label="筛选恢复类型"><option value="all">全部类型</option>
            <option value="document">作品</option><option value="template">个人模板</option></select>
        </div>
        <div class="restore-list">${rows.map(({copy, template}) => {
          const name = escape(copy.name);
          return `<div class="restore-row">
            <button type="button" aria-pressed="false">
              <strong title="${name}">${name}</strong>
              <small>${template ? '个人模板' : '作品'} · ${copy.kind === 'mind' ? '思维导图' : '流程图'}</small>
            </button></div>`;
        }).join('')}<p class="restore-empty" hidden></p></div>
      </section>
      <figure class="restore-figure"><div class="restore-image"></div>
        <figcaption><strong></strong><span></span></figcaption>
      </figure>
    </div>
    <div class="modal-footer restore-footer">
      <button class="button" data-action="close-modal">完成</button>
      <button class="button primary" id="open-restored">打开作品</button>
    </div>`);
  const {get, items, current, filter} = bindRestorePreview(rows);
  const action = get('#open-restored'), search = get('#restore-search'), kind = get('select');
  let opening = false;
  function update() {
    const row = current();
    action.disabled = opening || !row;
    action.textContent = row?.template ? '使用此模板新建' : '打开作品';
  }
  function applyFilter() {
    const query = search.value.trim().toLowerCase();
    filter(row => (kind.value === 'all' || row.template === (kind.value === 'template')) &&
      row.copy.name.toLowerCase().includes(query));
    update();
  }
  for (const item of items) item.querySelector('button').addEventListener('click', update);
  search.oninput = kind.onchange = applyFilter;
  action.onclick = async () => {
    const row = current();
    if (!row || action.disabled) return;
    opening = true;
    action.disabled = true;
    try { await open(row.copy.id, row.template); }
    finally { opening = false; if (action.isConnected) update(); }
  };
  applyFilter();
  search.focus();
}

export function mountConflictReview({overlay,single,changes,one,backup,useRemote,remoteLabel,active,preview,save}) {
  const panel = document.createElement('section');
  panel.className = 'conflict-panel';
  const heading = single ? '比较两个版本' : '保留未同步的修改';
  panel.innerHTML = `<div class="modal-header"><div><h2>${heading}</h2>
    <p>${single ? '另存副本会保留已保存的原件。也可以先下载备份，再采用最新版本。'
      : '请先下载完整备份并检查文件。采用最新版本后，可从备份中选择需要恢复的作品和模板。'}</p></div></div>
    <div class="conflict-body">
      ${single ? `<div class="conflict-comparison">
        ${[remoteLabel,'未同步草稿'].map(title=>`<figure class="restore-figure"><h3>${escape(title)}</h3>
          <div class="restore-image"></div><figcaption><strong></strong><span></span></figcaption></figure>`).join('')}
      </div>` : ''}
      <div class="conflict-details" hidden><h3></h3><ul tabindex="0" aria-label="修改详情"></ul></div>
      <p class="conflict-status" role="status"></p>
    </div>
    <div class="conflict-actions">${single ? `<button class="button" id="conflict-recheck">重新核对</button>
      <button class="button primary" id="save-conflict-copy" disabled>将草稿另存为副本</button>` : ''}</div>
    <div class="conflict-downloads"></div>`;
  const get = selector => panel.querySelector(selector);
  const downloads = get('.conflict-downloads'), status = get('.conflict-status');
  if (one) downloads.append(one);
  downloads.append(backup,useRemote);
  overlay.replaceChildren(panel);
  const current = () => panel.isConnected && active();
  function list(title, lines) {
    const box = get('.conflict-details');
    box.hidden = false;
    box.querySelector('h3').textContent = title;
    box.querySelector('ul').replaceChildren(...lines.map(line => {
      const item=document.createElement('li'); item.textContent=line; return item;
    }));
    box.querySelector('ul').hidden = !lines.length;
  }
  if (!single) {
    get('.conflict-actions').hidden = true;
    if (changes) list('未同步内容', [
      ...changes.upsertDocuments.map(item=>'新增或修改作品「'+item.name+'」'),
      ...changes.deletedNames.map(name=>'删除作品「'+name+'」'),
      ...(changes.templateChanges ?? []),
    ]);
    return;
  }
  const check = get('#conflict-recheck'), keep = get('#save-conflict-copy');
  const figures = panel.querySelectorAll('figure');
  function figure(root, doc) {
    const image = root.querySelector('.restore-image');
    if (doc) drawPreview(image,doc);
    else image.textContent = '最新版本中没有这张图';
    root.querySelector('strong').textContent = doc?.name ?? '';
    root.querySelector('figcaption span').textContent = doc ? details(doc) : '';
  }
  function message(text, failed=false) {
    status.textContent = text;
    status.classList.toggle('restore-warning',failed);
  }
  figure(figures[1],single);
  let review = null;
  check.onclick = async () => {
    if (!current() || check.disabled || backup.disabled) return;
    review = null; check.disabled = true; keep.disabled = true;
    message('正在读取最新版本…');
    try {
      const result = await preview();
      if (!current()) return;
      figure(figures[0], result.original);
      const lines = describeConflict(result.original, result.draft);
      list(lines.length ? `从已保存版本到草稿 · ${lines.length} 项差异` : '作品内容相同', lines);
      if (result.blocked) { message(result.blocked,true); return; }
      review = result;
      keep.textContent = result.exists ? '打开已保存的副本' : '将草稿另存为副本';
      message(result.exists ? `已找到「${result.name}」，无需重复保存。` : `副本名称「${result.name}」`);
      keep.disabled = false;
    } catch (error) {
      if (current()) message(error.message+'。可重新核对或下载备份。',true);
    } finally { if (current()) check.disabled = false; }
  };
  keep.onclick = async () => {
    if (!current() || !review || keep.disabled || backup.disabled) return;
    const adoptDisabled = useRemote.disabled;
    for (const button of [check,keep,one,backup,useRemote]) button.disabled = true;
    message(review.exists ? '正在核对已保存的副本…' : '正在保存副本…');
    try { await save(review.token); }
    catch (error) {
      if (!current()) return;
      review = null;
      check.disabled = one.disabled = backup.disabled = false;
      useRemote.disabled = adoptDisabled;
      message(error.code === 'review_expired' ? error.message : error.message+'。请重新核对保存结果。',true);
    }
  };
  check.onclick();
}
