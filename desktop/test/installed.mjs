// Run against the executable installed from the DMG or Windows setup package.
// All state belongs to this test. Never point it at an existing user profile.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright';
import { addRectangle, create, edit, expect, node, saved } from '../../tests/e2e/fixtures.mjs';

// Pass the 1.4.0 executable second to seed and upgrade a disposable profile.
// A single argument runs the separate fresh-install and restart check.
const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
assert.ok(process.argv.length === 3 || process.argv.length === 4, 'Usage: node desktop/test/installed.mjs <new executable> [1.4.0 executable]');
const candidate = { executablePath: process.argv[2], version };
const previous = process.argv.length === 4 ? { executablePath: process.argv[3], version: '1.4.0' } : null;
for (const target of [candidate, previous].filter(Boolean)) {
  assert.ok(target.executablePath && path.isAbsolute(target.executablePath), 'Supply the absolute path to the installed executable');
}
const userData = await mkdtemp(path.join(tmpdir(), 'flowline-desktop-'));
const flow = '桌面流程图', mind = '桌面思维导图';
const check = expect.configure({ timeout: 20_000 });

async function run({ executablePath, version }, ready, steps) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(FLOWLINE_|ELECTRON_|NODE_OPTIONS$|GITHUB_TOKEN$|GH_TOKEN$)/i.test(key)));
  const app = await _electron.launch({
    executablePath, env: { ...env, FLOWLINE_DESKTOP_TEST_DIR: userData },
    cwd: userData, timeout: 60_000, chromiumSandbox: true,
  });
  try {
    // Optional for local macOS runs on a shared desktop. Keep CI's default
    // visible-window behavior and do not modify the installed application.
    if (process.env.FLOWLINE_DESKTOP_TEST_HIDDEN === '1' && process.platform === 'darwin') {
      await app.evaluate(({ app, BrowserWindow }) => {
        app.dock.hide();
        const hide = win => {
          win.webContents.setBackgroundThrottling(false);
          win.setOpacity(0);
          win.setFocusable(false);
          win.on('show', () => win.hide());
          win.hide();
        };
        BrowserWindow.getAllWindows().forEach(hide);
        app.on('browser-window-created', (_, win) => hide(win));
      });
    }
    const errors = [];
    app.context().on('weberror', error => errors.push(error.error().name));
    const page = await app.firstWindow({ timeout: 45_000 });
    const runtime = await app.evaluate(({ app }) => ({
      packaged: app.isPackaged, version: app.getVersion(), profile: app.getPath('userData'), session: app.getPath('sessionData'),
    }));
    assert.equal(await realpath(runtime.profile), await realpath(userData), 'Refusing to edit outside the test profile');
    assert.equal(await realpath(runtime.session), await realpath(userData), 'Session storage must be isolated');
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
    const result = await steps(page, app);
    assert.deepEqual(errors, [], 'Unexpected renderer errors');
    return result;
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

async function checkTeamPicker(page, app) {
  await check(page.locator('#save-status')).toHaveAttribute('title', /已保存到这台电脑/);
  await page.getByRole('button', { name: '协作', exact: true }).click();
  await check(page.locator('[data-collab-create]')).toHaveCount(0);
  const [picker] = await Promise.all([
    app.waitForEvent('window', { timeout: 20_000 }),
    page.locator('[data-collab-action="connect-team"]').click(),
  ]);
  await check(picker.locator('#url')).toBeVisible();
  assert.equal(await picker.evaluate(() => typeof window.flowlineDesktop), 'undefined');
  await picker.locator('#url').fill(new URL(page.url()).origin);
  await picker.locator('button[type=submit]').click();
  await check(picker.locator('output')).toContainText('本机工作台');
  await Promise.all([picker.waitForEvent('close', { timeout: 20_000 }), picker.locator('button[type=button]').click()]);
  await page.keyboard.press('Escape');
  console.log('Verified personal storage, native team picker and rejection of the personal server address.');
}

// Use the application's own session and API. An external HTTP client has no
// access to the personal service. Compare the stored state and the visible UI.
async function readWorkspace(page) {
  const state = await page.evaluate(async () => {
    const account = await (await fetch('/api/account')).json();
    if (!account.authenticated || !account.subject) throw new Error('Missing desktop login');
    const response = await fetch('/api/workspace', { headers: { 'X-Flowline-Workspace-Owner': account.subject } });
    if (!response.ok) throw new Error('Cannot read desktop workspace');
    const { revision, workspace } = await response.json();
    return { subject: account.subject, revision, workspace };
  });
  assert.equal(state.workspace.documents.length, 2);
  return state;
}

async function verifySaved(page, expected) {
  const stored = await readWorkspace(page);
  assert.ok(stored.subject === expected.subject, 'Expected the original account');
  assert.equal(stored.revision, expected.revision);
  assert.deepEqual(stored.workspace, expected.workspace);
  for (const work of expected.workspace.documents) {
    await page.getByRole('button', { name: '打开' + work.name, exact: true }).click();
    await check(page.locator('#document-name')).toHaveValue(work.name);
    await check(page.locator('#canvas .canvas-node[role=button]')).toHaveCount(work.nodes.length);
    await check(page.locator('#canvas .canvas-edge')).toHaveCount(work.edges.length);
    for (const item of work.nodes) await check(node(page, item.label)).toBeVisible();
    await home(page);
  }
}

try {
  const source = previous || candidate;
  const original = await run(source, '#auth-name', async (page, app) => {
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
    if (!previous) await checkTeamPicker(page, app);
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
    const state = await readWorkspace(page);
    for (const [name, labels, edges] of [[flow, ['提交订单'], 0], [mind, ['新品发布', '发布准备'], 1]]) {
      const work = state.workspace.documents.find(item => item.name === name);
      assert.ok(work, 'Missing saved work: ' + name);
      assert.deepEqual(work.nodes.map(item => item.label).sort(), labels.sort());
      assert.equal(work.edges.length, edges);
    }
    return state;
  });
  console.log('Installed Flowline', source.version, 'created an account and saved a flowchart and a mind map.');

  let expected = original;
  if (previous) {
    expected = await run(candidate, '#dashboard', async (page, app) => {
      await verifySaved(page, original);
      for (const [name, before, after] of [[flow, '提交订单', '审核订单'], [mind, '发布准备', '发布完成']]) {
        await page.getByRole('button', { name: '打开' + name, exact: true }).click();
        await edit(page, node(page, before), after);
        await saved(page);
        if (name === flow) await checkTeamPicker(page, app);
        await home(page);
      }
      const changed = await readWorkspace(page);
      assert.ok(changed.subject === original.subject && changed.revision > original.revision);
      for (const old of original.workspace.documents) {
        const current = changed.workspace.documents.find(item => item.id === old.id);
        assert.ok(current, 'Missing upgraded work: ' + old.name);
        assert.equal(current.name, old.name);
        assert.deepEqual(current.edges, old.edges);
        assert.deepEqual(current.nodes.map(item => item.id), old.nodes.map(item => item.id));
        const labels = old.name === flow ? ['审核订单'] : ['新品发布', '发布完成'];
        assert.deepEqual(current.nodes.map(item => item.label).sort(), labels.sort());
      }
      return changed;
    });
    console.log('Upgraded the same profile from', previous.version, 'to', version, 'and saved both works.');
  }
  await run(candidate, '#dashboard', page => verifySaved(page, expected));
  console.log('Restart restored the session, document names, diagram labels and connections.');
} finally {
  await rm(userData, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
