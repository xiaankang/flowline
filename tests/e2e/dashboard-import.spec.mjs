import { readFile } from 'node:fs/promises';
import { createDiagram, createNode } from '../../dist/model.js';
import { test, expect, register, workspace, node, edit, saved } from './fixtures.mjs';

const file = (value, indent) => ({name:'空间备份.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(value,null,indent))});
const backup = (documents, templates=[]) => ({version:1,documents,templates,currentId:documents[0]?.id??null});
async function picker(page, menu=false) {
  if (menu) await page.locator('[data-dash-focus=create]').click();
  const button = page.locator((menu ? '.dash-create' : '.dash-empty')+' [data-dash-action=import]');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),button.click()]);
  return chooser;
}
const ready = page => expect(page.locator('.dash-works[aria-busy=false]')).toBeVisible();

test('空工作台直接导入故事大纲，取消预览不留文件，首次只读一次空间，刷新仍核对',async({page})=>{
  await register(page);
  await (await picker(page)).setFiles({name:'大纲.md',mimeType:'text/markdown',buffer:Buffer.from('# 旅行计划\n- 定车票')});
  await expect(page.locator('#import-preview svg')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal')).toBeHidden();
  expect((await workspace(page)).documents).toEqual([]);
  await (await picker(page)).setFiles({name:'故事大纲.json',mimeType:'application/json',
    buffer:await readFile(new URL('../../docs/examples/story-outline.json',import.meta.url))});
  await expect(node(page,'雾港来信')).toBeVisible();await saved(page);
  await edit(page,node(page,'雾港来信'),'雾港来信续篇');await saved(page);
  const {documents}=await workspace(page);
  expect(documents).toHaveLength(1); expect(documents[0].nodes).toHaveLength(13); expect(documents[0].edges).toHaveLength(12);
  expect(documents[0].id).not.toBe('example-story-outline');
  const calls=[];
  page.on('request',request=>{if(request.method()==='GET')calls.push(new URL(request.url()).pathname);});
  await page.goto('/');await ready(page);
  expect(calls.filter(url=>url==='/api/workspace')).toHaveLength(1);
  expect(calls).toContain('/api/library');expect(calls).toContain('/api/collab/rooms');
  await page.locator('[data-dash-action=refresh]').click();
  await expect.poll(()=>calls.filter(url=>url==='/api/workspace').length).toBe(2);
  await ready(page);
  await page.locator('.dash-work-open').click();
  await expect(node(page,'雾港来信续篇')).toBeVisible();
  await page.reload();await expect(node(page,'雾港来信续篇')).toBeVisible();
});

test('工作台打开旧版整包后能筛选一张改稿，默认略过相同内容并阻止超量',async({page})=>{
  await register(page);
  const docs=Array.from({length:101},(_,i)=>{
    const doc=createDiagram('blank'); doc.name='流程图 '+i;
    doc.nodes.push(createNode('rect',20,20,{label:'步骤'+i})); return doc;
  });
  await (await picker(page)).setFiles(file(backup(docs)));
  const confirm=page.locator('#confirm-backup-import');
  await confirm.click();await expect(confirm).toBeHidden();await ready(page);
  const original=await workspace(page);
  expect(original.documents).toHaveLength(101);
  docs[76].nodes[0].label='保留这一版本';
  await (await picker(page,true)).setFiles(file(backup(docs),2));
  await expect(page.locator('.restore-row input:checked')).toHaveCount(1);
  await expect(page.locator('.restore-image')).toContainText('保留这一版本');
  await expect(page.locator('.restore-count')).toContainText('102/200');
  await page.locator('#restore-all').click();await expect(confirm).toBeDisabled();
  await expect(page.locator('.restore-warning')).toContainText('少选 2 份');
  await page.locator('#restore-none').click();
  await page.locator('#restore-search').fill('流程图 76');
  await expect(page.locator('.restore-row:visible')).toHaveCount(1);
  await expect(page.locator('.restore-row:visible')).toContainText('同名，内容不同');
  await page.locator('.restore-row:visible input').press('Space');
  await confirm.click();await expect(confirm).toBeHidden();
  await page.reload();await ready(page);
  const updated=await workspace(page);
  expect(updated.documents.slice(0,101)).toEqual(original.documents);
  expect(updated.documents).toHaveLength(102);
  expect(updated.documents[101].nodes[0].label).toBe('保留这一版本');
  expect(updated.documents[101].id).not.toBe(updated.documents[76].id);
  await page.getByRole('button',{name:'打开副本',exact:true}).click();
  await expect(node(page,'保留这一版本')).toBeVisible();
  expect(new URL(page.url()).searchParams.get('doc')).toBe(updated.documents[101].id);
});

test('选文件后账号发生切换，旧的文件选择不能落入新账号',async({page,context})=>{
  await register(page);
  const chooser=await picker(page);
  await context.clearCookies();
  const other=await context.newPage();await register(other,{email:'second@example.test',name:'另一个用户'});
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#workspace-lock')).toBeHidden();
  await chooser.setFiles(file(createDiagram('flow')));
  await expect(page.locator('#toast')).toContainText('账号或空间已变化');
  expect((await workspace(other)).documents).toHaveLength(0);
});

test('恢复清单只列本次副本，可筛选同名作品和模板，刷新保留，关闭不删作品',async({page})=>{
  await register(page);
  const outline=JSON.parse(await readFile(new URL('../../docs/examples/story-outline.json',import.meta.url),'utf8'));
  const template={id:'template',name:'故事模板',kind:outline.kind,description:'复用',createdAt:new Date().toISOString(),diagram:outline};
  const other=createDiagram('blank');other.name='雾港来信 · 故事大纲';
  other.nodes.push(createNode('rect',0,0,{label:'另一份计划'}));
  await (await picker(page)).setFiles(file(backup([other,outline],[template])));
  await page.locator('#confirm-backup-import').click();
  const banner=page.getByRole('region',{name:'本次恢复'});
  await expect(banner).toContainText('2 份作品、1 个模板');await ready(page);
  await page.reload();await ready(page);
  await banner.getByRole('button',{name:'查看清单'}).press('Enter');
  const search=page.getByRole('searchbox',{name:'搜索恢复结果'});
  await expect(search).toBeFocused();
  const preview=page.locator('.restore-image'), action=page.locator('#open-restored');
  await expect(preview).toContainText('另一份计划');
  await search.fill('不存在');await expect(action).toBeDisabled();
  await expect(page.locator('.restore-empty')).toBeVisible();
  await search.fill('雾港');
  await expect(page.locator('.restore-row:visible')).toHaveCount(2);
  await page.locator('.restore-row:visible button').nth(1).press('Enter');
  await expect(preview).toContainText('雾港来信');
  await action.click();await expect(node(page,'雾港来信')).toBeVisible();
  const initial=await workspace(page);
  expect(new URL(page.url()).searchParams.get('doc')).toBe(initial.documents[1].id);
  await page.getByRole('button',{name:'返回作品工作台'}).click();await ready(page);
  await banner.getByRole('button',{name:'查看清单'}).click();
  await page.getByRole('combobox',{name:'筛选恢复类型'}).selectOption('template');
  await expect(page.locator('.restore-row:visible')).toHaveCount(1);
  await expect(action).toHaveText('使用此模板新建');
  await action.click();await expect(node(page,'雾港来信')).toBeVisible();await saved(page);
  const after=await workspace(page);
  expect(after.documents).toHaveLength(3);expect(after.documents.slice(0,2)).toEqual(initial.documents);
  expect(after.templates).toEqual(initial.templates);expect(after.documents[2].name).toBe(template.name);
  expect(after.documents[2].nodes[0].id).not.toBe(outline.nodes[0].id);
  await page.getByRole('button',{name:'返回作品工作台'}).click();await ready(page);
  await banner.getByRole('button',{name:'关闭恢复提示，保留副本'}).click();
  await expect(banner).toHaveCount(0);await page.reload();await ready(page);
  await expect(banner).toHaveCount(0);expect((await workspace(page)).documents).toHaveLength(3);
});

test('恢复中断时不提前确认，重试成功后只在原账号显示清单',async({page,context})=>{
  await register(page);
  const doc=createDiagram('flow');
  await (await picker(page)).setFiles(file(backup([doc])));
  const stop=route=>route.request().method()==='PATCH'?route.abort('failed'):route.continue();
  await page.route('**/api/workspace',stop);
  await page.locator('#confirm-backup-import').click();
  await expect(page.locator('.dash-error')).toContainText('恢复尚未确认');
  await expect(page.locator('.dash-restore')).toHaveCount(0);
  expect((await workspace(page)).documents).toHaveLength(0);
  await page.unroute('**/api/workspace',stop);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(page.locator('.dash-restore')).toContainText('1 份作品');
  await expect(page.locator('.dash-error')).toHaveCount(0);
  expect((await workspace(page)).documents).toHaveLength(1);
  await context.clearCookies();const other=await context.newPage();
  await register(other,{email:'second@example.test',name:'第二位'});
  await page.goto('/');await expect(page.locator('.dash-empty')).toBeVisible();
  await expect(page.locator('.dash-restore')).toHaveCount(0);
  expect((await workspace(page)).documents).toHaveLength(0);
});

test('窄屏只恢复模板，服务端拒绝下一批时仍保留上次成功的清单',async({page})=>{
  await register(page);
  await page.setViewportSize({width:320,height:612});
  const diagram=createDiagram('flow');
  const template={id:'only-template',name:'项目 <A> 与 "B"',kind:diagram.kind,description:'',createdAt:diagram.updatedAt,diagram};
  await (await picker(page)).setFiles(file(backup([],[template])));
  await page.locator('#confirm-backup-import').click();
  const banner=page.locator('.dash-restore');
  await expect(banner).toContainText('1 个模板');
  expect((await workspace(page)).documents).toHaveLength(0);
  await banner.getByRole('button',{name:'查看清单'}).click();
  await expect(page.locator('.restore-results strong').first()).toHaveText(template.name);
  await expect(page.locator('#open-restored')).toHaveText('使用此模板新建');
  expect(await page.locator('#modal').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBeTruthy();
  await page.keyboard.press('Escape');
  await expect(page.locator('#modal')).toBeHidden();
  await page.setViewportSize({width:1240,height:880});
  await (await picker(page,true)).setFiles(file(backup([diagram])));
  const reject=route=>route.request().method()==='PATCH'
    ?route.fulfill({status:413,json:{error:{code:'workspace_too_large',message:'测试拒绝保存'}}}):route.continue();
  await page.route('**/api/workspace',reject);
  await page.locator('#confirm-backup-import').click();
  await expect(page.locator('#modal-notice')).toContainText('测试拒绝保存');
  await page.keyboard.press('Escape');await page.unroute('**/api/workspace',reject);
  await page.reload();await expect(banner).toContainText('1 个模板');
  expect((await workspace(page)).documents).toHaveLength(0);
  await banner.getByRole('button',{name:'查看清单'}).click();
  await page.locator('#open-restored').click();await saved(page);
  const result=await workspace(page);
  expect(result.templates).toHaveLength(1);expect(result.documents).toHaveLength(1);
  expect(result.documents[0].name).toBe(template.name);
});
