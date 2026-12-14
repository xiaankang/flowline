import { test, expect, password, register, create, node, edit, addRectangle, saved, workspace } from './fixtures.mjs';

const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

test('新账号空工作台、登录退出、画布保存与重载', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/auth/);
  await register(page);
  await create(page, 'flow', '回归流程图');
  await addRectangle(page, '检查订单');
  await saved(page);
  await expect.poll(async () => (await workspace(page)).documents[0]?.nodes[0]?.label).toBe('检查订单');
  const documentUrl = page.url();
  await page.reload();
  await expect(node(page, '检查订单')).toBeVisible();
  await expect(page.locator('#document-name')).toHaveValue('回归流程图');
  await page.locator('[data-action="account"]').click();
  await page.getByRole('link', { name: '退出登录', exact: true }).click();
  await expect(page).toHaveURL(/\/auth/);
  await expect(page.locator('#auth-toast')).toHaveText('已退出登录');
  await expect(page.locator('#auth-toast')).toBeHidden({ timeout: 4000 });
  await page.goto(documentUrl);
  await expect(page).toHaveURL(/\/auth/);
  await page.locator('#auth-email').fill('creator@example.test');
  await page.locator('#auth-password').fill(password);
  await page.getByRole('button', { name: '显示密码', exact: true }).click();
  await expect(page.locator('#auth-password')).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: '隐藏密码', exact: true }).click();
  await page.locator('#auth-submit').click();
  await expect(node(page, '检查订单')).toBeVisible();
  await expect(page.locator('#document-name')).toHaveValue('回归流程图');
});

test('缩放、连续绘图、组合、右键与跨标签粘贴', async ({ page, context }) => {
  await register(page);
  await create(page);
  await addRectangle(page, '第一步');
  await page.getByRole('button', { name: '放大', exact: true }).click();
  await expect(page.locator('#zoom-value')).not.toHaveText('100%');
  await page.locator('#zoom-value').click();
  await expect(page.locator('#zoom-value')).toHaveText('100%');
  await node(page, '第一步').click();
  await page.keyboard.press('Alt+ArrowRight');
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).fill('第二步');
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).press('Enter');
  await expect(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(2);
  await expect(page.locator('#canvas .canvas-edge')).toHaveCount(1);
  await page.keyboard.press(`${mod}+a`);
  await page.keyboard.press(`${mod}+g`);
  await expect.poll(async () => {
    const nodes = (await workspace(page)).documents[0]?.nodes || [];
    return nodes.length === 2 && Boolean(nodes[0].groupId) && nodes[0].groupId === nodes[1].groupId;
  }).toBe(true);
  await node(page, '第一步').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /取消组合/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press(`${mod}+c`);
  const target = await context.newPage();
  await target.goto('/');
  await expect(target.locator('#dashboard')).toBeVisible();
  await create(target, 'flow', '跨标签副本');
  await target.locator('#canvas').focus();
  await target.keyboard.press(`${mod}+v`);
  await expect(target.locator('#canvas .canvas-node[role=button]')).toHaveCount(2);
  await expect(target.locator('#canvas .canvas-edge')).toHaveCount(1);
  await expect(node(target, '第一步')).toBeVisible();
  await expect(node(target, '第二步')).toBeVisible();
  await target.keyboard.press(`${mod}+Shift+g`);
  await expect.poll(async () => {
    const doc = (await workspace(target)).documents.find(item => item.name === '跨标签副本');
    return doc?.nodes.length === 2 && doc.nodes.every(item => !item.groupId);
  }).toBe(true);
  await saved(target);
  await target.reload();
  await expect(target.locator('#canvas .canvas-node[role=button]')).toHaveCount(2);
});

test('思维导图新增、编辑、折叠和持久化', async ({ page }) => {
  await register(page);
  await create(page, 'mind', '回归思维导图');
  await edit(page, node(page, '中心主题'), '发布计划');
  await node(page, '发布计划').click();
  await page.keyboard.press('Tab');
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).fill('功能回归');
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).press('Enter');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).fill('升级演练');
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).press('Enter');
  await expect(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(3);
  await node(page, '发布计划').hover();
  await page.getByRole('button', { name: /折叠 发布计划 的分支/ }).click();
  await expect(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(1);
  await page.getByRole('button', { name: /展开 发布计划 的分支/ }).click();
  await expect(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(3);
  await expect.poll(async () => (await workspace(page)).documents[0]?.nodes.map(item => item.label).sort()).toEqual(['功能回归', '发布计划', '升级演练'].sort());
  await saved(page);
  await page.reload();
  await expect(node(page, '功能回归')).toBeVisible();
  await expect(node(page, '升级演练')).toBeVisible();
});

async function invite(page, teammate) {
  await page.getByRole('button', { name: '协作', exact: true }).click();
  await page.getByRole('textbox', { name: '协作副本名称' }).fill('双人回归');
  await page.getByRole('button', { name: '创建并邀请' }).click();
  await expect(page.locator('.collab-member')).toHaveCount(1);
  await page.getByRole('textbox', { name: '好友登录邮箱' }).fill('teammate@example.test');
  await expect(page.getByRole('textbox', { name: '好友登录邮箱' })).toHaveValue('teammate@example.test');
  await page.getByRole('button', { name: '添加成员', exact: true }).click();
  await expect(page.locator('.collab-member').filter({ hasText: 'teammate@example.test' })).toBeVisible();
  await page.getByRole('button', { name: '完成', exact: true }).click();
  const sharedUrl = page.url();
  expect(sharedUrl).toContain('collab=');
  await teammate.goto(sharedUrl);
}

test('双账号协作、撤销保留队友修改、降级为仅查看', async ({ page, browser, app }) => {
  const teammateContext = await browser.newContext({ baseURL: app.origin, viewport: { width: 1440, height: 1000 } });
  try {
    const teammate = await teammateContext.newPage();
    await register(teammate, { email: 'teammate@example.test', name: '协作者乙' });
    await register(page, { name: '协作者甲' });
    await create(page, 'flow', '协作私人原件');
    await addRectangle(page, '甲的步骤');
    await node(page, '甲的步骤').click();
    await page.keyboard.press('Alt+ArrowRight');
    await page.getByRole('textbox', { name: '编辑文字', exact: true }).fill('乙的步骤');
    await page.getByRole('textbox', { name: '编辑文字', exact: true }).press('Enter');
    await saved(page);
    await invite(page, teammate);
    await expect(node(teammate, '甲的步骤')).toBeVisible();
    await edit(page, node(page, '甲的步骤'), '甲已修改');
    await expect(node(teammate, '甲已修改')).toBeVisible();
    await edit(teammate, node(teammate, '乙的步骤'), '乙已修改');
    await expect(node(page, '乙已修改')).toBeVisible();
    await page.getByRole('button', { name: '撤销', exact: true }).click();
    await expect(node(page, '甲的步骤')).toBeVisible();
    await expect(node(page, '乙已修改')).toBeVisible();
    await expect(node(teammate, '甲的步骤')).toBeVisible();
    await page.getByRole('button', { name: '协作详情与成员', exact: true }).click();
    await page.getByRole('combobox', { name: '协作者乙的新权限' }).selectOption('viewer');
    await page.locator('.collab-member').filter({ hasText: 'teammate@example.test' }).getByRole('button', { name: '保存权限' }).click();
    await page.getByRole('button', { name: '完成', exact: true }).click();
    await expect(teammate.locator('#collab-bar')).toContainText('仅查看');
    await expect(teammate.getByRole('button', { name: '添加矩形', exact: true })).toBeDisabled();
    await node(teammate, '乙已修改').dblclick();
    await expect(teammate.locator('#inline-editor')).toHaveCount(0);
    const original = (await workspace(page)).documents.find(item => item.name === '协作私人原件');
    expect(original.nodes.map(item => item.label)).toEqual(['甲的步骤', '乙的步骤']);
  } finally {
    await teammateContext.close();
  }
});

test('AI 配置入口、HTTP 模拟模型生成预览、编辑保存', async ({ page, provider }) => {
  await register(page);
  await create(page);
  await page.getByRole('button', { name: 'AI 绘图', exact: true }).click();
  await page.getByRole('textbox', { name: '你的文字或大纲' }).fill('从收到需求到验收完成的简单流程');
  await page.getByRole('button', { name: '配置我的模型', exact: true }).click();
  await page.getByRole('textbox', { name: '接口地址', exact: true }).fill(provider.origin + '/v1');
  await page.getByRole('textbox', { name: 'API Key', exact: true }).fill('browser-fixture-only-not-a-real-key');
  await page.getByRole('textbox', { name: '模型名称', exact: true }).fill('browser-fixture-model');
  await page.getByRole('button', { name: '保存并返回 AI 绘图', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '你的文字或大纲' })).toHaveValue('从收到需求到验收完成的简单流程');
  await page.getByRole('button', { name: '生成图形预览', exact: true }).click();
  await expect(page.getByRole('heading', { name: '模拟模型生成流程', exact: true })).toBeVisible();
  expect(provider.calls).toHaveLength(1);
  expect(provider.calls[0].model).toBe('browser-fixture-model');
  await page.getByRole('button', { name: '打开并编辑', exact: true }).click();
  await expect(node(page, '收到需求')).toBeVisible();
  await edit(page, node(page, '验收完成'), '测试通过后交付');
  await expect.poll(async () => (await workspace(page)).documents.find(item => item.name === '模拟模型生成流程')?.nodes.map(item => item.label)).toEqual(['收到需求', '测试通过后交付']);
  await page.reload();
  await expect(node(page, '测试通过后交付')).toBeVisible();
});

async function addTopic(page, key, label) {
  await page.keyboard.press(key);
  const input = page.getByRole('textbox', { name: '编辑文字', exact: true });
  await input.fill(label);
  await input.press('Enter');
  await expect(node(page, label)).toBeVisible();
}

test('脑图在两支连续添加子主题后自动居中、错开并保存位置', async ({ page }) => {
  await register(page);
  await create(page, 'mind', '自动排版');
  await node(page, '中心主题').click();
  await addTopic(page, 'Tab', '策划');
  await addTopic(page, 'Enter', '执行');
  await node(page, '策划').click();
  await addTopic(page, 'Tab', '选题');
  await addTopic(page, 'Enter', '预算');
  await addTopic(page, 'Enter', '确认');
  await node(page, '执行').click();
  await addTopic(page, 'Tab', '准备');
  await addTopic(page, 'Enter', '发布');
  await saved(page);
  await expect.poll(async () => (await workspace(page)).documents[0].nodes.at(-1).label).toBe('发布');
  const doc = (await workspace(page)).documents[0];
  const center = label => {
    const topic = doc.nodes.find(n => n.label === label);
    return topic.y + topic.h / 2;
  };
  for (const [parent, first, last] of [['策划', '选题', '确认'], ['执行', '准备', '发布'], ['中心主题', '策划', '执行']]) {
    expect(center(parent)).toBeCloseTo((center(first) + center(last)) / 2, 1);
  }
  expect(center('准备') - center('确认')).toBeGreaterThan(60);
  await page.reload();
  for (const topic of doc.nodes) {
    await expect(node(page, topic.label)).toHaveAttribute('transform', `translate(${topic.x},${topic.y})`);
  }
});

test('双人同时在两个分支添加子主题，刷新后位置与内容一致', async ({ page, browser, app }) => {
  const teammate = await browser.newPage({ baseURL: app.origin, viewport: { width: 1440, height: 1000 } });
  try {
    await register(teammate, { email: 'teammate@example.test', name: '协作者乙' });
    await register(page, { name: '协作者甲' });
    await create(page, 'mind', '协作排版');
    await node(page, '中心主题').click();
    await addTopic(page, 'Tab', '规划');
    await addTopic(page, 'Enter', '实施');
    await saved(page);
    await invite(page, teammate);
    for (let step = 1; step <= 2; step++) {
      await Promise.all([node(page, '规划').click(), node(teammate, '实施').click()]);
      await Promise.all([addTopic(page, 'Tab', '方案' + step), addTopic(teammate, 'Tab', '任务' + step)]);
      await expect(node(teammate, '方案' + step)).toBeVisible();
      await expect(node(page, '任务' + step)).toBeVisible();
    }
    const topics = p => p.locator('#canvas .canvas-node[role=button]');
    const geometry = p => topics(p).evaluateAll(items => items.map(item => [item.getAttribute('aria-label'), item.getAttribute('transform')]));
    await expect(topics(page)).toHaveCount(7);
    const before = await geometry(page);
    await expect.poll(() => geometry(teammate)).toEqual(before);
    await Promise.all([page.reload(), teammate.reload()]);
    for (const p of [page, teammate]) {
      await expect.poll(() => geometry(p)).toEqual(before);
      await expect(p.locator('#collab-bar')).toContainText('2 人在线');
    }
    expect((await workspace(page)).documents[0].nodes).toHaveLength(3);
  } finally {
    await teammate.close();
  }
});
