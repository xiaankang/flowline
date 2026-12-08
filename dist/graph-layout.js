import { clone, validateDiagram, isContainerShape } from './model.js';
import { descendants, movableSelection } from './graph-structure.js';
import { buildOutlineIndex } from './outline-model.js';

/** Layout treats each selected container/group as an indivisible unit. */
export async function arrangeGraph(input,{direction='DOWN',selection=[],spacing=70}={},engine){
  const doc=clone(validateDiagram(input)),byId=new Map(doc.nodes.map(n=>[n.id,n]));
  const chosen=new Set(selection.length?selection:doc.nodes.filter(n=>!n.parentId).map(n=>n.id));
  const roots=doc.nodes.filter(n=>{if(!chosen.has(n.id))return false;let parent=byId.get(n.parentId);while(parent){if(chosen.has(parent.id))return false;parent=byId.get(parent.parentId);}return true;});
  const movable=roots.filter(n=>movableSelection(doc,[n.id]).size);
  if(doc.kind==='mind'){
    const outline=buildOutlineIndex(doc);
    if(outline.valid){const order=new Map(outline.rows.map((row,i)=>[row.id,i]));movable.sort((a,b)=>order.get(a.id)-order.get(b.id));}
  }
  const parentIds=new Set(movable.map(n=>n.parentId||''));
  if(parentIds.size>1)throw new Error('请在同一个容器内选择图形，或选择容器整体排版');
  if(movable.length<2)throw new Error('至少需要两个可移动的图形；锁定的图形及其分组会保留位置');
  const units=new Map();for(const node of movable)for(const id of descendants(doc,[node.id]))units.set(id,node.id);
  const edges=doc.edges.filter(e=>units.has(e.source)&&units.has(e.target)&&units.get(e.source)!==units.get(e.target));
  const graph={id:'root',layoutOptions:{'elk.algorithm':'layered','elk.direction':direction==='RIGHT'?'RIGHT':'DOWN','elk.edgeRouting':'ORTHOGONAL','elk.spacing.nodeNode':String(spacing),'elk.layered.spacing.nodeNodeBetweenLayers':String(spacing+30)},children:movable.map(n=>({id:n.id,width:n.w,height:n.h})),edges:edges.map(e=>({id:e.id,sources:[units.get(e.source)],targets:[units.get(e.target)]}))};
  // Chapter/topic order is meaningful; crossing reduction must not swap it.
  if(doc.kind==='mind')Object.assign(graph.layoutOptions,{'elk.layered.considerModelOrder.strategy':'NODES_AND_EDGES','elk.layered.crossingMinimization.forceNodeModelOrder':'true'});
  const result=await engine.layout(graph);
  const minX=Math.min(...movable.map(n=>n.x)),minY=Math.min(...movable.map(n=>n.y)),movingIds=new Set(units.keys());
  const obstacles=doc.nodes.filter(n=>!movingIds.has(n.id)&&!isContainerShape(n.shape));
  let offsetX=minX,offsetY=minY;
  // Translate the arrangement as a whole; never move locked/unselected nodes.
  const overlaps=()=>result.children.some(n=>obstacles.some(o=>offsetX+n.x<o.x+o.w+24&&offsetX+n.x+n.width+24>o.x&&offsetY+n.y<o.y+o.h+24&&offsetY+n.y+n.height+24>o.y));
  if(overlaps())offsetY=Math.max(...obstacles.map(n=>n.y+n.h))+spacing;
  const deltas=new Map();
  for(const placed of result.children){const node=byId.get(placed.id),dx=offsetX+placed.x-node.x,dy=offsetY+placed.y-node.y;deltas.set(node.id,{dx,dy});for(const id of descendants(doc,[node.id])){const child=byId.get(id);child.x+=dx;child.y+=dy;}}
  for(const node of movable){const parent=byId.get(node.parentId);if(parent&&(node.x<parent.x+8||node.y<parent.y+30||node.x+node.w>parent.x+parent.w-8||node.y+node.h>parent.y+parent.h-8))throw new Error('排版结果超出所属容器，请先扩大容器，或选择容器整体排版');}
  for(const edge of doc.edges){
    if(!movingIds.has(edge.source)&&!movingIds.has(edge.target))continue;
    const sourceUnit=units.get(edge.source),targetUnit=units.get(edge.target);
    if(sourceUnit&&sourceUnit===targetUnit){const {dx,dy}=deltas.get(sourceUnit);if(edge.waypoints)edge.waypoints=edge.waypoints.map(p=>({x:p.x+dx,y:p.y+dy}));continue;}
    delete edge.waypoints;edge.autoRoute=true;edge.route='orthogonal';
    edge.sourceSide=direction==='RIGHT'?'right':'bottom';edge.targetSide=direction==='RIGHT'?'left':'top';
  }
  return validateDiagram(doc);
}
