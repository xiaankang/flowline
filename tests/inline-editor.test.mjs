import test from 'node:test';
import assert from 'node:assert/strict';
import { installEnhancements } from '../dist/enhancements.js';
import { createDiagram, createNode } from '../dist/model.js';

function harness(t, shape = 'circle', overrides = {}, kind = 'flow', options = {}) {
  const listeners = new Map(), created = [], commits = [], visible = [], field = { value: '' };
  let doc = createDiagram('blank'), viewport = { x: 50, y: 40, zoom: 1 };
  const node = createNode(shape, 100, 120, overrides); doc.nodes.push(node);
  const prior = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage };
  const element = () => ({ style: {}, listeners: {}, addEventListener(type, listener) { this.listeners[type] = listener; } });
  globalThis.document = {
    addEventListener(type, listener) { listeners.set(type, listener); },
    querySelector: selector => selector === '#node-label' ? field : selector === '#modal' ? { open: false } : { textContent: '' },
    querySelectorAll: () => [],
    createElement() {
      const wrapper = element(), input = { ...element(), value: '', scrollHeight: 22, focus() {}, select() {} };
      const hint = { style: {}, offsetWidth: 260, offsetHeight: 32 }, save = {}, cancel = {};
      wrapper.querySelector = selector => ({ textarea: input, '.inline-editor-hint': hint, '[aria-label="保存文字"]': save, '[aria-label="取消编辑"]': cancel })[selector];
      wrapper.classList = { toggle() {} }; wrapper.remove = () => { wrapper.removed = true; };
      wrapper.contains = target => target === input;
      created.push({ wrapper, input, hint, save, cancel }); return wrapper;
    },
  };
  globalThis.window = { addEventListener() {} };
  globalThis.localStorage = { getItem: () => null };
  t.after(() => { for (const [key, value] of Object.entries(prior)) value === undefined ? delete globalThis[key] : globalThis[key] = value; });
  const canvas = { readOnly: false, setPreferences() {}, suspendInteractions() {}, render() {}, svg: { focus() {} },
    setEditingLabel(value) { visible.push(value); }, getSelection: () => ({ nodes: [node.id], edges: [] }),
    getViewport: () => viewport, container: { append() {}, getBoundingClientRect: () => ({ width: 1000, height: 800 }) },
  };
  doc.kind=kind; const actions={child:()=>commits.push('add-child')};
  const ui = installEnhancements({ canvas, getDoc: () => doc, commit: () => commits.push(node.label), toast() {}, actions, icon: () => '', ...options });
  const key = (name, extra = {}) => created.at(-1).input.listeners.keydown({ key: name, preventDefault() {}, stopPropagation() {}, ...extra });
  return { ui, node, canvas, commits, visible, field, created, key, viewport: value => { viewport = value; ui.positionEditor(); }, switchDoc() { doc = createDiagram('blank'); ui.positionEditor(); } };
}

function nearStyle(style, property, expected) {
  const value = Number(style.cssText.match(new RegExp(`(?:^|;)${property}:([\\d.-]+)px`))?.[1]);
  assert.ok(Math.abs(value - expected) < .001, `${property}: expected ${expected}, got ${value}`);
}

test('inline circle text follows its inscribed area and zoom instead of a minimum rectangular overlay', t => {
  const h = harness(t); h.ui.edit({ type: 'node', id: h.node.id });
  const { wrapper, input } = h.created.at(-1);
  for (const [property, value] of Object.entries({ left: 198, top: 208, width: 71.04, height: 67.2 })) nearStyle(wrapper.style, property, value);
  assert.match(input.style.cssText, /font-size:15px;transform:rotate\(0deg\)/);
  assert.deepEqual(h.visible.at(-1), { type: 'node', id: h.node.id });
  h.viewport({ x: 10, y: 20, zoom: .5 });
  for (const [property, value] of Object.entries({ left: 84, top: 104, width: 35.52, height: 33.6 })) nearStyle(wrapper.style, property, value);
  assert.match(input.style.cssText, /font-size:7.5px/);
});

test('vertical swimlane edits use the title center and rotation without moving the shape', t => {
  const h = harness(t, 'swimlane-v'); h.ui.edit({ type: 'node', id: h.node.id });
  const { wrapper, input } = h.created.at(-1);
  for (const [property, value] of Object.entries({ left: 174, top: 420, width: 496, height: 40 })) nearStyle(wrapper.style, property, value);
  assert.match(input.style.cssText, /transform:rotate\(-90deg\)/);
  assert.equal(h.node.x, 100); assert.equal(h.node.y, 120);
});

test('blank, multiline and cancelled drafts preserve the document until explicitly committed', t => {
  const h = harness(t, 'actor'); h.ui.edit({ type: 'node', id: h.node.id });
  let input = h.created.at(-1).input; input.value = '审核员\n第二行'; input.listeners.input();
  assert.equal(h.node.label, ''); assert.equal(h.ui.getDraft().nodes[0].label, input.value);
  h.key('Enter', { isComposing: true }); h.key('Enter', { shiftKey: true }); assert.equal(h.commits.length, 0);
  h.key('Escape'); assert.equal(h.node.label, ''); assert.equal(h.commits.length, 0); assert.equal(h.visible.at(-1), null);
  h.ui.edit({ type: 'node', id: h.node.id }); input = h.created.at(-1).input; input.value = '审核员';
  h.key('Enter'); assert.deepEqual(h.commits, ['审核员']); assert.equal(h.field.value, '审核员'); assert.equal(h.visible.at(-1), null);
  h.ui.edit({ type: 'node', id: h.node.id }); input = h.created.at(-1).input; input.value = ''; input.listeners.blur();
  assert.deepEqual(h.commits, ['审核员', '']); assert.equal(h.visible.at(-1), null);
});

test('document switches and permission changes never commit an obsolete inline draft', t => {
  const h = harness(t); h.ui.edit({ type: 'node', id: h.node.id });
  h.created.at(-1).input.value = '不应保存'; h.canvas.readOnly = true; h.ui.finishEdit();
  assert.equal(h.node.label, '圆形'); assert.equal(h.commits.length, 0); assert.equal(h.visible.at(-1), null);
  h.canvas.readOnly = false; h.ui.edit({ type: 'node', id: h.node.id });
  h.created.at(-1).input.value = '旧文件草稿'; h.switchDoc();
  assert.equal(h.node.label, '圆形'); assert.equal(h.commits.length, 0); assert.equal(h.visible.at(-1), null);
});

for (const kind of ['flow','mind']) test(`${kind} inline Tab preserves native focus except unmodified mind child creation`, t => {
  const h=harness(t,'round',{},kind);h.ui.edit({type:'node',id:h.node.id});
  h.created.at(-1).input.value='真实主题';
  for(const modifiers of [{shiftKey:true},{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true}])h.key('Tab',modifiers);
  assert.deepEqual(h.commits,[]);
  h.key('Tab');assert.deepEqual(h.commits,kind==='mind'?['真实主题','add-child']:[]);
  if(kind==='mind')assert.match(h.created.at(-1).wrapper.innerHTML,/Tab 子主题/);
});

test('shared mind quick drawing does not mutate live nodes or open an editor on a stale layout', async t => {
  let proposal, original, selection;
  const h=harness(t,'round',{},'mind',{
    getRoom:()=>({id:'shared'}),
    async applyRoomMindChange(next,base){proposal=next;original=base;return false;},
  });
  h.canvas.setSelection=ids=>{selection=ids;};
  assert.equal(await h.ui.continueDrawing('right'),false);
  assert.equal(original.nodes.length,1);
  assert.equal(proposal.nodes.length,2);
  assert.deepEqual(h.node,original.nodes[0]);
  assert.equal(selection,undefined);assert.deepEqual(h.commits,[]);assert.deepEqual(h.created,[]);
  assert.equal(await h.ui.continueDrawing('left'),false);
  assert.equal(original.nodes.length,1);
});
