import { clone, createEdge, validateDiagram } from './model.js';
import { diagramToGraph, graphToDiagram } from './ai-graph.js';
import { reflowMindTree } from './outline-model.js';
import { validateGraphSpec } from './ai-schema.js';

const LIMIT = 100000;
const GAP = 28;
const SHAPES = { start: 'round', end: 'round', step: 'rect', decision: 'diamond', topic: 'round', note: 'note' };
const pair = (source, target) => JSON.stringify([source, target]);
const overlaps = (a, b) => a.x < b.x + b.w + GAP && a.x + a.w > b.x - GAP && a.y < b.y + b.h + GAP && a.y + a.h > b.y - GAP;
const center = node => ({ x: node.x + node.w / 2, y: node.y + node.h / 2 });

function vacantPosition(node, desired, occupied) {
  const clamp = value => Math.max(-LIMIT, Math.min(LIMIT, value));
  const origin = { x: clamp(desired.x), y: clamp(desired.y) };
  const available = point => Math.abs(point.x) <= LIMIT && Math.abs(point.y) <= LIMIT && !occupied.some(other => overlaps({ ...node, ...point }, other));
  if (available(origin)) return origin;
  // Try the nearest obstacle boundaries first. This preserves alignment and
  // leaves space for long labels without moving any existing shape.
  const candidates = occupied.flatMap(other => [
    { x: other.x + other.w + GAP, y: origin.y },
    { x: other.x - node.w - GAP, y: origin.y },
    { x: origin.x, y: other.y + other.h + GAP },
    { x: origin.x, y: other.y - node.h - GAP },
  ]);
  for (let ring = 1; ring <= 8; ring++) for (const [dx, dy] of [[0, 1], [1, 0], [0, -1], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    candidates.push({ x: origin.x + dx * ring * (node.w + GAP), y: origin.y + dy * ring * (node.h + GAP) });
  }
  candidates.sort((a, b) => (a.x - origin.x) ** 2 + (a.y - origin.y) ** 2 - (b.x - origin.x) ** 2 - (b.y - origin.y) ** 2);
  const nearby = candidates.find(available);
  if (nearby) return nearby;
  // A bounded fallback covers dense neighborhoods at the coordinate limits.
  // A review has at most 60 nodes, so this sparse grid has ample free space.
  for (let y = -LIMIT; y <= LIMIT; y += 5000) for (let x = -LIMIT; x <= LIMIT; x += 5000) {
    if (available({ x, y })) return { x, y };
  }
  throw new Error('画布附近没有足够空间放置新增图形，请先移动部分图形后重试');
}

function placeAdditions(spec, visuals, resolved) {
  const occupied = [...resolved.values()];
  const pending = spec.nodes.filter(node => !resolved.has(node.id));
  while (pending.length) {
    let index = -1, anchorId;
    for (let i = 0; i < pending.length; i++) {
      const adjacent = spec.edges.find(edge => edge.source === pending[i].id && resolved.has(edge.target) || edge.target === pending[i].id && resolved.has(edge.source));
      if (adjacent) { index = i; anchorId = adjacent.source === pending[i].id ? adjacent.target : adjacent.source; break; }
    }
    if (index < 0) index = 0;
    const input = pending.splice(index, 1)[0], node = clone(visuals.get(input.id));
    let desired = { x: node.x, y: node.y };
    if (anchorId) {
      const actual = center(resolved.get(anchorId)), generated = center(visuals.get(anchorId));
      desired = { x: node.x + actual.x - generated.x, y: node.y + actual.y - generated.y };
    }
    Object.assign(node, vacantPosition(node, desired, occupied));
    occupied.push(node); resolved.set(input.id, node);
  }
}

function connectionPorts(source, target, kind) {
  const a = center(source), b = center(target);
  if (kind === 'mind' || Math.abs(b.x - a.x) > Math.abs(b.y - a.y)) {
    return { sourceSide: b.x >= a.x ? 'right' : 'left', targetSide: b.x >= a.x ? 'left' : 'right', route: kind === 'mind' ? 'curve' : 'orthogonal' };
  }
  return { sourceSide: b.y >= a.y ? 'bottom' : 'top', targetSide: b.y >= a.y ? 'top' : 'bottom', route: 'orthogonal' };
}

function difference(before, after, fields) {
  const oldById = new Map(before.map(item => [item.id, item])), newById = new Map(after.map(item => [item.id, item]));
  return {
    added: after.filter(item => !oldById.has(item.id)).map(clone),
    removed: before.filter(item => !newById.has(item.id)).map(clone),
    changed: after.filter(item => oldById.has(item.id)).flatMap(item => {
      const previous = oldById.get(item.id), changed = fields.filter(field => previous[field] !== item[field]);
      return changed.length ? [{ id: item.id, before: clone(previous), after: clone(item), fields: changed }] : [];
    }),
  };
}

/**
 * Reconcile a full AI rewrite with its fixed source snapshot.
 * Existing IDs retain their visual treatment; unknown IDs become new editable
 * shapes. Diff snapshots are independent of both inputs and the result.
 * Endpoint changes are reported as removal/addition because GraphSpec has no
 * edge identity. The document name, kind and ID remain the user's originals.
 */
export function reconcileReviewDiagram(sourceDiagram, graphSpec) {
  const source = validateDiagram(sourceDiagram);
  const context = diagramToGraph(source);
  const spec = validateGraphSpec(graphSpec, { kind: source.kind });
  const generated = graphToDiagram(spec);
  const oldById = new Map(source.nodes.map(node => [node.id, node]));
  const oldSemantic = new Map(context.nodes.map(node => [node.id, node]));
  const visuals = new Map(spec.nodes.map((node, index) => [node.id, generated.nodes[index]]));
  const resolved = new Map();
  for (const input of spec.nodes) {
    const original = oldById.get(input.id);
    if (!original) continue;
    const previous = oldSemantic.get(input.id);
    // Context truncates long labels for the model. An unchanged echo of that
    // compact label must not silently delete the user's full source text.
    const label = input.label === previous.label ? original.label : input.label;
    const shape = input.type === previous.type ? original.shape : SHAPES[input.type];
    resolved.set(input.id, { ...original, label, shape });
  }
  placeAdditions(spec, visuals, resolved);
  // Preserve existing stacking order even if the model reordered its JSON.
  const nodes = [...source.nodes.filter(node => resolved.has(node.id)).map(node => resolved.get(node.id)), ...spec.nodes.filter(node => !oldById.has(node.id)).map(node => resolved.get(node.id))];
  const oldEdges = new Map();
  source.edges.forEach((edge, index) => {
    const key = pair(edge.source, edge.target);
    if (!oldEdges.has(key)) oldEdges.set(key, []);
    oldEdges.get(key).push({ edge, compact: context.edges[index].label });
  });
  const usedEdges = new Set(), rewrittenEdges = [];
  for (const input of spec.edges) {
    const from = resolved.get(input.source), to = resolved.get(input.target);
    const matches = (oldEdges.get(pair(from.id, to.id)) || []).filter(item => !usedEdges.has(item.edge.id));
    const match = matches.find(item => item.compact === input.label) || matches[0];
    if (match) {
      usedEdges.add(match.edge.id);
      rewrittenEdges.push({ ...match.edge, label: input.label === match.compact ? match.edge.label : input.label });
    } else rewrittenEdges.push(createEdge(from.id, to.id, { label: input.label, ...connectionPorts(from, to, source.kind) }));
  }
  const edgeById = new Map(rewrittenEdges.map(edge => [edge.id, edge]));
  const edges = [...source.edges.filter(edge => usedEdges.has(edge.id)).map(edge => edgeById.get(edge.id)), ...rewrittenEdges.filter(edge => !usedEdges.has(edge.id))];
  const diagram = validateDiagram({ ...source, nodes, edges });
  // A structural rewrite of a horizontal tree behaves like an expansion.
  // Text-only revisions and manually directed diagrams keep their coordinates.
  if (diagram.kind === 'mind' && (usedEdges.size !== edges.length || usedEdges.size !== source.edges.length)) {
    reflowMindTree(diagram, nodes[0].id);
  }
  const nodeDiff = difference(source.nodes, diagram.nodes, ['label', 'shape']);
  const edgeDiff = difference(source.edges, diagram.edges, ['label']);
  const counts = { addedNodes: nodeDiff.added.length, removedNodes: nodeDiff.removed.length, changedNodes: nodeDiff.changed.length, addedEdges: edgeDiff.added.length, removedEdges: edgeDiff.removed.length, changedEdges: edgeDiff.changed.length };
  const hasChanges = Object.values(counts).some(count => count > 0);
  if (hasChanges) diagram.updatedAt = new Date().toISOString();
  return { diagram, diff: { hasChanges, counts, nodes: nodeDiff, edges: edgeDiff } };
}
