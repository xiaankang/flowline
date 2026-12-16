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
