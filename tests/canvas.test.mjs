import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from '@xmldom/xmldom';
import { DiagramCanvas } from '../dist/canvas.js';
import { SHAPES, createDiagram, createNode, createEdge, nodeAnchor, edgeGeometry, edgeAppearance, validateDiagram } from '../dist/model.js';

function harness(t) {
  const source = createNode('rect', 0, 100, { id: 'source' });
  const target = createNode('rect', 400, 100, { id: 'target' });
  const canvas = Object.create(DiagramCanvas.prototype);
  Object.assign(canvas, { doc: { ...createDiagram('blank'), nodes: [source, target] }, selectedNodes: new Set([source.id]), selectedEdges: new Set(), viewport: { x: 0, y: 0, zoom: 1 }, tool: 'select', space: false, action: null, pendingConnection: null, lastClick: null, preferences: { hoverConnect: true, smartGuides: true, grid: true }, hover: null, hoverTimer: null, hoverFrame: null, guides: [], formatPainter: null, lastPointer: null, pointer: { x: 168, y: 132 }, markerId: 'test-arrow' });
  const events = { changes: 0, edits: [], quick: [], painted: [], context: [] };
  canvas.callbacks = { onChange: () => events.changes++, onEdit: item => events.edits.push(item), onQuickAdd: item => events.quick.push(item), onFormatPainted: item => events.painted.push(item), onContextMenu: item => events.context.push(item) };
  let hit;
  const nodeHit = id => ({ closest: selector => selector === '[data-node-id]' ? { getAttribute: () => id } : null, hasAttribute: () => false, getAttribute: () => null });
  const portHit = (id, side) => ({ closest: selector => selector === '[data-port][data-owner]' ? hit : selector === '[data-node-id]' ? { getAttribute: () => id } : null, hasAttribute: key => key === 'data-port', getAttribute: key => key === 'data-owner' ? id : key === 'data-port' ? side : null });
  hit = portHit(source.id, 'right');
  canvas.svg = { style: {}, contains: target => !!target, focus() {}, setAttribute() {}, setPointerCapture() {}, releasePointerCapture() {}, querySelector: () => ({ setAttribute() {} }), getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }) };
  canvas.render = () => {};
  const original = { document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  globalThis.document = { hidden: false, querySelector: () => null, elementFromPoint: () => hit };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  t.after(() => { canvas.cancelHover(false); for (const [key, value] of Object.entries(original)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; } });
  const move = (extra = {}) => ({ pointerType: 'mouse', buttons: 0, pointerId: 1, clientX: 168, clientY: 132, ...extra });
  const click = (extra = {}) => ({ ...move(), button: 0, target: hit, preventDefault() {}, timeStamp: 1000, ...extra });
  return { canvas, source, target, events, move, click, leave: () => { hit = null; }, background: () => { hit = { closest: () => null, hasAttribute: () => false }; }, port: (id = source.id, side = 'right') => { hit = portHit(id, side); }, node: id => { hit = nodeHit(id); }, resize: (id, handle='se') => { hit = { ...nodeHit(id), hasAttribute: key => key === 'data-resize', getAttribute: key => key === 'data-resize' ? id : key === 'data-resize-handle' ? handle : null }; }, modal: () => { globalThis.document.querySelector = () => ({}); } };
}

test('hover creates one edge only after 700ms, preserves source selection, and never skips an already connected nearest node', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), c = h.canvas;
  c.doc.nodes.push(createNode('rect', 700, 100, { id: 'farther' }));
  c.trackHover(h.move());
  assert.equal(c.hover.candidate.nodeId, 'target');
  assert.match(c.hoverMarkup(), /停留连接 · 点击立即连接/);
  t.mock.timers.tick(699); assert.equal(c.doc.edges.length, 0);
  t.mock.timers.tick(1); assert.equal(c.doc.edges.length, 1); assert.equal(h.events.changes, 1);
  assert.deepEqual(c.getSelection().nodes, ['source']);
  c.trackHover(h.move()); t.mock.timers.tick(1000); assert.equal(c.doc.edges.length, 1);
  h.leave(); c.trackHover(h.move()); h.port(); c.trackHover(h.move()); t.mock.timers.tick(1000);
  assert.equal(c.hover.candidate.nodeId, 'target'); assert.equal(c.doc.edges.length, 1);
});

test('leaving, modal appearance and document switch each cancel pending automatic connections', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), c = h.canvas;
  c.trackHover(h.move()); t.mock.timers.tick(300); h.leave(); c.trackHover(h.move()); t.mock.timers.tick(700);
  assert.equal(c.doc.edges.length, 0);
  h.port(); c.trackHover(h.move()); h.modal(); t.mock.timers.tick(700); assert.equal(c.doc.edges.length, 0);
  globalThis.document.querySelector = () => null;
  c.trackHover(h.move()); const previous = c.doc; c.setDocument(createDiagram('blank')); t.mock.timers.tick(700);
  assert.equal(previous.edges.length, 0); assert.equal(c.doc.edges.length, 0);
});

test('hover disabled still previews and clicks connect; empty direction requests quick add without creating content', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), c = h.canvas;
  c.setPreferences({ hoverConnect: false }); c.trackHover(h.move());
  assert.equal(c.hover.candidate.nodeId, 'target'); t.mock.timers.tick(1000); assert.equal(c.doc.edges.length, 0);
  c.pointerDown(h.click()); c.pointerUp(h.click()); assert.equal(c.doc.edges.length, 1); assert.equal(h.events.changes, 1);
  h.port('source', 'left'); c.pointerDown(h.click()); c.pointerUp(h.click());
  assert.equal(h.events.quick.length, 1); assert.equal(h.events.quick[0].side, 'left'); assert.equal(c.doc.nodes.length, 2);
});

test('format painter copies style only and commits exactly once', t => {
  const h = harness(t), c = h.canvas;
  const before = { shape: h.target.shape, label: h.target.label, x: h.target.x, y: h.target.y, w: h.target.w, h: h.target.h };
  c.setFormatPainter({ fill: '#abcdef', stroke: '#123456', textColor: '#223344', fontSize: 22, bold: true, shape: 'diamond', label: 'must not copy', x: 900 });
  h.node('target'); c.pointerDown(h.click());
  for (const [key, value] of Object.entries(before)) assert.equal(h.target[key], value);
  assert.equal(h.target.fill, '#abcdef'); assert.equal(h.target.fontSize, 22); assert.equal(h.events.changes, 1); assert.equal(h.events.painted.length, 1); assert.equal(c.getFormatPainter(), null);
  assert.doesNotThrow(() => validateDiagram(c.doc));
});

test('smart guides snap one gesture, Alt bypasses both snap systems, cancellation restores coordinates', t => {
  const h = harness(t), c = h.canvas;
  c.action = { type: 'drag', pointerId: 1, start: { x: 0, y: 0 }, origins: [{ id: 'source', x: 0, y: 100 }], moved: false };
  c.pointerMove(h.move({ clientX: 398, clientY: 90 }));
  assert.equal(h.source.x, 400); assert.ok(c.guides.some(g => g.axis === 'x'));
  c.pointerMove(h.move({ clientX: 398, clientY: 91, altKey: true }));
  assert.equal(h.source.x, 398); assert.equal(h.source.y, 191); assert.equal(c.guides.length, 0);
  c.cancelAction(); assert.equal(h.source.x, 0); assert.equal(h.source.y, 100); assert.equal(h.events.changes, 0);
});

test('Shift click toggles selection only after release and tiny pointer movement remains a click', t => {
  const h = harness(t), c = h.canvas; h.node('source');
  c.pointerDown(h.click({ clientX: 0, clientY: 0, shiftKey: true }));
  assert.deepEqual(c.getSelection().nodes, ['source']); assert.equal(c.action.type, 'drag');
  c.pointerMove(h.move({ clientX: 2, clientY: 1, shiftKey: true }));
  c.pointerUp(h.click({ clientX: 2, clientY: 1, shiftKey: true }));
  assert.deepEqual(c.getSelection().nodes, []); assert.equal(h.events.changes, 0);
  c.setSelection(['source']); h.node('target');
  c.pointerDown(h.click({ shiftKey: true })); c.pointerUp(h.click({ shiftKey: false }));
  assert.deepEqual(c.getSelection().nodes, ['source', 'target']); assert.equal(h.events.edits.length, 0);
});

test('Shift group drag locks the initial dominant axis until released, preserves spacing and commits once', t => {
  const h = harness(t), c = h.canvas; h.source.y = 103; h.target.y = 116;
  c.setSelection(['source', 'target']); h.node('source');
  c.pointerDown(h.click({ clientX: 0, clientY: 0, shiftKey: true }));
  c.pointerMove(h.move({ clientX: 18, clientY: 6, shiftKey: true }));
  assert.equal(h.source.x, 20); assert.equal(h.source.y, 103); assert.equal(h.target.x, 420); assert.equal(h.target.y, 116);
  c.pointerMove(h.move({ clientX: 25, clientY: 80, shiftKey: true, altKey: true }));
  assert.equal(h.source.x, 25); assert.equal(h.source.y, 103, 'crossing the diagonal does not flip a locked drag');
  c.pointerMove(h.move({ clientX: 25, clientY: 80, shiftKey: false, altKey: true }));
  assert.equal(h.source.y, 183, 'releasing Shift restores free movement');
  c.pointerMove(h.move({ clientX: 25, clientY: 85, shiftKey: true, altKey: true }));
  assert.equal(h.source.x, 0); assert.equal(h.source.y, 188, 'a new Shift press can choose the other axis');
  assert.equal(h.target.x - h.source.x, 400); assert.equal(h.target.y - h.source.y, 13);
  assert.equal(h.events.changes, 0, 'pointer moves do not add history entries');
  c.pointerUp(h.click({ clientX: 25, clientY: 85, shiftKey: true }));
  c.pointerUp(h.click());
  assert.equal(h.events.changes, 1); assert.deepEqual(c.getSelection().nodes, ['source', 'target']);
});

test('Shift constraints override perpendicular snapping and grid while Alt clears the sticky snap', t => {
  const h = harness(t), c = h.canvas; h.source.y = 103; h.target.y = 108; h.node('source');
  c.pointerDown(h.click({ clientX: 0, clientY: 0, shiftKey: true }));
  c.pointerMove(h.move({ clientX: 392, clientY: 10, shiftKey: true }));
  assert.equal(h.source.x, 400); assert.equal(h.source.y, 103); assert.ok(c.guides.every(guide => guide.axis === 'x'));
  c.pointerMove(h.move({ clientX: 409, clientY: 20, shiftKey: true }));
  assert.equal(h.source.x, 400, 'within the thirteen-pixel release area');
  c.pointerMove(h.move({ clientX: 397, clientY: 15, shiftKey: true, altKey: true }));
  assert.equal(h.source.x, 397); assert.equal(h.source.y, 103); assert.equal(c.guides.length, 0);
  c.pointerMove(h.move({ clientX: 409, clientY: 20, shiftKey: true }));
  assert.equal(h.source.x, 410, 'Alt removed the retained target, so normal grid movement resumes');
  c.cancelAction(); assert.equal(h.source.x, 0); assert.equal(h.source.y, 103); assert.equal(h.events.changes, 0);
});

test('capture and release distances stay constant in screen pixels at different zoom levels', t => {
  const h = harness(t), c = h.canvas; c.preferences.grid = false; h.node('source');
  for (const zoom of [.25, 4]) {
    c.viewport.zoom = zoom;
    c.pointerDown(h.click({ clientX: 0, clientY: 0 }));
    c.pointerMove(h.move({ clientX: 400 * zoom - 8, clientY: 0 }));
    assert.equal(h.source.x, 400);
    c.pointerMove(h.move({ clientX: 400 * zoom + 12, clientY: 0 }));
    assert.equal(h.source.x, 400);
    c.pointerMove(h.move({ clientX: 400 * zoom + 14, clientY: 0 }));
    assert.notEqual(h.source.x, 400);
    c.cancelAction(); assert.equal(h.source.x, 0);
  }
});

test('cancel, read-only transition and a drag returning to its origin do not add undo entries', t => {
  const h = harness(t), c = h.canvas; c.setSelection(['source', 'target']); h.node('source');
  const begin = () => c.pointerDown(h.click({ clientX: 0, clientY: 0, shiftKey: true }));
  begin(); c.pointerMove(h.move({ clientX: 100, clientY: 2, shiftKey: true, altKey: true }));
  c.suspendInteractions();
  assert.equal(h.source.x, 0); assert.equal(h.target.x, 400); assert.equal(c.action, null); assert.equal(c.guides.length, 0);
  begin(); c.pointerMove(h.move({ clientX: 100, clientY: 2, shiftKey: true, altKey: true })); c.setReadOnly(true);
  assert.equal(h.source.x, 0); assert.equal(h.target.x, 400); assert.equal(h.events.changes, 0);
  c.setReadOnly(false); begin();
  c.pointerMove(h.move({ clientX: 100, clientY: 2, shiftKey: true, altKey: true }));
  c.pointerMove(h.move({ clientX: 0, clientY: 0, shiftKey: true, altKey: true })); c.pointerUp(h.click({ shiftKey: true }));
  assert.equal(h.events.changes, 0); assert.deepEqual(c.getSelection().nodes, ['source', 'target']);
});

test('group movement at world bounds preserves relative positions instead of compressing the group', t => {
  const h = harness(t), c = h.canvas; h.source.x = 99900; h.target.x = 99980;
  c.setSelection(['source', 'target']); h.node('source');
  c.pointerDown(h.click({ clientX: 0, clientY: 0 })); c.pointerMove(h.move({ clientX: 200, clientY: 0, altKey: true }));
  assert.equal(h.source.x, 99920); assert.equal(h.target.x, 100000);
  c.pointerUp(h.click()); assert.equal(h.events.changes, 1);
});

test('alignment lines, endpoints and passive feedback retain screen size and stay inside the viewport', t => {
  const h = harness(t), c = h.canvas;
  c.action = { type: 'drag', moved: true, axisLock: 'x' };
  c.guides = [{ axis: 'x', value: 400, from: 80, to: 220 }];
  c.pointer = { x: 100000, y: 100000 };
  for (const zoom of [.25, 4]) {
    c.viewport.zoom = zoom;
    const svg = c.alignmentMarkup();
    assert.ok(svg.includes(`stroke-width="${1.5 / zoom}"`));
    assert.ok(svg.includes(`r="${2.5 / zoom}"`));
    assert.ok(svg.includes(`scale(${1 / zoom})`));
    assert.match(svg, /已对齐 · 水平移动/); assert.match(svg, /pointer-events="none"/);
    const position = svg.match(/data-drag-feedback="true" transform="translate\(([^,]+),([^\)]+)\)/);
    assert.ok(Number(position[1]) * zoom >= 12 && Number(position[1]) * zoom < 900);
    assert.equal(Number(position[2]) * zoom, 764);
  }
  c.action = null; c.guides = []; assert.equal(c.alignmentMarkup(), '');
});

test('context menu retains multiselection and manual double click remains single edit', t => {
  const h = harness(t), c = h.canvas;
  c.setSelection(['source', 'target']); h.node('target'); c.contextMenu(h.click());
  assert.deepEqual(h.events.context[0].selection.nodes, ['source', 'target']);
  c.completeClick({ type: 'node', id: 'target' }, { timeStamp: 1000, clientX: 400, clientY: 100 });
  c.completeClick({ type: 'node', id: 'target' }, { timeStamp: 1100, clientX: 400, clientY: 100 });
  assert.equal(h.events.edits.length, 1);
});


test('editing focus and overlay menus prevent hover from starting or completing', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), c = h.canvas;
  globalThis.document.activeElement = { closest: () => ({}) };
  c.trackHover(h.move()); assert.equal(c.hover, null);
  globalThis.document.activeElement = null; c.trackHover(h.move());
  assert.ok(c.hover);
  globalThis.document.activeElement = { closest: () => ({}) };
  t.mock.timers.tick(700); assert.equal(c.doc.edges.length, 0); assert.equal(c.hover, null);
  globalThis.document.activeElement = null;
  globalThis.document.querySelector = selector => selector.includes('.floating-menu') ? {} : null;
  c.trackHover(h.move()); assert.equal(c.hover, null);
});

test('straight styled edges render both colored markers and retain their line width when selected', t => {
  const h = harness(t), c = h.canvas;
  const edge = createEdge(h.source.id, h.target.id, { route: 'straight', sourceSide: 'right', targetSide: 'left', color: '#b64d79', style: 'dashdot', lineWidth: 4, startArrow: 'diamond', endArrow: 'open' });
  c.doc.edges = [edge];
  const markup = () => { DiagramCanvas.prototype.render.call(c); return c.svg.innerHTML; };
  let svg = markup();
  assert.ok(svg.includes(`d="${edgeGeometry(edge, c.doc.nodes).d}"`));
  assert.match(svg, /marker-start="url\(#test-arrow-edge-0-start\)"/);
  assert.match(svg, /marker-end="url\(#test-arrow-edge-0-end\)"/);
  for (const side of ['start', 'end']) {
    const marker = svg.match(new RegExp(`<marker[^>]*id="test-arrow-edge-0-${side}"[\\s\\S]*?<\\/marker>`));
    assert.ok(marker); assert.match(marker[0], /#b64d79/); assert.ok(!marker[0].includes('context-stroke'));
  }
  const appearance = edgeAppearance(edge, 'flow');
  assert.ok(svg.includes(`stroke-dasharray="${Array.isArray(appearance.dashArray) ? appearance.dashArray.join(' ') : appearance.dashArray}"`));
  assert.match(svg, /data-edge-line="true"[^>]*stroke-width="4"/);
  c.selectedEdges.add(edge.id); svg = markup();
  assert.match(svg, /data-edge-line="true"[^>]*stroke="#6366f1"[^>]*stroke-width="5"/);
  assert.ok(!svg.includes('#b64d79'));
});

test('mind edges respect automatic no-arrow defaults and explicit two-ended arrows', t => {
  const h = harness(t), c = h.canvas; c.doc.kind = 'mind';
  const edge = createEdge(h.source.id, h.target.id, { route: 'curve', startArrow: 'auto', endArrow: 'auto' });
  c.doc.edges = [edge]; DiagramCanvas.prototype.render.call(c);
  assert.ok(!c.svg.innerHTML.includes('marker-start=')); assert.ok(!c.svg.innerHTML.includes('marker-end='));
  Object.assign(edge, { startArrow: 'circle', endArrow: 'triangle', style: 'dotted', lineWidth: 3 });
  DiagramCanvas.prototype.render.call(c);
  assert.match(c.svg.innerHTML, /marker-start="url\(#test-arrow-edge-0-start\)"/);
  assert.match(c.svg.innerHTML, /marker-end="url\(#test-arrow-edge-0-end\)"/);
});

test('all registered shapes can be dropped and commit exactly once with a valid independent node', t => {
  const h = harness(t), c = h.canvas;
  for (const shape of SHAPES) {
    const count = c.doc.nodes.length, changes = h.events.changes;
    c.drop({ dataTransfer: { getData: () => shape }, clientX: 500, clientY: 400, preventDefault() {} });
    assert.equal(c.doc.nodes.length, count + 1); assert.equal(c.doc.nodes.at(-1).shape, shape);
    assert.deepEqual(c.getSelection().nodes, [c.doc.nodes.at(-1).id]); assert.equal(h.events.changes, changes + 1);
    assert.doesNotThrow(() => validateDiagram(c.doc));
  }
  const count = c.doc.nodes.length;
  c.drop({ dataTransfer: { getData: () => '<script>' }, clientX: 0, clientY: 0, preventDefault() {} });
  assert.equal(c.doc.nodes.length, count);
});

test('ports sit outside the selection frame while connections keep the real shape anchors', t => {
  const h = harness(t), c = h.canvas;
  const node = SHAPES.map(shape => createNode(shape, 100, 100, { id: 'shaped', w: 200, h: 120 })).find(node => {
    const left = nodeAnchor(node, 'left'); return left.x !== node.x || left.y !== node.y + node.h / 2;
  });
  assert.ok(node, 'At least one nonrectangular shape must have a contour anchor');
  c.doc.nodes = [node, h.target]; c.selectedNodes = new Set([node.id]);
  DiagramCanvas.prototype.render.call(c);
  const anchor = nodeAnchor(node, 'left');
  assert.ok(c.svg.innerHTML.includes(`data-port="left" data-owner="${node.id}" transform="translate(-26,${anchor.y - node.y}) scale(1)"`));
  assert.equal(c.nearestSide(node, anchor), 'left');
  c.pointer = { x: -100, y: anchor.y }; c.setConnectionDefaults({ route: 'straight', startArrow: 'open', endArrow: 'circle' });
  const preview = c.connectionPreview({ nodeId: node.id, side: 'left' });
  const pathNumbers = preview.geometry.d.match(/[-+]?(?:\d*\.\d+|\d+)(?:e[-+]?\d+)?/gi).map(Number);
  assert.ok(Math.abs(pathNumbers[0] - anchor.x) < .001); assert.ok(Math.abs(pathNumbers[1] - anchor.y) < .001);
  c.pendingConnection = { nodeId: node.id, side: 'left' }; DiagramCanvas.prototype.render.call(c);
  assert.ok(c.svg.innerHTML.includes(`data-connection-preview="true" d="${preview.geometry.d}"`));
  assert.match(c.svg.innerHTML, /marker-start="url\(#test-arrow-preview-start\)"/);
});

test('connection presets affect manual and hover links without allowing endpoint overrides or duplicate undo', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(t), c = h.canvas;
  const preset = { route: 'straight', style: 'dotted', color: '#123456', lineWidth: 5, startArrow: 'diamond', endArrow: 'open', source: 'wrong', sourceSide: 'top', targetSide: 'bottom', id: 'wrong' };
  c.setConnectionDefaults(preset); const snapshot = c.getConnectionDefaults(); snapshot.route = 'curve';
  assert.equal(c.getConnectionDefaults().route, 'straight'); assert.equal(c.getConnectionDefaults().source, undefined);
  c.trackHover(h.move()); assert.match(c.hoverMarkup(), /marker-start="url\(#test-arrow-preview-start\)"/);
  t.mock.timers.tick(700); assert.equal(h.events.changes, 1); assert.equal(c.doc.edges.length, 1);
  let edge = c.doc.edges[0];
  for (const key of ['route', 'style', 'color', 'lineWidth', 'startArrow', 'endArrow']) assert.equal(edge[key], preset[key]);
  assert.equal(edge.source, h.source.id); assert.equal(edge.sourceSide, 'right'); assert.equal(edge.targetSide, 'left'); assert.notEqual(edge.id, 'wrong');
  t.mock.timers.tick(1400); assert.equal(h.events.changes, 1);
  c.cancelHover(); c.doc.edges = []; c.finishConnection(h.target.id, 'left', h.source.id, 'right');
  edge = c.doc.edges[0]; assert.equal(edge.source, h.target.id); assert.equal(edge.sourceSide, 'left'); assert.equal(edge.route, 'straight'); assert.equal(h.events.changes, 2);
  c.setConnectionDefaults(null); c.doc.kind = 'mind'; assert.equal(c.getConnectionDefaults().route, 'curve');
  c.doc.kind = 'flow'; assert.equal(c.getConnectionDefaults().route, 'orthogonal');
});

test('changing a connection preset cancels an unfinished drag without committing it', t => {
  const h = harness(t), c = h.canvas;
  c.action = { type: 'drag', pointerId: 1, origins: [{ id: h.source.id, x: h.source.x, y: h.source.y }], moved: true };
  h.source.x += 200;
  c.setConnectionDefaults({ route: 'straight' });
  assert.equal(h.source.x, 0); assert.equal(c.action, null); assert.equal(h.events.changes, 0);
});

test('container backdrops render below edges and children, and an inner marquee selects only child shapes', t => {
  const h = harness(t), c = h.canvas;
  const backdrop = createNode('swimlane-h', -50, 0, { id: 'backdrop', w: 700, h: 400, label: '分区' });
  c.doc.nodes.push(backdrop); c.doc.edges = [createEdge(h.source.id, h.target.id)];
  c.selectedNodes = new Set([backdrop.id]); DiagramCanvas.prototype.render.call(c);
  assert.ok(c.svg.innerHTML.indexOf('data-node-id="backdrop"') < c.svg.innerHTML.indexOf('data-edge-id='));
  assert.ok(c.svg.innerHTML.indexOf('data-edge-id=') < c.svg.innerHTML.indexOf('data-node-id="source"'));
  assert.ok(c.svg.innerHTML.indexOf('canvas-container-controls') > c.svg.innerHTML.indexOf('data-node-id="source"'));
  h.background(); c.pointerDown(h.click({ clientX: -10, clientY: 80 }));
  c.pointerMove(h.move({ clientX: 180, clientY: 180 })); c.pointerUp(h.click({ clientX: 180, clientY: 180 }));
  assert.deepEqual(c.getSelection().nodes, [h.source.id]); assert.equal(h.events.changes, 0);
});

test('all backdrop bodies let pointer events through while only their title and border are hit areas', t => {
  const h = harness(t), c = h.canvas;
  for (const shape of ['container', 'swimlane-h', 'swimlane-v']) {
    const backdrop = createNode(shape, 0, 0, { id: 'backdrop', w: 700, h: 400 });
    c.doc.nodes = [backdrop, h.source]; c.selectedNodes = new Set([backdrop.id]);
    DiagramCanvas.prototype.render.call(c);
    const body = c.svg.innerHTML.match(/<rect\b[^>]*data-container-body="true"[^>]*>/)?.[0];
    const border = c.svg.innerHTML.match(/<rect\b[^>]*data-container-hit="border"[^>]*>/)?.[0];
    const title = c.svg.innerHTML.match(/<rect\b[^>]*data-container-hit="title"[^>]*>/)?.[0];
    assert.match(body, /pointer-events="none"/);
    assert.match(border, /fill="none"/); assert.match(border, /pointer-events="stroke"/);
    assert.match(title, /pointer-events="all"/);
    assert.ok(title.includes(shape === 'swimlane-v' ? 'width="48" height="400"' : 'width="700" height="40"'));
    assert.equal((c.svg.innerHTML.match(/data-container-hit=/g) || []).length, 2);
    assert.match(c.svg.innerHTML, /canvas-container-controls[^>]*pointer-events="none"/);
  }
});

test('container title drag and resizing affect only the backdrop with one completion or full rollback', t => {
  const h = harness(t), c = h.canvas;
  const backdrop = createNode('container', -50, 0, { id: 'backdrop', w: 700, h: 400 }); c.doc.nodes.push(backdrop);
  const child = { x: h.source.x, y: h.source.y, w: h.source.w, h: h.source.h };
  h.node(backdrop.id); c.pointerDown(h.click({ clientX: 20, clientY: 15 }));
  c.pointerMove(h.move({ clientX: 70, clientY: 45, altKey: true })); c.pointerUp(h.click({ clientX: 70, clientY: 45 }));
  assert.equal(backdrop.x, 0); assert.equal(backdrop.y, 30); assert.equal(h.events.changes, 1);
  assert.deepEqual({ x: h.source.x, y: h.source.y, w: h.source.w, h: h.source.h }, child);
  h.resize(backdrop.id); c.pointerDown(h.click({ clientX: 700, clientY: 430 }));
  c.pointerMove(h.move({ clientX: 800, clientY: 480 })); assert.equal(backdrop.w, 800); c.cancelAction();
  assert.equal(backdrop.w, 700); assert.equal(backdrop.h, 400); assert.equal(h.events.changes, 1);
  c.pointerDown(h.click({ clientX: 700, clientY: 430 })); c.pointerMove(h.move({ clientX: 800, clientY: 480 })); c.pointerUp(h.click({ clientX: 800, clientY: 480 }));
  assert.equal(backdrop.w, 800); assert.equal(backdrop.h, 450); assert.equal(h.events.changes, 2);
  assert.deepEqual({ x: h.source.x, y: h.source.y, w: h.source.w, h: h.source.h }, child);
});

test('viewer mode cancels active edits and prevents drag, resize, port connection, hover, drop and keyboard movement',t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=harness(t),c=h.canvas, original=JSON.stringify(c.doc);
  c.action={type:'drag',pointerId:1,origins:[{id:'source',x:0,y:100}]};h.source.x=20;
  c.setReadOnly(true);assert.equal(h.source.x,0);assert.equal(c.action,null);
  h.node('source');c.pointerDown(h.click());c.pointerMove(h.move({clientX:500,clientY:400}));c.pointerUp(h.click());
  h.resize('source');c.pointerDown(h.click());c.pointerMove(h.move({clientX:500,clientY:400}));c.pointerUp(h.click());
  h.port();c.pointerDown(h.click());c.pointerUp(h.click());c.trackHover(h.move());t.mock.timers.tick(1000);
  c.moveSelection(50,50);c.drop({...h.click(),dataTransfer:{getData:()=> 'diamond'}});c.setFormatPainter({fill:'#abcdef'});
  assert.equal(JSON.stringify(c.doc),original);assert.equal(h.events.changes,0);assert.equal(c.getFormatPainter(),null);assert.equal(c.hover,null);
  h.background();c.pointerDown(h.click());assert.equal(c.action.type,'pan');c.cancelAction();
  c.setReadOnly(false);const tools=[];c.callbacks.onToolChange=tool=>tools.push(tool);
  c.setTool('connect');h.node('source');c.pointerDown(h.click());assert.equal(c.pendingConnection.nodeId,'source');
  c.setReadOnly(true);assert.equal(c.tool,'select');assert.equal(c.pendingConnection,null);assert.equal(c.action,null);assert.deepEqual(tools,['connect','select']);
  c.setReadOnly(false);tools.length=0;c.setTool('connect');h.port();c.pointerDown(h.click());assert.equal(c.action.type,'connect');
  c.setReadOnly(true);assert.equal(c.tool,'select');assert.equal(c.pendingConnection,null);assert.equal(c.action,null);assert.deepEqual(tools,['connect','select']);
  assert.equal(h.events.changes,0);assert.equal(JSON.stringify(c.doc),original);
  c.setReadOnly(false);c.moveSelection(10,0);assert.equal(h.source.x,10);assert.equal(h.events.changes,1);
});

function fitControls(canvas, rect, top = [], bottom = []) {
  canvas.svg.getBoundingClientRect = () => rect;
  canvas.container = { closest: () => ({ querySelectorAll: selector => (selector.includes('canvas-top') ? top : bottom).map(box => ({ hidden: box.hidden, getBoundingClientRect: () => box })) }) };
}
function screenNode(canvas, node) {
  const rect = canvas.svg.getBoundingClientRect(), view = canvas.getViewport();
  return { left: rect.left + view.x + node.x * view.zoom, top: rect.top + view.y + node.y * view.zoom, right: rect.left + view.x + (node.x + node.w) * view.zoom, bottom: rect.top + view.y + (node.y + node.h) * view.zoom };
}

test('fit and node focus keep a tall flow between the floating toolbar and bottom controls', t => {
  const { canvas: c } = harness(t);
  c.doc.nodes = Array.from({ length: 9 }, (_, index) => createNode('rect', 100, index * 200, { id: `step-${index}`, w: 208, h: 84 }));
  const before = JSON.stringify(c.doc);
  fitControls(c, { left: 204, top: 124, width: 764, height: 726 }, [{ left: 320, top: 138, width: 532, height: 46 }], [{ left: 785, top: 794, width: 165, height: 39 }]);
  const check = () => {
    for (const node of c.doc.nodes) {
      const screen = screenNode(c, node);
      assert.ok(screen.top >= 184 + 16, 'node must clear the toolbar in screen pixels');
      assert.ok(screen.bottom <= 794 - 16, 'node must clear the bottom controls');
      assert.ok(screen.left >= 204 + 16 && screen.right <= 968 - 16);
    }
  };
  c.fit(); check();
  assert.equal(c.focusElements({ nodes: c.doc.nodes.map(node => node.id) }), true); check();
  assert.equal(JSON.stringify(c.doc), before);
});

test('fit respects a narrow canvas and taller controls without cropping a wide diagram', t => {
  const { canvas: c } = harness(t);
  c.doc.nodes = [-1400, 0, 1600].map((x, index) => createNode('rect', x, index * 40, { id: `step-${index}` }));
  fitControls(c, { left: 10, top: 20, width: 390, height: 500 }, [{ left: 20, top: 32, width: 370, height: 80 }], [{ left: 210, top: 460, width: 175, height: 40 }]);
  c.fit();
  for (const node of c.doc.nodes) {
    const screen = screenNode(c, node);
    assert.ok(screen.left >= 26 && screen.right <= 384);
    assert.ok(screen.top >= 128 && screen.bottom <= 444);
  }
});

test('hidden or out-of-canvas controls do not displace fitted content', t => {
  const { canvas: c } = harness(t), rect = { left: 100, top: 100, width: 1000, height: 800 };
  fitControls(c, rect); c.fit(); const plain = c.getViewport();
  fitControls(c, rect, [{ left: 100, top: 100, width: 600, height: 120, hidden: true }, { left: 1200, top: 110, width: 300, height: 80 }], [{ left: 100, top: 400, width: 0, height: 80 }]);
  c.fit(); assert.deepEqual(c.getViewport(), plain);
});

test('a diagram fitted below 20 percent stays fully visible and manual zoom does not jump in when zooming out', t => {
  const { canvas: c } = harness(t);
  c.doc.nodes = [createNode('rect', 0, 0), createNode('rect', 0, 9000)];
  fitControls(c, { left: 0, top: 0, width: 1000, height: 800 }, [{ left: 200, top: 14, width: 600, height: 46 }], [{ left: 800, top: 744, width: 180, height: 39 }]);
  c.fit(); const fitted = c.viewport.zoom;
  assert.ok(fitted < .2);
  assert.ok(screenNode(c, c.doc.nodes[0]).top >= 76);
  assert.ok(screenNode(c, c.doc.nodes[1]).bottom <= 728);
  c.setZoom(fitted * .9); assert.equal(c.viewport.zoom, fitted);
  c.setZoom(fitted * 1.2); assert.ok(c.viewport.zoom > fitted);
  c.setZoom(fitted * 1.1); assert.equal(c.viewport.zoom, fitted * 1.1);
});

test('focusing a node keeps the current zoom and whole-diagram zoom range until a different document is opened', t => {
  const { canvas: c } = harness(t);
  c.doc.nodes = [createNode('rect', 0, 0, { id: 'first' }), createNode('rect', 0, 9000, { id: 'last' })];
  c.fit(); const fitted = c.viewport.zoom;
  assert.ok(fitted < .2);
  assert.equal(c.focusElements({ nodes: ['first'] }), true);
  assert.equal(c.viewport.zoom, fitted);
  c.setZoom(fitted); assert.equal(c.viewport.zoom, fitted, 'search focus must allow zooming back out to the complete diagram');
  c.setDocument(createDiagram('blank'));
  c.setZoom(fitted); assert.equal(c.viewport.zoom, .2, 'a new document must not inherit the previous document zoom floor');
});

test('new-topic and outline focus preserve 40 and 250 percent zoom and leave already visible topics in place', t => {
  const h=harness(t),c=h.canvas;
  fitControls(c,{left:204,top:124,width:764,height:726},[{left:320,top:138,width:532,height:46}],[{left:785,top:794,width:165,height:39}]);
  c.doc.kind='mind';h.source.x=80;h.source.y=100;
  for(const zoom of [.4,2.5]){
    c.viewport={x:20,y:50,zoom};const before=c.getViewport(),documentBefore=JSON.stringify(c.doc);
    assert.equal(c.focusElements({nodes:['source']}),true);assert.deepEqual(c.getViewport(),before,'ordinary focus must not recenter visible content');
    assert.deepEqual(c.getSelection(),{nodes:['source'],edges:[]});assert.equal(JSON.stringify(c.doc),documentBefore);
    const added=createNode('rect',2400,2200,{id:`new-${zoom}`});c.doc.nodes.push(added);
    assert.equal(c.focusElements({nodes:[added.id]}),true);assert.equal(c.viewport.zoom,zoom);
    const screen=screenNode(c,added);assert.ok(screen.left>=220&&screen.right<=952);assert.ok(screen.top>=200&&screen.bottom<=778);
    const reveal=c.getViewport();c.focusElements({nodes:[added.id]});assert.deepEqual(c.getViewport(),reveal,'repeated focus must not drift');
    c.doc.nodes.pop();
  }
  assert.equal(h.events.changes,0);
});

test('topic focus pans only the clipped axis, clears toolbar occlusion, and preserves oversized-topic zoom',t=>{
  const h=harness(t),c=h.canvas;
  fitControls(c,{left:0,top:0,width:1000,height:800},[{left:200,top:14,width:600,height:46}],[{left:800,top:744,width:180,height:39}]);
  h.source.x=100;h.source.y=100;c.viewport={x:100,y:-240,zoom:2.5};
  c.focusElements({nodes:['source']});assert.equal(c.viewport.x,100);assert.equal(c.viewport.zoom,2.5);assert.equal(screenNode(c,h.source).top,76);
  h.source.x=-1000;c.focusElements({nodes:['source']});assert.equal(screenNode(c,h.source).left,16);assert.equal(screenNode(c,h.source).top,76);
  h.source.w=1000;h.source.h=900;c.focusElements({nodes:['source']});assert.equal(c.viewport.zoom,2.5);
  const screen=screenNode(c,h.source);assert.equal((screen.left+screen.right)/2,500);assert.equal((screen.top+screen.bottom)/2,(76+728)/2);
});

test('edge and multi-node search only zoom out when necessary while explicit fit may change scale',t=>{
  const h=harness(t),c=h.canvas;
  c.doc.edges=[createEdge('source','target',{id:'link'})];c.viewport={x:20,y:20,zoom:.4};const before=c.getViewport();
  c.focusElements({edges:['link']});assert.deepEqual(c.getViewport(),before);assert.deepEqual(c.getSelection(),{nodes:[],edges:['link']});
  c.viewport.zoom=2.5;c.focusElements({edges:['link']});assert.ok(c.viewport.zoom<2.5);
  for(const node of c.doc.nodes){const screen=screenNode(c,node);assert.ok(screen.left>=16&&screen.right<=984);assert.ok(screen.top>=16&&screen.bottom<=784);}
  c.viewport={x:0,y:0,zoom:.4};c.focusElements({nodes:['source'],fit:true});assert.equal(c.viewport.zoom,1,'explicit fit can enlarge a small focused topic');
  c.viewport.zoom=2.5;c.fit();assert.ok(c.viewport.zoom<=1,'fit all retains its explicit fit behavior');
  assert.equal(h.events.changes,0);
});

test('folding removes hidden descendants from rendering, fit and selection without changing document or undo', t => {
  const h = harness(t), c = h.canvas;
  c.doc.kind = 'mind'; c.doc.edges.push(createEdge('source', 'target'));
  const before = JSON.stringify(c.doc), changed = [];
  c.callbacks.onFoldChange = ids => changed.push(ids);
  c.setSelection(['target']); c.toggleBranch('source');
  assert.deepEqual(c.getSelection(), { nodes: [], edges: [] }); assert.deepEqual(changed, [['source']]);
  DiagramCanvas.prototype.render.call(c);
  assert.match(c.svg.innerHTML, /data-node-id="source"/); assert.doesNotMatch(c.svg.innerHTML, /data-node-id="target"/);
  assert.match(c.svg.innerHTML, /aria-expanded="false"/); assert.doesNotMatch(c.svg.innerHTML, /class="canvas-edge"/);
  c.setSelection(['source', 'target'], c.doc.edges.map(edge => edge.id)); assert.deepEqual(c.getSelection(), { nodes: ['source'], edges: [] });
  c.fit(); assert.equal(c.viewport.x + (h.source.x + h.source.w / 2) * c.viewport.zoom, 500);
  assert.equal(JSON.stringify(c.doc), before); assert.equal(h.events.changes, 0);
});

test('marquee, hover connection and smart snapping ignore folded nodes', t => {
  const h = harness(t), c = h.canvas;
  c.doc.kind = 'mind'; const root = createNode('rect', 400, -300, { id: 'root' });
  c.doc.nodes.push(root); c.doc.edges.push(createEdge('root', 'target')); c.setCollapsed(['root']);
  c.trackHover(h.move()); assert.equal(c.hover.candidate, null);
  c.action = { type: 'marquee', pointerId: 1, start: { x: 350, y: 50 }, initialNodes: [], originalSelection: { nodes: [], edges: [] } };
  c.pointerMove(h.move({ clientX: 650, clientY: 250 })); assert.deepEqual([...c.selectedNodes], []); c.cancelAction();
  c.preferences.grid = false; c.action = { type: 'drag', pointerId: 1, start: { x: 0, y: 0 }, origins: [{ id: 'source', x: 0, y: 100 }], moved: false };
  root.x = -500; c.pointerMove(h.move({ clientX: 398, clientY: 0 })); assert.equal(h.source.x, 398); assert.equal(c.guides.length, 0);
});

test('viewer search reveals collapsed ancestors and selects a connector without edits', t => {
  const h = harness(t), c = h.canvas;
  c.doc.kind = 'mind'; c.doc.edges.push(createEdge('source', 'target', { id: 'branch' })); c.setCollapsed(['source']); c.setReadOnly(true);
  const before = JSON.stringify(c.doc); assert.equal(c.focusElements({ edges: ['branch'] }), true);
  assert.deepEqual(c.getCollapsed(), []); assert.deepEqual(c.getSelection(), { nodes: [], edges: ['branch'] });
  assert.equal(JSON.stringify(c.doc), before); assert.equal(h.events.changes, 0);
  assert.equal(c.toggleBranch('source'), true); assert.deepEqual(c.getCollapsed(), ['source']);
});

test('selected connector controls sit above node ports and reconnect one existing edge', t => {
  const h=harness(t),c=h.canvas;
  c.doc.edges=[createEdge('source','target',{id:'edge',sourceSide:'right',targetSide:'left'})];
  const third=createNode('rect',650,300,{id:'third'});c.doc.nodes.push(third);c.selectedEdges=new Set(['edge']);c.selectedNodes.clear();
  DiagramCanvas.prototype.render.call(c);
  assert.ok(c.svg.innerHTML.lastIndexOf('data-edge-end="target"')>c.svg.innerHTML.lastIndexOf('data-port="left"'));
  const handle={closest:selector=>selector==='[data-edge-id]'?{getAttribute:()=> 'edge'}:null,hasAttribute:key=>key==='data-edge-end',getAttribute:key=>key==='data-edge-end'?'target':null};
  c.pointerDown(h.click({target:handle,clientX:400,clientY:132}));
  assert.equal(c.action.type,'edge-reconnect');
  c.pointerMove(h.move({buttons:1,clientX:650,clientY:332}));h.node('third');c.pointerUp(h.click({clientX:650,clientY:332}));
  assert.equal(c.doc.edges.length,1);assert.equal(c.doc.edges[0].id,'edge');assert.equal(c.doc.edges[0].target,'third');assert.equal(h.events.changes,1);
});

test('connector point and label drags are single undo transactions and Escape cancels geometry', t=>{
  const h=harness(t),c=h.canvas;c.doc.edges=[createEdge('source','target',{id:'edge',sourceSide:'right',targetSide:'left',waypoints:[{x:280,y:132},{x:280,y:230}]})];
  const hit=(attribute,value)=>({closest:selector=>selector==='[data-edge-id]'?{getAttribute:()=> 'edge'}:selector==='[data-edge-label]'&&attribute==='data-edge-label'?{}:null,hasAttribute:key=>key===attribute,getAttribute:key=>key===attribute?value:null});
  c.pointerDown(h.click({target:hit('data-edge-point','0'),clientX:280,clientY:132}));c.pointerMove(h.move({buttons:1,clientX:310,clientY:160}));assert.equal(c.doc.edges[0].waypoints[0].x,310);c.cancelAction();assert.deepEqual(c.doc.edges[0].waypoints[0],{x:280,y:132});assert.equal(h.events.changes,0);
  c.pointerDown(h.click({target:hit('data-edge-label','edge'),clientX:280,clientY:180}));c.pointerMove(h.move({buttons:1,clientX:300,clientY:230}));c.pointerUp(h.click({clientX:300,clientY:230}));assert.equal(c.doc.edges[0].labelOffsetX,20);assert.equal(c.doc.edges[0].labelOffsetY,50);assert.equal(h.events.changes,1);
});

test('stationary edge-label clicks edit text even when selection reveals a midpoint handle beneath it', t => {
  const h = harness(t), c = h.canvas;
  for (const secondTarget of ['data-edge-label', 'data-edge-segment', 'data-edge-point']) {
    h.events.edits.length = 0;
    c.doc.edges = [createEdge('source', 'target', { id: 'edge', label: '流转', sourceSide: 'right', targetSide: 'left' })];
    const hit = attribute => ({ closest: selector => selector === '[data-edge-id]' ? { getAttribute: () => 'edge' } : selector === '[data-edge-label]' && attribute === 'data-edge-label' ? {} : null, hasAttribute: key => key === attribute, getAttribute: key => key === attribute ? attribute === 'data-edge-label' ? 'edge' : '0' : null });
    const click = (attribute, timeStamp) => { const event = h.click({ target: hit(attribute), clientX: 280, clientY: 132, timeStamp }); c.pointerDown(event); c.pointerUp(event); };
    click('data-edge-label', 1000); click(secondTarget, 1200);
    assert.deepEqual(h.events.edits, [{ type: 'edge', id: 'edge' }], secondTarget);
    assert.equal(h.events.changes, 0); assert.equal(c.doc.edges[0].label, '流转');
  }
});

test('dragging a label or midpoint never opens the text editor or carries a double-click sequence', t => {
  const h = harness(t), c = h.canvas;
  for (const attribute of ['data-edge-label', 'data-edge-segment']) {
    h.events.changes = 0;
    c.doc.edges = [createEdge('source', 'target', { id: 'edge', label: '流转', sourceSide: 'right', targetSide: 'left' })];
    const hit = { closest: selector => selector === '[data-edge-id]' ? { getAttribute: () => 'edge' } : selector === '[data-edge-label]' && attribute === 'data-edge-label' ? {} : null, hasAttribute: key => key === attribute, getAttribute: key => key === attribute ? attribute === 'data-edge-label' ? 'edge' : '0' : null };
    c.lastClick = { type: 'edge', id: 'edge', x: 280, y: 132, time: 900 };
    c.pointerDown(h.click({ target: hit, clientX: 280, clientY: 132, timeStamp: 1000 }));
    c.pointerMove(h.move({ buttons: 1, clientX: 300, clientY: 160 }));
    c.pointerUp(h.click({ clientX: 300, clientY: 160, timeStamp: 1100 }));
    assert.deepEqual(h.events.edits, []); assert.equal(h.events.changes, 1); assert.equal(c.lastClick, null);
    if (attribute === 'data-edge-label') { assert.equal(c.doc.edges[0].labelOffsetX, 20); assert.equal(c.doc.edges[0].labelOffsetY, 28); }
    else assert.ok(c.doc.edges[0].waypoints.length);
  }
});

test('a dashed preset connection exits to selection and the next node click cannot create another edge', t => {
  const h=harness(t),c=h.canvas,tools=[],statuses=[];c.callbacks.onToolChange=tool=>tools.push(tool);c.callbacks.onStatus=status=>statuses.push(status);
  c.setConnectionDefaults({route:'straight',style:'dashed',endArrow:'open'});c.setTool('connect');
  h.node('source');c.pointerDown(h.click());assert.equal(c.pendingConnection.nodeId,'source');
  h.node('target');c.pointerDown(h.click({clientX:400}));
  assert.equal(c.doc.edges.length,1);assert.equal(c.doc.edges[0].style,'dashed');assert.equal(c.tool,'select');assert.equal(c.pendingConnection,null);
  assert.equal(statuses.at(-1),'已连接，已返回选择工具');
  assert.deepEqual(tools,['connect','select']);
  h.node('source');c.pointerDown(h.click());c.pointerUp(h.click());
  assert.deepEqual(c.getSelection().nodes,['source']);assert.equal(c.doc.edges.length,1);assert.equal(h.events.changes,1);
});

test('clicking node bodies chooses facing ports instead of the top border nearest to their centers', t => {
  const h=harness(t),c=h.canvas;
  Object.assign(h.source,{x:80,y:100,w:168,h:64});
  Object.assign(h.target,{x:480,y:100,w:156,h:52,shape:'round'});
  c.setConnectionDefaults({route:'straight',style:'dashed',endArrow:'open'});
  for(const [x,y,sourceSide,targetSide] of [[480,100,'right','left'],[-320,100,'left','right'],[80,400,'bottom','top'],[80,-250,'top','bottom']]){
    c.doc.edges=[];Object.assign(h.target,{x,y});c.setTool('connect');
    h.node('source');c.pointerDown(h.click({clientX:164,clientY:132}));
    assert.equal(c.pendingConnection.side,null);
    c.pointer={x:x+78,y:y+26};
    assert.deepEqual(c.connectionPreview(c.pendingConnection).geometry.points[0],nodeAnchor(h.source,sourceSide));
    h.node('target');c.pointerDown(h.click({clientX:x+78,clientY:y+26}));
    const edge=c.doc.edges[0];
    assert.equal(edge.sourceSide,sourceSide);assert.equal(edge.targetSide,targetSide);
    assert.equal(edge.style,'dashed');assert.equal(c.tool,'select');
    const points=edgeGeometry(edge,c.doc.nodes).points;
    assert.deepEqual(points[0],nodeAnchor(h.source,sourceSide));
    assert.deepEqual(points.at(-1),nodeAnchor(h.target,targetSide));
    assert.doesNotThrow(()=>validateDiagram(c.doc));
  }
});

test('body-to-port clicks and explicit port drags retain chosen sides while automatic ends still face the other node',t=>{
  const h=harness(t),c=h.canvas,statuses=[];c.callbacks.onStatus=status=>statuses.push(status);
  c.setTool('connect');h.node('source');c.pointerDown(h.click({clientX:84,clientY:132}));
  h.port('target','bottom');c.pointerDown(h.click({clientX:484,clientY:164}));
  assert.equal(c.doc.edges[0].sourceSide,'right');assert.equal(c.doc.edges[0].targetSide,'bottom');
  c.doc.edges=[];h.port('source','top');c.pointerDown(h.click({clientX:84,clientY:100}));
  c.pointerMove(h.move({buttons:1,clientX:484,clientY:164}));h.port('target','bottom');c.pointerUp(h.click({clientX:484,clientY:164}));
  assert.equal(c.doc.edges[0].sourceSide,'top');assert.equal(c.doc.edges[0].targetSide,'bottom');
  c.doc.edges=[];h.port('source','left');c.pointerDown(h.click({clientX:0,clientY:132}));
  c.pointerMove(h.move({buttons:1,clientX:484,clientY:132}));h.node('target');c.pointerUp(h.click({clientX:484,clientY:132}));
  assert.equal(c.doc.edges[0].sourceSide,'left');assert.equal(c.doc.edges[0].targetSide,'left');
  assert.equal(statuses.at(-1),'已连接');
});

test('automatic port resolution participates in duplicate connection detection',t=>{
  const h=harness(t),c=h.canvas;
  c.finishConnection('source',null,'target',null);
  c.finishConnection('source',null,'target',null);
  assert.equal(c.doc.edges.length,1);assert.equal(h.events.changes,1);
  assert.equal(c.doc.edges[0].sourceSide,'right');assert.equal(c.doc.edges[0].targetSide,'left');
});

test('blank canvas and right click each leave connection mode without writing a document change',t=>{
  const h=harness(t),c=h.canvas;
  for(const how of ['blank','context']){
    c.setTool('connect');h.node('source');c.pointerDown(h.click());
    if(how==='blank'){h.background();c.pointerDown(h.click());c.pointerUp(h.click());}else c.contextMenu(h.click());
    assert.equal(c.tool,'select');assert.equal(c.pendingConnection,null);assert.equal(c.doc.edges.length,0);
  }
  assert.equal(h.events.changes,0);assert.equal(h.events.context.length,0);
});

test('dragging the visible middle handle bends at that point on both axes with one commit and cancellation',t=>{
  const h=harness(t),c=h.canvas;
  for(const route of ['straight','orthogonal','curve']){
    const edge=createEdge('source','target',{id:'edge',route,sourceSide:'right',targetSide:'top'});c.doc.edges=[edge];
    const original=JSON.stringify(edge),geometry=edgeGeometry(edge,c.doc.nodes),points=geometry.editPoints||geometry.points;
    const origin=geometry.segmentHandles?.[0]||{x:(points[0].x+points[1].x)/2,y:(points[0].y+points[1].y)/2};
    const handle={closest:selector=>selector==='[data-edge-id]'?{getAttribute:()=> 'edge'}:null,hasAttribute:key=>key==='data-edge-segment',getAttribute:key=>key==='data-edge-segment'?'0':null};
    const begin=()=>c.pointerDown(h.click({target:handle,clientX:origin.x,clientY:origin.y}));
    begin();c.pointerMove(h.move({buttons:1,clientX:origin.x+37,clientY:origin.y+58}));
    assert.deepEqual(c.doc.edges[0].waypoints[0],{x:origin.x+37,y:origin.y+58});assert.equal(c.doc.edges[0].waypoints.length,1);
    c.cancelAction();assert.equal(JSON.stringify(c.doc.edges[0]),original);
    const before=h.events.changes;begin();c.pointerMove(h.move({buttons:1,clientX:origin.x+37,clientY:origin.y+58}));c.pointerUp(h.click({clientX:origin.x+37,clientY:origin.y+58}));
    assert.equal(h.events.changes,before+1);assert.doesNotThrow(()=>validateDiagram(c.doc));
    if(route==='curve')assert.match(edgeGeometry(c.doc.edges[0],c.doc.nodes).d,/ C /);
  }
});

test('the first bend gesture replaces automatic routing corners with only the grabbed point',t=>{
  const h=harness(t),c=h.canvas;
  Object.assign(h.source,{x:188,y:314});Object.assign(h.target,{x:480,y:320});
  c.doc.edges=[createEdge('source','target',{id:'edge',route:'orthogonal',sourceSide:'right',targetSide:'left',autoRoute:true})];
  assert.equal(edgeGeometry(c.doc.edges[0],c.doc.nodes).d,'M 356 346 L 418 346 L 418 352 L 480 352');
  const handle={closest:selector=>selector==='[data-edge-id]'?{getAttribute:()=> 'edge'}:null,hasAttribute:key=>key==='data-edge-segment',getAttribute:key=>key==='data-edge-segment'?'0':null};
  c.pointerDown(h.click({target:handle,clientX:387,clientY:346}));
  c.pointerMove(h.move({buttons:1,clientX:412,clientY:401}));c.pointerUp(h.click({clientX:412,clientY:401}));
  assert.deepEqual(c.doc.edges[0].waypoints,[{x:412,y:401}]);
  assert.equal(edgeGeometry(c.doc.edges[0],c.doc.nodes).d,'M 356 346 L 412 401 L 480 352');
  assert.equal(h.events.changes,1);assert.doesNotThrow(()=>validateDiagram(c.doc));
  c.doc.edges[0].route='curve';
  const curved=edgeGeometry(c.doc.edges[0],c.doc.nodes);
  assert.equal((curved.d.match(/ C /g)||[]).length,2);
  assert.match(curved.d,/ 412 401 C /);
});

test('subsequent manual point and segment edits retain only the other user-created bends',t=>{
  const h=harness(t),c=h.canvas;
  c.doc.edges=[createEdge('source','target',{id:'edge',sourceSide:'right',targetSide:'left',waypoints:[{x:260,y:190},{x:340,y:210}]})];
  const handle=(attribute,value)=>({closest:selector=>selector==='[data-edge-id]'?{getAttribute:()=> 'edge'}:null,hasAttribute:key=>key===attribute,getAttribute:key=>key===attribute?value:null});
  c.pointerDown(h.click({target:handle('data-edge-point','0'),clientX:260,clientY:190}));
  c.pointerMove(h.move({buttons:1,clientX:270,clientY:175}));c.pointerUp(h.click({clientX:270,clientY:175}));
  assert.deepEqual(c.doc.edges[0].waypoints,[{x:270,y:175},{x:340,y:210}]);
  c.pointerDown(h.click({target:handle('data-edge-segment','1'),clientX:305,clientY:192.5}));
  c.pointerMove(h.move({buttons:1,clientX:310,clientY:222.5}));c.pointerUp(h.click({clientX:310,clientY:222.5}));
  assert.deepEqual(c.doc.edges[0].waypoints,[{x:270,y:175},{x:310,y:222.5},{x:340,y:210}]);
  assert.equal(h.events.changes,2);
});

test('automatic short segments and generated corners have no overlapping editing handles',t=>{
  const h=harness(t),c=h.canvas;
  Object.assign(h.source,{x:188,y:314});Object.assign(h.target,{x:480,y:320});
  c.doc.edges=[createEdge('source','target',{id:'edge',route:'orthogonal',sourceSide:'right',targetSide:'left'})];
  c.selectedNodes.clear();c.selectedEdges=new Set(['edge']);
  DiagramCanvas.prototype.render.call(c);
  assert.equal((c.svg.innerHTML.match(/data-edge-segment=/g)||[]).length,2);
  assert.match(c.svg.innerHTML,/data-edge-segment="0"/);assert.match(c.svg.innerHTML,/data-edge-segment="2"/);
  assert.doesNotMatch(c.svg.innerHTML,/data-edge-segment="1"|data-edge-point=/);
  c.viewport.zoom=.25;DiagramCanvas.prototype.render.call(c);
  assert.doesNotMatch(c.svg.innerHTML,/data-edge-segment=/,'handle spacing must be measured in screen pixels');
  c.viewport.zoom=1;c.doc.edges[0].waypoints=[{x:412,y:401}];DiagramCanvas.prototype.render.call(c);
  assert.equal((c.svg.innerHTML.match(/data-edge-point=/g)||[]).length,1);
  assert.equal((c.svg.innerHTML.match(/data-edge-segment=/g)||[]).length,2);
});

const edgeHit = (id, label = false) => ({ closest: selector => selector === '[data-edge-id]' ? { getAttribute: () => id } : selector === '[data-edge-label]' && label ? {} : null, hasAttribute: () => false, getAttribute: () => null });
const shapeGeometry = node => Object.fromEntries(['id','x','y','w','h'].map(key=>[key,node[key]]));
const nearValue = (actual, expected) => assert.ok(Math.abs(actual-expected)<1e-6, `${actual} should equal ${expected}`);

test('Shift selection toggles nodes, edges and edge labels with the same mixed-selection semantics', t => {
  const h=harness(t),c=h.canvas;
  c.doc.edges=[createEdge('source','target',{id:'edge-a',label:'A'}),createEdge('target','source',{id:'edge-b',label:'B'})];
  const clickEdge=(id,label=false)=>{const click=h.click({target:edgeHit(id,label),shiftKey:true});c.pointerDown(click);c.pointerUp(click);};
  clickEdge('edge-a');assert.deepEqual(c.getSelection(),{nodes:['source'],edges:['edge-a']});
  clickEdge('edge-a');assert.deepEqual(c.getSelection(),{nodes:['source'],edges:[]});
  clickEdge('edge-a');clickEdge('edge-b',true);assert.deepEqual(c.getSelection(),{nodes:['source'],edges:['edge-a','edge-b']});
  clickEdge('edge-a',true);assert.deepEqual(c.getSelection(),{nodes:['source'],edges:['edge-b']});
  h.node('target');c.pointerDown(h.click({shiftKey:true}));c.pointerUp(h.click({shiftKey:true}));
  assert.deepEqual(c.getSelection(),{nodes:['source','target'],edges:['edge-b']});
  h.node('source');c.pointerDown(h.click({shiftKey:true}));c.pointerUp(h.click({shiftKey:true}));
  assert.deepEqual(c.getSelection(),{nodes:['target'],edges:['edge-b']});
  assert.equal(h.events.changes,0);assert.equal(h.events.edits.length,0);
});

test('a Shift marquee extends nodes without clearing a separately selected edge', t=>{
  const h=harness(t),c=h.canvas;c.doc.edges=[createEdge('source','target',{id:'edge'})];c.setSelection([],['edge']);
  h.background();c.pointerDown(h.click({clientX:-10,clientY:90,shiftKey:true}));c.pointerMove(h.move({clientX:180,clientY:180,shiftKey:true}));c.pointerUp(h.click({clientX:180,clientY:180,shiftKey:true}));
  assert.deepEqual(c.getSelection(),{nodes:['source'],edges:['edge']});
});

test('locked position still allows double-click text editing and selection, but never movement or resize',t=>{
  const h=harness(t),c=h.canvas;h.source.locked=true;const before=JSON.stringify(c.doc);h.node('source');
  for(const timeStamp of [1000,1200]){c.pointerDown(h.click({timeStamp}));c.pointerUp(h.click({timeStamp}));}
  assert.deepEqual(h.events.edits,[{type:'node',id:'source'}]);assert.equal(JSON.stringify(c.doc),before);
  c.pointerDown(h.click({timeStamp:2000}));c.pointerMove(h.move({clientX:300,clientY:300}));c.pointerUp(h.click());
  h.resize('source');c.pointerDown(h.click());assert.equal(c.action,null);
  assert.match(c.resizeMarkup(),/data-selection-bounds/);assert.doesNotMatch(c.resizeMarkup(),/data-resize-handle/);assert.equal(h.events.changes,0);assert.equal(JSON.stringify(c.doc),before);
  c.setReadOnly(true);h.node('source');for(const timeStamp of [3000,3200]){c.pointerDown(h.click({timeStamp}));c.pointerUp(h.click({timeStamp}));}
  assert.equal(h.events.edits.length,1);
});

test('a light selection frame keeps eight screen-sized targets with four quiet side controls',t=>{
  const h=harness(t),c=h.canvas;
  for(const zoom of [.25,1,2.5]){
    c.viewport.zoom=zoom;
    const svg=new DOMParser().parseFromString(`<svg>${c.resizeMarkup()}</svg>`,'image/svg+xml');
    const groups=Array.from(svg.getElementsByTagName('g')),rects=Array.from(svg.getElementsByTagName('rect'));
    const frame=rects.find(el=>el.hasAttribute('data-selection-bounds'));
    nearValue(Number(frame.getAttribute('stroke-width'))*zoom,1);nearValue((h.source.x-Number(frame.getAttribute('x')))*zoom,2);
    assert.equal(groups.filter(el=>el.getAttribute('class')==='resize-corner').length,4);
    assert.equal(groups.filter(el=>el.getAttribute('class')==='resize-side').length,4);
    assert.equal(rects.filter(el=>el.getAttribute('width')==='14'&&el.getAttribute('height')==='14').length,8);
    const handles=groups.filter(el=>el.hasAttribute('data-resize-handle'));assert.equal(handles.length,8);
    for(const handle of handles){assert.ok(handle.getAttribute('transform').endsWith(`scale(${1/zoom})`));assert.equal(handle.getElementsByTagName('circle')[0].getAttribute('r'),'3');}
  }
  c.setSelection(['source','target']);assert.match(c.resizeMarkup(),/data-selection-bounds/);assert.equal((c.resizeMarkup().match(/data-resize-handle=/g)||[]).length,8);
  c.setEditingLabel({type:'node',id:'source'});assert.equal(c.resizeMarkup(),'');c.setEditingLabel();
  c.setReadOnly(true);assert.match(c.resizeMarkup(),/data-selection-bounds/);assert.doesNotMatch(c.resizeMarkup(),/data-resize-handle/);
});

test('selection preserves user styling while connection candidates retain emphasis',t=>{
  const h=harness(t),c=h.canvas;h.source.stroke='#c37a28';h.source.fill='#fff2dd';
  const outline=()=>new DOMParser().parseFromString(`<svg>${c.svg.innerHTML}</svg>`,'image/svg+xml').getElementsByTagName('rect');
  DiagramCanvas.prototype.render.call(c);
  const normal=Array.from(outline()).find(el=>el.hasAttribute('data-shape-outline'));
  assert.equal(normal.getAttribute('stroke'),'#c37a28');assert.equal(normal.getAttribute('fill'),'#fff2dd');assert.equal(normal.getAttribute('stroke-width'),'1.5');
  assert.doesNotMatch(c.svg.innerHTML,/<g class="canvas-ports ports-visible"/,'selection alone does not reveal ports');
  assert.match(c.svg.innerHTML,/\.resize-side \.resize-glyph\{opacity:0\}/);
  assert.match(c.svg.innerHTML,/\.resize-side:hover \.resize-glyph,\.resize-side.is-active \.resize-glyph\{opacity:1\}/);
  c.action={type:'resize',handle:'e'};assert.match(c.resizeMarkup(),/class="resize-side is-active" data-resize="source" data-resize-handle="e"/);c.action=null;
  c.pendingConnection={nodeId:'source'};DiagramCanvas.prototype.render.call(c);
  assert.equal(Array.from(outline()).find(el=>el.hasAttribute('data-shape-outline')).getAttribute('stroke'),'#5264ed');
  assert.match(c.svg.innerHTML,/<g class="canvas-ports ports-visible"/);
});

test('small zoomed-out nodes remain draggable and every resize center has its own non-overlapping target',t=>{
  const h=harness(t),c=h.canvas;
  const transform=el=>el.getAttribute('transform').match(/translate\(([^,]+),([^\)]+)\) scale\(([^\)]+)\)/).slice(1).map(Number);
  const bounds=(el,zoom)=>{const [x,y]=transform(el),r=el.getElementsByTagName('rect')[0],left=x*zoom+Number(r.getAttribute('x')),top=y*zoom+Number(r.getAttribute('y'));return {left,top,right:left+Number(r.getAttribute('width')),bottom:top+Number(r.getAttribute('height'))};};
  const contains=(box,x,y)=>x>=box.left&&x<=box.right&&y>=box.top&&y<=box.bottom;
  const circleClear=(box,x,y,r)=>Math.hypot(Math.max(box.left-x,0,x-box.right),Math.max(box.top-y,0,y-box.bottom))>r;
  for(const shape of SHAPES)for(const zoom of [.1,.25,1,2.5]){
    c.viewport.zoom=zoom;c.doc.nodes=[createNode(shape,0,0,{id:'source',w:40,h:24})];DiagramCanvas.prototype.render.call(c);
    const svg=new DOMParser().parseFromString(`<svg>${c.svg.innerHTML}</svg>`,'image/svg+xml'),groups=Array.from(svg.getElementsByTagName('g'));
    const ports=groups.filter(el=>el.hasAttribute('data-port')),handles=groups.filter(el=>el.hasAttribute('data-resize-handle'));
    assert.equal(ports.length,4);assert.equal(handles.length,8);
    const targets=handles.map(handle=>bounds(handle,zoom));
    for(const [i,handle]of handles.entries()){
      const [x,y]=transform(handle),box=targets[i];
      assert.ok(box.right<=0||box.left>=40*zoom||box.bottom<=0||box.top>=24*zoom,`${shape} at ${zoom}: resize hit area covers the node body`);
      assert.deepEqual(targets.flatMap((target,index)=>contains(target,x*zoom,y*zoom)?[index]:[]),[i],`${shape} at ${zoom}: resize center is intercepted`);
    }
    for(const port of ports){
      const [px,py,scale]=transform(port);nearValue(scale*zoom,1);
      const radius=Number(port.getElementsByTagName('circle')[0].getAttribute('r'));
      for(const [i,handle]of handles.entries())assert.ok(circleClear(targets[i],px*zoom,py*zoom,radius),`${shape} at ${zoom}: ${port.getAttribute('data-port')} port overlaps ${handle.getAttribute('data-resize-handle')} resize target`);
    }
  }
  c.doc.kind='mind';c.doc.nodes=[createNode('rect',0,0,{id:'source',w:40,h:24}),createNode('rect',140,0,{id:'target',w:40,h:24})];c.doc.edges=[createEdge('source','target')];
  for(const zoom of [.1,.25,1,2.5])for(const folded of [false,true]){
    c.viewport.zoom=zoom;c.collapsedNodes=new Set(folded?['source']:[]);DiagramCanvas.prototype.render.call(c);
    const groups=Array.from(new DOMParser().parseFromString(`<svg>${c.svg.innerHTML}</svg>`,'image/svg+xml').getElementsByTagName('g'));
    const fold=groups.find(el=>el.getAttribute('data-fold-node')==='source'),box=bounds(fold,zoom);
    assert.equal(fold.getAttribute('aria-expanded'),String(!folded));
    assert.ok(box.bottom<0,'fold control clears its own node and a same-height child even across a 100-world-unit gap');
    assert.ok(c.svg.innerHTML.lastIndexOf('data-fold-node="source"')>c.svg.innerHTML.lastIndexOf('data-shape-outline='),'fold button renders above other nodes');
    for(const handle of groups.filter(el=>el.hasAttribute('data-resize-handle'))){const r=bounds(handle,zoom);assert.ok(box.right<r.left||box.left>r.right||box.bottom<r.top||box.top>r.bottom,'fold and resize targets must be disjoint');}
    for(const port of groups.filter(el=>el.getAttribute('data-owner')==='source')){const [px,py]=transform(port);assert.ok(circleClear(box,px*zoom,py*zoom,8),'fold and port targets must be disjoint');}
  }
});

test('port visibility follows the pointer across resize controls and clears without editing the document',t=>{
  const h=harness(t),c=h.canvas,before=JSON.stringify(c.doc);
  for(const zoom of [.25,1,2.5]){
    c.viewport.zoom=zoom;const at=x=>h.move({clientX:x,clientY:132*zoom});
    h.node('source');c.trackPortHover(at(80*zoom));assert.equal(c.portHoverNodeId,'source');
    h.resize('source','e');c.trackPortHover(at(168*zoom+2));assert.equal(c.portHoverNodeId,'source');
    h.background();c.trackPortHover(at(168*zoom+10));assert.equal(c.portHoverNodeId,'source','crossing the gap does not hide the port');
    h.port();c.trackPortHover(at(168*zoom+26));assert.equal(c.portHoverNodeId,'source');
    h.background();c.trackPortHover(at(168*zoom+35));assert.equal(c.portHoverNodeId,null);
  }
  const hover=()=>{h.node('source');c.trackPortHover(h.move());};
  hover();c.setSelection();assert.equal(c.portHoverNodeId,null);
  hover();h.leave();c.trackPortHover(h.move());assert.equal(c.portHoverNodeId,null);
  hover();c.setTool('pan');assert.equal(c.portHoverNodeId,null);hover();assert.equal(c.portHoverNodeId,null);c.setTool('select');
  hover();c.setEditingLabel({type:'node',id:'source'});assert.equal(c.portHoverNodeId,null);c.setEditingLabel();
  hover();c.setReadOnly(true);assert.equal(c.portHoverNodeId,null);hover();assert.equal(c.portHoverNodeId,null);
  assert.equal(JSON.stringify(c.doc),before);assert.equal(h.events.changes,0);
});

test('north-west resize updates position and size, supports Escape rollback, and commits exactly once',t=>{
  const h=harness(t),c=h.canvas;c.preferences.grid=false;const before=shapeGeometry(h.source);h.resize('source','nw');
  c.pointerDown(h.click({clientX:0,clientY:100}));c.pointerMove(h.move({clientX:20,clientY:110}));
  assert.deepEqual(shapeGeometry(h.source),{id:'source',x:20,y:110,w:148,h:54});assert.equal(h.events.changes,0);c.cancelAction();assert.deepEqual(shapeGeometry(h.source),before);
  c.pointerDown(h.click({clientX:0,clientY:100}));c.pointerMove(h.move({clientX:20,clientY:110}));c.pointerUp(h.click({clientX:20,clientY:110}));c.pointerUp(h.click());
  assert.deepEqual(shapeGeometry(h.source),{id:'source',x:20,y:110,w:148,h:54});assert.equal(h.events.changes,1);
});

test('precise resize follows the grid setting while Alt keeps the center and Shift the proportion',t=>{
  const h=harness(t),c=h.canvas;c.preferences.grid=false;h.resize('source');
  c.pointerDown(h.click({clientX:168,clientY:164}));c.pointerMove(h.move({clientX:175,clientY:171}));nearValue(h.source.w,175);nearValue(h.source.h,71);c.cancelAction();
  c.pointerDown(h.click({clientX:168,clientY:164}));c.pointerMove(h.move({clientX:175,clientY:171,altKey:true}));nearValue(h.source.w,182);nearValue(h.source.h,78);nearValue(h.source.x+h.source.w/2,84);nearValue(h.source.y+h.source.h/2,132);c.cancelAction();
  c.pointerDown(h.click({clientX:168,clientY:164}));c.pointerMove(h.move({clientX:208,clientY:170,shiftKey:true,altKey:true}));nearValue(h.source.w/h.source.h,168/64);nearValue(h.source.x+h.source.w/2,84);nearValue(h.source.y+h.source.h/2,132);c.cancelAction();
  c.preferences.grid=true;c.pointerDown(h.click({clientX:168,clientY:164}));c.pointerMove(h.move({clientX:208,clientY:194}));c.pointerMove(h.move({clientX:168,clientY:164}));c.pointerUp(h.click({clientX:168,clientY:164}));
  assert.equal(h.events.changes,0);assert.deepEqual(shapeGeometry(h.source),{id:'source',x:0,y:100,w:168,h:64});
});

test('multi-resize scales every selected node and internal bends but leaves outside nodes and bends unchanged',t=>{
  const h=harness(t),c=h.canvas;c.preferences.grid=false;c.doc.nodes.push(createNode('rect',1000,100,{id:'outside'}));
  c.doc.edges=[createEdge('source','target',{id:'inside',waypoints:[{x:300,y:120}],labelOffsetX:10,labelOffsetY:5}),createEdge('target','outside',{id:'outside-edge',waypoints:[{x:800,y:200}]})];
  const before=JSON.stringify(c.doc);c.setSelection(['source','target']);h.resize('selection');
  const begin=()=>c.pointerDown(h.click({clientX:568,clientY:164}));
  begin();c.pointerMove(h.move({clientX:1136,clientY:228}));
  assert.deepEqual(shapeGeometry(h.source),{id:'source',x:0,y:100,w:336,h:128});assert.deepEqual(shapeGeometry(h.target),{id:'target',x:800,y:100,w:336,h:128});
  assert.deepEqual(c.doc.edges[0].waypoints,[{x:600,y:140}]);assert.equal(c.doc.edges[0].labelOffsetX,20);assert.equal(c.doc.edges[0].labelOffsetY,10);assert.deepEqual(c.doc.edges[1].waypoints,[{x:800,y:200}]);
  c.cancelAction();assert.equal(JSON.stringify(c.doc),before);assert.equal(h.events.changes,0);
  begin();c.pointerMove(h.move({clientX:1136,clientY:228}));c.pointerUp(h.click({clientX:1136,clientY:228}));assert.equal(h.events.changes,1);assert.doesNotThrow(()=>validateDiagram(c.doc));
});

test('logical group clicks and right clicks select all members while Alt selects and resizes one member',t=>{
  const h=harness(t),c=h.canvas;h.source.groupId='logical';h.target.groupId='logical';c.setSelection();h.node('target');
  c.pointerDown(h.click());c.pointerUp(h.click());assert.deepEqual(c.getSelection().nodes,['source','target']);
  c.setSelection();c.contextMenu(h.click());assert.deepEqual(c.getSelection().nodes,['source','target']);
  c.pointerDown(h.click({altKey:true}));c.pointerUp(h.click({altKey:true}));assert.deepEqual(c.getSelection().nodes,['target']);
  c.preferences.grid=false;h.resize('target');c.pointerDown(h.click({clientX:568,clientY:164}));c.pointerMove(h.move({clientX:588,clientY:174}));c.pointerUp(h.click({clientX:588,clientY:174}));
  nearValue(h.source.w,168);nearValue(h.target.w,188);
});

test('a logical group with a locked member cannot partially resize',t=>{
  const h=harness(t),c=h.canvas;h.source.groupId='logical';h.target.groupId='logical';h.target.locked=true;c.setSelection(['source','target']);
  const before=JSON.stringify(c.doc);assert.match(c.resizeMarkup(),/data-selection-bounds/);assert.doesNotMatch(c.resizeMarkup(),/data-resize-handle/);h.resize('selection');c.pointerDown(h.click());assert.equal(c.action,null);assert.equal(JSON.stringify(c.doc),before);assert.equal(h.events.changes,0);
});

test('legacy group resizing includes its children and cancellation restores their geometry',t=>{
  const h=harness(t),c=h.canvas;c.preferences.grid=false;
  const group=createNode('container',-20,50,{id:'legacy',w:650,h:200,isGroup:true});c.doc.nodes.unshift(group);h.source.parentId='legacy';h.target.parentId='legacy';
  c.setSelection(['legacy']);const before=JSON.stringify(c.doc);h.resize('legacy');c.pointerDown(h.click({clientX:630,clientY:250}));c.pointerMove(h.move({clientX:1280,clientY:450}));
  nearValue(group.w,1300);nearValue(h.source.w,336);nearValue(h.source.x,20);nearValue(h.target.x,820);c.cancelAction();assert.equal(JSON.stringify(c.doc),before);
});

test('drop respects disabled snapping and Alt without changing the selected shape type',t=>{
  const h=harness(t),c=h.canvas;
  const drop=altKey=>c.drop({dataTransfer:{getData:()=> 'rect'},clientX:301,clientY:259,altKey,preventDefault(){}});
  c.preferences.grid=false;drop(false);assert.equal(c.doc.nodes.at(-1).x,217);assert.equal(c.doc.nodes.at(-1).y,227);
  c.preferences.grid=true;drop(true);assert.equal(c.doc.nodes.at(-1).x,217);assert.equal(c.doc.nodes.at(-1).y,227);
  drop(false);assert.equal(c.doc.nodes.at(-1).x,220);assert.equal(c.doc.nodes.at(-1).y,230);assert.equal(h.events.changes,3);
});

test('expanded branch controls are quiet until selected or hovered while collapsed counts stay visible',t=>{
  const {canvas:c}=harness(t);c.doc.kind='mind';c.doc.edges=[createEdge('source','target')];c.collapsedNodes=new Set();
  const visible=()=>{DiagramCanvas.prototype.render.call(c);const dom=new DOMParser().parseFromString(`<svg>${c.svg.innerHTML}</svg>`,'image/svg+xml');return Array.from(dom.getElementsByTagName('g')).find(g=>g.getAttribute('class')?.includes('canvas-fold-controls')).getAttribute('class').includes('fold-visible');};
  c.selectedNodes.clear();assert.equal(visible(),false);c.selectedNodes.add('source');assert.equal(visible(),true);
  c.selectedNodes.clear();c.portHoverNodeId='source';assert.equal(visible(),true);c.portHoverNodeId=null;
  c.collapsedNodes.add('source');assert.equal(visible(),true);assert.match(c.svg.innerHTML,/aria-expanded="false"/);
});

test('keyboard nudges reject stale scenes, partial views, transient overlays and mind branches', t => {
  const {canvas,source,target} = harness(t);
  const scene = { isConnected:true, querySelector(){ assert.fail('stale scene accessed'); } };
  const nodes = new Map(canvas.doc.nodes.map(n=>[n.id,n])), moving = new Set([source.id]);
  canvas.viewLayer = {scene,nodes,geometryById:new Map()};
  for (const flag of ['autoRoute','lineJump']) {
    const edge = createEdge(source.id,target.id,{[flag]:true});
    canvas.doc.edges = [edge];
    assert.equal(canvas.renderTranslation(moving),false);
    canvas.viewLayer.geometryById = new Map([[edge.id,{edge:{...edge}}]]);
    assert.equal(canvas.renderTranslation(moving),false);
  }
  canvas.doc.edges = []; canvas.viewLayer.geometryById.clear();
  nodes.delete(target.id);
  assert.equal(canvas.renderTranslation(moving),false);
  nodes.set(target.id,{...target});
  assert.equal(canvas.renderTranslation(moving),false);
  nodes.set(target.id,target);
  canvas.doc.kind='mind';
  assert.equal(canvas.renderTranslation(moving),false);
  canvas.doc.kind='flow';
  for (const key of ['hover','editingLabel','action','pendingConnection']) {
    canvas[key] = {};
    assert.equal(canvas.renderTranslation(moving),false);
    canvas[key] = null;
  }
  canvas.selectedEdges.add('selected');
  assert.equal(canvas.renderTranslation(moving),false);
});
