import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startupAdvice } from './startup.mjs';
import { startLocalService } from './service.mjs';
import { serverOrigin, isSameSite } from './origins.mjs';

app.setName('Flowline');
if (process.env.FLOWLINE_DESKTOP_TEST_DIR) {
  app.setPath('userData', process.env.FLOWLINE_DESKTOP_TEST_DIR);
  app.setPath('sessionData', app.getPath('userData'));
}
const profile = app.getPath('userData');
const mac = process.platform === 'darwin';
const connectPage = pathToFileURL(join(import.meta.dirname, 'connect.html')).href;
const windows = new Map();
const isolated = { nodeIntegration: false, contextIsolation: true, sandbox: true, webviewTag: false };
let local, picker, quitting = false;

function focus(win) {
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function restrictSession(ses, origin, headers) {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const allowed = isSameSite(url, origin) || url.startsWith('blob:' + origin + '/') ||
      (details.resourceType === 'image' && url.startsWith('data:image/'));
    callback({ cancel: !allowed });
  });
  if (headers) ses.webRequest.onBeforeSendHeaders((details, callback) => {
    if (isSameSite(details.url, origin)) Object.assign(details.requestHeaders, headers);
    callback({ requestHeaders: details.requestHeaders });
  });
}

async function workspace(origin) {
  if (windows.has(origin)) return focus(windows.get(origin));
  const personal = origin === local.origin;
  const key = personal ? 'personal' : 'team-' + createHash('sha256').update(origin).digest('hex');
  const ses = session.fromPartition('persist:' + key);
  restrictSession(ses, origin, personal ? local.headers : undefined);
  const win = new BrowserWindow({
    width: 1440, height: 940, minWidth: 840, minHeight: 570, show: false,
    backgroundColor: '#f5f6fb', title: 'Flowline',
    webPreferences: { ...isolated, session: ses, ...(personal ? { preload: join(import.meta.dirname, 'personal.cjs') } : {}) },
  });
  windows.set(origin, win);
  win.on('closed', () => windows.delete(origin));
  win.on('page-title-updated', (e, title) => {
    e.preventDefault();
    win.setTitle(title + (personal ? ' · 本机' : ' · ' + origin));
  });
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-redirect']) contents.on(event, (e, url) => {
    if (!isSameSite(url, origin)) e.preventDefault();
  });
  contents.on('will-prevent-unload', e => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning', message: '还有修改未保存', detail: '离开可能会丢失这些修改。',
      buttons: ['继续编辑', '放弃并离开'], defaultId: 0, cancelId: 0,
    });
    if (choice === 1) e.preventDefault();
  });
  try {
    await win.loadURL(origin + '/');
    if (!win.isDestroyed()) focus(win);
  } catch (error) {
    if (!win.isDestroyed()) win.destroy();
    throw error;
  }
}

function connect() {
  if (picker) return focus(picker);
  picker = new BrowserWindow({
    width: 510, height: 346, resizable: false, autoHideMenuBar: true,
    webPreferences: { ...isolated, partition: 'connect', preload: join(import.meta.dirname, 'connect.cjs') },
  });
  picker.setMenu(null);
  picker.on('closed', () => { picker = null; });
  picker.webContents.on('will-navigate', e => e.preventDefault());
  picker.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  picker.loadURL(connectPage);
}

ipcMain.handle('show-team-window', event => {
  const source = event.sender;
  if (!local || source !== windows.get(local.origin)?.webContents || event.senderFrame !== source.mainFrame ||
      !isSameSite(source.getURL(), local.origin)) return false;
  connect();
  return true;
});

ipcMain.handle('connect-to-flowline', async (event, input) => {
  const source = event.sender;
  if (source !== picker?.webContents || event.senderFrame !== source.mainFrame || source.getURL() !== connectPage)
    return '请在连接窗口中操作';
  const origin = serverOrigin(input);
  if (!origin) return '请输入 HTTPS 站点地址，本机服务也可以使用 HTTP。';
  if (origin === local.origin) return '这是本机工作台，请输入团队服务器地址。';
  try {
    const res = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(8000), redirect: 'error' });
    const body = await res.json();
    if (!res.ok || !body?.ok || body.storage !== 'sqlite' || !body.version) return '未找到可用的 Flowline 服务';
    if (picker?.webContents === source) await workspace(origin);
    return '';
  } catch { return '无法连接，请检查服务器地址和网络。'; }
});

function installMenu() {
  const home = () => workspace(local.origin).catch(() => dialog.showErrorBox('无法打开工作台', '请重新启动 Flowline。'));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' }] : []),
    { label: '文件', submenu: [
      { label: '本机工作台', click: home },
      { label: '连接团队服务器…', click: connect },
      { type: 'separator' }, { role: 'close', label: '关闭窗口' },
      ...(!mac ? [{ role: 'quit', label: '退出 Flowline' }] : []),
    ] },
    { role: 'editMenu', label: '编辑' },
    { label: '视图', submenu: [{ role: 'reload', label: '刷新' }, { role: 'togglefullscreen', label: '全屏' }] },
    { role: 'windowMenu', label: '窗口' },
    { label: '帮助', submenu: [
      { label: '使用手册', click: () => shell.openExternal('https://github.com/xiaankang/flowline/blob/v' + app.getVersion() + '/docs/USER_GUIDE.md') },
      { label: '查看新版本', click: () => shell.openExternal('https://github.com/xiaankang/flowline/releases/latest') },
    ] },
  ]));
  const reopen = () => { if (!quitting) home(); };
  app.on('activate', reopen);
  app.on('second-instance', reopen);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('window-all-closed', () => { if (!mac) app.quit(); });
  app.on('will-quit', e => {
    if (quitting || !local) return;
    e.preventDefault();
    quitting = true;
    // All windows have accepted beforeunload. Finish durable writes once,
    // without starting a second asynchronous quit sequence on macOS.
    const personal = session.fromPartition('persist:personal');
    personal.flushStorageData();
    Promise.all([personal.cookies.flushStore(), local.close()]).then(
      () => app.exit(0),
      () => { console.error('Flowline failed to finish shutdown'); app.exit(1); },
    );
  });
  app.whenReady().then(async () => {
    local = await startLocalService({ dataDir: join(profile, 'workspace') });
    installMenu();
    await workspace(local.origin);
  }).catch(error => {
    console.error('Flowline startup failed:', error.code || error.name);
    dialog.showErrorBox('无法启动 Flowline', startupAdvice(error) + '\n\n本机数据目录\n' + join(profile, 'workspace'));
    app.quit();
  });
}
