// Run against the executable installed from the DMG or Windows setup package.
// All state belongs to this test. Never point it at an existing user profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { addRectangle, create, edit, expect, node, saved } from '../../tests/e2e/fixtures.mjs';

const executablePath = process.argv[2];
assert.ok(executablePath && path.isAbsolute(executablePath), 'Supply the absolute path to the installed executable');
const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
const userData = await mkdtemp(path.join(tmpdir(), 'flowline-desktop-'));
const flow = '桌面流程图', mind = '桌面思维导图';
const check = expect.configure({ timeout: 20_000 });

async function run(ready, steps) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(FLOWLINE_|ELECTRON_|NODE_OPTIONS$|GITHUB_TOKEN$|GH_TOKEN$)/i.test(key)));
  const app = await _electron.launch({
    executablePath, env: { ...env, FLOWLINE_DESKTOP_TEST_DIR: userData },
    cwd: userData, timeout: 60_000, chromiumSandbox: true,
  });
  try {
    const errors = [];
    app.context().on('weberror', error => errors.push(error.error().name));
    const page = await app.firstWindow({ timeout: 45_000 });
    const runtime = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged, version: app.getVersion(), profile: app.getPath('userData'),
    }));
    assert.equal(await realpath(runtime.profile), await realpath(userData), 'Refusing to edit outside the test profile');
    assert.equal(runtime.packaged, true);
    assert.equal(runtime.version, version);
    page.setDefaultTimeout(20_000);
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\//);
    await check(page.locator(ready)).toBeVisible();
    // A browser outside the app should not have access to its local server.
    const external = await fetch(new URL('/api/health', page.url()), { redirect: 'manual', signal: AbortSignal.timeout(5000) });
    assert.equal(external.status, 403);
    await external.body?.cancel();
    const health = await page.evaluate(async () => (await fetch('/api/health')).json());
    assert.ok(health.ok && health.version === version && health.storage === 'sqlite');
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    await steps(page);
    assert.deepEqual(errors, [], 'Unexpected renderer errors');
  } finally {
    const child = app.process();
    const exited = child.exitCode !== null || child.signalCode !== null ? Promise.resolve()
      : new Promise(resolve => child.once('exit', resolve));
    let timer;
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
          child.kill();
          reject(new Error('Flowline failed to quit in 25 seconds'));
        }, 25_000);
      });
      await Promise.race([Promise.all([app.close(), exited]), timeout]);
      assert.equal(child.signalCode, null);
      assert.equal(child.exitCode, 0, 'Expected a clean exit');
    } finally { clearTimeout(timer); }
  }
}

async function home(page) {
  await page.getByRole('button', { name: '返回作品工作台', exact: true }).click();
  await check(page.locator('#dashboard')).toBeVisible();
}

try {
  await run('#auth-name', async page => {
    const password = randomUUID() + 'Aa1!';
    await page.locator('#auth-name').fill('桌面用户');
    await check(page.locator('#auth-token')).toBeHidden();
    await check(page.locator('#setup-help')).toBeHidden();
    await page.locator('#auth-email').fill('desktop@example.test');
    await page.locator('#auth-password').fill(password);
    await page.locator('#auth-confirmPassword').fill(password);
    await page.locator('#auth-submit').click();
    await check(page.locator('#dashboard')).toBeVisible();
    await check(page.locator('.dash-work')).toHaveCount(0);

    await create(page, 'flow', flow);
    await addRectangle(page, '提交订单');
    await saved(page);
    await home(page);

    await create(page, 'mind', mind);
    await edit(page, node(page, '中心主题'), '新品发布');
    await node(page, '新品发布').click();
    await page.keyboard.press('Tab');
    const editor = page.getByRole('textbox', { name: '编辑文字', exact: true });
    await editor.fill('发布准备');
    await editor.press('Enter');
    await check(node(page, '发布准备')).toBeVisible();
    await saved(page);
    await home(page);
  });
  console.log('Installed Flowline', version, 'created an account and saved a flowchart and a mind map.');

  await run('#dashboard', async page => {
    for (const [name, labels, edges] of [[flow, ['提交订单'], 0], [mind, ['新品发布', '发布准备'], 1]]) {
      await page.getByRole('button', { name: '打开' + name, exact: true }).click();
      await check(page.locator('#document-name')).toHaveValue(name);
      await check(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(labels.length);
      await check(page.locator('#canvas .canvas-edge')).toHaveCount(edges);
      for (const label of labels) await check(node(page, label)).toBeVisible();
      await home(page);
    }
  });
  console.log('Restart restored the session, document names, diagram labels and connections.');
} finally {
  await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
