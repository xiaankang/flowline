import test from 'node:test';
import assert from 'node:assert/strict';
import { validateGraphSpec, validateReview } from '../dist/ai-schema.js';
import { graphToDiagram, diagramToGraph, mergeExpansion } from '../dist/ai-graph.js';
import { createDiagram, createNode, createEdge, validateDiagram, diagramToSvg, clone } from '../dist/model.js';

const graph = (kind = 'flow') => ({ title: '审批流程', kind, summary: '检查材料后决定是否通过', nodes: [{ id: 's', label: '提交申请', type: 'start' }, { id: 'd', label: '材料齐全？', type: 'decision' }, { id: 'e', label: '进入审批', type: 'end' }], edges: [{ source: 's', target: 'd', label: '' }, { source: 'd', target: 'e', label: '是' }] });
const overlaps = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
function noOverlaps(nodes) { for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) assert.equal(overlaps(nodes[i], nodes[j]), false, nodes[i].label + ' / ' + nodes[j].label); }
function expansion(focus, kind = 'flow') { return { title: '分支', kind, summary: '', nodes: [{ id: focus.id, label: '不得覆盖原文', type: 'topic' }, { id: 'new-one', label: '核对依据', type: 'step' }, { id: 'new-two', label: '补充材料', type: 'step' }], edges: [{ source: focus.id, target: 'new-one', label: '需要核对' }, { source: focus.id, target: 'new-two', label: '资料缺失' }] }; }

test('schema sanitizes to an independent data-only graph while preserving literal script text', () => {
  const input = graph(); input.script = 'evil'; input.nodes[0].label = '<script>alert(1)</script>'; input.nodes[0].onclick = 'evil';
  const result = validateGraphSpec(input);
  assert.equal(result.nodes[0].label, input.nodes[0].label);
  assert.equal(Object.hasOwn(result, 'script'), false); assert.equal(Object.hasOwn(result.nodes[0], 'onclick'), false);
  result.nodes[0].label = 'edited'; assert.notEqual(input.nodes[0].label, 'edited');
  const svg = diagramToSvg(graphToDiagram(input)); assert.equal(svg.includes('<script>'), false); assert.ok(svg.includes('&lt;script&gt;'));
});

test('schema rejects empty, duplicate, dangling, self-link, invalid type and oversized data', () => {
  const mutations = [
    value => { value.nodes = []; value.edges = []; },
    value => { value.nodes[1].id = value.nodes[0].id; },
    value => { value.edges[0].target = 'missing'; },
    value => { value.edges[0].target = value.edges[0].source; },
    value => { value.nodes[0].type = 'script'; },
    value => { value.nodes[0].label = '长'.repeat(301); },
    value => { value.nodes[0].id = 'x'.repeat(65); },
    value => { value.nodes = Array.from({ length: 61 }, (_, i) => ({ id: String(i), label: '节点', type: 'step' })); },
    value => { value.edges = Array(121).fill(value.edges[0]); },
  ];
  mutations.forEach(mutate => { const value = graph(); mutate(value); assert.throws(() => validateGraphSpec(value)); });
  assert.throws(() => validateGraphSpec(graph(), { kind: 'mind' }), /类型/);
});

test('generation requires connectivity and a single mind-tree; context permits broken structure for review', () => {
  const disconnected = graph('mind'); disconnected.edges = [];
  assert.throws(() => validateGraphSpec(disconnected), /未连接/);
  assert.equal(validateGraphSpec(disconnected, { context: true }).nodes.length, 3);
  const cycle = graph('mind'); cycle.edges.push({ source: 'e', target: 's', label: '返回' });
  assert.throws(() => validateGraphSpec(cycle), /有向树/);
  assert.equal(validateGraphSpec(cycle, { context: true }).edges.length, 3);
  const multipleParents = graph('mind'); multipleParents.edges.push({ source: 's', target: 'e', label: '' });
  assert.throws(() => validateGraphSpec(multipleParents), /有向树/);
});

test('generation rejects duplicate directed edges but existing graph context can retain them for review', () => {
  const value = graph(); value.edges.push({ ...value.edges[0], label: '另一个标签' });
  assert.throws(() => validateGraphSpec(value), /重复/);
  assert.equal(validateGraphSpec(value, { context: true }).edges.length, 3);
});

test('review validation rejects unknown references and caps advice without interpreting its text', () => {
  const review = { summary: '检查完成', issues: [{ severity: 'warning', nodeId: 's', message: '<script>示例</script>', suggestion: '补充处理分支' }] };
  assert.deepEqual(validateReview(review, new Set(['s'])), review);
  assert.throws(() => validateReview(review, []), /不存在/);
  assert.throws(() => validateReview({ ...review, issues: Array(13).fill(review.issues[0]) }, ['s']), /12/);
  assert.throws(() => validateReview({ ...review, issues: [{ ...review.issues[0], severity: 'critical' }] }, ['s']), /级别/);
  assert.throws(() => validateReview({ ...review, issues: [{ ...review.issues[0], suggestion: '长'.repeat(501) }] }, ['s']), /500/);
  assert.equal(validateReview({ summary: '', issues: [{ severity: 'info', nodeId: null, message: '整体建议', suggestion: '' }] }, []).issues[0].nodeId, null);
});

test('generated diagram maps semantics, labels and fresh editable IDs without overlaps', () => {
  const spec = graph(), a = graphToDiagram(spec), b = graphToDiagram(spec);
  assert.equal(a.name, spec.title); assert.equal(a.version, 1); validateDiagram(a);
  assert.equal(a.nodes.find(node => node.label === '材料齐全？').shape, 'diamond');
  assert.equal(a.nodes.find(node => node.label === '提交申请').shape, 'round');
  assert.deepEqual(a.edges.map(edge => edge.label), ['', '是']);
  assert.ok(a.nodes.every(node => !spec.nodes.some(original => original.id === node.id) && !b.nodes.some(other => other.id === node.id)));
  assert.notEqual(a.id, b.id); noOverlaps(a.nodes);
});

test('cyclic flow layout terminates and preserves branch/loop meaning', () => {
  const spec = graph(); spec.nodes.push({ id: 'r', label: '补齐材料', type: 'step' });
  spec.edges.push({ source: 'd', target: 'r', label: '否' }, { source: 'r', target: 's', label: '重新提交' });
  const diagram = graphToDiagram(spec); noOverlaps(diagram.nodes);
  assert.ok(diagram.edges.some(edge => edge.label === '重新提交'));
  assert.ok(diagram.nodes.every(node => Number.isFinite(node.x) && Number.isFinite(node.y)));
  const ring = { title: '循环', kind: 'flow', summary: '', nodes: Array.from({ length: 60 }, (_, i) => ({ id: String(i), label: `步骤 ${i}`, type: 'step' })), edges: Array.from({ length: 60 }, (_, i) => ({ source: String(i), target: String((i + 1) % 60), label: '' })) };
  noOverlaps(graphToDiagram(ring).nodes);
});

test('mind tree layout separates variable-sized branches and long deep chains', () => {
  const spec = graph('mind'); spec.nodes[1].label = '需要完整保留的内容'.repeat(20); spec.nodes.push({ id: 'b', label: '另一个方向', type: 'topic' }); spec.edges.push({ source: 's', target: 'b', label: '' });
  const diagram = graphToDiagram(spec); noOverlaps(diagram.nodes);
  assert.ok(diagram.edges.every(edge => edge.route === 'curve'));
  const chain = { title: '学习路线', kind: 'mind', summary: '', nodes: Array.from({ length: 60 }, (_, i) => ({ id: String(i), label: `阶段 ${i}`, type: 'topic' })), edges: Array.from({ length: 59 }, (_, i) => ({ source: String(i), target: String(i + 1), label: '' })) };
  noOverlaps(graphToDiagram(chain).nodes);
});

test('maximum-length multiline labels remain intact without overflowing document geometry', () => {
  const label = '\n'.repeat(299) + '字';
  const value = { title: '多行内容', kind: 'flow', summary: '', nodes: Array.from({ length: 60 }, (_, i) => ({ id: String(i), label, type: 'step' })), edges: Array.from({ length: 59 }, (_, i) => ({ source: String(i), target: String(i + 1), label: '' })) };
  const result = graphToDiagram(value); validateDiagram(result); noOverlaps(result.nodes);
  assert.ok(result.nodes.every(node => node.label === label && node.h <= 1200));
});

test('existing diagram context preserves original IDs and permits isolated notes or non-tree mind maps', () => {
  const doc = createDiagram('flow'), context = diagramToGraph(doc);
  assert.deepEqual(context.nodes.map(node => node.id), doc.nodes.map(node => node.id));
  assert.equal(Object.hasOwn(context.nodes[0], 'fill'), false);
  assert.equal(context.nodes.find(node => node.id === doc.nodes.find(node => node.shape === 'note').id).type, 'note');
  const mind = createDiagram('mind'); mind.edges = []; assert.equal(diagramToGraph(mind).edges.length, 0);
  doc.nodes[0].label = '长'.repeat(350); assert.equal(diagramToGraph(doc).nodes[0].label.length, 300); assert.equal(doc.nodes[0].label.length, 350);
  const tooLarge = createDiagram('blank'); tooLarge.nodes = Array.from({ length: 61 }, () => createNode('rect', 0, 0));
  assert.throws(() => diagramToGraph(tooLarge), /60/);
});

test('expansion preserves every original node, edge, ID and style and never mutates source', () => {
  const original = createDiagram('flow'), focus = original.nodes[2], before = clone(original);
  const spec = expansion(focus), result = mergeExpansion(original, spec, focus.id);
  assert.deepEqual(original, before); assert.equal(result.id, original.id); assert.equal(result.name, original.name);
  assert.deepEqual(result.nodes.slice(0, original.nodes.length), original.nodes); assert.deepEqual(result.edges.slice(0, original.edges.length), original.edges);
  assert.equal(result.nodes.find(node => node.id === focus.id).label, focus.label);
  const added = result.nodes.slice(original.nodes.length); assert.equal(added.length, 2);
  assert.ok(added.every(node => !spec.nodes.some(item => item.id === node.id)));
  noOverlaps(result.nodes); validateDiagram(result);
  result.nodes[0].label = '独立修改'; assert.equal(original.nodes[0].label, before.nodes[0].label);
});

test('expansion uses only the selected existing anchor and requires an anchored tree even for flow', () => {
  const doc = createDiagram('flow'), focus = doc.nodes[0];
  const existing = expansion(focus); existing.nodes[1].id = doc.nodes[1].id; existing.edges[0].target = doc.nodes[1].id;
  assert.throws(() => mergeExpansion(doc, existing, focus.id), /其他已有节点/);
  const noAnchor = expansion({ id: 'missing' }); assert.throws(() => mergeExpansion(doc, noAnchor, focus.id), /缺少/);
  const cycle = expansion(focus); cycle.edges.push({ source: 'new-one', target: focus.id, label: '' }); assert.throws(() => mergeExpansion(doc, cycle, focus.id), /分支树/);
  assert.throws(() => mergeExpansion(doc, expansion(focus, 'mind'), focus.id), /类型/);
});

test('expansion avoids occupied positions near coordinate bounds and respects document capacity', () => {
  const doc = createDiagram('blank'), focus = createNode('rect', 100000, 100000); doc.nodes.push(focus);
  doc.nodes.push(createNode('rect', 99660, 100000, { w: 220, h: 200 }));
  const result = mergeExpansion(doc, expansion(focus), focus.id); noOverlaps(result.nodes);
  assert.ok(result.nodes.every(node => Math.abs(node.x) <= 100000 && Math.abs(node.y) <= 100000));
  const full = createDiagram('blank'); full.nodes = Array.from({ length: 1000 }, (_, i) => createNode('rect', (i % 25) * 300, Math.floor(i / 25) * 150));
  assert.throws(() => mergeExpansion(full, expansion(full.nodes[0]), full.nodes[0].id), /上限/);
});

test('AI expansion keeps adjacent mind branches centered and separate across successive previews', () => {
  const spec = graph('mind');
  spec.edges[1].source = 's';
  const initial = graphToDiagram(spec), before = clone(initial);
  const [root, a, b] = initial.nodes;
  const first = mergeExpansion(initial, expansion(a, 'mind'), a.id);
  const preview = clone(first);
  const second = mergeExpansion(first, expansion(b, 'mind'), b.id);
  assert.deepEqual(initial, before);
  assert.deepEqual(first, preview);
  assert.deepEqual(second.nodes[0], root);
  assert.equal(second.nodes.length, 7);
  assert.deepEqual(second.edges.slice(0, 2), initial.edges);
  noOverlaps(second.nodes);
  const [center, upper, lower, a1, a2, b1, b2] = second.nodes;
  const y = n => n.y + n.h / 2;
  for (const [parent, top, bottom] of [[center, upper, lower], [upper, a1, a2], [lower, b1, b2]]) {
    assert.equal(y(parent), (y(top) + y(bottom)) / 2);
    assert.ok(top.x > parent.x + parent.w && bottom.x === top.x);
  }
  assert.ok(a2.y + a2.h < b1.y);
  const locked = clone(initial);
  locked.nodes[1].locked = true;
  const protectedResult = mergeExpansion(locked, expansion(b, 'mind'), b.id);
  assert.deepEqual(protectedResult.nodes.slice(0, 3), locked.nodes);
  noOverlaps(protectedResult.nodes);
});
