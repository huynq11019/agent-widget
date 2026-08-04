const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  fetchQuota: () => ipcRenderer.invoke('fetch-quota'),
  quitApp: () => ipcRenderer.send('quit-app'),
  loadSettings: () => ipcRenderer.invoke('load-settings'),
  saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),
  testTelegram: () => ipcRenderer.invoke('test-telegram')
});
