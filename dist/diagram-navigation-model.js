/** View-only navigation: never changes the diagram or its editable fields. */
export function branchIndex(diagram) {
  const nodes = diagram?.nodes || [], edges = diagram?.edges || [];
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map(nodes.map(node => [node.id, []])), parents = new Map();
  let valid = diagram?.kind === 'mind' && byId.size === nodes.length;
  for (const edge of edges) {
    if (!byId.has(edge.source) || !byId.has(edge.target) || parents.has(edge.target) || edge.source === edge.target) { valid = false; continue; }
    children.get(edge.source).push(edge.target); parents.set(edge.target, edge.source);
  }
  const roots = nodes.filter(node => !parents.has(node.id)).map(node => node.id);
  const order = [], queue = [...roots];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const id = queue[cursor]; order.push(id); queue.push(...children.get(id));
  }
  if (order.length !== nodes.length) valid = false;
  const descendants = new Map(nodes.map(node => [node.id, 0]));
  if (valid) for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i], parent = parents.get(id);
    if (parent !== undefined) descendants.set(parent, descendants.get(parent) + descendants.get(id) + 1);
  }
  return { valid, byId, children, parents, roots, descendants };
}

export function branchVisibility(diagram, collapsed = [], index = branchIndex(diagram)) {
  const folded = new Set(index.valid ? [...collapsed].filter(id => index.descendants.get(id) > 0) : []);
  const hidden = new Set();
  if (index.valid && folded.size) {
    const stack = index.roots.map(id => ({ id, hidden: false }));
    while (stack.length) {
      const item = stack.pop(); if (item.hidden) hidden.add(item.id);
      for (const id of index.children.get(item.id)) stack.push({ id, hidden: item.hidden || folded.has(item.id) });
    }
  }
  const nodes = (diagram?.nodes || []).filter(node => !hidden.has(node.id));
  const edges = (diagram?.edges || []).filter(edge => !hidden.has(edge.source) && !hidden.has(edge.target));
  return { index, folded, hidden, nodes, edges };
}

export function revealBranches(diagram, collapsed, nodeIds) {
  const index = branchIndex(diagram), next = new Set(collapsed || []);
  if (!index.valid) return next;
  for (const id of nodeIds) {
    let parent = index.parents.get(id);
    while (parent !== undefined) { next.delete(parent); parent = index.parents.get(parent); }
  }
  return next;
}

/** Topic navigation changes selection only; ordinary arrows never move a mind map. */
export function navigateMindTopic(diagram, id, key, collapsed = []) {
  const index = branchIndex(diagram), node = index.byId.get(id);
  if (!index.valid || !node) return null;
  const view = branchVisibility(diagram, collapsed, index);
  if (view.hidden.has(id)) return null;
  const parentId = index.parents.get(id), parent = index.byId.get(parentId);
  const centerY = item => item.y + item.h / 2;
  const sideOf = (source, target) => {
    const distance = target.x + target.w / 2 - source.x - source.w / 2;
    if (Math.abs(distance) > 1) return distance < 0 ? -1 : 1;
    const edge = diagram.edges.find(edge => edge.source === source.id && edge.target === target.id);
    if (edge?.sourceSide === 'left') return -1;
    if (edge?.sourceSide === 'right') return 1;
    return 1;
  };
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const side = key === 'ArrowLeft' ? -1 : 1;
    if (parent && side === -sideOf(parent, node)) return { id: parentId };
    const children = index.children.get(id).map(id => index.byId.get(id)).filter(child => sideOf(node, child) === side);
    children.sort((a, b) => Math.abs(centerY(a) - centerY(node)) - Math.abs(centerY(b) - centerY(node)));
    if (!children.length) return null;
    return view.folded.has(id) ? { id, expand: true } : { id: children[0].id };
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const siblings = (parent ? index.children.get(parentId) : index.roots)
      .map(id => index.byId.get(id)).filter(item => !view.hidden.has(item.id) && (!parent || sideOf(parent, item) === sideOf(parent, node)))
      .sort((a, b) => centerY(a) - centerY(b));
    const position = siblings.findIndex(item => item.id === id), next = siblings[position + (key === 'ArrowUp' ? -1 : 1)];
    return next ? { id: next.id } : null;
  }
  return null;
}

const normalize = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
export function searchDiagram(diagram, query) {
  const needle = normalize(query); if (!needle) return [];
  const nodes = diagram?.nodes || [], byId = new Map(nodes.map(node => [node.id, node]));
  return [
    ...nodes.filter(node => normalize(node.label).includes(needle)).map(node => ({ type: 'node', id: node.id, label: node.label || '未命名图形', detail: '图形文字' })),
    ...(diagram?.edges || []).filter(edge => normalize(edge.label).includes(needle)).map(edge => ({ type: 'edge', id: edge.id, label: edge.label, detail: `${byId.get(edge.source)?.label || '图形'} → ${byId.get(edge.target)?.label || '图形'}` })),
  ];
}

/** Storage is optional. A storage/quota error never blocks drawing or changing accounts. */
export function createFoldStateStore(storage) {
  const prefix = 'flowline.diagram-view.v1.';
  const key = scope => prefix + encodeURIComponent(scope);
  const validScope = scope => typeof scope === 'string' && scope.length > 0 && scope.length < 2000;
  return {
    read(scope) {
      if (!validScope(scope)) return [];
      try {
        const value = JSON.parse(storage?.getItem(key(scope)) || 'null');
        return value?.version === 1 && Array.isArray(value.collapsed) ? [...new Set(value.collapsed.filter(id => typeof id === 'string' && id.length <= 200))].slice(0, 1000) : [];
      } catch { return []; }
    },
    write(scope, ids) {
      if (!validScope(scope)) return false;
      try {
        if (!storage) return false;
        const collapsed = [...new Set(ids)].filter(id => typeof id === 'string' && id.length <= 200).slice(0, 1000);
        if (!collapsed.length) storage.removeItem(key(scope));
        else storage.setItem(key(scope), JSON.stringify({ version: 1, collapsed }));
        return true;
      } catch { return false; }
    },
  };
}
