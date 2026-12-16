import { descendants, groupSelection, expandGroupSelection, movableSelection, reparentDropped, translatedEdges } from './graph-structure.js';
import { SHAPES, nodeMarkup, nodeAnchor, isContainerShape, edgeGeometry, edgeGeometries, movedEdgeGeometries, edgeAppearance, edgeMarkerMarkup, diagramBounds, createEdge, createNode } from './model.js';
import { findDirectionalNeighbor, smartSnap, resizeSelectionGeometry } from './interactions.js';
import { branchIndex, branchVisibility, revealBranches } from './diagram-navigation-model.js';
import { dragConnectorPoint } from './connector-routing.js';

const NS = 'http://www.w3.org/2000/svg';
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const isInput = (target) => target instanceof Element && !!target.closest('input,textarea,select,[contenteditable="true"],[role="dialog"]');
const SIDES = ['top', 'right', 'bottom', 'left'];
const anchors = node => Object.fromEntries(SIDES.map(side => [side, nodeAnchor(node, side)]));
const connectionSides = (source, target, sourceSide, targetSide) => {
  const dx = target.x + target.w / 2 - source.x - source.w / 2;
  const dy = target.y + target.h / 2 - source.y - source.h / 2;
  const horizontal = Math.abs(dx) >= Math.abs(dy);
  return {
    sourceSide: SIDES.includes(sourceSide) ? sourceSide : horizontal ? dx >= 0 ? 'right' : 'left' : dy >= 0 ? 'bottom' : 'top',
    targetSide: SIDES.includes(targetSide) ? targetSide : horizontal ? dx >= 0 ? 'left' : 'right' : dy >= 0 ? 'top' : 'bottom'
  };
};

const revealAxis = (zoom, start, size, offset, frameStart, frameSize) => {
  const first = start*zoom+offset, extent = size*zoom;
  // An oversized topic cannot fit without changing zoom. Keep its center
  // reachable instead of oscillating between its two clipped edges.
  if (extent > frameSize) return frameStart+(frameSize-extent)/2-start*zoom;
  if (first < frameStart) return offset+frameStart-first;
  if (first+extent > frameStart+frameSize) return offset+frameStart+frameSize-first-extent;
  return offset;
};

function portTransform(node, side, zoom) {
  const anchor = nodeAnchor(node, side);
  // Controls sit beyond the selection frame even for inset outlines such
  // as triangles or actors. Edge geometry still uses the real anchor.
  const offset = 26 / zoom;
  const px = side === 'left' ? -offset : side === 'right' ? node.w + offset : anchor.x - node.x;
  const py = side === 'top' ? -offset : side === 'bottom' ? node.h + offset : anchor.y - node.y;
  return `translate(${px},${py}) scale(${1 / zoom})`;
}

function positionPorts(group, nodes, zoom) {
  for (const port of group.querySelectorAll('[data-port]')) {
    const node = nodes.get(port.getAttribute('data-owner'));
    port.setAttribute('transform', portTransform(node, port.getAttribute('data-port'), zoom));
  }
}

function foldTransform(node, zoom) {
  const offset = Math.max(16, 21 - node.w * zoom / 2) / zoom;
  return `translate(${node.w + offset},${-30 / zoom}) scale(${1 / zoom})`;
}

export class DiagramCanvas {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.doc = { nodes: [], edges: [], kind: 'flow' };
    this.selectedNodes = new Set();
    this.selectedEdges = new Set();
    this.collapsedNodes = new Set();
    this.viewport = { x: 0, y: 0, zoom: 1 };
    this.tool = 'select';
    this.space = false;
    this.action = null;
    this.pendingConnection = null;
    this.connectionDefaults = {};
    this.lastClick = null;
    this.preferences = { hoverConnect: true, smartGuides: true, grid: true };
    this.hover = null;
    this.portHoverNodeId = null;
    this.hoverTimer = null;
    this.hoverFrame = null;
    this.guides = [];
    this.formatPainter = null;
    this.lastPointer = null;
    this.pointer = { x: 0, y: 0 };
    this.listeners = [];
    this.markerId = `flow-arrow-${Math.random().toString(36).slice(2)}`;
    this.svg = document.createElementNS(NS, 'svg');
    this.svg.setAttribute('class', 'diagram-canvas');
    this.svg.setAttribute('role', 'application');
    this.svg.setAttribute('aria-label', '绘图画布，可拖动图形、连接节点和缩放');
    this.svg.setAttribute('tabindex', '0');
    this.svg.setAttribute('data-keyboard-focus', 'false');
    this.svg.setAttribute('data-input-modality', 'pointer');
    this.svg.style.cssText = 'display:block;width:100%;height:100%;min-height:200px;touch-action:none;outline-offset:-3px;user-select:none;';
    container.append(this.svg);
    this.listen(this.svg, 'pointerdown', (event) => this.pointerDown(event));
    this.listen(this.svg, 'pointermove', (event) => this.pointerMove(event));
    this.listen(this.svg, 'pointerup', (event) => this.pointerUp(event));
    this.listen(this.svg, 'pointercancel', (event) => { if (this.action?.pointerId === event.pointerId) this.cancelAction(); });
    this.listen(this.svg, 'lostpointercapture', (event) => { if (this.action?.pointerId === event.pointerId) this.cancelAction(); });
    this.listen(this.svg, 'wheel', (event) => this.wheel(event), { passive: false });
    this.listen(this.svg, 'contextmenu', (event) => this.contextMenu(event));
    this.listen(this.svg, 'keydown', (event) => {
      const toggle = event.target.closest('[data-fold-node]');
      if (!toggle || event.isComposing || !['Enter', ' '].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const id = toggle.getAttribute('data-fold-node'); this.toggleBranch(id);
      [...this.svg.querySelectorAll('[data-fold-node]')].find(button => button.getAttribute('data-fold-node') === id)?.focus();
    });
    this.listen(window, 'pointermove', (event) => this.trackHover(event));
    this.listen(window, 'pointerout', (event) => { if (!event.relatedTarget) { this.setPortHover(null); this.cancelHover(); } });
    this.listen(window, 'pointerdown', (event) => { if (!this.svg.contains(event.target)) { this.setPortHover(null); this.cancelHover(); } }, true);
    this.listen(window, 'focusin', (event) => { if (!this.svg.contains(event.target)) { this.setPortHover(null); this.cancelHover(); } });
    this.listen(document, 'visibilitychange', () => { if (document.hidden) this.suspendInteractions(); });
    this.listen(this.svg, 'dragover', (event) => { if (event.dataTransfer?.types.includes('application/x-flowline-shape')) { event.preventDefault(); event.dataTransfer.dropEffect = 'copy'; } });
    this.listen(this.svg, 'drop', (event) => this.drop(event));
    this.listen(window, 'keydown', (event) => {
      if (event.code === 'Tab') { this.svg.setAttribute('data-keyboard-focus', 'true'); this.svg.setAttribute('data-input-modality', 'keyboard'); }
      if (event.code === 'Escape') {
        this.setTool('select');
        if (this.formatPainter) { this.setFormatPainter(null); this.callbacks.onFormatPainted?.({ cancelled: true }); }
      }
      if (isInput(event.target)) return;
      if (event.code === 'Space') { event.preventDefault(); this.cancelHover(); this.space = true; this.updateCursor(); }
    });
    this.listen(window, 'keyup', (event) => { if (event.code === 'Space') { this.space = false; this.updateCursor(); } });
    this.listen(window, 'blur', () => { this.space = false; this.suspendInteractions(); this.updateCursor(); });
    this.observer = new ResizeObserver(() => this.resizeViewport());
    this.observer.observe(container);
    this.render();
  }

  listen(target, type, handler, options) {
    target.addEventListener(type, handler, options);
    this.listeners.push(() => target.removeEventListener(type, handler, options));
  }

  setDocument(doc, { fit = false } = {}) {
    this.suspendInteractions();
    if (this.formatPainter) { this.formatPainter = null; this.callbacks.onFormatPainted?.({ cancelled: true }); }
    if (this.doc.id !== doc.id) { this.collapsedNodes = new Set(); this.fitZoomFloor = .2; }
    this.doc = doc;
    this.pendingConnection = null;
    this.lastClick = null;
    const visible = this.getVisibleDocument();
    this.selectedNodes = new Set([...this.selectedNodes].filter((id) => visible.nodes.some((node) => node.id === id)));
    this.selectedEdges = new Set([...this.selectedEdges].filter((id) => visible.edges.some((edge) => edge.id === id)));
    if (fit) this.fit(); else this.render();
    this.callbacks.onSelection?.(this.getSelection());
  }

  setReadOnly(value) {const next=!!value;if(this.readOnly===next)return;this.suspendInteractions();this.readOnly=next;if(next){this.formatPainter=null;if(this.tool==='connect')this.tool='select';}this.render();this.callbacks.onToolChange?.(this.tool);}
  getVisibleDocument() { const view = branchVisibility(this.doc, this.collapsedNodes); return { ...this.doc, nodes: view.nodes, edges: view.edges }; }
  getCollapsed() { return [...(this.collapsedNodes || [])]; }
  setCollapsed(ids = [], { notify = false } = {}) {
    this.suspendInteractions();
    const view = branchVisibility(this.doc, ids);
    this.collapsedNodes = view.folded;
    const previous = JSON.stringify(this.getSelection());
    this.selectedNodes = new Set([...this.selectedNodes].filter(id => !view.hidden.has(id)));
    this.selectedEdges = new Set([...this.selectedEdges].filter(id => view.edges.some(edge => edge.id === id)));
    this.render();
    if (previous !== JSON.stringify(this.getSelection())) this.callbacks.onSelection?.(this.getSelection());
    if (notify) this.callbacks.onFoldChange?.(this.getCollapsed());
  }
  toggleBranch(id) {
    const index = branchIndex(this.doc);
    if (!index.valid || !index.descendants.get(id)) return false;
    const next = new Set(this.collapsedNodes || []);
    if (next.has(id)) next.delete(id); else next.add(id);
    this.setCollapsed(next, { notify: true }); return true;
  }
  focusElements({ nodes = [], edges = [], fit = false } = {}) {
    this.suspendInteractions();
    const edgeSet = new Set(edges), nodeSet = new Set(nodes);
    for (const edge of this.doc.edges) if (edgeSet.has(edge.id)) { nodeSet.add(edge.source); nodeSet.add(edge.target); }
    const next = revealBranches(this.doc, this.collapsedNodes, nodeSet);
    this.setCollapsed(next, { notify: true });
    const targets = this.doc.nodes.filter(node => nodeSet.has(node.id));
    if (!targets.length) return false;
    const bounds = diagramBounds(targets, 0), frame = this.fitFrame(), { zoom } = this.viewport;
    // Ordinary topic navigation keeps the user's scale. A search for an edge
    // or several nodes still needs to reveal the whole result when it cannot
    // fit at that scale; explicit fit is available for callers that request it.
    if (fit || targets.length > 1 && (bounds.width*zoom > frame.width || bounds.height*zoom > frame.height)) {
      this.viewport = this.fittedViewport(diagramBounds(targets, 70));
      this.fitZoomFloor = Math.min(this.fitZoomFloor ?? .2, this.viewport.zoom);
    } else {
      this.viewport = { x: revealAxis(zoom, bounds.x,bounds.width,this.viewport.x,frame.x,frame.width), y: revealAxis(zoom, bounds.y,bounds.height,this.viewport.y,frame.y,frame.height), zoom };
    }
    this.setSelection(nodes, edges); this.callbacks.onViewport?.(this.getViewport()); return true;
  }
  setEditingLabel(value = null) { this.editingLabel = value; if (value) this.setPortHover(null); this.render(); }
  getSelection() { return { nodes: [...this.selectedNodes], edges: [...this.selectedEdges] }; }
  setSelection(nodeIds = [], edgeIds = []) {
    this.cancelHover(false);
    const visible = this.getVisibleDocument();
    this.selectedNodes = new Set(nodeIds.filter((id) => visible.nodes.some((node) => node.id === id)));
    this.selectedEdges = new Set(edgeIds.filter((id) => visible.edges.some((edge) => edge.id === id)));
    if (!this.selectedNodes.size) this.setPortHover(null);
    this.render();
    this.callbacks.onSelection?.(this.getSelection());
  }
  nodeSelection(id, individual = false) {
    return individual ? [id] : [...expandGroupSelection(this.doc, [groupSelection(this.doc, id)])];
  }
  resizeNodes(ids = [...this.selectedNodes]) {
    const selected = this.doc.nodes.filter(node => ids.includes(node.id));
    // A lone container changes its frame; a legacy group or a multi-selection
    // scales its contents together, like an ordinary logical group.
    const included = selected.length === 1 && !selected[0].isGroup ? new Set(ids) : descendants(this.doc, ids);
    const allowed = movableSelection(this.doc, ids);
    if ([...included].some(id => !allowed.has(id))) return [];
    return this.doc.nodes.filter(node => included.has(node.id));
  }
  resizeMarkup() {
    if (this.editingLabel || !this.selectedNodes.size) return '';
    const movable = this.resizeNodes();
    const selected = movable.length ? movable : this.doc.nodes.filter(node => this.selectedNodes.has(node.id));
    if (!selected.length) return '';
    const x = Math.min(...selected.map(node => node.x)), y = Math.min(...selected.map(node => node.y));
    const w = Math.max(...selected.map(node => node.x + node.w)) - x, h = Math.max(...selected.map(node => node.y + node.h)) - y;
    const zoom = this.viewport.zoom, gap = 2 / zoom, key = this.selectedNodes.size === 1 ? [...this.selectedNodes][0] : 'selection';
    const positions = { nw: [x-gap,y-gap], n: [x+w/2,y-gap], ne: [x+w+gap,y-gap], e: [x+w+gap,y+h/2], se: [x+w+gap,y+h+gap], s: [x+w/2,y+h+gap], sw: [x-gap,y+h+gap], w: [x-gap,y+h/2] };
    const outline = `<rect data-selection-bounds="true" x="${x-gap}" y="${y-gap}" width="${w+2*gap}" height="${h+2*gap}" fill="none" stroke="#9298ce" stroke-width="${1/zoom}" stroke-dasharray="${3/zoom} ${3/zoom}" pointer-events="none"/>`;
    const handles = this.readOnly || !movable.length ? '' : Object.entries(positions).map(([handle,[px,py]]) => {
      // Grow targets outward so even a tiny, zoomed-out node remains draggable.
      // Side targets shorten along the edge before they can cover corner centers.
      const hitW = handle==='n'||handle==='s' ? Math.min(14,w*zoom) : 14;
      const hitH = handle==='e'||handle==='w' ? Math.min(14,h*zoom) : 14;
      const hitX = handle.includes('w') ? -13 : handle.includes('e') ? -1 : -hitW/2;
      const hitY = handle.includes('n') ? -13 : handle.includes('s') ? -1 : -hitH/2;
      return `<g class="resize-${handle.length===2?'corner':'side'}${this.action?.type==='resize'&&this.action.handle===handle?' is-active':''}" data-resize="${esc(key)}" data-resize-handle="${handle}" transform="translate(${px},${py}) scale(${1/zoom})" style="cursor:${handle==='n'||handle==='s'?'ns':handle==='e'||handle==='w'?'ew':handle==='ne'||handle==='sw'?'nesw':'nwse'}-resize"><title>调整大小 · Shift 保持比例 · Alt 从中心缩放</title><rect x="${hitX}" y="${hitY}" width="${hitW}" height="${hitH}" fill="transparent"/><circle class="resize-glyph" r="3" fill="white" stroke="#7983c5" stroke-width="1" pointer-events="none"/></g>`;
    }).join('');
    return `<g class="selection-resize-controls">${outline}${handles}</g>`;
  }
  getTool() { return this.tool; }
  setConnectionDefaults(style = {}) {
    this.suspendInteractions();
    const next = {};
    if (['solid', 'dashed', 'dotted', 'dashdot'].includes(style?.style)) next.style = style.style;
    if (['orthogonal', 'curve', 'straight'].includes(style?.route)) next.route = style.route;
    if (Number.isFinite(style?.lineWidth) && style.lineWidth >= 1 && style.lineWidth <= 8) next.lineWidth = style.lineWidth;
    for (const key of ['startArrow', 'endArrow']) if (['auto', 'none', 'arrow', 'open', 'triangle', 'diamond', 'circle'].includes(style?.[key])) next[key] = style[key];
    if (typeof style?.color === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(style.color)) next.color = style.color;
    this.connectionDefaults = next;
  }
  getConnectionDefaults() { return { route: this.doc.kind === 'mind' ? 'curve' : 'orthogonal', ...this.connectionDefaults }; }
  setTool(tool) {
    this.suspendInteractions();
    this.tool = ['select', 'pan', 'connect'].includes(tool) ? tool : 'select';
    this.pendingConnection = null;
    this.lastClick = null;
    this.render();
    this.callbacks.onToolChange?.(this.tool);
  }
  setPreferences(preferences = {}) {
    this.cancelHover(false);
    for (const key of ['hoverConnect', 'smartGuides', 'grid']) if (typeof preferences[key] === 'boolean') this.preferences[key] = preferences[key];
    if (!this.preferences.smartGuides) this.guides = [];
    this.render();
  }
  setFormatPainter(style) {
    if(this.readOnly&&style)return;
    this.suspendInteractions();
    this.formatPainter = style ? Object.fromEntries(['fill', 'stroke', 'textColor', 'fontSize', 'bold'].filter(key => style[key] !== undefined).map(key => [key, style[key]])) : null;
    this.render();
  }
  getFormatPainter() { return this.formatPainter ? { ...this.formatPainter } : null; }
  suspendInteractions() {
    this.setPortHover(null);
    this.cancelHover(false);
    this.cancelAction();
    this.pendingConnection = null;
    this.lastClick = null;
    this.guides = [];
    this.render();
  }
  cancelHover(render = true) {
    const hadHover = !!this.hover;
    if (this.hoverTimer !== null) clearTimeout(this.hoverTimer);
    if (this.hoverFrame !== null) cancelAnimationFrame(this.hoverFrame);
    this.hoverTimer = null;
    this.hoverFrame = null;
    this.hover = null;
    if (hadHover && render) this.render();
  }
  directionAlreadyConnected(source, target) {
    return this.doc.edges.some(edge => edge.source === source && edge.target === target);
  }
  hoverPermitted() {
    return !this.readOnly && !this.action && !this.pendingConnection && this.tool === 'select' && !this.space && !this.formatPainter && !document.hidden && !document.querySelector('dialog[open], .floating-menu, #inline-editor') && !document.activeElement?.closest?.('input, textarea, select, [contenteditable="true"]');
  }
  portAt(clientX, clientY) {
    const hit = document.elementFromPoint(clientX, clientY);
    if (!hit || !this.svg.contains(hit)) return null;
    const port = hit.closest('[data-port][data-owner]');
    return port ? { nodeId: port.getAttribute('data-owner'), side: port.getAttribute('data-port') } : null;
  }
  setPortHover(nodeId) {
    if (this.portHoverNodeId === nodeId) return;
    this.portHoverNodeId = nodeId;
    for (const ports of this.svg.querySelectorAll?.('.canvas-ports') || []) {
      const hovered = ports.closest('[data-node-id]')?.getAttribute('data-node-id') === nodeId;
      if (hovered && this.viewLayer) positionPorts(ports, this.viewLayer.nodes, this.viewport.zoom);
      ports.classList.toggle('ports-hovered', hovered);
    }
    for (const control of this.svg.querySelectorAll?.('.canvas-fold-controls') || []) {
      const id=control.getAttribute('data-node-id');
      control.classList.toggle('fold-visible',id===nodeId||this.selectedNodes.has(id)||this.collapsedNodes.has(id));
    }
  }
  trackPortHover(event) {
    if (event.pointerType === 'touch' || this.readOnly || this.editingLabel || this.tool === 'pan' || this.space || this.formatPainter || document.hidden || (this.action && !['connect','edge-reconnect'].includes(this.action.type))) { this.setPortHover(null); return; }
    const hit = document.elementFromPoint(event.clientX, event.clientY);
    if (!hit || !this.svg.contains(hit)) { this.setPortHover(null); return; }
    const resize = hit.closest('[data-resize]')?.getAttribute('data-resize');
    let owner = hit.closest('[data-node-id]')?.getAttribute('data-node-id') || (resize !== 'selection' ? resize : null);
    // Keep the hovered node active through the small gap to its outward ports,
    // including when a resize hit area temporarily sits above the node.
    if (!owner && this.portHoverNodeId) {
      const node = this.doc.nodes.find(node => node.id === this.portHoverNodeId), point = this.toWorld(event.clientX, event.clientY), margin = 34 / this.viewport.zoom;
      if (node && point.x >= node.x-margin && point.x <= node.x+node.w+margin && point.y >= node.y-margin && point.y <= node.y+node.h+margin) owner = node.id;
    }
    this.setPortHover(owner || null);
  }
  trackHover(event) {
    this.lastPointer = { clientX: event.clientX, clientY: event.clientY };
    this.trackPortHover(event);
    if (event.pointerType === 'touch' || event.buttons || !this.hoverPermitted()) { this.cancelHover(); return; }
    const port = this.portAt(event.clientX, event.clientY);
    if (!port || !this.selectedNodes.has(port.nodeId)) { this.cancelHover(); return; }
    const key = `${port.nodeId}:${port.side}`;
    if (this.hover?.key === key) return;
    this.cancelHover(false);
    const candidate = findDirectionalNeighbor(this.getVisibleDocument(), port.nodeId, port.side);
    const hover = { ...port, key, candidate, documentId: this.doc.id, startedAt: performance.now(), progress: 0, completed: !!candidate && this.directionAlreadyConnected(port.nodeId, candidate.nodeId) };
    this.hover = hover;
    this.render();
    if (!candidate || hover.completed || !this.preferences.hoverConnect) return;
    const updateProgress = () => {
      if (this.hover !== hover || hover.completed) return;
      hover.progress = Math.min(1, (performance.now() - hover.startedAt) / 700);
      this.svg.querySelector('[data-hover-progress]')?.setAttribute('stroke-dashoffset', String(44 * (1 - hover.progress)));
      this.hoverFrame = requestAnimationFrame(updateProgress);
    };
    this.hoverFrame = requestAnimationFrame(updateProgress);
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      if (this.hover !== hover || !this.hoverPermitted() || this.doc.id !== hover.documentId || !this.selectedNodes.has(hover.nodeId)) { this.cancelHover(); return; }
      const underPointer = this.lastPointer && this.portAt(this.lastPointer.clientX, this.lastPointer.clientY);
      const latest = findDirectionalNeighbor(this.getVisibleDocument(), hover.nodeId, hover.side);
      if (!underPointer || underPointer.nodeId !== hover.nodeId || underPointer.side !== hover.side || latest?.nodeId !== hover.candidate.nodeId) { this.cancelHover(); return; }
      hover.completed = true;
      hover.progress = 1;
      if (this.hoverFrame !== null) cancelAnimationFrame(this.hoverFrame);
      this.hoverFrame = null;
      if (!this.directionAlreadyConnected(hover.nodeId, latest.nodeId)) this.finishConnection(hover.nodeId, hover.side, latest.nodeId, latest.targetSide, { preserveSelection: true });
      if (this.hover === hover) this.render();
    }, 700);
  }
  hoverMarkup() {
    const hover = this.hover;
    if (!hover) return '';
    const source = this.doc.nodes.find(node => node.id === hover.nodeId);
    if (!source) return '';
    const { zoom } = this.viewport;
    const anchor = anchors(source)[hover.side];
    const candidate = hover.candidate;
    let preview = '';
    if (candidate && !hover.completed) {
      const edge = { ...this.getConnectionDefaults(), source: source.id, target: candidate.nodeId, sourceSide: hover.side, targetSide: candidate.targetSide };
      const geometry = edgeGeometry(edge, this.doc.nodes), appearance = edgeAppearance(edge, this.doc.kind);
      preview = `${this.previewMarkers(appearance)}<path data-hover-preview="true" d="${esc(geometry.d)}" fill="none" stroke="#5264ed" stroke-width="${appearance.lineWidth / zoom}" stroke-dasharray="${6 / zoom} ${4 / zoom}" ${this.previewMarkerAttributes(appearance)} pointer-events="none"/>`;
    }
    const label = !candidate ? '点击添加图形' : hover.completed ? '已连接' : this.preferences.hoverConnect ? '停留连接 · 点击立即连接' : '点击立即连接';
    const width = !candidate ? 136 : hover.completed ? 94 : this.preferences.hoverConnect ? 232 : 136;
    // Place help perpendicular to the connection ray so the arrow and target
    // label remain visible; clamp in screen space because zoom is independent.
    const offset = ['left', 'right'].includes(hover.side) ? { x: -width / 2, y: -54 } : { x: 18, y: -17 };
    const viewportRect = this.svg.getBoundingClientRect();
    const screenAnchor = { x: this.viewport.x + anchor.x * zoom, y: this.viewport.y + anchor.y * zoom };
    offset.x = clamp(screenAnchor.x + offset.x, 8, Math.max(8, viewportRect.width - width - 8)) - screenAnchor.x;
    offset.y = clamp(screenAnchor.y + offset.y, 8, Math.max(8, viewportRect.height - 34 - 8)) - screenAnchor.y;
    const ring = candidate && this.preferences.hoverConnect && !hover.completed ? `<circle cx="18" cy="17" r="7" fill="none" stroke="#dce0ff" stroke-width="2"/><circle data-hover-progress="true" cx="18" cy="17" r="7" fill="none" stroke="#5264ed" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="44" stroke-dashoffset="${44 * (1 - hover.progress)}" transform="rotate(-90 18 17)"/>` : `<path d="M13 17h10 M18 12v10" fill="none" stroke="#5264ed" stroke-width="1.7"/>`;
    return `${preview}<g data-hover-tooltip="true" transform="translate(${anchor.x},${anchor.y}) scale(${1 / zoom}) translate(${offset.x},${offset.y})" pointer-events="none"><rect width="${width}" height="34" rx="8" fill="#ffffff" stroke="#d6dcf6"/>${ring}<text x="33" y="22" fill="#34415a" font-size="13" font-family="system-ui, sans-serif">${label}</text></g>`;
  }
  contextMenu(event) {
    event.preventDefault();
    if (this.tool === 'connect' || this.pendingConnection || this.action?.type === 'connect') { this.setTool('select'); return; }
    const nodeId = event.target.closest('[data-node-id]')?.getAttribute('data-node-id');
    const edgeId = event.target.closest('[data-edge-id]')?.getAttribute('data-edge-id');
    this.suspendInteractions();
    this.svg.setAttribute('data-keyboard-focus', 'false');
    this.svg.setAttribute('data-input-modality', 'pointer');
    if (nodeId && !this.selectedNodes.has(nodeId)) this.setSelection(this.nodeSelection(nodeId, event.altKey));
    else if (edgeId && !this.selectedEdges.has(edgeId)) this.setSelection([], [edgeId]);
    this.callbacks.onContextMenu?.({ clientX: event.clientX, clientY: event.clientY, point: this.toWorld(event.clientX, event.clientY), selection: this.getSelection() });
  }
  getViewport() { return { ...this.viewport }; }
  centerPoint() {
    const bounds = this.svg.getBoundingClientRect();
    return { x: (bounds.width / 2 - this.viewport.x) / this.viewport.zoom, y: (bounds.height / 2 - this.viewport.y) / this.viewport.zoom };
  }
  toWorld(clientX, clientY) {
    const rect = this.svg.getBoundingClientRect();
    return { x: (clientX - rect.left - this.viewport.x) / this.viewport.zoom, y: (clientY - rect.top - this.viewport.y) / this.viewport.zoom };
  }
  setZoom(zoom, clientPoint) {
    this.cancelHover(false);
    const rect = this.svg.getBoundingClientRect();
    const x = clientPoint ? clientPoint.x - rect.left : rect.width / 2;
    const y = clientPoint ? clientPoint.y - rect.top : rect.height / 2;
    const old = this.viewport.zoom;
    const next = clamp(Number(zoom) || 1, this.fitZoomFloor ?? .2, 2.5);
    this.viewport.x = x - (x - this.viewport.x) * next / old;
    this.viewport.y = y - (y - this.viewport.y) * next / old;
    this.viewport.zoom = next;
    this.renderViewport();
    this.callbacks.onViewport?.(this.getViewport());
  }
  resizeViewport() {
    const { width, height } = this.svg.getBoundingClientRect();
    if (!width || !height) return;
    const previous = this.viewSize;
    this.viewSize = { width, height };
    if (!previous || this.action || (previous.width === width && previous.height === height)) return;
    if (!previous.width || !previous.height) return this.fit();
    this.cancelHover(false);
    // Preserve the world point at the center, then keep a previously visible
    // selection (or the nearest topic) clear of the toolbar without zooming.
    const { x, y, zoom } = this.viewport;
    let focus, priority = -1, distance = Infinity;
    const consider = (bounds, rank) => {
      const cx = x + (bounds.x + bounds.w / 2) * zoom, cy = y + (bounds.y + bounds.h / 2) * zoom;
      if (cx < 0 || cx > previous.width || cy < 0 || cy > previous.height) return;
      const d = Math.hypot(cx - previous.width / 2, cy - previous.height / 2);
      if (rank > priority || (rank === priority && d < distance)) {
        focus = bounds; priority = rank; distance = d;
      }
    };
    const view = this.getVisibleDocument();
    for (const node of view.nodes) consider(node, this.selectedNodes.has(node.id) ? 1 : 0);
    for (const edge of view.edges) if (this.selectedEdges.has(edge.id)) {
      const { labelX, labelY } = edgeGeometry(edge, view.nodes);
      consider({ x: labelX, y: labelY, w: 0, h: 0 }, 1);
    }
    this.viewport.x += (width - previous.width) / 2;
    this.viewport.y += (height - previous.height) / 2;
    if (focus) {
      const frame = this.fitFrame();
      this.viewport.x = revealAxis(zoom, focus.x, focus.w, this.viewport.x, frame.x, frame.width);
      this.viewport.y = revealAxis(zoom, focus.y, focus.h, this.viewport.y, frame.y, frame.height);
    }
    this.renderViewport();
    this.callbacks.onViewport?.(this.getViewport());
  }
  fitFrame() {
    const rect = this.svg.getBoundingClientRect();
    const width = Math.max(1, rect.width), height = Math.max(1, rect.height);
    // Toolbar clearance is measured in screen pixels. World-space diagram
    // padding shrinks with zoom and cannot keep a long diagram below controls.
    const gap = 16, side = Math.min(gap, width / 4);
    let top = Math.min(gap, height / 4), bottom = height - top;
    const area = this.container?.closest?.('.canvas-area');
    for (const [selector, upper] of [['.canvas-top > *', true], ['.canvas-bottom > *', false]]) {
      for (const control of area?.querySelectorAll(selector) || []) {
        const box = control.getBoundingClientRect();
        if (control.hidden || box.width <= 0 || box.height <= 0 || box.left >= rect.left + width || box.left + box.width <= rect.left || box.top >= rect.top + height || box.top + box.height <= rect.top) continue;
        if (upper) top = Math.max(top, box.top + box.height - rect.top + gap);
        else bottom = Math.min(bottom, box.top - rect.top - gap);
      }
    }
    top = clamp(top, 0, height - 1); bottom = clamp(bottom, top + 1, height);
    return { x: side, y: top, width: width - side * 2, height: bottom - top };
  }
  fittedViewport(bounds) {
    const frame = this.fitFrame();
    // Fit must include the entire diagram even when that requires less than
    // the manual zoom control's 20% minimum.
    const zoom = Math.min(frame.width / bounds.width, frame.height / bounds.height, 1);
    return { x: frame.x + (frame.width - bounds.width * zoom) / 2 - bounds.x * zoom, y: frame.y + (frame.height - bounds.height * zoom) / 2 - bounds.y * zoom, zoom };
  }
  fit() {
    this.cancelHover(false);
    this.viewSize = this.svg.getBoundingClientRect();
    const visible = this.getVisibleDocument(), bounds = diagramBounds(visible.nodes, 70);
    if (!visible.nodes.length) { const frame = this.fitFrame(); this.viewport = { x: frame.x + frame.width / 2, y: frame.y + frame.height / 2, zoom: 1 }; }
    else this.viewport = this.fittedViewport(bounds);
    this.fitZoomFloor = Math.min(.2, this.viewport.zoom);
    this.render();
    this.callbacks.onViewport?.(this.getViewport());
  }
  updateCursor() {
    this.svg.style.cursor = this.action?.type === 'pan' ? 'grabbing' : this.tool === 'pan' || this.space ? 'grab' : this.tool === 'connect' || this.pendingConnection || this.formatPainter ? 'crosshair' : 'default';
  }
  previewMarkers(appearance) {
    return `<defs>${edgeMarkerMarkup(`${this.markerId}-preview-start`, appearance.startArrow, '#5264ed')}${edgeMarkerMarkup(`${this.markerId}-preview-end`, appearance.endArrow, '#5264ed')}</defs>`;
  }
  previewMarkerAttributes(appearance) {
    return `${appearance.startArrow !== 'none' ? `marker-start="url(#${this.markerId}-preview-start)"` : ''} ${appearance.endArrow !== 'none' ? `marker-end="url(#${this.markerId}-preview-end)"` : ''}`;
  }
  connectionPreview(connection) {
    const node = this.doc.nodes.find(n => n.id === connection.nodeId);
    if (!node) return null;
    const pointer = { id: `${this.markerId}-pointer`, shape: 'rect', x: this.pointer.x, y: this.pointer.y, w: 0, h: 0 };
    const edge = { ...this.getConnectionDefaults(), source: node.id, target: pointer.id, ...connectionSides(node, pointer, connection.side, null) };
    return { geometry: edgeGeometry(edge, [node, pointer]), appearance: edgeAppearance(edge, this.doc.kind) };
  }
  alignmentMarkup() {
    const { x, y, zoom } = this.viewport;
    let markup = this.guides.map(guide => {
      const vertical = guide.axis === 'x';
      const x1 = vertical ? guide.value : guide.from, y1 = vertical ? guide.from : guide.value;
      const x2 = vertical ? guide.value : guide.to, y2 = vertical ? guide.to : guide.value;
      const coordinates = `x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"`;
      return `<g pointer-events="none" aria-hidden="true"><line ${coordinates} stroke="white" stroke-opacity=".9" stroke-width="${4 / zoom}"/><line data-smart-guide="${guide.axis}" ${coordinates} stroke="#d92d82" stroke-width="${1.5 / zoom}" stroke-dasharray="${5 / zoom} ${3 / zoom}"/><circle cx="${x1}" cy="${y1}" r="${2.5 / zoom}" fill="white" stroke="#d92d82" stroke-width="${1.5 / zoom}"/><circle cx="${x2}" cy="${y2}" r="${2.5 / zoom}" fill="white" stroke="#d92d82" stroke-width="${1.5 / zoom}"/></g>`;
    }).join('');
    if (this.action?.type !== 'drag' || !this.action.moved) return markup;
    const labels = [];
    if (this.guides.length) labels.push(new Set(this.guides.map(guide => guide.axis)).size > 1 ? '横纵对齐' : '已对齐');
    if (this.action.axisLock) labels.push(this.action.axisLock === 'x' ? '水平移动' : '垂直移动');
    if (!labels.length) return markup;
    const label = labels.join(' · '), width = [...label].length * 12 + 20;
    const rect = this.svg.getBoundingClientRect();
    const left = clamp(this.pointer.x * zoom + x + 16, 12, Math.max(12, rect.width - width - 12));
    const top = clamp(this.pointer.y * zoom + y + 20, 12, Math.max(12, rect.height - 36));
    markup += `<g data-drag-feedback="true" transform="translate(${(left - x) / zoom},${(top - y) / zoom}) scale(${1 / zoom})" pointer-events="none" aria-hidden="true"><rect width="${width}" height="24" rx="6" fill="#fff5fa" stroke="#efb5d1"/><text x="10" y="16" fill="#a61c61" font-size="12" font-weight="600" font-family="system-ui, sans-serif">${label}</text></g>`;
    return markup;
  }
  edgeHandles(edge, geometry) {
    const { zoom } = this.viewport;
    const points=geometry.editPoints||geometry.points||[nodeAnchor(this.doc.nodes.find(n=>n.id===edge.source),edge.sourceSide),nodeAnchor(this.doc.nodes.find(n=>n.id===edge.target),edge.targetSide)];
    const handle=(p,attrs,kind,title)=>`<g class="edge-handle" ${attrs} transform="translate(${p.x},${p.y}) scale(${1/zoom})" style="cursor:grab"><title>${title}</title><circle r="8" fill="transparent" pointer-events="all"/>${kind==='segment'?'<path class="handle-glyph" d="M0-3 3 0 0 3-3 0Z" fill="#eef0ff"/>':`<circle class="handle-glyph" r="${kind==='end'?2.8:2.5}" fill="${kind==='end'?'none':'white'}"/>`}</g>`;
    const segmentHandles=points.slice(1).map((p,i)=>{
      const origin=geometry.segmentHandles?.[i]||{x:(points[i].x+p.x)/2,y:(points[i].y+p.y)/2};
      const length=Math.hypot(origin.x-points[i].x,origin.y-points[i].y)+Math.hypot(p.x-origin.x,p.y-origin.y);
      return length*zoom<24?'':handle(origin,`data-edge-segment="${i}"`,'segment','拖动菱形点新增折点');
    }).join('');
    const bendHandles=edge.waypoints?.length?points.slice(1,-1).map((p,i)=>handle(p,`data-edge-point="${i}"`,'point','拖动圆点调整已有折点')).join(''):'';
    return `<g data-edge-id="${esc(edge.id)}" data-edge-controls="true">${segmentHandles}${bendHandles}${handle(points[0],'data-edge-end="source"','end','拖动改接起点')}${handle(points.at(-1),'data-edge-end="target"','end','拖动改接终点')}</g>`;
  }

  // A camera move can reuse the stable scene. Drag and connection previews
  // always rebuild their own SVG.
  renderViewport() {
    const layer = this.viewLayer;
    if (!layer || this.pendingConnection || (this.action && this.action.type !== 'pan')) return this.render();
    const { scene, grid, nodes } = layer;
    const { x, y, zoom } = this.viewport;
    const unit = 20 * zoom;
    scene.setAttribute('transform', `translate(${x},${y}) scale(${zoom})`);
    grid.setAttribute('x', x % unit);
    grid.setAttribute('y', y % unit);
    if (zoom !== layer.zoom) {
      grid.setAttribute('width', unit);
      grid.setAttribute('height', unit);
      grid.querySelector('circle').setAttribute('r', zoom > .6 ? 1 : .7);
      // Hidden ports cannot receive pointer events. Position them when
      // revealed in setPortHover, rather than writing four transforms per node.
      for (const group of scene.querySelectorAll('.ports-visible, .ports-hovered')) positionPorts(group, nodes, zoom);
      for (const fold of scene.querySelectorAll('[data-fold-node]')) {
        fold.setAttribute('transform', foldTransform(nodes.get(fold.getAttribute('data-fold-node')), zoom));
      }
      for (const hit of scene.querySelectorAll('[data-hit-width]')) {
        hit.setAttribute('stroke-width', Math.max(Number(hit.getAttribute('data-hit-width')), 14 / zoom));
      }
      if (this.selectedNodes.size || this.selectedEdges.size) scene.querySelector('[data-selection-layer]').innerHTML = layer.selection();
      layer.zoom = zoom;
    }
    this.updateCursor();
  }

  render() {
    if (!this.doc) return;
    const view = branchVisibility(this.doc, this.collapsedNodes);
    const { x, y, zoom } = this.viewport;
    const unit = 20 * zoom;
    const radius = zoom > 0.6 ? 1 : 0.7;
    const markerDefs = [], edgeControls = [];
    const geometryById=new Map(edgeGeometries({...this.doc,edges:view.edges}).map(value=>[value.edge.id,value]));
    const edges = view.edges.map((edge, index) => {
      const geometry = geometryById.get(edge.id);
      if (!geometry.d) return '';
      const selected = this.selectedEdges.has(edge.id);
      const appearance = edgeAppearance(edge, this.doc.kind), color = selected ? '#6366f1' : edge.color || '#8190a5';
      const startMarker = `${this.markerId}-edge-${index}-start`, endMarker = `${this.markerId}-edge-${index}-end`;
      markerDefs.push(edgeMarkerMarkup(startMarker, appearance.startArrow, color), edgeMarkerMarkup(endMarker, appearance.endArrow, color));
      const markerAttributes = `${appearance.startArrow !== 'none' ? `marker-start="url(#${startMarker})"` : ''} ${appearance.endArrow !== 'none' ? `marker-end="url(#${endMarker})"` : ''}`;
      const lineWidth = appearance.lineWidth + (selected ? 1 : 0);
      const dashArray = Array.isArray(appearance.dashArray) ? appearance.dashArray.join(' ') : appearance.dashArray;
      const label = String(edge.label || '');
      const width = Math.min(440, Math.max(26, [...label].length * 9 + 16));
      const labelMarkup = label ? `<g data-edge-label="${esc(edge.id)}" transform="translate(${geometry.labelX},${geometry.labelY})" style="cursor:move"><rect x="${-width / 2}" y="-12" width="${width}" height="24" rx="5" fill="white"/><text text-anchor="middle" dominant-baseline="central" fill="${selected ? '#4f46e5' : '#596477'}" font-size="12" font-family="system-ui, sans-serif">${esc(label.length > 46 ? label.slice(0, 45) + '…' : label)}</text></g>` : '';
      // Endpoint controls must sit above node ports, otherwise dragging an
      // existing endpoint starts a new connection instead of reconnecting it.
      if (selected && !this.readOnly) edgeControls.push(() => this.edgeHandles(edge, geometry));
      return `<g class="canvas-edge${this.editingLabel?.type === 'edge' && this.editingLabel.id === edge.id ? ' is-editing' : ''}" data-edge-id="${esc(edge.id)}" tabindex="0" role="button" aria-label="连线${label ? '：' + esc(label) : ''}"><path d="${esc(geometry.d)}" fill="none" stroke="transparent" stroke-width="${Math.max(lineWidth + 10, 14 / zoom)}" data-hit-width="${lineWidth + 10}" pointer-events="stroke"/><path data-edge-line="true" d="${esc(geometry.d)}" fill="none" stroke="${esc(color)}" stroke-width="${lineWidth}" stroke-linejoin="round" stroke-linecap="round" ${dashArray ? `stroke-dasharray="${esc(dashArray)}"` : ''} ${markerAttributes} pointer-events="none"/>${labelMarkup}</g>`;
    }).join('');
    const containers = [], containerControls = [], foldControls = [];
    const nodes = view.nodes.map((node) => {
      const selected = this.selectedNodes.has(node.id);
      const connecting = this.pendingConnection?.nodeId === node.id || this.action?.type === 'connect' && this.action.nodeId === node.id;
      const ports = SIDES.map((side) => {
        return `<g class="canvas-port" data-port="${side}" data-owner="${esc(node.id)}" transform="${portTransform(node, side, zoom)}" style="cursor:crosshair"><title>${({top:'向上',right:'向右',bottom:'向下',left:'向左'})[side]}连接：拖动连线，停留连接邻近图形</title><circle r="8" fill="transparent"/><circle class="port-glyph" r="2.5" fill="white" stroke="#6366f1" stroke-width="1.2" pointer-events="none"/></g>`;
      }).join('');
      const attributes = `data-node-id="${esc(node.id)}" transform="translate(${node.x},${node.y})"`;
      const opening = `<g class="canvas-node${selected ? ' is-selected' : ''}${this.editingLabel?.type === 'node' && this.editingLabel.id === node.id ? ' is-editing' : ''}" ${attributes} tabindex="0" role="button" aria-label="${esc(node.label || '未命名图形')}" aria-pressed="${selected}" style="cursor:${this.tool === 'connect' || this.formatPainter ? 'crosshair' : 'move'}">`;
      const markup = nodeMarkup(node, { highlighted: connecting || this.hover?.candidate?.nodeId === node.id, zoom, interactive: true });
      const branchCount = view.index.descendants.get(node.id) || 0, folded = view.folded.has(node.id);
      const foldControl = view.index.valid && branchCount ? `<g data-fold-node="${esc(node.id)}" class="canvas-fold" role="button" tabindex="0" aria-label="${folded ? '展开' : '折叠'} ${esc(node.label || '未命名主题')} 的分支（${branchCount} 个主题）" aria-expanded="${!folded}" transform="${foldTransform(node, zoom)}" style="cursor:pointer"><rect x="-12" y="-12" width="${folded ? 44 : 24}" height="24" rx="12" fill="white" stroke="#a99de6" stroke-width="1.3"/><path d="M-4 0h8${folded ? ' M0-4v8' : ''}" fill="none" stroke="#6553c5" stroke-width="1.6" pointer-events="none"/>${folded ? `<text x="18" y="4" text-anchor="middle" font-size="10" fill="#6553c5" font-family="system-ui,sans-serif" pointer-events="none">${branchCount > 99 ? '99+' : branchCount}</text>` : ''}</g>` : '';
      if (foldControl) foldControls.push(`<g class="canvas-node canvas-fold-controls${folded || selected || this.portHoverNodeId===node.id ? ' fold-visible' : ''}" ${attributes}>${foldControl}</g>`);
      const controls = this.readOnly || this.editingLabel ? '' : `<g class="canvas-ports${connecting || this.tool === 'connect' ? ' ports-visible' : ''}${this.portHoverNodeId===node.id?' ports-hovered':''}">${ports}</g>`;
      if (isContainerShape(node.shape)) {
        containers.push(`${opening}${markup}</g>`);
        containerControls.push(`<g class="canvas-node canvas-container-controls" ${attributes} pointer-events="none">${controls}</g>`);
        return '';
      }
      return `${opening}${markup}${controls}</g>`;
    }).join('');
    const selection = () => edgeControls.map(draw => draw()).join('') + this.resizeMarkup() +
      (this.action?.type === 'drag' ? this.alignmentMarkup() : '');
    let overlay = '';
    const connection = this.action?.type === 'connect' ? this.action : this.pendingConnection;
    if (connection) {
      const preview = this.connectionPreview(connection);
      if (preview) overlay += `${this.previewMarkers(preview.appearance)}<path data-connection-preview="true" d="${esc(preview.geometry.d)}" fill="none" stroke="#5264ed" stroke-width="${preview.appearance.lineWidth / zoom}" stroke-dasharray="6 5" ${this.previewMarkerAttributes(preview.appearance)} pointer-events="none"/>`;
    }
    if (this.action?.type === 'marquee') {
      const a = this.action.start;
      const b = this.pointer;
      overlay += `<rect x="${Math.min(a.x, b.x)}" y="${Math.min(a.y, b.y)}" width="${Math.abs(a.x - b.x)}" height="${Math.abs(a.y - b.y)}" fill="#6366f1" fill-opacity=".07" stroke="#6366f1" stroke-width="${1 / zoom}" pointer-events="none"/>`;
    }
    overlay += this.hoverMarkup();
    if (this.action?.type !== 'drag') overlay += this.alignmentMarkup();
    this.svg.innerHTML = `<style>.canvas-ports{opacity:0;pointer-events:none}.canvas-ports.ports-visible,.canvas-ports.ports-hovered{opacity:1;pointer-events:all}.canvas-port .port-glyph{transition:fill .12s}.canvas-port:hover .port-glyph{fill:#6366f1}.edge-handle .handle-glyph{stroke:#5264ed;stroke-width:1.2;pointer-events:none}.edge-handle:hover .handle-glyph{fill:#5264ed}.edge-handle:active{cursor:grabbing!important}.canvas-node:focus-visible{outline:none}.canvas-node:focus-visible [data-shape-outline]{stroke:#5264ed;stroke-width:2.5;vector-effect:non-scaling-stroke}.canvas-edge{cursor:pointer}[data-resize]{pointer-events:all}.resize-side .resize-glyph{opacity:0}.resize-side:hover .resize-glyph,.resize-side.is-active .resize-glyph{opacity:1}[data-resize]:hover .resize-glyph,[data-resize].is-active .resize-glyph{stroke:#5264ed;fill:#f2f3ff}.canvas-edge:focus-visible{outline:none}.canvas-edge:focus-visible path:first-child{stroke:#6366f1;stroke-opacity:.15}</style><defs><pattern id="${this.markerId}-grid" width="${unit}" height="${unit}" patternUnits="userSpaceOnUse" x="${x % unit}" y="${y % unit}"><circle cx="1" cy="1" r="${radius}" fill="#cdd3e0"/></pattern>${markerDefs.join('')}</defs><rect width="100%" height="100%" fill="#f8f9fc"/>${this.preferences.grid ? `<rect width="100%" height="100%" fill="url(#${this.markerId}-grid)"/>` : ''}<g data-viewport="true" transform="translate(${x},${y}) scale(${zoom})">${containers.join('')}${edges}${nodes}${containerControls.join('')}<g data-selection-layer="true">${selection()}</g>${overlay}${foldControls.join('')}</g>${!this.doc.nodes.length ? '<g pointer-events="none"><text x="50%" y="46%" text-anchor="middle" fill="#475569" font-family="system-ui, sans-serif" font-size="20" font-weight="600">从一个想法开始</text><text x="50%" y="46%" dy="35" text-anchor="middle" fill="#8190a5" font-family="system-ui, sans-serif" font-size="14">点击左侧图形，或把它拖进画布</text></g>' : ''}`;
    this.viewLayer = overlay || this.hover || connection || (this.action && !['pan','drag'].includes(this.action.type)) ? null : {
      scene: this.svg.querySelector('[data-viewport]'),
      grid: this.svg.querySelector('pattern'),
      selection, zoom, geometryById, nodes: new Map(view.nodes.map(node => [node.id, node]))
    };
    this.updateCursor();
  }

  pointerDown(event) {
    if (event.button !== 0 && event.button !== 1) return;
    if (this.action) return;
    this.cancelHover(false);
    this.guides = [];
    this.svg.setAttribute('data-keyboard-focus', 'false');
    this.svg.setAttribute('data-input-modality', 'pointer');
    if (event.shiftKey || this.tool !== 'select' || this.space || event.button !== 0) this.lastClick = null;
    event.preventDefault();
    this.svg.focus({ preventScroll: true });
    const point = this.toWorld(event.clientX, event.clientY);
    this.pointer = point;
    const target = event.target.closest('[data-port],[data-edge-end],[data-edge-point],[data-edge-segment],[data-resize]') || event.target;
    const nodeElement = target.closest('[data-node-id]');
    const edgeElement = target.closest('[data-edge-id]');
    const clickedNodeId = nodeElement?.getAttribute('data-node-id');
    let nodeId = clickedNodeId;
    if(nodeId&&!event.altKey&&!target.hasAttribute('data-port')&&!target.hasAttribute('data-resize'))nodeId=groupSelection(this.doc,nodeId);
    const foldId = target.closest('[data-fold-node]')?.getAttribute('data-fold-node');
    if (foldId && event.button === 0 && !this.space) { this.lastClick = null; this.toggleBranch(foldId); return; }
    if(this.readOnly&&nodeId&&!this.space&&event.button===0){
      const ids = this.nodeSelection(clickedNodeId, event.altKey), selected = ids.every(id => this.selectedNodes.has(id));
      this.setSelection(event.shiftKey ? selected ? [...this.selectedNodes].filter(id => !ids.includes(id)) : [...this.selectedNodes,...ids] : ids, event.shiftKey ? [...this.selectedEdges] : []);return;
    }
    if(this.readOnly&&edgeElement&&!this.space&&event.button===0){
      const edgeId=edgeElement.getAttribute('data-edge-id');
      this.setSelection(event.shiftKey ? [...this.selectedNodes] : [], event.shiftKey ? this.selectedEdges.has(edgeId) ? [...this.selectedEdges].filter(id=>id!==edgeId) : [...this.selectedEdges,edgeId] : [edgeId]);return;
    }
    if (this.formatPainter && !this.readOnly && nodeId && event.button === 0 && !this.space) {
      const node = this.doc.nodes.find(n => n.id === nodeId);
      const style = this.formatPainter; this.formatPainter = null; this.lastClick = null;
      let changed = false;
      for (const key of ['fill', 'stroke', 'textColor', 'fontSize', 'bold']) if (style[key] !== undefined && node[key] !== style[key]) { node[key] = style[key]; changed = true; }
      this.setSelection([nodeId]);
      if (changed) this.callbacks.onChange?.();
      this.callbacks.onFormatPainted?.({ nodeId });
      this.render();
      return;
    }
    if (this.readOnly || this.tool === 'pan' || this.space || event.button === 1) {
      this.action = { type: 'pan', clientX: event.clientX, clientY: event.clientY, viewport: { ...this.viewport } };
    } else if (edgeElement && event.shiftKey) {
      const edgeId = edgeElement.getAttribute('data-edge-id'), toggleOnClick = this.selectedEdges.has(edgeId);
      if (!toggleOnClick) this.setSelection([...this.selectedNodes], [...this.selectedEdges, edgeId]);
      this.action = { type: 'edge-click', clickedId: edgeId, toggleOnClick, shiftClick: true, start: point, moved: false };
    } else if(edgeElement&&(target.hasAttribute('data-edge-end')||target.hasAttribute('data-edge-point')||target.hasAttribute('data-edge-segment')||target.closest('[data-edge-label]'))){
      const edgeId=edgeElement.getAttribute('data-edge-id'),edge=this.doc.edges.find(e=>e.id===edgeId),geometry=edgeGeometry(edge,this.doc.nodes);
      const points=geometry.editPoints||geometry.points||[nodeAnchor(this.doc.nodes.find(n=>n.id===edge.source),edge.sourceSide),nodeAnchor(this.doc.nodes.find(n=>n.id===edge.target),edge.targetSide)];
      const segment=target.hasAttribute('data-edge-segment')?Number(target.getAttribute('data-edge-segment')):null;
      if (!this.selectedEdges.has(edgeId)) this.setSelection([],[edgeId]);this.action={type:target.hasAttribute('data-edge-end')?'edge-reconnect':target.closest('[data-edge-label]')?'edge-label':'edge-waypoint',edgeId,end:target.getAttribute('data-edge-end'),index:Number(target.getAttribute('data-edge-point')),segment,handleOrigin:segment!==null?geometry.segmentHandles?.[segment]:undefined,original:JSON.parse(JSON.stringify(edge)),points,start:point,moved:false};
    } else if (this.pendingConnection && nodeId) {
      const source = this.pendingConnection;
      this.finishConnection(source.nodeId, source.side, nodeId, target.getAttribute('data-port'));
      this.pendingConnection = null;
      this.render();
      return;
    } else if (target.hasAttribute('data-port')) {
      const owner = target.getAttribute('data-owner');
      if (!this.selectedNodes.has(owner)) this.setSelection([owner]);
      this.action = { type: 'connect', nodeId: owner, side: target.getAttribute('data-port'), start: point, moved: false };
    } else if (target.hasAttribute('data-resize')) {
      const owner = target.getAttribute('data-resize');
      const ids = owner === 'selection' || this.selectedNodes.has(owner) ? [...this.selectedNodes] : [owner];
      const nodes = this.resizeNodes(ids);
      if(!nodes.length){this.callbacks.onStatus?.('图形或组内成员已锁定位置，请先解锁');return;}
      const included = new Set(nodes.map(node=>node.id));
      this.action = { type: 'resize', handle: target.getAttribute('data-resize-handle') || 'se', origins: nodes.map(({id,x,y,w,h})=>({id,x,y,w,h})),
        contained: this.doc.nodes.filter(node => included.has(node.parentId) && !included.has(node.id)).map(({parentId,x,y,w,h})=>({parentId,x,y,w,h})),
        edgeOrigins: JSON.parse(JSON.stringify(this.doc.edges.filter(edge=>included.has(edge.source)&&included.has(edge.target)))), start: point, moved: false };
    } else if (nodeId) {
      if (this.tool === 'connect') {
        // A body click picks the graph, not its nearest border. Resolve the
        // facing ports once the other graph is known; explicit ports stay fixed.
        this.pendingConnection = { nodeId, side: null };
        this.callbacks.onStatus?.('选择另一个图形完成连线，按 Esc 取消');
        this.render();
        return;
      }
      const clickedIds = this.nodeSelection(clickedNodeId, event.altKey);
      const toggleOnClick = !!event.shiftKey && clickedIds.every(id=>this.selectedNodes.has(id));
      // Shift starts a constrained group drag too. Deselect an existing item
      // only when the gesture finishes as a click, never on pointerdown.
      if (event.shiftKey && !toggleOnClick) this.setSelection([...this.selectedNodes,...clickedIds], [...this.selectedEdges]);
      else if (!event.shiftKey && (event.altKey || !clickedIds.every(id=>this.selectedNodes.has(id)))) this.setSelection(clickedIds);
      const moving=movableSelection(this.doc,[...this.selectedNodes]);
      const origins = this.doc.nodes.filter(node => moving.has(node.id)).map(({id,x,y}) => ({id,x,y}));
      // Only internal manual bends translate with a group. Hold their initial
      // coordinates for the whole gesture, including cancellation.
      const edgeOrigins = this.doc.edges
        .filter(edge => edge.waypoints?.length && moving.has(edge.source) && moving.has(edge.target))
        .map(edge => ({id:edge.id, waypoints:edge.waypoints.map(point => ({...point}))}));
      this.action = { type:moving.size ? 'drag' : 'node-click', clickedId:clickedNodeId, clickedIds,
        toggleOnClick, shiftClick:!!event.shiftKey, start:point, origins, edgeOrigins, moving, moved:false };
    } else if (edgeElement) {
      const edgeId = edgeElement.getAttribute('data-edge-id');
      if (!this.selectedEdges.has(edgeId)) this.setSelection([], [edgeId]);
      this.action = { type: 'edge-click', clickedId: edgeId, start: point, moved: false };
    } else {
      if (this.tool === 'connect' || this.pendingConnection) this.setTool('select');
      const originalSelection = this.getSelection();
      const initialNodes = event.shiftKey ? [...this.selectedNodes] : [];
      const initialEdges = event.shiftKey ? [...this.selectedEdges] : [];
      if (!event.shiftKey) this.setSelection();
      this.action = { type: 'marquee', start: point, initialNodes, initialEdges, originalSelection, moved: false };
    }
    // Selecting a labelled edge can reveal a midpoint handle beneath the
    // second click. Treat both stationary targets as the same editable edge;
    // a completed drag still clears the click sequence in pointerUp.
    if (!['drag', 'node-click', 'edge-click', 'edge-label', 'edge-waypoint'].includes(this.action.type)) this.lastClick = null;
    this.action.pointerId = event.pointerId;
    try { this.svg.setPointerCapture(event.pointerId); } catch { /* Pointer already released. */ }
    if (this.action.type === 'pan') this.renderViewport();
    else if (this.action.type === 'drag' && this.viewLayer?.scene?.isConnected) this.updateCursor();
    else this.render();
  }

  pointerMove(event) {
    const action = this.action;
    if (action && action.pointerId !== event.pointerId) return;
    this.pointer = this.toWorld(event.clientX, event.clientY);
    if (!action) { if (this.pendingConnection) this.updateConnectionPreview(this.pendingConnection); return; }
    if (action.type === 'pan') {
      this.viewport.x = action.viewport.x + event.clientX - action.clientX;
      this.viewport.y = action.viewport.y + event.clientY - action.clientY;
      this.renderViewport();
      this.callbacks.onViewport?.(this.getViewport());
      return;
    } else {
      const dx = this.pointer.x - action.start.x;
      const dy = this.pointer.y - action.start.y;
      if (Math.hypot(dx, dy) * this.viewport.zoom > 3) action.moved = true;
      if (action.moved && action.type === 'drag') {
        const origin = action.origins[0];
        let offsetX = dx, offsetY = dy;
        if (event.shiftKey) action.axisLock ||= Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
        else action.axisLock = null;
        if (action.axisLock === 'x') offsetY = 0;
        if (action.axisLock === 'y') offsetX = 0;
        this.guides = [];
        if (!event.altKey) {
          const desired = action.origins.map(n => ({ id: n.id, x: n.x + offsetX, y: n.y + offsetY }));
          const snapped = this.preferences.smartGuides ? smartSnap(this.getVisibleDocument().nodes, action.origins.map(n => n.id), desired, { tolerance: 8 / this.viewport.zoom, releaseTolerance: 13 / this.viewport.zoom, previousGuides: action.snapGuides || [], axes: action.axisLock ? [action.axisLock] : ['x', 'y'] }) : { dx: 0, dy: 0, guides: [] };
          this.guides = snapped.guides;
          if (action.axisLock !== 'y') {
            if (snapped.guides.some(g => g.axis === 'x')) offsetX += snapped.dx;
            else if (this.preferences.grid) offsetX = Math.round((origin.x + offsetX) / 10) * 10 - origin.x;
          }
          if (action.axisLock !== 'x') {
            if (snapped.guides.some(g => g.axis === 'y')) offsetY += snapped.dy;
            else if (this.preferences.grid) offsetY = Math.round((origin.y + offsetY) / 10) * 10 - origin.y;
          }
        }
        action.snapGuides = this.guides;
        // Clamp one shared offset so a group keeps its spacing at world bounds.
        offsetX = clamp(offsetX, Math.max(...action.origins.map(n => -100000 - n.x)), Math.min(...action.origins.map(n => 100000 - n.x)));
        offsetY = clamp(offsetY, Math.max(...action.origins.map(n => -100000 - n.y)), Math.min(...action.origins.map(n => 100000 - n.y)));
        const nodes = new Map(this.doc.nodes.map(node => [node.id, node]));
        for (const initial of action.origins) {
          const node = nodes.get(initial.id);
          if (node) { node.x = clamp(initial.x + offsetX, -100000, 100000); node.y = clamp(initial.y + offsetY, -100000, 100000); }
        }
        if (action.edgeOrigins?.length) {
          const edges = new Map(this.doc.edges.map(edge => [edge.id, edge]));
          for (const original of action.edgeOrigins) {
            const edge = edges.get(original.id);
            if (edge) edge.waypoints = original.waypoints.map(p => ({x:p.x+offsetX, y:p.y+offsetY}));
          }
        }
        if (action.moving && this.renderTranslation(action.moving)) return;
      }
      if(action.moved&&action.type==='edge-label'){const edge=this.doc.edges.find(e=>e.id===action.edgeId);edge.labelOffsetX=clamp((action.original.labelOffsetX||0)+dx,-100000,100000);edge.labelOffsetY=clamp((action.original.labelOffsetY||0)+dy,-100000,100000);}
      if(action.moved&&action.type==='edge-waypoint'){
        const edge=this.doc.edges.find(e=>e.id===action.edgeId);
        const points=dragConnectorPoint(action.points,{segment:action.segment,index:action.index,origin:action.handleOrigin,preserveBends:!!action.original.waypoints?.length},{x:dx,y:dy});
        if(points){edge.waypoints=points.slice(1,-1);edge.autoRoute=false;}
      }
      if (action.moved && action.type === 'resize') {
        const geometry = resizeSelectionGeometry(action.origins, action.handle, {x:dx,y:dy}, {grid:this.preferences.grid&&!event.altKey,proportional:!!event.shiftKey,centered:!!event.altKey,contained:action.contained});
        if (geometry) {
          for (const next of geometry.nodes) { const node=this.doc.nodes.find(node=>node.id===next.id); if(node)Object.assign(node,next); }
          const from=geometry.originalBounds,to=geometry.bounds;
          for (const original of action.edgeOrigins) {
            const edge=this.doc.edges.find(edge=>edge.id===original.id);if(!edge)continue;
            if(original.waypoints)edge.waypoints=original.waypoints.map(point=>({x:clamp(to.x+(point.x-from.x)*geometry.scaleX,-100000,100000),y:clamp(to.y+(point.y-from.y)*geometry.scaleY,-100000,100000)}));
            for(const [key,scale] of [['labelOffsetX',geometry.scaleX],['labelOffsetY',geometry.scaleY]])if(original[key]!==undefined)edge[key]=clamp(original[key]*scale,-100000,100000);
          }
        }
      }
      if (action.type === 'marquee') {
        const minX = Math.min(action.start.x, this.pointer.x), maxX = Math.max(action.start.x, this.pointer.x);
        const minY = Math.min(action.start.y, this.pointer.y), maxY = Math.max(action.start.y, this.pointer.y);
        this.selectedNodes = expandGroupSelection(this.doc, [...action.initialNodes, ...this.getVisibleDocument().nodes.filter((node) => isContainerShape(node.shape)
          ? node.x >= minX && node.x + node.w <= maxX && node.y >= minY && node.y + node.h <= maxY
          : node.x < maxX && node.x + node.w > minX && node.y < maxY && node.y + node.h > minY).map((node) => node.id)]);
        this.selectedEdges = new Set(action.initialEdges || []);
      }
    }
    if (action.type === 'connect') this.updateConnectionPreview(action);
    else this.render();
  }

  updateConnectionPreview(connection) {
    const data = this.connectionPreview(connection);
    const preview = this.svg.querySelector('[data-connection-preview]');
    if (!data || !preview) return;
    preview.setAttribute('d', data.geometry.d);
  }

  pointerUp(event) {
    const action = this.action;
    if (!action || action.pointerId !== event.pointerId) return;
    this.action = null;
    this.guides = [];
    this.pointer = this.toWorld(event.clientX, event.clientY);
    try { this.svg.releasePointerCapture(event.pointerId); } catch { /* No active capture. */ }
    if (action.type === 'pan') { this.updateCursor(); return; }
    if (action.type === 'connect') {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const target = hit?.closest('[data-port]') || hit;
      const nodeElement = target?.closest('[data-node-id]');
      const targetId = nodeElement?.getAttribute('data-node-id');
      if (targetId && targetId !== action.nodeId) {
        this.finishConnection(action.nodeId, action.side, targetId, target.getAttribute('data-port'));
      } else if (!action.moved) {
        const candidate = findDirectionalNeighbor(this.getVisibleDocument(), action.nodeId, action.side);
        if (candidate) {
          if (this.directionAlreadyConnected(action.nodeId, candidate.nodeId)) this.callbacks.onStatus?.('这两个图形已经连接');
          else this.finishConnection(action.nodeId, action.side, candidate.nodeId, candidate.targetSide, { preserveSelection: true });
        } else this.callbacks.onQuickAdd?.({ nodeId: action.nodeId, side: action.side, clientX: event.clientX, clientY: event.clientY });
      }
    } else if(action.type==='edge-reconnect'&&action.moved){
      const hit=document.elementFromPoint(event.clientX,event.clientY),target=hit?.closest('[data-port]')||hit,nodeId=target?.closest('[data-node-id]')?.getAttribute('data-node-id'),edge=this.doc.edges.find(e=>e.id===action.edgeId),node=this.doc.nodes.find(n=>n.id===nodeId);
      if(node&&nodeId!==edge[action.end==='source'?'target':'source']){edge[action.end]=nodeId;edge[action.end+'Side']=target.getAttribute('data-port')||this.nearestSide(node,this.pointer);delete edge.waypoints;this.callbacks.onChange?.();}else this.callbacks.onStatus?.('将连线端点拖到另一个图形上完成改接');
    } else if(['edge-label','edge-waypoint'].includes(action.type)&&action.moved){if(JSON.stringify(this.doc.edges.find(edge=>edge.id===action.edgeId))!==JSON.stringify(action.original))this.callbacks.onChange?.();
    } else if (action.type === 'drag' && action.moved) {
      reparentDropped(this.doc,action.origins.map(n=>n.id));
      if (action.origins.some(initial => { const node = this.doc.nodes.find(n => n.id === initial.id); return node && (node.x !== initial.x || node.y !== initial.y); })) this.callbacks.onChange?.();
    } else if (['drag','node-click'].includes(action.type) && action.toggleOnClick && !action.moved) this.setSelection([...this.selectedNodes].filter(id => !(action.clickedIds || [action.clickedId]).includes(id)), [...this.selectedEdges]);
    else if (action.type === 'edge-click' && action.toggleOnClick && !action.moved) this.setSelection([...this.selectedNodes], [...this.selectedEdges].filter(id=>id!==action.clickedId));
    else if (action.type === 'resize' && action.moved) {
      if (action.origins.some(original=>{const node=this.doc.nodes.find(node=>node.id===original.id);return node&&['x','y','w','h'].some(key=>Math.abs(node[key]-original[key])>1e-7);})) this.callbacks.onChange?.();
    }
    else if (action.type === 'marquee') this.callbacks.onSelection?.(this.getSelection());
    this.render();
    if (!action.moved && !action.shiftClick && !event.shiftKey && ['drag', 'node-click', 'edge-click', 'edge-label', 'edge-waypoint'].includes(action.type)) this.completeClick({ type: ['drag','node-click'].includes(action.type) ? 'node' : 'edge', id: action.clickedId||action.edgeId }, event);
    else this.lastClick = null;
  }

  cancelAction() {
    this.cancelHover(false);
    this.guides = [];
    const action = this.action;
    if (!action) return;
    if (action.type === 'drag') for (const original of action.origins) {
      const node = this.doc.nodes.find((n) => n.id === original.id);
      if (node) { node.x = original.x; node.y = original.y; }
    }
    if(action.edgeOrigins)for(const original of action.edgeOrigins){const edge=this.doc.edges.find(e=>e.id===original.id);if(!edge)continue;if(original.waypoints)edge.waypoints=JSON.parse(JSON.stringify(original.waypoints));if(action.type==='resize')for(const key of ['labelOffsetX','labelOffsetY']){if(original[key]===undefined)delete edge[key];else edge[key]=original[key];}}
    if(action.original&&action.edgeId){const index=this.doc.edges.findIndex(e=>e.id===action.edgeId);if(index>=0)this.doc.edges[index]=action.original;}
    if (action.type === 'resize') {
      for(const original of action.origins){const node=this.doc.nodes.find(node=>node.id===original.id);if(node)Object.assign(node,original);}
    }
    if (action.type === 'marquee') {
      this.selectedNodes = new Set(action.originalSelection.nodes);
      this.selectedEdges = new Set(action.originalSelection.edges);
      this.callbacks.onSelection?.(this.getSelection());
    }
    this.action = null;
    try { this.svg.releasePointerCapture(action.pointerId); } catch { /* Capture may have already ended. */ }
    this.render();
  }

  nearestSide(node, point) {
    if (!node) return 'top';
    return SIDES.reduce((best, side) => {
      const all = anchors(node);
      const distance = (p) => (p.x - point.x) ** 2 + (p.y - point.y) ** 2;
      return distance(all[side]) < distance(all[best]) ? side : best;
    }, 'top');
  }
  finishConnection(source, sourceSide, target, targetSide, { preserveSelection = false } = {}) {
    const sourceNode = this.doc.nodes.find(node => node.id === source), targetNode = this.doc.nodes.find(node => node.id === target);
    if (!sourceNode || !targetNode) { this.callbacks.onStatus?.('图形已被移除，请重新连线'); return; }
    if (source === target) { this.callbacks.onStatus?.('请选择另一个图形'); return; }
    if (this.doc.edges.length >= 3000) { this.callbacks.onStatus?.('当前文件最多支持 3000 条连线'); return; }
    ({ sourceSide, targetSide } = connectionSides(sourceNode, targetNode, sourceSide, targetSide));
    if (this.doc.edges.some((edge) => edge.source === source && edge.target === target && edge.sourceSide === sourceSide && edge.targetSide === targetSide)) { this.callbacks.onStatus?.('这两个连接点已有连线'); return; }
    const edge = createEdge(source, target, { ...this.getConnectionDefaults(), sourceSide, targetSide, autoRoute:true });
    this.doc.edges.push(edge);
    if (!preserveSelection) { this.selectedNodes.clear(); this.selectedEdges = new Set([edge.id]); }
    this.pendingConnection = null;
    const wasConnecting = this.tool === 'connect';
    if (wasConnecting) { this.tool = 'select'; this.callbacks.onToolChange?.('select'); }
    this.callbacks.onChange?.();
    this.callbacks.onSelection?.(this.getSelection());
    this.callbacks.onStatus?.(wasConnecting ? '已连接，已返回选择工具' : '已连接');
    return edge;
  }
  completeClick(item, event) {
    // Pointer capture and SVG redraws replace click targets. Recognize a
    // double click/tap from completed gestures, without native dblclick.
    const now = event.timeStamp || performance.now();
    const previous = this.lastClick;
    const close = previous && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 5;
    if (previous && previous.type === item.type && previous.id === item.id && now - previous.time < 350 && close) {
      this.lastClick = null;
      this.callbacks.onEdit?.(item);
    } else this.lastClick = { ...item, x: event.clientX, y: event.clientY, time: now };
  }
  wheel(event) {
    event.preventDefault();
    this.cancelHover(false);
    const deltaScale = event.deltaMode === 1 ? 20 : event.deltaMode === 2 ? this.container.clientHeight : 1;
    if (event.ctrlKey || event.metaKey) this.setZoom(this.viewport.zoom * Math.exp(-event.deltaY * deltaScale * 0.006), { x: event.clientX, y: event.clientY });
    else {
      this.viewport.x -= (event.shiftKey && !event.deltaX ? event.deltaY : event.deltaX) * deltaScale;
      this.viewport.y -= (event.shiftKey && !event.deltaX ? 0 : event.deltaY) * deltaScale;
      this.renderViewport();
      this.callbacks.onViewport?.(this.getViewport());
    }
  }
  drop(event) {
    if(this.readOnly)return;
    this.suspendInteractions();
    const shape = event.dataTransfer?.getData('application/x-flowline-shape');
    if (!SHAPES.includes(shape)) return;
    event.preventDefault();
    if (this.doc.nodes.length >= 1000) { this.callbacks.onStatus?.('当前文件最多支持 1000 个图形'); return; }
    const point = this.toWorld(event.clientX, event.clientY);
    const node = createNode(shape, point.x, point.y);
    const snap = value => this.preferences.grid && !event.altKey ? Math.round(value / 10) * 10 : value;
    node.x = clamp(snap(point.x - node.w / 2), -100000, 100000);
    node.y = clamp(snap(point.y - node.h / 2), -100000, 100000);
    this.doc.nodes.push(node);
    this.setTool('select');
    this.setSelection([node.id]);
    this.callbacks.onChange?.();
  }
  // Drags and keyboard moves preserve element order, style, shape and selection.
  // After a full render the cache belongs only to that scene. Never use a
  // partially hidden view, a replaced model, or a transient pointer overlay.
  renderTranslation(moving) {
    const layer = this.viewLayer;
    if (!layer?.scene?.isConnected || this.doc.kind !== 'flow' || (this.action && this.action.type !== 'drag') || this.editingLabel ||
        this.pendingConnection || this.hover || this.selectedEdges.size || !moving.size ||
        layer.nodes.size !== this.doc.nodes.length || layer.geometryById?.size !== this.doc.edges.length ||
        this.doc.nodes.some(node => layer.nodes.get(node.id) !== node) ||
        this.doc.edges.some(edge => layer.geometryById.get(edge.id)?.edge !== edge)) return false;
    if (!layer.translation) {
      const selection = layer.scene.querySelector('[data-selection-layer]');
      if (!selection) return false;
      // Container port groups live above the edges in a separate SVG group.
      const groups = new Map(), paths = new Map();
      for (const item of layer.scene.querySelectorAll('.canvas-node[data-node-id]')) {
        const id = item.getAttribute('data-node-id');
        if (!groups.has(id)) groups.set(id, []);
        groups.get(id).push(item);
      }
      for (const item of layer.scene.querySelectorAll('.canvas-edge')) paths.set(item.getAttribute('data-edge-id'), item);
      layer.translation = { groups, selection, paths };
    }
    const {groups, selection, paths} = layer.translation;
    // Read guide positions before writing SVG attributes to avoid forcing a
    // layout between the path updates and alignment hint.
    const controls = layer.selection();
    for (const id of moving) {
      const node = layer.nodes.get(id), elements = groups.get(id);
      if (!node || !elements || elements.length !== (isContainerShape(node.shape) ? 2 : 1)) return false;
      for (const group of elements) group.setAttribute('transform', `translate(${node.x},${node.y})`);
    }
    const next = movedEdgeGeometries(this.doc, layer.geometryById, layer.nodes, moving);
    for (const geometry of next) {
      const {edge, d, labelX, labelY} = geometry, previous = layer.geometryById.get(edge.id);
      if (previous === geometry) continue;
      const item = paths.get(edge.id);
      if (!item || !d) return false;
      if (d !== previous.d) {
        const line = item.querySelector('[data-edge-line]'), hit = item.querySelector('[data-hit-width]');
        if (!line || !hit) return false;
        line.setAttribute('d', d);
        hit.setAttribute('d', d);
      }
      if (edge.label && (labelX !== previous.labelX || labelY !== previous.labelY)) {
        const label = item.querySelector('[data-edge-label]');
        if (!label) return false;
        label.setAttribute('transform', `translate(${labelX},${labelY})`);
      }
      layer.geometryById.set(edge.id, geometry);
    }
    selection.innerHTML = controls;
    return true;
  }

  moveSelection(dx, dy) {
    if(this.readOnly)return;
    this.cancelAction();
    if (!this.selectedNodes.size) return;
    const moving=movableSelection(this.doc,[...this.selectedNodes]);if(!moving.size)return;
    dx=clamp(dx,Math.max(...this.doc.nodes.filter(n=>moving.has(n.id)).map(n=>-100000-n.x)),Math.min(...this.doc.nodes.filter(n=>moving.has(n.id)).map(n=>100000-n.x)));dy=clamp(dy,Math.max(...this.doc.nodes.filter(n=>moving.has(n.id)).map(n=>-100000-n.y)),Math.min(...this.doc.nodes.filter(n=>moving.has(n.id)).map(n=>100000-n.y)));
    for(const node of this.doc.nodes)if(moving.has(node.id)){node.x+=dx;node.y+=dy;}translatedEdges(this.doc.edges,moving,dx,dy);
    if (!this.renderTranslation(moving)) this.render();
    this.callbacks.onChange?.();
  }
  destroy() {
    this.suspendInteractions();
    this.observer.disconnect();
    this.listeners.forEach((remove) => remove());
    this.svg.remove();
  }
}
