import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from '../dist/vendor-yjs.js';
import { createDiagram, createNode, createEdge } from '../dist/model.js';
import { createCollabDocument, materializeCollabDocument, validateCollabDocument, applyDiagramDiff, encodeBase64, decodeBase64 } from '../dist/collab-model.js';

const clone = value => JSON.parse(JSON.stringify(value));
function fixture() { const d = createDiagram('blank'); d.nodes = [createNode('rect', 0, 0, { id: 'n1', label: '甲乙' }), createNode('rect', 300, 0, { id: 'n2', label: '终点' })]; d.edges = [createEdge('n1', 'n2', { id: 'e1' })]; return d; }
function peers(t) { const base = fixture(), a = createCollabDocument(base), b = new Y.Doc(); Y.applyUpdate(b, Y.encodeStateAsUpdate(a)); t.after(() => { a.destroy(); b.destroy(); }); return { base, a, b }; }
function exchange(a, b) { const au = Y.encodeStateAsUpdate(a), bu = Y.encodeStateAsUpdate(b); Y.applyUpdate(a, bu); Y.applyUpdate(b, au); }

test('collaborative document round-trips all graph fields and rejects hidden data/shared types', () => {
  const original = fixture(), doc = createCollabDocument(original);
  assert.deepEqual(materializeCollabDocument(doc), original);
  doc.getMap('nodes').get('n1').set('owner', 'someone');
  assert.throws(() => validateCollabDocument(doc), /不支持的字段/);
  doc.getMap('nodes').get('n1').delete('owner'); doc.getMap('nodes').get('n1').set('label', 'wrong');
  assert.throws(() => validateCollabDocument(doc), /文字类型/); doc.destroy();
});

test('different fields on the same node merge; stale snapshot does not overwrite untouched peer fields', t => {
  const { base, a, b } = peers(t), move = clone(base), text = clone(base);
  move.nodes[0].x = 100; text.nodes[0].label = '甲乙丙';
  applyDiagramDiff(a, base, move, 'a'); applyDiagramDiff(b, base, text, 'b'); exchange(a, b);
  const merged = materializeCollabDocument(a); assert.equal(merged.nodes[0].x, 100); assert.equal(merged.nodes[0].label, '甲乙丙');
  assert.deepEqual(merged, materializeCollabDocument(b));
  const next = clone(base); next.nodes[0].fill = '#abcdef'; applyDiagramDiff(a, base, next, 'a');
  assert.equal(materializeCollabDocument(a).nodes[0].x, 100); assert.equal(materializeCollabDocument(a).nodes[0].label, '甲乙丙');
});

test('concurrent Y.Text insertions retain both writers and emoji boundaries', t => {
  const { base, a, b } = peers(t), left = clone(base), right = clone(base);
  left.nodes[0].label = '🙂甲乙'; right.nodes[0].label = '甲乙🙂';
  applyDiagramDiff(a, base, left, 'a'); applyDiagramDiff(b, base, right, 'b'); exchange(a, b);
  assert.equal(materializeCollabDocument(a).nodes[0].label, '🙂甲乙🙂');
  assert.deepEqual(materializeCollabDocument(a), materializeCollabDocument(b));
});

test('stale text rejection and failed validation are atomic, without partially changing another field', t => {
  const { base, a } = peers(t), newer = clone(base); newer.nodes[0].label = '远端'; applyDiagramDiff(a, base, newer, 'remote');
  const stale = clone(base); stale.name = '错误写入'; stale.nodes[0].label = '旧稿';
  assert.throws(() => applyDiagramDiff(a, base, stale, 'local'), error => error.code === 'stale_text');
  assert.equal(materializeCollabDocument(a).name, base.name);
  const oversized = materializeCollabDocument(a); oversized.nodes = Array.from({ length: 600 }, (_, i) => createNode('rect', 0, 0, { id: 'big' + i, label: '字'.repeat(3000) })); oversized.edges = [];
  assert.throws(() => applyDiagramDiff(a, materializeCollabDocument(a), oversized, 'local'), /容量/);
  assert.equal(materializeCollabDocument(a).nodes.length, 2);
});

test('peer deletion wins over stale field edits and concurrent orphan edges are safely hidden', t => {
  const { base, a, b } = peers(t), deleted = clone(base), modified = clone(base);
  deleted.nodes = deleted.nodes.filter(n => n.id !== 'n1'); deleted.edges = [];
  modified.nodes[0].fill = '#abcdef'; modified.edges.push(createEdge('n2', 'n1', { id: 'e2' }));
  applyDiagramDiff(a, base, deleted, 'a'); applyDiagramDiff(b, base, modified, 'b'); exchange(a, b);
  assert.deepEqual(materializeCollabDocument(a).nodes.map(n => n.id), ['n2']);
  assert.deepEqual(materializeCollabDocument(a).edges, []);
  b.getMap('edges').get('e2').set('hidden-owner', 'x'); assert.throws(() => validateCollabDocument(b), /不支持/);
});

test('local UndoManager only reverses local text and field changes, preserving peer changes', t => {
  const { base, a, b } = peers(t), origin = {}, manager = new Y.UndoManager([a.getMap('nodes'), a.getMap('edges')], { trackedOrigins: new Set([origin]), captureTimeout: 0 });
  const local = clone(base); local.nodes[0].label += '本地'; applyDiagramDiff(a, base, local, origin);
  const remote = clone(base); remote.nodes[0].label = '远端' + remote.nodes[0].label; remote.nodes[0].fill = '#abcdef'; applyDiagramDiff(b, base, remote, {});
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b), 'remote'); manager.undo();
  assert.equal(materializeCollabDocument(a).nodes[0].label, '远端甲乙'); assert.equal(materializeCollabDocument(a).nodes[0].fill, '#abcdef'); manager.destroy();
});

test('immutable metadata and invalid base64 cannot enter the shared model', t => {
  const { base, a } = peers(t), wrong = clone(base); wrong.id = 'different';
  assert.throws(() => applyDiagramDiff(a, base, wrong, {}), /编号和类型/);
  const state = Y.encodeStateAsUpdate(a); assert.deepEqual(decodeBase64(encodeBase64(state)), state);
  assert.throws(() => decodeBase64('bad!'), /编码/); assert.throws(() => decodeBase64(encodeBase64(state), 1), /编码|容量/);
});

test('undo of a local scalar change does not roll back a later peer write to that same field', t => {
  const { base, a, b } = peers(t), origin = {}, manager = new Y.UndoManager(a.getMap('nodes'), { trackedOrigins: new Set([origin]), captureTimeout: 0 });
  const local = clone(base); local.nodes[0].fill = '#112233'; applyDiagramDiff(a, base, local, origin);
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a), 'remote');
  const before = materializeCollabDocument(b), remote = clone(before); remote.nodes[0].fill = '#abcdef'; applyDiagramDiff(b, before, remote, {});
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b), 'remote'); manager.undo();
  assert.equal(materializeCollabDocument(a).nodes[0].fill, '#abcdef'); manager.destroy();
});
