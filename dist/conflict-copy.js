import { uid } from './model.js';
import { validateWorkspace } from './workspace-schema.js';

export function singleChangedDocument(changes) {
  return changes && !changes.templates && !changes.deleteDocumentIds.length &&
    changes.upsertDocuments.length === 1 ? changes.upsertDocuments[0] : null;
}

function copyName(draft, documents) {
  const names = new Set(documents.map(doc => doc.name));
  for (let i = 1; ; i++) {
    const suffix = ' · 草稿副本' + (i === 1 ? '' : ' ' + i);
    const name = draft.name.slice(0, 120 - suffix.length).replace(/[\uD800-\uDBFF]$/, '').trimEnd() + suffix;
    if (!names.has(name)) return name;
  }
}

// Store only the copy's envelope with the original recovery record. A retry
// reconstructs exactly the same diagram, even when the first reply was lost.
export function prepareConflictCopy(workspace, draft, previous) {
  const attempt = previous ?? {
    id:uid(), sourceId:draft.id, name:copyName(draft, workspace.documents), updatedAt:new Date().toISOString(),
  };
  const {id, sourceId, name, updatedAt} = attempt;
  if (sourceId !== draft.id || typeof id !== 'string' || !id.trim() || id === sourceId ||
      typeof name !== 'string' || !name.trim() || typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) {
    throw new Error('未能核对上次另存记录，请先下载草稿');
  }
  const copy = {...draft, id, name, updatedAt};
  const existing = workspace.documents.find(item => item.id === id);
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(copy)) throw new Error('先前的副本已有更改，请下载本次草稿后核对');
    return {attempt, candidate:null, exists:true};
  }
  const candidate = validateWorkspace({...workspace, documents:[...workspace.documents,copy], currentId:id});
  return {attempt, candidate, exists:false};
}

// All comparisons run from the saved version to the local draft. An item can
// have both a changed label and a changed position, but is only listed once.
export function describeConflict(remote, draft) {
  const changes = [];
  const label = value => value ? [...value].slice(0,48).join('') + (value.length > 48 ? '…' : '') : '无文字';
  if (remote && remote.name !== draft.name) changes.push(`名称  ${label(remote.name)} → ${label(draft.name)}`);
  if (remote && remote.kind !== draft.kind) changes.push('画布类型已变更');
  for (const key of ['nodes','edges']) {
    const before = new Map((remote?.[key] ?? []).map(item => [item.id,item]));
    const kind = key === 'nodes' ? '图形' : '连线';
    for (const item of draft[key]) {
      const old = before.get(item.id);
      if (!old) {
        changes.push(`新增${kind}「${label(item.label)}」`);
        continue;
      }
      before.delete(item.id);
      if (JSON.stringify(old) === JSON.stringify(item)) continue;
      const notes = [];
      if (old.label !== item.label) notes.push(`改字「${label(old.label)}」→「${label(item.label)}」`);
      if (old.x !== item.x || old.y !== item.y) notes.push(`移动 (${old.x}, ${old.y}) → (${item.x}, ${item.y})`);
      if (old.w !== item.w || old.h !== item.h) notes.push('调整大小');
      if (old.source !== item.source || old.target !== item.target) notes.push('更换连接端点');
      const other = value => {
        const {label, x, y, w, h, source, target, ...rest} = value;
        return JSON.stringify(rest);
      };
      if (other(old) !== other(item)) notes.push('样式或结构变更');
      changes.push(kind + (old.label === item.label ? '「'+ label(old.label) +'」' : '') + ' ' + notes.join('，'));
    }
    for (const item of before.values()) changes.push(`删除${kind}「${label(item.label)}」`);
    if (remote && draft[key].length === remote[key].length &&
        draft[key].some((item,i) => item.id !== remote[key][i].id)) {
      const ids = new Set(remote[key].map(item => item.id));
      if (draft[key].every(item => ids.has(item.id))) changes.push(kind + '顺序变更');
    }
  }
  return changes;
}
