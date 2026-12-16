import { createDiagram, createNode, createEdge, validateDiagram, SHAPES, isContainerShape } from './model.js';
import { buildOutlineIndex, layoutOutline } from './outline-model.js';
import { Inflate, strFromU8 } from './vendor-compression.js';
// XML parsers normalize literal attribute whitespace before returning values.
const xml = value => String(value ?? '').replace(/[&<>"'\t\r\n]/g, c => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;', '\t':'&#9;', '\n':'&#10;', '\r':'&#13;'
})[c]);
const decode=value=>value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_,n)=>{if(n[0]==='#'){const point=parseInt(n.slice(n[1]?.toLowerCase()==='x'?2:1),n[1]?.toLowerCase()==='x'?16:10);return point>0&&point<=0x10ffff?String.fromCodePoint(point):'';}return {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}[n.toLowerCase()];});
const label=value=>decode(String(value||'').replace(/<br\s*\/?\s*>|<\/div>|<\/p>/gi,'\n').replace(/<[^>]*>/g,'')).trim();
const elements=(node,name)=>Array.from(node.getElementsByTagName(name));
const child=(node,name)=>Array.from(node.childNodes||[]).find(n=>n.nodeType===1&&n.nodeName===name);
const styleOf=value=>Object.fromEntries(String(value||'').split(';').filter(Boolean).map(part=>{const i=part.indexOf('=');return i<0?[part,'1']:[part.slice(0,i),part.slice(i+1)];}));
const color=(value,fallback)=>/^#[0-9a-f]{6}$/i.test(value||'')?value:fallback;
const number=(value,fallback)=>value!==null&&value!==''&&Number.isFinite(Number(value))?Number(value):fallback;
const SIDE={top:[.5,0],right:[1,.5],bottom:[.5,1],left:[0,.5]};
const side=(x,y,fallback)=>x==null||y==null?fallback:Object.keys(SIDE).sort((a,b)=>Math.hypot(x-SIDE[a][0],y-SIDE[a][1])-Math.hypot(x-SIDE[b][0],y-SIDE[b][1]))[0];
function parseXml(text,Parser){if(text.length>8*1048576)throw new Error('单页 XML 超过 8 MiB');if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('不支持包含 DTD 或实体声明的 XML');const result=new Parser().parseFromString(text,'application/xml');if(!result.documentElement||elements(result,'parsererror').length)throw new Error('draw.io XML 格式无效');return result;}
function inflatePage(text){let bytes;try{bytes=Uint8Array.from(atob(text.trim()),c=>c.charCodeAt(0));}catch{throw new Error('draw.io 压缩页面编码无效');}const parts=[];let length=0;const stream=new Inflate(part=>{length+=part.length;if(length>8*1048576)throw new Error('解压后的页面超过 8 MiB');parts.push(part);});for(let i=0;i<bytes.length;i+=1024)stream.push(bytes.subarray(i,i+1024),i+1024>=bytes.length);const output=new Uint8Array(length);let offset=0;for(const part of parts){output.set(part,offset);offset+=part.length;}try{return decodeURIComponent(strFromU8(output));}catch{throw new Error('draw.io 压缩页面内容无效');}}
function shapeFrom(style,warnings){if(style.group==='1')return 'container';if(style.swimlane==='1'||style.shape==='swimlane')return style.horizontal==='0'?'swimlane-v':'swimlane-h';if(style.text==='1')return 'text';const name=style.shape||Object.keys(style).find(key=>['ellipse','rhombus','cylinder','parallelogram','triangle','hexagon'].includes(key));const mapping={ellipse:'ellipse',rhombus:'diamond',cylinder:'database',cylinder3:'database',parallelogram:'parallelogram',triangle:'triangle',hexagon:'hexagon',rectangle:style.rounded==='1'?'round':'rect',document:'document',note:'note',process:'predefined'};if(name&&mapping[name])return mapping[name];if(name){warnings.add(`图形 ${name} 已转换为矩形`);return 'rect';}if(style.image)warnings.add('图片图形转换为矩形占位，未加载外部图片');return style.rounded==='1'?'round':'rect';}
function arrow(value,fallback){return ({none:'none',classic:'arrow',block:'triangle',open:'open',diamond:'diamond',oval:'circle'})[value]||fallback;}
export function importDrawio(text,{Parser=globalThis.DOMParser,name='导入的图'}={}){
  if(!Parser)throw new Error('浏览器不支持 XML 解析');const root=parseXml(text,Parser).documentElement;
  const pages=root.nodeName==='mxGraphModel'?[root]:root.nodeName==='mxfile'?Array.from(root.childNodes).filter(n=>n.nodeName==='diagram'):[];
  if(!pages.length)throw new Error('请选择有效的 .drawio 或 draw.io XML 文件');if(pages.length>20)throw new Error('一次最多导入 20 页，请先拆分文件');
  const warnings=new Set(['仅转换常用图形、纯文字、分组和连线；字体、链接、图片及其他高级属性请与原图核对。']),documents=[];
  for(let pageIndex=0;pageIndex<pages.length;pageIndex++){
    const page=pages[pageIndex],model=page.nodeName==='mxGraphModel'?page:child(page,'mxGraphModel')||parseXml(page.textContent.trim().startsWith('<')?page.textContent:inflatePage(page.textContent),Parser).documentElement;
    if(model.nodeName!=='mxGraphModel')throw new Error('页面中缺少 mxGraphModel');const cells=elements(model,'mxCell');if(cells.length>4100)throw new Error('页面元素过多，请拆分后导入');
    const doc=createDiagram('blank');doc.name=String(page.getAttribute('name')||name+(pages.length>1?' '+(pageIndex+1):'')).slice(0,120);doc.nodes=[];doc.edges=[];
    const byCell=new Map(),byNode=new Map(),seen=new Set();
    for(const cell of cells){if(!cell.getAttribute('id')&&['object','UserObject'].includes(cell.parentNode?.nodeName))cell.setAttribute('id',cell.parentNode.getAttribute('id')||'');const id=cell.getAttribute('id');if(!id||seen.has(id))throw new Error('draw.io 元素编号为空或重复');seen.add(id);byCell.set(id,cell);}
    const vertexCells=cells.filter(c=>c.getAttribute('vertex')==='1');
    for(const cell of vertexCells){const parent=byCell.get(cell.getAttribute('parent'));if(parent?.getAttribute('edge')==='1'){warnings.add('附加连线文字已忽略，请检查对应连线');continue;}const geometry=child(cell,'mxGeometry');if(!geometry){warnings.add('无几何信息的图形已跳过');continue;}const style=styleOf(cell.getAttribute('style')),shape=shapeFrom(style,warnings),wrapper=cell.parentNode?.nodeName==='object'||cell.parentNode?.nodeName==='UserObject'?cell.parentNode:null;
      if(number(style.rotation,0)!==0)warnings.add('旋转角度暂不支持，图形已恢复为正向');if(style.html==='1')warnings.add('富文本已转换为纯文字');if(geometry.getAttribute('relative')==='1')warnings.add('相对定位的端口或图形可能需要手动调整');
      const node=createNode(shape,number(geometry.getAttribute('x'),0),number(geometry.getAttribute('y'),0),{w:Math.max(40,Math.min(4000,number(geometry.getAttribute('width'),168))),h:Math.max(24,Math.min(4000,number(geometry.getAttribute('height'),64))),label:(style.html==='1'?label(cell.getAttribute('value')||wrapper?.getAttribute('label')):String(cell.getAttribute('value')||wrapper?.getAttribute('label')||'')).slice(0,4000),fill:color(style.fillColor,'#ffffff'),stroke:color(style.strokeColor,'#a6adc2'),textColor:color(style.fontColor,'#30364b'),fontSize:Math.max(10,Math.min(72,number(style.fontSize,15))),bold:(number(style.fontStyle,0)&1)===1,...(style.group==='1'?{isGroup:true}:{}),...(style.movable==='0'?{locked:true}:{})});byNode.set(cell.getAttribute('id'),node);doc.nodes.push(node);
    }
    // Resolve absolute coordinates independently of XML order; reject parent cycles.
    const resolved=new Set();function resolve(id,chain=new Set()){if(resolved.has(id))return;const node=byNode.get(id);if(!node)return;if(chain.has(id)||chain.size>32)throw new Error('导入文件包含循环或过深的容器');chain.add(id);const parentId=byCell.get(id).getAttribute('parent'),parent=byNode.get(parentId);if(parent){resolve(parentId,chain);node.x+=parent.x;node.y+=parent.y;if(!isContainerShape(parent.shape)){parent.shape='container';warnings.add('包含子元素的图形已转换为容器');}node.parentId=parent.id;}resolved.add(id);chain.delete(id);}
    for(const id of byNode.keys())resolve(id);
    // Flowline ordinary groups are exported as native, invisible draw.io groups.
    // Remove only our marked wrapper after absolute coordinates have been resolved.
    for(const cell of vertexCells.filter(c=>c.getAttribute('flowlineLogicalGroup')==='1')){
      const cellId=cell.getAttribute('id'),group=byNode.get(cellId);if(!group)continue;
      for(const node of doc.nodes)if(node.parentId===group.id){node.groupId=group.id;if(group.parentId)node.parentId=group.parentId;else delete node.parentId;}
      doc.nodes=doc.nodes.filter(node=>node.id!==group.id);byNode.delete(cellId);
    }
    for(const cell of cells.filter(c=>c.getAttribute('edge')==='1')){const source=byNode.get(cell.getAttribute('source')),target=byNode.get(cell.getAttribute('target'));if(!source||!target){warnings.add('未连接到图形的自由连线已跳过');continue;}const style=styleOf(cell.getAttribute('style')),geometry=child(cell,'mxGeometry'),array=geometry&&elements(geometry,'Array').find(n=>n.getAttribute('as')==='points'),parent=byNode.get(cell.getAttribute('parent'));
      const waypoints=array?elements(array,'mxPoint').map(p=>({x:number(p.getAttribute('x'),0)+(parent?.x||0),y:number(p.getAttribute('y'),0)+(parent?.y||0)})):[];
      const route=style.curved==='1'?'curve':style.edgeStyle?.includes('orthogonal')||style.edgeStyle?.includes('elbow')?'orthogonal':'straight';
      doc.edges.push(createEdge(source.id,target.id,{label:(style.html==='1'?label(cell.getAttribute('value')):String(cell.getAttribute('value')||'')).slice(0,500),sourceSide:side(style.exitX,style.exitY,'bottom'),targetSide:side(style.entryX,style.entryY,'top'),route,color:color(style.strokeColor,'#9197aa'),lineWidth:Math.max(1,Math.min(8,number(style.strokeWidth,1.8))),style:style.dashed==='1'?'dashed':'solid',startArrow:arrow(style.startArrow,'none'),endArrow:arrow(style.endArrow,'arrow'),...(waypoints.length?{waypoints}:{}),...(geometry&&elements(geometry,'mxPoint').find(p=>p.getAttribute('as')==='offset')?{labelOffsetX:number(elements(geometry,'mxPoint').find(p=>p.getAttribute('as')==='offset').getAttribute('x'),0),labelOffsetY:number(elements(geometry,'mxPoint').find(p=>p.getAttribute('as')==='offset').getAttribute('y'),0)}:{}),...(style.jumpStyle&&style.jumpStyle!=='none'?{lineJump:true}:{})}));
    }
    if(!doc.nodes.length)warnings.add(`页面“${doc.name}”没有可转换的图形`);documents.push(validateDiagram(doc));
  }
  if(pages.length>1)warnings.add(`${pages.length} 个页面将分别保存为独立文件`);
  return {documents,warnings:[...warnings]};
}
export function exportDrawio(input){const doc=validateDiagram(input),byId=new Map(doc.nodes.map(n=>[n.id,n])),cellIds=new Map(doc.nodes.map((n,i)=>[n.id,'node-'+i])),shapes={rect:'rounded=0',round:'rounded=1',ellipse:'ellipse',circle:'ellipse;aspect=fixed',diamond:'rhombus',database:'shape=cylinder',document:'shape=document',parallelogram:'shape=parallelogram',hexagon:'shape=hexagon',triangle:'shape=triangle',note:'shape=note',text:'text',container:'swimlane', 'swimlane-h':'swimlane;horizontal=1','swimlane-v':'swimlane;horizontal=0'},arrows={auto:'classic',none:'none',arrow:'classic',triangle:'block',open:'open',diamond:'diamond',circle:'oval'};
  const groups=new Map(),nodeGroup=new Map();
  for(const node of doc.nodes)if(node.groupId){const key=JSON.stringify([node.groupId,node.parentId||'']);if(!groups.has(key))groups.set(key,{id:'group-'+groups.size,parentId:node.parentId,members:[]});groups.get(key).members.push(node);}
  const groupCells=[];
  for(const group of groups.values()){
    if(group.members.length<2)continue;
    group.x=Math.min(...group.members.map(n=>n.x));group.y=Math.min(...group.members.map(n=>n.y));
    const w=Math.max(...group.members.map(n=>n.x+n.w))-group.x,h=Math.max(...group.members.map(n=>n.y+n.h))-group.y,parent=byId.get(group.parentId);
    for(const node of group.members)nodeGroup.set(node.id,group);
    groupCells.push(`<mxCell id="${group.id}" value="" style="group;" flowlineLogicalGroup="1" vertex="1" parent="${cellIds.get(group.parentId)||'1'}"><mxGeometry x="${group.x-(parent?.x||0)}" y="${group.y-(parent?.y||0)}" width="${w}" height="${h}" as="geometry"/></mxCell>`);
  }
  const nodes=groupCells.join('')+doc.nodes.map(n=>{const group=nodeGroup.get(n.id),parent=group||byId.get(n.parentId),style=`${n.isGroup?'group':shapes[n.shape]||'rounded=0'};whiteSpace=wrap;html=0;fillColor=${n.fill};strokeColor=${n.stroke};fontColor=${n.textColor};fontSize=${n.fontSize};fontStyle=${n.bold?1:0};movable=${n.locked?0:1};`;return `<mxCell id="${cellIds.get(n.id)}" value="${xml(n.label)}" style="${xml(style)}" vertex="1" parent="${group?.id||cellIds.get(n.parentId)||'1'}"><mxGeometry x="${n.x-(parent?.x||0)}" y="${n.y-(parent?.y||0)}" width="${n.w}" height="${n.h}" as="geometry"/></mxCell>`;}).join('');
  const edges=doc.edges.map((e,i)=>{const exit=SIDE[e.sourceSide],entry=SIDE[e.targetSide],style=`${e.route==='curve'?'curved=1':e.route==='orthogonal'?'edgeStyle=orthogonalEdgeStyle':'edgeStyle=none'};html=0;strokeColor=${e.color};strokeWidth=${e.lineWidth};dashed=${e.style==='solid'?0:1};startArrow=${e.startArrow==='auto'?'none':arrows[e.startArrow]||'none'};endArrow=${e.endArrow==='auto'?(doc.kind==='mind'?'none':'classic'):arrows[e.endArrow]||'none'};exitX=${exit[0]};exitY=${exit[1]};entryX=${entry[0]};entryY=${entry[1]};jumpStyle=${e.lineJump?'arc':'none'};`;return `<mxCell id="edge-${i}" value="${xml(e.label)}" style="${xml(style)}" edge="1" source="${cellIds.get(e.source)}" target="${cellIds.get(e.target)}" parent="1"><mxGeometry relative="1" as="geometry">${e.waypoints?.length?`<Array as="points">${e.waypoints.map(p=>`<mxPoint x="${p.x}" y="${p.y}"/>`).join('')}</Array>`:''}<mxPoint x="${e.labelOffsetX||0}" y="${e.labelOffsetY||0}" as="offset"/></mxGeometry></mxCell>`;}).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><mxfile host="Flowline"><diagram name="${xml(doc.name)}"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>${nodes}${edges}</root></mxGraphModel></diagram></mxfile>`;
}
export function importMarkdown(text, name = '导入的大纲') {
  if (text.length > 1000000) throw new Error('大纲超过 100 万字符，请拆分后导入');
  const doc = createDiagram('blank-mind');
  doc.nodes = []; doc.edges = [];
  doc.name = name.replace(/\.(md|txt)$/i, '').slice(0,120) || '导入的大纲';
  // A heading always ends the preceding list. Skipped heading levels must
  // never borrow a parent from that list or from a previous section.
  const headings = [], items = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue;
    const heading = raw.match(/^(#{1,6})\s+(.+)$/);
    const list = heading ? headings : items;
    const line = heading || raw.match(/^(\s*)(?:[-*+]\s+|\d+[.)]\s+)?(.+)$/);
    const depth = heading ? line[1].length : line[1].replace(/\t/g, '  ').length;
    if (heading) items.length = 0;
    while (list.length && list.at(-1).depth >= depth) list.pop();
    const parent = list.at(-1) || headings.at(-1);
    const label = line[2].replace(/\\(\\|n)/g, (_,c) => c === 'n' ? '\n' : '\\');
    if (label.length > 4000) throw new Error('大纲中有一行超过 4000 字符，请拆分后导入');
    const node = createNode('round', 0, 0, { label });
    doc.nodes.push(node);
    if (parent) doc.edges.push(createEdge(parent.id, node.id, {sourceSide:'right',targetSide:'left',route:'curve',endArrow:'none'}));
    list.push({depth, id:node.id});
    if (doc.nodes.length > 1000) throw new Error('大纲超过 1000 个主题，请拆分后导入');
  }
  if (!doc.nodes.length) throw new Error('大纲中没有可导入的内容');
  return {documents:[validateDiagram(layoutOutline(doc))],warnings:['列表归入所在标题，缩进表示子主题。正文每个非空行作为一个主题。']};
}
export function exportMarkdown(doc){const index=buildOutlineIndex(doc);if(!index.valid)throw new Error('Markdown 导出需要无循环、单一父主题的思维导图');return index.rows.map(row=>'  '.repeat(row.depth)+'- '+row.node.label.replace(/\\/g,'\\\\').replace(/\n/g,'\\n')).join('\n')+'\n';}
