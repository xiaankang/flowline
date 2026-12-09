import test from 'node:test';
import assert from 'node:assert/strict';
import { SHAPES, SHAPE_CATALOG, SHAPE_GROUPS, createNode, createEdge, createDiagram, validateDiagram, serializeDiagram, diagramToSvg, nodeMarkup, nodeAnchor, edgeGeometry, edgeAppearance, edgeMarkerMarkup, isContainerShape, clone } from '../dist/model.js';

test('catalog defines thirty editable shapes in five searchable Chinese groups', () => {
  assert.equal(SHAPES.length, 30); assert.equal(new Set(SHAPES).size, 30);
  assert.equal(SHAPE_GROUPS.length, 5); assert.deepEqual(SHAPES, SHAPE_CATALOG.map(item => item.id));
  const groups = new Set(SHAPE_GROUPS.map(item => item.id));
  for (const item of SHAPE_CATALOG) {
    assert.ok(groups.has(item.category)); assert.match(item.label, /[\u4e00-\u9fff]/); assert.ok(item.keywords.length);
    const first = createNode(item.id, 0, 0), second = createNode(item.id, 0, 0);
    assert.equal(first.shape, item.id); assert.equal(typeof first.label, 'string'); assert.notEqual(first.id, second.id);
  }
  for (const id of ['rect', 'round', 'diamond', 'ellipse', 'database', 'note', 'text']) assert.ok(SHAPES.includes(id));
});

test('actors start without a caption while authored captions survive editing, storage and export', () => {
  const actor = createNode('actor', 40, 60);
  assert.equal(actor.label, '');
  assert.ok(!nodeMarkup(actor).includes('参与者'));
  assert.match(nodeMarkup(actor, { interactive: true }), /data-actor-label-hit="true"[^>]+pointer-events="all"/);
  assert.ok(!nodeMarkup(actor).includes('data-actor-label-hit'));
  const doc = createDiagram('blank');
  doc.nodes = [actor, createNode('actor', 200, 60, { label: '审核员' }), createNode('actor', 360, 60, { label: '参与者' })];
  const restored = validateDiagram(JSON.parse(serializeDiagram(doc)));
  assert.deepEqual(restored.nodes.map(node => node.label), ['', '审核员', '参与者']);
  const svg = diagramToSvg(restored);
  assert.ok(svg.includes('审核员')); assert.ok(svg.includes('参与者'));
  assert.ok(!svg.includes('data-actor-label-hit'));
});

test('all thirty shapes and styled links survive JSON export/import with independent editable IDs', () => {
  const doc = createDiagram('blank');
  doc.nodes = SHAPES.map((shape, index) => createNode(shape, index % 6 * 750, Math.floor(index / 6) * 600, { label: `${shape}\n可编辑的说明` }));
  doc.edges = doc.nodes.slice(1).map((node, index) => createEdge(doc.nodes[index].id, node.id, {
    route: ['straight', 'curve', 'orthogonal'][index % 3], style: ['solid', 'dashed', 'dotted', 'dashdot'][index % 4],
    lineWidth: 1 + index % 8, startArrow: ['none', 'arrow', 'open', 'triangle', 'diamond', 'circle', 'auto'][index % 7],
    endArrow: ['circle', 'diamond', 'triangle', 'open', 'arrow', 'none', 'auto'][index % 7], label: '连线说明', color: '#326599',
  }));
  const restored = validateDiagram(JSON.parse(serializeDiagram(doc)));
  assert.deepEqual(restored, doc);
  restored.nodes[0].label = '独立编辑'; restored.edges[0].lineWidth = 8;
  assert.notEqual(doc.nodes[0].label, '独立编辑'); assert.equal(doc.edges[0].lineWidth, 1);
});

test('legacy edges default to the original width and arrow behavior for both diagram kinds', () => {
  const original = createDiagram('flow');
  original.edges.forEach(edge => { delete edge.lineWidth; delete edge.startArrow; delete edge.endArrow; });
  const doc = validateDiagram(original);
  assert.ok(doc.edges.every(edge => edge.lineWidth === 1.8 && edge.startArrow === 'auto' && edge.endArrow === 'auto'));
  assert.deepEqual(edgeAppearance(original.edges[0], 'flow'), { lineWidth: 1.8, dashArray: '', startArrow: 'none', endArrow: 'arrow' });
  assert.equal(edgeAppearance(original.edges[0], 'mind').endArrow, 'none');
  assert.equal(edgeAppearance({ ...original.edges[0], startArrow: 'circle', endArrow: 'open' }, 'mind').endArrow, 'open');
  assert.equal(edgeAppearance({ style: 'dashdot', lineWidth: 5 }, 'flow').dashArray, '8 4 1 4');
});

test('new line fields reject malformed values and injected marker/style strings', () => {
  const source = createDiagram('flow');
  for (const [field, values] of [
    ['lineWidth', [0, 8.1, Infinity, NaN, '2']], ['startArrow', ['url(#x)', '<script>', null]],
    ['endArrow', ['javascript:alert(1)', 'diamond" onload="x']], ['route', ['zigzag', 'curve"/>']], ['style', ['dotted;fill:red', 'dash'] ],
  ]) for (const value of values) {
    const doc = clone(source); doc.edges[0][field] = value;
    assert.throws(() => validateDiagram(doc), undefined, `${field} ${value}`);
  }
});

test('all shape markup is finite, self-contained, escaped and selected along its own contour', () => {
  for (const shape of SHAPES) {
    const node = createNode(shape, 0, 0, { label: '<script>&"' });
    const markup = nodeMarkup(node), selected = nodeMarkup(node, { selected: true, zoom: .1 });
    assert.match(markup, /data-shape-outline="true"/); assert.match(selected, /stroke="#5264ed"/);
    assert.match(selected, /vector-effect="non-scaling-stroke"/);
    assert.ok(!markup.includes('<script>')); assert.ok(!markup.includes('foreignObject')); assert.ok(!/NaN|Infinity/.test(markup));
    assert.match(markup, /&lt;/); assert.match(markup, /&amp;|…/);
    if (['triangle', 'diamond', 'hexagon', 'pentagon', 'cloud', 'parallelogram'].includes(shape)) assert.match(selected, /^<path /);
  }
  const circle = createNode('circle', 0, 0, { w: 200, h: 80 });
  assert.match(nodeMarkup(circle), /<circle cx="100" cy="40" r="40"/);
});

test('shared anchors touch nonrectangular contours in world coordinates, including resized circles', () => {
  const triangle = createNode('triangle', -100, 20, { w: 200, h: 120 });
  assert.deepEqual(nodeAnchor(triangle, 'left'), { x: -50, y: 80 });
  assert.deepEqual(nodeAnchor(triangle, 'right'), { x: 50, y: 80 });
  assert.deepEqual(nodeAnchor(triangle, 'top'), { x: 0, y: 20 });
  const arrow = createNode('arrow-right', 30, 40, { w: 200, h: 80 });
  assert.deepEqual(nodeAnchor(arrow, 'top'), { x: 130, y: 60 });
  const manual = createNode('manual-input', 10, 20, { w: 200, h: 80 });
  assert.deepEqual(nodeAnchor(manual, 'top'), { x: 110, y: 30 });
  const circle = createNode('circle', 50, -20, { w: 200, h: 80 });
  assert.deepEqual(nodeAnchor(circle, 'left'), { x: 110, y: 20 });
  assert.deepEqual(nodeAnchor(circle, 'bottom'), { x: 150, y: 60 });
  for (const shape of SHAPES) for (const side of ['top', 'right', 'bottom', 'left']) {
    const node = createNode(shape, -30, 25), point = nodeAnchor(node, side);
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y), shape);
    assert.ok(point.x >= node.x - 1e-6 && point.x <= node.x + node.w + 1e-6 && point.y >= node.y - 1e-6 && point.y <= node.y + node.h + 1e-6, shape);
  }
});

test('all three routes attach to shared shape anchors and straight labels use the segment midpoint', () => {
  const source = createNode('triangle', 0, 0, { w: 200, h: 120 });
  const target = createNode('parallelogram', 450, 190, { w: 200, h: 100 });
  const a = nodeAnchor(source, 'right'), b = nodeAnchor(target, 'left');
  for (const route of ['straight', 'orthogonal', 'curve']) {
    const geometry = edgeGeometry(createEdge(source.id, target.id, { sourceSide: 'right', targetSide: 'left', route }), [source, target]);
    assert.ok(geometry.d.startsWith(`M ${a.x} ${a.y}`)); assert.ok(geometry.d.endsWith(`${b.x} ${b.y}`));
    assert.ok(!/NaN|Infinity/.test(geometry.d));
    if (route === 'straight') {
      assert.equal(geometry.d, `M ${a.x} ${a.y} L ${b.x} ${b.y}`);
      assert.equal(geometry.labelX, (a.x + b.x) / 2); assert.equal(geometry.labelY, (a.y + b.y) / 2);
    }
  }
});

test('container markup only exposes border/title hits and exports behind connectors and child nodes', () => {
  for (const shape of ['container', 'swimlane-h', 'swimlane-v']) {
    assert.equal(isContainerShape(shape), true);
    const node = createNode(shape, 0, 0), interactive = nodeMarkup(node, { interactive: true });
    assert.match(interactive, /data-container-body="true"[^>]*pointer-events="none"/);
    assert.match(interactive, /data-container-hit="border"[^>]*fill="none"[^>]*pointer-events="stroke"/);
    assert.match(interactive, /data-container-hit="title"[^>]*pointer-events="all"/);
    assert.ok(!nodeMarkup(node).includes('data-container-hit'));
  }
  assert.equal(isContainerShape('rect'), false);
  const doc = createDiagram('blank'), first = createNode('rect', 100, 100, { label: 'CHILD_A' }), second = createNode('rect', 330, 100, { label: 'CHILD_B' });
  doc.nodes = [first, second, createNode('container', 0, 0, { label: 'BACKGROUND_TITLE' })];
  doc.edges = [createEdge(first.id, second.id, { label: 'EDGE_TEXT' })];
  const svg = diagramToSvg(doc);
  assert.ok(svg.indexOf('BACKGROUND_TITLE') < svg.indexOf('EDGE_TEXT'));
  assert.ok(svg.indexOf('EDGE_TEXT') < svg.indexOf('CHILD_A'));
});

test('SVG exports line widths, dash patterns and both independent colored arrowheads without script injection', () => {
  const doc = createDiagram('blank'); doc.kind = 'mind';
  doc.nodes = [createNode('document', 0, 0), createNode('cloud', 400, 180)];
  doc.edges = [createEdge(doc.nodes[0].id, doc.nodes[1].id, { lineWidth: 5, style: 'dashdot', route: 'straight', startArrow: 'diamond', endArrow: 'open', color: '#369abc', label: '<script>& edge' })];
  const svg = diagramToSvg(doc);
  assert.match(svg, /stroke="#369abc" stroke-width="5"/); assert.match(svg, /stroke-dasharray="8 4 1 4"/);
  assert.match(svg, /marker-start="url\(#flowline-/); assert.match(svg, /marker-end="url\(#flowline-/);
  assert.equal((svg.match(/<marker /g) || []).length, 2); assert.equal((svg.match(/orient="auto-start-reverse"/g) || []).length, 2);
  assert.ok(svg.includes('&lt;script&gt;&amp; edge')); assert.ok(!svg.includes('<script>')); assert.ok(!svg.includes('context-stroke'));
  const idMarker = edgeMarkerMarkup('x" onload="alert(1)', 'triangle', '#123456');
  assert.ok(idMarker.includes('&quot;')); assert.ok(!idMarker.includes('id="x" onload='));
  assert.throws(() => edgeMarkerMarkup('x', 'arrow', 'red" onload="bad'), /颜色/);
  for (const type of ['auto', 'none', 'javascript:bad']) assert.equal(edgeMarkerMarkup('x', type, '#123456'), '');
  for (const type of ['arrow', 'open', 'triangle', 'diamond', 'circle']) assert.match(edgeMarkerMarkup('x', type, '#123456'), /^<marker /);
});
