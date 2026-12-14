// Run after node desktop/prepare.mjs. Use only a temporary profile, a temporary
// SQLite database and a headless browser. Native IPC is covered by installed.mjs.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { startLocalService } from '../stage/desktop/service.mjs';
import { expect } from '@playwright/test';

const dataDir = await mkdtemp(join(tmpdir(), 'flowline-desktop-browser-'));
let browser, service;
try {
  service = await startLocalService({ dataDir });
  const { origin, headers } = service;
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 940 }, extraHTTPHeaders: headers });
  const outside = [], errors = [], writes = [];
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { outside.push(url.origin); return route.abort(); }
    if (route.request().method() === 'POST' && url.pathname === '/api/collab/rooms') writes.push(url.pathname);
    return route.continue();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('pageerror', error => errors.push(error.name));
  await page.goto(origin);
  const password = randomUUID() + 'Aa1!';
  await page.locator('#auth-name').fill('本机用户');
  await page.locator('#auth-email').fill('personal@example.test');
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-confirmPassword').fill(password);
  await page.locator('#auth-submit').click();
  await expect(page.locator('.dash-sidebar-top')).toContainText('本机工作台');
  await page.evaluate(() => {
    window.pickerCalls = [];
    window.flowlineDesktop = { openTeamWindow: (...args) => { window.pickerCalls.push(args); return true; } };
  });
  await page.locator('[data-dash-view=collab]').click();
  await page.locator('[data-dash-action=connect-team]').click();
  await page.locator('[data-dash-view=recent]').click();
  await page.locator('[data-dash-focus=create]').click();
  await page.locator('.dash-create [data-dash-create=flow]').click();
  await page.getByRole('button', { name: '添加矩形', exact: true }).click();
  await page.locator('#canvas .canvas-node.is-selected').dblclick();
  const editor = page.getByRole('textbox', { name: '编辑文字', exact: true });
  await editor.fill('保留原件');
  await editor.press('Enter');
  await expect(page.locator('#save-status')).toContainText('已保存到本机');
  await expect(page.locator('#save-status')).toHaveAttribute('title', /已保存到这台电脑/);
  const collab = page.getByRole('button', { name: '协作', exact: true });
  const panel = page.locator('[data-collab-panel]');
  const checkNoSharing = async () => {
    await expect(panel).toContainText('不会上传');
    await expect(panel.locator('[data-collab-create],[data-collab-add],[data-collab-action="copy-link"]')).toHaveCount(0);
  };
  await collab.click();
  await checkNoSharing();
  await panel.locator('[data-collab-action=connect-team]').click();
  assert.deepEqual(await page.evaluate(() => window.pickerCalls), [[], []]);
  const download = page.waitForEvent('download');
  await panel.locator('[data-export=json]').click();
  const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
  assert.equal(exported.nodes[0].label, '保留原件');
  assert.equal(writes.length, 0);

  // Seed the same legacy room an earlier desktop version could create.
  const legacy = await page.evaluate(async diagram => {
    const account = await (await fetch('/api/account')).json();
    const response = await fetch('/api/collab/rooms', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Flowline-Workspace-Owner': account.subject },
      body: JSON.stringify({ diagram: { ...diagram, name: '早期协作副本' } }),
    });
    return (await response.json()).room?.id;
  }, exported);
  assert.ok(legacy);
  await collab.click();
  await panel.locator('[data-collab-action=list]').click();
  await panel.getByRole('button', { name: /早期协作副本/ }).click();
  await expect(page.locator('#collab-bar')).toBeVisible();
  await page.locator('[data-collab-bar-manage]').click();
  await checkNoSharing();
  await expect(panel.locator('[data-collab-recovery]')).toBeVisible();
  await page.evaluate(() => { delete window.flowlineDesktop; });
  await panel.locator('[data-collab-action=connect-team]').click();
  await expect(panel.locator('[role=alert]')).toContainText('文件 → 连接团队服务器');
  assert.equal(writes.length, 1);
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
  console.log('Verified personal saving, picker requests, JSON export, old copies, menu fallback and no upload.');
} finally {
  await browser?.close();
  await service?.close();
  await rm(dataDir, { recursive: true, force: true, maxRetries: 4 });
}
