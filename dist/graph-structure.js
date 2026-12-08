import { clone, createNode, validateDiagram, isContainerShape } from './model.js';

export function descendants(doc, ids) {
  const selected = new Set(ids), children = new Map();
  for (const node of doc.nodes) { if (!children.has(node.parentId)) children.set(node.parentId, []); children.get(node.parentId).push(node.id); }
  const pending = [...selected];
  while (pending.length) for (const id of children.get(pending.pop()) || []) if (!selected.has(id)) { selected.add(id); pending.push(id); }
  return selected;
}
export function groupSelection(doc, id) {
  const byId = new Map(doc.nodes.map(node => [node.id, node])); let node = byId.get(id), result = id, seen = new Set();
  while (node?.parentId && !seen.has(node.id)) { seen.add(node.id); node = byId.get(node.parentId); if (node?.isGroup) result = node.id; }
  return result;
}
export function movableSelection(doc, ids) {
  const byId = new Map(doc.nodes.map(node => [node.id, node]));
  const roots = ids.filter(id => { let node = byId.get(id); while (node) { if (node.locked) return false; node = byId.get(node.parentId); } return true; });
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
  const doc = clone(input), selected = new Set(ids), roots = doc.nodes.filter(node => selected.has(node.id) && !selected.has(node.parentId));
  if (!roots.length) throw new Error('请先选择图形');
  if (operation === 'group') {
    if (roots.length < 2) throw new Error('请选择至少两个图形进行分组');
    if (doc.nodes.length >= 1000) throw new Error('分组会新增一个容器，已达到图形数量上限');
    if (new Set(roots.map(node => node.parentId || '')).size > 1) throw new Error('请先将图形移到同一个容器中再分组');
    const all = doc.nodes.filter(node => descendants(doc,roots.map(n=>n.id)).has(node.id));
    const x=Math.min(...all.map(n=>n.x))-20,y=Math.min(...all.map(n=>n.y))-38,w=Math.max(...all.map(n=>n.x+n.w))-x+20,h=Math.max(...all.map(n=>n.y+n.h))-y+20;
    const group=createNode('container',x,y,{label:'分组',w,h,isGroup:true,...(roots[0].parentId?{parentId:roots[0].parentId}:{})});
    roots.forEach(node=>node.parentId=group.id); doc.nodes.unshift(group);
    return {document:validateDiagram(doc),selection:[group.id]};
  }
  if (operation === 'ungroup') {
    const groups=roots.filter(node=>node.isGroup);if(!groups.length)throw new Error('请选择分组框');
    for (const group of groups) for (const node of doc.nodes) if(node.parentId===group.id){if(group.parentId)node.parentId=group.parentId;else delete node.parentId;}
    const removed=new Set(groups.map(n=>n.id));doc.nodes=doc.nodes.filter(n=>!removed.has(n.id));doc.edges=doc.edges.filter(e=>!removed.has(e.source)&&!removed.has(e.target));
    return {document:validateDiagram(doc),selection:input.nodes.filter(n=>removed.has(n.parentId)).map(n=>n.id)};
  }
  if(operation==='lock'||operation==='unlock')roots.forEach(node=>{if(operation==='lock')node.locked=true;else delete node.locked;});
  else if(operation==='detach')roots.forEach(node=>delete node.parentId);
  else throw new Error('不支持的分组操作');
  return {document:validateDiagram(doc),selection:roots.map(n=>n.id)};
}
export function translatedEdges(edges, moving, dx, dy) {
  for(const edge of edges) if(moving.has(edge.source)&&moving.has(edge.target)&&edge.waypoints)edge.waypoints=edge.waypoints.map(p=>({x:p.x+dx,y:p.y+dy}));
}
