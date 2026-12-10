import test from 'node:test';
import assert from 'node:assert/strict';
import { SHAPES, createNode, createEdge, createDiagram, validateDiagram, isContainerShape, nodeMarkup } from '../dist/model.js';
import { oppositeSide, findDirectionalNeighbor, smartSnap, alignNodes, connectedNodePlacement, resizeSelectionGeometry } from '../dist/interactions.js';

const node = (id, x, y, extras = {}) => createNode('rect', x, y, { id, w: 100, h: 60, ...extras });
const doc = nodes => ({ nodes, edges: [] });
const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test('selection and connection highlight follow every shape contour at any zoom', () => {
  for (const shape of ['rect', 'round', 'diamond', 'ellipse', 'database', 'note', 'text']) {
    const item = createNode(shape, 0, 0);
    const normal = nodeMarkup(item), selected = nodeMarkup(item, { selected: true, zoom: 0.25 });
    assert.ok(selected.includes('data-shape-outline="true"'));
    assert.ok(selected.includes('stroke="#5264ed"'));
    assert.ok(selected.includes('stroke-width="2.5" vector-effect="non-scaling-stroke"'));
    assert.equal((selected.match(/data-shape-outline/g) || []).length, 1);
    assert.equal(normal.includes('non-scaling-stroke'), false);
    assert.equal(nodeMarkup(item, { highlighted: true }), nodeMarkup(item, { selected: true }));
    if (shape === 'diamond') assert.equal(selected.includes('<rect'), false);
    if (shape === 'ellipse') assert.ok(selected.startsWith('<ellipse'));
  }
});

test('resize extrema survive strict diagram validation and serialized save roundtrip', () => {
  const fixtures = [[node('minimum',100,100,{w:120,h:64})],[node('a',-98000,-99000,{w:159.7,h:53.3}),node('b',-97000,-98000,{w:211.3,h:79.1})]];
  for(const originals of fixtures)for(const handle of ['nw','n','ne','e','se','s','sw','w'])for(const delta of [{x:-1000000,y:-1000000},{x:1000000,y:1000000}])for(const centered of [false,true])for(const proportional of [false,true]){
    const geometry=resizeSelectionGeometry(originals,handle,delta,{centered,proportional});
    const diagram={...createDiagram(),nodes:originals.map(original=>({...original,...geometry.nodes.find(n=>n.id===original.id)})),edges:[]};
    const saved=validateDiagram(JSON.parse(JSON.stringify(diagram)));
    assert.deepEqual(saved.nodes.map(({x,y,w,h})=>({x,y,w,h})),diagram.nodes.map(({x,y,w,h})=>({x,y,w,h})),`${handle} centered=${centered} proportional=${proportional}`);
  }
  assert.equal(resizeSelectionGeometry(fixtures[0],'se',{x:-10000,y:-10000}).nodes[0].w,40);
});

test('directional neighbors choose matching facing ports in all four directions', () => {
  const source = node('source', 0, 0);
  for (const [side, x, y, opposite] of [['right', 180, 0, 'left'], ['left', -180, 0, 'right'], ['top', 0, -140, 'bottom'], ['bottom', 0, 140, 'top']]) {
    assert.equal(oppositeSide(side), opposite);
    assert.deepEqual(findDirectionalNeighbor(doc([source, node('target', x, y)]), source.id, side), { nodeId: 'target', sourceSide: side, targetSide: opposite });
  }
  assert.equal(oppositeSide('invalid'), null);
  assert.equal(oppositeSide('toString'), null);
});

test('neighbor candidates ignore diagonals, distant nodes, annotations and overlaps', () => {
  const source = node('source', 0, 0);
  for (const target of [node('diagonal', 180, 240), node('remote', 701, 0), node('note', 180, 0, { shape: 'note' }), node('text', 180, 0, { shape: 'text' }), node('overlap', 80, 0)]) {
    assert.equal(findDirectionalNeighbor(doc([source, target]), source.id, 'right'), null, target.id);
  }
  assert.equal(findDirectionalNeighbor(doc([source, node('edge', 700, 0)]), source.id, 'right')?.nodeId, 'edge');
});

test('already-connected nearest node remains the candidate and occludes farther nodes', () => {
  const source = node('source', 0, 0), near = node('near', 180, 15), far = node('far', 340, 0);
  const diagram = { nodes: [source, far, near], edges: [createEdge(source.id, near.id)] };
  assert.equal(findDirectionalNeighbor(diagram, source.id, 'right')?.nodeId, near.id);
  // Alignment would favour far (score 120 versus 170), but near blocks it.
  near.x = 120; near.y = 0; near.h = 180; far.x = 220; far.y = 0;
  assert.equal(findDirectionalNeighbor(diagram, source.id, 'right')?.nodeId, near.id);
});

test('directional scoring favours a nearby aligned row over an unrelated offset', () => {
  const diagram = doc([node('source', 0, 0), node('offset', 170, 65), node('aligned', 220, 0)]);
  assert.equal(findDirectionalNeighbor(diagram, 'source', 'right')?.nodeId, 'aligned');
});

test('an overlapping blocker prevents automatic links through it to a farther node', () => {
  const diagram = doc([node('source', 0, 0), node('overlap', 80, 0), node('far', 300, 0)]);
  assert.equal(findDirectionalNeighbor(diagram, 'source', 'right'), null);
});

test('container and swimlane backgrounds are neither automatic neighbors nor path blockers', () => {
  const backgrounds = SHAPES.filter(isContainerShape);
  assert.ok(backgrounds.length >= 2, 'container and swimlane shapes are available');
  for (const shape of backgrounds) {
    const source = node('source', 0, 0), target = node('target', 300, 0);
    for (const background of [
      createNode(shape, 140, -40, { id: 'background', w: 100, h: 160 }),
      createNode(shape, -100, -100, { id: 'background', w: 700, h: 300 }),
    ]) {
      const diagram = doc([background, source, target]);
      assert.equal(findDirectionalNeighbor(diagram, source.id, 'right')?.nodeId, target.id, `${shape} background`);
      assert.equal(findDirectionalNeighbor(diagram, background.id, 'right'), null, `${shape} source`);
    }
  }
});

test('callout annotations are ignored as automatic neighbors and intervening blockers', () => {
  const source = node('source', 0, 0), annotation = createNode('callout', 180, -30, { id: 'annotation', w: 100, h: 120 });
  assert.equal(findDirectionalNeighbor(doc([source, annotation]), source.id, 'right'), null);
  const target = node('target', 380, 0);
  assert.equal(findDirectionalNeighbor(doc([source, annotation, target]), source.id, 'right')?.nodeId, target.id);
});

test('directional obstruction starts at the triangle contour instead of its bounding-box edge', () => {
  const source = createNode('triangle', 0, 0, { id: 'source', w: 200, h: 200 });
  const target = node('target', 400, 100);
  assert.equal(findDirectionalNeighbor(doc([source, target]), source.id, 'right')?.nodeId, target.id);
  // This node sits outside the triangle, between its right-side contour and
  // bounding-box edge. Starting the test at x=200 would miss it entirely.
  const blocker = node('blocker', 160, 90, { w: 40, h: 24 });
  assert.equal(findDirectionalNeighbor(doc([source, blocker, target]), source.id, 'right'), null);
});

test('smart snapping uses the group bounding box and one shared delta', () => {
  const nodes = [node('a', 0, 0), node('b', 160, 100), node('target', 300, 300)];
  const original = JSON.stringify(nodes), positions = [{ id: 'a', x: 43, y: 0 }, { id: 'b', x: 203, y: 100 }];
  const snap = smartSnap(nodes, ['a', 'b'], positions);
  assert.equal(snap.dx, -3); // group right 303 aligns with target left 300
  assert.equal(snap.dy, 0);
  assert.equal(positions[1].x + snap.dx - positions[0].x - snap.dx, 160);
  assert.ok(snap.guides.some(guide => guide.axis === 'x' && guide.value === 300 && guide.from <= 0 && guide.to >= 360));
  assert.equal(JSON.stringify(nodes), original);
});

test('smart snapping respects tolerance and excludes moving nodes from targets', () => {
  const nodes = [node('a', 0, 0), node('target', 300, 300)];
  assert.deepEqual(smartSnap(nodes, ['a'], [{ id: 'a', x: 190, y: 100 }]), { dx: 0, dy: 0, guides: [] });
  assert.deepEqual(smartSnap(nodes, ['a', 'target'], nodes), { dx: 0, dy: 0, guides: [] });
  const bounded = smartSnap(nodes, ['a'], [{ id: 'a', x: 100010, y: -100020 }]);
  assert.equal(bounded.dx, -10); assert.equal(bounded.dy, 20);
});

test('snapping holds the original anchor through pointer jitter and releases beyond the wider threshold', () => {
  const nodes = [node('moving', 0, 0), node('target', 400, 300), node('competitor', 410, 500)];
  const options = { tolerance: 8, releaseTolerance: 13 };
  const snapAt = (x, previousGuides = []) => smartSnap(nodes, ['moving'], [{ id: 'moving', x, y: 0 }], { ...options, previousGuides });
  const first = snapAt(392), original = JSON.stringify(first);
  assert.equal(392 + first.dx, 400, 'capture is inclusive at eight pixels');
  assert.equal(407 + snapAt(407).dx, 410, 'a fresh gesture can choose the nearer neighbor');
  for (const x of [397, 402, 407, 413, 399]) {
    assert.equal(x + snapAt(x, first.guides).dx, 400, 'small wobble stays on the original anchor');
  }
  assert.equal(414 + snapAt(414, first.guides).dx, 410, 'deliberate movement releases the old anchor');
  assert.equal(JSON.stringify(first), original, 'previous results remain immutable');
});

test('snap state follows a surviving target, drops removed targets and respects constrained axes', () => {
  const moving = node('moving', 0, 0), target = node('target', 400, 300);
  const first = smartSnap([moving, target], ['moving'], [{ id: moving.id, x: 397, y: 297 }]);
  target.x = 403;
  const next = smartSnap([moving, target], ['moving'], [{ id: moving.id, x: 397, y: 297 }], { previousGuides: first.guides, axes: ['x'] });
  assert.equal(next.dx, 6); assert.equal(next.dy, 0); assert.ok(next.guides.every(guide => guide.axis === 'x'));
  assert.deepEqual(smartSnap([moving], ['moving'], [{ id: moving.id, x: 397, y: 297 }], { previousGuides: first.guides }), { dx: 0, dy: 0, guides: [] });
});

test('background frames and their contents do not magnetically snap to each other', () => {
  for (const shape of SHAPES.filter(isContainerShape)) {
    const frame = createNode(shape, 0, 0, { id: 'frame', w: 600, h: 400 });
    const content = node('content', 200, 100);
    assert.deepEqual(smartSnap([frame, content], [content.id], [{ id: content.id, x: 247, y: 167 }]), { dx: 0, dy: 0, guides: [] }, `${shape} does not attract content`);
    const internal = node('internal', 300, 200);
    assert.deepEqual(smartSnap([frame, internal], [frame.id], [{ id: frame.id, x: 3, y: 3 }]), { dx: 0, dy: 0, guides: [] }, `${shape} is not pulled by content`);
    assert.deepEqual(smartSnap([frame, content, internal], [frame.id, content.id], [{ id: frame.id, x: 3, y: 3 }, { id: content.id, x: 203, y: 103 }]), { dx: 0, dy: 0, guides: [] }, `${shape} selected with content`);
    const other = createNode(shape, 1000, 500, { id: 'other-frame', w: 600, h: 400 });
    const snapped = smartSnap([frame, internal, other], [frame.id], [{ id: frame.id, x: 997, y: 497 }]);
    assert.equal(snapped.dx, 3); assert.equal(snapped.dy, 3);
    assert.ok(snapped.guides.length > 0, 'frames still align with other frames');
  }
});

test('alignment modes use common group edges and centres without changing unselected nodes', () => {
  const cases = { left: n => n.x, center: n => n.x + n.w / 2, right: n => n.x + n.w, top: n => n.y, middle: n => n.y + n.h / 2, bottom: n => n.y + n.h };
  for (const [mode, position] of Object.entries(cases)) {
    const nodes = [node('a', 0, 0), node('b', 300, 200, { w: 160, h: 100 }), node('other', 800, 800)];
    assert.equal(alignNodes(nodes, ['a', 'b'], mode), true, mode);
    assert.equal(position(nodes[0]), position(nodes[1]), mode);
    assert.equal(nodes[2].x, 800);
    assert.equal(alignNodes(nodes, ['a', 'b'], mode), false, 'second alignment is a no-op');
  }
});

test('distribution equalizes gaps for mixed dimensions while keeping both outer endpoints', () => {
  for (const [mode, axis, size] of [['distribute-x', 'x', 'w'], ['distribute-y', 'y', 'h']]) {
    const nodes = [node('a', 0, 0), node('b', 180, 180, { w: 80, h: 40 }), node('c', 500, 500, { w: 140, h: 100 })];
    const start = nodes[0][axis], end = nodes[2][axis] + nodes[2][size];
    assert.equal(alignNodes(nodes, ['c', 'a', 'b'], mode), true);
    assert.equal(nodes[0][axis], start); assert.equal(nodes[2][axis] + nodes[2][size], end);
    assert.equal(nodes[1][axis] - nodes[0][axis] - nodes[0][size], nodes[2][axis] - nodes[1][axis] - nodes[1][size]);
  }
});

test('invalid distribution and out-of-bounds alignment leave the diagram unchanged', () => {
  const nodes = [node('a', 0, 0), node('b', 30, 20), node('c', 60, 40)];
  const original = JSON.stringify(nodes);
  assert.equal(alignNodes(nodes, ['a', 'b', 'c'], 'distribute-x'), false);
  assert.equal(JSON.stringify(nodes), original);
  const edge = [node('a', 100000, 0, { w: 4000 }), node('b', 99900, 0)];
  assert.equal(alignNodes(edge, ['a', 'b'], 'right'), false);
  assert.equal(edge[1].x, 99900);
});

test('distribution preserves the actual outer extent when a wide middle node protrudes', () => {
  const nodes = [node('a', 0, 0), node('b', 200, 0, { w: 500 }), node('c', 600, 0, { w: 50 })];
  assert.equal(alignNodes(nodes, ['a', 'b', 'c'], 'distribute-x'), true);
  assert.equal(nodes[0].x, 0);
  assert.equal(Math.max(...nodes.map(n => n.x + n.w)), 700);
  assert.equal(nodes[1].x - nodes[0].x - nodes[0].w, 25);
  assert.equal(nodes[2].x - nodes[1].x - nodes[1].w, 25);
});

test('matching size uses first selected node as reference and preserves positions', () => {
  const nodes = [node('a', 0, 0), node('b', 200, 200, { w: 180, h: 120 })];
  assert.equal(alignNodes(nodes, ['b', 'a'], 'match-width'), true);
  assert.equal(nodes[0].w, 180); assert.equal(nodes[0].x, 0);
  assert.equal(alignNodes(nodes, ['a', 'b'], 'match-height'), true);
  assert.equal(nodes[1].h, 60); assert.equal(nodes[1].y, 200);
});

test('connected placement leaves an 80px gap in every direction and avoids occupied slots', () => {
  const source = node('source', 0, 0);
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const diagram = doc([source]);
    const first = connectedNodePlacement(diagram, source.id, side);
    const placed = createNode('rect', first.x, first.y);
    const gap = side === 'right' ? placed.x - source.x - source.w : side === 'left' ? source.x - placed.x - placed.w : side === 'bottom' ? placed.y - source.y - source.h : source.y - placed.y - placed.h;
    assert.equal(gap, 80, side);
    diagram.nodes.push(placed);
    const second = connectedNodePlacement(diagram, source.id, side);
    assert.equal(overlap({ ...second, w: placed.w, h: placed.h }, placed), false, side);
    assert.equal(overlap({ ...second, w: placed.w, h: placed.h }, source), false, side);
  }
});

test('quick continuation stays inside background frames while avoiding actual occupied nodes', () => {
  const source = node('source', 0, 0);
  for (const shape of SHAPES.filter(isContainerShape)) {
    const frame = createNode(shape, -100, -100, { id: 'frame', w: 1000, h: 800 });
    const diagram = doc([frame, source]);
    for (const nextShape of ['document', 'parallelogram', 'database', 'predefined']) {
      const expected = connectedNodePlacement(doc([source]), source.id, 'right', nextShape);
      const point = connectedNodePlacement(diagram, source.id, 'right', nextShape);
      assert.deepEqual(point, expected, `${nextShape} fits within ${shape}`);
      const occupied = createNode(nextShape, point.x, point.y, { id: 'occupied' });
      const alternative = connectedNodePlacement(doc([...diagram.nodes, occupied]), source.id, 'right', nextShape);
      assert.equal(overlap({ ...alternative, w: occupied.w, h: occupied.h }, occupied), false);
    }
  }
});

test('placement stays finite and within document bounds near every corner', () => {
  for (const x of [-100000, 100000]) for (const y of [-100000, 100000]) for (const side of ['top', 'right', 'bottom', 'left']) {
    const source = node('source', x, y), point = connectedNodePlacement(doc([source]), source.id, side);
    assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
    assert.ok(Math.abs(point.x) <= 100000 && Math.abs(point.y) <= 100000);
    assert.equal(overlap({ ...point, w: 168, h: 64 }, source), false);
  }
});

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} should equal ${expected}`);
test('eight resize directions keep the opposite side fixed and never move inactive axes', () => {
  const original = [node('a', 100, 200, { w: 160, h: 80 })];
  const cases = {
    nw: [120, 210, 140, 70], n: [100, 210, 160, 70], ne: [100, 210, 180, 70],
    e: [100, 200, 180, 80], se: [100, 200, 180, 90], s: [100, 200, 160, 90],
    sw: [120, 200, 140, 90], w: [120, 200, 140, 80],
  };
  for (const [handle, expected] of Object.entries(cases)) {
    const result = resizeSelectionGeometry(original, handle, { x: 20, y: 10 });
    for (const [index, key] of ['x', 'y', 'w', 'h'].entries()) near(result.nodes[0][key], expected[index]);
  }
  assert.deepEqual(original[0], node('a', 100, 200, { w: 160, h: 80 }));
});

test('corner resizing keeps proportion with Shift, center with Alt, and supports both together', () => {
  const original = [node('a', 100, 200, { w: 160, h: 80 })];
  for (const handle of ['nw', 'ne', 'sw', 'se']) {
    const result = resizeSelectionGeometry(original, handle, {x:20,y:5}, { proportional:true, centered:true });
    const resized = result.nodes[0];
    near(resized.w / resized.h, 2); near(resized.x + resized.w / 2, 180); near(resized.y + resized.h / 2, 240);
  }
  const horizontal = resizeSelectionGeometry(original, 'e', {x:20,y:30}, {proportional:true,centered:true}).nodes[0];
  near(horizontal.x,80); near(horizontal.w,200); near(horizontal.y,200); near(horizontal.h,80);
});

test('resize snapping follows preference, keeps an untouched axis exact, and returns exactly to origin', () => {
  const original = [node('a', 103, 207, { w: 168, h: 64 })];
  const precise = resizeSelectionGeometry(original,'se',{x:7,y:7}).nodes[0];
  near(precise.w,175); near(precise.h,71);
  const snapped = resizeSelectionGeometry(original,'se',{x:7,y:0},{grid:true}).nodes[0];
  near(snapped.x+snapped.w,280); near(snapped.h,64);
  const back = resizeSelectionGeometry(original,'se',{x:0,y:0},{grid:true}).nodes[0];
  for(const key of ['x','y','w','h'])near(back[key],original[0][key]);
});

test('multi-resize scales node sizes and spacing together and stops at each member size limit', () => {
  const original = [node('a',0,0,{w:80,h:40}),node('b',160,80,{w:160,h:80})];
  const result=resizeSelectionGeometry(original,'se',{x:320,y:160});
  assert.deepEqual(result.nodes,[{id:'a',x:0,y:0,w:160,h:80},{id:'b',x:320,y:160,w:320,h:160}]);
  const minimum=resizeSelectionGeometry(original,'nw',{x:10000,y:10000},{proportional:true});
  near(minimum.scaleX,.6);near(minimum.scaleY,.6);
  for(const n of minimum.nodes){assert.ok(n.w>=40);assert.ok(n.h>=24);}
  const maximum=resizeSelectionGeometry(original,'se',{x:1000000,y:1000000},{proportional:true});
  near(maximum.nodes[1].w,4000);near(maximum.nodes[0].w/maximum.nodes[1].w,.5);
});

test('a shared resize stops at world limits without distorting relative geometry', () => {
  const original=[node('a',-99950,0,{w:100,h:60}),node('b',-99800,0,{w:100,h:60})];
  const result=resizeSelectionGeometry(original,'w',{x:-1000,y:0});
  assert.ok(result.nodes[0].x>=-100000);near(result.nodes[0].x,-100000);
  near((result.nodes[1].x-result.nodes[0].x)/result.nodes[0].w,1.5);
});

test('resizing a lone container frame keeps unscaled contents inside its title and borders', () => {
  const original=[node('frame',0,0,{w:500,h:300})];
  const child={parentId:'frame',x:60,y:70,w:200,h:80};
  for(const [handle,delta]of [['nw',{x:300,y:200}],['se',{x:-400,y:-250}]]){
    const result=resizeSelectionGeometry(original,handle,delta,{contained:[child]}).nodes[0];
    assert.ok(child.x>=result.x+8-1e-6);assert.ok(child.y>=result.y+30-1e-6);
    assert.ok(child.x+child.w<=result.x+result.w-8+1e-6);assert.ok(child.y+child.h<=result.y+result.h-8+1e-6);
  }
});

test('quick continuation reserves the actual requested dimensions and sanitizes invalid dimensions', () => {
  const source=node('source',0,0), obstacle=node('obstacle',400,-60,{w:200,h:200});
  const position=connectedNodePlacement(doc([source,obstacle]),source.id,'right','rect',{w:300,h:120});
  assert.ok(!overlap({...position,w:300,h:120},obstacle));
  const left=connectedNodePlacement(doc([source]),source.id,'left','rect',{w:300,h:120});
  near(left.x,-380);near(left.y,-30);
  assert.deepEqual(connectedNodePlacement(doc([source]),source.id,'left','rect',{w:NaN,h:Infinity}),connectedNodePlacement(doc([source]),source.id,'left','rect'));
});
