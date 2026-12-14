import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileReviewDiagram } from '../dist/ai-review.js';
import { diagramToGraph } from '../dist/ai-graph.js';
import { createDiagram, createNode, createEdge, validateDiagram, clone } from '../dist/model.js';

function sourceDiagram(kind = 'flow') {
  const doc = createDiagram('blank'); doc.kind = kind; doc.name = '我的原图'; doc.updatedAt = '2026-01-01T00:00:00.000Z';
  doc.nodes = [
    createNode('round', -450, -180, { label: '提交材料', w: 260, h: 88, fill: '#112233', stroke: '#445566', textColor: '#ffffff', fontSize: 21, bold: true }),
    createNode('database', -450, 30, { label: '保存记录', w: 310, h: 130, fill: '#abcdef', stroke: '#224466', fontSize: 19 }),
    createNode('ellipse', -450, 290, { label: '确认完成', w: 245, h: 95, fill: '#ddeeff', stroke: '#667788' }),
  ];
  doc.edges = [
    createEdge(doc.nodes[0].id, doc.nodes[1].id, { label: '已填写', color: '#123456', style: 'dashed', route: 'curve', sourceSide: 'left', targetSide: 'right' }),
    createEdge(doc.nodes[1].id, doc.nodes[2].id, { label: '已保存', color: '#654321' }),
  ];
  return doc;
}
function assertNoNewOverlaps(diagram, added) {
  for (const node of added) for (const other of diagram.nodes) {
    if (other.id === node.id) continue;
    const overlap = node.x < other.x + other.w && node.x + node.w > other.x && node.y < other.y + other.h && node.y + node.h > other.y;
    assert.equal(overlap, false, `${node.label} / ${other.label}`);
  }
}

test('unchanged semantics preserve custom shapes, styles, order, file identity and timestamp', () => {
  const source = sourceDiagram(), spec = diagramToGraph(source);
  spec.nodes.reverse(); spec.edges.reverse(); spec.title = '模型建议的新标题';
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(diagram, source);
  assert.equal(diff.hasChanges, false);
  assert.deepEqual(diff.counts, { addedNodes: 0, removedNodes: 0, changedNodes: 0, addedEdges: 0, removedEdges: 0, changedEdges: 0 });
});

test('text and semantic shape edits retain every original visual property and report full text', () => {
  const source = sourceDiagram(), before = clone(source), spec = diagramToGraph(source);
  const changed = source.nodes[1];
  spec.nodes[1].label = '请核对填写材料是否完整，再进入下一步骤。'.repeat(12);
  spec.nodes[1].type = 'decision';
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(source, before);
  assert.deepEqual(diagram.nodes[1], { ...changed, label: spec.nodes[1].label, shape: 'diamond' });
  assert.deepEqual(diff.nodes.changed[0], { id: changed.id, before: changed, after: diagram.nodes[1], fields: ['label', 'shape'] });
  assert.equal(diff.counts.changedNodes, 1); assert.equal(diff.counts.changedEdges, 0);
  assert.ok(diagram.updatedAt > source.updatedAt);
  // Long-label visual space was explicitly chosen by the user and is retained.
  assert.equal(diagram.nodes[1].w, 310); assert.equal(diagram.nodes[1].h, 130);
});

test('unmodified compact context does not truncate the original long node or edge labels', () => {
  const source = sourceDiagram(); source.nodes[1].label = '原始完整说明'.repeat(90); source.nodes[1].h = 980;
  source.edges[0].label = '条件说明'.repeat(30);
  const spec = diagramToGraph(source);
  assert.equal(spec.nodes[1].label.length, 300); assert.equal(spec.edges[0].label.length, 80);
  const unchanged = reconcileReviewDiagram(source, spec);
  assert.deepEqual(unchanged.diagram, source); assert.equal(unchanged.diff.hasChanges, false);
  spec.nodes[1].label = '新的简短说明'; spec.edges[0].label = '新的条件';
  const changed = reconcileReviewDiagram(source, spec);
  assert.equal(changed.diagram.nodes[1].label, '新的简短说明');
  assert.equal(changed.diagram.nodes[1].h, 980);
  assert.equal(changed.diff.edges.changed[0].before.label, source.edges[0].label);
});

test('unknown node IDs become additions with fresh IDs and missing original nodes are truly removed', () => {
  const source = sourceDiagram(), spec = diagramToGraph(source), removed = spec.nodes[1].id;
  spec.nodes[1] = { id: 'new-check', label: '检查附件', type: 'decision' };
  spec.edges = [{ source: spec.nodes[0].id, target: 'new-check', label: '提交后' }, { source: 'new-check', target: spec.nodes[2].id, label: '齐全' }];
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  validateDiagram(diagram);
  const added = diff.nodes.added[0];
  assert.equal(added.shape, 'diamond'); assert.notEqual(added.id, 'new-check');
  assert.equal(diagram.nodes.some(node => node.id === removed), false);
  assert.deepEqual(diff.nodes.removed, [source.nodes[1]]);
  assert.ok(diagram.edges.some(edge => edge.source === source.nodes[0].id && edge.target === added.id && edge.label === '提交后'));
  assert.deepEqual(diff.counts, { addedNodes: 1, removedNodes: 1, changedNodes: 0, addedEdges: 2, removedEdges: 2, changedEdges: 0 });
  assertNoNewOverlaps(diagram, diff.nodes.added);
});

test('a model that replaces every node ID cannot hide a full replacement as unchanged text', () => {
  const source = sourceDiagram(), spec = diagramToGraph(source), mapping = new Map();
  spec.nodes.forEach((node, i) => { mapping.set(node.id, `replacement-${i}`); node.id = `replacement-${i}`; });
  spec.edges.forEach(edge => { edge.source = mapping.get(edge.source); edge.target = mapping.get(edge.target); });
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.equal(diff.counts.addedNodes, 3); assert.equal(diff.counts.removedNodes, 3);
  assert.equal(diff.counts.changedNodes, 0); assert.equal(diff.counts.addedEdges, 2); assert.equal(diff.counts.removedEdges, 2);
  assert.ok(diagram.nodes.every(node => !source.nodes.some(old => old.id === node.id)));
  assert.equal(diagram.id, source.id);
});

test('same-endpoint label edits preserve edge ID, ports and style while relation edits are remove/add', () => {
  const source = sourceDiagram(), spec = diagramToGraph(source);
  spec.edges[0].label = '资料完整';
  spec.edges[1].source = source.nodes[0].id;
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(diagram.edges.find(edge => edge.id === source.edges[0].id), { ...source.edges[0], label: '资料完整' });
  assert.deepEqual(diff.edges.changed[0], { id: source.edges[0].id, before: source.edges[0], after: { ...source.edges[0], label: '资料完整' }, fields: ['label'] });
  assert.deepEqual(diff.edges.removed, [source.edges[1]]);
  assert.equal(diff.edges.added[0].source, source.nodes[0].id); assert.equal(diff.edges.added[0].target, source.nodes[2].id);
  assert.notEqual(diff.edges.added[0].id, source.edges[1].id);
});

test('parallel source edges match the surviving label so its original treatment is retained', () => {
  const source = sourceDiagram(), duplicate = createEdge(source.nodes[0].id, source.nodes[1].id, { label: '审核后', color: '#ff0000', style: 'dashed', sourceSide: 'top' });
  source.edges.push(duplicate);
  const spec = diagramToGraph(source); spec.edges = spec.edges.filter(edge => edge.label !== '已填写');
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(diagram.edges.find(edge => edge.id === duplicate.id), duplicate);
  assert.deepEqual(diff.edges.removed, [source.edges[0]]); assert.equal(diff.edges.changed.length, 0);
});

test('new long-label nodes receive readable dimensions and avoid all retained and added shapes', () => {
  const source = sourceDiagram(), spec = diagramToGraph(source);
  const longLabel = '记录验收结果及负责人，并逐项核对完成条件。'.repeat(10);
  spec.nodes.push({ id: 'long-note', label: longLabel, type: 'note' }, { id: 'short-step', label: '归档', type: 'step' });
  spec.edges.push({ source: spec.nodes[1].id, target: 'long-note', label: '需要记录' }, { source: 'long-note', target: 'short-step', label: '验收后' });
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(diagram.nodes.slice(0, 3), source.nodes);
  const note = diff.nodes.added.find(node => node.label === longLabel), short = diff.nodes.added.find(node => node.label === '归档');
  assert.ok(note.h > short.h * 2); assert.equal(note.label, longLabel);
  assertNoNewOverlaps(diagram, diff.nodes.added);
});

test('additions at the coordinate boundary remain valid without moving the original nodes', () => {
  const source = sourceDiagram();
  source.nodes.forEach((node, i) => { node.x = 100000; node.y = 100000 - i * 1500; });
  const spec = diagramToGraph(source);
  spec.nodes.push({ id: 'new-one', label: '边界分支', type: 'step' }, { id: 'new-two', label: '后续处理', type: 'step' });
  spec.edges.push({ source: spec.nodes[0].id, target: 'new-one', label: '' }, { source: 'new-one', target: 'new-two', label: '' });
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  validateDiagram(diagram); assert.deepEqual(diagram.nodes.slice(0, 3), source.nodes);
  assert.ok(diff.nodes.added.every(node => Math.abs(node.x) <= 100000 && Math.abs(node.y) <= 100000));
  assertNoNewOverlaps(diagram, diff.nodes.added);
});

test('mind additions retain existing styles and use editable curve connections', () => {
  const source = sourceDiagram('mind'), spec = diagramToGraph(source);
  spec.nodes.push({ id: 'topic', label: '新的分支', type: 'topic' }, { id: 'leaf', label: '下一步行动', type: 'topic' });
  spec.edges.push({ source: spec.nodes[0].id, target: 'topic', label: '' }, { source: 'topic', target: 'leaf', label: '' });
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(diagram.nodes.slice(0, 3), source.nodes);
  assert.ok(diff.edges.added.every(edge => edge.route === 'curve'));
  assertNoNewOverlaps(diagram, diff.nodes.added);
});

test('cyclic flow rewrites terminate and produce truthful reversible edge additions', () => {
  const source = sourceDiagram(), spec = diagramToGraph(source);
  spec.nodes.push({ id: 'retry', label: '补齐材料', type: 'step' });
  spec.edges.push({ source: spec.nodes[1].id, target: 'retry', label: '不完整' }, { source: 'retry', target: spec.nodes[0].id, label: '重新提交' });
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.equal(diff.counts.addedNodes, 1); assert.equal(diff.counts.addedEdges, 2);
  assert.ok(diagram.edges.some(edge => edge.target === source.nodes[0].id && edge.label === '重新提交'));
  assertNoNewOverlaps(diagram, diff.nodes.added);
});

test('input and diff snapshots are independent; invalid rewrites fail without changing the source', () => {
  const source = sourceDiagram(), before = clone(source), spec = diagramToGraph(source), specBefore = clone(spec);
  spec.nodes[1].label = '更新后的说明';
  const { diagram, diff } = reconcileReviewDiagram(source, spec);
  assert.deepEqual(source, before); assert.equal(spec.nodes[1].label, '更新后的说明');
  diagram.nodes[1].label = '应用后的手动修改'; diff.nodes.changed[0].before.label = '修改差异快照';
  assert.equal(diff.nodes.changed[0].after.label, '更新后的说明'); assert.deepEqual(source, before);
  for (const mutate of [value => { value.edges[0].target = '不存在'; }, value => { value.nodes[1].id = value.nodes[0].id; }, value => { value.kind = 'mind'; }]) {
    const invalid = clone(specBefore); mutate(invalid);
    assert.throws(() => reconcileReviewDiagram(source, invalid)); assert.deepEqual(source, before);
  }
});

test('a structural AI rewrite reflows horizontal mind topics while a rename leaves them in place', () => {
  const original = createDiagram('blank-mind'), root = original.nodes[0];
  const child = createNode('round', 700, 450, { label: '原分支' });
  original.nodes.push(child);
  original.edges.push(createEdge(root.id, child.id, { sourceSide:'right', targetSide:'left', route:'curve' }));
  const spec = diagramToGraph(original);
  spec.nodes[1].label = '修订分支';
  const renamed = reconcileReviewDiagram(original, spec).diagram;
  assert.equal(renamed.nodes[1].y, child.y);
  spec.nodes.push({ id:'new', label:'补充', type:'topic' });
  spec.edges.push({ source:root.id, target:'new', label:'' });
  const [r, a, b] = reconcileReviewDiagram(original, spec).diagram.nodes;
  assert.deepEqual(r, root);
  assert.equal(a.x, b.x);
  assert.ok(a.y + a.h < b.y);
  assert.equal(r.y + r.h / 2, (a.y + a.h / 2 + b.y + b.h / 2) / 2);
});
