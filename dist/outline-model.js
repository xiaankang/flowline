import { clone, createNode, createEdge, validateDiagram } from './model.js';

const fail = message => { throw new Error(message); };

/** A deterministic forest view. Arbitrary canvas graphs are never rewritten to fit it. */
export function buildOutlineIndex(document) {
  const nodes = document?.nodes || [], edges = document?.edges || [];
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map(nodes.map(node => [node.id, []])), parents = new Map(), incoming = new Map(), errors = [];
  if (document?.kind !== 'mind') errors.push('大纲编辑用于思维导图，请新建或打开一份思维导图。');
  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target)) { errors.push('有连线引用了不存在的主题。'); continue; }
    children.get(edge.source).push(edge.target);
    if (parents.has(edge.target)) errors.push('部分主题连接了多个上级，暂不能调整大纲层级。');
    else { parents.set(edge.target, edge.source); incoming.set(edge.target, edge); }
  }
  const roots = nodes.filter(node => !parents.has(node.id)).map(node => node.id);
  const rows = [], postorder = [], visited = new Set(), visiting = new Set();
  // Explicit stack also handles a 1,000-level imported outline without recursion.
  const walk = start => {
    const stack = [{ id: start, depth: 0, leave: false }];
    while (stack.length) {
      const item = stack.pop();
      if (item.leave) { visiting.delete(item.id); postorder.push(item.id); continue; }
      if (visiting.has(item.id)) { errors.push('主题之间存在循环连线，暂不能调整大纲层级。'); continue; }
      if (visited.has(item.id)) continue;
      visited.add(item.id); visiting.add(item.id);
      rows.push({ id: item.id, node: byId.get(item.id), parentId: parents.get(item.id) || null, depth: item.depth });
      stack.push({ ...item, leave: true });
      const list = children.get(item.id) || [];
      for (let i = list.length - 1; i >= 0; i--) stack.push({ id: list[i], depth: item.depth + 1, leave: false });
    }
  };
  roots.forEach(walk);
  for (const node of nodes) if (!visited.has(node.id)) walk(node.id);
  return { valid: errors.length === 0, errors: [...new Set(errors)], roots, byId, children, parents, incoming, rows, postorder };
}

export function outlineSubtree(index, id) {
  const result = new Set(), pending = [id];
  while (pending.length) {
    const current = pending.pop();
    if (result.has(current) || !index.byId.has(current)) continue;
    result.add(current); pending.push(...(index.children.get(current) || []));
  }
  return result;
}

/** A selected mind branch includes its descendants and any owned container content. */
export function outlineSelection(index, ids) {
  if (!index.valid) fail('主题存在循环或多个上级，请先整理连线，再操作整支主题。');
  const included = new Set([...ids].filter(id => index.byId.has(id))), owned = new Map();
  for (const node of index.byId.values()) if (node.parentId) {
    if (!owned.has(node.parentId)) owned.set(node.parentId, []);
    owned.get(node.parentId).push(node.id);
  }
  const pending = [...included];
  for (let cursor = 0; cursor < pending.length; cursor++) {
    const id = pending[cursor];
    for (const child of [...(index.children.get(id) || []), ...(owned.get(id) || [])]) if (!included.has(child)) {
      included.add(child); pending.push(child);
    }
  }
  return included;
}

/** Hierarchy actions arrange the forest once; text changes leave all geometry alone. */
export function layoutOutline(document) {
  const index = buildOutlineIndex(document);
  if (!index.valid) fail(index.errors.join(' '));
  if (!index.rows.length) return document;
  const widthAtDepth = new Map(), xAtDepth = new Map(), heights = new Map(), childHeights = new Map();
  for (const row of index.rows) widthAtDepth.set(row.depth, Math.max(widthAtDepth.get(row.depth) || 0, row.node.w));
  let x = 0;
  for (let depth = 0; widthAtDepth.has(depth); depth++) { xAtDepth.set(depth, x); x += widthAtDepth.get(depth) + 100; }
  for (const id of index.postorder) {
    const node = index.byId.get(id), children = index.children.get(id);
    const childHeight = children.reduce((sum, child) => sum + heights.get(child), 0) + Math.max(0, children.length - 1) * 48;
    childHeights.set(id, childHeight); heights.set(id, Math.max(node.h, childHeight));
  }
  const tops = new Map(); let nextY = 0;
  for (const id of index.roots) { tops.set(id, nextY); nextY += heights.get(id) + 72; }
  for (const row of index.rows) {
    const top = tops.get(row.id), height = heights.get(row.id);
    row.node.x = xAtDepth.get(row.depth); row.node.y = top + (height - row.node.h) / 2;
    let childTop = top + (height - childHeights.get(row.id)) / 2;
    for (const id of index.children.get(row.id)) { tops.set(id, childTop); childTop += heights.get(id) + 48; }
  }
  // Extremely deep/large imports remain valid and can still be searched and folded.
  for (const [axis, size] of [['x', 'w'], ['y', 'h']]) {
    const low = Math.min(...document.nodes.map(node => node[axis]));
    const high = Math.max(...document.nodes.map(node => node[axis]));
    const padding = Math.max(...document.nodes.map(node => node[size]));
    const scale = high - low + padding > 199000 ? (199000 - padding) / Math.max(1, high - low) : 1;
    const offset = (high - low) * scale + padding > 99000 ? -99000 : 0;
    for (const node of document.nodes) node[axis] = Math.round(((node[axis] - low) * scale + offset) * 100) / 100;
  }
  for (const edge of document.edges) { edge.sourceSide = 'right'; edge.targetSide = 'left'; }
  return document;
}

function reorderChildren(document, index, parentId, ordered) {
  if (!parentId) {
    const positions = document.nodes.map((node, i) => index.parents.has(node.id) ? -1 : i).filter(i => i >= 0);
    positions.forEach((position, i) => { document.nodes[position] = index.byId.get(ordered[i]); });
  } else {
    const positions = document.edges.map((edge, i) => edge.source === parentId ? i : -1).filter(i => i >= 0);
    positions.forEach((position, i) => { document.edges[position] = index.incoming.get(ordered[i]); });
  }
}

/** Returns a complete, validated single-undo transaction; never mutates its input. */
export function applyOutlineOperation(document, operation) {
  const next = validateDiagram(clone(document));
  if (next.kind !== 'mind') fail('请先打开一份思维导图。');
  const index = buildOutlineIndex(next), type = operation?.type;
  let node = index.byId.get(operation?.id), focusId = node?.id || null;
  if (type !== 'add-root' && !node) fail('这个主题已不存在，请重新选择。');
  if (type === 'rename') {
    if (typeof operation.label !== 'string' || operation.label.length > 4000) fail('主题文字最多 4000 个字符。');
    node.label = operation.label;
    return { document: validateDiagram(next), focusId };
  }
  if (!index.valid) fail(`${index.errors.join(' ')} 请先在画布中整理连线；现有内容已保留。`);
  const parentId = node ? index.parents.get(node.id) || null : null;
  const siblings = parentId ? index.children.get(parentId) : index.roots;
  const position = node ? siblings.indexOf(node.id) : -1;
  if (['add-child', 'add-sibling', 'add-root'].includes(type)) {
    if (next.nodes.length >= 1000 || (type !== 'add-root' && (type === 'add-child' || parentId) && next.edges.length >= 3000)) fail('单张画布最多支持 1000 个主题和 3000 条连线。');
    const parent = type === 'add-child' ? node : parentId ? index.byId.get(parentId) : null;
    const basis = parent || node;
    const created = createNode('round', 0, 0, { label: '新主题', w: 168, h: 60, ...(basis ? { fill: basis.fill === '#7864d9' ? '#f0edff' : basis.fill, stroke: basis.stroke === '#7864d9' ? '#aa9be1' : basis.stroke, textColor: basis.textColor === '#ffffff' ? '#39415d' : basis.textColor, fontSize: basis.fontSize } : {}) });
    next.nodes.push(created); focusId = created.id;
    if (parent) {
      const edge = createEdge(parent.id, created.id, { sourceSide: 'right', targetSide: 'left', route: 'curve', color: created.stroke });
      const previousEdge = type === 'add-sibling' ? index.incoming.get(node.id) : null;
      if (previousEdge) next.edges.splice(next.edges.findIndex(item => item.id === previousEdge.id) + 1, 0, edge);
      else next.edges.push(edge);
    } else if (node && type === 'add-sibling') {
      next.nodes.pop(); next.nodes.splice(next.nodes.findIndex(item => item.id === node.id) + 1, 0, created);
    }
  } else if (type === 'indent') {
    if (position < 1) fail('第一个同级主题不能降级；先把它移到另一主题后面。');
    const previousId = siblings[position - 1], edge = index.incoming.get(node.id);
    if (edge) edge.source = previousId;
    else next.edges.push(createEdge(previousId, node.id, { sourceSide: 'right', targetSide: 'left', route: 'curve', color: node.stroke }));
    // Move its existing edge to the end of its new siblings, preserving its style/id.
    if (edge) { next.edges = next.edges.filter(item => item.id !== edge.id); next.edges.push(edge); }
  } else if (type === 'outdent') {
    if (!parentId) fail('这个主题已经在最外层。');
    const grandparentId = index.parents.get(parentId), edge = index.incoming.get(node.id);
    next.edges = next.edges.filter(item => item.id !== edge.id);
    if (grandparentId) {
      edge.source = grandparentId;
      const parentEdge = index.incoming.get(parentId);
      next.edges.splice(next.edges.findIndex(item => item.id === parentEdge.id) + 1, 0, edge);
    } else {
      next.nodes = next.nodes.filter(item => item.id !== node.id);
      next.nodes.splice(next.nodes.findIndex(item => item.id === parentId) + 1, 0, node);
    }
  } else if (type === 'move-up' || type === 'move-down') {
    const target = position + (type === 'move-up' ? -1 : 1);
    if (target < 0 || target >= siblings.length) fail(type === 'move-up' ? '已经是第一个同级主题。' : '已经是最后一个同级主题。');
    const ordered = [...siblings]; [ordered[position], ordered[target]] = [ordered[target], ordered[position]];
    reorderChildren(next, index, parentId, ordered);
  } else if (type === 'delete') {
    const deleted = outlineSubtree(index, node.id);
    next.nodes = next.nodes.filter(item => !deleted.has(item.id));
    next.edges = next.edges.filter(edge => !deleted.has(edge.source) && !deleted.has(edge.target));
    focusId = parentId || siblings[position + 1] || siblings[position - 1] || null;
  } else fail('不支持的大纲操作。');
  if(next.nodes.some(n=>n.locked||n.parentId||n.isGroup)) {
    // Preserve manually arranged groups and locked positions during outline edits.
    const existing=new Set(document.nodes.map(n=>n.id));let bottom=Math.max(0,...next.nodes.filter(n=>existing.has(n.id)).map(n=>n.y+n.h))+48;
    for(const created of next.nodes.filter(n=>!existing.has(n.id))){created.x=0;created.y=bottom;bottom+=created.h+48;}
  } else layoutOutline(next);
  return { document: validateDiagram(next), focusId };
}

/** The UI and integration tests share the same edit/read-only/stale-session boundary. */
export function createOutlineSession({ getDocument, canEdit, apply, onUpdate = () => {} }) {
  let epoch = 0, busy = false, pending = Promise.resolve();
  return {
    get busy() { return busy; },
    whenIdle() { return pending; },
    reset() { epoch++; busy = false; pending = Promise.resolve(); },
    async perform(operation) {
      if (busy) fail('正在应用上一项大纲修改，请稍候。');
      if (!canEdit()) fail('当前文件为只读，不能修改大纲。');
      const base = clone(getDocument()), result = applyOutlineOperation(base, operation), ticket = epoch;
      if (JSON.stringify(base) === JSON.stringify(result.document)) return { ...result, changed: false };
      let finished;
      pending = new Promise(resolve => { finished = resolve; });
      busy = true; onUpdate();
      try {
        const accepted = await apply(result.document, base);
        if (ticket !== epoch || getDocument()?.id !== base.id) return { changed: false, stale: true };
        if (accepted === false) fail('修改未应用，当前输入已保留。请核对文件后重试。');
        return { ...result, changed: true };
      } finally { if (ticket === epoch) { busy = false; onUpdate(); } finished(); }
    },
  };
}
