import * as Y from './vendor-yjs.js';
import { validateDiagram } from './model.js';

const NODE_FIELDS = ['shape', 'x', 'y', 'w', 'h', 'label', 'fill', 'stroke', 'textColor', 'fontSize', 'bold', 'parentId', 'groupId', 'locked', 'isGroup'];
const EDGE_FIELDS = ['source', 'target', 'sourceSide', 'targetSide', 'label', 'color', 'style', 'route', 'lineWidth', 'startArrow', 'endArrow', 'waypoints', 'labelOffsetX', 'labelOffsetY', 'autoRoute', 'lineJump'];
const OPTIONAL = new Set(['parentId','groupId','locked','isGroup','waypoints','labelOffsetX','labelOffsetY','autoRoute','lineJump']);
const META_FIELDS = ['version', 'id', 'name', 'kind', 'updatedAt'];
const MAX_ORDER = 1e12;
const invalid = message => Object.assign(new Error(message || '协作图数据无效'), { code: 'collab_invalid' });
const staleText = () => Object.assign(new Error('文字已被更新，当前输入已保留，请重新确认后提交'), { code: 'stale_text' });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const dummy = id => ({ id, shape: 'rect', x: 0, y: 0 });

function fields(map, allowed, label = false) {
  if (!(map instanceof Y.Map)) throw invalid('协作图包含无效的共享对象');
  for (const [key, value] of map) {
    if (!allowed.includes(key)) throw invalid('协作图包含不支持的字段');
    if (label && key === 'label') { if (!(value instanceof Y.Text)) throw invalid('协作文字类型无效'); }
    else if (value !== null && !['string', 'number', 'boolean'].includes(typeof value)) throw invalid('协作字段类型无效');
  }
}
function entity(map, id, allowed) {
  fields(map, [...allowed, '_order'], true);
  for (const key of allowed) {
    if (key === 'label' || (OPTIONAL.has(key) && !map.has(key))) continue;
    const type = ['bold','locked','isGroup','autoRoute','lineJump'].includes(key) ? 'boolean' : ['x', 'y', 'w', 'h', 'fontSize', 'lineWidth','labelOffsetX','labelOffsetY'].includes(key) ? 'number' : 'string';
    if (typeof map.get(key) !== type) throw invalid('协作图字段缺失或类型无效');
  }
  if (!(map.get('label') instanceof Y.Text)) throw invalid('协作图缺少文字对象');
  if (!Number.isFinite(map.get('_order')) || Math.abs(map.get('_order')) > MAX_ORDER) throw invalid('图形层级无效');
  // Rich-text attributes are not part of the plain-label schema.
  for (const part of map.get('label').toDelta()) if (typeof part.insert !== 'string' || part.attributes) throw invalid('协作图文字格式无效');
  const value = Object.fromEntries(allowed.filter(key=>!OPTIONAL.has(key)||map.has(key)).map(key => [key, key === 'label' ? map.get(key).toString() : key==='waypoints'?JSON.parse(map.get(key)):map.get(key)]));
  return { id, ...value };
}
function sorted(map) {
  return [...map].sort(([a, av], [b, bv]) => (av.get('_order') - bv.get('_order')) || (a < b ? -1 : a > b ? 1 : 0));
}

/** Strict shared-state validation; dangling concurrent edges are hidden in the projection. */
export function validateCollabDocument(ydoc) {
  try {
    if (!(ydoc instanceof Y.Doc)) throw invalid();
    if (ydoc.store.pendingStructs || ydoc.store.pendingDs) throw invalid('协作更新缺少前置数据');
    for (const key of ydoc.share.keys()) if (!['meta', 'nodes', 'edges'].includes(key)) throw invalid('协作图包含不支持的共享数据');
    const meta = ydoc.getMap('meta'), nodesMap = ydoc.getMap('nodes'), edgesMap = ydoc.getMap('edges');
    fields(meta, META_FIELDS);
    if (nodesMap.size > 1000 || edgesMap.size > 3000) throw invalid('协作图超过图形或连线数量限制');
    const metadata = Object.fromEntries(META_FIELDS.map(key => [key, meta.get(key)]));
    if (metadata.version !== 1 || typeof metadata.id !== 'string' || !metadata.id.trim() || typeof metadata.updatedAt !== 'string' || !Number.isFinite(Date.parse(metadata.updatedAt))) throw invalid('协作图基本信息无效');
    const nodes = [...nodesMap].map(([id, value]) => entity(value, id, NODE_FIELDS));
    const nodeIds = new Set(nodes.map(node => node.id));
    // Validate orphan edge values too; filtering must not conceal invalid fields.
    for (const [id, value] of edgesMap) {
      const edge = entity(value, id, EDGE_FIELDS);
      if (nodeIds.has(id)) throw invalid('图形与连线编号重复');
      const ids = [...new Set([edge.source, edge.target])];
      validateDiagram({ ...metadata, nodes: ids.map(dummy), edges: [edge] });
    }
    const orderedNodes = sorted(nodesMap).map(([id, value]) => entity(value, id, NODE_FIELDS));
    const edges = sorted(edgesMap).map(([id, value]) => entity(value, id, EDGE_FIELDS)).filter(edge => nodeIds.has(edge.source) && nodeIds.has(edge.target));
    for(const node of orderedNodes)if(node.parentId&&!nodeIds.has(node.parentId))delete node.parentId;
    const diagram = validateDiagram({ ...metadata, nodes: orderedNodes, edges });
    if (new TextEncoder().encode(JSON.stringify(diagram)).byteLength > 1048576) throw Object.assign(new Error('协作图超过 1 MiB 容量限制'), { code: 'collab_too_large' });
    return diagram;
  } catch (error) {
    if (error.code) throw error;
    throw invalid(error.message);
  }
}
export const materializeCollabDocument = validateCollabDocument;

function makeEntity(item, allowed, order) {
  const map = new Y.Map();
  for (const key of allowed) if(!OPTIONAL.has(key)||item[key]!==undefined)map.set(key, key === 'label' ? new Y.Text(item[key]) : key==='waypoints'?JSON.stringify(item[key]):item[key]);
  map.set('_order', order);
  return map;
}
export function createCollabDocument(diagram) {
  const checked = validateDiagram(diagram), ydoc = new Y.Doc();
  ydoc.transact(() => {
    const meta = ydoc.getMap('meta');
    for (const key of META_FIELDS) meta.set(key, checked[key]);
    for (const [type, allowed] of [['nodes', NODE_FIELDS], ['edges', EDGE_FIELDS]]) {
      const map = ydoc.getMap(type);
      checked[type].forEach((item, index) => map.set(item.id, makeEntity(item, allowed, index)));
    }
  }, 'initialize');
  validateCollabDocument(ydoc);
  return ydoc;
}

/** The smallest replacement preserves unchanged Y.Text characters and peer inserts. */
export function replaceText(text, before, after) {
  if (before === after) return;
  if (text.toString() !== before) throw staleText();
  let start = 0, end = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start++;
  while (end < before.length - start && end < after.length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
  // Do not split a UTF-16 surrogate pair at either edit boundary.
  if (start && /[\uDC00-\uDFFF]/.test(before[start] || after[start] || '')) start--;
  if (end && /[\uDC00-\uDFFF]/.test(before[before.length - end] || after[after.length - end] || '')) end--;
  const remove = before.length - start - end;
  if (remove) text.delete(start, remove);
  const insert = after.slice(start, after.length - end);
  if (insert) text.insert(start, insert);
}

// Edge order is also mind-map sibling order. Fit a run of new items between
// its neighbours without writing existing ranks into the local undo history.
function insertionOrders(map, items, old) {
  const orders = new Map();
  const pending = [];
  let left, tail = Math.max(-1, ...[...map.values()].map(value => value.get('_order')));
  for (let end = 0; end <= items.length; end++) {
    const id = items[end]?.id, right = map.get(id)?.get('_order');
    if (end < items.length && right === undefined) {
      if (!old.has(id)) pending.push(id); // skip deletions by a peer
      continue;
    }
    if (pending.length) {
      // A stale diff must not reverse a peer's layer change. Append in that case.
      const append = right === undefined || right < left;
      const low = append ? tail : left ?? right - pending.length - 1;
      const step = append ? 1 : (right - low) / (pending.length + 1);
      let previous = low;
      for (const [i, key] of pending.entries()) {
        const rank = low + step * (i + 1);
        // Concurrent inserts can tie, and repeated subdivisions can exhaust
        // floating-point precision. Reuse the explicit layer reorder below.
        if (rank <= previous || (!append && rank >= right) || Math.abs(rank) > MAX_ORDER) return null;
        orders.set(key, rank); previous = rank;
      }
      if (append) tail = previous;
      pending.length = 0;
    }
    left = right;
  }
  return orders;
}

/** Submit only fields changed by this UI operation, never a whole remote snapshot. */
export function applyDiagramDiff(ydoc, base, next, origin, { preflight = true } = {}) {
  const before = validateDiagram(base), after = validateDiagram(next), current = validateCollabDocument(ydoc);
  if (before.id !== current.id || after.id !== current.id || before.kind !== current.kind || after.kind !== current.kind) throw invalid('协作图编号和类型不能更改');
  if (preflight) {
    const candidate = new Y.Doc();
    try {
      Y.applyUpdate(candidate, Y.encodeStateAsUpdate(ydoc));
      applyDiagramDiff(candidate, before, after, origin, { preflight: false });
      validateCollabDocument(candidate);
    } finally { candidate.destroy(); }
  }
  const changes = { nodes: new Set(), edges: new Set(), added: [], removed: [], changed: false };
  // Preflight text before mutating: Yjs transactions do not roll back exceptions.
  for (const type of ['nodes', 'edges']) {
    const old = new Map(before[type].map(item => [item.id, item]));
    for (const item of after[type]) {
      const previous = old.get(item.id), live = ydoc.getMap(type).get(item.id);
      if (!previous && live) throw invalid('协作图新增编号已存在');
      if (previous && live && previous.label !== item.label && live.get('label').toString() !== previous.label) throw staleText();
    }
  }
  ydoc.transact(() => {
    const meta = ydoc.getMap('meta');
    for (const key of ['name', 'updatedAt']) if (!equal(before[key], after[key])) { meta.set(key, after[key]); changes.changed = true; }
    for (const [type, allowed] of [['nodes', NODE_FIELDS], ['edges', EDGE_FIELDS]]) {
      const map = ydoc.getMap(type), old = new Map(before[type].map(item => [item.id, item])), fresh = new Map(after[type].map(item => [item.id, item]));
      for (const item of before[type]) if (!fresh.has(item.id) && map.has(item.id)) { map.delete(item.id); changes[type].add(item.id); changes.removed.push(`${type}:${item.id}`); changes.changed = true; }
      const commonBefore = before[type].filter(item => fresh.has(item.id)).map(item => item.id);
      const commonAfter = after[type].filter(item => old.has(item.id)).map(item => item.id);
      const orders = equal(commonBefore, commonAfter) ? insertionOrders(map, after[type], old) : null;
      for (const [index, item] of after[type].entries()) {
        const previous = old.get(item.id); let live = map.get(item.id);
        if (!previous) {
          if (live) throw invalid('协作图新增编号已存在');
          live = makeEntity(item, allowed, orders?.get(item.id) ?? index); map.set(item.id, live); changes.added.push(`${type}:${item.id}`); changes[type].add(item.id); changes.changed = true;
        } else if (live) {
          for (const key of allowed) if (!equal(previous[key], item[key])) {
            if (key === 'label') replaceText(live.get(key), previous[key], item[key]); else if(item[key]===undefined)live.delete(key);else live.set(key, key==='waypoints'?JSON.stringify(item[key]):item[key]);
            changes[type].add(item.id); changes.changed = true;
          }
        }
        // A peer's deletion wins over stale local field edits: never resurrect it.
      }
      if (!orders) {
        // Layer operations intentionally reorder this visible set. Peer additions
        // retain their own rank and tie-break by ID, without deleting their entry.
        after[type].forEach((item, index) => { const live = map.get(item.id); if (live && live.get('_order') !== index) { live.set('_order', index); changes[type].add(item.id); changes.changed = true; } });
      }
    }
  }, origin);
  return changes;
}

export function encodeBase64(bytes) {
  let value = ''; for (let i = 0; i < bytes.length; i += 8192) value += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(value);
}
export function decodeBase64(value, maxBytes = 1800000) {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(maxBytes / 3) * 4 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw invalid('协作更新编码无效');
  const result = Uint8Array.from(atob(value), char => char.charCodeAt(0));
  if (result.length > maxBytes) throw invalid('协作更新超过容量限制');
  return result;
}
