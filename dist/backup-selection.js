import { uid } from './model.js';
import { MAX_WORKSPACE_BYTES, MAX_DOCUMENT_BYTES, validateWorkspace } from './workspace-schema.js';

const utf8 = new TextEncoder();
const bytes = value => utf8.encode(JSON.stringify(value)).byteLength;

// Compare canonical content without outer copy IDs or save timestamps. Do not
// conflate same-name diagrams or rely on IDs imported from another account.
function fingerprint(item, template) {
  const { name, kind, nodes, edges } = template ? item.diagram : item;
  return JSON.stringify([item.name, template ? item.description : '', name, kind, nodes, edges]);
}

export function planBackupRestore(input, current) {
  // Validate the source independently. Combining two whole spaces here would
  // prevent choosing just the one missing diagram from a large backup.
  const source = validateWorkspace(input);
  const base = validateWorkspace(current);
  const baseBytes = bytes(base);
  const updatedAt = new Date().toISOString();
  const rows = [];
  for (const key of ['documents', 'templates']) {
    const template = key === 'templates';
    const names = new Set(base[key].map(item => item.name));
    const existing = new Set(base[key].map(item => fingerprint(item, template)));
    for (const item of source[key]) {
      const copy = {...item, id:uid(), ...(!template ? {updatedAt} : {})};
      const identical = existing.has(fingerprint(item, template));
      rows.push({
        key, template, copy, bytes:bytes(copy), selected:!identical,
        identical, sameName:names.has(item.name),
      });
    }
  }
  // Sizes of selected items and the separators in their JSON arrays suffice.
  // Re-serializing a 32 MiB workspace on each checkbox change would block input.
  function estimate() {
    let total = baseBytes, documents = 0, templates = 0, tooLarge = false;
    for (const row of rows) {
      if (!row.selected) continue;
      const previous = base[row.key].length + (row.template ? templates : documents);
      if (row.template) templates++; else documents++;
      total += row.bytes + (previous > 0 ? 1 : 0);
      if (!row.template && row.bytes > MAX_DOCUMENT_BYTES) tooLarge = true;
    }
    const fileCount = base.documents.length + documents, templateCount = base.templates.length + templates;
    const reason = !documents && !templates ? '请勾选要恢复的作品或模板'
      : tooLarge ? '所选作品中有单图超过 2 MiB，请取消勾选'
      : fileCount > 200 ? '作品超过 200 份，请少选 ' + (fileCount - 200) + ' 份'
      : templateCount > 30 ? '模板超过 30 个，请少选 ' + (templateCount - 30) + ' 个'
      : total > MAX_WORKSPACE_BYTES ? '总容量超过 32 MiB，请减少选择' : '';
    return {documents, templates, fileCount, templateCount, total, reason};
  }
  function prepare() {
    const {reason} = estimate();
    if (reason) throw new Error(reason);
    const copies = [], templates = [];
    for (const row of rows) if (row.selected) (row.template ? templates : copies).push(row.copy);
    const candidate = validateWorkspace({...base, documents:[...base.documents,...copies], templates:[...base.templates,...templates]});
    return {copies, templates, candidate};
  }
  return { rows, estimate, prepare };
}
