import { installAdvancedTools } from './advanced-tools.js';
import { descendants, movableSelection, translatedEdges } from './graph-structure.js';
import { exportDrawio, exportMarkdown } from './diagram-interop.js';
import { embedDiagramPng } from './editable-image.js';
import { createDiagram, createNode, createEdge, clone, uid, nodeMarkup, diagramToSvg, serializeDiagram, validateDiagram, SHAPES, isContainerShape } from './model.js';
import { DiagramCanvas } from './canvas.js';
import { installEnhancements } from './enhancements.js';
import { installTemplatePicker } from './template-picker.js';
import { installAiPanel, storeAiSignInDraft, consumeAiSignInDraft } from './ai-panel.js';
import { installShapeLibrary, setShapeDragImage, shapeOptions, edgeInspector, edgePreset, connectionPreview, EDGE_ROUTES, EDGE_STYLES, EDGE_ARROWS } from './elements-ui.js';
import { instantiateTemplate, createTemplateStore } from './template-store.js';
import { createCloudWorkspace } from './cloud-workspace.js';
import { createPersistentDraftStore } from './cloud-draft-store.js';
import { installWorkspaceLibraryUI } from './workspace-library-ui.js';
import { installCollabLibraryUI } from './collab-library-ui.js';
import { installOutlineUI } from './outline-ui.js';
import { buildOutlineIndex, outlineSelection, layoutOutline, reflowMindTree, applyOutlineOperation } from './outline-model.js';
import { installDiagramNavigation } from './diagram-navigation.js';
import { navigateMindTopic } from './diagram-navigation-model.js';
import { validateWorkspace } from './workspace-schema.js';
import { installAccountUI } from './account-ui.js';
import { installModelSettingsUI } from './model-settings-ui.js';
import { createCollabClient } from './collab-client.js';
import { installCollabUI } from './collab-ui.js';
import { planBackupRestore, createRestoreLog } from './backup-selection.js';
import { mountBackupSelection, mountRestoreResults, mountConflictReview } from './restore-ui.js';
import { singleChangedDocument } from './conflict-copy.js';
import { installDashboardUI } from './dashboard-ui.js';
import { createLibraryClient } from './library-client.js';
import { createGraphClipboard, createGraphFragment, insertGraphFragment } from './graph-clipboard.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const paths = {
 brush:'M4 3h12v7H4z M8 10v4h10v7 M16 6h4v8h-2', align:'M4 3v18 M8 6h12v4H8z M8 14h8v4H8z', folder:'M3 6h6l2 2h10v12H3z M3 6V4h6l2 2', grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z', help:'M9.5 9a2.5 2.5 0 1 1 4 2c-1.5 1-1.5 1-1.5 3 M12 17h.01', plus:'M12 5v14 M5 12h14', minus:'M5 12h14', close:'m6 6 12 12 M6 18 18 6', check:'m5 12 4 4L19 6', chevron:'m8 10 4 4 4-4', upload:'M12 16V3 m-4 4 4-4 4 4 M4 15v6h16v-6', download:'M12 3v13 m-4-4 4 4 4-4 M4 17v4h16v-4', flow:'M8 3h8v5H8z M8 16h8v5H8z M12 8v8', cursor:'m5 3 15 10-7 1-3 7z', hand:'M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v7c0 5-3 7-7 7-3 0-5-3-8-7-2-3 0-5 3-2z', connect:'M4 4h5v5H4z M15 15h5v5h-5z M9 6h8v9', undo:'M9 5 3 10l6 5 M4 10h10a6 6 0 0 1 0 12', redo:'m15 5 6 5-6 5 M20 10H10a6 6 0 0 0 0 12', copy:'M8 8h12v13H8z M16 8V3H3v13h5', trash:'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7', fit:'M3 9V3h6 M15 3h6v6 M21 15v6h-6 M9 21H3v-6', text:'M4 5h16 M12 5v15 M8 20h8 M4 5v3 M20 5v3', note:'M4 3h16v13l-5 5H4z M15 21v-5h5', branch:'M5 3v18 M5 8h14 M5 16h14 M16 5l3 3-3 3 M16 13l3 3-3 3', layout:'M2 9h6v6H2z M16 2h6v6h-6z M16 16h6v6h-6z M8 12h4V5h4 M12 12v7h4', spark:'m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3z', shield:'m12 2 8 4v6c0 5-8 10-8 10S4 17 4 12V6z m-4 10 3 3 5-6', shapes:'M3 3h7v7H3z M16 3l5 7H11z M7 15a4 4 0 1 0 0 8 4 4 0 0 0 0-8', sliders:'M4 7h16 M4 17h16 M9 4v6 M15 14v6', arrow:'M5 12h14 m-5-5 5 5-5 5', bold:'M7 4h6a4 4 0 0 1 0 8H7z M7 12h7a4 4 0 0 1 0 8H7z', file:'M5 2h9l5 5v15H5z M14 2v6h5', clock:'M12 7v5l4 2', image:'M3 3h18v18H3z m0 14 6-6 4 4 3-3 5 5', code:'m8 6-6 6 6 6 m8-12 6 6-6 6 M14 3l-4 18'
};
function icon(name) { return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${name==='help'||name==='clock'?'<circle cx="12" cy="12" r="9"/>':''}<path d="${paths[name]||paths.file}"/></svg>`; }
function hydrateIcons(root=document) { root.querySelectorAll('[data-icon]').forEach(el => {el.innerHTML=icon(el.dataset.icon);}); }
hydrateIcons();
const KEY = 'flowline.workspace.v1';
const TEMPLATE_KEY = 'flowline.templates.v1';
let dashboardUI, dashboardLibrary, homeVisible = true, dashboardEpoch = 0, dashboardNavigation = false, routing = false, pendingRoute = false;
let dashboardData = { rooms: [], collections: [], placements: [], loading: false, error: '', notice: '' };
let acceptedRoute = location.pathname + location.search + location.hash, dashboardReady = false, newCollectionTarget = null;
let activeRoom = null, roomOpening = null, roomBaseline = null, privateDocId = null, collab, collabUI, roomRecovery = null, lostRoomRecovery = null, expiredAccountRecovery = null, receivingRoom = false;
let cloudLocalError=null;
let account = null, workspaceMode = 'local', cloudTemplates = [], accountUI, workspaceLocked = true, identityTask = null, identityOptions = null;
const restoreLog = createRestoreLog();
const cloud = createCloudWorkspace({
  draftStore:createPersistentDraftStore(),
  onRemoteDocuments(editedId, updates) {
    if(workspaceMode!=='cloud'||workspaceLocked||activeRoom||cloudLocalError||doc.id!==editedId||homeVisible)return false;
    const byId=new Map(updates.map(item=>[item.id,item]));
    if(updates.some(item=>!documents.some(old=>old.id===item.id)))return false;
    documents=documents.map(item=>byId.get(item.id)||item);
    for(const id of byId.keys())histories.delete(id);
    return true;
  },
  onStatus(state, message, detail) {
    if(workspaceMode!=='cloud'||activeRoom)return;
    renderCloudSaveStatus(state,message,detail);accountUI?.update();
    if (state === 'saved' && !workspaceLocked && restoreLog.pending(dashboardScope())) {
      // A previously interrupted restore may just have been confirmed by retry.
      const scope = dashboardScope();
      queueMicrotask(() => {
        if (scope !== dashboardScope() || workspaceLocked || activeRoom || cloud.hasPending()) return;
        if (restoreLog.confirm(scope, {documents, templates:cloudTemplates}) && homeVisible) dashboardUI?.render();
      });
    }
  },
  onIdentityLost(error,recovery) {
    if(recovery?.hasPending&&recovery.subject===account?.subject)expiredAccountRecovery={subject:recovery.subject,workspace:clone(recovery.workspace),diagram:null,downloaded:false};
    setWorkspaceLock(true);queueMicrotask(()=>refreshAccount().catch(()=>{}));
  }
});
function setWorkspaceLock(locked, message='正在确认账号和读取空间…') {
  if(!locked&&workspaceMode==='cloud'&&!activeRoom&&cloud.getSaveState().conflict)return showCloudConflict();
  workspaceLocked=locked;document.title=locked?'Flowline 流线':`${doc.name} · Flowline 流线`;document.body.classList.toggle('workspace-locked',locked);$('#app').inert=locked;$('#modal').inert=locked;
  let overlay=$('#workspace-lock');if(!overlay){overlay=document.createElement('dialog');overlay.id='workspace-lock';overlay.setAttribute('aria-label','账号与作品加载状态');overlay.addEventListener('cancel',event=>event.preventDefault());document.body.append(overlay);}
  overlay.replaceChildren();overlay.hidden=!locked;
  const text=document.createElement('p');text.textContent=message;overlay.append(text);
  if(locked&&!overlay.open)overlay.showModal();else if(!locked&&overlay.open)overlay.close();
  if(!locked)applyRoomReadOnly();
}
setWorkspaceLock(true);

const inputColor = value => value.length===4 ? '#' + [...value.slice(1)].map(c=>c+c).join('') : value.slice(0,7);
const coord = value => Math.min(100000, Math.max(-100000, value));
// Browser files are legacy import sources, never the initial account workspace.
let documents = [], currentId = null, storageBlocked = false, clipboard = null, toastTimer, loadNotice = '';
// The hidden canvas has an ephemeral document; visiting home never creates a file.
let doc = documents.find(d=>d.id===currentId) || createDiagram('blank');
let enhancedUI, templateUI, aiUI, modelSettingsUI, workspaceLibraryUI, outlineUI, navigationUI, collabLibraryUI;
let advancedUI, branchPending=false;
const graphClipboard=createGraphClipboard({getSubject:()=>account?.authenticated&&account.allowed?account.subject:null});
const histories = new Map();
function history() { if(!histories.has(doc.id)) histories.set(doc.id,{undo:[],redo:[],snapshot:JSON.stringify(doc)});return histories.get(doc.id); }
function toast(message) {
  clearTimeout(toastTimer);$('#modal-notice')?.remove();$('#toast').classList.remove('visible');
  if($('#modal').open){
    const notice=document.createElement('p');notice.id='modal-notice';notice.className='modal-notice';
    notice.setAttribute('role','status');notice.textContent=message;
    $('#modal-content .modal-header')?.after(notice);
    toastTimer=setTimeout(()=>notice.remove(),5000);
  }else{
    $('#toast').textContent=message;$('#toast').classList.add('visible');
    toastTimer=setTimeout(()=>$('#toast').classList.remove('visible'),5000);
  }
}
function persist() {return persistDocument(null);}
function persistDocument(changed) {
  if(activeRoom)return commitRoom();
  if(workspaceMode==='cloud'){
    try {
      if(changed&&cloud.enqueueDocument&&!cloudLocalError)cloud.enqueueDocument(changed);
      else cloud.enqueue(workspaceSnapshot());
      cloudLocalError=null;renderCloudSaveStatus();return true;
    }
    catch(error){cloudLocalError=error;renderCloudSaveStatus();toast(error.message||'保存失败，请下载备份');accountUI?.update();return false;}
  }
  if(storageBlocked){$('#save-status').textContent='保存不可用，请导出备份';$('#save-status').classList.add('save-error');return false;}
  try {documents.forEach(validateDiagram);localStorage.setItem(KEY,JSON.stringify({version:1,currentId:documents.some(d=>d.id===doc.id)?doc.id:null,documents}));$('#save-status').innerHTML=icon('check')+'已保存到此浏览器';$('#save-status').classList.remove('save-error');return true;}
  catch(error) {$('#save-status').textContent='自动保存失败，请导出备份';$('#save-status').classList.add('save-error');toast(error.name==='QuotaExceededError'?'存储空间不足，请先导出 JSON 备份。':`无法保存：${error.message}`);return false;}
}
function commit({inspector=true}={}) {
  if(homeVisible&&!activeRoom)return;
  if(activeRoom){const saved=commitRoom();if(inspector&&!document.activeElement?.closest?.('#inspector-content'))renderInspector();return saved;}
  const h=history(); if(JSON.stringify(doc)===h.snapshot)return;
  h.undo.push(h.snapshot); if(h.undo.length>80)h.undo.shift();h.redo=[];
  doc.updatedAt=new Date().toISOString();h.snapshot=JSON.stringify(doc);persistDocument(doc);updateChrome();if(inspector)renderInspector();
}
function saveWorkspace() {if(typeof outlineUI!=='undefined'&&outlineUI?.hasPending()){const subject=account?.subject,documentId=doc.id;return outlineUI.flush().then(ok=>ok&&subject===account?.subject&&documentId===doc.id?saveWorkspace():false).catch(error=>{toast(error.message);return false;});}
  // Roll back pointer previews before an editor can commit a history snapshot.
  canvas.cancelAction();enhancedUI?.suspend();
  const field=document.activeElement;
  if(field?.matches('#document-name, #inspector-content input, #inspector-content textarea, #inspector-content select'))field.blur();
  commit();
  if(activeRoom){
    if(roomRecovery){toast('有未提交草稿，请先导出或保存私人副本');return false;}
    collab.flush().then(()=>toast('协作内容已同步')).catch(error=>toast(error.message));
    return !roomRecovery;
  }
  if(workspaceMode==='cloud'){
    // commit already queued content edits. Merely visiting a different document
    // and pressing Save must not advance a shared workspace revision.
    if(cloudLocalError&&!persist())return false;
    cloud.retry().then(()=>toast('已保存到私有云空间')).catch(error=>toast(error.message));
    return true;
  }
  const saved=persist();
  if(saved)toast('已保存到此浏览器');
  return saved;
}
async function restore(direction) {enhancedUI?.suspend();canvas.cancelAction();if(activeRoom){if(!canEdit())return;try{await collab[direction]();updateChrome();}catch(error){toast(error.message);}return;}const h=history(), stack=h[direction];if(!stack.length)return;(direction==='undo'?h.redo:h.undo).push(h.snapshot);doc=JSON.parse(stack.pop());documents[documents.findIndex(d=>d.id===doc.id)]=doc;h.snapshot=JSON.stringify(doc);canvas.setDocument(doc);persistDocument(doc);updateChrome();}
const canvas = new DiagramCanvas($('#canvas'),{onChange:()=>commit(),onSelection:()=>{if(!receivingRoom)renderInspector();updateChrome();collab?.setPresence({selection:[...canvas.selectedNodes,...canvas.selectedEdges]});},onEdit:openEdit,onQuickAdd:event=>enhancedUI?.quickAdd(event),onContextMenu:event=>enhancedUI?.contextMenu(event),onFormatPainted:()=>enhancedUI?.updatePainter(),onViewport:v=>{$('#zoom-value').textContent=Math.round(v.zoom*100)+'%';enhancedUI?.positionEditor();},onStatus:toast,onToolChange:renderToolState});
history();canvas.setDocument(doc,{fit:true});updateChrome();
function updateChrome() {
  if(document.activeElement!==$('#document-name'))$('#document-name').value=doc.name;$('#document-type').textContent=doc.kind==='mind'?'思维导图':'流程图';$('#counts').textContent=`${doc.nodes.length} 个图形 · ${doc.edges.length} 条连线`;
  const s=canvas.getSelection(), count=s.nodes.length+s.edges.length;
  $('#selection-status').innerHTML=count?`已选择 ${s.nodes.length} 个图形、${s.edges.length} 条连线`:'按住空格拖动画布<span class="status-divider"></span>⌘ / Ctrl + 滚轮缩放';
  $('[data-action="undo"]').disabled=activeRoom?!collab?.canUndo():!history().undo.length;$('[data-action="redo"]').disabled=activeRoom?!collab?.canRedo():!history().redo.length;
  $('[data-action="delete"]').disabled=!count;$('[data-action="duplicate"]').disabled=!s.nodes.length;
  document.title=homeVisible?'作品工作台 · Flowline 流线':`${doc.name} · Flowline 流线`;const saveEntry=$('[data-action="save-status"]');if(saveEntry)saveEntry.hidden=workspaceMode!=='cloud'||!!activeRoom;applyRoomReadOnly();collabUI?.update();if(typeof advancedUI!=='undefined')advancedUI?.update();updateRecoveryEntry();navigationUI?.update();outlineUI?.update();
}
function switchDoc(id, fit=true) {if(typeof outlineUI!=='undefined'&&outlineUI?.hasPending()){const subject=account?.subject,documentId=doc.id;return outlineUI.flush().then(ok=>ok&&subject===account?.subject&&documentId===doc.id?switchDoc(id,fit):false).catch(error=>{toast(error.message);return false;});}if(activeRoom)return leaveRoom().then(()=>switchDoc(id,fit)).catch(error=>toast(error.message));enhancedUI?.suspend();commit();const target=documents.find(d=>d.id===id);if(!target)return false;doc=target;enterEditor();history();canvas.setDocument(doc,{fit});canvas.setSelection();setLibrary(doc.kind);if(workspaceMode==='local')persist();updateChrome();closeModal();}
function addDocument(template) {if(typeof outlineUI!=='undefined'&&outlineUI?.hasPending()){const subject=account?.subject,documentId=doc.id;return outlineUI.flush().then(ok=>ok&&subject===account?.subject&&documentId===doc.id?addDocument(template):false).catch(error=>{toast(error.message);return false;});}
  if(activeRoom)return leaveRoom().then(()=>addDocument(template)).catch(error=>{toast(error.message);return false;});
  if(documents.length>=200){toast('最多保存 200 份文件，请导出备份后删除不需要的文件。');return false;}
  const next=typeof template==='string'?createDiagram(template):instantiateTemplate(validateDiagram(template));
  const base=next.name;let suffix=2;while(documents.some(d=>d.name===next.name))next.name=base.slice(0,110)+' '+suffix++;
  canvas.cancelAction();enhancedUI?.suspend();commit();
  const previous=doc;documents.push(next);doc=next;
  if(!persist()){doc=previous;documents.pop();return false;}
  enterEditor();history();canvas.setDocument(doc,{fit:true});canvas.setSelection();setLibrary(doc.kind);updateChrome();closeModal();setTool('select');
  if(next.kind==='mind'&&next.nodes.length===1){canvas.setSelection([next.nodes[0].id]);$('#canvas').focus();openEdit({type:'node',id:next.nodes[0].id});}
  toast(`已创建${next.kind==='mind'?'思维导图':'流程图'}`);return true;
}
function applyAiDiagram(next, sourceSnapshot) {
  if(!canEdit())return false;
  canvas.cancelAction();enhancedUI?.suspend();
  if(!sourceSnapshot||doc.id!==sourceSnapshot.id||JSON.stringify(doc)!==JSON.stringify(sourceSnapshot)){toast('原图已发生变化，请重新生成或保存为新文件');return false;}
  const validated=validateDiagram(next);validated.id=doc.id;validated.name=doc.name;validated.updatedAt=doc.updatedAt;
  if(JSON.stringify(validated)===JSON.stringify(validateDiagram(doc))){toast('预览与当前图相同，没有需要应用的修改');return false;}
  if(activeRoom)return applyRoomAiDiagram(validated,sourceSnapshot);
  const previous=doc, index=documents.findIndex(item=>item.id===doc.id), h=history();
  validated.updatedAt=new Date().toISOString();doc=validated;documents[index]=doc;
  // Validate/queue the complete batch before consuming undo. Cloud status remains
  // pending until the server acknowledges; network failures keep this edit in memory.
  if(!persist()){doc=previous;documents[index]=previous;return false;}
  h.undo.push(h.snapshot);if(h.undo.length>80)h.undo.shift();h.redo=[];h.snapshot=JSON.stringify(doc);
  showAiResult(sourceSnapshot);canvas.setSelection();setLibrary(doc.kind);updateChrome();renderInspector();
  closeModal();toast('AI 修改已应用，点击撤销可一次恢复原图');return true;
}


function flushEditors() {
  canvas.cancelAction();enhancedUI?.suspend();
  const field=document.activeElement;
  if(field?.matches('#document-name, #inspector-content input, #inspector-content textarea, #inspector-content select'))field.blur();
  commit();
}
async function applyDocumentChange(next, sourceSnapshot, {message='修改已应用，可撤销',fit=false}={}) {
  if(!canEdit())return false;
  flushEditors();
  if(!sourceSnapshot||doc.id!==sourceSnapshot.id||JSON.stringify(doc)!==JSON.stringify(sourceSnapshot))throw new Error('文件已变化，请重新预览后应用');
  const validated=validateDiagram(next);validated.id=doc.id;
  if(JSON.stringify(validated)===JSON.stringify(doc)){toast('与当前内容相同，无需恢复');return false;}
  if(activeRoom){await collab.applySnapshot(sourceSnapshot,validated);roomRecovery=null;canvas.setDocument(doc,{fit});updateChrome();return true;}
  const previous=doc,index=documents.findIndex(item=>item.id===doc.id),h=history();
  validated.updatedAt=new Date().toISOString();
  validateWorkspace({...workspaceSnapshot(),documents:documents.map(item=>item.id===doc.id?validated:item)});
  doc=validated;documents[index]=doc;
  if(!persist()){doc=previous;documents[index]=previous;return false;}
  h.undo.push(h.snapshot);if(h.undo.length>80)h.undo.shift();h.redo=[];h.snapshot=JSON.stringify(doc);
  canvas.setDocument(doc,{fit});setLibrary(doc.kind);updateChrome();renderInspector();if(message)toast(message);return true;
}
async function restoreDeletedFile(value) {
  if(workspaceMode!=='cloud'||activeRoom||workspaceLocked)throw new Error('请先返回私人空间');
  const subject=account?.subject;flushEditors();await cloud.flush();
  if(subject!==account?.subject||workspaceMode!=='cloud'||activeRoom||workspaceLocked)throw new Error('空间已变化，请重新恢复');
  const restored=validateDiagram(value);
  if(documents.some(item=>item.id===restored.id))throw new Error('作品已恢复，请从工作台的“我的作品”打开');
  restored.updatedAt=new Date().toISOString();
  const candidate=validateWorkspace({...workspaceSnapshot(),documents:[...documents,restored],currentId:restored.id});
  cloud.enqueue(candidate);documents.push(restored);
  doc=restored;enterEditor();history();canvas.setDocument(doc,{fit:true});canvas.setSelection();setLibrary(doc.kind);updateChrome();closeModal();
  try{await cloud.flush();toast('文件已从回收站恢复，可继续编辑');}catch(error){toast('恢复尚未保存，当前内容已保留：'+error.message);throw error;}return true;
}

function showAiResult(before){
  if(doc.kind==='mind'){
    const collapsed=canvas.getCollapsed(),folded=new Set(collapsed),previous=new Set(before.nodes.map(n=>n.id));
    // Expanding a folded topic should reveal its new children, leaving other folds alone.
    for(const edge of doc.edges)if(!previous.has(edge.target))folded.delete(edge.source);
    if(folded.size!==collapsed.length)canvas.setCollapsed([...folded],{notify:true});
  }
  canvas.setDocument(doc,{fit:true});
}
async function applyRoomAiDiagram(next,sourceSnapshot){
  try{await collab.applySnapshot(sourceSnapshot,next);roomRecovery=null;showAiResult(sourceSnapshot);closeModal();toast('AI 修改已同步，可撤销自己的这次操作');return true;}
  catch(error){roomRecovery=collab.getPendingSnapshot?.()||null;toast(error.message);throw error;}
}

function renderToolState(tool=canvas.getTool()) {
  $$('[data-tool]').forEach(button=>{const active=button.dataset.tool===tool;button.classList.toggle('active',active);button.setAttribute('aria-pressed',String(active));});
  const connecting=tool==='connect';
  $('#canvas-hint').classList.toggle('is-connecting',connecting);
  $('#exit-connection').hidden=!connecting;
  $('#canvas-hint span').textContent=connecting?'依次点击两个图形，完成后自动退出':tool==='pan'?'拖动画布查看其他区域':doc.kind==='mind'?'Tab 子主题 · Enter 同级 · 方向键切换 · 双击改字':'悬停圆点连接邻近图形 · 双击直接改字';
  if(canvas.readOnly)$('#canvas-hint span').textContent=collab?.isSnapshotBusy?.()?'正在确认本次修改 · 同步完成后可继续编辑':collab?.isHistoryBusy()?'正在确认撤销或重做 · 同步完成后可继续编辑':'仅查看 · 可选择图形、平移和缩放 · 修改请保存私人副本';
}
function setTool(tool){if(!canEdit()&&tool==='connect')return;enhancedUI?.suspend();canvas.setFormatPainter?.(null);canvas.setTool(tool);enhancedUI?.updatePainter();}
function setLibrary(kind){$$('[data-library]').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.library===kind)));$('#flow-library').hidden=kind!=='flow';$('#mind-library').hidden=kind!=='mind';}
installShapeLibrary();
function addShape(shape) {if(!canEdit())return;
  if(!SHAPES.includes(shape))return;
  if(doc.nodes.length>=1000)return toast('单张画布最多 1000 个图形');
  const p=canvas.centerPoint(), n=createNode(shape);
  const snap=value=>canvas.preferences.grid?Math.round(value/10)*10:value;
  n.x=coord(snap(p.x-n.w/2));n.y=coord(snap(p.y-n.h/2));
  if(!isContainerShape(shape)){let offset=0;while(offset<200&&doc.nodes.some(item=>!isContainerShape(item.shape)&&Math.abs(item.x-n.x)<8&&Math.abs(item.y-n.y)<8)){n.x=coord(n.x+24);n.y=coord(n.y+24);offset+=24;}}
  doc.nodes.push(n);canvas.setSelection([n.id]);commit();setTool('select');
}
function applyEdgePreset(id){if(!canEdit())return;
  const style=edgePreset(id);if(!style)return;
  enhancedUI?.suspend();canvas.cancelAction();
  const ids=new Set(canvas.getSelection().edges);
  if(ids.size){doc.edges.filter(edge=>ids.has(edge.id)).forEach(edge=>Object.assign(edge,style));canvas.render();commit();toast('已应用连线样式，可撤销');}
  else{canvas.setConnectionDefaults(style);setTool('connect');const preview=document.querySelector(`[data-edge-preset="${id}"]`);toast(`已选择${preview?.textContent?.trim()||'连线样式'}，连完自动退出；Esc 可取消`);}
}
function reverseEdges(){if(!canEdit())return;
  enhancedUI?.suspend();canvas.cancelAction();const ids=new Set(canvas.getSelection().edges);
  doc.edges.filter(edge=>ids.has(edge.id)).forEach(edge=>{[edge.source,edge.target]=[edge.target,edge.source];[edge.sourceSide,edge.targetSide]=[edge.targetSide,edge.sourceSide];});canvas.render();commit();
}
function updateEdgeProperty(prop,value){if(!canEdit())return;
  const allowed={route:EDGE_ROUTES,style:EDGE_STYLES,startArrow:EDGE_ARROWS,endArrow:EDGE_ARROWS};
  if(prop==='lineWidth'){value=Number(value);if(!Number.isFinite(value)||value<1||value>8)return;}
  else if(allowed[prop]){if(!allowed[prop].some(([key])=>key===value))return;}
  else if(prop==='color'){if(!/^#[0-9a-f]{6}$/i.test(value))return;}
  else if(prop==='label')value=String(value).slice(0,200);
  else return;
  const ids=new Set(canvas.getSelection().edges),edges=doc.edges.filter(edge=>ids.has(edge.id));
  edges.forEach(edge=>edge[prop]=value);canvas.render();commit({inspector:false});
  const preview=document.querySelector('#edge-style-preview');if(preview&&edges.length)preview.innerHTML=connectionPreview(edges[0],doc.kind,'inspector-line');
}
function selectedNodes(){const s=new Set(canvas.getSelection().nodes);return doc.nodes.filter(n=>s.has(n.id));}
// A branch edit can move siblings outside the selection. Check the entire
// diagram revision before publishing those positions to a shared document.
async function applyRoomMindChange(next,base,{fit=false}={}){
  const room=activeRoom;
  if(!room||base.kind!=='mind')return false;
  try{
    const applied=await applyDocumentChange(next,base,{message:'',fit});
    return applied&&activeRoom===room&&doc.id===base.id&&canEdit();
  }catch(error){
    if(activeRoom===room)toast(['stale_snapshot','snapshot_conflict'].includes(error.code)
      ?'同伴已更新思维导图，本次修改未应用，请确认后重试':error.message);
    return false;
  }
}
function removeSelected(selectionOverride){
  if(!canEdit())return false;
  enhancedUI?.suspend();canvas.cancelAction();
  const selection=selectionOverride||canvas.getSelection();let ids=descendants(doc,selection.nodes),focusId=null;
  const affectedTrees=new Set();
  if(doc.kind==='mind'&&ids.size){
    const index=buildOutlineIndex(doc);
    if(!index.valid){toast('主题存在循环或多个上级，暂不能删除整支。请先选择多余连线删除，再重试。');return false;}
    ids=outlineSelection(index,ids);
    for(const id of ids){
      const parentId=index.parents.get(id);
      if(!parentId||ids.has(parentId))continue;
      let root=parentId;while(index.parents.has(root))root=index.parents.get(root);
      affectedTrees.add(root);
    }
    const first=selection.nodes.find(id=>index.byId.has(id));
    let parent=index.parents.get(first);
    while(parent&&ids.has(parent))parent=index.parents.get(parent);
    const siblings=index.parents.has(first)?index.children.get(index.parents.get(first)):index.roots;
    const position=siblings.indexOf(first);
    focusId=parent||[...siblings.slice(position+1),...siblings.slice(0,position).reverse()].find(id=>!ids.has(id))||index.rows.find(row=>!ids.has(row.id))?.id||null;
  }
  let next;
  try{next=validateDiagram({...doc,nodes:doc.nodes.filter(node=>!ids.has(node.id)),edges:doc.edges.filter(edge=>!ids.has(edge.source)&&!ids.has(edge.target)&&!selection.edges.includes(edge.id))});}
  catch(error){toast(error.message);return false;}
  for(const root of affectedTrees)reflowMindTree(next,root);
  if(JSON.stringify(next)===JSON.stringify(doc))return false;
  if(activeRoom&&doc.kind==='mind'&&ids.size){
    return applyRoomMindChange(next,clone(doc)).then(applied=>{
      if(applied)canvas.setSelection(focusId?[focusId]:[]);
      return applied;
    });
  }
  if(activeRoom){doc=next;if(!commitRoom())return false;}
  else{
    const previous=doc,index=documents.findIndex(item=>item.id===doc.id),h=history();
    next.updatedAt=new Date().toISOString();doc=next;documents[index]=next;
    if(!persist()){doc=previous;documents[index]=previous;return false;}
    h.undo.push(h.snapshot);if(h.undo.length>80)h.undo.shift();h.redo=[];h.snapshot=JSON.stringify(doc);
  }
  canvas.setDocument(doc);canvas.setSelection(focusId?[focusId]:[]);updateChrome();renderInspector();return true;
}
function clipboardScope(){return `${account?.subject||''}:${workspaceMode}:${activeRoom?.id||''}:${doc.id}`;}
function acceptsGraphClipboard(event){return !homeVisible&&!workspaceLocked&&!$('#modal').open&&!event?.target?.isContentEditable&&!event?.target?.closest?.('input,textarea,select,[contenteditable="true"]');}
function copySelection({dataTransfer}={}){
  if(homeVisible||workspaceLocked)return false;
  enhancedUI?.suspend();canvas.cancelAction();
  try{
    const fragment=createGraphFragment(doc,canvas.getSelection());if(!fragment)return false;
    const result=graphClipboard.write(fragment,{dataTransfer});clipboard=null;return result;
  }catch(error){toast(error.message);return false;}
}
function insertClipboardFragment(fragment){
  if(!canEdit())return false;
  const source=JSON.stringify(fragment),scope=clipboardScope();
  const count=clipboard?.source===source&&clipboard.scope===scope?clipboard.count+1:1;
  const result=insertGraphFragment(doc,fragment,{offset:{x:30*count,y:30*count}});
  doc.nodes=result.document.nodes;doc.edges=result.document.edges;
  clipboard={source,scope,count};canvas.setSelection(result.selection);commit();return true;
}
async function pasteSelection({fragment}={}){
  if(!canEdit())return false;
  enhancedUI?.suspend();canvas.cancelAction();const scope=clipboardScope();
  try{
    const value=fragment||await graphClipboard.read();
    if(scope!==clipboardScope()||!canEdit())return false;
    if(!value){toast('剪贴板中没有图形，请先复制图形');return false;}
    return insertClipboardFragment(value);
  }catch(error){toast(error.message||'无法粘贴，请重新复制图形');return false;}
}
function duplicateSelection(){
  if(!canEdit())return false;
  enhancedUI?.suspend();canvas.cancelAction();
  try{const value=createGraphFragment(doc,canvas.getSelection());return value?insertClipboardFragment(value):false;}catch(error){toast(error.message);return false;}
}
async function cutSelection({dataTransfer}={}){
  if(!canEdit())return false;
  const scope=clipboardScope();let result;
  try{result=copySelection({dataTransfer});if(!result)return false;
    const snapshot=JSON.stringify(doc);
    if(!result.stored&&!await result.systemWrite){toast('无法写入剪贴板，原图形已保留');return false;}
    if(scope!==clipboardScope()||!canEdit())return false;
    // A pending inline edit may not have reached doc while the clipboard waited.
    enhancedUI?.suspend();canvas.cancelAction();
    if(snapshot!==JSON.stringify(doc)){toast('画布已变化，原内容已保留。请重新选择并剪切。');return false;}
    if(!await removeSelected({nodes:result.fragment.nodes.map(node=>node.id),edges:[]}))return false;
    toast('已剪切，可在其他作品中粘贴');return true;
  }catch(error){toast(error.message);return false;}
}
for(const type of ['copy','cut','paste'])document.addEventListener(type,event=>{
  if(!acceptsGraphClipboard(event))return;
  try{
    if(type==='paste'){
      if(!canEdit())return;
      const fragment=graphClipboard.readEvent(event.clipboardData);if(!fragment)return;
      event.preventDefault();void pasteSelection({fragment});
    }else{
      if(!canvas.getSelection().nodes.length||type==='cut'&&!canEdit())return;
      event.preventDefault();
      if(type==='cut')void cutSelection({dataTransfer:event.clipboardData});
      else if(copySelection({dataTransfer:event.clipboardData}))toast('已复制所选图形');
    }
  }catch(error){event.preventDefault();toast(error.message);}
});
async function addBranch(sibling=false){
  if(!canEdit()||branchPending||doc.kind!=='mind')return false;
  const selected=selectedNodes()[0];if(!selected)return toast('先选择一个主题，再添加分支');
  const subject=account?.subject,roomId=activeRoom?.id,documentId=doc.id;
  const current=()=>doc.id===documentId&&account?.subject===subject&&activeRoom?.id===roomId&&canEdit();
  const originalParent=doc.edges.find(e=>e.target===selected.id)?.source;
  branchPending=true;
  try{
    for(let attempt=0;attempt<3;attempt++){
      const base=clone(doc),tree=buildOutlineIndex(base);
      if(!tree.valid){toast('请先整理主题的循环或多上级连线，再添加分支');return false;}
      if(!tree.byId.has(selected.id)||tree.parents.get(selected.id)!==originalParent){
        toast('所选主题已移动或删除，请重新选择');return false;
      }
      const type=sibling&&originalParent?'add-sibling':'add-child';
      const {document:next,focusId}=applyOutlineOperation(base,{type,id:selected.id});
      try{
        if(!await applyDocumentChange(next,base,{message:''})||!current())return false;
      }catch(error){
        // Only rebuild an uncommitted insertion after an explicit version rejection.
        // Never replay a possibly accepted network write or an AI preview.
        const rejected=['stale_snapshot','snapshot_conflict'].includes(error.code);
        if(!roomId||!rejected||attempt===2||!current()||selectedNodes()[0]?.id!==selected.id)throw error;
        // A peer's automatic reflow may move existing topics. A manual drag
        // must not be silently undone by replaying our own layout on top.
        const moved=doc.nodes.some(node=>{
          const before=tree.byId.get(node.id);
          return before&&(node.x!==before.x||node.y!==before.y);
        });
        if(moved){
          const check=clone(doc);
          if(!reflowMindTree(check,selected.id)||check.nodes.some((n,i)=>n.x!==doc.nodes[i].x||n.y!==doc.nodes[i].y)){
            toast('同伴已调整主题位置，请确认布局后再添加');return false;
          }
        }
        continue;
      }
      canvas.focusElements({nodes:[focusId]});openEdit({type:'node',id:focusId});return true;
    }
  }catch(error){toast(error.message);return false;}finally{branchPending=false;}
}
function layoutMind(){if(!canEdit())return false;
  if(doc.kind!=='mind'){toast('整理主题布局用于思维导图');return false;}
  if(doc.nodes.some(n=>n.locked||n.groupId||n.parentId||isContainerShape(n.shape))){toast('含锁定图形、组合或容器，请使用工具栏的自动排版，可预览并保留位置');return false;}
  let next;
  try{
    next=layoutOutline(clone(doc));
    next.edges.forEach(e=>Object.assign(e,{route:'curve',sourceSide:'right',targetSide:'left'}));next=validateDiagram(next);
  }catch(error){toast(`无法整理主题布局：${error.message}`);return false;}
  if(JSON.stringify(next)===JSON.stringify(doc)){toast('主题布局无需调整');return false;}
  if(activeRoom){
    return applyRoomMindChange(next,clone(doc),{fit:true}).then(applied=>{
      if(applied)toast('已整理主题布局');
      return applied;
    });
  }
  const previous=doc,index=documents.findIndex(item=>item.id===doc.id),h=history();
  next.updatedAt=new Date().toISOString();doc=next;documents[index]=next;
  // As with AI batches, validate/queue persistence before consuming undo or redo.
  if(!persist()){doc=previous;documents[index]=previous;return false;}
  h.undo.push(h.snapshot);if(h.undo.length>80)h.undo.shift();h.redo=[];h.snapshot=JSON.stringify(doc);
  canvas.setDocument(doc,{fit:true});updateChrome();renderInspector();toast('已整理主题布局');return true;
}
const COLORS=['#ffffff','#f0edff','#e8f4ef','#fff4df','#fce7e7','#e5efff','#7864d9','#218579'];
function renderInspector(){
  if(receivingRoom&&document.activeElement?.closest?.('#inspector-content'))return;
  const nodes=selectedNodes(),edge=doc.edges.find(e=>canvas.getSelection().edges.includes(e.id));
  $('#inspector-heading').textContent=nodes.length?(nodes.length>1?`图形 · ${nodes.length} 项`:'图形样式'):edge?'连线样式':'画布';
  const el=$('#inspector-content');
  if(nodes.length){const n=nodes[0];el.innerHTML=`<div class="inspector-section"><label class="field">图形类型<select data-prop="shape" aria-label="图形类型">${shapeOptions(n.shape)}</select></label>${isContainerShape(n.shape)?'<p class="panel-note">完整拖入容器可建立归属，移动标题或边缘会带动内部成员。Alt 点击可单独选择组内图形。</p>':''}</div><div class="inspector-section"><label class="field-label" for="node-label">文字内容${nodes.length>1?'（应用到所选图形）':''}</label><textarea id="node-label" data-prop="label" rows="2" maxlength="2000">${esc(n.label)}</textarea></div><div class="inspector-section"><div class="section-title">填充颜色</div><div class="color-swatches">${COLORS.map(c=>`<button class="swatch ${c.toLowerCase()===n.fill.toLowerCase()?'active':''}" style="--swatch:${c}" data-fill="${c}" aria-label="填充 ${c}" title="${c}"></button>`).join('')}</div><div class="color-input-row"><input type="color" data-prop="fill" value="${inputColor(n.fill)}" aria-label="自定义填充颜色"><span>自定义颜色</span></div></div><div class="inspector-section"><div class="section-title">文字与边框</div><div class="field-grid"><label class="field">字号<select data-prop="fontSize" aria-label="字号">${[...new Set([10,12,14,15,16,18,20,24,28,32,40,48,64,72,n.fontSize])].sort((a,b)=>a-b).map(size=>`<option value="${size}" ${n.fontSize===size?'selected':''}>${size} px</option>`).join('')}</select></label><label class="field">字重<select data-prop="bold" aria-label="字重"><option value="false" ${!n.bold?'selected':''}>常规</option><option value="true" ${n.bold?'selected':''}>加粗</option></select></label><label class="field">文字颜色<input type="color" data-prop="textColor" aria-label="文字颜色" value="${inputColor(n.textColor)}"></label><label class="field">边框颜色<input type="color" data-prop="stroke" aria-label="边框颜色" value="${inputColor(n.stroke)}"></label></div></div><div class="inspector-section"><div class="section-title">大小与位置</div><div class="field-grid">${[['w','宽度'],['h','高度'],['x','X 坐标'],['y','Y 坐标']].map(([key,label])=>`<label class="field">${label}<input type="number" data-prop="${key}" aria-label="${label}" value="${Math.round(n[key])}" ${['w','h'].includes(key)?`min="${key==='h'?24:40}" max="4000"`:'min="-100000" max="100000"'}></label>`).join('')}</div></div>${doc.kind==='mind'?'<div class="inspector-section"><button class="button full primary-soft" data-action="child">添加子主题</button><button class="button full" data-action="sibling">添加同级主题</button></div>':''}<div class="inspector-actions"><button class="button" data-action="duplicate">${icon('copy')}复制</button><button class="button danger" data-action="delete">${icon('trash')}删除</button></div>`;
  }else if(edge){el.innerHTML=edgeInspector(edge,doc.kind,canvas.getSelection().edges.length>1)+`<div class="inspector-actions"><button class="button danger" data-action="delete">${icon('trash')}删除连线</button></div>`;
  }else{el.innerHTML=`<div class="empty-inspector"><div class="node-preview"><svg viewBox="0 0 140 100"><path d="M30 25h80v50H30z" fill="#f0edff" stroke="#a69adf" stroke-width="1.5"/><circle cx="30" cy="25" r="3" fill="white" stroke="#7864d9"/><circle cx="110" cy="25" r="3" fill="white" stroke="#7864d9"/><circle cx="30" cy="75" r="3" fill="white" stroke="#7864d9"/><circle cx="110" cy="75" r="3" fill="white" stroke="#7864d9"/><path d="m86 56 18 12-8 2-3 8z" fill="#5264d9" stroke="white" stroke-width="2"/></svg></div><h3>每个想法，都有形状</h3><p>选中图形或连线<br>在这里调整文字和样式</p></div><div class="inspector-section canvas-summary"><div class="section-title">当前画布</div><dl><div><dt>类型</dt><dd>${doc.kind==='mind'?'思维导图':'流程图'}</dd></div><div><dt>图形</dt><dd>${doc.nodes.length} 个</dd></div><div><dt>连线</dt><dd>${doc.edges.length} 条</dd></div></dl>${doc.kind==='mind'?'<button class="button full" data-action="layout">整理主题布局</button>':''}</div><div class="inspector-section"><div class="section-title">顺手的小技巧</div><div class="shortcut-list"><div class="shortcut-row"><span>移动画布</span><kbd>空格 + 拖动</kbd></div><div class="shortcut-row"><span>多选图形</span><kbd>Shift + 点击</kbd></div><div class="shortcut-row"><span>${doc.kind==='mind'?'切换主题':'精细微调'}</span><kbd>${doc.kind==='mind'?'方向键':'方向键 1 px'}</kbd></div><div class="shortcut-row"><span>水平 / 垂直拖动</span><kbd>Shift + 拖动</kbd></div><div class="shortcut-row"><span>撤销操作</span><kbd>⌘ / Ctrl Z</kbd></div><div class="shortcut-row"><span>适应画布</span><kbd>F</kbd></div></div><button class="text-button" data-action="help">查看全部快捷键</button></div>`;}
  if(typeof advancedUI!=='undefined')advancedUI?.inspector();
  applyRoomReadOnly();
}
function updateProperty(prop,value){
  if(!canEdit())return;
  if(prop==='shape'&&!SHAPES.includes(value))return;
  const numeric=['x','y','w','h','fontSize'];
  if(numeric.includes(prop)){value=Number(value);const min=prop==='h'?24:prop==='w'?40:prop==='fontSize'?10:-100000,max=['w','h'].includes(prop)?4000:prop==='fontSize'?72:100000;if(!Number.isFinite(value)||value<min||value>max){toast(`请输入 ${min} 到 ${max} 之间的数值`);renderInspector();return;}}
  if(prop==='bold')value=value==='true';
  const selected=selectedNodes(),ids=new Set(selected.map(n=>n.id)),next=clone(doc);
  try{
    if(['x','y','w','h'].includes(prop)&&selected.some(n=>!movableSelection(doc,[n.id]).size))throw new Error('请先解锁图形位置');
    if(prop==='shape'&&!isContainerShape(value)&&selected.some(n=>doc.nodes.some(child=>child.parentId===n.id)))throw new Error('请先取消分组或移出容器成员');
    const byId=new Map(next.nodes.map(n=>[n.id,n]));
    for(const n of next.nodes.filter(n=>ids.has(n.id))){
      if(['x','y'].includes(prop)){
        let parent=byId.get(n.parentId),insideSelected=false;while(parent){if(ids.has(parent.id)){insideSelected=true;break;}parent=byId.get(parent.parentId);}if(insideSelected)continue;
        const change=value-n[prop],members=descendants(next,[n.id]);
        for(const child of next.nodes)if(members.has(child.id))child[prop]+=change;
        translatedEdges(next.edges,members,prop==='x'?change:0,prop==='y'?change:0);
      }else{
        if(['w','h'].includes(prop)){const axis=prop==='w'?'x':'y';if(next.nodes.some(child=>child.parentId===n.id&&child[axis]+child[prop]+12>n[axis]+value))throw new Error('容器尺寸不能小于内部图形，请先移动成员');}
        n[prop]=value;if(prop==='shape'&&!isContainerShape(value))delete n.isGroup;
      }
    }
    Object.assign(doc,validateDiagram(next));
  }catch(error){toast(error.message);renderInspector();return;}
  canvas.render();commit({inspector:prop==='shape'});
}
let lastFocus;
function showModal(html,compact=false){clearTimeout(toastTimer);$('#toast').classList.remove('visible');enhancedUI?.suspend();const modal=$('#modal');lastFocus=document.activeElement;$('#modal-content').innerHTML=html;modal.classList.toggle('compact',compact);modal.classList.remove('template-dialog','ai-dialog','model-settings-dialog','workspace-library-dialog');hydrateIcons(modal);if(!modal.open)modal.showModal();}
function closeModal(){if($('#modal').open)$('#modal').close();lastFocus?.focus?.();queueMicrotask(()=>collab?.drainRemote());}
function modalHeader(title,description=''){return `<div class="modal-header"><div><h2>${title}</h2>${description?`<p>${description}</p>`:''}</div><button class="icon-button" data-action="close-modal" aria-label="关闭">${icon('close')}</button></div>`;}
function preview(d){if(d.nodes.length>80)return `<div class="large-file-thumbnail">${icon(d.kind==='mind'?'branch':'flow')}<span>${d.nodes.length} 个图形</span></div>`;return diagramToSvg(d).replace(/<\?xml[^>]*>/,'').replace(/width="[^"]*"/,'width="100%"').replace(/height="[^"]*"/,'height="100%"');}
function showTemplates(){const view=dashboardUI?.getView()||'';newCollectionTarget=homeVisible&&view.startsWith('collection:')?{id:view.slice(11),scope:dashboardScope()}:null;templateUI.show();}
let fileFilters={query:'',kind:'all'};
function showFiles(){
  showModal(modalHeader('我的文件',`${documents.length} 份文件，${workspaceMode==='cloud'?'仅当前账号可访问。':'保存在当前浏览器。'}`)+`<div class="modal-body">${workspaceMode==='cloud'&&cloud.getCapabilities?.().history?`<div class="file-manager-links"><span class="file-capacity">${(new TextEncoder().encode(JSON.stringify(workspaceSnapshot())).byteLength/1048576).toFixed(1)} / 32 MiB · 每份文件单独保存</span><button class="button quiet" data-action="trash">${icon('trash')}回收站</button></div>`:''}<div class="template-controls file-controls"><label class="template-search"><span class="sr-only">搜索文件</span><input id="file-search" type="search" aria-label="搜索文件" maxlength="100" placeholder="搜索文件名称…" value="${esc(fileFilters.query)}"></label><label class="template-kind"><select id="file-kind" aria-label="文件类型"><option value="all">全部类型</option><option value="flow">流程图</option><option value="mind">思维导图</option></select></label></div><p id="file-result-count" class="file-result-count" role="status"></p><div class="file-list" id="file-results"></div></div><div class="modal-footer"><span class="muted">${workspaceMode==='cloud'?'同一账号登录后可继续编辑。':'换设备前，记得导出 JSON 备份。'}</span><button class="button primary" data-action="templates">${icon('plus')}新建文件</button></div>`);
  $('#file-kind').value=fileFilters.kind;
  $('#file-search').oninput=e=>{fileFilters.query=e.target.value;renderFiles();};
  $('#file-kind').onchange=e=>{fileFilters.kind=e.target.value;renderFiles();};
  renderFiles();
}
function renderFiles(){
  const found=documents.filter(d=>(fileFilters.kind==='all'||d.kind===fileFilters.kind)&&d.name.toLocaleLowerCase().includes(fileFilters.query.trim().toLocaleLowerCase())).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
  $('#file-result-count').textContent=`${found.length} 份文件`;
  $('#file-results').innerHTML=found.length?found.map(d=>`<div class="file-row ${d.id===doc.id?'current':''}"><button class="file-open" data-open="${esc(d.id)}"><div class="file-thumbnail">${preview(d)}</div><div class="file-info"><h3>${esc(d.name)}${d.id===doc.id?'<span>当前</span>':''}</h3><p>${d.kind==='mind'?'思维导图':'流程图'} · ${d.nodes.length} 个图形 · ${new Date(d.updatedAt).toLocaleDateString('zh-CN')}</p></div></button><div class="file-actions"><button class="icon-button" data-copy-file="${esc(d.id)}" aria-label="复制文件 ${esc(d.name)}" title="复制文件">${icon('copy')}</button><button class="icon-button" data-delete-file="${esc(d.id)}" aria-label="删除文件 ${esc(d.name)}" title="删除文件">${icon('trash')}</button></div></div>`).join(''):`<div class="template-empty"><h3>没有找到匹配的文件</h3><p>试试其他名称，或切换为全部类型。</p></div>`;
}

function showExport(){showModal(modalHeader('带走你的想法','图片用于分享，JSON 用于备份和继续编辑。')+`<div class="modal-body export-grid">${[['png','PNG 图片','清晰图片，适合文档与分享','image'],['svg','SVG 矢量图','无限放大，文字与线条依然清晰','shapes'],['json','JSON 文件','完整保留图形，随时导入编辑','code'],['drawio','draw.io 文件','常用图形、分组与连线可继续编辑','shapes'],['md','Markdown 大纲','将思维导图导出为缩进大纲','text'],['editable-png','可编辑 PNG','图片内嵌完整源数据，可重新导入','image']].map(([format,title,desc,i])=>`<button class="export-option" data-export="${format}" aria-label="导出 ${title}"><span class="export-format">${icon(i)}</span><h3>${title}</h3><p>${desc}</p>${icon('download')}</button>`).join('')}</div>`,true);}
function openEdit({type,id}){if(!canEdit())return;if(enhancedUI)return enhancedUI.edit({type,id});const item=(type==='node'?doc.nodes:doc.edges).find(n=>n.id===id);if(!item)return;showModal(modalHeader(type==='node'?'编辑图形文字':'编辑连线文字')+`<form id="edit-form"><div class="modal-body edit-text"><textarea id="edit-label" aria-label="编辑文字" maxlength="${type==='node'?2000:200}" rows="4">${esc(item.label)}</textarea><p class="muted">支持换行。按 ⌘ / Ctrl + Enter 保存。</p></div><div class="modal-footer"><button type="button" class="button" data-action="close-modal">取消</button><button type="submit" class="button primary">保存文字</button></div></form>`,true);$('#edit-label').focus();$('#edit-label').select();$('#edit-form').onsubmit=e=>{e.preventDefault();item.label=$('#edit-label').value;canvas.render();commit();closeModal();};$('#edit-label').onkeydown=e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){$('#edit-form').requestSubmit();}};}
function showHelp(){showModal(modalHeader('把想法连接起来','几个顺手的操作，让绘图更轻松。')+`<div class="modal-body help-grid">${[['选择 / 移动画布 / 连线','V / H / L'],['添加矩形 / 文字 / 便签','R / T / N'],['直接编辑文字',doc.kind==='mind'?'F2 或双击':'Enter / F2 或双击'],['保存文字 / 换行','Enter / Shift + Enter'],['悬停邻近连接','停留 0.7 秒'],['格式刷','⇧⌘C'],['撤销 / 重做','⌘Z / ⇧⌘Z'],['剪切 / 复制 / 粘贴','⌘X / ⌘C / ⌘V'],['复制一份','⌘D'],['组合 / 取消组合','⌘G / ⇧⌘G'],['锁定 / 解锁位置','⇧⌘L'],['上移 / 下移一层','⌘] / ⌘['],['添加下一步 / 选择形状','Alt + 方向键 / Alt + Shift + 方向键'],['保持比例 / 中心缩放','Shift + 拖角点 / Alt + 拖缩放柄'],['全选 / 删除','⌘A / Delete'],[doc.kind==='mind'?'切换主题 / 移动 10 px':'微调 1 px / 移动 10 px','方向键 / Shift + 方向键'],['锁定水平或垂直拖动','Shift + 拖动'],['临时自由移动','Alt + 拖动'],['添加子主题 / 同级主题','Tab / Enter（思维导图）'],['折叠 / 展开分支','⌘ / Ctrl + /（思维导图）'],['适应画布 / 取消选择','F / Esc'],['平移 / 缩放','空格拖动 / Ctrl + 滚轮']].map(([label,key])=>`<div class="shortcut-row"><span>${label}</span><kbd>${key}</kbd></div>`).join('')}<p class="panel-note">Windows 使用 Ctrl 代替 ⌘。悬停方向圆点会预览并自动连接邻近图形，移开取消；没有目标时点击圆点可快速续接新图形。绘图偏好中可关闭自动连线。拖动接近图形边缘或中线时自动吸附，亮色辅助线表示已对齐。按住 Shift 沿水平或垂直方向移动，Alt 暂停吸附。右键可剪切、组合、锁定和调整层级。普通组合不增加边框；容器从图形库单独添加。复制的图形可在同一账号的其他标签页中粘贴。保存位置与是否保存成功，请查看文件名下方的状态。导出 JSON 可备份或换设备继续。JSON 为 Flowline 格式，不支持直接导入 ProcessOn / XMind 文件。</p></div>`,true);}
function download(blob,extension,name=doc.name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name.replace(/[\\/:*?"<>|]/g,'_')+'.'+extension;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);}
async function exportDocument(format){try{if(typeof outlineUI!=='undefined'&&outlineUI?.hasPending()&&await outlineUI.flush()===false)return;enhancedUI?.suspend();commit();const snapshot=clone(doc);if(format==='drawio')download(new Blob([exportDrawio(snapshot)],{type:'application/xml'}),'drawio',snapshot.name);else if(format==='md')download(new Blob([exportMarkdown(snapshot)],{type:'text/markdown;charset=utf-8'}),'md',snapshot.name);else if(format==='json')download(new Blob([serializeDiagram(snapshot)],{type:'application/json'}),'json',snapshot.name);else{const svg=diagramToSvg(snapshot);if(format==='svg')download(new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),'svg',snapshot.name);else{const blob=new Blob([svg],{type:'image/svg+xml;charset=utf-8'}),url=URL.createObjectURL(blob);try{const img=new Image();await new Promise((resolve,reject)=>{img.onload=resolve;img.onerror=()=>reject(new Error('图片生成失败，请尝试 SVG 导出'));img.src=url;});const factor=Math.min(2,8192/Math.max(img.width,img.height),Math.sqrt(24000000/(img.width*img.height)));const output=document.createElement('canvas');output.width=Math.max(1,Math.round(img.width*factor));output.height=Math.max(1,Math.round(img.height*factor));const ctx=output.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,output.width,output.height);ctx.drawImage(img,0,0,output.width,output.height);const png=await new Promise(resolve=>output.toBlob(resolve,'image/png'));if(!png)throw new Error('图片过大，请使用 SVG 导出');download(format==='editable-png'?new Blob([embedDiagramPng(new Uint8Array(await png.arrayBuffer()),snapshot)],{type:'image/png'}):png,'png',snapshot.name+(format==='editable-png'?' · 可编辑':''));}finally{URL.revokeObjectURL(url);}}}closeModal();toast(`已导出 ${format.toUpperCase()} 文件`);}catch(e){toast(e.message||'导出失败，请重试');}}
function confirmDeleteFile(id){
  if(activeRoom)return leaveRoom().then(()=>confirmDeleteFile(id)).catch(error=>toast(error.message));
  const target=documents.find(d=>d.id===id);if(!target)return;
  const recoverable=workspaceMode==='cloud'&&cloud.getCapabilities?.().trash;
  showModal(modalHeader(recoverable?'移入回收站？':'删除这份文件？')+`<div class="modal-body confirm-message">“${esc(target.name)}”${recoverable?'将保留在回收站 30 天，期间可以恢复。':'将从此浏览器移除。建议先导出 JSON 备份。'}</div><div class="modal-footer"><button class="button" data-action="files">取消</button><button class="button danger" id="confirm-delete-file">${recoverable?'移入回收站':'删除文件'}</button></div>`,true);
  $('#confirm-delete-file').onclick=async()=>{
    const button=$('#confirm-delete-file'),subject=account?.subject;button.disabled=true;
    try{
      if(await outlineUI?.flush()===false)throw new Error('大纲修改尚未应用，请先处理大纲中的提示');flushEditors();if(workspaceMode==='cloud')await cloud.flush();
      if(subject!==account?.subject||activeRoom)throw new Error('账号或文件环境已变化，请重新操作');
      const remaining=documents.filter(d=>d.id!==id);
      const next=doc.id===id?(remaining[0]||createDiagram('blank')):doc;
      if(workspaceMode==='cloud')cloud.enqueue(validateWorkspace({...workspaceSnapshot(),documents:remaining,currentId:remaining.length?next.id:null}));
      documents=remaining;histories.delete(id);doc=next;history();canvas.setDocument(doc,{fit:true});setLibrary(doc.kind);
      if(workspaceMode==='local')persist();updateChrome();
      if(workspaceMode==='cloud')await cloud.flush();await showDashboard('private');toast(recoverable?'已移入回收站，可在工作台的“回收站”中恢复':'文件已删除');
    }catch(error){if(workspaceMode==='cloud'&&cloud.getError()?.discardable){const confirmed=cloud.discardRejected();replaceWorkspace(confirmed.workspace);await showDashboard('private');toast('删除未完成，文件仍在原处：'+error.message);}else toast(error.message);if(button.isConnected)button.disabled=false;}
  };
}

const actions={history:()=>activeRoom?collabLibraryUI.show('history'):workspaceLibraryUI.show('history'),trash:()=>workspaceLibraryUI.show('trash'),'save-status':showSaveStatus,'recover-collab':showLostRoomRecovery,collab:()=>collabUI.show(),'collab-files':()=>showDashboard('collab'),account:()=>accountUI.show(),'reverse-edge':reverseEdges,files:()=>showDashboard('private'),home:()=>showDashboard(),templates:showTemplates,'ai':()=>aiUI.show(),'ai-expand':()=>aiUI.show('expand'),'ai-review':()=>aiUI.show('review'),export:showExport,help:showHelp,import:chooseImportFile,undo:()=>restore('undo'),redo:()=>restore('redo'),duplicate:duplicateSelection,cut:cutSelection,delete:removeSelected,connect:()=>setTool('connect'),'exit-connect':()=>setTool('select'),child:()=>addBranch(),sibling:()=>addBranch(true),layout:layoutMind,'fold-branch':()=>{const s=canvas.getSelection();if(s.nodes.length===1)canvas.toggleBranch(s.nodes[0]);},fit:()=>canvas.fit(),'zoom-in':()=>canvas.setZoom(canvas.getViewport().zoom*1.2),'zoom-out':()=>canvas.setZoom(canvas.getViewport().zoom/1.2),'zoom-reset':()=>canvas.setZoom(1),'close-modal':closeModal,'toggle-library':()=>{document.body.classList.toggle('library-open');document.body.classList.remove('inspector-open');},'toggle-inspector':()=>{document.body.classList.toggle('inspector-open');document.body.classList.remove('library-open');},'close-panels':()=>document.body.classList.remove('library-open','inspector-open')};
document.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.action)actions[b.dataset.action]?.();else if(b.dataset.tool)setTool(b.dataset.tool==='connect'&&canvas.getTool()==='connect'?'select':b.dataset.tool);else if(b.dataset.edgePreset)applyEdgePreset(b.dataset.edgePreset);else if(b.dataset.shape)addShape(b.dataset.shape);else if(b.dataset.library)setLibrary(b.dataset.library);else if(b.dataset.fill){updateProperty('fill',b.dataset.fill);renderInspector();}else if(b.dataset.template)addDocument(b.dataset.template);else if(b.dataset.open)switchDoc(b.dataset.open);else if(b.dataset.export)exportDocument(b.dataset.export);else if(b.dataset.deleteFile)confirmDeleteFile(b.dataset.deleteFile);else if(b.dataset.copyFile){if(activeRoom){toast('请先返回私人文件再复制');return;}if(documents.length>=200)return toast('最多保存 200 份文件');const next=clone(documents.find(d=>d.id===b.dataset.copyFile));next.id=uid();next.name=next.name.slice(0,95)+' 副本';next.updatedAt=new Date().toISOString();documents.push(next);persist();showFiles();}});
document.addEventListener('dragstart',e=>{const shape=e.target.closest('[data-shape]');if(!shape)return;e.dataTransfer.setData('application/x-flowline-shape',shape.dataset.shape);e.dataTransfer.effectAllowed='copy';setShapeDragImage(e,shape);});
$('#inspector-content').addEventListener('change',e=>{if(e.target.dataset.prop)updateProperty(e.target.dataset.prop,e.target.value);else if(e.target.dataset.edgeProp)updateEdgeProperty(e.target.dataset.edgeProp,e.target.value);});
$('#document-name').addEventListener('change',e=>{if(!canEdit())return;doc.name=e.target.value.trim()||'未命名文件';commit();});
$('#document-name').addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing)e.target.blur();});
function chooseImportFile(){
  if(workspaceLocked)return;
  const input=$('#import-file');
  input.flowlineOrigin={scope:dashboardScope(),home:homeVisible,documentId:homeVisible?null:doc.id};
  input.click();
}
$('#import-file').addEventListener('change',async e=>{
  const file=e.target.files[0],origin=e.target.flowlineOrigin;
  e.target.value='';delete e.target.flowlineOrigin;if(!file)return;
  const scope=origin?.scope??dashboardScope();
  try{
    if(identityTask)await identityTask;
    assertDashboardScope(scope);
    const external=/\.(drawio|xml|md|txt|png)$/i.test(file.name);
    const large=file.size>40*1048576;
    if(large&&(external||!await isIndentedBackup(file)))throw new Error('导入文件超过 40 MiB，请拆分后导入');
    const parsed=external?null:JSON.parse(await file.text());
    const backup=Array.isArray(parsed?.documents);
    if(large&&!backup)throw new Error('仅旧版空间备份可以超过 40 MiB');
    assertDashboardScope(scope);
    if(origin&&(origin.home!==homeVisible||(!homeVisible&&origin.documentId!==doc.id)))throw new Error('当前作品已变化，请重新选择文件');
    if(!backup&&documents.length>=200)throw new Error('最多保存 200 份文件');
    if(activeRoom)await leaveRoom();
    assertDashboardScope(scope);
    if(external){await advancedUI.importFile(file);return;}
    if(outlineUI?.hasPending()&&!await outlineUI.flush())throw new Error('请先处理未保存的大纲修改');
    assertDashboardScope(scope);
    if(activeRoom)throw new Error('请先返回私人工作区再导入');
    flushEditors();
    if(backup){importWorkspaceBackup(parsed);return;}
    await importExternalDocuments([parsed],{preserveElementIds:true});
    toast('导入成功，原有文件仍然保留');
  }catch(error){toast(error instanceof SyntaxError?'文件不是有效 JSON，请导入 Flowline 导出的文件':error.message);}
});
async function isIndentedBackup(file){
  // Old v1 exports indent every nested property, including connector waypoints.
  // Bound the file before reading it. validateWorkspace still enforces 32 MiB compact.
  if(file.size>192*1048576)return false;
  const header=await file.slice(0,2048).text();
  return /^\{\r?\n  "version": 1,/.test(header)&&header.includes('\n  "documents": [');
}
$('#modal').addEventListener('click',e=>{if(e.target===$('#modal')){const r=$('#modal').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeModal();}});
// Capture also reaches the inline editor, whose key handlers stop bubbling.
document.addEventListener('keydown',e=>{
  if(homeVisible||workspaceLocked||e.isComposing||$('#modal').open||!(e.metaKey||e.ctrlKey)||e.key.toLowerCase()!=='s')return;
  e.preventDefault();e.stopPropagation();saveWorkspace();
},true);
document.addEventListener('keydown',e=>{
  if(homeVisible||workspaceLocked||e.isComposing||e.target.isContentEditable||e.target.closest('input,textarea,select,[contenteditable="true"],.floating-menu')||$('#modal').open)return;
  const mod=e.metaKey||e.ctrlKey,k=e.code==='BracketLeft'||e.key==='{'?'[':e.code==='BracketRight'||e.key==='}'?']':e.key.toLowerCase();
  if(mod){
    if(k==='/'&&!e.altKey&&!e.shiftKey&&doc.kind==='mind'&&e.target.closest('#canvas')){e.preventDefault();actions['fold-branch']();return;}
    // Copy/cut/paste use the browser's clipboard events, preserving native text
    // editing and avoiding permission prompts for ordinary keyboard paste.
    if(['c','x','v'].includes(k))return;
    if(['z','y','d','a','g','l','[',']'].includes(k)){
      if(k==='l'&&!e.shiftKey)return;
      e.preventDefault();
      if(k==='z')restore(e.shiftKey?'redo':'undo');if(k==='y')restore('redo');if(k==='d')duplicateSelection();
      if(k==='a')canvas.setSelection(doc.nodes.map(n=>n.id),doc.edges.map(n=>n.id));
      if(k==='g')void actions[e.shiftKey?'ungroup':'group']?.();
      if(k==='l')void actions['toggle-lock']?.();
      if(k==='[')actions[e.shiftKey?'layer-back':'layer-backward']?.();
      if(k===']')actions[e.shiftKey?'layer-front':'layer-forward']?.();
    }return;
  }
  if(e.altKey){const side={ArrowUp:'top',ArrowRight:'right',ArrowDown:'bottom',ArrowLeft:'left'}[e.key];if(side){e.preventDefault();enhancedUI?.continueDrawing(side,{choose:e.shiftKey});}return;}
  if(['Delete','Backspace'].includes(e.key)){e.preventDefault();removeSelected();}else if(e.key==='Escape'){canvas.setSelection();setTool('select');document.body.classList.remove('library-open','inspector-open');}
  else if((e.key==='Enter'||e.key==='F2')&&!e.target.closest('button')){const s=canvas.getSelection();e.preventDefault();if(doc.kind==='mind'&&e.key==='Enter'&&s.nodes.length===1&&!s.edges.length)addBranch(true);else if(s.nodes.length)openEdit({type:'node',id:s.nodes[0]});else if(s.edges.length)openEdit({type:'edge',id:s.edges[0]});}
  else if(e.key==='Tab'&&!e.shiftKey&&doc.kind==='mind'&&selectedNodes().length===1&&!canvas.getSelection().edges.length&&e.target.closest('#canvas')){e.preventDefault();addBranch();}
  else if(e.key.startsWith('Arrow')&&selectedNodes().length&&!e.target.closest('button')){
    e.preventDefault();
    if(doc.kind==='mind'&&!e.shiftKey){
      const selection=canvas.getSelection();if(selection.nodes.length!==1||selection.edges.length)return;
      const next=navigateMindTopic(doc,selection.nodes[0],e.key,canvas.getCollapsed());
      if(next?.expand)canvas.toggleBranch(next.id);else if(next)canvas.focusElements({nodes:[next.id]});
    }else{const step=e.shiftKey?10:1;canvas.moveSelection(e.key==='ArrowLeft'?-step:e.key==='ArrowRight'?step:0,e.key==='ArrowUp'?-step:e.key==='ArrowDown'?step:0);}
  }
  else if(!e.target.closest('button')){if(k==='v')setTool('select');if(k==='h')setTool('pan');if(k==='l')setTool('connect');if(k==='f')canvas.fit();if(k==='r')addShape('rect');if(k==='t')addShape('text');if(k==='n')addShape('note');}
});
window.addEventListener('storage',e=>{if(workspaceMode==='local'&&e.key===KEY){storageBlocked=true;if(activeRoom)return;$('#save-status').textContent='另一窗口已修改，请刷新';$('#save-status').classList.add('save-error');toast('另一窗口更新了文件。请先导出当前内容，再刷新同步，避免互相覆盖。');}});
$('.brand').addEventListener('click',e=>{e.preventDefault();showDashboard();});
// Work management is account-scoped metadata. Diagram history and collaboration
// permissions remain in their existing stores.
function dashboardScope() {return `${workspaceMode}:${account?.subject || 'browser-local'}`;}
function currentRestoration() {
  if (workspaceLocked || activeRoom) return null;
  let templates = cloudTemplates;
  if (workspaceMode === 'local') {
    try { templates = createTemplateStore(localStorage).list(); }
    catch { templates = []; }
  }
  const scope = dashboardScope(), workspace = {documents, templates};
  if (workspaceMode === 'cloud' && restoreLog.pending(scope) &&
      cloud.getSaveState().state === 'saved' && !cloud.hasPending() && !cloudLocalError) {
    restoreLog.confirm(scope, workspace);
  }
  return restoreLog.current(scope, workspace);
}
function showRestoreResults() {
  const scope = dashboardScope(), result = currentRestoration();
  if (!result) return toast('本次恢复的副本已不在当前空间，请刷新作品列表');
  mountRestoreResults(result, {showModal, modalHeader, async open(id, template) {
    try {
      assertDashboardScope(scope);
      const latest = currentRestoration();
      const item = latest?.[template ? 'templates' : 'documents'].find(entry => entry.id === id);
      if (!item) throw new Error('这份副本已不在当前空间，请刷新作品列表');
      if (template) {
        newCollectionTarget = null;
        await createDashboardDocument({...item.diagram, name:item.name});
      } else await switchDoc(id);
    } catch (error) { if (scope === dashboardScope()) toast(error.message); }
  }});
}
function dashboardState() {
  const restored = currentRestoration();
  return {...dashboardData, restored, error: dashboardData.error || (restoreLog.pending(dashboardScope()) ? dashboardData.restoreError : ''),
    scope:dashboardScope(),mode:workspaceMode,accountName:account?.displayName || account?.name || '',accountState:account,documents, currentId:documents.some(item=>item.id===doc.id)?doc.id:currentId,
    notice:workspaceMode==='cloud'&&(cloud.hasPending()||cloudLocalError)?'有修改尚未保存。可在账号菜单查看保存状态、重试或下载备份。':storageBlocked?'另一窗口已修改本地作品或存储不可用。请先从账号菜单下载备份，再刷新页面。':dashboardData.notice};
}
function setHomeChrome(value) {
  homeVisible=value;document.body.classList.toggle('dashboard-active',value);
  document.body.classList.remove('library-open','inspector-open');
  $$('.document-bar,.workspace,.status-bar,#collab-bar').forEach(element=>{element.inert=value;});
  document.title=value?'作品工作台 · Flowline 流线':`${doc.name} · Flowline 流线`;
}
function writeViewRoute(kind, id, {replace=false}={}) {
  const url=new URL(location.href);url.searchParams.delete('doc');url.searchParams.delete('collab');url.hash='';
  if(kind!=='home')url.searchParams.set(kind==='collab'?'collab':'doc',id);
  const next=url.pathname+url.search;
  if(next!==location.pathname+location.search+location.hash)window.history[replace||routing?'replaceState':'pushState'](null,'',next);
  acceptedRoute=next;
}
function enterEditor() {
  dashboardEpoch++;dashboardData.loading=false;
  setHomeChrome(false);dashboardUI?.hide();
  writeViewRoute(activeRoom?'collab':'private',activeRoom?.id||doc.id);
}
function resetDashboard() {
  dashboardEpoch++;dashboardLibrary?.reset();dashboardUI?.reset();newCollectionTarget=null;
  dashboardData={rooms:[],collections:[],placements:[],loading:false,error:'',notice:''};
  setHomeChrome(true);dashboardUI?.show();
  if(dashboardReady){writeViewRoute('home',null,{replace:true});queueMicrotask(()=>{if(homeVisible&&!workspaceLocked)refreshDashboard().catch(()=>{});});}
}
function assertDashboardScope(scope) {if(scope!==dashboardScope()||workspaceLocked)throw new Error('账号或空间已变化，请重新打开作品工作台');}
async function fetchDashboardRooms(scope) {
  if(workspaceMode!=='cloud')return [];
  const response=await fetch('/api/collab/rooms',{credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{Accept:'application/json','X-Flowline-Workspace-Owner':account.subject}});
  const result=await response.json();assertDashboardScope(scope);
  if(!response.ok)throw Object.assign(new Error(result.error?.message||'协作作品读取失败，请刷新重试'),{identityLost:[401,403].includes(response.status)||(response.status===409&&result.error?.code==='account_changed')});
  if(!Array.isArray(result.rooms))throw new Error('协作作品返回异常，请刷新重试');
  return result.rooms;
}
function adoptDashboardWorkspace(next) {
  const previous=new Map(documents.map(item=>[item.id,item]));
  // Saved diagrams have canonical field order/defaults; native canvas objects may
  // differ in representation without changing content or invalidating local undo.
  const canonical=value=>{try{return JSON.stringify(validateDiagram(value));}catch{return null;}};
  const confirmed=new Map(next.documents.map(item=>[item.id,canonical(item)]));
  documents=next.documents.map(item=>{const old=previous.get(item.id);return old&&confirmed.get(item.id)!==null&&canonical(old)===confirmed.get(item.id)?old:clone(item);});
  const byId=new Map(documents.map(item=>[item.id,item]));
  for(const [id,h] of histories){
    const item=byId.get(id);let unchanged=false;
    if(item)try{unchanged=confirmed.get(id)!==null&&canonical(JSON.parse(h.snapshot))===confirmed.get(id);}catch{}
    if(unchanged)h.snapshot=JSON.stringify(item);else histories.delete(id);
  }
  cloudTemplates=clone(next.templates);currentId=next.currentId;
  doc=documents.find(item=>item.id===currentId)||documents[0]||createDiagram('blank');
  history();canvas.setDocument(doc);updateChrome();
}
async function refreshDashboard({readDocuments=true}={}) {
  const scope=dashboardScope(),ticket=++dashboardEpoch;
  dashboardData.loading=true;dashboardData.error='';dashboardUI?.render();
  const current=()=>ticket===dashboardEpoch&&scope===dashboardScope()&&homeVisible&&!activeRoom&&!workspaceLocked;
  try {
    if(readDocuments&&workspaceMode==='cloud'&&homeVisible){
      if(cloudLocalError&&!persist())throw cloudLocalError;
      await cloud.retry();assertDashboardScope(scope);
      const next=await cloud.refresh({shouldApply:current});if(!current())return false;adoptDashboardWorkspace(next.workspace);
    }else if(readDocuments&&workspaceMode==='local'&&homeVisible&&!storageBlocked){
      const next=readLocalWorkspace({includeTemplates:false});if(!current())return false;
      if(JSON.stringify(next.documents)!==JSON.stringify(documents))adoptDashboardWorkspace(next);
    }
    const results=await Promise.allSettled([dashboardLibrary.load(),fetchDashboardRooms(scope)]);
    if(!current())return false;
    const identityError=results.find(result=>result.status==='rejected'&&result.reason?.identityLost);
    if(identityError){await handleDashboardError(identityError.reason);return false;}
    const errors=[];
    if(results[0].status==='fulfilled'){const {collections,placements}=results[0].value;Object.assign(dashboardData,{collections,placements});}
    else errors.push(results[0].reason.message||'作品集读取失败');
    if(results[1].status==='fulfilled')dashboardData.rooms=results[1].value;
    else {dashboardData.rooms=[];errors.push(results[1].reason.message||'协作作品读取失败');}
    dashboardData.error=errors.join('；');return !errors.length;
  }catch(error){if(current())dashboardData.error=error.message||'作品读取失败，请刷新重试';return false;}
  finally{if(ticket===dashboardEpoch&&scope===dashboardScope()){dashboardData.loading=false;dashboardUI?.render();}}
}
async function showDashboard(view='recent',{replace=false,skipFlush=false,reuseLoaded=false}={}) {
  if(dashboardNavigation||workspaceLocked)return false;
  dashboardNavigation=true;const scope=dashboardScope();
  try{
    if(!skipFlush&&!homeVisible&&!await flushBeforeLeaving())throw new Error('请先保存当前作品，再返回工作台');
    assertDashboardScope(scope);canvas.cancelAction();enhancedUI?.suspend();closeModal();
    setHomeChrome(true);writeViewRoute('home',null,{replace});applyRoomReadOnly();dashboardUI.show(view);
    await refreshDashboard({readDocuments:!reuseLoaded});return true;
  }catch(error){toast(error.message);return false;}
  finally{dashboardNavigation=false;}
}
async function routeDashboard({initial=false,reuseLoaded=false}={}) {
  if(workspaceLocked||!account?.authenticated||!account.allowed)return false;
  if(routing){pendingRoute=location.href;return;}
  const target=new URL(location.href),previous=acceptedRoute,scope=dashboardScope();routing=true;
  try{
    const room=target.searchParams.get('collab'),id=target.searchParams.get('doc');
    if(!room&&id&&!documents.some(item=>item.id===id))throw new Error('作品不存在或不在当前空间，请从作品工作台选择');
    if(!initial&&!homeVisible&&!await flushBeforeLeaving())throw new Error('当前修改尚未保存，请先重试保存');
    if(room){
      if(!account?.allowed){setHomeChrome(true);dashboardUI.show('collab');await refreshDashboard({readDocuments:false});collabUI.show();acceptedRoute=target.pathname+target.search;}
      else await openRoom(room);
    }else if(id){
      if(!documents.some(item=>item.id===id))throw new Error('作品不存在或不在当前空间，请从作品工作台选择');
      await switchDoc(id);enterEditor();
    }else await showDashboard('recent',{replace:true,skipFlush:true,reuseLoaded:initial&&reuseLoaded});
  }catch(error){
    if(scope!==dashboardScope())return false;
    if(initial){setHomeChrome(true);writeViewRoute('home',null,{replace:true});dashboardUI.show();await refreshDashboard({readDocuments:false});}
    else {window.history.pushState(null,'',previous);acceptedRoute=previous;}
    toast(error.message);
  }finally{routing=false;if(scope===dashboardScope()){dashboardReady=true;if(pendingRoute){const next=pendingRoute;pendingRoute=false;window.history.replaceState(null,'',next);queueMicrotask(()=>routeDashboard().catch(error=>toast(error.message)));}}else pendingRoute=false;}
}
async function beforeDashboardMutation() {
  const scope=dashboardScope();assertDashboardScope(scope);
  if(!homeVisible||activeRoom)throw new Error('请先返回作品工作台');
  if(workspaceMode==='cloud'){if(cloudLocalError&&!persist())throw cloudLocalError;await cloud.retry();assertDashboardScope(scope);}
  if(workspaceMode==='local'&&storageBlocked)throw new Error('本地文件已变化或存储不可用，请先导出备份，再刷新页面');
  return scope;
}
async function saveDashboardDocuments(next,scope) {
  assertDashboardScope(scope);
  const candidate=validateWorkspace({...workspaceSnapshot(),documents:next,currentId:next.some(item=>item.id===doc.id)?doc.id:next[0]?.id||null});
  const old=documents,oldDoc=doc;
  if(workspaceMode==='cloud')cloud.enqueue(candidate);
  documents=candidate.documents;doc=documents.find(item=>item.id===oldDoc.id)||documents[0]||createDiagram('blank');
  if(workspaceMode==='local'&&!persist()){documents=old;doc=oldDoc;throw new Error('作品未能保存，请导出备份并检查存储容量');}
  if(JSON.stringify(doc)!==histories.get(doc.id)?.snapshot)histories.delete(doc.id);
  history();canvas.setDocument(doc);updateChrome();
  if(workspaceMode==='cloud')try{await cloud.flush();}catch(error){
    if(scope===dashboardScope()&&!workspaceLocked&&cloud.getError()?.discardable){adoptDashboardWorkspace(cloud.discardRejected().workspace);dashboardUI?.render();}
    throw error;
  }
  assertDashboardScope(scope);return true;
}
function privateDashboardDocument(item) {
  if(item.kind!=='private')throw new Error('协作作品请在创作页面中修改，由原有权限控制');
  const value=documents.find(value=>value.id===item.id);if(!value)throw new Error('作品已不存在，请刷新列表');return value;
}
async function dashboardRename(item,name) {
  const scope=await beforeDashboardMutation(),target=privateDashboardDocument(item),value=String(name).trim();
  if(!value||value.length>100)throw new Error('作品名称须为 1–100 字');
  return saveDashboardDocuments(documents.map(d=>d.id===target.id?{...clone(d),name:value,updatedAt:new Date().toISOString()}:d),scope);
}
async function dashboardCopy(item) {
  const scope=await beforeDashboardMutation(),target=privateDashboardDocument(item);
  if(documents.length>=200)throw new Error('最多保存 200 份作品');
  const next=instantiateTemplate(target);next.name=target.name.slice(0,95)+' 副本';
  await saveDashboardDocuments([...documents,next],scope);
  const placement=dashboardData.placements.find(p=>p.kind==='private'&&p.documentId===target.id);
  if(placement)try{await dashboardLibrary.move({kind:'private',id:next.id},placement.collectionId);}catch(error){toast('副本已创建，作品集归类未完成：'+error.message);}
  return true;
}
async function dashboardDelete(item) {
  const scope=await beforeDashboardMutation(),target=privateDashboardDocument(item);
  await saveDashboardDocuments(documents.filter(d=>d.id!==target.id),scope);histories.delete(target.id);return true;
}
async function createDashboardDocument(template) {
  const scope=dashboardScope(),target=newCollectionTarget;
  const created=await addDocument(template);
  if(!created)return false;
  newCollectionTarget=null;
  if(target&&scope===target.scope&&scope===dashboardScope()){
    const id=doc.id;
    try{if(workspaceMode==='cloud')await cloud.flush();assertDashboardScope(scope);await dashboardLibrary.move({kind:'private',id},target.id);}
    catch(error){toast('作品已创建，作品集归类未完成，可回工作台重新移动：'+error.message);}
  }
  return true;
}
async function handleDashboardError(error) {
  if(error?.identityLost){dashboardEpoch++;dashboardLibrary.reset();setWorkspaceLock(true);await refreshAccount();return;}
  const snapshot=dashboardLibrary.getSnapshot();
  if(snapshot){dashboardData.collections=snapshot.collections;dashboardData.placements=snapshot.placements;}
  dashboardUI?.render();
}
function installDashboard() {
  dashboardLibrary=createLibraryClient({getContext:()=>({scope:dashboardScope(),mode:workspaceMode,subject:account?.subject})});
  dashboardUI=installDashboardUI({root:$('#dashboard'),getState:dashboardState,preview,
    onRestoreResults:showRestoreResults, onDismissRestore:()=>restoreLog.dismiss(dashboardScope()),
    onImport:chooseImportFile,onRefresh:refreshDashboard,onError:handleDashboardError,onAccount:()=>accountUI.show(),
    onOpen:async(item)=>{const scope=dashboardScope();if(workspaceLocked)throw new Error('正在确认账号');if(item.kind==='collab')return openRoom(item.id);if(!documents.some(d=>d.id===item.id))throw new Error('作品已不存在，请刷新列表');assertDashboardScope(scope);await switchDoc(item.id);return true;},
    onCreate:async(kind)=>{
      const scope=await beforeDashboardMutation(),view=dashboardUI.getView();
      newCollectionTarget=view.startsWith('collection:')?{id:view.slice(11),scope}:null;
      if(kind==='template'){templateUI.show();return true;}if(kind==='ai'){aiUI.show('generate');return true;}
      return createDashboardDocument(kind==='mind'?'blank-mind':'blank');
    },
    onRename:dashboardRename,onCopy:dashboardCopy,onDelete:dashboardDelete,
    onMove:async(item,id)=>{await beforeDashboardMutation();return dashboardLibrary.move(item,id);},
    onCreateCollection:async(name)=>{await beforeDashboardMutation();return dashboardLibrary.createCollection(name);},
    onRenameCollection:async(id,name)=>{await beforeDashboardMutation();return dashboardLibrary.renameCollection(id,name);},
    onDeleteCollection:async(id)=>{await beforeDashboardMutation();return dashboardLibrary.deleteCollection(id);},
    onTrash:(kind)=>{if(workspaceMode!=='cloud'){accountUI.show();return;}return kind==='collab'?collabLibraryUI.show('trash'):workspaceLibraryUI.show('trash');}
  });
  setHomeChrome(true);dashboardUI.show();
  window.addEventListener('popstate',()=>{routeDashboard().catch(error=>toast(error.message));});
}

function workspaceSnapshot() {const id=activeRoom?privateDocId:doc.id;return {version:1,currentId:documents.some(d=>d.id===id)?id:null,documents,templates:cloudTemplates};}
function renderCloudSaveStatus(state, message, detail=cloud.getSaveState()) {
  if(workspaceMode!=='cloud'||activeRoom)return;
  state=state||detail.state||(cloud.hasPending()?'pending':'saved');
  message=message||detail.message||cloud.getError()?.message;
  const pending=cloud.hasPending()||!!cloudLocalError;
  if(cloudLocalError){state='error';message=cloudLocalError.message;}
  if(state==='saved'&&pending)state='pending';
  const editing=typeof enhancedUI!=='undefined'&&enhancedUI?.hasPendingText?.();
  const label=detail.conflict?'保存冲突':state==='error'?'保存失败':editing?'编辑中，尚未保存':state==='saving'?'保存中…':pending?'待保存':state==='saved'?'已保存':'正在确认…';
  $('#save-status').textContent=label;
  $('#save-status').classList.toggle('save-error',state==='error'||detail.conflict||!!detail.backupError);
  $('#save-status').title=editing&&state!=='error'?'完成编辑后自动保存':pending||state!=='saved'?(message||'正在确认保存状态，可查看保存详情'):
    '已保存到私有云空间'+(detail.lastSavedAt?' · '+new Date(detail.lastSavedAt).toLocaleString('zh-CN',{hour12:false}):'');
  if($('#save-panel'))renderSavePanel();
}
let savePanelBusy=false,savePanelAction=null,savePanelTimer=null;
function showSaveStatus() {
  if(workspaceMode!=='cloud'||activeRoom)return;
  canvas.cancelAction();enhancedUI?.suspend();commit();savePanelBusy=false;savePanelAction=null;
  showModal(modalHeader('保存状态')+'<div class="modal-body" id="save-panel"></div>',true);
  renderSavePanel();
}
function exportCloudDraft() {
  const snapshot=(cloudLocalError?workspaceSnapshot():cloud.getRecovery())||workspaceSnapshot();
  if(!snapshot)throw new Error('没有可导出的草稿');
  download(new Blob([JSON.stringify(snapshot)],{type:'application/json'}),'json',cloud.hasPending()||cloudLocalError?'Flowline-未同步空间备份':'Flowline-空间备份');
}
function renderSavePanel() {
  const panel=$('#save-panel');if(!panel||workspaceMode!=='cloud'||activeRoom||!$('#modal').open)return;
  clearTimeout(savePanelTimer);
  const state=cloud.getSaveState(),error=cloudLocalError||cloud.getError(),pending=cloud.hasPending()||!!cloudLocalError,subject=account?.subject;
  const conflict=state.conflict,busy=savePanelBusy||state.state==='saving',failed=!!error||state.state==='error';
  const saved=state.state==='saved'&&!pending&&!failed&&!conflict&&!busy;
  const title=conflict?'有版本冲突':busy?'保存中…':failed?'暂未保存':pending?'等待保存':saved?'已保存':'正在确认…';
  const description=conflict?'另一窗口有新修改。点「处理冲突」核对差异，保留两边的内容。':
    failed?(error?.message||state.message||'保存失败，请重试或下载备份。'):pending||busy?'修改会自动保存，请稍候。':saved?'所有修改已保存到私有云空间。':'正在读取云端保存状态，请稍候。';
  const retryable=pending&&!conflict&&(!error||error.retryable||!!cloudLocalError);
  const retryCooling=error?.retryAt>Date.now();
  panel.innerHTML=`<div class="save-summary ${saved?'is-saved':failed||conflict?'is-warning':''}" role="status"><span class="save-state-symbol" aria-hidden="true">${saved?'✓':failed||conflict?'!':'…'}</span><div><h3>${title}</h3><p>${esc(description)}</p>${saved&&state.lastSavedAt?'<time>'+esc(new Date(state.lastSavedAt).toLocaleString('zh-CN',{hour12:false}))+'</time>':''}</div></div>
    ${pending&&!busy?`<p class="save-recovery-note">${!cloudLocalError&&state.backupAvailable?'未同步修改已保留在本标签页，关闭前请保存或下载备份。':'当前修改仍在页面中，请先导出备份。'}</p>`:''}
    ${state.backupError?'<p class="save-warning" role="alert">'+(saved?'云端内容已保存；本地恢复备份不可用。':'草稿备份失败，请下载备份后再关闭页面。')+'</p>':''}
    ${state.recovered&&pending?'<p class="save-recovery-note">已找回本标签页上次未同步的修改。</p>':''}
    <div class="save-panel-actions">${conflict?'<button class="button primary" id="resolve-cloud-conflict">处理冲突</button>':retryable?`<button class="button primary" id="retry-cloud-save" ${busy||retryCooling?'disabled':''}>${busy?'保存中…':retryCooling?'稍后重试':failed?'重试保存':'立即保存'}</button>`:''}<button class="button" id="export-cloud-draft">下载备份</button>${saved?'<button class="button primary" id="close-save-panel">完成</button>':''}</div>`;
  const current=()=>account?.subject===subject&&workspaceMode==='cloud'&&!activeRoom&&$('#modal').open&&panel.isConnected&&$('#save-panel')===panel;
  if(retryCooling)savePanelTimer=setTimeout(()=>{if(current())renderSavePanel();},Math.min(2147483647,error.retryAt-Date.now()+50));
  const retryButton=$('#retry-cloud-save');
  if(retryButton)retryButton.onclick=async()=>{
    if(!current()||savePanelBusy||!retryable||error?.retryAt>Date.now())return;
    const action={};savePanelAction=action;savePanelBusy=true;renderSavePanel();
    try{if(cloudLocalError&&!persist())throw cloudLocalError;await cloud.retry();}
    catch(error){if(current()&&savePanelAction===action&&!cloud.getError()&&!cloudLocalError)toast(error.message);}
    finally{if(current()&&savePanelAction===action){savePanelBusy=false;savePanelAction=null;renderSavePanel();}}
  };
  $('#export-cloud-draft').onclick=()=>{if(!current())return;exportCloudDraft();toast('备份已下载，可通过导入恢复为新副本');};
  if($('#close-save-panel'))$('#close-save-panel').onclick=()=>{if(current())closeModal();};
  if($('#resolve-cloud-conflict'))$('#resolve-cloud-conflict').onclick=()=>{if(!current())return;closeModal();showCloudConflict();};
}
function showCloudConflict() {
  const changes = cloudLocalError ? null : cloud.conflictChanges();
  const single = singleChangedDocument(changes);
  setWorkspaceLock(true, single ? '比较云端版本与未同步草稿' : '云端已有其他修改，请先备份未同步内容。');
  const overlay=$('#workspace-lock'),subject=account?.subject;
  const active=()=>account?.subject===subject&&workspaceMode==='cloud'&&!activeRoom;
  async function applyResolution(loaded) {
    if(identityTask)await identityTask;
    if(!active()||cloud.getRevision()!==loaded.revision)return;
    // A recovered conflict can appear before the initial route has run.
    dashboardReady=true;
    replaceWorkspace(loaded.workspace);setWorkspaceLock(false);renderCloudSaveStatus();
    if(loaded.copyId){
      switchDoc(loaded.copyId);
      toast('已打开草稿副本，云端原件已保留');
    }else toast('已载入最新云端版本，备份可导入为独立副本');
  }
  const backup=document.createElement('button');backup.id='download-conflict-backup';backup.className='button primary';backup.textContent='下载完整空间备份';
  const useRemote=document.createElement('button');useRemote.id='adopt-cloud-version';useRemote.className='button';useRemote.textContent='已下载备份，使用最新云端版本';useRemote.disabled=true;
  backup.onclick=()=>{if(!backup.isConnected||account?.subject!==subject||backup.disabled)return;exportCloudDraft();useRemote.disabled=false;};
  useRemote.onclick=async()=>{
    if(!useRemote.isConnected||useRemote.disabled||account?.subject!==subject)return;useRemote.disabled=true;backup.disabled=true;
    try{await applyResolution(await cloud.discardRecovery());}
    catch(error){if(account?.subject!==subject)return;const notice=document.createElement('p');notice.textContent=error.message;overlay.append(notice);useRemote.disabled=false;backup.disabled=false;}
  };
  let one;
  if (single) {
    one = document.createElement('button');
    one.id = 'download-conflict-document';
    one.className = 'button';
    one.textContent = '下载这张图的 JSON';
    backup.className = 'button';
    one.onclick = () => {
      if (account?.subject !== subject || !one.isConnected || backup.disabled || !cloud.getSaveState().conflict) return;
      download(new Blob([JSON.stringify(single)],{type:'application/json'}),'json',single.name+' · 未同步');
      useRemote.disabled = false;
    };
    overlay.append(one);
  }
  overlay.append(backup,useRemote);
  mountConflictReview({overlay,single,changes,one,backup,useRemote,
    remoteLabel:'云端版本', active,
    preview:()=>cloud.previewConflict(),
    save:async token=>applyResolution(await cloud.saveConflictCopy(token)),
  });
}
const templateStorage={
  getItem(key){return workspaceMode==='cloud'?JSON.stringify({version:1,templates:cloudTemplates}):null;},
  setItem(key,value){
    if(workspaceMode==='local'){localStorage.setItem(key,value);return;}
    const candidate=validateWorkspace({...workspaceSnapshot(),templates:JSON.parse(value).templates});
    cloud.enqueue(candidate);cloudTemplates=candidate.templates;
  }
};
function replaceWorkspace(next,{keepAiPanel=false}={}) {
  cloudLocalError=null;resetRoom();workspaceLibraryUI?.reset();collabLibraryUI?.reset();outlineUI?.reset();navigationUI?.reset();
  enhancedUI?.finishEdit(false,false);enhancedUI?.closeMenus();canvas.cancelAction();canvas.setFormatPainter(null);aiUI?.reset();templateUI?.reset();
  if(!keepAiPanel){if($('#modal').open)$('#modal').close();$('#modal-content').replaceChildren();}
  clipboard=null;histories.clear();fileFilters={query:'',kind:'all'};
  documents=clone(next.documents);
  currentId=next.currentId;doc=documents.find(d=>d.id===currentId)||documents[0]||createDiagram('blank');currentId=documents.some(d=>d.id===doc.id)?doc.id:null;
  resetDashboard();
  cloudTemplates=clone(next.templates||[]);history();canvas.setDocument(doc,{fit:true});canvas.setSelection();setLibrary(doc.kind);updateChrome();renderInspector();
  $('.local-note span').innerHTML=workspaceMode==='cloud'?'文件和模板仅当前账号可访问<br>云端保存，可导出备份':'内容仅保存在当前浏览器<br>定期导出 JSON 留份备份';
  accountUI?.update();
}
function readLocalWorkspace({includeTemplates=true}={}) {
  const raw=localStorage.getItem(KEY), data=raw?JSON.parse(raw):{version:1,documents:[],currentId:null};
  if(!Array.isArray(data.documents)||data.documents.length>200)throw new Error('本地文件格式无效，原数据已保留');
  const checked=data.documents.map(validateDiagram);
  if(new Set(checked.map(d=>d.id)).size!==checked.length)throw new Error('本地文件编号重复');
  return {version:1,documents:checked,currentId:data.currentId||null,templates:includeTemplates?createTemplateStore(localStorage).list():[]};
}
function accountForNavigation() {
  if(!account?.signInUrl)return account;
  return {...account,signInUrl:signInDestination(account.signInUrl,location.pathname+location.search+location.hash)};
}
function signInDestination(value,returnTo) {
  if(typeof value!=='string'||!value.trim())return '';
  try{
    const login=new URL(value,location.href);
    if(!['http:','https:'].includes(login.protocol)||login.username||login.password)return '';
    if(login.origin===location.origin&&['/auth','/signin-with-chatgpt'].includes(login.pathname))login.searchParams.set('return_to',returnTo);
    return login.origin===location.origin?login.pathname+login.search+login.hash:login.href;
  }catch{return '';}
}
async function signInForAi(draft) {
  const subject=account?.subject, signInUrl=account?.signInUrl, returnURL=new URL(location.href);
  if(!signInDestination(signInUrl,returnURL.pathname+returnURL.search+returnURL.hash)){toast('暂时无法获取登录地址，请刷新账号状态后重试。');return false;}
  if(!await flushBeforeLeaving()||subject!==account?.subject)return false;
  // Only the user's new-generation prompt may cross this explicit login boundary.
  // Current diagrams, selected nodes and AI proposals remain account-scoped.
  let stored=false;try{stored=storeAiSignInDraft(sessionStorage,draft);}catch{}
  if(draft?.mode==='generate'&&!stored){toast('暂时无法保留输入，请先复制你的文字后再登录。');return false;}
  if(stored)returnURL.searchParams.set('ai','resume');
  window.location.assign(signInDestination(signInUrl,returnURL.pathname+returnURL.search+returnURL.hash));return true;
}
function resumeAiAfterSignIn() {
  const url=new URL(location.href);if(url.searchParams.get('ai')!=='resume')return;
  url.searchParams.delete('ai');window.history.replaceState(null,'',url.pathname+url.search+url.hash);
  let draft=null;try{draft=consumeAiSignInDraft(sessionStorage);}catch{}
  if(account?.authenticated&&draft)aiUI.show('generate',draft);
}
async function fetchAccount() {
  const response=await fetch('/api/account',{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(15000)});
  const next=await response.json();if(response.status===401)return {authenticated:false,allowed:false,signInUrl:next.signInUrl||account?.signInUrl||'/auth'};if(!response.ok)throw new Error(next.error?.message||'暂时无法确认账号');
  if(typeof next.authenticated!=='boolean'||typeof next.allowed!=='boolean'||(next.authenticated&&typeof next.subject!=='string'))throw new Error('账号信息无效');
  if(next.signInUrl)next.signInUrl=signInDestination(next.signInUrl,location.pathname+location.search+location.hash);return next;
}
async function flushBeforeLeaving() {
  if(typeof outlineUI!=='undefined'&&outlineUI?.hasPending()&&await outlineUI.flush()===false)return false;
  if(workspaceLocked)return false;
  if(activeRoom){if(workspaceMode==='cloud')await cloud.retry();await leaveRoom({navigate:false,close:false});return true;}
  canvas.cancelAction();enhancedUI?.suspend();commit();
  if(workspaceMode==='cloud'){if(cloudLocalError&&!persist())throw cloudLocalError;await cloud.retry();return true;}
  return persist();
}
function exportWorkspace() {
  if(activeRoom){download(new Blob([serializeDiagram(roomRecovery||doc)],{type:'application/json'}),'json',(roomRecovery||doc).name+' · 协作备份');toast('已导出当前协作图备份；私人空间可返回后另行导出');return true;}
  canvas.cancelAction();enhancedUI?.suspend();commit();
  let templates=cloudTemplates, notice='已导出整个空间备份，包含文件与个人模板';
  if(workspaceMode==='local'){
    try{templates=createTemplateStore(localStorage).list();}
    catch{templates=[];notice='已备份当前全部文件；模板库无法读取。';try{const raw=localStorage.getItem(TEMPLATE_KEY);if(raw){download(new Blob([raw],{type:'application/json'}),'json','Flowline-原始模板恢复数据');notice+='原始模板数据已另行导出。';}}catch{notice+='模板原件仍保留在浏览器中。';}}
  }
  // Export current memory even when persistence failed; never substitute stale disk data.
  const snapshot={...workspaceSnapshot(),templates};
  download(new Blob([JSON.stringify(snapshot)],{type:'application/json'}),'json',`Flowline-${workspaceMode==='cloud'?'云端':'本地'}空间备份`);
  toast(notice);return true;
}
function importLocalWorkspace() {
  if(workspaceMode!=='cloud')throw new Error('请先进入私有云空间');
  const source=readLocalWorkspace();
  // Stable IDs make repeated migrations idempotent. Existing cloud versions win.
  const docs=source.documents.filter(d=>!documents.some(existing=>existing.id===d.id));
  const templates=source.templates.filter(t=>!cloudTemplates.some(existing=>existing.id===t.id));
  if(!docs.length&&!templates.length){toast('此浏览器的文件和模板已经迁入，未重复导入');return false;}
  const candidate=validateWorkspace({...workspaceSnapshot(),documents:[...documents,...docs],templates:[...cloudTemplates,...templates]});
  const sourceSubject=account.subject, sourceSnapshot=JSON.stringify(workspaceSnapshot());
  showModal(modalHeader('迁入本浏览器的文件', '本地原件会保留；已有同编号的云端文件不会被覆盖。')+`<div class="modal-body"><p>将向你的私有云空间添加 <strong>${docs.length} 份文件</strong>和 <strong>${templates.length} 个模板</strong>。</p><p class="muted">此操作会把上述内容上传并保存到当前登录账号。</p></div><div class="modal-footer"><button class="button" data-action="account">取消</button><button class="button primary" id="confirm-migrate">确认迁入云端</button></div>`,true);
  $('#confirm-migrate').onclick=async()=>{
    const button=$('#confirm-migrate');button.disabled=true;
    try {
      if(workspaceMode!=='cloud'||account?.subject!==sourceSubject||JSON.stringify(workspaceSnapshot())!==sourceSnapshot)throw new Error('当前空间已变化，请重新预览迁入内容');
      cloud.enqueue(candidate);documents=[...documents,...docs];cloudTemplates=[...cloudTemplates,...templates];
      await cloud.flush();if(button.isConnected)closeModal();toast(`已迁入 ${docs.length} 份文件和 ${templates.length} 个模板，本地原件保留`);
    } catch(error){toast(error.message);if(button.isConnected)button.disabled=false;}
  };return false;
}
function importWorkspaceBackup(value) {
  const existingTemplates=workspaceMode==='cloud'?cloudTemplates:createTemplateStore(localStorage).list();
  const plan=planBackupRestore(value,{...workspaceSnapshot(),templates:existingTemplates});
  const scope = dashboardScope();
  const mode=workspaceMode, subject=account?.subject, sourceSnapshot=JSON.stringify(workspaceSnapshot());
  const originalLocal=mode==='local'?{workspace:localStorage.getItem(KEY),templates:localStorage.getItem(TEMPLATE_KEY)}:null;
  const {button,busy}=mountBackupSelection(plan,{showModal,modalHeader});
  button.onclick=async()=>{
    if(button.disabled||!button.isConnected||!$('#modal').open)return;
    busy(true);
    try {
      if(mode!==workspaceMode||subject!==account?.subject||JSON.stringify(workspaceSnapshot())!==sourceSnapshot)throw new Error('空间已变化，请重新导入');
      const {copies,templates,candidate}=plan.prepare();
      const nextTemplates=[...existingTemplates,...templates];
      if(mode==='cloud'){
        if(workspaceLocked||activeRoom)throw new Error('请先返回私人工作区再导入');
        const error=cloud.getError();if(error)throw new Error(error.message);
        const previous=documents, staged=[...documents,...copies], clean=!cloudLocalError&&!cloud.hasPending();
        cloud.enqueue(candidate);documents=staged;cloudTemplates=nextTemplates;
        restoreLog.stage(scope, copies, templates); dashboardData.restoreError = '';
        const stagedSnapshot=clean&&JSON.stringify(workspaceSnapshot());
        try{await cloud.flush();}
        catch(error){
          // Only roll back this import on a confirmed non-write. The queue also
          // checks its revision and sequence, but unsaved input may still be in the UI.
          if(clean&&mode===workspaceMode&&subject===account?.subject&&!workspaceLocked&&!activeRoom&&
            documents===staged&&cloudTemplates===nextTemplates&&cloud.getError()?.discardable&&
            !cloudLocalError&&!enhancedUI?.hasPendingText?.()&&!outlineUI?.hasPending()&&
            JSON.stringify(workspaceSnapshot())===stagedSnapshot){
            restoreLog.cancel(scope);
            cloud.discardRejected();documents=previous;cloudTemplates=existingTemplates;
          }
          throw error;
        }
      } else {
        // Two legacy keys cannot commit atomically. Roll back both if either fails.
        const oldDocs=localStorage.getItem(KEY),oldTemplates=localStorage.getItem(TEMPLATE_KEY);
        if(storageBlocked||oldDocs!==originalLocal.workspace||oldTemplates!==originalLocal.templates)throw new Error('其他窗口已更新本地空间，请先备份当前内容并刷新后重新导入');
        try{localStorage.setItem(KEY,JSON.stringify(candidate));localStorage.setItem(TEMPLATE_KEY,JSON.stringify({version:1,templates:nextTemplates}));}
        catch(error){try{oldDocs===null?localStorage.removeItem(KEY):localStorage.setItem(KEY,oldDocs);oldTemplates===null?localStorage.removeItem(TEMPLATE_KEY):localStorage.setItem(TEMPLATE_KEY,oldTemplates);}catch{}throw error;}
        documents=[...documents,...copies];
        restoreLog.stage(scope, copies, templates);
      }
      if(mode!==workspaceMode||subject!==account?.subject)return;
      restoreLog.confirm(scope, candidate);
      if(button.isConnected)closeModal();
      if(homeVisible&&!workspaceLocked){
        dashboardUI.hide();dashboardUI.show('private');await refreshDashboard({readDocuments:false});
      }
      if (!homeVisible && scope === dashboardScope() && !workspaceLocked && !activeRoom && !$('#modal').open) {
        toast('备份已恢复为独立副本');
        const link = document.createElement('button');
        link.type = 'button'; link.className = 'restore-link'; link.textContent = '查看清单';
        link.onclick = () => { if (scope === dashboardScope()) showRestoreResults(); };
        $('#toast').append(link);
      }
    }catch(error){
      if(mode!==workspaceMode||subject!==account?.subject)return;
      if(homeVisible&&!workspaceLocked&&mode==='cloud'&&cloud.hasPending()&&cloud.getError()){
        if(button.isConnected)closeModal();
        if(cloud.getSaveState().conflict){showCloudConflict();return;}
        dashboardData.restoreError='恢复尚未确认，请刷新作品列表重试。'+error.message;dashboardUI.render();return;
      }
      toast(error.message);busy(false);
    }
  };
}
function installAccountPanel() {
  accountUI=installAccountUI({getAccount:accountForNavigation,getMode:()=>workspaceMode,getSaveState:()=>workspaceMode==='cloud'&&!activeRoom?{...cloud.getSaveState(),...(cloudLocalError?{backupAvailable:false,backupError:cloudLocalError.message}:{})}:null,showModal,closeModal,modalHeader,toast,
    hasPending:()=>!!collab?.hasPending()||(workspaceMode==='cloud'&&(cloud.hasPending()||!!cloudLocalError)),
    onImportLocal:importLocalWorkspace,onExportWorkspace:exportWorkspace,onConfigureModel:()=>configureModel(),
    onRetrySave:async()=>{if(activeRoom){await collab.retry();toast('协作内容已同步');}else{if(cloudLocalError&&!persist())throw cloudLocalError;await cloud.retry();toast('已保存到私有云空间');}return true;},
    onBeforeSignOut:flushBeforeLeaving,onSignedOut:subject=>{graphClipboard.clear(subject);clipboard=null;},onAccountRefresh:refreshAccount});accountUI.update();
}
async function initializeAccount() {
  if(!accountUI)installAccountPanel();
  try{await refreshAccount();}catch{ /* The locked retry view owns load failures. */ }
}
async function refreshAccount(options={}) {
  if(identityTask){if(typeof options.keepAiPanel==='function')identityOptions=options;return identityTask;}
  identityOptions=options;
  let reuseLoaded=false;
  identityTask=(async()=>{
    const old=account, wasCloud=workspaceMode==='cloud';
    // Locking makes focused controls inert. Commit their change events while
    // the editor still accepts input, before rechecking account ownership.
    if(!workspaceLocked&&enhancedUI?.hasPendingText?.())flushEditors();
    setWorkspaceLock(true);
    try {
      const next=await fetchAccount();
      if(old?.subject&&(!next.authenticated||next.subject!==old.subject)){graphClipboard.clear(old.subject);clipboard=null;}
      if(!next.authenticated||!next.allowed){
        const destination=signInDestination(next.signInUrl||'/auth',location.pathname+location.search+location.hash);
        const recovery=!next.authenticated||next.subject===old?.subject||next.subject===expiredAccountRecovery?.subject?captureExpiredAccountRecovery(old):null;
        account=next;expiredAccountRecovery=recovery;lostRoomRecovery=null;clearAccountWorkspace();
        if(recovery)showExpiredAccountRecovery(destination||'/auth',recovery);
        else if(!next.authenticated){setWorkspaceLock(true,'请先登录，正在打开登录页…');window.location.replace(destination||'/auth');}
        else showAccountRetry(next.role==='blocked'?'账号已停用，请联系管理员或重新登录。':'账号暂时无法使用，请刷新状态后重试。');
        return account;
      }
      if(expiredAccountRecovery&&expiredAccountRecovery.subject!==next.subject)expiredAccountRecovery=null;
      if(expiredAccountRecovery){
        // Finish capturing the old editing state once, before any workspace load
        // or reset. Later identity checks must not replace it with the locked UI.
        expiredAccountRecovery=captureExpiredAccountRecovery(old)||expiredAccountRecovery;
        account=next;lostRoomRecovery=null;clearAccountWorkspace();
        showExpiredAccountRecovery(signInDestination(next.signInUrl||'/auth',location.pathname+location.search+location.hash)||'/auth',expiredAccountRecovery);return account;
      }
      const differentAccount=old?.subject!==next.subject;
      const changed=differentAccount||old?.allowed!==next.allowed||!wasCloud||cloud.getRevision()===null;
      if(changed){
        // A new login must never inherit in-memory documents, templates or AI drafts.
        // Keep an explicitly refreshed pending user's input until cloud loading
        // succeeds, so a failed load still has a usable dialog and retry action.
        const keepAiPanel=()=>old?.subject===next.subject&&old?.role==='pending'&&!old?.allowed&&next.allowed&&typeof identityOptions?.keepAiPanel==='function'&&identityOptions.keepAiPanel()===true;
        if(!keepAiPanel())aiUI?.reset();
        if(lostRoomRecovery?.subject!==next.subject)lostRoomRecovery=null;
        if(typeof advancedUI!=='undefined')advancedUI?.reset();modelSettingsUI?.reset();workspaceLibraryUI?.reset();collabLibraryUI?.reset();outlineUI?.reset();navigationUI?.reset();
        cloud.reset();
        // Clear the previous identity before awaiting the next account's files.
        // A failed load must never leave somebody else's workspace on screen.
        if(differentAccount){account=next;workspaceMode='cloud';replaceWorkspace({version:1,documents:[],currentId:null,templates:[]});}
        const loaded=await cloud.load(next);const keepPanel=keepAiPanel();account=next;workspaceMode='cloud';replaceWorkspace(loaded.workspace,{keepAiPanel:keepPanel});renderCloudSaveStatus();
        // Fresh entry only. Recovered drafts and all subsequent visits recheck the server.
        reuseLoaded=!dashboardReady&&!loaded.recovery?.recovered&&!loaded.recovery?.conflict&&!cloud.hasPending();
      }
      account=next;if(lostRoomRecovery?.subject!==next.subject)lostRoomRecovery=null;
      if(!roomOpening)setWorkspaceLock(false);collab?.resume();updateRecoveryEntry();accountUI?.update();return account;
    } catch(error){
      showAccountRetry('暂时无法读取账号或作品。恢复连接后重试。');
      throw error;
    } finally{identityTask=null;identityOptions=null;if(dashboardReady&&homeVisible&&!workspaceLocked)refreshDashboard().catch(()=>{});}
  })();
  const result=await identityTask;
  if(result?.authenticated&&result.allowed&&!workspaceLocked&&!dashboardReady){await routeDashboard({initial:true,reuseLoaded});resumeAiAfterSignIn();}
  return result;
}
function clearAccountWorkspace() {
  if(typeof advancedUI!=='undefined')advancedUI?.reset();modelSettingsUI?.reset();
  cloud.reset();workspaceMode='cloud';replaceWorkspace({version:1,documents:[],currentId:null,templates:[]});
}
function showAccountRetry(message) {
  const destination=signInDestination(account?.signInUrl||'/auth',location.pathname+location.search+location.hash);
  if(expiredAccountRecovery&&(!account?.authenticated||account.subject===expiredAccountRecovery.subject&&!account.allowed))return showExpiredAccountRecovery(destination||'/auth',expiredAccountRecovery);
  setWorkspaceLock(true,message);
  const retry=document.createElement('button');retry.className='button primary';retry.textContent='重新确认账号';
  retry.onclick=()=>refreshAccount().catch(()=>{});$('#workspace-lock').append(retry);
  const login=document.createElement('a');login.className='button';login.textContent='重新登录';login.href=destination||'/auth';$('#workspace-lock').append(login);
}
function captureExpiredAccountRecovery(previous) {
  const subject=previous?.subject||expiredAccountRecovery?.subject;if(!subject)return null;
  const recovery=expiredAccountRecovery?.subject===subject?expiredAccountRecovery:{subject,workspace:null,diagram:null,downloaded:false};
  if(recovery.captured)return recovery;
  const retain=(key,value)=>{if(value&&JSON.stringify(recovery[key])!==JSON.stringify(value)){recovery[key]=clone(value);recovery.downloaded=false;}};
  if(lostRoomRecovery?.subject===subject)retain('diagram',lostRoomRecovery.diagram);
  if(activeRoom){
    const draft=captureRoomDraft();
    if(roomRecovery||collab?.hasPending()||roomBaseline&&JSON.stringify(draft)!==JSON.stringify(roomBaseline))retain('diagram',roomRecovery||draft);
  }else if(previous?.authenticated&&previous.allowed&&workspaceMode==='cloud'){
    const draft=captureRoomDraft(),uncommitted=JSON.stringify(draft)!==JSON.stringify(doc);
    if(recovery.workspace||cloudLocalError||cloud.hasPending()||uncommitted){
      const workspace=clone(workspaceSnapshot());
      workspace.documents=workspace.documents.map(item=>item.id===draft.id?draft:item);
      retain('workspace',workspace);
    }
  }
  if(previous?.authenticated&&previous.allowed)retain('aiText',aiUI?.getDraftBackup?.());
  return recovery.workspace||recovery.diagram||recovery.aiText?recovery:null;
}
function showExpiredAccountRecovery(destination,recovery) {
  recovery.captured=true;
  recovery.destination ||= destination;
  const current=()=>expiredAccountRecovery===recovery&&(!account?.authenticated||account.subject===recovery.subject);
  setWorkspaceLock(true,'登录状态已变化，有修改尚未同步。请先下载备份，再重新登录。');
  const backup=document.createElement('button');backup.className='button primary';backup.textContent='下载未同步修改备份';
  const login=document.createElement('button');login.className='button';login.textContent='重新登录';login.disabled=!recovery.downloaded;
  backup.onclick=()=>{
    if(!current())return;
    try{
      if(recovery.workspace)download(new Blob([JSON.stringify(recovery.workspace)],{type:'application/json'}),'json','Flowline-未同步作品备份');
      if(recovery.diagram)download(new Blob([serializeDiagram(recovery.diagram)],{type:'application/json'}),'json',recovery.diagram.name+' · 未同步协作草稿');
      if(recovery.aiText)download(new Blob([recovery.aiText],{type:'text/plain;charset=utf-8'}),'txt','Flowline-AI输入备份');
      recovery.downloaded=true;login.disabled=false;backup.textContent='再次下载备份';
    }catch{backup.textContent='下载未完成，点击重试';}
  };
  login.onclick=()=>{if(!current()||!recovery.downloaded)return;expiredAccountRecovery=null;window.location.replace(recovery.destination);};
  $('#workspace-lock').append(backup,login);
}
window.addEventListener('beforeunload',event=>{if((typeof enhancedUI!=='undefined'&&enhancedUI?.hasPendingText?.())||(typeof outlineUI!=='undefined'&&outlineUI?.hasPending())||collab?.hasPending()||roomRecovery||lostRoomRecovery||(expiredAccountRecovery&&!expiredAccountRecovery.downloaded)||(workspaceMode==='cloud'&&(cloud.hasPending()||!!cloudLocalError))){event.preventDefault();event.returnValue='';}});
window.addEventListener('online',()=>{if(workspaceMode==='cloud'&&!workspaceLocked&&cloud.hasPending())cloud.retry().catch(()=>{});});
window.addEventListener('focus',()=>{if(account)refreshAccount().catch(()=>{});});
document.addEventListener('visibilitychange',()=>{
  if((workspaceMode==='cloud'||activeRoom)&&document.hidden){flushEditors();collab?.pause();setWorkspaceLock(true,'返回后将确认账号…');}
  else if(!document.hidden&&account)refreshAccount().catch(()=>{});
});

// Collaboration is a separate editing context: private workspace arrays never
// contain a room document, including during save, export, or account switches.
function updateRecoveryEntry(){const button=$('[data-action="recover-collab"]');if(button)button.hidden=!lostRoomRecovery||lostRoomRecovery.subject!==account?.subject;}
function showLostRoomRecovery(){
  if(!lostRoomRecovery||lostRoomRecovery.subject!==account?.subject)return;
  showModal(modalHeader('未同步协作草稿','访问权限已变化，草稿只保留在当前会话；导出后可重新导入编辑。')+'<div class="modal-body"><p>原协作文件不会继续上传。先导出这份修改，避免关闭页面后丢失。</p></div><div class="modal-footer"><button class="button primary" id="export-lost-room">导出未同步草稿</button></div>',true);
  $('#export-lost-room').onclick=()=>{if(lostRoomRecovery?.subject!==account?.subject)return;const draft=lostRoomRecovery.diagram;download(new Blob([serializeDiagram(draft)],{type:'application/json'}),'json',draft.name+' · 未同步草稿');lostRoomRecovery=null;updateRecoveryEntry();closeModal();toast('已导出草稿，可从导入继续编辑');};
}
function canEdit() {return !homeVisible&&!workspaceLocked&&(!activeRoom||(['owner','editor'].includes(activeRoom.role)&&!collab?.isHistoryBusy()&&!collab?.isSnapshotBusy?.()));}
function applyRoomReadOnly() {
  const readOnly=!canEdit();canvas.setReadOnly(readOnly);
  $('.local-note span').innerHTML=activeRoom?'协作副本仅授权成员可访问<br>私人原件保持独立':workspaceMode==='cloud'?'文件和模板仅当前账号可访问<br>云端保存，可导出备份':'内容仅保存在当前浏览器<br>定期导出 JSON 留份备份';
  document.body.classList.toggle('collab-readonly',readOnly);
  $('#document-name').disabled=readOnly;
  $$('#inspector-content input,#inspector-content textarea,#inspector-content select,#inspector-content button,[data-shape],[data-edge-preset],[data-action="format-painter"],[data-action="arrange"],[data-action="child"],[data-action="sibling"],[data-action="layout"],[data-tool="connect"]').forEach(el=>{el.disabled=readOnly;});
  renderToolState();
  if(readOnly)$$('[data-action="delete"],[data-action="duplicate"],[data-action="undo"],[data-action="redo"]').forEach(el=>el.disabled=true);
}
function captureRoomDraft() {
  canvas.cancelAction();const draft=enhancedUI?.getDraft?.()||clone(doc), field=document.activeElement;
  if(field?.matches?.('#document-name'))draft.name=field.value.trim()||'未命名文件';
  if(field?.closest?.('#inspector-content')){
    const prop=field.dataset?.prop||field.dataset?.edgeProp, ids=new Set(field.dataset?.edgeProp?canvas.getSelection().edges:canvas.getSelection().nodes);
    if(prop){let value=field.value;if(['x','y','w','h','fontSize','lineWidth'].includes(prop))value=Number(value);if(prop==='bold')value=value==='true';(field.dataset?.edgeProp?draft.edges:draft.nodes).filter(item=>ids.has(item.id)).forEach(item=>item[prop]=value);}
  }
  try{return validateDiagram(draft);}catch{return clone(doc);}
}
function commitRoom() {
  if(!activeRoom||!roomBaseline)return false;
  if(JSON.stringify(doc)===JSON.stringify(roomBaseline))return true;
  if(!canEdit()){doc=clone(roomBaseline);canvas.setDocument(doc);toast('当前协作图为只读');return false;}
  const draft=clone(doc);
  try{collab.commit(roomBaseline,draft);roomRecovery=null;updateChrome();return true;}
  catch(error){roomRecovery=draft;doc=collab.getDoc()||clone(roomBaseline);roomBaseline=clone(doc);canvas.setDocument(doc);toast(error.message+'；可在协作详情导出未提交草稿');collabUI?.update();return false;}
}
function resetRoom() {
  if(typeof collabLibraryUI!=='undefined')collabLibraryUI?.reset();collab?.reset();collabUI?.reset();activeRoom=null;roomOpening=null;roomBaseline=null;privateDocId=null;roomRecovery=null;receivingRoom=false;canvas.setReadOnly(false);
}
function returnToPrivate({navigate=true}={}) {
  const id=privateDocId;resetRoom();doc=documents.find(item=>item.id===id)||documents[0]||createDiagram('blank');
  history();canvas.setDocument(doc,{fit:true});canvas.setSelection();setLibrary(doc.kind);updateChrome();renderInspector();
  if(navigate){if(documents.length)enterEditor();else{setHomeChrome(true);writeViewRoute('home');dashboardUI?.show();refreshDashboard().catch(()=>{});}}
  $('#save-status').textContent=workspaceMode==='cloud'?(cloud.hasPending()?'私有文件有修改待保存':'已保存到私有云空间'):'已保存到此浏览器';
}
async function leaveRoom({recover=false,navigate=true,close=true}={}) {
  if(!activeRoom)return true;
  canvas.cancelAction();enhancedUI?.suspend();commitRoom();
  if(!recover){if(roomRecovery)throw new Error('有未提交草稿，请先在协作详情导出或保存私人副本');await collab.flush();}
  returnToPrivate({navigate});if(close)closeModal();return true;
}
async function openRoom(id) {
  if(!account?.allowed)throw new Error('请先登录可用账号，再打开协作作品');
  if(activeRoom?.id===id){enterEditor();closeModal();return true;}
  const subject=account.subject;
  if(!await flushBeforeLeaving())throw new Error('请先保存当前文件');
  if(account?.subject!==subject||!account.allowed||workspaceLocked)return false;
  const opening={id,subject};roomOpening=opening;
  const current=()=>roomOpening===opening&&account?.subject===subject&&activeRoom?.id===id;
  let releaseLock=false;
  privateDocId=doc.id;activeRoom={id,name:'协作图',role:'viewer',peers:[],syncState:'loading'};
  setWorkspaceLock(true,'正在读取协作图…');
  try{
    const loaded=await collab.load(id);if(!current())return false;activeRoom={...activeRoom,...loaded.room};doc=loaded.diagram;roomBaseline=clone(doc);
    enterEditor();canvas.setDocument(doc,{fit:true});canvas.setSelection();setLibrary(doc.kind);closeModal();updateChrome();renderInspector();return true;
  }catch(error){if(!current())return false;returnToPrivate();releaseLock=true;throw error;}
  finally{if(current()){roomOpening=null;releaseLock=true;}if(releaseLock&&!identityTask&&account?.subject===subject)setWorkspaceLock(false);}
}
async function createRoom({name}={}) {
  if(activeRoom)throw new Error('请先返回私人文件');
  if(!account?.allowed)throw new Error('请先登录有权限的账号');
  if(!await flushBeforeLeaving())throw new Error('请先保存当前文件');
  const subject=account.subject, diagram=clone(doc);diagram.name=String(name||doc.name+' · 协作').trim().slice(0,120);
  const response=await fetch('/api/collab/rooms',{method:'POST',credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Flowline-Workspace-Owner':subject},body:JSON.stringify({diagram})});
  const result=await response.json();if(!response.ok)throw new Error(result.error?.message||'创建协作图失败');
  if(account?.subject!==subject)throw new Error('账号已切换，请在对应账号的协作列表中查看新文件');
  if(!result.room?.id)throw new Error('创建结果无效，请先刷新协作列表确认');
  if(!await openRoom(result.room.id))return false;collabUI.show('members');return true;
}
async function recoverRoomCopy() {
  const draft=clone(roomRecovery||doc);
  if(documents.length>=200)throw new Error('私人文件数量已达上限，请先导出 JSON');
  draft.name=draft.name.slice(0,100)+' · 私人副本';
  // Persist the recovery before discarding any unsent room state.
  const copy=instantiateTemplate(draft), previous=workspaceSnapshot();
  const candidate=validateWorkspace({...previous,currentId:copy.id,documents:[...documents,copy]});
  if(workspaceMode==='cloud'){cloud.enqueue(candidate);await cloud.flush();}
  else {if(storageBlocked)throw new Error('本地空间不可写，请先导出 JSON');localStorage.setItem(KEY,JSON.stringify(candidate));}
  documents=candidate.documents;privateDocId=copy.id;returnToPrivate();closeModal();toast('已保存独立的私人副本');return true;
}
function installCollaboration() {
  collab=createCollabClient({getAccount:()=>account,
    canApplyRemote:()=>!workspaceLocked&&!document.hidden&&!canvas.action&&!$('#modal').open&&!$('#inline-editor')&&!document.activeElement?.closest?.('#document-name,#inspector-content input,#inspector-content textarea,#inspector-content select'),
    onDocument(next,{reason}){
      if(!activeRoom)return;if(reason==='snapshot-applied'||reason==='snapshot-conflict')roomRecovery=null;doc=next;roomBaseline=clone(next);activeRoom.name=next.name;if(reason==='history-conflict')toast('本次撤销已取消，其他成员的修改已保留；撤销历史已重置');
      receivingRoom=true;try{canvas.setDocument(doc);updateChrome();if(!document.activeElement?.closest?.('#inspector-content'))renderInspector();}finally{receivingRoom=false;}
    },
    onStatus(state,message,error){if(!activeRoom)return;activeRoom.syncState=state;activeRoom.error=error||null;activeRoom.syncMessage=message;renderEditingStatus();$('#save-status').classList.toggle('save-error',['error','reconnecting'].includes(state));updateChrome();},
    onPresence(peers){if(activeRoom){activeRoom.peers=peers;collabUI?.update();}},
    onRole(role,room){if(!activeRoom)return;if(role==='viewer'&&activeRoom.role!=='viewer'){const draft=captureRoomDraft();if(JSON.stringify(draft)!==JSON.stringify(roomBaseline))roomRecovery=draft;enhancedUI?.finishEdit(false,false);}Object.assign(activeRoom,room);applyRoomReadOnly();collabUI?.update();},
    onAccessLost(error,recovery){
      const subject=recovery?.subject||account?.subject, draft=activeRoom?captureRoomDraft():recovery?.diagram;
      const uncommitted=draft&&roomBaseline&&JSON.stringify(draft)!==JSON.stringify(roomBaseline);
      if(recovery?.hasPending||roomRecovery||uncommitted)lostRoomRecovery={subject,diagram:clone(uncommitted?draft:roomRecovery||recovery.diagram)};
      if(activeRoom)returnToPrivate();setWorkspaceLock(true,'正在确认账号，已暂停协作访问…');
      queueMicrotask(async()=>{try{await refreshAccount();if(lostRoomRecovery?.subject===account?.subject)showLostRoomRecovery();else toast(error.message);}catch{ /* Locked until identity is confirmed; recovery remains memory-only. */ }});
    }
  });
  collabUI=installCollabUI({getAccount:()=>account,getRoomState:()=>activeRoom?{...activeRoom,hasPending:!!roomRecovery||collab.hasPending(),error:roomRecovery?'有未提交草稿，请导出或保存私人副本':activeRoom.error}:null,getDoc:()=>doc,showModal,closeModal,modalHeader,toast,
    onHistory:()=>collabLibraryUI.show('history'),onTrash:()=>collabLibraryUI.show('trash'),onDelete:()=>collabLibraryUI.show('delete'),
    onCreate:createRoom,onOpen:openRoom,onLeave:()=>leaveRoom(),onRetry:()=>collab.retry(),onRecoverCopy:recoverRoomCopy,
    onExportRecovery:()=>{download(new Blob([serializeDiagram(roomRecovery||doc)],{type:'application/json'}),'json',(roomRecovery||doc).name+' · 协作备份');toast('已导出当前协作内容');},onOpenAccount:()=>accountUI.show()});
  $('#modal').addEventListener('close',()=>queueMicrotask(()=>collab.drainRemote()));
  document.addEventListener('focusout',()=>queueMicrotask(()=>{try{collab.drainRemote();}catch(error){toast(error.message);}}));
}

async function importExternalDocuments(values,{preserveElementIds=false}={}){
  if(activeRoom||workspaceLocked)throw new Error('请先返回私人工作区再导入');
  const copies=values.map(value=>{
    const diagram=validateDiagram(value);
    return preserveElementIds?{...diagram,id:uid(),updatedAt:new Date().toISOString()}:instantiateTemplate(diagram);
  });
  const old=documents,previous=doc,scope=dashboardScope(),fromDashboard=homeVisible;
  const clean=workspaceMode==='cloud'&&!cloudLocalError&&!cloud.hasPending();
  const candidate={...workspaceSnapshot(),documents:[...documents,...copies],currentId:copies[0].id};
  // enqueue validates the entire candidate synchronously, before switching files.
  if(workspaceMode==='cloud'){
    const error=cloud.getError();if(error)throw new Error(error.message);
    cloud.enqueue(candidate);cloudLocalError=null;
  }else validateWorkspace(candidate);
  documents=candidate.documents;doc=copies[0];
  if(workspaceMode==='local'&&!persist()){documents=old;doc=previous;throw new Error('导入未能保存，请先导出备份并检查存储容量');}
  const showCurrent=()=>{enterEditor();history();canvas.setDocument(doc,{fit:true});canvas.setSelection();setLibrary(doc.kind);updateChrome();renderInspector();};
  showCurrent();
  if(workspaceMode==='cloud'){
    try{await cloud.flush();}
    catch(error){
      // Only a definitive rejection can roll back an otherwise clean import.
      // On uncertain delivery, or if the user edited again, preserve the draft.
      if(clean&&scope===dashboardScope()&&!workspaceLocked&&!homeVisible&&!activeRoom&&
        documents===candidate.documents&&doc===copies[0]&&cloud.getError()?.discardable&&
        !cloudLocalError&&!enhancedUI?.hasPendingText?.()&&!outlineUI?.hasPending()&&JSON.stringify(doc)===history().snapshot){
        cloud.discardRejected();histories.delete(doc.id);documents=old;doc=previous;
        if(fromDashboard){
          history();canvas.setDocument(doc);updateChrome();setHomeChrome(true);
          writeViewRoute('home',null,{replace:true});dashboardUI.show('private');
        }else showCurrent();
      }
      throw error;
    }
    assertDashboardScope(scope);
  }
  if(fromDashboard&&copies.length>1&&doc===copies[0]&&!activeRoom)await showDashboard('private',{replace:true,skipFlush:true});
  return true;
}

function renderEditingStatus(){
  if(!activeRoom)return renderCloudSaveStatus();
  const pending=enhancedUI?.hasPendingText?.()&&!['error','reconnecting'].includes(activeRoom.syncState);
  const label=pending?'编辑中，尚未同步':activeRoom.syncMessage||'正在确认同步状态';
  $('#save-status').textContent=label;$('#save-status').title=label;
}
enhancedUI=installEnhancements({canvas,onEditingChange:renderEditingStatus,getDoc:()=>doc,getRoom:()=>activeRoom,applyRoomMindChange,commit,toast,actions,copySelection,pasteSelection,getStructureState:()=>advancedUI?.structureState()||{},icon});
templateUI=installTemplatePicker({storage:templateStorage,getLocation:()=>workspaceMode==='cloud'?'当前账号的云端空间':'此浏览器',getDoc:()=>doc,onCreate:createDashboardDocument,showModal,modalHeader,preview,icon,toast});
function configureModel(options={}) {canvas.cancelAction();enhancedUI?.suspend();commit();modelSettingsUI.show(options);}
modelSettingsUI=installModelSettingsUI({getAccount:()=>account,showModal,modalHeader,closeModal,toast});
aiUI=installAiPanel({getAccount:()=>account,onSignIn:signInForAi,onAccountRefresh:refreshAccount,onOpenAccount:()=>accountUI.show(),onConfigureModel:configureModel,getDoc:()=>doc,getSelection:()=>canvas.getSelection(),onCreate:createDashboardDocument,onApply:(next,snapshot)=>{if(!canEdit()){toast('当前协作图只有查看权限，请保存为新文件');return false;}return applyAiDiagram(next,snapshot);},showModal,modalHeader,preview,icon,toast});
installCollaboration();
navigationUI=installDiagramNavigation({canvas,getDocument:()=>doc,getScope:()=>`${account?.subject||'browser-local'}:${workspaceMode}:${activeRoom?'room:'+activeRoom.id:'doc:'+doc.id}`,beforeNavigate:async()=>{if(await outlineUI?.flush()===false)return false;flushEditors();return true;},onStatus:toast});
outlineUI=installOutlineUI({getDocument:()=>doc,getSelection:()=>canvas.getSelection(),canEdit,apply:(next,base)=>applyDocumentChange(next,base),focusNode:id=>navigationUI.focusNode(id),toast});
workspaceLibraryUI=installWorkspaceLibraryUI({getContext:()=>({subject:account?.subject,id:doc.id,room:!!activeRoom,available:workspaceMode==='cloud'&&!activeRoom&&!!cloud.getCapabilities?.().history}),getDocument:()=>doc,
  flush:async()=>{if(await outlineUI?.flush()===false)throw new Error('大纲修改尚未应用，请先处理大纲中的提示');flushEditors();if(cloudLocalError&&!persist())throw cloudLocalError;await cloud.flush();},
  applyVersion:async(next,base)=>{const applied=await applyDocumentChange(next,base,{message:'正在保存恢复后的版本…',fit:true});if(applied)await cloud.flush();return applied;},restoreFile:restoreDeletedFile,showModal,modalHeader,closeModal,toast});
collabLibraryUI=installCollabLibraryUI({getAccount:()=>account,getRoom:()=>activeRoom,showModal,modalHeader,closeModal,toast,openRoom,
  prepare:async()=>{if(await outlineUI?.flush()===false)throw new Error('请先处理大纲中的未应用修改');flushEditors();if(roomRecovery)throw new Error('有未提交草稿，请先保存私人副本或导出备份');return collab.prepareVersionRestore();},
  restoreVersion:async(base,next)=>{if(!canEdit())throw new Error('当前仅可查看协作图');if(await outlineUI?.flush()===false)throw new Error('请先处理大纲中的未应用修改');flushEditors();if(roomRecovery)throw new Error('有未提交草稿，请先保留副本');await collab.restoreVersion(base.diagram,next,{revision:base.revision,generation:base.generation});canvas.setDocument(doc,{fit:true});updateChrome();return true;},
  deleteRoom:async(base)=>{
    const id=activeRoom?.id,subject=account?.subject;if(!id||activeRoom.role!=='owner')throw new Error('只有所有者可以删除协作文件');
    if(await outlineUI?.flush()===false)throw new Error('请先处理大纲中的未应用修改');flushEditors();if(roomRecovery)throw new Error('有未提交草稿，请先保留副本');await collab.flush();
    if(id!==activeRoom?.id||subject!==account?.subject)throw new Error('当前文件或账号已改变');
    if(JSON.stringify(collab.getDoc())!==JSON.stringify(base.diagram))throw new Error('协作图已有新修改，请刷新预览后再删除');
    collab.pause();
    try{
      const response=await fetch('/api/collab/rooms/'+encodeURIComponent(id),{method:'DELETE',credentials:'same-origin',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-Flowline-Workspace-Owner':subject},body:JSON.stringify({expectedRevision:base.revision,expectedGeneration:base.generation})});
      const result=await response.json();if(!response.ok)throw new Error(result.error?.message||'删除未确认，请刷新列表后确认');
      if(subject===account?.subject&&id===activeRoom?.id){returnToPrivate();closeModal();}return true;
    }finally{if(subject===account?.subject&&id===activeRoom?.id)collab.resume();}
  }});
advancedUI=installAdvancedTools({canvas,getDocument:()=>doc,getScope:()=>`${account?.subject||'local'}:${workspaceMode}:${homeVisible?'dashboard':activeRoom?.id||doc.id}`,canEdit,
  prepare:async()=>{if(await outlineUI?.flush()===false)throw new Error('请先处理未保存的大纲修改');flushEditors();},apply:applyDocumentChange,importDocuments:importExternalDocuments,showModal,closeModal,modalHeader,icon,toast});
for(const operation of ['group','ungroup','lock','unlock','detach'])actions[operation]=()=>advancedUI.runStructure(operation);
actions['toggle-lock']=()=>{const state=advancedUI.structureState();return advancedUI.runStructure(state.unlock&&!state.lock?'unlock':'lock');};
installDashboard();
setLibrary(doc.kind);if(loadNotice)toast(loadNotice);
initializeAccount();
