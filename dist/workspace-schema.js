import { validateDiagram } from './model.js';
import { createTemplateStore } from './template-store.js';

export const MAX_WORKSPACE_BYTES = 32 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const KEYS = new Set(['version', 'documents', 'templates', 'currentId']);
const OWNERSHIP_KEYS = new Set(['owner', 'ownerid', 'owner_id', 'subject', 'userid', 'user_id', 'accountid', 'account_id']);
const encoder = new TextEncoder();

function invalid(message, code = 'workspace_invalid') {
  return Object.assign(new Error(message), { code });
}
function inspect(value) {
  const pending = [value], visited = new Set();
  while (pending.length) {
    const item = pending.pop();
    if (!item || typeof item !== 'object' || visited.has(item)) continue;
    visited.add(item);
    for (const [key, child] of Object.entries(item)) {
      if (OWNERSHIP_KEYS.has(key.toLowerCase())) throw invalid('工作区内容不能指定账号或归属字段');
      pending.push(child);
    }
  }
}
function serialize(value) {
  let text;
  try { text = JSON.stringify(value); }
  catch { throw invalid('工作区不是有效的 JSON 数据'); }
  if (typeof text !== 'string') throw invalid('工作区不是有效的 JSON 数据');
  if (encoder.encode(text).byteLength > MAX_WORKSPACE_BYTES) throw invalid('账号工作区超过 32 MiB，请先导出备份并减少文件或模板', 'workspace_too_large');
  return text;
}

/** Shared browser/Worker validation. It never accesses storage or the DOM. */
export function validateWorkspace(value) {
  inspect(value);
  const input = JSON.parse(serialize(value));
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !KEYS.has(key))) throw invalid('工作区字段不正确');
  if (input.version !== 1) throw invalid('工作区版本不受支持');
  if (!Array.isArray(input.documents) || input.documents.length > 200) throw invalid('工作区最多支持 200 份文件');
  if (!Array.isArray(input.templates) || input.templates.length > 30) throw invalid('工作区最多支持 30 份模板');
  let documents, templates;
  try {
    documents = input.documents.map(document => {
      const validated = validateDiagram(document);
      if (encoder.encode(JSON.stringify(validated)).byteLength > MAX_DOCUMENT_BYTES) throw invalid('单份文件超过 2 MiB，请拆分为多份文件', 'document_too_large');
      return validated;
    });
    const templateText = JSON.stringify({ version: 1, templates: input.templates });
    templates = createTemplateStore({ getItem: () => templateText, setItem() { throw new Error('验证时不能写入模板'); } }).list();
  } catch (error) { throw invalid(`工作区内容无效：${error.message}`, error.code || 'workspace_invalid'); }
  const ids = new Set();
  for (const document of documents) {
    if (!document.id.trim() || ids.has(document.id)) throw invalid('工作区文件编号为空或重复');
    ids.add(document.id);
  }
  if (input.currentId !== null && (typeof input.currentId !== 'string' || !ids.has(input.currentId))) throw invalid('当前文件不在工作区中');
  const workspace = { version: 1, documents, templates, currentId: input.currentId };
  serialize(workspace);
  return workspace;
}
