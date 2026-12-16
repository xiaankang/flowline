import { createDiagram, createNode } from '../../dist/model.js';
import { test, expect, register, create, node, edit, addRectangle, saved, workspace } from './fixtures.mjs';

const guardsExit = page => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));

test('uncommitted labels and names guard navigation, Escape cancels, Save survives reload', async ({ page }) => {
  await register(page);
  await create(page, 'flow', '文本');
  await addRectangle(page, '原文');
  await saved(page);
  expect(await guardsExit(page)).toBe(false);
  const inline = page.getByRole('textbox', { name: '编辑文字', exact: true });
  await node(page, '原文').dblclick();
  await inline.fill('未回车');
  await inline.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true });
  await expect(inline).toBeFocused();
  await expect(page.locator('#save-status')).toContainText('编辑中');
  expect(await guardsExit(page)).toBe(true);
  await inline.press('Escape');
  await saved(page);
  expect(await guardsExit(page)).toBe(false);
  await expect(node(page, '原文')).toBeVisible();
  for (const selector of ['#document-name', '#node-label']) {
    const field = page.locator(selector);
    const original = await field.inputValue();
    await field.fill('暂时修改');
    expect(await guardsExit(page)).toBe(true);
    await field.press('Escape');
    await expect(field).toHaveValue(original);
    await saved(page);
    expect(await guardsExit(page)).toBe(false);
  }
  await node(page, '原文').dblclick();
  await inline.fill('保存后重开');
  await inline.press('Control+s');
  await saved(page);
  expect(await guardsExit(page)).toBe(false);
  await page.reload();
  await expect(node(page, '保存后重开')).toBeVisible();
});

test('opening a second private tab is read-only and edits to distinct works survive both saves', async ({ page, context }) => {
  await register(page);
  await create(page, 'flow', '甲');
  await addRectangle(page, '甲原文');
  await saved(page);
  const url = page.url();
  await page.getByRole('button', { name: '返回作品工作台' }).click();
  await create(page, 'flow', '乙');
  await addRectangle(page, '乙原文');
  await saved(page);
  const other = await context.newPage();
  const writes = [];
  other.on('request', r => {
    if (r.url().endsWith('/api/workspace') && r.method() !== 'GET') writes.push(r.method());
  });
  await other.goto(url);
  await expect(node(other, '甲原文')).toBeVisible();
  await saved(other);
  await other.keyboard.press('Control+s');
  await saved(other);
  await edit(page, node(page, '乙原文'), '乙修改');
  await saved(page);
  expect(writes).toEqual([]);
  await edit(other, node(other, '甲原文'), '甲修改');
  await saved(other);
  expect((await workspace(page)).documents.map(d => d.nodes[0].label).sort()).toEqual(['甲修改', '乙修改'].sort());
  await other.reload();
  await expect(node(other, '甲修改')).toBeVisible();
  await other.close();
});

test('an offline save survives reload in the same tab and is reconciled once reconnected', async ({ page }) => {
  await register(page);
  await create(page);
  await addRectangle(page, '断网前');
  await saved(page);
  const interrupt = route => route.request().method() === 'PATCH' ? route.abort() : route.continue();
  await page.route('**/api/workspace', interrupt);
  await edit(page, node(page, '断网前'), '断网中');
  await expect(page.locator('#save-status')).toHaveText('保存失败');
  await page.locator('[data-action=save-status]').click();
  await expect(page.locator('.save-recovery-note')).toContainText('已保留在本标签页');
  expect((await workspace(page)).documents[0].nodes[0].label).toBe('断网前');
  await page.unroute('**/api/workspace', interrupt);
  page.once('dialog', dialog => dialog.accept());
  await page.reload();
  await expect(node(page, '断网中')).toBeVisible();
  await saved(page);
  expect((await workspace(page)).documents[0].nodes[0].label).toBe('断网中');
});

test('same-work conflict preserves the second tab draft and never overwrites the first', async ({ page, context }) => {
  await register(page);
  await create(page);
  await addRectangle(page, '共同起点');
  await saved(page);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(node(other, '共同起点')).toBeVisible();
  await edit(page, node(page, '共同起点'), '先保存');
  await saved(page);
  await edit(other, node(other, '共同起点'), '后保存');
  await expect(other.locator('#save-status')).toHaveText('保存冲突');
  await expect(node(other, '后保存')).toBeVisible();
  expect(await guardsExit(other)).toBe(true);
  expect((await workspace(page)).documents[0].nodes[0].label).toBe('先保存');
  await other.close();
});

test('background lock commits the title and inspector field before making controls inert', async ({ page }) => {
  await register(page);
  await create(page);
  await addRectangle(page, '切换前');
  await saved(page);
  // Browser runners do not uniformly background inactive tabs. Exercise the
  // actual visibility handler and account recheck, then read back the server.
  for (const [selector, text] of [['#document-name', '切换后标题'], ['#node-label', '切换后文字']]) {
    await node(page, '切换前').click();
    await page.locator(selector).fill(text);
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect(page.locator('#workspace-lock')).toBeHidden();
    await saved(page);
  }
  const file = (await workspace(page)).documents[0];
  expect(file.name).toBe('切换后标题');
  expect(file.nodes[0].label).toBe('切换后文字');
});

test('较大作品改字后保存回复丢失，重试只确认原修改且保留一份历史', async ({page})=>{
  await register(page);
  const doc=createDiagram('blank');
  for(let i=0;i<90;i++)doc.nodes.push(createNode('rect',i%10*210,Math.floor(i/10)*95,{label:'任务'+i}));
  const file={name:'项目计划.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(doc))};
  const [pick]=await Promise.all([page.waitForEvent('filechooser'),page.locator('.dash-empty [data-dash-action=import]').click()]);
  await pick.setFiles(file);
  await expect(node(page,'任务0')).toBeVisible();await saved(page);
  const {subject}=await (await page.request.get('/api/account')).json();
  const headers={'X-Flowline-Workspace-Owner':subject};
  const history=async()=> (await (await page.request.get('/api/workspace/history/'+(await workspace(page)).currentId,{headers})).json()).versions;
  const before=await history(),requests=[];
  await page.route('**/api/workspace',async route=>{
    const request=route.request();
    requests.push({method:request.method(),payload:request.postDataJSON(),bytes:request.postDataBuffer()?.length});
    if(requests.length===1&&request.method()==='PATCH'){
      const response=await route.fetch();expect(response.status()).toBe(200);
      await route.abort('failed');
    }else await route.continue();
  });
  await edit(page,node(page,'任务0'),'已确认');
  await expect(page.locator('#save-status')).toHaveText('保存失败');
  await saved(page);
  expect(requests.map(r=>r.method)).toEqual(['PATCH','PATCH']);
  expect(requests[0].bytes).toBeLessThan(1200);
  expect(requests[0].payload.changes.documentDelta.nodes).toHaveLength(1);
  expect(requests[0].payload.changes.documentDelta.nodes[0].label).toBe('已确认');
  expect(requests[1].payload).toEqual(requests[0].payload);
  await page.unroute('**/api/workspace');
  expect(await history()).toHaveLength(before.length+1);
  await page.reload();await expect(node(page,'已确认')).toBeVisible();
  expect((await workspace(page)).documents[0].nodes[1].label).toBe('任务1');
});
