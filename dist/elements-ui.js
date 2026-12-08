import { SHAPE_CATALOG, SHAPE_GROUPS, createNode, nodeMarkup, edgeAppearance, edgeMarkerMarkup } from './model.js';
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const EDGE_ROUTES = [['orthogonal', '折线'], ['straight', '直线'], ['curve', '曲线']];
export const EDGE_STYLES = [['solid', '实线'], ['dashed', '虚线'], ['dotted', '点线'], ['dashdot', '点划线']];
export const EDGE_ARROWS = [['auto', '跟随画布'], ['none', '无'], ['arrow', '实心箭头'], ['open', '开放箭头'], ['triangle', '空心三角'], ['diamond', '菱形'], ['circle', '圆点']];
export const CONNECTION_PRESETS = [
  { id: 'flow', label: '折线箭头', route: 'orthogonal', style: 'solid', startArrow: 'none', endArrow: 'arrow', lineWidth: 1.8 },
  { id: 'plain', label: '普通直线', route: 'straight', style: 'solid', startArrow: 'none', endArrow: 'none', lineWidth: 1.8 },
  { id: 'curve', label: '曲线箭头', route: 'curve', style: 'solid', startArrow: 'none', endArrow: 'arrow', lineWidth: 1.8 },
  { id: 'dependency', label: '虚线关联', route: 'straight', style: 'dashed', startArrow: 'none', endArrow: 'open', lineWidth: 1.8 },
  { id: 'both', label: '双向箭头', route: 'straight', style: 'solid', startArrow: 'arrow', endArrow: 'arrow', lineWidth: 1.8 },
  { id: 'diamond', label: '菱形关联', route: 'orthogonal', style: 'solid', startArrow: 'diamond', endArrow: 'none', lineWidth: 1.8 },
];
export function edgePreset(id) {
  const preset = CONNECTION_PRESETS.find(item => item.id === id);
  if (!preset) return null;
  const { id: ignoredId, label: ignoredLabel, ...style } = preset;
  return style;
}
export function filteredShapes(query = '', category = 'all') {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return SHAPE_CATALOG.filter(item => (category === 'all' || item.category === category) && words.every(word => `${item.label} ${item.id} ${Array.isArray(item.keywords) ? item.keywords.join(' ') : item.keywords || ''}`.toLocaleLowerCase().includes(word)));
}
export function shapeOptions(current) {
  return SHAPE_GROUPS.map(group => `<optgroup label="${esc(group.label)}">${SHAPE_CATALOG.filter(item => item.category === group.id).map(item => `<option value="${item.id}" ${item.id === current ? 'selected' : ''}>${esc(item.label)}</option>`).join('')}</optgroup>`).join('');
}
export function setShapeDragImage(event, button) {
  // Capture the visible SVG only. Its isolated paint context (see styles.css)
  // keeps the native preview clear of the button's background and sibling label.
  const graphic = button?.querySelector('svg');
  if (!graphic || typeof event.dataTransfer?.setDragImage !== 'function') return false;
  const { width, height } = graphic.getBoundingClientRect();
  if (!width || !height) return false;
  event.dataTransfer.setDragImage(graphic, width / 2, height / 2);
  return true;
}
export function connectionPreview(edge, kind = 'flow', prefix = 'line-sample') {
  const { lineWidth, dashArray, startArrow, endArrow } = edgeAppearance(edge, kind);
  const color = /^#[\da-f]{3,8}$/i.test(edge.color || '') ? edge.color : '#64719a';
  const d = edge.route === 'curve' ? 'M 18 42 C 56 42 52 16 90 16' : edge.route === 'straight' ? 'M 18 38 L 90 20' : 'M 18 42 H 54 V 16 H 90';
  return `<svg viewBox="0 0 108 58" aria-hidden="true"><defs>${edgeMarkerMarkup(prefix + '-start', startArrow, color)}${edgeMarkerMarkup(prefix + '-end', endArrow, color)}</defs><path d="${d}" fill="none" stroke="${color}" stroke-width="${lineWidth}" stroke-linecap="round" stroke-linejoin="round"${dashArray ? ` stroke-dasharray="${dashArray}"` : ''}${startArrow === 'none' ? '' : ` marker-start="url(#${prefix}-start)"`}${endArrow === 'none' ? '' : ` marker-end="url(#${prefix}-end)"`}/></svg>`;
}
export function renderConnectionPresets() {
  return CONNECTION_PRESETS.map(preset => `<button class="connection-preset" data-edge-preset="${preset.id}" title="选择连线后应用，或绘制新连线" aria-label="${preset.label}">${connectionPreview(preset, 'flow', 'preset-' + preset.id)}<span>${preset.label}</span></button>`).join('');
}
export function edgeInspector(edge, kind, multiple = false) {
  const select = (prop, label, values, current) => `<label class="field">${label}<select data-edge-prop="${prop}" aria-label="${label}">${values.map(([value, text]) => `<option value="${value}" ${String(current) === String(value) ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
  return `<div class="inspector-section"><div class="connection-preview" id="edge-style-preview">${connectionPreview(edge, kind, 'inspector-line')}</div>${multiple ? '<p class="panel-note">样式修改应用到所有选中的连线。</p>' : ''}<label class="field">连线文字<input data-edge-prop="label" aria-label="连线文字" maxlength="200" value="${esc(edge.label)}"></label></div><div class="inspector-section"><div class="section-title">线条外观</div><div class="field-grid">${select('route', '连线路径', EDGE_ROUTES, edge.route)}${select('style', '线条样式', EDGE_STYLES, edge.style)}${select('lineWidth', '线条粗细', [...new Set([1, 1.8, 2, 3, 4, 6, 8, edge.lineWidth ?? 1.8])].sort((a,b)=>a-b).map(value => [value, `${value} px`]), edge.lineWidth ?? 1.8)}<label class="field">连线颜色<input type="color" data-edge-prop="color" aria-label="连线颜色" value="${edge.color.length === 4 ? '#' + [...edge.color.slice(1)].map(c => c+c).join('') : edge.color.slice(0,7)}"></label></div></div><div class="inspector-section"><div class="section-title">两端标记</div>${select('startArrow', '起点标记', EDGE_ARROWS, edge.startArrow ?? 'auto')}${select('endArrow', '终点标记', EDGE_ARROWS, edge.endArrow ?? 'auto')}<button class="button full" data-action="reverse-edge">反转连接方向</button></div>`;
}
export function installShapeLibrary() {
  const search = document.querySelector('#shape-search'), category = document.querySelector('#shape-category');
  const results = document.querySelector('#shape-results'), count = document.querySelector('#shape-result-count');
  category.innerHTML = '<option value="all">全部分类</option>' + SHAPE_GROUPS.map(group => `<option value="${group.id}">${esc(group.label)}</option>`).join('');
  const render = () => {
    const shapes = filteredShapes(search.value, category.value), searching = !!search.value.trim() || category.value !== 'all';
    count.textContent = `${shapes.length} 个图形 · 点击或拖入画布`;
    results.innerHTML = shapes.length ? SHAPE_GROUPS.map((group, index) => {
      const groupShapes = shapes.filter(shape => shape.category === group.id);
      if (!groupShapes.length) return '';
      return `<details class="shape-group" ${searching || index < 2 ? 'open' : ''}><summary>${esc(group.label)}<span>${groupShapes.length}</span></summary><div class="shape-grid">${groupShapes.map(item => {
        const node = createNode(item.id, 0, 0, { label: item.id === 'text' ? 'T' : '', fill: '#ffffff', stroke: '#758099', ...(item.id === 'text' ? { fontSize: 64 } : {}) });
        return `<button class="shape-item" draggable="true" data-shape="${item.id}" aria-label="添加${esc(item.label)}" title="${esc(item.label)}：点击添加或拖入画布"><svg viewBox="-10 -10 ${node.w+20} ${node.h+20}" aria-hidden="true">${nodeMarkup(node)}</svg><span>${esc(item.label)}</span></button>`;
      }).join('')}</div></details>`;
    }).join('') : '<p class="shape-empty">没有找到图形，试试“文档”“箭头”或“泳道”。</p>';
  };
  search.addEventListener('input', render); category.addEventListener('change', render);
  render();
  document.querySelector('#connection-presets').innerHTML = renderConnectionPresets();
}
