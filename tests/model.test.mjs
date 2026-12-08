import test from 'node:test';
import assert from 'node:assert/strict';
import { createNode, createEdge, createDiagram, validateDiagram, serializeDiagram, diagramToSvg, diagramBounds, edgeGeometry, TEMPLATES, clone } from '../dist/model.js';

test('every template is a valid portable document with independent ids', () => {
  for (const template of TEMPLATES) {
    const a = createDiagram(template.id), b = createDiagram(template.id);
    assert.equal(validateDiagram(a).nodes.length, a.nodes.length);
    assert.notEqual(a.id, b.id);
    assert.equal(a.nodes.some(n => b.nodes.some(other => other.id === n.id)), false);
    assert.equal(a.edges.some(edge => b.edges.some(other => other.id === edge.id)), false);
    assert.equal(a.kind, template.kind);
  }
});

test('catalog separates fourteen curated templates from the two blank starters', () => {
  assert.equal(TEMPLATES.filter(template => !template.blank).length, 14);
  assert.deepEqual(TEMPLATES.filter(template => template.blank).map(template => template.id).sort(), ['blank', 'blank-mind']);
  assert.equal(new Set(TEMPLATES.map(template => template.id)).size, TEMPLATES.length);
  for (const template of TEMPLATES) {
    assert.ok(['work', 'life', 'writing'].includes(template.category), template.id);
    assert.ok(template.name && template.description);
    assert.ok(Array.isArray(template.tags) && template.tags.every(tag => typeof tag === 'string'));
    if (!template.blank) assert.ok(createDiagram(template.id).nodes.length >= 6, template.id);
  }
});

test('all curated template layouts have nonoverlapping nodes and useful connections', () => {
  for (const template of TEMPLATES.filter(item => !item.blank)) {
    const diagram = createDiagram(template.id), ids = new Set(diagram.nodes.map(node => node.id));
    for (const edge of diagram.edges) {
      assert.ok(ids.has(edge.source) && ids.has(edge.target), template.id);
      assert.notEqual(edge.source, edge.target, template.id);
    }
    for (let i = 0; i < diagram.nodes.length; i++) for (let j = i + 1; j < diagram.nodes.length; j++) {
      const a = diagram.nodes[i], b = diagram.nodes[j];
      const overlapping = a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
      assert.equal(overlapping, false, `${template.id}: ${a.label} overlaps ${b.label}`);
    }
    const diagramText = diagram.nodes.map(node => node.label);
    assert.equal(new Set(diagramText).size, diagramText.length, `${template.id} contains duplicate placeholders`);
  }
});

test('flow decisions show both yes and no and connectors avoid unrelated node interiors', () => {
  for (const template of TEMPLATES.filter(item => !item.blank && item.kind === 'flow')) {
    const diagram = createDiagram(template.id);
    for (const decision of diagram.nodes.filter(node => node.shape === 'diamond')) {
      const outcomes = diagram.edges.filter(edge => edge.source === decision.id).map(edge => edge.label);
      assert.ok(outcomes.some(label => label.startsWith('是')), template.id + ': missing yes');
      assert.ok(outcomes.some(label => label.startsWith('否')), template.id + ': missing no');
    }
    for (const edge of diagram.edges) {
      const values = edgeGeometry(edge, diagram.nodes).d.match(/-?\d+(?:\.\d+)?/g).map(Number);
      for (let i = 2; i < values.length; i += 2) {
        const p = { x: values[i - 2], y: values[i - 1] }, q = { x: values[i], y: values[i + 1] };
        for (const node of diagram.nodes.filter(node => node.id !== edge.source && node.id !== edge.target)) {
          const crosses = p.x === q.x
            ? p.x > node.x && p.x < node.x + node.w && Math.max(p.y, q.y) > node.y && Math.min(p.y, q.y) < node.y + node.h
            : p.y > node.y && p.y < node.y + node.h && Math.max(p.x, q.x) > node.x && Math.min(p.x, q.x) < node.x + node.w;
          assert.equal(crosses, false, `${template.id}: connection crosses ${node.label}`);
        }
      }
    }
  }
});

test('mind maps are connected trees with distinct subject-specific branch content', () => {
  const contentSets = [];
  for (const template of TEMPLATES.filter(item => !item.blank && item.kind === 'mind')) {
    const diagram = createDiagram(template.id), incoming = new Map(diagram.nodes.map(node => [node.id, 0]));
    for (const edge of diagram.edges) incoming.set(edge.target, incoming.get(edge.target) + 1);
    const roots = diagram.nodes.filter(node => incoming.get(node.id) === 0);
    assert.equal(roots.length, 1, template.id);
    assert.equal(diagram.edges.length, diagram.nodes.length - 1, template.id);
    assert.ok(diagram.nodes.filter(node => node.id !== roots[0].id).every(node => incoming.get(node.id) === 1));
    const reachable = new Set([roots[0].id]);
    for (let pass = 0; pass < diagram.nodes.length; pass++) for (const edge of diagram.edges) if (reachable.has(edge.source)) reachable.add(edge.target);
    assert.equal(reachable.size, diagram.nodes.length, template.id);
    const labels = new Set(diagram.nodes.filter(node => node.id !== roots[0].id).map(node => node.label));
    for (const other of contentSets) assert.ok([...labels].filter(label => !other.has(label)).length >= 6, template.id + ': must differ beyond the title');
    contentSets.push(labels);
  }
});

test('blank mind map contains only one editable central topic and preserves legacy ids', () => {
  const mind = createDiagram('blank-mind');
  assert.equal(mind.kind, 'mind'); assert.equal(mind.nodes.length, 1); assert.equal(mind.edges.length, 0);
  assert.equal(mind.nodes[0].label, '中心主题');
  assert.deepEqual(createDiagram('blank').nodes, []);
  for (const id of ['flow', 'mind', 'project', 'story']) assert.ok(createDiagram(id).nodes.length >= 6);
  assert.equal(createDiagram().name, createDiagram('flow').name);
  assert.equal(createDiagram('unknown-legacy-value').name, createDiagram('flow').name);
  const second = createDiagram('blank-mind'); mind.nodes[0].label = '我自己的主题';
  assert.equal(second.nodes[0].label, '中心主题');
});

test('JSON export/import roundtrip preserves edits and discards unknown fields', () => {
  const doc = createDiagram('flow');
  doc.nodes[0].label = '第一行\n第二行';
  doc.nodes[0].x = -203.5;
  doc.nodes[0].fill = '#aabbcc';
  const restored = validateDiagram(JSON.parse(serializeDiagram(doc)));
  assert.deepEqual(restored, doc);
  const extra = { ...doc, script: 'alert(1)' };
  assert.equal(Object.hasOwn(validateDiagram(extra), 'script'), false);
});

test('rejects broken references, duplicate ids and unsupported versions', () => {
  const doc = createDiagram('flow');
  const dangling = clone(doc); dangling.edges[0].target = 'missing';
  assert.throws(() => validateDiagram(dangling), /不存在/);
  const duplicate = clone(doc); duplicate.nodes[1].id = duplicate.nodes[0].id;
  assert.throws(() => validateDiagram(duplicate), /重复/);
  assert.throws(() => validateDiagram({ ...doc, version: 9 }), /版本/);
});

test('rejects geometry overflow, excessive documents and injected colors', () => {
  const doc = createDiagram('flow');
  for (const bad of [NaN, Infinity, 100001, '12']) {
    const copy = clone(doc); copy.nodes[0].x = bad;
    assert.throws(() => validateDiagram(copy), /横坐标/);
  }
  const injection = clone(doc); injection.nodes[0].fill = 'red"/><script/>';
  assert.throws(() => validateDiagram(injection), /颜色/);
  assert.throws(() => validateDiagram({ ...doc, nodes: Array(1001).fill(doc.nodes[0]) }), /最多/);
});

test('SVG escapes user text and stays self-contained', () => {
  const doc = createDiagram('blank');
  doc.name = '<script>"hello"</script>';
  doc.nodes.push(createNode('rect', -50, 100, { label: '<img onerror="x"> & hi' }));
  const svg = diagramToSvg(doc);
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(svg.includes('&lt;img'));
  assert.equal(svg.includes('<script>'), false);
  assert.equal(svg.includes('foreignObject'), false);
  assert.match(svg, /viewBox="-114 36 296 192"/);
});

test('SVG wraps long Chinese labels and preserves explicit line breaks', () => {
  const doc = createDiagram('blank');
  doc.nodes.push(createNode('rect', 0, 0, { label: '第一行\n第二行' }));
  const svg = diagramToSvg(doc);
  assert.equal((svg.match(/<tspan/g) || []).length, 2);
});

test('embedded SVG previews do not share marker or title ids', () => {
  const doc = createDiagram('flow');
  const ids = svg => [...svg.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
  const a = ids(diagramToSvg(doc)), b = ids(diagramToSvg(doc));
  assert.ok(a.length > 1);
  assert.equal(a.some(id => b.includes(id)), false);
});

test('port geometry attaches to the chosen sides', () => {
  const a = createNode('rect', 10, 20, { w: 100, h: 60 });
  const b = createNode('rect', 300, 200, { w: 100, h: 60 });
  const edge = createEdge(a.id, b.id, { sourceSide: 'right', targetSide: 'left' });
  const geom = edgeGeometry(edge, [a, b]);
  assert.ok(geom.d.startsWith('M 110 50'));
  assert.ok(geom.d.endsWith('L 300 230'));
  assert.ok(Number.isFinite(geom.labelX));
  const curve = edgeGeometry({ ...edge, route: 'curve' }, [a, b]);
  assert.ok(curve.d.includes(' C '));
  assert.ok(curve.d.endsWith('300 230'));
  assert.equal(edgeGeometry(edge, [a]).d, '');
});

test('facing curves stay monotonic across a narrow gap despite a large cross-axis offset', () => {
  for (const [sourceSide, targetSide, x, y, axis] of [
    ['right', 'left', 274, 500, 0], ['left', 'right', -274, 500, 0],
    ['bottom', 'top', 500, 170, 1], ['top', 'bottom', 500, -170, 1],
  ]) {
    const source = createNode('rect', 0, 0), target = createNode('rect', x, y);
    const { d } = edgeGeometry(createEdge(source.id, target.id, { sourceSide, targetSide, route: 'curve' }), [source, target]);
    const values = d.match(/-?\d+(?:\.\d+)?/g).map(Number);
    const [start, first, second, end] = [values[axis], values[2 + axis], values[4 + axis], values[6 + axis]];
    const direction = Math.sign(end - start);
    assert.ok((first - start) * direction >= 0, d);
    assert.ok((second - first) * direction >= 0, d);
    assert.ok((end - second) * direction >= 0, d);
  }
});

test('bounds include negative coordinates and all dimensions', () => {
  const nodes = [createNode('rect', -80, -40, { w: 100, h: 60 }), createNode('rect', 200, 200, { w: 100, h: 60 })];
  assert.deepEqual(diagramBounds(nodes, 20), { x: -100, y: -60, width: 420, height: 340 });
});

test('SVG bounds include a curve that bows outside the nodes', () => {
  const doc = createDiagram('blank');
  const a = createNode('rect', 0, 0), b = createNode('rect', 500, 0);
  doc.nodes = [a, b];
  doc.edges = [createEdge(a.id, b.id, { sourceSide: 'top', targetSide: 'top', route: 'curve' })];
  const viewBox = diagramToSvg(doc).match(/viewBox="([^"]+)"/)[1].split(' ').map(Number);
  assert.ok(viewBox[1] <= -180);
});

test('orthogonal routes preserve every port direction without crossing endpoint nodes', () => {
  const sides = ['top', 'right', 'bottom', 'left'];
  const vectors = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };
  const source = createNode('rect', 0, 0, { w: 168, h: 64 });
  for (const [x, y] of [[400, 100], [-400, 100], [400, -200], [-400, -200], [0, 200], [400, 0], [180, 0], [0, 74]]) {
    const target = createNode('rect', x, y, { w: 168, h: 64 });
    for (const sourceSide of sides) for (const targetSide of sides) {
      const context = `${sourceSide} to ${targetSide} with target ${x},${y}`;
      const geometry = edgeGeometry(createEdge(source.id, target.id, { sourceSide, targetSide }), [source, target]);
      const numbers = geometry.d.match(/-?\d+(?:\.\d+)?/g).map(Number);
      const points = [];
      for (let i = 0; i < numbers.length; i += 2) points.push({ x: numbers[i], y: numbers[i + 1] });
      const a = points[0], first = points[1], b = points.at(-1), last = points.at(-2);
      const [ax, ay] = vectors[sourceSide], [bx, by] = vectors[targetSide];
      assert.ok((first.x - a.x) * ax + (first.y - a.y) * ay > 0, context);
      assert.ok((last.x - b.x) * bx + (last.y - b.y) * by > 0, context);
      for (let i = 1; i < points.length; i++) for (const node of [source, target]) {
        const p = points[i - 1], q = points[i];
        const crossing = p.x === q.x
          ? p.x > node.x && p.x < node.x + node.w && Math.max(p.y, q.y) > node.y && Math.min(p.y, q.y) < node.y + node.h
          : p.y > node.y && p.y < node.y + node.h && Math.max(p.x, q.x) > node.x && Math.min(p.x, q.x) < node.x + node.w;
        assert.equal(crossing, false, context + ': ' + geometry.d);
      }
    }
  }
});
