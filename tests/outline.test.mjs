import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiagram, createNode, createEdge, validateDiagram, clone } from '../dist/model.js';
import { buildOutlineIndex, applyOutlineOperation, createOutlineSession, outlineSubtree, layoutOutline, reflowMindTree } from '../dist/outline-model.js';
import { outlineKeyboardAction } from '../dist/outline-ui.js';

const node = (id, label = id) => createNode('round', 10, 20, { id, label, fill: '#eeffee', fontSize: 18, bold: true });
const edge = (source, target, props = {}) => createEdge(source, target, { id: `${source}-${target}`, route: 'curve', sourceSide: 'right', targetSide: 'left', ...props });
const fixture = () => validateDiagram({ version: 1, id: 'outline-fixture', name: '章节大纲', kind: 'mind', updatedAt: '2026-12-08T00:00:00Z', nodes: [node('root'), node('a'), node('b'), node('a1'), node('other')], edges: [edge('root', 'a'), edge('root', 'b'), edge('a', 'a1', { color: '#aabbcc', label: '保留关系文字', style: 'dashed' })] });
const op = (document, type, id, rest = {}) => applyOutlineOperation(document, { type, id, ...rest });

test('outline keyboard distinguishes saving text, creating siblings, line breaks and IME composition', () => {
  assert.equal(outlineKeyboardAction({ key: 'Enter', ctrlKey: true }), 'save-text');
  assert.equal(outlineKeyboardAction({ key: 'Enter', metaKey: true }), 'save-text');
  assert.equal(outlineKeyboardAction({ key: 'Enter' }), 'add-sibling');
  assert.equal(outlineKeyboardAction({ key: 'Enter', shiftKey: true }), null);
  assert.equal(outlineKeyboardAction({ key: 'Enter', isComposing: true }), null);
  assert.equal(outlineKeyboardAction({ key: 'Enter', keyCode: 229 }), null);
  assert.equal(outlineKeyboardAction({ key: 'Tab' }), 'indent');
  assert.equal(outlineKeyboardAction({ key: 'Tab', shiftKey: true }), 'outdent');
  assert.equal(outlineKeyboardAction({ key: 'Tab', ctrlKey: true }), null);
  assert.equal(outlineKeyboardAction({ key: 'ArrowUp', altKey: true }), 'move-up');
});

test('outline reflects canvas labels and relation order without mutating the diagram', () => {
  const document = fixture(), before = clone(document);
  const tree = buildOutlineIndex(document);
  assert.equal(tree.valid, true);
  assert.deepEqual(tree.roots, ['root', 'other']);
  assert.deepEqual(tree.rows.map(row => [row.id, row.depth]), [['root', 0], ['a', 1], ['a1', 2], ['b', 1], ['other', 0]]);
  assert.deepEqual(document, before);
  document.nodes.find(item => item.id === 'a1').label = '画布改字';
  assert.equal(buildOutlineIndex(document).rows.find(row => row.id === 'a1').node.label, '画布改字');
});

test('renaming retains IDs, styles, multiline content, coordinates and all edges', () => {
  const document = fixture(), before = clone(document), label = '第一卷\n新的开始';
  const result = op(document, 'rename', 'a', { label });
  assert.equal(result.focusId, 'a');
  const expected = clone(before); expected.nodes[1].label = label;
  assert.deepEqual(result.document, expected);
  assert.deepEqual(document, before);
  assert.throws(() => op(document, 'rename', 'a', { label: 'x'.repeat(4001) }), /4000/);
  assert.throws(() => op(document, 'rename', 'removed', { label: 'text' }), /不存在/);
});

test('add child and sibling preserve original IDs and place siblings next to the selected topic', () => {
  const document = fixture(), child = op(document, 'add-child', 'a');
  let tree = buildOutlineIndex(child.document);
  assert.deepEqual(tree.children.get('a'), ['a1', child.focusId]);
  assert.deepEqual(child.document.nodes.filter(item => document.nodes.some(old => old.id === item.id)).map(item => item.id), document.nodes.map(item => item.id));
  assert.equal(child.document.nodes.find(item => item.id === child.focusId).fill, '#eeffee');
  const sibling = op(document, 'add-sibling', 'a'); tree = buildOutlineIndex(sibling.document);
  assert.deepEqual(tree.children.get('root'), ['a', sibling.focusId, 'b']);
  const rootSibling = op(document, 'add-sibling', 'root');
  assert.deepEqual(buildOutlineIndex(rootSibling.document).roots, ['root', rootSibling.focusId, 'other']);
  assert.equal(document.nodes.length, 5);
});

test('indent moves the complete branch under its previous sibling and retains edge metadata', () => {
  const document = fixture(), moved = op(document, 'indent', 'b'), tree = buildOutlineIndex(moved.document);
  assert.equal(tree.parents.get('b'), 'a');
  assert.deepEqual(tree.children.get('a'), ['a1', 'b']);
  assert.equal(tree.incoming.get('b').id, 'root-b');
  assert.throws(() => op(document, 'indent', 'a'), /第一个/);
  const rootIndented = op(document, 'indent', 'other');
  assert.equal(buildOutlineIndex(rootIndented.document).parents.get('other'), 'root');
});

test('outdent preserves branch edges and inserts the topic directly after its former parent', () => {
  const document = fixture(), moved = op(document, 'outdent', 'a1'), tree = buildOutlineIndex(moved.document);
  assert.deepEqual(tree.children.get('root'), ['a', 'a1', 'b']);
  assert.equal(tree.incoming.get('a1').id, 'a-a1');
  assert.equal(tree.incoming.get('a1').label, '保留关系文字');
  assert.equal(tree.incoming.get('a1').color, '#aabbcc');
  assert.equal(tree.incoming.get('a1').style, 'dashed');
  const toRoot = op(document, 'outdent', 'a');
  assert.deepEqual(buildOutlineIndex(toRoot.document).roots, ['root', 'a', 'other']);
  assert.deepEqual([...outlineSubtree(buildOutlineIndex(toRoot.document), 'a')], ['a', 'a1']);
  assert.throws(() => op(document, 'outdent', 'root'), /最外层/);
});

test('sibling reordering persists through the portable format and keeps the complete branch together', () => {
  const moved = op(fixture(), 'move-down', 'a').document;
  const roundtrip = validateDiagram(JSON.parse(JSON.stringify(moved)));
  assert.deepEqual(buildOutlineIndex(roundtrip).rows.map(row => row.id), ['root', 'b', 'a', 'a1', 'other']);
  assert.ok(roundtrip.nodes.find(item => item.id === 'b').y < roundtrip.nodes.find(item => item.id === 'a').y);
  const movedBack = op(roundtrip, 'move-up', 'a').document;
  assert.deepEqual(buildOutlineIndex(movedBack).children.get('root'), ['a', 'b']);
  assert.deepEqual(buildOutlineIndex(op(fixture(), 'move-up', 'other').document).roots, ['other', 'root']);
  assert.throws(() => op(fixture(), 'move-up', 'a'), /第一个/);
  assert.throws(() => op(fixture(), 'move-down', 'b'), /最后一个/);
});

test('delete removes exactly a subtree; the returned snapshot is one undoable transaction', () => {
  const document = fixture(), baseline = clone(document);
  const removed = op(document, 'delete', 'a');
  assert.deepEqual(removed.document.nodes.map(item => item.id), ['root', 'b', 'other']);
  assert.deepEqual(removed.document.edges.map(item => item.id), ['root-b']);
  assert.equal(removed.focusId, 'root');
  assert.deepEqual(document, baseline);
  assert.deepEqual(validateDiagram(baseline), fixture());
  const empty = op({ ...document, nodes: [node('last')], edges: [] }, 'delete', 'last').document;
  assert.deepEqual(empty.nodes, []);
  const restarted = op(empty, 'add-root');
  assert.equal(restarted.document.nodes.length, 1);
  assert.deepEqual(buildOutlineIndex(restarted.document).roots, [restarted.focusId]);
});

test('cyclic and multi-parent canvas graphs keep every link and allow text edits without hierarchy rewriting', () => {
  for (const extra of [edge('a1', 'root'), edge('b', 'a1'), edge('root', 'root')]) {
    const document = fixture(); document.edges.push(extra);
    const before = clone(document), tree = buildOutlineIndex(document);
    assert.equal(tree.valid, false);
    assert.equal(new Set(tree.rows.map(row => row.id)).size, document.nodes.length);
    assert.throws(() => op(document, 'delete', 'a'), /现有内容已保留/);
    assert.throws(() => op(document, 'indent', 'b'), /现有内容已保留/);
    const renamed = op(document, 'rename', 'a', { label: '仍可改字' });
    assert.deepEqual(renamed.document.edges, before.edges);
    assert.deepEqual(document, before);
  }
});

test('1000-level and 1000-topic outlines avoid recursion failure and enforce capacity atomically', () => {
  const document = fixture(); document.nodes = Array.from({ length: 1000 }, (_, i) => node(`n${i}`));
  document.edges = document.nodes.slice(1).map((item, i) => edge(`n${i}`, item.id));
  const tree = buildOutlineIndex(document);
  assert.equal(tree.valid, true); assert.equal(tree.rows.at(-1).depth, 999);
  assert.equal(outlineSubtree(tree, 'n0').size, 1000);
  assert.doesNotThrow(() => validateDiagram(layoutOutline(clone(document))));
  assert.throws(() => op(document, 'add-child', 'n999'), /1000/);
  assert.equal(document.nodes.length, 1000);
  const broad = clone(document); broad.edges = broad.nodes.slice(1).map(item => edge('n0', item.id));
  assert.doesNotThrow(() => validateDiagram(layoutOutline(broad)));
  assert.equal(new Set(broad.nodes.slice(1).map(item => item.y)).size, 999);
});

test('layout reserves room for tall parent topics instead of overlapping adjacent branches', () => {
  const document = fixture(); document.nodes.find(item => item.id === 'a').h = 3000;
  layoutOutline(document);
  const a = document.nodes.find(item => item.id === 'a'), b = document.nodes.find(item => item.id === 'b');
  assert.ok(a.y + a.h < b.y);
  const allFirstRoot = [...outlineSubtree(buildOutlineIndex(document), 'root')].map(id => document.nodes.find(item => item.id === id));
  const nextRoot = document.nodes.find(item => item.id === 'other');
  assert.ok(Math.max(...allFirstRoot.map(item => item.y + item.h)) < nextRoot.y);
});

test('uneven branches center each parent on its immediate children and reserve full subtree extents', () => {
  const doc = fixture();
  const center = n => n.y + n.h / 2;
  Object.assign(doc.nodes.find(n => n.id === 'other'), { x: -600, locked: true });
  for (const [parent, id, w, h] of [
    ['a', 'a2', 380, 110], ['a', 'a3', 110, 50], ['b', 'b1', 220, 140], ['b', 'b2', 140, 40],
    ['a3', 'p', 180, 200], ['a3', 'q', 200, 90], ['b1', 'r', 170, 65], ['b1', 's', 200, 165],
  ]) {
    doc.nodes.push({ ...node(id), w, h }); doc.edges.push(edge(parent, id));
  }
  const before = clone(doc);
  assert.equal(reflowMindTree(doc, 'q'), true);
  assert.deepEqual(doc.nodes[0], before.nodes[0]);
  assert.deepEqual(doc.nodes.find(n => n.id === 'other'), before.nodes.find(n => n.id === 'other'));
  assert.deepEqual(doc.edges, before.edges);
  const saved = validateDiagram(JSON.parse(JSON.stringify(doc)));
  assert.equal(reflowMindTree(saved, 'b'), true);
  assert.deepEqual(saved, doc);
  for (const arranged of [saved, layoutOutline(clone(before))]) {
    const tree = buildOutlineIndex(arranged);
    for (const [id, ids] of tree.children) {
      if (!ids.length) continue;
      const parent = tree.byId.get(id), children = ids.map(child => tree.byId.get(child));
      assert.equal(center(parent), (center(children[0]) + center(children.at(-1))) / 2);
      let previous = -Infinity;
      for (const child of children) {
        assert.ok(child.x > parent.x + parent.w);
        const branch = [...outlineSubtree(tree, child.id)].map(key => tree.byId.get(key));
        assert.ok(Math.min(...branch.map(n => n.y)) > previous);
        previous = Math.max(...branch.map(n => n.y + n.h));
      }
    }
  }
});

test('adding siblings and children to a left template branch keeps both sides centered and reversible', () => {
  const doc = createDiagram('mind'), root = doc.nodes[0];
  const left = doc.edges.find(e => e.source === root.id && e.sourceSide === 'left').target;
  assert.equal(reflowMindTree(doc, left), true);
  const sibling = op(doc, 'add-sibling', left);
  const child = op(sibling.document, 'add-child', sibling.focusId);
  const tree = buildOutlineIndex(child.document);
  assert.deepEqual(tree.byId.get(root.id), root);
  assert.equal(tree.incoming.get(sibling.focusId).sourceSide, 'left');
  assert.equal(tree.incoming.get(child.focusId).sourceSide, 'left');
  for (const side of ['left', 'right']) {
    const branches = tree.children.get(root.id).filter(id => tree.incoming.get(id).sourceSide === side).map(id => tree.byId.get(id));
    const center = n => n.y + n.h / 2;
    assert.equal(center(root), (center(branches[0]) + center(branches.at(-1))) / 2);
    for (const branch of branches) for (const id of outlineSubtree(tree, branch.id)) {
      const n = tree.byId.get(id), parent = tree.byId.get(tree.parents.get(id));
      assert.ok(side === 'left' ? n.x + n.w < parent.x : n.x > parent.x + parent.w);
    }
  }
  assert.deepEqual(op(child.document, 'delete', sibling.focusId).document, doc);
});

test('automatic layout declines protected, non-tree, obstructed and out-of-bounds moves atomically', () => {
  for (const change of [
    d => { d.nodes[3].locked = true; }, d => { d.nodes[3].groupId = 'g'; },
    d => { d.nodes[3].shape = 'container'; }, d => { d.edges[2].waypoints = [{ x: 9, y: 10 }]; },
    d => { d.edges[0].sourceSide = 'bottom'; d.edges[0].targetSide = 'top'; },
    d => { d.kind = 'flow'; }, d => d.edges.push(edge('a1', 'root')), d => d.edges.push(edge('b', 'a1')),
    d => { d.nodes[4].x = 280; }, d => { d.nodes[0].x = 99700; },
  ]) {
    const doc = fixture(); change(doc);
    const before = clone(doc);
    assert.equal(reflowMindTree(doc, 'a'), false);
    assert.deepEqual(doc, before);
  }
  assert.equal(reflowMindTree(fixture(), 'unknown'), false);
});

test('adding next to locked or vertical branches preserves existing geometry and connections', () => {
  for (const protect of [
    d => { d.nodes[3].locked = true; },
    d => { d.edges[0].sourceSide = 'bottom'; d.edges[0].targetSide = 'top'; },
  ]) {
    const doc = fixture();
    layoutOutline(doc);
    protect(doc);
    const { document: next, focusId } = op(doc, 'add-child', 'a');
    assert.deepEqual(next.nodes.filter(n => n.id !== focusId), doc.nodes);
    assert.deepEqual(next.edges.filter(e => e.target !== focusId), doc.edges);
    const added = next.nodes.find(n => n.id === focusId);
    assert.ok(doc.nodes.every(n => n.x + n.w <= added.x || n.x >= added.x + added.w
      || n.y + n.h <= added.y || n.y >= added.y + added.h));
  }
});

test('outline sessions reject read-only and duplicate operations and submit one complete base-bound edit', async () => {
  let document = fixture(), editable = false, release;
  const writes = [], session = createOutlineSession({ getDocument: () => document, canEdit: () => editable, apply: async (next, base) => { writes.push({ next, base }); await new Promise(resolve => { release = resolve; }); document = next; return true; } });
  await assert.rejects(session.perform({ type: 'rename', id: 'a', label: '不允许' }), /只读/);
  assert.equal(writes.length, 0); editable = true;
  const task = session.perform({ type: 'outdent', id: 'a1' });
  assert.equal(session.busy, true);
  let idle = false; const whenIdle = session.whenIdle().then(() => { idle = true; });
  await Promise.resolve(); assert.equal(idle, false);
  await assert.rejects(session.perform({ type: 'delete', id: 'a' }), /上一项/);
  assert.deepEqual(writes[0].base, fixture());
  release(); const result = await task;
  await whenIdle; assert.equal(idle, true);
  assert.equal(result.changed, true); assert.equal(session.busy, false); assert.equal(writes.length, 1);
  // The integration's ordinary undo stack can restore the entire action in one step.
  document = writes[0].base; assert.deepEqual(document, fixture());
});

test('outline session preserves rejection, discards obsolete session completions and skips no-op renames', async () => {
  let document = fixture(), applied = 0, release;
  let session = createOutlineSession({ getDocument: () => document, canEdit: () => true, apply: async () => { applied++; return false; } });
  const unchanged = await session.perform({ type: 'rename', id: 'a', label: 'a' });
  assert.equal(unchanged.changed, false); assert.equal(applied, 0);
  await assert.rejects(session.perform({ type: 'rename', id: 'a', label: 'different' }), /未应用/);
  assert.equal(session.busy, false); assert.deepEqual(document, fixture());
  session = createOutlineSession({ getDocument: () => document, canEdit: () => true, apply: () => new Promise(resolve => { release = resolve; }) });
  const task = session.perform({ type: 'add-child', id: 'a' });
  session.reset(); document = { ...fixture(), id: 'another-account-document' };
  release(true); assert.deepEqual(await task, { changed: false, stale: true });
  assert.equal(session.busy, false); assert.equal(document.id, 'another-account-document');
});
