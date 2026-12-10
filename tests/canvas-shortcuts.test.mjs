import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const app = readFileSync(new URL('../dist/app.js', import.meta.url), 'utf8');
const enhancements = readFileSync(new URL('../dist/enhancements.js', import.meta.url), 'utf8');
function section(text, from, to) {
  const start = text.indexOf(from), end = text.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `Missing handler boundary: ${from}`);
  return text.slice(start, end);
}
const target = (tag = 'svg', editing = false) => ({
  isContentEditable: editing !== false,
  closest(selector) {
    if (['input', 'textarea', 'select'].includes(tag) && selector.split(',').includes(tag)) return this;
    if (editing === true && selector.includes('[contenteditable="true"]')) return this;
    if (tag === 'menu' && selector.includes('.floating-menu')) return this;
    return null;
  },
});

// Execute both shipped keyboard listeners in browser capture/bubble order.
// Rendering and command bodies are adapters; this checks routing/prevention of
// actual browser KeyboardEvent key/code values, not a duplicate shortcut map.
function harness() {
  const listeners = [], calls = [], modal = { open: false };
  const c = vm.createContext({
    document: { addEventListener: (type, callback, capture = false) => listeners.push({ type, callback, capture }), querySelector: () => modal, body: { classList: { remove() {} } } },
    homeVisible: false, workspaceLocked: false, $: () => modal, menu: null,
    doc: { kind: 'flow', nodes: [{ id: 'selected' }], edges: [] },
    canvas: { getSelection: () => ({ nodes: ['selected'], edges: [] }), setSelection: () => calls.push('select-all'), moveSelection: (...args) => calls.push(['move', ...args]), fit: () => calls.push('fit'), setFormatPainter() {} },
    enhancedUI: { continueDrawing: (side, options) => calls.push(['continue', side, options.choose]) },
    actions: Object.fromEntries(['group', 'ungroup', 'toggle-lock', 'layer-backward', 'layer-forward', 'layer-back', 'layer-front'].map(name => [name, () => calls.push(name)])),
    restore: direction => calls.push(direction), duplicateSelection: () => calls.push('duplicate'), saveWorkspace: () => calls.push('save'),
    removeSelected: () => calls.push('delete'), selectedNodes: () => [{ id: 'selected' }], openEdit: () => calls.push('edit'), addBranch: () => calls.push('branch'),
    setTool: tool => calls.push(['tool', tool]), addShape: shape => calls.push(['shape', shape]),
    paintFormat: () => calls.push('paint'), updatePainter() {}, closeMenus() {},
  });
  vm.runInContext(section(app, '// Capture also reaches', "window.addEventListener('storage'"), c);
  vm.runInContext(section(enhancements, "  document.addEventListener('keydown',event=>{", "  window.addEventListener('resize'"), c);
  return { c, calls, modal, key(key, options = {}) {
    const event = { key, code: '', target: target(), metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false,
      prevented: false, stopped: false, immediate: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, stopImmediatePropagation() { this.stopped = true; this.immediate = true; }, ...options };
    for (const capture of [true, false]) {
      if (!capture && event.stopped) break;
      for (const listener of listeners.filter(item => item.capture === capture)) { listener.callback(event); if (event.immediate) break; }
    }
    return event;
  } };
}

for (const modifier of ['metaKey', 'ctrlKey']) {
  test(`${modifier} bracket commands recognize real shifted keys and physical codes`, () => {
    for (const [key, code, shiftKey, command] of [
      ['[', 'BracketLeft', false, 'layer-backward'], [']', 'BracketRight', false, 'layer-forward'],
      ['{', 'BracketLeft', true, 'layer-back'], ['}', 'BracketRight', true, 'layer-front'],
      ['{', '', true, 'layer-back'], ['}', '', true, 'layer-front'],
    ]) {
      const h = harness(), event = h.key(key, { code, shiftKey, [modifier]: true });
      assert.equal(event.prevented, true); assert.deepEqual(h.calls, [command]);
    }
  });
}

for (const [tag, editing] of [['input', false], ['textarea', false], ['select', false], ['div', true], ['div', ''], ['span', 'inherited'], ['div', 'plaintext-only']]) {
  test(`all graph shortcuts leave native text editing alone for ${tag}/${String(editing)}`, () => {
    for (const [key, options] of [['Delete', {}], ['a', { metaKey: true }], ['z', { ctrlKey: true }], ['g', { ctrlKey: true }], ['}', { metaKey: true, shiftKey: true }], ['c', { ctrlKey: true, shiftKey: true }], ['ArrowRight', { altKey: true }]]) {
      const h = harness(), event = h.key(key, { ...options, target: target(tag, editing) });
      assert.equal(event.prevented, false, key); assert.deepEqual(h.calls, [], key);
    }
  });
}

test('copy, cut and paste retain native clipboard events instead of invoking command or permission paths', () => {
  for (const readOnly of [false, true]) for (const key of ['c', 'x', 'v']) {
    const h = harness(); h.c.canvas.readOnly = readOnly;
    const event = h.key(key, { metaKey: true });
    assert.equal(event.prevented, false); assert.deepEqual(h.calls, []);
  }
});

test('address bar, grouping, locking and format-painter shortcuts remain distinct', () => {
  const h = harness();
  assert.equal(h.key('l', { metaKey: true }).prevented, false);
  h.key('g', { metaKey: true }); h.key('G', { metaKey: true, shiftKey: true });
  h.key('L', { metaKey: true, shiftKey: true }); h.key('C', { metaKey: true, shiftKey: true });
  assert.deepEqual(h.calls, ['group', 'ungroup', 'toggle-lock', 'paint']);
});

test('Alt arrows continue in all four directions and Shift opens the shape chooser', () => {
  for (const [key, side] of [['ArrowUp', 'top'], ['ArrowRight', 'right'], ['ArrowDown', 'bottom'], ['ArrowLeft', 'left']]) for (const choose of [false, true]) {
    const h = harness(), event = h.key(key, { altKey: true, shiftKey: choose });
    assert.equal(event.prevented, true); assert.deepEqual(h.calls, [['continue', side, choose]]);
  }
});

test('a shape chooser owns its keyboard navigation and never starts another drawing action', () => {
  const h = harness();
  assert.equal(h.key('ArrowRight', { altKey: true, target: target('menu') }).prevented, false);
  assert.deepEqual(h.calls, []);
});
