import { clone, createNode, createEdge, isContainerShape, validateDiagram } from './model.js';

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

const TOPIC_GAP = 32;
const protectedTopic = node => node.locked || node.groupId || node.parentId || node.isGroup || isContainerShape(node.shape);

// Explicit vertical routing is a separate layout chosen by the user.
const protectedEdge = edge => edge.waypoints?.length || !['left','right'].includes(edge.sourceSide)
  || !['left','right'].includes(edge.targetSide);

// A subtree can extend much farther above its parent than below it. Keep both
// extents so unequal branches never overlap when their parents are centered.
function planOutline(index, rootId = null) {
  const selected = rootId ? outlineSubtree(index, rootId) : null;
  const positions = new Map(), columns = { left: [], right: [] };
  for (const { id, node, parentId, depth } of index.rows) {
    if (selected && !selected.has(id)) continue;
    const parent = positions.get(parentId), edge = index.incoming.get(id);
    // Automatic edits preserve the two sides of a template. Each entire branch
    // grows outwards from the root, even after moving a topic to a new parent.
    const side = parent?.side || (parent && rootId && edge.sourceSide === 'left' ? 'left' : 'right');
    const item = { node, parent, depth, edge, side: parent ? side : null, left: [], right: [], above: node.h / 2, below: node.h / 2 };
    positions.set(id, item);
    if (parent) parent[side].push(item);
    columns[side][depth] = Math.max(columns[side][depth] || 0, node.w);
  }
  for (const id of index.postorder) {
    const item = positions.get(id);
    if (!item) continue;
    for (const children of [item.left, item.right]) {
      if (!children.length) continue;
      let bottom = -TOPIC_GAP;
      for (const child of children) {
        child.dy = bottom + TOPIC_GAP + child.above;
        bottom = child.dy + child.below;
      }
      const center = (children[0].dy + children.at(-1).dy) / 2;
      for (const child of children) child.dy -= center;
      item.above = Math.max(item.above, center);
      item.below = Math.max(item.below, bottom - center);
    }
  }
  let nextTop = 0;
  for (const item of positions.values()) {
    const { node, parent, side, depth } = item;
    if (!parent) {
      item.x = rootId ? node.x : 0;
      item.y = rootId ? node.y : nextTop + item.above - node.h / 2;
      nextTop += item.above + item.below + 72;
    } else {
      const width = parent.side ? columns[side][depth - 1] : columns.right[0];
      item.x = side === 'left'
        ? parent.x + parent.node.w - width - 100 - node.w
        : parent.x + width + 100;
      item.y = parent.y + (parent.node.h - node.h) / 2 + item.dy;
    }
  }
  return positions;
}

function applyPositions(positions) {
  for (const { node, edge, side, x, y } of positions.values()) {
    node.x = x; node.y = y;
    if (edge) { edge.sourceSide = side; edge.targetSide = side === 'left' ? 'right' : 'left'; }
  }
}

/** Reflow a single tree in a pending edit. Decline unsafe moves without partial writes. */
export function reflowMindTree(document, anchorId) {
  const index = buildOutlineIndex(document);
  if (!index.valid || !index.byId.has(anchorId) || index.byId.size !== document.nodes.length) return false;
  let rootId = anchorId;
  while (index.parents.has(rootId)) rootId = index.parents.get(rootId);
  const positions = planOutline(index, rootId);
  const others = document.nodes.filter(node => !positions.has(node.id));
  for (const { node, edge, x, y } of positions.values()) {
    if (protectedTopic(node) || (edge && protectedEdge(edge))) return false;
    if (!(x >= -100000 && y >= -100000 && x + node.w <= 100000 && y + node.h <= 100000)) return false;
    if (node.id !== rootId && others.some(other =>
      x < other.x + other.w && x + node.w > other.x && y < other.y + other.h && y + node.h > other.y)) return false;
  }
  applyPositions(positions);
  return true;
}

/** Explicit arrange/import normalizes the entire forest into right-facing columns. */
export function layoutOutline(document) {
  const index = buildOutlineIndex(document);
  if (!index.valid) fail(index.errors.join(' '));
  if (!index.rows.length) return document;
  applyPositions(planOutline(index));
  // Extremely deep/large imports remain valid and can still be searched and folded.
  for (const [axis, size] of [['x', 'w'], ['y', 'h']]) {
    const low = Math.min(...document.nodes.map(node => node[axis]));
    const high = Math.max(...document.nodes.map(node => node[axis]));
    const padding = Math.max(...document.nodes.map(node => node[size]));
    const scale = high - low + padding > 199000 ? (199000 - padding) / Math.max(1, high - low) : 1;
    const offset = (high - low) * scale + padding > 99000 ? -99000 : 0;
    for (const node of document.nodes) {
      const value = (node[axis] - low) * scale + offset;
      node[axis] = scale === 1 ? value : Math.round(value * 100) / 100;
    }
  }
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

// With locked geometry, find space for the new topic without moving its neighbours.
function placeWithoutReflow(document, created, parent, edge) {
  const occupied = document.nodes;
  if (!parent) {
    created.y = Math.max(0, ...occupied.map(n => n.y + n.h)) + 48;
    return;
  }
  const siblings = new Set(document.edges.filter(e => e.source === parent.id && e.sourceSide === edge.sourceSide).map(e => e.target));
  const children = occupied.filter(n => siblings.has(n.id));
  created.x = edge.sourceSide === 'left' ? parent.x - created.w - 100 : parent.x + parent.w + 100;
  created.y = children.length ? Math.max(...children.map(n => n.y + n.h)) + TOPIC_GAP : parent.y + (parent.h - created.h) / 2;
  const obstacles = occupied.filter(n => !isContainerShape(n.shape) && created.x < n.x + n.w + 12 && created.x + created.w + 12 > n.x);
  for (const other of obstacles.sort((a,b) => a.y - b.y)) {
    if (created.y + created.h + 12 <= other.y) break;
    if (created.y < other.y + other.h + 12) created.y = other.y + other.h + TOPIC_GAP;
  }
  if (Math.abs(created.x) > 100000 || Math.abs(created.y) > 100000) fail('当前位置空间不足，请先整理主题布局');
}

/** Returns a complete, validated single-undo transaction; never mutates its input. */
export function applyOutlineOperation(document, operation) {
  const next = validateDiagram(clone(document));
  if (next.kind !== 'mind') fail('请先打开一份思维导图。');
  const index = buildOutlineIndex(next), type = operation?.type;
  const node = index.byId.get(operation?.id);
  let focusId = node?.id || null, addition;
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
    addition = { created, parent };
    if (parent) {
      const previousEdge = type === 'add-sibling' ? index.incoming.get(node.id) : null;
      const reference = previousEdge || index.incoming.get(index.children.get(parent.id)[0]);
      const left = reference ? reference.sourceSide === 'left' : index.incoming.get(parent.id)?.targetSide === 'right';
      const edge = createEdge(parent.id, created.id, { sourceSide: left ? 'left' : 'right', targetSide: left ? 'right' : 'left', route: 'curve', color: created.stroke });
      const sample = index.byId.get(reference?.target);
      if (sample?.shape === 'round' && sample.fill === created.fill && sample.stroke === created.stroke && sample.fontSize === created.fontSize) {
        Object.assign(created, { w: sample.w, h: sample.h, bold: sample.bold });
        edge.color = reference.color;
      }
      addition.edge = edge;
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
  const editsForest = (!parentId && type !== 'add-child') || (type === 'outdent' && index.roots.includes(parentId));
  if (!editsForest && reflowMindTree(next, focusId)) return { document: validateDiagram(next), focusId };
  if (editsForest && !next.nodes.some(protectedTopic) && !next.edges.some(protectedEdge)) layoutOutline(next);
  else if (addition) placeWithoutReflow(document, addition.created, addition.parent, addition.edge);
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
