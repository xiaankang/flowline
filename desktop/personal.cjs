// The renderer can only request the native picker. It cannot provide an
// address, document, credentials or an arbitrary IPC channel.
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('flowlineDesktop', {
  openTeamWindow: () => ipcRenderer.invoke('show-team-window').catch(() => false),
});
