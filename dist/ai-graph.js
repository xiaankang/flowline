import { createNode, createEdge, uid, clone, validateDiagram } from './model.js';
import { validateGraphSpec, GRAPH_LIMITS } from './ai-schema.js';

const COORDINATE_LIMIT = 100000;
const BLUE = { fill: '#7864d9', stroke: '#7864d9', textColor: '#ffffff', bold: true };
const GREEN = { fill: '#e4f4ed', stroke: '#7dbca2', textColor: '#31775b' };
const SHAPE = { start: 'round', end: 'round', step: 'rect', decision: 'diamond', topic: 'round', note: 'note' };
const overlaps = (a, b, gap = 0) => a.x < b.x + b.w + gap && a.x + a.w > b.x - gap && a.y < b.y + b.h + gap && a.y + a.h > b.y - gap;

function labelLines(label, width) {
  return label.split('\n').reduce((sum, line) => {
    const size = [...line].reduce((total, char) => total + (/[\u0000-\u00ff]/.test(char) ? 8.5 : 15), 0);
    return sum + Math.max(1, Math.ceil(size / width));
  }, 0);
}
function visualNode(node, root = false) {
  const w = node.type === 'decision' ? 240 : node.type === 'start' || node.type === 'end' ? 196 : 220;
  const lines = labelLines(node.label, node.type === 'decision' ? w * 0.6 - 8 : w - 34);
  // Preserve the full text, but bound visual growth even for hundreds of
  // explicit newlines. Sixty such nodes must still fit the document limits.
  const h = Math.min(1200, node.type === 'decision' ? Math.max(116, Math.ceil((lines * 22 + 20) / 0.62)) : Math.max(node.type === 'note' ? 116 : 72, lines * 22 + 26));
  const style = node.type === 'start' || (node.type === 'topic' && root) ? BLUE : node.type === 'end' ? GREEN : node.type === 'topic' ? { fill: '#f0edff', stroke: '#aa9be1', textColor: '#6955b4', bold: true } : {};
  return createNode(SHAPE[node.type], 0, 0, { label: node.label, w, h, fontSize: 15, ...style });
}
function rootId(spec) {
  const targeted = new Set(spec.edges.map(edge => edge.target));
  return spec.nodes.find(node => !targeted.has(node.id))?.id || spec.nodes[0].id;
}

// For a tree, each subtree owns a vertical interval. Different depths have
// separate columns, so varying labels and node sizes cannot overlap.
function layoutTree(spec, visuals) {
  const children = new Map(spec.nodes.map(node => [node.id, []]));
  spec.edges.forEach(edge => children.get(edge.source).push(edge.target));
  const root = rootId(spec), depth = new Map([[root, 0]]), spans = new Map(), widths = [];
  function measure(id) {
    const node = visuals.get(id), level = depth.get(id);
    widths[level] = Math.max(widths[level] || 0, node.w);
    const nested = children.get(id);
    nested.forEach(child => depth.set(child, level + 1));
    const inner = nested.reduce((sum, child) => sum + measure(child), 0) + Math.max(0, nested.length - 1) * 48;
    const span = Math.max(node.h, inner); spans.set(id, span); return span;
  }
  measure(root);
  const columns = []; widths.forEach((width, index) => { columns[index] = index ? columns[index - 1] + widths[index - 1] + 120 : 0; });
  function place(id, top) {
    const node = visuals.get(id), span = spans.get(id), nested = children.get(id);
    node.x = columns[depth.get(id)]; node.y = top + (span - node.h) / 2;
    const inner = nested.reduce((sum, child) => sum + spans.get(child), 0) + Math.max(0, nested.length - 1) * 48;
    let childTop = top + (span - inner) / 2;
    for (const child of nested) { place(child, childTop); childTop += spans.get(child) + 48; }
  }
  place(root, 0);
}

// Collapse strongly connected components before ranking a flow. Loops remain
// editable connections and never produce unbounded depth or recursive layout.
function layoutFlow(spec, visuals) {
  const adjacent = new Map(spec.nodes.map(node => [node.id, []]));
  spec.edges.forEach(edge => adjacent.get(edge.source).push(edge.target));
  let nextIndex = 0;
  const index = new Map(), low = new Map(), stack = [], stacked = new Set(), components = [], componentOf = new Map();
  function visit(id) {
    index.set(id, nextIndex); low.set(id, nextIndex++); stack.push(id); stacked.add(id);
    for (const target of adjacent.get(id)) {
      if (!index.has(target)) { visit(target); low.set(id, Math.min(low.get(id), low.get(target))); }
      else if (stacked.has(target)) low.set(id, Math.min(low.get(id), index.get(target)));
    }
    if (low.get(id) === index.get(id)) {
      const component = []; let item;
      do { item = stack.pop(); stacked.delete(item); componentOf.set(item, components.length); component.push(item); } while (item !== id);
      components.push(component);
    }
  }
  spec.nodes.forEach(node => { if (!index.has(node.id)) visit(node.id); });
  const outgoing = components.map(() => new Set()), incoming = components.map(() => 0), ranks = components.map(() => 0);
  for (const edge of spec.edges) {
    const from = componentOf.get(edge.source), to = componentOf.get(edge.target);
    if (from !== to && !outgoing[from].has(to)) { outgoing[from].add(to); incoming[to]++; }
  }
  const queue = incoming.map((count, i) => count ? -1 : i).filter(i => i >= 0);
  for (let cursor = 0; cursor < queue.length; cursor++) for (const next of outgoing[queue[cursor]]) {
    ranks[next] = Math.max(ranks[next], ranks[queue[cursor]] + 1);
    if (--incoming[next] === 0) queue.push(next);
  }
  const layers = [];
  for (const node of spec.nodes) (layers[ranks[componentOf.get(node.id)]] ||= []).push(visuals.get(node.id));
  const rowWidths = layers.map(layer => layer.reduce((sum, node) => sum + node.w, 0) + (layer.length - 1) * 100), width = Math.max(...rowWidths);
  let y = 0;
  layers.forEach((layer, i) => {
    const height = Math.max(...layer.map(node => node.h)); let x = (width - rowWidths[i]) / 2;
    for (const node of layer) { node.x = x; node.y = y + (height - node.h) / 2; x += node.w + 100; }
    y += height + 110;
  });
}

function ports(source, target, kind, side = 'right') {
  if (kind === 'mind') return { sourceSide: side, targetSide: side === 'right' ? 'left' : 'right', route: 'curve' };
  if (target.y >= source.y + source.h + 20) return { sourceSide: 'bottom', targetSide: 'top', route: 'orthogonal' };
  if (target.y + target.h <= source.y - 20) return { sourceSide: 'left', targetSide: 'left', route: 'orthogonal' };
  return target.x >= source.x ? { sourceSide: 'right', targetSide: 'left', route: 'orthogonal' } : { sourceSide: 'left', targetSide: 'right', route: 'orthogonal' };
}

export function graphToDiagram(value) {
  const spec = validateGraphSpec(value), root = rootId(spec);
  const visuals = new Map(spec.nodes.map(node => [node.id, visualNode(node, node.id === root)]));
  if (spec.kind === 'mind') layoutTree(spec, visuals); else layoutFlow(spec, visuals);
  const edges = spec.edges.map(edge => {
    const source = visuals.get(edge.source), target = visuals.get(edge.target);
    return createEdge(source.id, target.id, { label: edge.label, ...ports(source, target, spec.kind) });
  });
  return validateDiagram({ version: 1, id: uid(), name: spec.title, kind: spec.kind, nodes: [...visuals.values()], edges, updatedAt: new Date().toISOString() });
}

const compact = (value, limit) => value.length > limit ? value.slice(0, limit - 1) + '…' : value;
export function diagramToGraph(value) {
  const doc = validateDiagram(value);
  if (doc.nodes.length > GRAPH_LIMITS.nodes || doc.edges.length > GRAPH_LIMITS.edges) throw new Error('AI 一次最多处理 60 个节点、120 条连线，请选取更小的画布或先拆分文件');
  const incoming = new Set(doc.edges.map(edge => edge.target)), outgoing = new Set(doc.edges.map(edge => edge.source));
  const nodes = doc.nodes.map(node => {
    let type = node.shape === 'diamond' ? 'decision' : node.shape === 'note' || node.shape === 'text' ? 'note' : 'step';
    if (doc.kind === 'mind' && type === 'step') type = 'topic';
    else if (node.shape === 'round' || node.shape === 'ellipse') type = !incoming.has(node.id) ? 'start' : !outgoing.has(node.id) ? 'end' : 'step';
    return { id: node.id, label: compact(node.label, 300), type };
  });
  return validateGraphSpec({ title: compact(doc.name || '未命名画布', 100), kind: doc.kind, summary: '', nodes, edges: doc.edges.map(edge => ({ source: edge.source, target: edge.target, label: compact(edge.label, 80) })) }, { context: true });
}

function validateExpansionTree(spec, focusId) {
  if (spec.nodes.length < 2) throw new Error('扩展结果至少需要包含一个新节点');
  const incoming = new Map(spec.nodes.map(node => [node.id, 0]));
  spec.edges.forEach(edge => incoming.set(edge.target, incoming.get(edge.target) + 1));
  if (!incoming.has(focusId)) throw new Error('扩展结果缺少所选节点作为连接起点');
  if (incoming.get(focusId) !== 0 || spec.edges.length !== spec.nodes.length - 1 || spec.nodes.some(node => node.id !== focusId && incoming.get(node.id) !== 1)) throw new Error('扩展结果必须是以所选节点为根的分支树');
  const reachable = new Set([focusId]);
  for (let i = 0; i < spec.nodes.length; i++) for (const edge of spec.edges) if (reachable.has(edge.source)) reachable.add(edge.target);
  if (reachable.size !== spec.nodes.length) throw new Error('扩展分支包含循环或未连接的节点');
}
function findExpansionPlacement(existing, additions, anchor, preferredSide) {
  const minX = Math.min(...additions.map(node => node.x)), maxX = Math.max(...additions.map(node => node.x + node.w));
  const minY = Math.min(...additions.map(node => node.y)), maxY = Math.max(...additions.map(node => node.y + node.h));
  const sides = [preferredSide, preferredSide === 'right' ? 'left' : 'right'];
  const positioned = (side, dx, dy) => additions.map(node => ({ ...node, x: side === 'right' ? node.x + dx : anchor.x + anchor.w - (node.x - anchor.x) - node.w + dx, y: node.y + dy }));
  const available = candidate => candidate.every(node => Math.abs(node.x) <= COORDINATE_LIMIT && Math.abs(node.y) <= COORDINATE_LIMIT && !existing.some(other => overlaps(node, other, 28)));
  for (const side of sides) for (let column = 0; column < 8; column++) for (let row = 0; row <= 32; row++) {
    const dy = row ? Math.ceil(row / 2) * (row % 2 ? 180 : -180) : 0;
    const candidate = positioned(side, column * (side === 'right' ? 260 : -260), dy);
    if (available(candidate)) return { nodes: candidate, side };
  }
  // A dense local neighborhood can still leave room just outside the current
  // document bounds. Keep the branch intact instead of clamping its nodes.
  const left = Math.min(...existing.map(node => node.x)), right = Math.max(...existing.map(node => node.x + node.w));
  const top = Math.min(...existing.map(node => node.y)), bottom = Math.max(...existing.map(node => node.y + node.h));
  for (const [dx, dy] of [[right + 120 - minX, 0], [left - 120 - maxX, 0], [0, bottom + 120 - minY], [0, top - 120 - maxY]]) {
    const candidate = positioned('right', dx, dy);
    if (available(candidate)) return { nodes: candidate, side: dx < 0 ? 'left' : 'right' };
  }
  throw new Error('所选节点附近没有足够空间，先移动一些图形或拆分画布后再扩展');
}

export function mergeExpansion(value, expansion, focusId) {
  const doc = validateDiagram(value), spec = validateGraphSpec(expansion, { kind: doc.kind });
  const focus = doc.nodes.find(node => node.id === focusId);
  if (!focus) throw new Error('所选节点已不存在，请重新选择');
  validateExpansionTree(spec, focusId);
  const originalIds = new Set(doc.nodes.map(node => node.id));
  if (spec.nodes.some(node => node.id !== focusId && originalIds.has(node.id))) throw new Error('扩展结果不能修改或重复引用画布中其他已有节点');
  if (doc.nodes.length + spec.nodes.length - 1 > 1000 || doc.edges.length + spec.edges.length > 3000) throw new Error('扩展后将超过画布的 1000 个图形或 3000 条连线上限');
  const visuals = new Map(spec.nodes.map(node => [node.id, node.id === focusId ? clone(focus) : visualNode(node)]));
  layoutTree(spec, visuals);
  const layoutAnchor = visuals.get(focusId), offset = { x: focus.x - layoutAnchor.x, y: focus.y - layoutAnchor.y };
  for (const node of visuals.values()) { node.x += offset.x; node.y += offset.y; }
  const additions = spec.nodes.filter(node => node.id !== focusId).map(node => visuals.get(node.id));
  const parentEdge = doc.edges.find(edge => edge.target === focusId), parent = doc.nodes.find(node => node.id === parentEdge?.source);
  const preferredSide = parent && parent.x > focus.x ? 'left' : 'right';
  const placement = findExpansionPlacement(doc.nodes, additions, focus, preferredSide);
  const positioned = new Map(placement.nodes.map(node => [node.id, node]));
  const newEdges = spec.edges.map(edge => {
    const from = visuals.get(edge.source), to = visuals.get(edge.target);
    const source = edge.source === focusId ? focus : positioned.get(from.id), target = positioned.get(to.id);
    const side = target.x + target.w / 2 >= source.x + source.w / 2 ? 'right' : 'left';
    return createEdge(source.id, target.id, { label: edge.label, sourceSide: side, targetSide: side === 'right' ? 'left' : 'right', route: doc.kind === 'mind' ? 'curve' : 'orthogonal' });
  });
  return validateDiagram({ ...doc, nodes: [...doc.nodes, ...placement.nodes], edges: [...doc.edges, ...newEdges], updatedAt: new Date().toISOString() });
}
