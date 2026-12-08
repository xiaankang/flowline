// Shared by the browser and Worker. Treat all model output as data, never code.
export const GRAPH_LIMITS = Object.freeze({ nodes: 60, edges: 120 });
const TYPES = new Set(['start', 'end', 'step', 'decision', 'topic', 'note']);
const KINDS = new Set(['flow', 'mind']);
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

function object(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${name}必须是对象`);
}
function text(value, name, max, fallback) {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'string' || value.length > max) throw new Error(`${name}必须是不超过 ${max} 字的文字`);
  return value.replace(CONTROL, '');
}
function id(value, name = '节点标识') {
  const result = text(value, name, 64);
  if (!result.trim() || result !== value) throw new Error(`${name}不能为空或包含控制字符`);
  return result;
}
function connected(nodes, edges, directed = false, root = nodes[0]?.id) {
  const adjacency = new Map(nodes.map(node => [node.id, []]));
  for (const edge of edges) {
    adjacency.get(edge.source).push(edge.target);
    if (!directed) adjacency.get(edge.target).push(edge.source);
  }
  const seen = new Set(root ? [root] : []), queue = root ? [root] : [];
  for (let cursor = 0; cursor < queue.length; cursor++) for (const next of adjacency.get(queue[cursor])) if (!seen.has(next)) { seen.add(next); queue.push(next); }
  return seen.size === nodes.length;
}

export function validateGraphSpec(value, { kind, context = false } = {}) {
  object(value, '图结构');
  if (!KINDS.has(value.kind) || (kind !== undefined && value.kind !== kind)) throw new Error('生成的图类型与当前操作不一致');
  const title = text(value.title, '图标题', 100);
  if (!title.trim()) throw new Error('图标题不能为空');
  const summary = text(value.summary, '图摘要', 1000, '');
  if (!Array.isArray(value.nodes) || !value.nodes.length) throw new Error('图结构至少需要一个节点');
  if (value.nodes.length > GRAPH_LIMITS.nodes) throw new Error('AI 一次最多处理 60 个节点，请缩小范围后重试');
  if (!Array.isArray(value.edges) || value.edges.length > GRAPH_LIMITS.edges) throw new Error('AI 一次最多处理 120 条连线');
  const ids = new Set();
  const nodes = value.nodes.map(node => {
    object(node, '节点');
    const nodeId = id(node.id);
    if (ids.has(nodeId)) throw new Error('图结构中存在重复的节点标识');
    ids.add(nodeId);
    if (!TYPES.has(node.type)) throw new Error('图结构包含不支持的节点类型');
    return { id: nodeId, label: text(node.label, '节点文字', 300), type: node.type };
  });
  const directedPairs = new Set();
  const edges = value.edges.map(edge => {
    object(edge, '连线');
    const source = id(edge.source, '连线起点'), target = id(edge.target, '连线终点');
    if (!ids.has(source) || !ids.has(target)) throw new Error('连线引用了不存在的节点');
    if (source === target) throw new Error('节点不能连接到自身');
    const pair = JSON.stringify([source, target]);
    if (!context && directedPairs.has(pair)) throw new Error('生成的图包含重复的有向连线');
    directedPairs.add(pair);
    return { source, target, label: text(edge.label, '连线文字', 80, '') };
  });
  if (!context) {
    if (!connected(nodes, edges)) throw new Error('生成的图包含未连接的节点，请重新生成');
    if (value.kind === 'mind') {
      const incoming = new Map(nodes.map(node => [node.id, 0]));
      edges.forEach(edge => incoming.set(edge.target, incoming.get(edge.target) + 1));
      const roots = nodes.filter(node => incoming.get(node.id) === 0);
      if (edges.length !== nodes.length - 1 || roots.length !== 1 || nodes.some(node => incoming.get(node.id) > 1) || !connected(nodes, edges, true, roots[0]?.id)) throw new Error('思维导图必须是只有一个中心主题的有向树，不能循环或重复归属');
    }
  }
  return { title: title.trim(), kind: value.kind, summary, nodes, edges };
}

export function validateReview(value, allowedIds) {
  object(value, '检查结果');
  const summary = text(value.summary, '检查摘要', 1000);
  if (!Array.isArray(value.issues) || value.issues.length > 12) throw new Error('检查结果最多包含 12 条建议');
  const allowed = new Set(allowedIds || []);
  const issues = value.issues.map(issue => {
    object(issue, '检查建议');
    if (!['info', 'warning'].includes(issue.severity)) throw new Error('检查建议的级别不受支持');
    const nodeId = issue.nodeId === null || issue.nodeId === undefined ? null : id(issue.nodeId);
    if (nodeId !== null && !allowed.has(nodeId)) throw new Error('检查建议引用了画布中不存在的节点');
    const message = text(issue.message, '问题说明', 500);
    if (!message.trim()) throw new Error('问题说明不能为空');
    return { severity: issue.severity, nodeId, message, suggestion: text(issue.suggestion, '修改建议', 500, '') };
  });
  return { summary, issues };
}
