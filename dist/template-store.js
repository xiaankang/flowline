import { clone, uid, validateDiagram } from './model.js';

const KEY = 'flowline.templates.v1';
const MAX_TEMPLATES = 30;

function fail(message, cause) {
  return new Error(message, cause ? { cause } : undefined);
}
function metadataText(value, label, max, { required = false, fallback } = {}) {
  if (value === undefined && fallback !== undefined) value = fallback;
  if (typeof value !== 'string') throw fail(`${label}须为文字`);
  const text = value.trim();
  if (required && !text) throw fail(`请填写${label}`);
  if (text.length > max) throw fail(`${label}不能超过 ${max} 字`);
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text)) throw fail(`${label}包含无效字符`);
  return text;
}
function checkedDiagram(diagram) {
  try { return validateDiagram(diagram); }
  catch (error) { throw fail(`模板图形无效：${error.message}`, error); }
}
function checkedEntry(value, ids) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('模板条目格式不正确');
  if (typeof value.id !== 'string' || !value.id.trim() || value.id.length > 128) throw fail('模板编号无效');
  if (ids.has(value.id)) throw fail('模板编号重复');
  ids.add(value.id);
  const name = metadataText(value.name, '模板名称', 80, { required: true });
  const description = metadataText(value.description, '模板说明', 200);
  if (!['flow', 'mind'].includes(value.kind)) throw fail('模板类型不受支持');
  if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt))) throw fail('模板创建时间无效');
  const diagram = checkedDiagram(value.diagram);
  if (!diagram.nodes.length) throw fail('模板不能包含空白画布');
  if (value.kind !== diagram.kind) throw fail('模板类型与图形内容不一致');
  return { id: value.id, name, description, kind: value.kind, createdAt: value.createdAt, diagram };
}
function freshId(used) {
  let value = uid();
  // UUID collision is exceptionally unlikely; keep deterministic uniqueness
  // even if an injected runtime returns the same UUID more than once.
  let suffix = 0;
  const base = value;
  while (used.has(value)) value = `${base}-${++suffix}`;
  used.add(value);
  return value;
}

/** Create a standalone document with no shared objects or document/graph IDs. */
export function instantiateTemplate(diagram, { name } = {}) {
  const source = checkedDiagram(diagram);
  const used = new Set([source.id, ...source.nodes.map(node => node.id), ...source.nodes.map(node => node.groupId).filter(Boolean), ...source.edges.map(edge => edge.id)]);
  const id = freshId(used);
  const nodeIds = new Map(source.nodes.map(node => [node.id, freshId(used)]));
  const groupIds = new Map([...new Set(source.nodes.map(node => node.groupId).filter(Boolean))].map(groupId => [groupId, freshId(used)]));
  return {
    ...source,
    id,
    name: name === undefined ? source.name : metadataText(name, '文件名称', 120, { required: true }),
    updatedAt: new Date().toISOString(),
    nodes: source.nodes.map(node => ({ ...node, id: nodeIds.get(node.id), ...(node.parentId?{parentId:nodeIds.get(node.parentId)}:{}), ...(node.groupId?{groupId:groupIds.get(node.groupId)}:{}) })),
    edges: source.edges.map(edge => ({ ...edge, id: freshId(used), source: nodeIds.get(edge.source), target: nodeIds.get(edge.target) })),
  };
}

/** A synchronous Storage-backed library. No cached state can overwrite newer reads. */
export function createTemplateStore(storage) {
  if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') throw fail('模板存储不可用，请使用允许本地存储的浏览器');

  function read() {
    let raw;
    try { raw = storage.getItem(KEY); }
    catch (error) { throw fail('无法读取模板库，请检查浏览器存储权限后重试', error); }
    if (raw === null) return [];
    try {
      if (typeof raw !== 'string') throw fail('模板库内容不是有效文字');
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw fail('模板库格式不正确');
      if (data.version !== 1) throw fail('模板库版本不受支持');
      if (!Array.isArray(data.templates)) throw fail('模板库缺少模板列表');
      if (data.templates.length > MAX_TEMPLATES) throw fail(`模板库超过 ${MAX_TEMPLATES} 份容量限制`);
      const ids = new Set();
      return data.templates.map(entry => checkedEntry(entry, ids));
    } catch (error) {
      const reason = error instanceof SyntaxError ? '内容不是有效 JSON' : error.message;
      throw fail(`模板库无法读取：${reason}。原有数据已保留，请先备份后修复`, error);
    }
  }
  function write(templates) {
    // Storage.setItem is atomic: quota/permission failures retain the old value.
    // There is deliberately no in-memory state to advance ahead of persistence.
    try { storage.setItem(KEY, JSON.stringify({ version: 1, templates })); }
    catch (error) {
      if (error?.name === 'QuotaExceededError' || error?.code === 22 || error?.code === 1014) throw fail('浏览器存储空间不足，模板库未修改；请先导出文件备份并释放空间', error);
      throw fail('模板库保存失败，原有模板未修改；请检查浏览器存储权限后重试', error);
    }
  }
  return {
    list() { return clone(read()); },
    save(diagram, { name, description = '' } = {}) {
      const normalizedName = metadataText(name, '模板名称', 80, { required: true });
      const normalizedDescription = metadataText(description, '模板说明', 200);
      const snapshot = checkedDiagram(diagram);
      if (!snapshot.nodes.length) throw fail('空白画布不能保存为模板，请先添加图形');
      const templates = read();
      if (templates.length >= MAX_TEMPLATES) throw fail(`最多保存 ${MAX_TEMPLATES} 份个人模板，请先删除不需要的模板`);
      const entry = { id: freshId(new Set(templates.map(template => template.id))), name: normalizedName, description: normalizedDescription, kind: snapshot.kind, createdAt: new Date().toISOString(), diagram: snapshot };
      write([...templates, entry]);
      return clone(entry);
    },
    remove(id) {
      const templates = read();
      const remaining = templates.filter(template => template.id !== id);
      if (remaining.length === templates.length) return false;
      write(remaining);
      return true;
    },
  };
}
