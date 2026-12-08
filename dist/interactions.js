import { createNode, isContainerShape, nodeAnchor } from './model.js';

// All helpers operate in diagram/world coordinates, independent of viewport.
const LIMIT = 100000;
const EPSILON = 1e-7;
const OPPOSITE = Object.assign(Object.create(null), { top: 'bottom', right: 'left', bottom: 'top', left: 'right' });
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const validNode = node => node && ['x', 'y', 'w', 'h'].every(key => Number.isFinite(node[key])) && node.w > 0 && node.h > 0;
const annotative = node => node.shape === 'note' || node.shape === 'text' || node.shape === 'callout';
const backdrop = node => isContainerShape(node.shape);
const center = node => ({ x: node.x + node.w / 2, y: node.y + node.h / 2 });
const overlaps = (a, b, margin = 0) => a.x < b.x + b.w + margin && a.x + a.w > b.x - margin && a.y < b.y + b.h + margin && a.y + a.h > b.y - margin;
export const oppositeSide = side => OPPOSITE[side] || null;

function directionalGap(source, target, side) {
  if (side === 'right') return target.x - source.x - source.w;
  if (side === 'left') return source.x - target.x - target.w;
  if (side === 'bottom') return target.y - source.y - source.h;
  return source.y - target.y - target.h;
}
function segmentIntersectsRect(a, b, rect) {
  let near = 0, far = 1;
  for (const [axis, size] of [['x', 'w'], ['y', 'h']]) {
    const delta = b[axis] - a[axis], low = rect[axis] + EPSILON, high = rect[axis] + rect[size] - EPSILON;
    if (Math.abs(delta) < EPSILON) { if (a[axis] <= low || a[axis] >= high) return false; }
    else {
      let t1 = (low - a[axis]) / delta, t2 = (high - a[axis]) / delta;
      if (t1 > t2) [t1, t2] = [t2, t1];
      near = Math.max(near, t1); far = Math.min(far, t2);
      if (near > far) return false;
    }
  }
  return far > 0 && near < 1 && near <= far;
}

/** Return the geometrically nearest suitable node, even if already connected. */
export function findDirectionalNeighbor(doc, sourceId, side, { maxDistance = 600 } = {}) {
  if (!OPPOSITE[side]) return null;
  const nodes = (doc?.nodes || []).filter(validNode), source = nodes.find(node => node.id === sourceId);
  if (!source || backdrop(source)) return null;
  const limit = Number.isFinite(maxDistance) ? Math.max(0, maxDistance) : 600;
  const horizontal = side === 'left' || side === 'right', from = center(source);
  const candidates = [];
  for (const [index, node] of nodes.entries()) {
    if (node.id === sourceId || annotative(node) || backdrop(node) || overlaps(source, node)) continue;
    const gap = directionalGap(source, node, side);
    if (gap < 0 || gap > limit) continue;
    const to = center(node);
    const lateral = Math.abs(horizontal ? to.y - from.y : to.x - from.x);
    const axial = Math.abs(horizontal ? to.x - from.x : to.y - from.y);
    const halfSpans = horizontal ? (source.h + node.h) / 2 : (source.w + node.w) / 2;
    // A modest cone rejects diagonals; the span tolerance supports larger
    // shapes without snapping to an unrelated remote row or column.
    if (lateral > axial * 0.7 || lateral > Math.max(80, halfSpans + 0.35 * gap)) continue;
    candidates.push({ node, gap, lateral, index, score: gap + lateral * 2.5 });
  }
  candidates.sort((a, b) => a.score - b.score || a.gap - b.gap || a.index - b.index);
  const start = nodeAnchor(source, side);
  for (const candidate of candidates) {
    const end = nodeAnchor(candidate.node, OPPOSITE[side]);
    const blocked = nodes.some(node => node.id !== sourceId && node.id !== candidate.node.id && !annotative(node) && !backdrop(node)
      && directionalGap(source, node, side) < candidate.gap
      && segmentIntersectsRect(start, end, node));
    if (!blocked) return { nodeId: candidate.node.id, sourceSide: side, targetSide: OPPOSITE[side] };
  }
  return null;
}

function bounds(nodes) {
  const left = Math.min(...nodes.map(node => node.x)), top = Math.min(...nodes.map(node => node.y));
  const right = Math.max(...nodes.map(node => node.x + node.w)), bottom = Math.max(...nodes.map(node => node.y + node.h));
  return { x: left, y: top, w: right - left, h: bottom - top };
}

/** Additional offsets for an entire moving group, without mutating any node. */
export function smartSnap(nodes, movingIds, positions, { tolerance = 6, releaseTolerance = tolerance * 1.625, previousGuides = [], axes = ['x', 'y'] } = {}) {
  const empty = { dx: 0, dy: 0, guides: [] };
  const ids = new Set(movingIds || []), desired = new Map((positions || []).filter(p => p && Number.isFinite(p.x) && Number.isFinite(p.y)).map(p => [p.id, p]));
  const moving = nodes.filter(node => ids.has(node.id) && validNode(node)).map(node => ({ ...node, x: desired.get(node.id)?.x ?? node.x, y: desired.get(node.id)?.y ?? node.y }));
  if (!moving.length) return empty;
  // Background frames should not pull their contents toward a lane divider or
  // centre line. A moved frame/group can still align with another frame.
  const movingBackdrop = moving.some(backdrop);
  const stationary = nodes.filter(node => !ids.has(node.id) && validNode(node) && backdrop(node) === movingBackdrop);
  const group = bounds(moving), threshold = Number.isFinite(tolerance) ? Math.max(0, tolerance) : 6;
  const release = Number.isFinite(releaseTolerance) ? Math.max(threshold, releaseTolerance) : threshold * 1.625;
  const feasible = {
    x: { low: Math.max(...moving.map(node => -LIMIT - node.x)), high: Math.min(...moving.map(node => LIMIT - node.x)) },
    y: { low: Math.max(...moving.map(node => -LIMIT - node.y)), high: Math.min(...moving.map(node => LIMIT - node.y)) },
  };
  if (feasible.x.low > feasible.x.high || feasible.y.low > feasible.y.high) return empty;
  const best = {}, matches = { x: [], y: [] };
  for (const [axis, size, cross, crossSize] of [['x', 'w', 'y', 'h'], ['y', 'h', 'x', 'w']]) {
    if (!axes.includes(axis)) { best[axis] = 0; continue; }
    // Keep the same pair of anchors until the pointer leaves a wider release
    // zone. A nearby competing edge must not steal alignment on a tiny wobble.
    const previous = previousGuides.find(guide => guide.axis === axis)?.lock;
    const anchors = [group[axis], group[axis] + group[size] / 2, group[axis] + group[size]];
    const candidates = [];
    for (const node of stationary) {
      const targets = [node[axis], node[axis] + node[size] / 2, node[axis] + node[size]];
      for (const [i, anchor] of anchors.entries()) for (const [j, target] of targets.entries()) {
        const delta = target - anchor;
        const held = previous?.nodeId === node.id && previous.anchorIndex === i && previous.targetIndex === j;
        if (Math.abs(delta) > (held ? release : threshold) || delta < feasible[axis].low || delta > feasible[axis].high) continue;
        candidates.push({ delta, value: target, node, held, lock: { nodeId: node.id, anchorIndex: i, targetIndex: j }, preference: i === 1 && j === 1 ? 0 : i === j ? 1 : 2, distance: Math.abs(group[cross] + group[crossSize] / 2 - node[cross] - node[crossSize] / 2) });
      }
    }
    candidates.sort((a, b) => Number(b.held) - Number(a.held) || Math.abs(a.delta) - Math.abs(b.delta) || a.preference - b.preference || a.distance - b.distance);
    best[axis] = candidates[0]?.delta ?? clamp(0, feasible[axis].low, feasible[axis].high);
    matches[axis] = candidates.filter(candidate => Math.abs(candidate.delta - best[axis]) < EPSILON);
  }
  const guides = [];
  for (const [axis, cross, crossSize] of [['x', 'y', 'h'], ['y', 'x', 'w']]) {
    const merged = new Map();
    for (const match of matches[axis]) {
      const key = String(match.value), prior = merged.get(key);
      const from = Math.min(group[cross] + best[cross], match.node[cross]) - 12;
      const to = Math.max(group[cross] + best[cross] + group[crossSize], match.node[cross] + match.node[crossSize]) + 12;
      merged.set(key, { axis, value: match.value, from: Math.min(prior?.from ?? Infinity, from), to: Math.max(prior?.to ?? -Infinity, to), lock: matches[axis][0].lock });
    }
    guides.push(...merged.values());
  }
  return { dx: best.x, dy: best.y, guides };
}

/** Apply alignment atomically. First selected id is the size-match reference. */
export function alignNodes(nodes, ids, mode) {
  const byId = new Map(nodes.filter(validNode).map(node => [node.id, node]));
  const selected = [...new Set(ids || [])].map(id => byId.get(id)).filter(Boolean);
  if (selected.length < 2) return false;
  const group = bounds(selected), next = selected.map(node => ({ ...node }));
  if (mode === 'left') next.forEach(node => { node.x = group.x; });
  else if (mode === 'center') next.forEach(node => { node.x = group.x + (group.w - node.w) / 2; });
  else if (mode === 'right') next.forEach(node => { node.x = group.x + group.w - node.w; });
  else if (mode === 'top') next.forEach(node => { node.y = group.y; });
  else if (mode === 'middle') next.forEach(node => { node.y = group.y + (group.h - node.h) / 2; });
  else if (mode === 'bottom') next.forEach(node => { node.y = group.y + group.h - node.h; });
  else if (mode === 'match-width') next.forEach(node => { node.w = selected[0].w; });
  else if (mode === 'match-height') next.forEach(node => { node.h = selected[0].h; });
  else if (mode === 'distribute-x' || mode === 'distribute-y') {
    if (selected.length < 3) return false;
    const axis = mode === 'distribute-x' ? 'x' : 'y', size = axis === 'x' ? 'w' : 'h';
    const sorted = [...next].sort((a, b) => a[axis] - b[axis]);
    const start = group[axis], end = group[axis] + group[size];
    const gap = (end - start - sorted.reduce((sum, node) => sum + node[size], 0)) / (sorted.length - 1);
    if (gap < -EPSILON) return false;
    let position = start;
    for (const node of sorted) { node[axis] = position; position += node[size] + Math.max(0, gap); }
  } else return false;
  if (next.some(node => !validNode(node) || Math.abs(node.x) > LIMIT || Math.abs(node.y) > LIMIT || node.w < 40 || node.w > 4000 || node.h < 24 || node.h > 4000)) return false;
  let changed = false;
  for (const node of next) {
    const original = byId.get(node.id);
    for (const key of ['x', 'y', 'w', 'h']) if (Math.abs(original[key] - node[key]) > EPSILON) { original[key] = node[key]; changed = true; }
  }
  return changed;
}

/** Find a nearby free location, then a bounded global fallback in dense maps. */
export function connectedNodePlacement(doc, sourceId, side, shape = 'rect') {
  const nodes = (doc?.nodes || []).filter(validNode), source = nodes.find(node => node.id === sourceId);
  if (!source || !OPPOSITE[side]) return { x: 0, y: 0 };
  const { w, h } = createNode(shape, 0, 0), horizontal = side === 'left' || side === 'right';
  const direction = side === 'left' || side === 'top' ? -1 : 1;
  const origin = { x: source.x + (source.w - w) / 2, y: source.y + (source.h - h) / 2 };
  if (side === 'right') origin.x = source.x + source.w + 80;
  if (side === 'left') origin.x = source.x - w - 80;
  if (side === 'bottom') origin.y = source.y + source.h + 80;
  if (side === 'top') origin.y = source.y - h - 80;
  const fit = (x, y) => ({ x: clamp(x, -LIMIT, LIMIT), y: clamp(y, -LIMIT, LIMIT) });
  const free = point => !nodes.some(node => !backdrop(node) && overlaps({ ...point, w, h }, node, 20));
  const lateralStep = (horizontal ? h : w) + 40, axialStep = (horizontal ? w : h) + 80;
  for (let row = 0; row < 4; row++) for (let step = 0; step <= 64; step++) {
    const lateral = (step === 0 ? 0 : Math.ceil(step / 2) * (step % 2 ? 1 : -1)) * lateralStep;
    const point = fit(origin.x + (horizontal ? direction * row * axialStep : lateral), origin.y + (horizontal ? lateral : direction * row * axialStep));
    if (free(point)) return point;
  }
  // At most 1000 valid nodes, each <=4000 px wide/high. A 4256 px lattice
  // has >2000 candidate points and each node can block at most one of them.
  for (let y = -LIMIT; y <= LIMIT; y += 4256) for (let x = -LIMIT; x <= LIMIT; x += 4256) if (free({ x, y })) return { x, y };
  return fit(origin.x, origin.y);
}
