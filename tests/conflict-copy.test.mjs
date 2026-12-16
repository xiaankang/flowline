import test from 'node:test';
import assert from 'node:assert/strict';
import { createCloudWorkspace } from '../dist/cloud-workspace.js';
import { packDraftRecord, unpackDraftRecord } from '../dist/cloud-draft-store.js';
import { describeConflict, prepareConflictCopy } from '../dist/conflict-copy.js';
import { createDiagram,createNode,clone } from '../dist/model.js';
import { validateWorkspace } from '../dist/workspace-schema.js';

const owner={authenticated:true,allowed:true,role:'member',subject:'creator'};
const fail=(status,code)=>Response.json({error:{code}},{status});

async function scenario(t) {
  const doc=createDiagram('blank');
  doc.nodes=[createNode('rect',20,10,{label:'初稿'})];
  const base=validateWorkspace({version:1,currentId:doc.id,documents:[doc,createDiagram('blank')],templates:[]});
  const local=clone(base),remote=clone(base);
  local.documents[0].nodes[0].label='我的版本';
  remote.documents[0].nodes[0].label='另一窗口';
  remote.documents[1].name='同伴的新改动';
  const h={base,remote,local,revision:2,requests:[],lost:[],row:null};
  const store={
    read:()=>h.row&&unpackDraftRecord(h.row),
    async writeSnapshot(subject,record,encode){assert.equal(subject,owner.subject);if(h.noSpace)return false;h.row=packDraftRecord(record,encode);return true;},
    remove(){h.row=null;return true;},
  };
  const client=()=>createCloudWorkspace({debounceMs:60000,autoRetryDelays:[],draftStore:store,
    onIdentityLost:(error,snapshot)=>h.lost.push(snapshot),
    fetchImpl:async(url,options)=>{
      if(h.expired)return fail(409,'account_changed');
      if(options.method==='GET')return Response.json({workspace:h.remote,revision:h.revision});
      const body=JSON.parse(options.body);
      h.requests.push(body);
      if(h.pause)await h.pause.promise;
      if(body.expectedRevision!==h.revision)return fail(409,'revision_conflict');
      if(h.before)throw new Error('offline');
      h.remote=body.workspace;h.revision++;
      if(h.after)throw new Error('reply lost');
      return Response.json({workspace:h.remote,revision:h.revision});
    }});
  h.reload=async()=>{h.cloud?.reset();h.cloud=client();await h.cloud.load(owner);};
  h.remote=base;await h.reload();t.after(()=>h.cloud.reset());
  h.cloud.enqueue(local);h.revision++;h.remote=remote;
  await assert.rejects(h.cloud.flush(),{code:'revision_conflict'});
  await h.cloud.awaitBackup();h.requests.length=0;
  return h;
}

test('副本来自隔离的冲突快照，保留其他作品、原件和图形编号，拒绝重复点击',async t=>{
  const h=await scenario(t),c=h.cloud, review=await c.previewConflict();
  const original=clone(h.remote);
  review.original.name='伪造原件'; review.draft.nodes[0].label='伪造副本';
  h.pause=Promise.withResolvers();
  const writing=c.saveConflictCopy(review.token);
  await assert.rejects(c.saveConflictCopy(review.token),{code:'save_in_progress'});
  await assert.rejects(c.discardRecovery(),{code:'save_in_progress'});
  h.pause.resolve();
  const saved=await writing;
  assert.equal(h.requests.length,1);assert.equal(h.requests[0].expectedRevision,3);
  assert.deepEqual(saved.workspace.documents.slice(0,2),original.documents);
  assert.deepEqual(saved.workspace.documents[2].nodes,h.local.documents[0].nodes);
  assert.equal(saved.workspace.documents[2].id,saved.copyId);
  assert.notEqual(saved.copyId,h.local.documents[0].id);
  assert.match(saved.workspace.documents[2].name,/草稿副本/);
  assert.equal(c.hasPending(),false);assert.equal(h.row,null);
  await assert.rejects(c.saveConflictCopy(review.token),{code:'review_expired'});
});

test('重新预览使旧按钮失效，预览后再写入必须按最新版本核对',async t=>{
  const h=await scenario(t),c=h.cloud;
  const first=await c.previewConflict(),second=await c.previewConflict();
  await assert.rejects(c.saveConflictCopy(first.token),{code:'review_expired'});
  h.remote.documents[0].name='预览后又改名';h.revision++;
  await assert.rejects(c.saveConflictCopy(second.token),{code:'review_expired'});
  assert.deepEqual(c.getRecovery(),h.local);
  const third=await c.previewConflict();
  assert.equal(third.original.name,'预览后又改名');
  const saved=await c.saveConflictCopy(third.token);
  assert.equal(saved.workspace.documents[0].name,'预览后又改名');
  assert.equal(saved.workspace.documents.length,3);
});

for(const stage of ['before','after']) test('响应中断后刷新再核对只保留一个副本 '+stage,async t=>{
  const h=await scenario(t);
  h[stage]=true;
  const review=await h.cloud.previewConflict();
  await assert.rejects(h.cloud.saveConflictCopy(review.token));
  const id=h.requests[0].workspace.documents[2].id;
  assert.deepEqual(h.cloud.getRecovery(),h.local);
  assert.equal(unpackDraftRecord(h.row).copyAttempt.id,id);
  await h.reload(); h[stage]=false;
  assert.equal(h.cloud.getSaveState().conflict,true);
  const next=await h.cloud.previewConflict();
  assert.equal(next.exists,stage==='after');
  const saved=await h.cloud.saveConflictCopy(next.token);
  assert.equal(h.requests.length,stage==='after'?1:2);
  assert.equal(saved.copyId,id);assert.equal(h.remote.documents.length,3);
  assert.equal(h.row,null);
});

test('未确认的副本被同伴改动后保持冲突，不覆盖，不再重复创建',async t=>{
  const h=await scenario(t), c=h.cloud;
  h.after=true;await assert.rejects(c.saveConflictCopy((await c.previewConflict()).token));
  h.remote.documents.at(-1).name='请保留';h.revision++;
  const view=await c.previewConflict();
  assert.match(view.blocked,/已有更改/);
  await assert.rejects(c.saveConflictCopy(view.token));
  assert.equal(h.requests.length,1);assert.equal(h.remote.documents.at(-1).name,'请保留');
  assert.deepEqual(c.getRecovery(),h.local);
});

test('满额和草稿存储失败时保留原稿，删除原件后仍能独立恢复',async t=>{
  const h=await scenario(t), c=h.cloud;
  h.remote.documents.push(...Array.from({length:198},()=>createDiagram('blank')));
  const full=await c.previewConflict();assert.match(full.blocked,/200/);
  await assert.rejects(c.saveConflictCopy(full.token));
  h.remote.documents.shift();h.remote.currentId=null;h.revision++;
  const room=await c.previewConflict();assert.equal(room.original,null);
  h.noSpace=true;
  await assert.rejects(c.saveConflictCopy(room.token),{code:'recovery_unavailable'});
  assert.equal(h.requests.length,0);assert.deepEqual(c.getRecovery(),h.local);
  h.noSpace=false;const ok=await c.saveConflictCopy((await c.previewConflict()).token);
  assert.equal(ok.workspace.documents.length,200);assert.deepEqual(ok.workspace.documents.at(-1).nodes,h.local.documents[0].nodes);
});

test('重新登录时导出的仍是本地未同步版本，旧的预览不能用于其他账号',async t=>{
  const h=await scenario(t);await h.reload();
  const review=await h.cloud.previewConflict();h.expired=true;
  await assert.rejects(h.cloud.saveConflictCopy(review.token),{identityLost:true});
  assert.deepEqual(h.lost[0].workspace,h.local);
  assert.equal(h.cloud.getSnapshot(),null);
  h.expired=false;
  await h.cloud.load({...owner,subject:'other'});
  await assert.rejects(h.cloud.saveConflictCopy(review.token));
  assert.equal(h.requests.length,0);
});

test('比较按稳定编号列出改字、移动、增加与删除，长名称不截断代理对且避免重名',()=>{
  const d=createDiagram('blank');d.name='长'.repeat(112)+'🌙🌙';
  d.nodes=[createNode('rect',12,13,{label:'起点'}),createNode('rect',40,40,{label:'将删除'})];
  const next=clone(d);
  next.nodes[0].label='开始';next.nodes[0].x=43;
  next.nodes[1]=createNode('rect',42,42,{label:'新增'});
  const changes=describeConflict(d,next);
  assert.equal(changes.length,3);assert.match(changes[0],/改字.*起点.*开始.*移动/);
  assert.match(changes[1],/新增图形/);assert.match(changes[2],/删除图形/);
  const workspace=validateWorkspace({version:1,currentId:d.id,documents:[d],templates:[]});
  const {candidate}=prepareConflictCopy(workspace,next);
  const copy=prepareConflictCopy(candidate,next).attempt;
  assert.ok(copy.name.length<=120&&copy.name.isWellFormed());assert.match(copy.name,/副本 2$/);
});
