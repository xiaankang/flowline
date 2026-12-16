import { readFile } from 'node:fs/promises';
import { createDiagram, createNode, createEdge, validateDiagram } from '../../dist/model.js';
import { test, expect, register, create, node, edit, addRectangle, saved, workspace } from './fixtures.mjs';

async function choose(page, file) {
  const [picker] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-action=import]').click(),
  ]);
  await picker.setFiles(file);
}
async function download(page, button) {
  const [file] = await Promise.all([page.waitForEvent('download'), button.click()]);
  return { name: file.suggestedFilename(), buffer: await readFile(await file.path()) };
}
const json = (name, value) => ({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) });

test('101 份作品的单图冲突只导回一份，两版都可刷新，其他作品不动', async ({page, context}) => {
  await register(page); await create(page, 'flow', '订单流程'); await addRectangle(page, '起点'); await saved(page);
  const url=page.url();
  const works=Array.from({length:100}, (_,i) => ({...createDiagram('blank'),name:'既有作品'+i}));
  await choose(page,json('空间.json',{version:1,documents:works,currentId:works[0].id,templates:[]}));
  await page.locator('#confirm-backup-import').click();
  await expect(page.locator('#confirm-backup-import')).toBeHidden();
  await saved(page);
  const originals=(await workspace(page)).documents;
  expect(originals).toHaveLength(101);
  const second=await context.newPage();
  await second.goto(url);await expect(node(second,'起点')).toBeVisible();
  await edit(page,node(page,'起点'),'先保存');await saved(page);
  await edit(second,node(second,'起点'),'保留副本');
  await expect(second.locator('#save-status')).toHaveText('保存冲突');
  await second.locator('[data-action=save-status]').click();
  await second.locator('#resolve-cloud-conflict').click();
  const single=await download(second,second.locator('#download-conflict-document'));
  const diagram=JSON.parse(single.buffer.toString());
  expect(diagram.nodes[0].label).toBe('保留副本');
  expect(diagram.documents).toBeUndefined();
  await second.getByRole('button',{name:'已下载备份，使用最新云端版本'}).click();
  await expect(second.locator('#workspace-lock')).toBeHidden();
  await second.goto(url);await expect(node(second,'先保存')).toBeVisible();
  await choose(second,{...single,mimeType:'application/json'});
  await expect(node(second,'保留副本')).toBeVisible();await saved(second);
  await second.reload();await expect(node(second,'保留副本')).toBeVisible();
  await page.reload();await expect(node(page,'先保存')).toBeVisible();
  const now=(await workspace(page)).documents;
  expect(now).toHaveLength(102);
  expect(now.slice(1,101)).toEqual(originals.slice(1));
  expect(now[0].id).toBe(originals[0].id);expect(now[101].id).not.toBe(now[0].id);
  expect(now[0].nodes[0].label).toBe('先保存');expect(now[101].nodes[0].label).toBe('保留副本');
});

test('接近 2 MiB 的短编号图导出可编辑 PNG 后能重新导入', async ({page}) => {
  await register(page);await create(page);
  const d=createDiagram('blank');
  d.name='短编号原图';
  d.nodes=Array.from({length:200},(_,i)=>createNode('rect',i%16*210,Math.floor(i/16)*90,{id:'n'+i,label:''}));
  d.edges=d.nodes.slice(1).map((target,i)=>createEdge(d.nodes[i].id,target.id,{id:'e'+i,route:'straight'}));
  const original=validateDiagram(d);
  let delta=2096000-Buffer.byteLength(JSON.stringify(original));
  for(const [i,n] of original.nodes.entries()){
    const fill=Math.floor(delta/(original.nodes.length-i));
    n.label='文'.repeat(Math.floor(fill/3))+'a'.repeat(fill%3);
    delta-=fill;
  }
  const source=json('短编号原图.json',original);
  expect(source.buffer.length).toBe(2096000);
  await choose(page,source);
  await expect(page.locator('#document-name')).toHaveValue(original.name);await saved(page);
  await page.locator('[data-action=export]').click();
  const png=await download(page,page.locator('[data-export=editable-png]'));
  await choose(page,{...png,mimeType:'image/png'});
  await page.locator('#import-accept').click();
  await expect(page.locator('#import-accept')).toBeHidden();await saved(page);
  await page.reload();await expect(page.locator('#document-name')).toHaveValue(original.name);
  const {documents,currentId}=await workspace(page);
  expect(documents).toHaveLength(3);
  expect(currentId).toBe(documents[2].id);
  expect(documents[2].id).not.toBe(documents[1].id);
  expect(documents[2].nodes).toEqual(original.nodes);
  expect(documents[2].edges).toEqual(original.edges);
});

async function conflict(page,context) {
  await register(page);await create(page,'flow','订单流程');await addRectangle(page,'起点');await saved(page);
  const other=await context.newPage();
  await other.goto(page.url());await expect(node(other,'起点')).toBeVisible();
  await edit(page,node(page,'起点'),'最新原件');await saved(page);
  await edit(other,node(other,'起点'),'保留草稿');
  await expect(other.locator('#save-status')).toHaveText('保存冲突');
  await other.locator('[data-action=save-status]').click();await other.locator('#resolve-cloud-conflict').click();
  await expect(other.locator('.conflict-details')).toContainText('改字「最新原件」→「保留草稿」');
  await expect(other.locator('#save-conflict-copy')).toBeEnabled();
  return other;
}

test('两个窗口冲突后先比较，原件再变时停止，重新核对后只另存一份',async({page,context})=>{
  const other=await conflict(page,context);
  await edit(page,node(page,'最新原件'),'更新后的原件');await saved(page);
  const keep=other.locator('#save-conflict-copy');
  await keep.click();
  await expect(other.locator('.conflict-status')).toContainText('预览后');
  await expect(keep).toBeDisabled();expect((await workspace(page)).documents).toHaveLength(1);
  await other.locator('#conflict-recheck').click();
  await expect(other.locator('.conflict-details')).toContainText('更新后的原件');
  await keep.click();await expect(other.locator('#workspace-lock')).toBeHidden();
  await expect(other.locator('#document-name')).toHaveValue('订单流程 · 草稿副本');
  await other.reload();await expect(node(other,'保留草稿')).toBeVisible();
  await page.reload();await expect(node(page,'更新后的原件')).toBeVisible();
  const {documents}=await workspace(other);
  expect(documents).toHaveLength(2);expect(documents[0].id).not.toBe(documents[1].id);
});

test('另存成功后丢失浏览器响应，刷新能找回同一副本且不会再次提交',async({page,context})=>{
  const other=await conflict(page,context);
  const writes=[];
  await other.route('**/api/workspace',async route=>{
    if (route.request().method()==='GET') return route.continue();
    const response=await route.fetch();writes.push(response.status());
    return route.abort('failed');
  });
  await other.locator('#save-conflict-copy').click();
  await expect(other.locator('.conflict-status')).toContainText('重新核对保存结果');
  expect(writes).toEqual([200]);
  const before=await workspace(page);expect(before.documents).toHaveLength(2);
  await other.reload();
  await expect(other.locator('#save-conflict-copy')).toHaveText('打开已保存的副本');
  await other.locator('#save-conflict-copy').click();
  await expect(other.locator('#workspace-lock')).toBeHidden();
  await expect(node(other,'保留草稿')).toBeVisible();
  expect(writes).toEqual([200]);expect(await workspace(other)).toEqual(before);
  await other.unroute('**/api/workspace');
  await edit(other,node(other,'保留草稿'),'接着编辑');await saved(other);
  await other.reload();await expect(node(other,'接着编辑')).toBeVisible();
  expect((await workspace(other)).documents[0].nodes[0].label).toBe('最新原件');
});
