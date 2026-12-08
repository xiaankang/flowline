const intersects=(a,b,r)=>a.x===b.x?a.x>r.x&&a.x<r.x+r.w&&Math.max(a.y,b.y)>r.y&&Math.min(a.y,b.y)<r.y+r.h:a.y>r.y&&a.y<r.y+r.h&&Math.max(a.x,b.x)>r.x&&Math.min(a.x,b.x)<r.x+r.w;
export const pathBlocked=(points,obstacles)=>points.some((p,i)=>i&&obstacles.some(r=>intersects(points[i-1],p,r)));
export function simplifyPath(points){return points.filter((p,i)=>!i||p.x!==points[i-1].x||p.y!==points[i-1].y).filter((p,i,a)=>!i||i===a.length-1||!((a[i-1].x===p.x&&p.x===a[i+1].x)||(a[i-1].y===p.y&&p.y===a[i+1].y)));}

/** Move one visible handle, leaving the endpoints and other bends in place.
 * Segment handles insert a single bend at the handle's original position.
 * preserveBends=false starts manual editing without freezing automatic corners.
 * Always use the gesture's initial points/delta, so repeated pointer events
 * cannot accumulate bends or make the line drift away from the pointer.
 */
export function dragConnectorPoint(points, { segment = null, index = null, origin = null, preserveBends = true }, { x: dx, y: dy }) {
  if (!Array.isArray(points) || points.length < 2 || !Number.isFinite(dx) || !Number.isFinite(dy)) return null;
  const result = points.map(point => ({ x: point.x, y: point.y }));
  const moved = point => ({ x: Math.max(-100000, Math.min(100000, point.x + dx)), y: Math.max(-100000, Math.min(100000, point.y + dy)) });
  if (segment !== null) {
    if (!Number.isInteger(segment) || segment < 0 || segment >= points.length - 1 || (preserveBends && points.length >= 66)) return null;
    const a = points[segment], b = points[segment + 1];
    const handle = origin || { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (!Number.isFinite(handle.x) || !Number.isFinite(handle.y)) return null;
    if (!preserveBends) return [result[0], moved(handle), result.at(-1)];
    result.splice(segment + 1, 0, moved(handle));
  } else {
    if (!Number.isInteger(index) || index < 0 || index >= points.length - 2) return null;
    if (!preserveBends) return [result[0], moved(points[index + 1]), result.at(-1)];
    result[index + 1] = moved(points[index + 1]);
  }
  return result;
}

export function cubicMidpoint(a, c, d, b) {
  return { x: (a.x + 3 * c.x + 3 * d.x + b.x) / 8, y: (a.y + 3 * c.y + 3 * d.y + b.y) / 8 };
}

/** Smooth interpolation through the user's bends, with port-facing endpoints.
 * These are editing knots, not a polyline: consumers must not apply straight
 * line crossing bridges to their chord segments.
 */
export function curveSegmentsThrough(points, sourceDirection, targetDirection) {
  const distance = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  const tangents = points.map((point, i) => {
    if (i === 0 || i === points.length - 1) return null;
    const before = points[i - 1], after = points[i + 1];
    const x = (after.x - before.x) / 6, y = (after.y - before.y) / 6;
    // Short adjacent segments should not acquire a giant looping control arm.
    const length = Math.hypot(x, y), limit = Math.min(distance(before, point), distance(point, after)) / 2;
    const scale = length > limit && length ? limit / length : 1;
    return { x: x * scale, y: y * scale };
  });
  return points.slice(1).map((b, i) => {
    const a = points[i], arm = Math.min(180, distance(a, b) / 3);
    const c = i === 0 ? { x: a.x + sourceDirection.x * arm, y: a.y + sourceDirection.y * arm }
      : { x: a.x + tangents[i].x, y: a.y + tangents[i].y };
    const d = i === points.length - 2 ? { x: b.x + targetDirection.x * arm, y: b.y + targetDirection.y * arm }
      : { x: b.x - tangents[i + 1].x, y: b.y - tangents[i + 1].y };
    return { a, c, d, b };
  });
}

/** Orthogonal visibility grid, bounded to avoid freezing dense/huge canvases. */
export function routeAround(a,b,obstacles){
  const lowX=Math.min(a.x,b.x)-160,highX=Math.max(a.x,b.x)+160,lowY=Math.min(a.y,b.y)-160,highY=Math.max(a.y,b.y)+160;
  const nearby=obstacles.filter(r=>r.x+r.w>=lowX&&r.x<=highX&&r.y+r.h>=lowY&&r.y<=highY);
  const distance=r=>Math.abs(r.x+r.w/2-(a.x+b.x)/2)+Math.abs(r.y+r.h/2-(a.y+b.y)/2);
  const corners=[...nearby].sort((r,s)=>distance(r)-distance(s)).slice(0,45);
  const xs=[...new Set([a.x,b.x,lowX,highX,...corners.flatMap(r=>[r.x-10,r.x+r.w+10])])].sort((x,y)=>x-y);
  const ys=[...new Set([a.y,b.y,lowY,highY,...corners.flatMap(r=>[r.y-10,r.y+r.h+10])])].sort((x,y)=>x-y);
  const width=xs.length,start=ys.indexOf(a.y)*width+xs.indexOf(a.x),end=ys.indexOf(b.y)*width+xs.indexOf(b.x);
  const point=id=>({x:xs[id%width],y:ys[Math.floor(id/width)]});
  const cost=new Map([[start,0]]),previous=new Map(),queue=[[0,start]],done=new Set();
  function push(item){queue.push(item);let i=queue.length-1;while(i){const p=(i-1)>>1;if(queue[p][0]<=item[0])break;queue[i]=queue[p];i=p;}queue[i]=item;}
  function pop(){const value=queue[0],last=queue.pop();if(queue.length){let i=0;while(i*2+1<queue.length){let c=i*2+1;if(c+1<queue.length&&queue[c+1][0]<queue[c][0])c++;if(queue[c][0]>=last[0])break;queue[i]=queue[c];i=c;}queue[i]=last;}return value;}
  while(queue.length){const [,id]=pop();if(done.has(id))continue;if(id===end){const result=[];let cursor=id;while(cursor!==undefined){result.push(point(cursor));cursor=previous.get(cursor);}return simplifyPath(result.reverse());}done.add(id);const p=point(id),x=id%width,y=Math.floor(id/width);
    const next=[x? id-1:-1,x+1<width?id+1:-1,y?id-width:-1,y+1<ys.length?id+width:-1];
    for(const n of next){if(n<0||done.has(n))continue;const q=point(n);if(nearby.some(r=>intersects(p,q,r)))continue;const score=cost.get(id)+Math.abs(q.x-p.x)+Math.abs(q.y-p.y);if(score<(cost.get(n)??Infinity)){cost.set(n,score);previous.set(n,id);push([score+Math.abs(q.x-b.x)+Math.abs(q.y-b.y),n]);}}
  }
  return null;
}
export function pathWithJumps(points,otherSegments,radius=5){
  if(!points.length)return '';let d=`M ${points[0].x} ${points[0].y}`;
  for(let i=1;i<points.length;i++){const a=points[i-1],b=points[i];if(a.y===b.y){const hits=otherSegments.filter(([p,q])=>p.x===q.x&&p.x>Math.min(a.x,b.x)+radius&&p.x<Math.max(a.x,b.x)-radius&&a.y>Math.min(p.y,q.y)&&a.y<Math.max(p.y,q.y)).map(([p])=>p.x);const direction=b.x>a.x?1:-1;let last=-Infinity;for(const x of [...new Set(hits)].sort((x,y)=>direction*(x-y))){if(Math.abs(x-last)<radius*3)continue;d+=` L ${x-direction*radius} ${a.y} Q ${x} ${a.y-radius*1.8} ${x+direction*radius} ${a.y}`;last=x;}}d+=` L ${b.x} ${b.y}`;}
  return d;
}
