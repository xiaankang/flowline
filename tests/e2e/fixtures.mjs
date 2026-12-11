import { test as base, expect } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { createFlowlineServer } from '../../server.mjs';

export const password = 'Browser-regression-2026!'; // Disposable, test-only accounts.

async function unusedPort() {
  const socket = net.createServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

export const test = base.extend({
  provider: async ({}, use) => {
    // Deterministic provider fixture: exercises real HTTP, never calls a paid model.
    const calls = [];
    const server = http.createServer(async (request, response) => {
      if (request.method !== 'POST' || request.url !== '/v1/chat/completions') { response.writeHead(404).end(); return; }
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      calls.push(JSON.parse(Buffer.concat(chunks).toString()));
      const graph = { kind: 'flow', title: '模拟模型生成流程', summary: '仅用于浏览器回归的固定模型响应。',
        nodes: [{ id: 'start', label: '收到需求', type: 'start' }, { id: 'end', label: '验收完成', type: 'end' }],
        edges: [{ source: 'start', target: 'end', label: '' }] };
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(graph) } }] }));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    try { await use({ origin: `http://127.0.0.1:${server.address().port}`, calls }); }
    finally { await new Promise(resolve => server.close(resolve)); }
  },
  app: async ({ provider }, use) => {
    const directory = await mkdtemp(path.join(tmpdir(), 'flowline-browser-'));
    let instance;
    try {
      const port = await unusedPort();
      const origin = `http://127.0.0.1:${port}`;
      // Deliberately do not inherit deployment settings, credentials or providers.
      instance = await createFlowlineServer({ env: { NODE_ENV: 'test', PORT: String(port), FLOWLINE_PUBLIC_ORIGIN: origin, FLOWLINE_DATA_DIR: directory, FLOWLINE_LLM_ALLOWED_ORIGINS: provider.origin } });
      await new Promise((resolve, reject) => instance.server.once('error', reject).listen(port, '127.0.0.1', resolve));
      const token = (await readFile(path.join(directory, 'setup-token'), 'utf8')).trim();
      const response = await fetch(origin + '/api/auth/setup', {
        method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
        body: JSON.stringify({ token, email: 'administrator@example.test', name: '回归管理员', password }),
      });
      expect(response.status, 'Isolated server bootstrap').toBe(201);
      await use({ origin });
    } finally {
      if (instance) await instance.close();
      await rm(directory, { recursive: true, force: true });
    }
  },
  context: async ({ browser, app }, use) => {
    const context = await browser.newContext({ baseURL: app.origin, viewport: { width: 1440, height: 1000 } });
    await use(context);
    await context.close();
  },
});
export { expect };

export async function register(page, { email = 'creator@example.test', name = '新用户' } = {}) {
  await page.goto('/auth?mode=register');
  await page.locator('#auth-name').fill(name);
  await page.locator('#auth-email').fill(email);
  await page.locator('#auth-password').fill(password);
  await page.locator('#auth-confirmPassword').fill(password);
  await page.locator('#auth-submit').click();
  await expect(page.locator('#dashboard')).toBeVisible();
  await expect(page.locator('.dash-work')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '从第一张图开始' })).toBeVisible();
}
export async function create(page, kind = 'flow', name = '浏览器回归作品') {
  await page.locator('[data-dash-focus="create"]').click();
  await page.locator(`.dash-create [data-dash-create="${kind}"]`).click();
  await expect(page.locator('#dashboard')).toBeHidden();
  await page.getByRole('textbox', { name: '文件名称', exact: true }).fill(name);
  await page.getByRole('textbox', { name: '文件名称', exact: true }).press('Tab');
  await expect(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(kind === 'mind' ? 1 : 0);
}
export const node = (page, label) => page.locator('#canvas .canvas-node[role=button]').filter({ has: page.locator('text').filter({ hasText: new RegExp(`^${label}$`) }) });
export async function edit(page, target, label) {
  await target.dblclick();
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).fill(label);
  await page.getByRole('textbox', { name: '编辑文字', exact: true }).press('Enter');
  await expect(page.locator('#inline-editor')).toHaveCount(0);
}
export async function addRectangle(page, label) {
  await page.getByRole('button', { name: '添加矩形', exact: true }).click();
  await edit(page, page.locator('#canvas .canvas-node[role=button].is-selected'), label);
}
export async function saved(page) {
  await expect(page.locator('#save-status')).toContainText('已保存');
  await expect(page.locator('#save-status')).not.toContainText('正在');
}
export async function workspace(page) {
  const account = await (await page.request.get('/api/account')).json();
  const response = await page.request.get('/api/workspace', { headers: { 'X-Flowline-Workspace-Owner': account.subject } });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).workspace;
}
