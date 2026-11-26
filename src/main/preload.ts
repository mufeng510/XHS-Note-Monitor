import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('api', {
  dashboard: () => ipcRenderer.invoke('dashboard:get'),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  addAccount: (nickname: string) => ipcRenderer.invoke('accounts:add', nickname),
  setAccountStatus: (id: number, status: string) => ipcRenderer.invoke('accounts:status', id, status),
  openBrowser: (id: number) => ipcRenderer.invoke('accounts:openBrowser', id),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key: string, value: string) => ipcRenderer.invoke('settings:set', key, value),
  reachedNotes: () => ipcRenderer.invoke('notes:reached'),
  notesInWindow: (days: number) => ipcRenderer.invoke('notes:list', days),
  recentLogs: () => ipcRenderer.invoke('logs:recent'),
  manualCheckAll: () => ipcRenderer.invoke('manual:checkAll'),
  testWebhook: () => ipcRenderer.invoke('webhook:test'),
  openNote: (url: string) => ipcRenderer.invoke('note:open', url)
});
