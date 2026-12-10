import { clone, uid, validateDiagram, isContainerShape } from './model.js';

export function descendants(doc, ids) {
  const selected = new Set(ids), children = new Map();
  for (const node of doc.nodes) { if (!children.has(node.parentId)) children.set(node.parentId, []); children.get(node.parentId).push(node.id); }
  const pending = [...selected];
  while (pending.length) for (const id of children.get(pending.pop()) || []) if (!selected.has(id)) { selected.add(id); pending.push(id); }
  return selected;
}
export function groupSelection(doc, id) {
  const byId = new Map(doc.nodes.map(node => [node.id, node])); let node = byId.get(id), result = id, seen = new Set();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    if (node.isGroup) result = node.id; // Existing visible group containers remain editable.
    if (node.groupId) result = doc.nodes.find(member => member.groupId === node.groupId)?.id || node.id;
    node = byId.get(node.parentId);
  }
  return result;
}
/** Ordinary selection expands logical groups; Alt selection can use the member ID directly. */
export function expandGroupSelection(doc, ids) {
  const byId = new Map(doc.nodes.map(node => [node.id, node])), selected = new Set();
  for (const id of ids) {
    const node = byId.get(groupSelection(doc, id));
    if (!node) continue;
    if (node.groupId) for (const member of doc.nodes) { if (member.groupId === node.groupId) selected.add(member.id); }
    else selected.add(node.id);
  }
  return selected;
}
export function movableSelection(doc, ids) {
  const byId = new Map(doc.nodes.map(node => [node.id, node]));
  const unlocked = id => { let node = byId.get(id); const seen = new Set(); while (node && !seen.has(node.id)) { if (node.locked) return false; seen.add(node.id); node = byId.get(node.parentId); } return true; };
  const selectedGroups = new Map();
  for (const id of ids) { const node = byId.get(id); if (node?.groupId) { if (!selectedGroups.has(node.groupId)) selectedGroups.set(node.groupId, []); selectedGroups.get(node.groupId).push(id); } }
  // A locked member must not tear apart a selected group. An Alt-selected unlocked
  // member may still move independently of an unselected, locked sibling.
  for (const members of selectedGroups.values()) if (members.length > 1 && members.some(id => !unlocked(id))) return new Set();
  const roots = [...ids].filter(unlocked);
  const result = descendants(doc, roots);
  if (doc.nodes.some(node => result.has(node.id) && node.locked)) return new Set();
  return result;
}
export function containerAt(doc, node, excluded = new Set()) {
  return doc.nodes.filter(item => item.id !== node.id && !excluded.has(item.id) && isContainerShape(item.shape) && !item.isGroup && !item.locked && node.x >= item.x + 8 && node.y >= item.y + 30 && node.x + node.w <= item.x + item.w - 8 && node.y + node.h <= item.y + item.h - 8).sort((a,b) => a.w*a.h-b.w*b.h)[0];
}
export function reparentDropped(doc, movedIds) {
  const moved = new Set(movedIds);
  for (const node of doc.nodes) {
    if (!moved.has(node.id) || moved.has(node.parentId)) continue;
    const parent=doc.nodes.find(n=>n.id===node.parentId);
    // Alt-dragging a member inside its group must not silently ungroup it.
    if(parent?.isGroup&&node.x>=parent.x&&node.y>=parent.y&&node.x+node.w<=parent.x+parent.w&&node.y+node.h<=parent.y+parent.h)continue;
    const target = containerAt(doc, node, descendants(doc,[node.id]));
    if (target) node.parentId = target.id; else delete node.parentId;
  }
}
export function structureOperation(input, ids, operation) {
  const doc = clone(input), selected = operation === 'group' ? expandGroupSelection(doc, ids) : new Set(ids);
  const byId = new Map(doc.nodes.map(node => [node.id, node]));
  const roots = doc.nodes.filter(node => { if (!selected.has(node.id)) return false; let parent = byId.get(node.parentId); while (parent) { if (selected.has(parent.id)) return false; parent = byId.get(parent.parentId); } return true; });
  if (!roots.length) throw new Error('请先选择图形');
  if (operation === 'group') {
    if (roots.length < 2) throw new Error('请选择至少两个图形进行分组');
    if (new Set(roots.map(node => node.parentId || '')).size > 1) throw new Error('请先将图形移到同一个容器中再分组');
    const groupId = roots[0].groupId && roots.every(node => node.groupId === roots[0].groupId) ? roots[0].groupId : uid();
    roots.forEach(node => node.groupId = groupId);
    return {document:validateDiagram(doc),selection:roots.map(node => node.id)};
  }
  if (operation === 'ungroup') {
    const groupIds = new Set(roots.map(node => node.groupId).filter(Boolean));
    if (groupIds.size) {
      const selection = [];
      for (const node of doc.nodes) if (groupIds.has(node.groupId)) { delete node.groupId; selection.push(node.id); }
      return {document:validateDiagram(doc),selection};
    }
    const groups=roots.filter(node=>node.isGroup);if(!groups.length)throw new Error('请选择已组合的图形');
    for (const group of groups) for (const node of doc.nodes) if(node.parentId===group.id){if(group.parentId)node.parentId=group.parentId;else delete node.parentId;}
    const removed=new Set(groups.map(n=>n.id));doc.nodes=doc.nodes.filter(n=>!removed.has(n.id));doc.edges=doc.edges.filter(e=>!removed.has(e.source)&&!removed.has(e.target));
    return {document:validateDiagram(doc),selection:input.nodes.filter(n=>removed.has(n.parentId)).map(n=>n.id)};
  }
  if(operation==='lock'||operation==='unlock')roots.forEach(node=>{if(operation==='lock')node.locked=true;else delete node.locked;});
  else if(operation==='detach')roots.forEach(node=>delete node.parentId);
  else throw new Error('不支持的分组操作');
  return {document:validateDiagram(doc),selection:roots.map(n=>n.id)};
}
/** Availability is shared by toolbar, inspector, context menu and shortcuts. */
export function structureState(doc, ids) {
  const byId = new Map(doc.nodes.map(node => [node.id, node]));
  const rootsOf = selected => doc.nodes.filter(node => { if (!selected.has(node.id)) return false; let parent = byId.get(node.parentId); while (parent) { if (selected.has(parent.id)) return false; parent = byId.get(parent.parentId); } return true; });
  const nodes = rootsOf(new Set(ids)), roots = rootsOf(expandGroupSelection(doc, ids));
  const sameGroup = roots[0]?.groupId && roots.every(node => node.groupId === roots[0].groupId);
  return {
    group: roots.length >= 2 && !sameGroup && new Set(roots.map(node => node.parentId || '')).size === 1,
    ungroup: nodes.some(node => node.groupId || node.isGroup),
    lock: nodes.some(node => !node.locked),
    unlock: nodes.some(node => node.locked),
    detach: nodes.some(node => node.parentId),
  };
}
export function translatedEdges(edges, moving, dx, dy) {
  for(const edge of edges) if(moving.has(edge.source)&&moving.has(edge.target)&&edge.waypoints)edge.waypoints=edge.waypoints.map(p=>({x:p.x+dx,y:p.y+dy}));
}
