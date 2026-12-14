import { reflowMindTree } from './outline-model.js';
import { branchIndex } from './diagram-navigation-model.js';
import { descendants, movableSelection, translatedEdges } from './graph-structure.js';
import {clone, createNode, createEdge, nodeMarkup, nodeTextLayout, edgeGeometry, isContainerShape} from './model.js';
import {alignNodes, connectedNodePlacement, oppositeSide} from './interactions.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const ARRANGEMENTS = [
  ['left', '左对齐'], ['center', '水平居中'], ['right', '右对齐'],
  ['top', '顶端对齐'], ['middle', '垂直居中'], ['bottom', '底端对齐'],
  ['distribute-x', '水平等间距'], ['distribute-y', '垂直等间距'],
  ['match-width', '匹配宽度'], ['match-height', '匹配高度'],
];
const STYLE_KEYS = ['fill', 'stroke', 'textColor', 'fontSize', 'bold'];
const PREF_KEY = 'flowline.preferences.v1';

export function appendConnectedNode(doc, nodeId, side, shape, connectionDefaults={}) {
  const source=doc.nodes.find(node=>node.id===nodeId);
  if(!source||!['top','right','bottom','left'].includes(side))return null;
  if(doc.nodes.length>=1000||doc.edges.length>=3000)throw new Error('已达到当前画布容量，请新建作品');
  const kind=shape||(isContainerShape(source.shape)?'rect':source.shape);
  const size=kind===source.shape?{w:source.w,h:source.h}:{};
  const position=connectedNodePlacement(doc,nodeId,side,kind,size);
  if(!position)throw new Error('这个方向没有足够空间，请先移动图形');
  const node=createNode(kind,position.x,position.y,{...Object.fromEntries(STYLE_KEYS.map(key=>[key,source[key]])),...size,label:''});
  const edge=createEdge(nodeId,node.id,{route:doc.kind==='mind'?'curve':'orthogonal',...connectionDefaults,sourceSide:side,targetSide:oppositeSide(side)});
  doc.nodes.push(node);doc.edges.push(edge);
  if(doc.kind==='mind'&&(side==='left'||side==='right')){
    const incoming=doc.edges.find(e=>e.target===nodeId);
    if(!incoming||incoming.sourceSide===side)reflowMindTree(doc,nodeId);
  }
  return node;
}

export function reorderSelection(doc, ids, mode) {
  const selected=new Set(ids), before=doc.nodes.map(node=>node.id).join('\n');
  if(mode==='front'||mode==='back'){
    const picked=doc.nodes.filter(node=>selected.has(node.id)),rest=doc.nodes.filter(node=>!selected.has(node.id));
    doc.nodes=mode==='front'?[...rest,...picked]:[...picked,...rest];
  }else if(mode==='forward'){
    for(let i=doc.nodes.length-2;i>=0;i--)if(selected.has(doc.nodes[i].id)&&!selected.has(doc.nodes[i+1].id))[doc.nodes[i],doc.nodes[i+1]]=[doc.nodes[i+1],doc.nodes[i]];
  }else if(mode==='backward'){
    for(let i=1;i<doc.nodes.length;i++)if(selected.has(doc.nodes[i].id)&&!selected.has(doc.nodes[i-1].id))[doc.nodes[i],doc.nodes[i-1]]=[doc.nodes[i-1],doc.nodes[i]];
  }
  return before!==doc.nodes.map(node=>node.id).join('\n');
}

export function installEnhancements({canvas, getDoc, getRoom=()=>null, applyRoomMindChange, commit, toast, actions, copySelection, pasteSelection, getStructureState=()=>({}), icon, onEditingChange=()=>{}}) {
  let menu = null, editor = null, field = null, editing = false;
  function hasPendingText() {
    return !!((editor && editor.input.value !== editor.original) ||
      (field && field.input.isConnected && field.input.value !== field.original));
  }
  function updateEditing() {
    const next = hasPendingText();
    if (editing !== next) { editing = next; onEditingChange(next); }
  }
  // Property fields commit on change. Keep uncommitted text local to this editor,
  // including IME input, until the user accepts it or cancels with Escape.
  document.addEventListener('focusin', ({target}) => {
    if (!target.matches?.('#document-name, #inspector-content textarea, #inspector-content input:is([type=text],[type=number],:not([type]))')) return;
    field = { input: target, original: target.value };
    updateEditing();
  });
  document.addEventListener('input', ({target}) => { if (target === field?.input) updateEditing(); });
  document.addEventListener('blur', ({target}) => {
    if (target === field?.input) { field = null; updateEditing(); }
  }, true);
  document.addEventListener('keydown', event => {
    if (!field || event.target !== field.input || event.isComposing || event.key !== 'Escape') return;
    event.preventDefault();
    event.target.value = field.original;
    event.target.blur();
  }, true);
  let preferences = {hoverConnect:true, smartGuides:true, grid:true};
  try { const saved = JSON.parse(localStorage.getItem(PREF_KEY)); for (const key of Object.keys(preferences)) if(typeof saved?.[key] === 'boolean') preferences[key] = saved[key]; } catch { /* Defaults are safe when settings are unavailable. */ }
  canvas.setPreferences(preferences);
  const selected = () => getDoc().nodes.filter(n => canvas.getSelection().nodes.includes(n.id));
  const getAnchor = action => {
    const rect = document.querySelector(`[data-action="${action}"]`)?.getBoundingClientRect();
    return {x:rect?.left ?? 20, y:rect?.bottom + 8 || 120};
  };
  function closeMenus({focus=false}={}) { if(menu){menu.remove();menu=null;if(focus)canvas.svg.focus();} }
  function placeMenu(element, x, y) {
    element.style.left = `${Math.max(8, Math.min(x, window.innerWidth-element.offsetWidth-8))}px`;
    element.style.top = `${Math.max(8, Math.min(y, window.innerHeight-element.offsetHeight-8))}px`;
  }
  function showMenu(html, x, y, id='context-menu') {
    finishEdit(true); closeMenus(); canvas.suspendInteractions();
    menu = document.createElement('div');menu.id=id;menu.className='floating-menu';menu.setAttribute('role','menu');
    menu.innerHTML=html; document.body.append(menu);placeMenu(menu,x,y);
    menu.addEventListener('keydown',event=>{
      event.stopPropagation();
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeMenus({focus:true});return;}
      if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
      const items=[...menu.querySelectorAll('button:not(:disabled),input')], current=items.indexOf(document.activeElement);
      event.preventDefault();const next=event.key==='Home'?0:event.key==='End'?items.length-1:(current+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;items[next]?.focus();
    });
    menu.querySelector('button:not(:disabled),input')?.focus({preventScroll:true});
    return menu;
  }
  function item(label, command, shortcut='', disabled=false) {
    return `<button type="button" class="menu-item" role="menuitem" data-command="${command}" ${disabled?'disabled':''}><span>${label}</span>${shortcut?`<kbd class="menu-shortcut">${shortcut}</kbd>`:''}</button>`;
  }
  function arrange(mode) {
    if(canvas.readOnly)return;
    canvas.suspendInteractions(); const ids=canvas.getSelection().nodes;
    if(ids.length<2)return toast('按住 Shift 选择两个或更多图形后排列');
    if(mode.startsWith('distribute')&&ids.length<3)return toast('平均分布需要至少三个图形');
    const document=getDoc(),before=new Map(document.nodes.map(n=>[n.id,{x:n.x,y:n.y}]));
    if(ids.some(id=>!movableSelection(document,[id]).size))return toast('请先解锁图形位置再排列');
    if(ids.some(id=>document.nodes.some(n=>n.parentId===id))&&mode.startsWith('match'))return toast('容器和分组请通过边缘手动调整大小');
    const aligned=alignNodes(document.nodes,ids,mode);
    if(aligned)for(const id of ids){const node=document.nodes.find(n=>n.id===id),original=before.get(id),moving=descendants(document,[id]);for(const child of document.nodes)if(moving.has(child.id)&&!ids.includes(child.id)){child.x+=node.x-original.x;child.y+=node.y-original.y;}translatedEdges(document.edges,moving,node.x-original.x,node.y-original.y);}
    if(aligned){canvas.render();commit();toast('已'+ARRANGEMENTS.find(a=>a[0]===mode)[1]);}
    else toast(mode.startsWith('distribute')?'已等距，或图形间没有足够的空间':'图形已按此方式排列');
    closeMenus({focus:true});
  }
  function arrangeMenu() {
    const p=getAnchor('arrange'), count=selected().length;
    const el=showMenu(`<div class="menu-title">对齐与排列</div>${ARRANGEMENTS.map(([mode,label])=>item(label,mode,'',count<(mode.startsWith('distribute')?3:2))).join('')}<p class="popover-note">Shift + 点击多选，也可在空白处拖出选区。</p>`,p.x,p.y);
    el.addEventListener('click',e=>{const b=e.target.closest('[data-command]');if(b&&!b.disabled)arrange(b.dataset.command);});
  }
  function preferencesMenu() {
    const p=getAnchor('preferences');
    const descriptions=[['hoverConnect','悬停自动连线','在连接点停留 0.7 秒自动连接；关闭后仍可点击连接。'],['smartGuides','智能对齐辅助线','靠近边缘或中线自动吸附，轻微手抖仍保持对齐；按住 Alt 自由移动。'],['grid','显示网格并吸附','关闭后可自由移动图形，智能对齐可单独使用。']];
    const el=showMenu(`<div class="menu-title">绘图偏好</div>${descriptions.map(([key,label,description])=>`<label class="preference-row"><span>${label}<small class="preference-help">${description}</small></span><input type="checkbox" data-preference="${key}" aria-label="${label}" ${preferences[key]?'checked':''}></label>`).join('')}`,p.x,p.y,'preferences-menu');
    el.addEventListener('change',event=>{const key=event.target.dataset.preference;if(!key)return;preferences[key]=event.target.checked;canvas.setPreferences(preferences);try{localStorage.setItem(PREF_KEY,JSON.stringify(preferences));}catch{toast('偏好已在当前会话生效，浏览器暂时无法保存设置');}});
  }
  function paintFormat() {
    if(canvas.readOnly)return;
    finishEdit(true);closeMenus();
    if(canvas.getFormatPainter()){canvas.setFormatPainter(null);updatePainter();return;}
    const source=selected()[0];if(!source)return toast('先选中一个图形，再使用格式刷');
    canvas.setTool('select');canvas.setFormatPainter(Object.fromEntries(STYLE_KEYS.map(key=>[key,source[key]])));
    document.querySelectorAll('[data-tool]').forEach(b=>b.classList.toggle('active',b.dataset.tool==='select'));
    updatePainter();toast('点击目标图形套用样式，按 Esc 取消');
  }
  function updatePainter() {
    const active=!!canvas.getFormatPainter();
    document.querySelectorAll('[data-action="format-painter"]').forEach(b=>{b.classList.toggle('active',active);b.setAttribute('aria-pressed',String(active));});
    document.querySelector('#canvas-hint span').textContent=active?'格式刷：点击目标图形 · Esc 取消':getDoc().kind==='mind'?'Tab 子主题 · Enter 同级 · 方向键切换 · 双击改字':'悬停圆点连接邻近图形 · 双击直接改字';
  }
  function zOrder(mode) {
    if(canvas.readOnly)return;
    canvas.suspendInteractions();const doc=getDoc(),ids=descendants(doc,canvas.getSelection().nodes);
    if(reorderSelection(doc,ids,mode)){canvas.render();commit();}
  }
  function contextMenu({clientX,clientY}) {
    const s=canvas.getSelection(), count=s.nodes.length+s.edges.length,locked=canvas.readOnly,state=getStructureState();
    const mod=/Mac|iPhone|iPad/.test(globalThis.navigator?.platform||'')?'⌘':'Ctrl+';
    const mind=getDoc().kind==='mind', branch=branchIndex(getDoc()), topic=s.nodes.length===1&&!s.edges.length;
    const topicItems=mind?`${item('添加子主题','child','Tab',locked||!topic)}${item('添加同级主题','sibling','Enter',locked||!topic)}${item(canvas.getCollapsed().includes(s.nodes[0])?'展开分支':'折叠分支','fold-branch',mod+'/',!topic||!branch.valid||!branch.descendants.get(s.nodes[0]))}`:'';
    const el=showMenu(`<div class="menu-title">${count?`已选择 ${count} 项`:'画布操作'}</div>${item('编辑文字','edit',mind?'F2':'Enter',locked||count!==1)}${topicItems}${item('剪切','cut',mod+'X',locked||!s.nodes.length)}${item('复制','copy',mod+'C',!s.nodes.length)}${item('粘贴','paste',mod+'V',locked)}${item('复制一份','duplicate',mod+'D',locked||!s.nodes.length)}${mind?'':item('向右添加下一步','continue-right','Alt+→',locked||s.nodes.length!==1)}<div class="menu-separator"></div>${item('组合','group',mod+'G',locked||!state.group)}${item('取消组合','ungroup',mod+'Shift+G',locked||!state.ungroup)}${item(state.unlock&&!state.lock?'解锁位置':'锁定位置',state.unlock&&!state.lock?'unlock':'lock',mod+'Shift+L',locked||!(state.lock||state.unlock))}${s.nodes.length>1?item('对齐与排列…','arrange','',locked):''}<div class="menu-separator"></div>${item('上移一层','forward',mod+']',locked||!s.nodes.length)}${item('下移一层','backward',mod+'[',locked||!s.nodes.length)}${item('置于顶层','front','',locked||!s.nodes.length)}${item('置于底层','back','',locked||!s.nodes.length)}${item('格式刷','paint',mod+'Shift+C',locked||!s.nodes.length)}<div class="menu-separator"></div>${item(mind&&s.nodes.length?'删除分支':'删除','delete','Delete',locked||!count)}${item('适应画布','fit','F')}`,clientX,clientY);
    el.addEventListener('click',async event=>{const button=event.target.closest('[data-command]');if(!button||button.disabled)return;const command=button.dataset.command;closeMenus();
      try{
      if(command==='edit')edit({type:s.nodes.length?'node':'edge',id:s.nodes[0]||s.edges[0]});
      else if(command==='copy'){if(await copySelection())toast('已复制所选图形');}
      else if(command==='paste')await pasteSelection();else if(command==='paint')paintFormat();else if(['front','back','forward','backward'].includes(command))zOrder(command);else if(command==='arrange')arrangeMenu();else await actions[command]?.();
      }catch(error){toast(error.message||'操作未完成，请重试');}
    });
  }
  function createNext(nodeId,side,shape){
    if(canvas.readOnly)return false;
    finishEdit(true);canvas.suspendInteractions();
    const doc=getDoc(),sharedMind=doc.kind==='mind'&&getRoom();
    const target=sharedMind?clone(doc):doc;
    const node=appendConnectedNode(target,nodeId,side,shape,canvas.getConnectionDefaults?.());
    if(!node)return false;
    closeMenus();
    if(sharedMind){
      return applyRoomMindChange(target,clone(doc)).then(applied=>{
        if(!applied||canvas.readOnly)return false;
        const saved=getDoc().nodes.find(n=>n.id===node.id);
        if(!saved)return false;
        canvas.setSelection([node.id]);return editNext(saved);
      });
    }
    canvas.setSelection([node.id]);commit();
    return editNext(node);
  }
  function editNext(node){
    const {x,y,zoom}=canvas.getViewport(), rect=canvas.container.getBoundingClientRect();
    if(node.x*zoom+x<10||node.y*zoom+y<60||(node.x+node.w)*zoom+x>rect.width-10||(node.y+node.h)*zoom+y>rect.height-60)canvas.fit();
    edit({type:'node',id:node.id});return true;
  }
  function continueDrawing(side='right',{choose=false}={}){
    if(canvas.readOnly)return false;
    const selection=canvas.getSelection();if(selection.nodes.length!==1||selection.edges.length)return false;
    const node=getDoc().nodes.find(node=>node.id===selection.nodes[0]);if(!node)return false;
    try{
      if(choose){const view=canvas.getViewport(),rect=canvas.container.getBoundingClientRect();quickAdd({nodeId:node.id,side,clientX:rect.left+view.x+(node.x+node.w/2)*view.zoom,clientY:rect.top+view.y+(node.y+node.h/2)*view.zoom});return true;}
      return createNext(node.id,side);
    }catch(error){toast(error.message);return false;}
  }
  function quickAdd({nodeId,side,clientX,clientY}) {
    if(canvas.readOnly)return;
    const documentId=getDoc().id,source=getDoc().nodes.find(n=>n.id===nodeId);if(!source)return;
    const names={top:'上方',right:'右侧',bottom:'下方',left:'左侧'};
    const choices=[['rect','处理步骤'],['diamond','判断条件'],['round','开始 / 结束'],['ellipse','主题'],['document','文档'],['parallelogram','输入 / 输出'],['database','数据库'],['predefined','子流程']];
    const el=showMenu(`<div class="menu-title">向${names[side]}添加并连接</div><div class="quick-shape-grid">${choices.map(([shape,label])=>`<button type="button" role="menuitem" class="quick-shape" data-quick-shape="${shape}" aria-label="续接${label}"><svg viewBox="-8 -8 156 88" aria-hidden="true">${nodeMarkup(createNode(shape,0,0,{w:140,h:72,label:'',fill:'#f8f9ff',stroke:'#8894b9'}))}</svg><span>${label}</span></button>`).join('')}</div><p class="popover-note">自动留出间距，并连接到新图形。</p>`,clientX+10,clientY+10,'quick-add-menu');
    el.addEventListener('click',event=>{const button=event.target.closest('[data-quick-shape]');if(!button)return;
      if(getDoc().id!==documentId){closeMenus();return;}
      try{createNext(nodeId,side,button.dataset.quickShape);}catch(error){toast(error.message);}
    });
  }
  function edit({type,id}) {
    if(canvas.readOnly)return;
    finishEdit(true);closeMenus();canvas.suspendInteractions();
    const doc=getDoc(), item=(type==='node'?doc.nodes:doc.edges).find(n=>n.id===id);if(!item)return;
    const element=document.createElement('div');element.id='inline-editor';element.className='inline-editor';
    element.innerHTML=`<textarea aria-label="编辑文字" maxlength="${type==='node'?2000:200}" spellcheck="false"></textarea><div class="inline-editor-hint"><span>${doc.kind==='mind'&&type==='node'?'Enter 保存 · Tab 子主题 · Shift + Enter 换行':'Enter 保存 · Shift + Enter 换行'}</span><button type="button" aria-label="保存文字" title="保存文字">${icon('check')}</button><button type="button" aria-label="取消编辑" title="取消编辑">${icon('close')}</button></div>`;
    canvas.container.append(element);const input=element.querySelector('textarea');input.value=item.label;
    editor={element,input,docId:doc.id,type,id,original:item.label};canvas.setEditingLabel?.({type,id});positionEditor();
    element.addEventListener('pointerdown',event=>{event.stopPropagation();if(event.target.closest('button'))event.preventDefault();});
    element.addEventListener('wheel',event=>event.stopPropagation());
    element.querySelector('[aria-label="保存文字"]').onclick=()=>finishEdit(true);
    element.querySelector('[aria-label="取消编辑"]').onclick=()=>finishEdit(false);
    input.addEventListener('keydown',event=>{event.stopPropagation();if(event.isComposing)return;if(event.key==='Escape'){event.preventDefault();finishEdit(false);}else if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();finishEdit(true);}else if(event.key==='Tab'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&doc.kind==='mind'&&type==='node'&&!canvas.readOnly&&getDoc().id===doc.id){event.preventDefault();finishEdit(true);actions.child?.();}});
    input.addEventListener('input',()=>{positionEditor();updateEditing();});
    input.addEventListener('blur',()=>{if(editor?.input===input)finishEdit(true,false);});
    input.focus({preventScroll:true});input.select();
  }
  function positionEditor() {
    if(!editor)return;const doc=getDoc();if(doc.id!==editor.docId){finishEdit(false);return;}
    const item=(editor.type==='node'?doc.nodes:doc.edges).find(n=>n.id===editor.id);if(!item){finishEdit(false);return;}
    const v=canvas.getViewport(), bounds=canvas.container.getBoundingClientRect();
    const node=editor.type==='node', layout=node?nodeTextLayout(item):{x:edgeGeometry(item,doc.nodes).labelX,y:edgeGeometry(item,doc.nodes).labelY,width:200,height:36,rotation:0};
    const x=v.x+((node?item.x:0)+layout.x)*v.zoom, y=v.y+((node?item.y:0)+layout.y)*v.zoom;
    const width=layout.width*v.zoom, height=layout.height*v.zoom, fontSize=(item.fontSize||(node?15:12))*v.zoom;
    editor.element.classList.toggle('is-edge',!node);
    editor.element.style.cssText=`left:${x}px;top:${y}px;width:${width}px;height:${height}px;transform:translate(-50%,-50%);color:${node?item.textColor:'#596477'};font-weight:${item.bold?600:400};`;
    editor.input.style.cssText=`height:${height}px;font-size:${fontSize}px;transform:rotate(${layout.rotation}deg);padding:0;`;
    // Measure native wrapping before vertically centering the draft; overflowing
    // text can still be scrolled without resizing or covering the original shape.
    editor.input.style.height='0px';
    const textHeight=Math.max(fontSize*1.45,editor.input.scrollHeight);
    editor.input.style.height=`${height}px`;
    editor.input.style.paddingTop=`${Math.max(0,(height-textHeight)/2)}px`;
    const hint=editor.element.querySelector('.inline-editor-hint');
    const bottom=node?v.y+(item.y+item.h)*v.zoom:y+height/2;
    const hintWidth=hint.offsetWidth, hintHeight=hint.offsetHeight;
    const hintX=Math.max(hintWidth/2+8,Math.min(x,bounds.width-hintWidth/2-8));
    const hintY=bottom+hintHeight+14<bounds.height?bottom+7:Math.max(8,(node?v.y+item.y*v.zoom:y-height/2)-hintHeight-7);
    hint.style.left=`${hintX-x+width/2}px`;hint.style.top=`${hintY-y+height/2}px`;
  }

  function finishEdit(save=true,focus=true) {
    if(!editor)return;const current=editor;editor=null;const value=current.input.value;current.element.remove();canvas.setEditingLabel?.(null);
    const doc=getDoc(),item=doc.id===current.docId?(current.type==='node'?doc.nodes:doc.edges).find(n=>n.id===current.id):null;
    if(save&&!canvas.readOnly&&item&&value!==current.original){
      item.label=value;canvas.render();commit({inspector:false});
      const selection=canvas.getSelection();
      const field=current.type==='node'&&selection.nodes.length===1&&selection.nodes[0]===current.id?document.querySelector('#node-label'):current.type==='edge'&&selection.edges.length===1&&selection.edges[0]===current.id?document.querySelector('[data-edge-prop=label]'):null;
      if(field){const latest=getDoc(),updated=(current.type==='node'?latest.nodes:latest.edges).find(item=>item.id===current.id);if(updated)field.value=updated.label;}
    }
    updateEditing();
    if(focus)canvas.svg.focus({preventScroll:true});
  }
  function suspend() {finishEdit(true,false);closeMenus();canvas.suspendInteractions();}
  document.addEventListener('pointerdown',event=>{
    if(editor&&!editor.element.contains(event.target))finishEdit(true,false);
    if(menu&&!menu.contains(event.target)&&!event.target.closest('[data-action="arrange"],[data-action="preferences"]'))closeMenus();
  },true);
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'){if(menu){event.preventDefault();event.stopImmediatePropagation();closeMenus({focus:true});return;}canvas.setFormatPainter(null);updatePainter();}
    if(event.target.isContentEditable||event.target.closest('input,textarea,select,[contenteditable="true"],.floating-menu')||document.querySelector('#modal').open)return;
    if((event.metaKey||event.ctrlKey)&&event.shiftKey&&event.key.toLowerCase()==='c'){event.preventDefault();event.stopImmediatePropagation();paintFormat();}
  },true);
  window.addEventListener('resize',()=>{closeMenus();positionEditor();});
  actions['format-painter']=paintFormat;actions.arrange=arrangeMenu;actions.preferences=preferencesMenu;
  actions['layer-front']=()=>zOrder('front');actions['layer-back']=()=>zOrder('back');actions['layer-forward']=()=>zOrder('forward');actions['layer-backward']=()=>zOrder('backward');
  actions['continue-right']=()=>continueDrawing('right');
  document.querySelector('#canvas-hint span').textContent='悬停圆点连接邻近图形 · 双击直接改字';
  return {hasPendingText,getDraft(){const draft=JSON.parse(JSON.stringify(getDoc()));if(editor&&editor.docId===draft.id){const item=(editor.type==='node'?draft.nodes:draft.edges).find(item=>item.id===editor.id);if(item)item.label=editor.input.value;}return draft;},edit,finishEdit,positionEditor,contextMenu,quickAdd,continueDrawing,suspend,arrange,updatePainter,closeMenus};
}
