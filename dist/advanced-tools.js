import { clone, diagramToSvg, validateDiagram, edgeGeometry } from './model.js';
import { structureOperation, structureState as getStructureState } from './graph-structure.js';
import { importDrawio, importMarkdown } from './diagram-interop.js';
import { extractDiagramPng } from './editable-image.js';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const preview=doc=>diagramToSvg(doc).replace(/<\?xml[^>]*>/,'').replace(/width="[^"]*"/,'width="100%"').replace(/height="[^"]*"/,'height="100%"');
export function installAdvancedTools({canvas,getDocument,getScope,canEdit,prepare,apply,importDocuments,showModal,closeModal,modalHeader,icon,toast}){
  let generation=0,worker=null,structureBusy=false;
  const toolbar=document.querySelector('.edit-toolbar');
  for(const [id,label,symbol]of[['advanced-layout','自动排版','layout'],['advanced-group','组合所选图形','shapes']]){const button=document.createElement('button');button.type='button';button.className='icon-button';button.id=id;button.setAttribute('aria-label',label);button.title=label;button.innerHTML=icon(symbol);button.onclick=()=>{if(canEdit())(id==='advanced-layout'?showLayout():runStructure(structureState().group?'group':'ungroup')).catch(e=>toast(e.message));};toolbar.append(button);}
  function cancel(){generation++;worker?.terminate();worker=null;}
  function valid(ticket,scope,element){return ticket===generation&&scope===getScope()&&element?.isConnected&&document.querySelector('#modal').open;}
  function structureState(){const state=getStructureState(getDocument(),canvas.getSelection().nodes);if(!canEdit()||structureBusy)for(const key of Object.keys(state))state[key]=false;return state;}
  async function runStructure(operation){
    if(!structureState()[operation])return false;
    const scope=getScope();structureBusy=true;update();
    try{
      await prepare();if(scope!==getScope()||!canEdit())return false;
      const base=clone(getDocument()),selection=canvas.getSelection().nodes;
      if(!getStructureState(base,selection)[operation])return false;
      const result=structureOperation(base,selection,operation),message={group:'已组合',ungroup:'已取消组合',lock:'位置已锁定',unlock:'位置已解锁',detach:'已移出容器'}[operation];
      if(await apply(result.document,base,{message})){if(scope!==getScope()||!canEdit())return false;canvas.setSelection(result.selection);return true;}
      return false;
    }finally{structureBusy=false;update();inspector(true);}
  }
  async function showLayout(){await prepare();cancel();const ticket=generation,scope=getScope(),base=clone(getDocument()),selection=canvas.getSelection().nodes;
    showModal(modalHeader('自动排版','先预览，再应用。锁定图形保持位置；容器与分组整体移动。')+`<div class="modal-body"><div class="advanced-options"><label class="field">排版方向<select id="layout-direction"><option value="DOWN">从上到下</option><option value="RIGHT">从左到右</option></select></label><label class="field">排版范围<select id="layout-scope"><option value="all">整张图</option><option value="selection" ${selection.length<2?'disabled':''}>选中部分（${selection.length} 个）</option></select></label><button class="button" id="layout-preview-button">生成预览</button></div><p id="layout-status" role="status">点击生成预览查看效果</p><div id="layout-preview" class="advanced-preview"></div></div><div class="modal-footer"><button class="button" data-action="close-modal">取消</button><button class="button primary" id="layout-apply" disabled>应用排版</button></div>`);
    const panel=document.querySelector('#layout-preview'),applyButton=document.querySelector('#layout-apply'),generate=document.querySelector('#layout-preview-button'),status=document.querySelector('#layout-status');let result=null;
    for(const id of ['layout-direction','layout-scope'])document.getElementById(id).onchange=()=>{result=null;applyButton.disabled=true;};
    generate.onclick=()=>{if(!valid(ticket,scope,panel))return;worker?.terminate();worker=new Worker(new URL('./layout-worker.js',import.meta.url),{type:'module'});generate.disabled=true;applyButton.disabled=true;status.textContent='正在计算布局…';for(const id of ['layout-direction','layout-scope'])document.getElementById(id).disabled=true;const task=worker,timeout=setTimeout(()=>finish({error:'排版超时，请缩小选中范围后重试'}),20000);
      function finish(data){clearTimeout(timeout);task.terminate();if(worker===task)worker=null;if(!valid(ticket,scope,panel))return;generate.disabled=false;for(const id of ['layout-direction','layout-scope'])document.getElementById(id).disabled=false;if(data.error){status.textContent=data.error;return;}result=validateDiagram(data.document);panel.innerHTML=preview(result);status.textContent='预览已就绪。应用后可一次撤销。';applyButton.disabled=false;}
      task.onmessage=e=>finish(e.data);task.onerror=()=>finish({error:'排版模块未能加载，请刷新页面重试'});task.postMessage({document:base,options:{direction:document.getElementById('layout-direction').value,selection:document.getElementById('layout-scope').value==='selection'?selection:[]}});
    };
    applyButton.onclick=async()=>{if(!result||!valid(ticket,scope,panel))return;applyButton.disabled=true;try{if(await apply(result,base,{message:'排版已应用，可一次撤销',fit:true}))closeModal();}catch(error){toast(error.message);}finally{applyButton.disabled=false;}};
  }
  async function importFile(file){const scope=getScope();await prepare();if(scope!==getScope())return;cancel();const ticket=generation;let result;const name=file.name.replace(/\.[^.]+$/,'');
    if(file.size>16*1048576)throw new Error('外部文件超过 16 MiB，请拆分后导入');
    const editablePng=/\.png$/i.test(file.name);
    if(editablePng)result={documents:[extractDiagramPng(new Uint8Array(await file.arrayBuffer()))],warnings:[]};
    else {const text=await file.text();result=/\.(md|txt)$/i.test(file.name)?importMarkdown(text,name):importDrawio(text,{name});}
    if(scope!==getScope()||ticket!==generation)return;
    showModal(modalHeader('预览导入结果','导入为新文件，现有文件保留。原始文件不会被修改。')+`<div class="modal-body"><p>${result.documents.length} 份文件 · ${result.documents.reduce((n,d)=>n+d.nodes.length,0)} 个图形</p>${result.warnings.length?`<div class="import-warnings" role="status"><strong>请检查转换差异</strong><ul>${result.warnings.map(w=>`<li>${esc(w)}</li>`).join('')}</ul></div>`:''}<label class="field">预览页面<select id="import-page">${result.documents.map((d,i)=>`<option value="${i}">${esc(d.name)}</option>`).join('')}</select></label><div class="advanced-preview" id="import-preview">${preview(result.documents[0])}</div></div><div class="modal-footer"><button class="button" data-action="close-modal">取消</button><button class="button primary" id="import-accept">导入为新文件</button></div>`);
    const panel=document.querySelector('#import-preview');document.querySelector('#import-page').onchange=e=>panel.innerHTML=preview(result.documents[Number(e.target.value)]);
    document.querySelector('#import-accept').onclick=async e=>{if(!valid(ticket,scope,panel))return;e.target.disabled=true;try{await importDocuments(result.documents,{preserveElementIds:editablePng});if(panel.isConnected&&document.querySelector('#modal').open)closeModal();toast('已导入为可编辑文件');}catch(error){toast(error.message);if(e.target.isConnected)e.target.disabled=false;}};
  }
  function inspector(refresh=false){const root=document.querySelector('#inspector-content'),existing=root?.querySelector('[data-advanced-inspector]');if(!root||existing&&!refresh)return;existing?.remove();const doc=getDocument(),selection=canvas.getSelection(),edge=doc.edges.find(e=>selection.edges.includes(e.id));const node=doc.nodes.find(n=>selection.nodes.includes(n.id));if(!edge&&!node)return;const state=structureState(),section=document.createElement('div');section.className='inspector-section';section.dataset.advancedInspector='true';section.innerHTML=edge?`<div class="section-title">连线调整</div><p class="panel-note">拖动两端圆点改接图形；拖动菱形点新增折点，圆点调整已有折点。拖动文字调整位置。</p><label class="field"><span>自动绕开图形</span><input type="checkbox" data-edge-advanced="autoRoute" ${edge.autoRoute?'checked':''}></label><label class="field"><span>交叉处显示跨线桥</span><input type="checkbox" data-edge-advanced="lineJump" ${edge.lineJump?'checked':''}></label>${edgeGeometry(edge,doc.nodes).routingFailed?'<p class="panel-note" role="status">当前空间不足以自动避让，请移动图形或手动调整折点。</p>':''}<button class="button full" data-edge-reset="points">清除手动折点</button><button class="button full" data-edge-reset="label">文字恢复居中</button>`:`<div class="section-title">组合与位置</div>${node.groupId||node.isGroup?'<p class="panel-note">已组合 · Alt + 点击可单独选择成员</p>':''}${node.parentId?`<p class="panel-note">所属容器：${esc(doc.nodes.find(n=>n.id===node.parentId)?.label||'容器')}</p>`:''}${[['group','组合所选图形'],['ungroup','取消组合'],['lock','锁定位置'],['unlock','解锁位置'],['detach','移出容器']].filter(([action])=>state[action]).map(([action,label])=>`<button class="button full" data-structure="${action}">${label}</button>`).join('')}<p class="panel-note">锁定位置后仍可编辑文字。</p>`;root.append(section);
    section.querySelectorAll('[data-structure]').forEach(button=>button.onclick=()=>runStructure(button.dataset.structure).catch(e=>toast(e.message)));
    const change=async(event)=>{if(!canEdit())return;const base=clone(getDocument()),next=clone(base),ids=new Set(canvas.getSelection().edges);for(const e of next.edges.filter(e=>ids.has(e.id))){if(event.target.dataset.edgeAdvanced){e[event.target.dataset.edgeAdvanced]=event.target.checked;if(event.target.dataset.edgeAdvanced==='autoRoute'&&event.target.checked){delete e.waypoints;e.route='orthogonal';}}else if(event.target.dataset.edgeReset==='points')delete e.waypoints;else{delete e.labelOffsetX;delete e.labelOffsetY;}}try{await apply(next,base);}catch(error){toast(error.message);}};
    section.querySelectorAll('[data-edge-advanced]').forEach(el=>el.onchange=change);section.querySelectorAll('[data-edge-reset]').forEach(el=>el.onclick=change);section.querySelectorAll('button,input').forEach(el=>el.disabled=!canEdit());
  }
  document.querySelector('#modal').addEventListener('close',cancel);
  function update(){document.getElementById('advanced-layout').disabled=!canEdit();const state=structureState(),button=document.getElementById('advanced-group'),label=state.ungroup&&!state.group?'取消组合':'组合所选图形';button.disabled=!state.group&&!state.ungroup;button.title=label;button.setAttribute('aria-label',label);}
  return {update,inspector,importFile,structureState,runStructure,reset:cancel};
}
