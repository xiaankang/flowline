import test from 'node:test';
import assert from 'node:assert/strict';
import { dragConnectorPoint } from '../dist/connector-routing.js';
import { createDiagram, createNode, createEdge, clone, edgeGeometry, edgeGeometries, validateDiagram, diagramToSvg } from '../dist/model.js';
import { createCollabDocument, materializeCollabDocument, applyDiagramDiff } from '../dist/collab-model.js';

test('dragging a line midpoint creates one bend at the dragged point on both axes', () => {
  for (const points of [
    [{ x: 10, y: 20 }, { x: 210, y: 20 }],
    [{ x: 30, y: 10 }, { x: 30, y: 210 }],
    [{ x: 10, y: 20 }, { x: 210, y: 120 }]
  ]) {
    const before = structuredClone(points);
    const moved = dragConnectorPoint(points, { segment: 0 }, { x: 37, y: -41 });
    assert.equal(moved.length, 3);
    assert.deepEqual(moved[1], { x: (points[0].x + points[1].x) / 2 + 37, y: (points[0].y + points[1].y) / 2 - 41 });
    assert.deepEqual(moved[0], points[0]);
    assert.deepEqual(moved.at(-1), points.at(-1));
    assert.deepEqual(points, before);
  }
});

test('editing a middle segment or existing bend leaves all unrelated bends fixed', () => {
  const points = [{ x: 0, y: 0 }, { x: 80, y: 0 }, { x: 80, y: 120 }, { x: 200, y: 120 }];
  assert.deepEqual(dragConnectorPoint(points, { segment: 1 }, { x: 33, y: 27 }), [points[0], points[1], { x: 113, y: 87 }, points[2], points[3]]);
  assert.deepEqual(dragConnectorPoint(points, { index: 0 }, { x: 30, y: -20 }), [points[0], { x: 110, y: -20 }, points[2], points[3]]);
  const first = dragConnectorPoint(points, { segment: 1 }, { x: 3, y: 2 });
  const last = dragConnectorPoint(points, { segment: 1 }, { x: 33, y: 27 });
  assert.equal(first.length, last.length, 'one gesture must not accumulate points');
  assert.deepEqual(dragConnectorPoint(points, { segment: 1, preserveBends: false }, { x: 33, y: 27 }), [points[0], { x: 113, y: 87 }, points.at(-1)]);
  assert.deepEqual(dragConnectorPoint(points, { index: 0, preserveBends: false }, { x: 30, y: -20 }), [points[0], { x: 110, y: -20 }, points.at(-1)]);
});

test('a curved line handle uses its actual on-path origin and bend coordinates stay bounded', () => {
  const points = [{ x: 0, y: 0 }, { x: 200, y: 200 }];
  assert.deepEqual(dragConnectorPoint(points, { segment: 0, origin: { x: 125, y: 75 } }, { x: 4, y: -6 }), [points[0], { x: 129, y: 69 }, points[1]]);
  assert.deepEqual(dragConnectorPoint(points, { segment: 0 }, { x: 200000, y: -200000 })[1], { x: 100000, y: -100000 });
  const full = Array.from({ length: 66 }, (_, i) => ({ x: i, y: i * 2 }));
  assert.equal(dragConnectorPoint(full, { segment: 0 }, { x: 3, y: 2 }), null);
  assert.equal(dragConnectorPoint(full, { index: 20 }, { x: 3, y: 2 }).length, 66);
  assert.equal(dragConnectorPoint(points, { index: 0 }, { x: 3, y: 2 }), null);
});

test('a dragged bend remains on the rendered path after save and collaboration roundtrip without changing line style', () => {
  const base = createDiagram('blank');
  base.nodes = [createNode('rect', 0, 0, { id: 'a' }), createNode('rect', 480, 0, { id: 'b' })];
  base.edges = [createEdge('a', 'b', { id: 'edge', sourceSide: 'right', targetSide: 'left', route: 'orthogonal', style: 'dashed', color: '#4263eb', endArrow: 'open', autoRoute: true })];
  const next = clone(base), points = edgeGeometry(base.edges[0], base.nodes).points;
  const moved = dragConnectorPoint(points, { segment: 0 }, { x: 25, y: -65 });
  next.edges[0].waypoints = moved.slice(1, -1);
  next.edges[0].autoRoute = false;
  const saved = validateDiagram(JSON.parse(JSON.stringify(next)));
  assert.deepEqual(edgeGeometry(saved.edges[0], saved.nodes).points, moved);
  assert.ok(diagramToSvg(saved).includes(edgeGeometry(saved.edges[0], saved.nodes).d));
  for (const key of ['style', 'color', 'route', 'lineWidth', 'startArrow', 'endArrow']) assert.equal(saved.edges[0][key], base.edges[0][key]);
  const shared = createCollabDocument(base);
  try {
    applyDiagramDiff(shared, base, saved, {});
    assert.deepEqual(materializeCollabDocument(shared).edges, saved.edges);
    applyDiagramDiff(shared, saved, base, {});
    assert.deepEqual(materializeCollabDocument(shared).edges, base.edges);
  } finally { shared.destroy(); }
});

function curveFixture() {
  const doc = createDiagram('blank');
  doc.nodes = [createNode('rect', 0, 0, { id: 'a' }), createNode('rect', 480, 120, { id: 'b' })];
  doc.edges = [createEdge('a', 'b', { id: 'e', route: 'curve', sourceSide: 'right', targetSide: 'top', style: 'dashed', lineJump: true })];
  return doc;
}

test('unedited curves keep their original path and expose the real curve midpoint independently of label offsets', () => {
  const doc = curveFixture(), edge = doc.edges[0], geometry = edgeGeometry(edge, doc.nodes);
  assert.equal(geometry.d, 'M 168 32 C 348 32 564 -60 564 120');
  assert.deepEqual(geometry.segmentHandles, [{ x: 433.5, y: 8.5 }]);
  assert.deepEqual(geometry.editPoints, [{ x: 168, y: 32 }, { x: 564, y: 120 }]);
  assert.equal(geometry.points, undefined, 'a curve must not advertise straight segments to line-jump routing');
  edge.labelOffsetX = 50; edge.labelOffsetY = -90;
  const offset = edgeGeometry(edge, doc.nodes);
  assert.deepEqual(offset.segmentHandles, geometry.segmentHandles);
  assert.equal(offset.d, geometry.d);
});

test('dragging a curve midpoint keeps it curved and makes it pass through the grabbed point after reload and collaborative synchronization', () => {
  const base = curveFixture(), before = edgeGeometry(base.edges[0], base.nodes), next = clone(base);
  const points = dragConnectorPoint(before.editPoints, { segment: 0, origin: before.segmentHandles[0] }, { x: 37, y: 55 });
  next.edges[0].waypoints = points.slice(1, -1);
  next.edges[0].autoRoute = false;
  const saved = validateDiagram(JSON.parse(JSON.stringify(next)));
  const geometry = edgeGeometry(saved.edges[0], saved.nodes);
  assert.deepEqual(saved.edges[0].waypoints, [{ x: 470.5, y: 63.5 }]);
  assert.deepEqual(geometry.editPoints, points);
  assert.equal((geometry.d.match(/ C /g) || []).length, 2);
  assert.match(geometry.d, / 470\.5 63\.5 C /, 'the dragged knot must be a point on the curve, not a detached Bezier control arm');
  assert.equal(geometry.points, undefined);
  assert.equal(edgeGeometries(saved)[0].d, geometry.d, 'line jumps must not replace a curved path with its chords');
  assert.ok(diagramToSvg(saved).includes(geometry.d));
  assert.equal(saved.edges[0].style, 'dashed');
  assert.equal(saved.edges[0].route, 'curve');
  const shared = createCollabDocument(base);
  try {
    applyDiagramDiff(shared, base, saved, {});
    const remote = materializeCollabDocument(shared);
    assert.equal(edgeGeometry(remote.edges[0], remote.nodes).d, geometry.d);
    applyDiagramDiff(shared, remote, base, {});
    assert.equal(edgeGeometry(materializeCollabDocument(shared).edges[0], base.nodes).d, before.d);
  } finally { shared.destroy(); }
});

test('each editable curve segment exposes an on-curve insertion point and existing knots still move independently', () => {
  const doc = curveFixture(), edge = doc.edges[0];
  edge.waypoints = [{ x: 260, y: 160 }, { x: 400, y: 90 }];
  const geometry = edgeGeometry(edge, doc.nodes);
  const numbers = geometry.d.match(/-?\d+(?:\.\d+)?/g).map(Number);
  let previous = { x: numbers[0], y: numbers[1] };
  for (let i = 0; i < geometry.segmentHandles.length; i++) {
    const [cx, cy, dx, dy, bx, by] = numbers.slice(2 + i * 6, 8 + i * 6);
    const expected = { x: (previous.x + 3 * cx + 3 * dx + bx) / 8, y: (previous.y + 3 * cy + 3 * dy + by) / 8 };
    assert.ok(Math.abs(geometry.segmentHandles[i].x - expected.x) < 0.01);
    assert.ok(Math.abs(geometry.segmentHandles[i].y - expected.y) < 0.01);
    previous = { x: bx, y: by };
  }
  const moved = dragConnectorPoint(geometry.editPoints, { index: 0 }, { x: 25, y: -15 });
  assert.deepEqual(moved[1], { x: 285, y: 145 });
  assert.deepEqual(moved[2], edge.waypoints[1]);
  edge.waypoints = moved.slice(1, -1);
  assert.match(edgeGeometry(edge, doc.nodes).d, / 285 145 C /);
});
