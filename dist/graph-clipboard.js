import { clone, uid, validateDiagram } from './model.js';
import { descendants } from './graph-structure.js';
import { buildOutlineIndex, outlineSelection } from './outline-model.js';

export const GRAPH_CLIPBOARD_MIME = 'application/x-flowline-graph+json';
export const GRAPH_CLIPBOARD_PREFIX = 'FLOWLINE_GRAPH_V1\n';
export const MAX_CLIPBOARD_BYTES = 8 * 1024 * 1024;
const STORAGE_PREFIX = 'flowline.graph-clipboard.v1.';
const REVOKED_PREFIX = 'flowline.graph-clipboard-cleared.v1.';
const LIMIT = 100000;
const badData = () => new Error('剪贴板中的图形数据无效，请重新复制');
const accountKey = subject => encodeURIComponent(subject);

function sizeChecked(text) {
  if (text.length > MAX_CLIPBOARD_BYTES || new TextEncoder().encode(text).length > MAX_CLIPBOARD_BYTES) throw new Error('复制的内容过大，请分批复制');
  return text;
}

function withoutSingleGroups(nodes) {
  const counts = new Map();
  for (const node of nodes) if (typeof node?.groupId === 'string' && node.groupId) counts.set(node.groupId, (counts.get(node.groupId) || 0) + 1);
  return nodes.map(node => {
    const next = { ...node };
    if (typeof next.groupId === 'string' && counts.get(next.groupId) === 1) delete next.groupId;
    return next;
  });
}

// A clipboard fragment is a self-contained graph, never a reference to the
// source document. The same document validator handles all untrusted fields.
export function validateGraphFragment(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.nodes) || !Array.isArray(value.edges) || !value.nodes.length) throw badData();
  if (value.nodes.length > 1000 || value.edges.length > 3000) throw new Error('单次最多复制 1000 个图形和 3000 条连线');
  const checked = validateDiagram({ version: 1, id: 'clipboard', name: '剪贴板', kind: 'flow', nodes: withoutSingleGroups(value.nodes), edges: value.edges, updatedAt: '2000-01-01T00:00:00.000Z' });
  const fragment = { nodes: checked.nodes, edges: checked.edges };
  sizeChecked(JSON.stringify(fragment));
  return fragment;
}

// Ordinary group selection is expanded by the canvas. Keep the actual node
// selection here so an Alt-selected member can be copied on its own. Edges
// without both selected endpoints are deliberately excluded. Mind-map topics
// carry their complete branch, including descendants hidden by view folding.
export function createGraphFragment(doc, selection) {
  const selected = selection?.nodes || [];
  if (!selected.length) return null;
  const included = doc.kind === 'mind' ? outlineSelection(buildOutlineIndex(doc), selected) : descendants(doc, selected);
  const nodes = doc.nodes.filter(node => included.has(node.id)).map(node => {
    const next = clone(node);
    if (!included.has(next.parentId)) delete next.parentId;
    return next;
  });
  if (!nodes.length) return null;
  return validateGraphFragment({ nodes, edges: doc.edges.filter(edge => included.has(edge.source) && included.has(edge.target)) });
}

export function insertGraphFragment(input, value, { offset = { x: 30, y: 30 }, makeId = uid } = {}) {
  const document = validateDiagram(input), fragment = validateGraphFragment(value);
  if (document.nodes.length + fragment.nodes.length > 1000 || document.edges.length + fragment.edges.length > 3000) throw new Error('超出画布容量，请减少复制的图形');
  if (!offset || !Number.isFinite(offset.x) || !Number.isFinite(offset.y)) throw new Error('粘贴位置无效');
  const positions = [...fragment.nodes, ...fragment.edges.flatMap(edge => edge.waypoints || [])];
  // Clamp one common delta, preserving spacing and line geometry at world bounds.
  const dx = Math.max(-LIMIT - Math.min(...positions.map(p => p.x)), Math.min(offset.x, LIMIT - Math.max(...positions.map(p => p.x))));
  const dy = Math.max(-LIMIT - Math.min(...positions.map(p => p.y)), Math.min(offset.y, LIMIT - Math.max(...positions.map(p => p.y))));
  const used = new Set([...document.nodes, ...document.edges, ...fragment.nodes, ...fragment.edges].flatMap(item => [item.id, ...(item.groupId ? [item.groupId] : [])]));
  function nextId() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const id = makeId();
      if (typeof id === 'string' && id.trim() && id.length <= 128 && !/[\u0000-\u001f]/.test(id) && !used.has(id)) { used.add(id); return id; }
    }
    throw new Error('无法创建新的图形编号，请重试');
  }
  const nodeIds = new Map(fragment.nodes.map(node => [node.id, nextId()])), groupIds = new Map();
  for (const node of fragment.nodes) if (node.groupId && !groupIds.has(node.groupId)) groupIds.set(node.groupId, nextId());
  const nodes = fragment.nodes.map(node => {
    const next = { ...node, id: nodeIds.get(node.id), x: node.x + dx, y: node.y + dy };
    if (node.parentId) next.parentId = nodeIds.get(node.parentId);
    if (node.groupId) next.groupId = groupIds.get(node.groupId);
    return next;
  });
  const edges = fragment.edges.map(edge => ({ ...edge, id: nextId(), source: nodeIds.get(edge.source), target: nodeIds.get(edge.target), ...(edge.waypoints ? { waypoints: edge.waypoints.map(point => ({ x: point.x + dx, y: point.y + dy })) } : {}) }));
  const checked = validateDiagram({ ...document, nodes: [...document.nodes, ...nodes], edges: [...document.edges, ...edges] });
  return { document: checked, selection: nodes.map(node => node.id), fragment: { nodes: clone(nodes), edges: clone(edges) } };
}

function browserStorage() { try { return globalThis.localStorage; } catch { return null; } }
function browserClipboard() { try { return globalThis.navigator?.clipboard; } catch { return null; } }

// Native clipboard events avoid permission prompts. The small account-scoped
// local fallback lets context-menu paste work when the Clipboard API is denied.
// Call clear(oldSubject) on logout/account changes. System contents are not
// blindly overwritten; a persisted clear timestamp rejects older app payloads.
export function createGraphClipboard({ getSubject, storage = browserStorage(), clipboard = browserClipboard(), now = Date.now } = {}) {
  let memory = null, epoch = 0;
  const cleared = new Map();
  const subjectNow = () => {
    const subject = getSubject?.();
    return typeof subject === 'string' && subject.trim() && subject.length <= 512 ? subject : '';
  };
  const storageKey = subject => STORAGE_PREFIX + accountKey(subject);
  function clearedAt(subject) {
    let time = cleared.get(subject) || 0;
    try { const value = Number(storage?.getItem(REVOKED_PREFIX + accountKey(subject))); if (Number.isFinite(value)) time = Math.max(time, value); } catch { /* memory-only storage */ }
    return time;
  }
  function decode(text, subject) {
    if (!subject || typeof text !== 'string' || !text.startsWith(GRAPH_CLIPBOARD_PREFIX)) return null;
    sizeChecked(text);
    let envelope;
    try { envelope = JSON.parse(text.slice(GRAPH_CLIPBOARD_PREFIX.length)); } catch { throw badData(); }
    if (!envelope || envelope.format !== 'flowline-graph' || envelope.version !== 1 || typeof envelope.subject !== 'string' || !Number.isFinite(envelope.createdAt) || envelope.createdAt < 0 || envelope.createdAt > now() + 10000) throw badData();
    if (envelope.subject !== subject || envelope.createdAt <= clearedAt(subject)) return null;
    return { fragment: validateGraphFragment(envelope.graph), createdAt: envelope.createdAt };
  }
  function readLocal() {
    const subject = subjectNow();
    if (!subject) return null;
    let raw = null, available = false;
    try { if (storage) { raw = storage.getItem(storageKey(subject)); available = true; } } catch { /* use this session's copy */ }
    const cached = memory?.subject === subject ? decode(memory.text, subject) : null;
    const persisted = raw === null ? null : decode(raw, subject);
    if (persisted && (!cached || !memory.fallback || persisted.createdAt >= cached.createdAt)) return persisted.fragment;
    // A successful remove in another tab must also invalidate this tab's cache.
    return cached && (!available || memory.fallback) ? cached.fragment : null;
  }
  function readEvent(dataTransfer) {
    const subject = subjectNow();
    if (!subject || !dataTransfer?.getData) return null;
    let custom = '', text = '';
    try { custom = dataTransfer.getData(GRAPH_CLIPBOARD_MIME); } catch { /* custom MIME unsupported */ }
    try { text = custom || dataTransfer.getData('text/plain'); } catch { return null; }
    // Plain text/image paste must never silently paste an older graph instead.
    return decode(text, subject)?.fragment || null;
  }
  async function read({ dataTransfer } = {}) {
    if (dataTransfer) return readEvent(dataTransfer);
    const subject = subjectNow(), started = epoch;
    if (!subject) return null;
    if (clipboard?.readText) {
      let text;
      try { text = await clipboard.readText(); } catch {
        return started === epoch && subjectNow() === subject ? readLocal() : null;
      }
      if (started !== epoch || subjectNow() !== subject) return null;
      return decode(text, subject)?.fragment || null;
    }
    return readLocal();
  }
  function write(value, { dataTransfer } = {}) {
    const subject = subjectNow();
    if (!subject) throw new Error('请先登录再复制图形');
    const fragment = validateGraphFragment(value);
    let previous = 0;
    try { previous = decode(storage?.getItem(storageKey(subject)), subject)?.createdAt || 0; } catch { /* replace an invalid old entry */ }
    if (memory?.subject === subject) previous = Math.max(previous, decode(memory.text, subject)?.createdAt || 0);
    const createdAt = Math.max(now(), clearedAt(subject) + 1, previous + 1);
    const text = sizeChecked(GRAPH_CLIPBOARD_PREFIX + JSON.stringify({ format: 'flowline-graph', version: 1, subject, createdAt, graph: fragment }));
    let stored = false;
    try { if (storage) { storage.setItem(storageKey(subject), text); stored = true; } } catch { /* same-page fallback remains usable */ }
    memory = { subject, text, fallback: !stored };
    let native = false;
    if (dataTransfer?.setData) {
      try { dataTransfer.setData(GRAPH_CLIPBOARD_MIME, text); native = true; } catch { /* text fallback */ }
      try { dataTransfer.setData('text/plain', text); native = true; } catch { /* local fallback */ }
    }
    let systemWrite = Promise.resolve(native);
    if (!dataTransfer && clipboard?.writeText) {
      try { systemWrite = Promise.resolve(clipboard.writeText(text)).then(() => true, () => false); } catch { systemWrite = Promise.resolve(false); }
    }
    return { fragment, stored, systemWrite };
  }
  function clear(subject = subjectNow()) {
    epoch++;
    if (!subject || typeof subject !== 'string') { memory = null; return; }
    let copiedAt = 0;
    if (memory?.subject === subject) {
      try { copiedAt = JSON.parse(memory.text.slice(GRAPH_CLIPBOARD_PREFIX.length)).createdAt || 0; } catch { /* already invalid */ }
      memory = null;
    }
    // Another tab may have copied again within the same clock millisecond.
    // Include that entry's logical timestamp before removing it.
    try {
      const current = storage?.getItem(storageKey(subject));
      if (current?.startsWith(GRAPH_CLIPBOARD_PREFIX) && current.length <= MAX_CLIPBOARD_BYTES) {
        const value = JSON.parse(current.slice(GRAPH_CLIPBOARD_PREFIX.length)).createdAt;
        if (Number.isFinite(value) && value <= now() + 10000) copiedAt = Math.max(copiedAt, value);
      }
    } catch { /* malformed entries are removed below */ }
    const time = Math.max(now(), copiedAt, clearedAt(subject));
    cleared.set(subject, time);
    try { storage?.removeItem(storageKey(subject)); } catch { /* rejected by local cleared timestamp */ }
    try { storage?.setItem(REVOKED_PREFIX + accountKey(subject), String(time)); } catch { /* session-local revocation */ }
  }
  return { write, read, readEvent, readLocal, clear };
}
