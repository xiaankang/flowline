import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiagram, createNode, createEdge, clone } from '../dist/model.js';
import { createGraphFragment, insertGraphFragment, validateGraphFragment, createGraphClipboard, GRAPH_CLIPBOARD_MIME, GRAPH_CLIPBOARD_PREFIX, MAX_CLIPBOARD_BYTES } from '../dist/graph-clipboard.js';

const fragment = () => ({ nodes: [createNode('rect', 100, 80, { id: 'a', label: '原图形' }), createNode('diamond', 400, 180, { id: 'b' })], edges: [createEdge('a', 'b', { id: 'ab', waypoints: [{ x: 250, y: 80 }], labelOffsetX: 12 })] });
const graph = () => ({ ...createDiagram('blank'), ...fragment() });
const storage = () => { const values = new Map(); return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) }; };
const transfer = () => { const values = new Map(); return { values, setData: (type, value) => values.set(type, value), getData: type => values.get(type) || '' }; };
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const sequentialIds = () => { let n = 0; return () => `new-${++n}`; };

test('copy includes selected containers, descendants and internal lines without foreign parents or endpoints', () => {
  const doc = graph(), container = createNode('container', 50, 20, { id: 'box', w: 600, h: 400 });
  doc.nodes.unshift(container); doc.nodes[1].parentId = 'box'; doc.nodes[2].parentId = 'box';
  const foreign = createNode('rect', 800, 20, { id: 'outside' }); doc.nodes.push(foreign);
  doc.edges.push(createEdge('b', 'outside', { id: 'foreign-edge' }));
  const before = clone(doc), selected = createGraphFragment(doc, { nodes: ['box'], edges: ['foreign-edge'] });
  assert.deepEqual(selected.nodes.map(n => n.id), ['box', 'a', 'b']);
  assert.equal(selected.edges.length, 1); assert.equal(selected.nodes[1].parentId, 'box');
  const member = createGraphFragment(doc, { nodes: ['a'], edges: ['foreign-edge'] });
  assert.equal(member.nodes.length, 1); assert.equal(member.nodes[0].parentId, undefined); assert.equal(member.edges.length, 0);
  assert.deepEqual(doc, before);
});

test('edge-only and empty selections do not implicitly copy unselected nodes', () => {
  const doc = graph();
  assert.equal(createGraphFragment(doc, { nodes: [], edges: ['ab'] }), null);
  assert.equal(createGraphFragment(doc, { nodes: ['missing'], edges: [] }), null);
  const partial = createGraphFragment(doc, { nodes: ['a'], edges: ['ab'] });
  assert.equal(partial.nodes.length, 1); assert.equal(partial.edges.length, 0);
});

test('paste remaps nodes, internal lines, containers and logical groups independently', () => {
  const source = graph(); source.nodes[0].groupId = source.nodes[1].groupId = 'source-group';
  source.nodes[0].locked = true;
  source.nodes.unshift(createNode('container', 50, 0, { id: 'container', w: 600, h: 400 }));
  source.nodes[1].parentId = source.nodes[2].parentId = 'container';
  const value = createGraphFragment(source, { nodes: ['container'] });
  const target = graph(), before = clone(target), result = insertGraphFragment(target, value, { makeId: sequentialIds() });
  const added = result.document.nodes.slice(target.nodes.length);
  assert.equal(added.length, 3); assert.equal(new Set(added.map(n => n.id)).size, 3);
  assert.notEqual(added[1].groupId, 'source-group'); assert.ok(added[1].groupId); assert.equal(added[1].groupId, added[2].groupId);
  assert.equal(added[1].parentId, added[0].id); assert.equal(added[2].parentId, added[0].id);
  assert.equal(added[1].locked, true); assert.equal(added[1].x, 130);
  const edge = result.document.edges.at(-1);
  assert.equal(edge.source, added[1].id); assert.equal(edge.target, added[2].id); assert.notEqual(edge.id, 'ab');
  assert.deepEqual(edge.waypoints, [{ x: 280, y: 110 }]); assert.equal(edge.labelOffsetX, 12);
  assert.deepEqual(result.selection, added.map(n => n.id)); assert.deepEqual(result.fragment.nodes, added);
  assert.deepEqual(target, before); assert.equal(source.nodes[1].x, 100);
});

test('copying one group member keeps its properties but removes incomplete logical grouping', () => {
  const doc = graph(); doc.nodes[0].groupId = doc.nodes[1].groupId = 'group';
  const value = createGraphFragment(doc, { nodes: ['a'] });
  assert.equal(value.nodes.length, 1); assert.equal(value.nodes[0].groupId, undefined);
});

test('pasted graphs contain only canonical fields and do not interpret markup labels', () => {
  const value = fragment();
  value.nodes[0].label = '<img src=x onerror=alert(1)>'; value.nodes[0].dangerous = { admin: true };
  value.nodes[0].url = 'javascript:alert(1)'; value.edges[0].privateToken = 'not copied';
  const result = validateGraphFragment(value);
  assert.equal(result.nodes[0].label, '<img src=x onerror=alert(1)>');
  assert.equal(result.nodes[0].dangerous, undefined); assert.equal(result.nodes[0].url, undefined); assert.equal(result.edges[0].privateToken, undefined);
  assert.equal({}.admin, undefined);
});

test('invalid identifiers, foreign endpoints, missing containers and invalid geometry are rejected', () => {
  for (const mutate of [
    value => value.nodes[1].id = 'a',
    value => value.edges[0].id = 'a',
    value => value.edges[0].target = 'foreign',
    value => value.nodes[0].parentId = 'foreign',
    value => value.nodes[0].x = Infinity,
    value => value.nodes[0].w = -1,
    value => value.edges[0].waypoints[0].y = 100001,
  ]) { const value = fragment(); mutate(value); assert.throws(() => validateGraphFragment(value)); }
  assert.throws(() => validateGraphFragment({ nodes: [], edges: [] }));
});

test('paste validates capacity before changing the target', () => {
  const target = createDiagram('blank'); target.nodes = Array.from({ length: 999 }, (_, i) => createNode('rect', i, 0, { id: `target-${i}` }));
  const before = clone(target); assert.throws(() => insertGraphFragment(target, fragment()), /容量/); assert.deepEqual(target, before);
  assert.throws(() => insertGraphFragment(createDiagram('blank'), fragment(), { offset: { x: NaN, y: 0 } }), /位置/);
});

test('paste clamps one shared offset so nodes and manual line bends retain their spacing at bounds', () => {
  const value = fragment(); value.nodes[0].x = 99980; value.nodes[1].x = 99999; value.edges[0].waypoints[0].x = 99995;
  const result = insertGraphFragment(createDiagram('blank'), value);
  assert.equal(result.fragment.nodes[0].x, 99981); assert.equal(result.fragment.nodes[1].x, 100000);
  assert.equal(result.fragment.edges[0].waypoints[0].x, 99996);
});

test('paste does not accept colliding generated identifiers', () => {
  const target = graph(); let count = 0;
  const result = insertGraphFragment(target, fragment(), { makeId: () => ++count === 1 ? 'a' : `new-${count}` });
  assert.equal(result.document.nodes[2].id, 'new-2');
  assert.throws(() => insertGraphFragment(target, fragment(), { makeId: () => 'a' }), /编号/);
});

test('same-account tabs can copy and paste through storage without a Clipboard API', () => {
  const disk = storage(), a = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null }), b = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null });
  const result = a.write(fragment()); assert.equal(result.stored, true);
  const next = b.readLocal(); assert.equal(next.nodes[0].label, '原图形'); next.nodes[0].label = 'mutated returned value';
  assert.equal(a.readLocal().nodes[0].label, '原图形');
});

test('another account cannot read either local fallback or a copied system payload', async () => {
  const disk = storage(), data = transfer(), a = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null });
  a.write(fragment(), { dataTransfer: data });
  const b = createGraphClipboard({ getSubject: () => 'bob', storage: disk, clipboard: { readText: async () => data.getData('text/plain') } });
  assert.equal(b.readLocal(), null); assert.equal(b.readEvent(data), null); assert.equal(await b.read(), null);
  const anon = createGraphClipboard({ getSubject: () => null, storage: disk, clipboard: null });
  assert.equal(anon.readLocal(), null); assert.throws(() => anon.write(fragment()), /登录/);
});

test('native copy writes both custom and portable plain data; native paste remains synchronous', () => {
  const disk = storage(), data = transfer(), a = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null });
  a.write(fragment(), { dataTransfer: data });
  assert.equal(data.getData(GRAPH_CLIPBOARD_MIME), data.getData('text/plain'));
  assert.ok(data.getData('text/plain').startsWith(GRAPH_CLIPBOARD_PREFIX));
  const value = a.readEvent(data); assert.equal(value.nodes.length, 2); assert.equal(typeof value.then, 'undefined');
  data.values.delete(GRAPH_CLIPBOARD_MIME); assert.equal(a.readEvent(data).edges.length, 1);
});

test('unrelated text or image data does not paste stale graphs from fallback storage', async () => {
  const data = transfer(), clipboard = createGraphClipboard({ getSubject: () => 'alice', storage: storage(), clipboard: { readText: async () => 'ordinary text' } });
  clipboard.write(fragment()); data.setData('text/plain', 'ordinary text');
  assert.equal(clipboard.readEvent(data), null); assert.equal(await clipboard.read(), null);
  assert.equal(clipboard.readEvent(transfer()), null); assert.equal(clipboard.readLocal().nodes.length, 2);
});

test('malformed marked data and oversized clipboard content are rejected before graph insertion', () => {
  const a = createGraphClipboard({ getSubject: () => 'alice', storage: storage(), clipboard: null }), data = transfer();
  data.setData('text/plain', GRAPH_CLIPBOARD_PREFIX + '{'); assert.throws(() => a.readEvent(data), /数据无效/);
  data.setData('text/plain', GRAPH_CLIPBOARD_PREFIX + 'x'.repeat(MAX_CLIPBOARD_BYTES)); assert.throws(() => a.readEvent(data), /过大/);
  a.write(fragment(), { dataTransfer: data });
  const raw = JSON.parse(data.getData('text/plain').slice(GRAPH_CLIPBOARD_PREFIX.length)); raw.graph.nodes[1].id = 'a';
  data.setData(GRAPH_CLIPBOARD_MIME, GRAPH_CLIPBOARD_PREFIX + JSON.stringify(raw)); assert.throws(() => a.readEvent(data), /重复/);
});

test('denied Clipboard API permissions fall back to the current account only', async () => {
  const denied = { writeText: async () => { throw new Error('denied'); }, readText: async () => { throw new Error('denied'); } };
  let subject = 'alice'; const a = createGraphClipboard({ getSubject: () => subject, storage: storage(), clipboard: denied });
  assert.equal(await a.write(fragment()).systemWrite, false); assert.equal((await a.read()).nodes.length, 2);
  subject = 'bob'; assert.equal(await a.read(), null);
});

test('disabled local storage still permits same-page copy without unhandled clipboard rejection', async () => {
  const unavailable = { getItem() { throw new Error('disabled'); }, setItem() { throw new Error('disabled'); }, removeItem() { throw new Error('disabled'); } };
  const a = createGraphClipboard({ getSubject: () => 'alice', storage: unavailable, clipboard: { writeText() { throw new Error('disabled'); } } });
  const written = a.write(fragment()); assert.equal(written.stored, false); assert.equal(await written.systemWrite, false);
  assert.equal(a.readLocal().nodes.length, 2); a.clear(); assert.equal(a.readLocal(), null);
});

test('a quota failure does not make a same-millisecond copy paste an older stored graph', () => {
  const disk = storage(); let full = false;
  const limited = { ...disk, setItem(key, value) { if (full) throw new Error('quota'); disk.setItem(key, value); } };
  const a = createGraphClipboard({ getSubject: () => 'alice', storage: limited, clipboard: null, now: () => 1000 });
  a.write(fragment()); full = true;
  const next = fragment(); next.nodes[0].label = '最新复制的内容';
  assert.equal(a.write(next).stored, false); assert.equal(a.readLocal().nodes[0].label, '最新复制的内容');
});

test('logout revokes old system payload and other tabs cached copies, including after relogin', async () => {
  const disk = storage(), data = transfer(), clock = () => 1000;
  const a = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null, now: clock });
  const b = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: { readText: async () => data.getData('text/plain') }, now: clock });
  a.write(fragment(), { dataTransfer: data }); b.write(fragment(), { dataTransfer: transfer() });
  a.clear(); assert.equal(a.readLocal(), null); assert.equal(b.readLocal(), null); assert.equal(await b.read(), null);
  const fresh = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null, now: clock });
  assert.equal(fresh.readEvent(data), null);
});

test('copy immediately after clear works, and clearing from another tab revokes that new copy', () => {
  const disk = storage(), data = transfer(), options = { getSubject: () => 'alice', storage: disk, clipboard: null, now: () => 1000 };
  const a = createGraphClipboard(options), b = createGraphClipboard(options);
  a.clear(); a.write(fragment(), { dataTransfer: data }); assert.equal(a.readEvent(data).nodes.length, 2);
  b.clear(); assert.equal(a.readEvent(data), null); assert.equal(a.readLocal(), null);
});

test('account change during asynchronous system read discards the previous account result', async () => {
  const wait = deferred(), data = transfer(); let subject = 'alice';
  const a = createGraphClipboard({ getSubject: () => subject, storage: storage(), clipboard: { readText: () => wait.promise } });
  a.write(fragment(), { dataTransfer: data }); const pending = a.read(); subject = 'bob'; wait.resolve(data.getData('text/plain'));
  assert.equal(await pending, null);
});

test('logout and same-account relogin during asynchronous read also discards the result', async () => {
  const wait = deferred(), data = transfer();
  const a = createGraphClipboard({ getSubject: () => 'alice', storage: storage(), clipboard: { readText: () => wait.promise } });
  a.write(fragment(), { dataTransfer: data }); const pending = a.read(); a.clear(); a.write(fragment()); wait.resolve(data.getData('text/plain'));
  assert.equal(await pending, null);
});

test('removing a shared fallback entry does not resurrect another tab memory cache', () => {
  const disk = storage(), a = createGraphClipboard({ getSubject: () => 'alice', storage: disk, clipboard: null });
  a.write(fragment()); const key = [...disk.values.keys()].find(key => key.startsWith('flowline.graph-clipboard.v1.'));
  disk.removeItem(key); assert.equal(a.readLocal(), null);
});
