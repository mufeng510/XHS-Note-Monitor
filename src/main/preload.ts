import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('api', {
  dashboard: () => ipcRenderer.invoke('dashboard:get'),
  listAccounts: () => ipcRenderer.invoke('accounts:list'),
  addAccount: (nickname: string) => ipcRenderer.invoke('accounts:add', nickname),
  setAccountStatus: (id: number, status: string) => ipcRenderer.invoke('accounts:status', id, status),
  openBrowser: (id: number) => ipcRenderer.invoke('accounts:openBrowser', id),
  checkLogin: (id: number) => ipcRenderer.invoke('accounts:checkLogin', id),
  manualCheckAccount: (id: number) => ipcRenderer.invoke('accounts:manualCheck', id),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSetting: (key: string, value: string) => ipcRenderer.invoke('settings:set', key, value),
  reachedNotes: () => ipcRenderer.invoke('notes:reached'),
  notesInWindow: (days: number) => ipcRenderer.invoke('notes:list', days),
  recentLogs: () => ipcRenderer.invoke('logs:recent'),
  notesDetail: (notePk: number) => ipcRenderer.invoke('notes:detail', notePk),
  statsAccountReached: (limit?: number) => ipcRenderer.invoke('stats:accountReached', limit),
  statsViewsRanking: (limit?: number) => ipcRenderer.invoke('stats:viewsRanking', limit),
  statsLikesRanking: (limit?: number) => ipcRenderer.invoke('stats:likesRanking', limit),
  statsDailyNew: (days?: number) => ipcRenderer.invoke('stats:dailyNew', days),
  statsAccountTrend: (days?: number) => ipcRenderer.invoke('stats:accountTrend', days),
  deleteAccount: (id: number) => ipcRenderer.invoke('accounts:delete', id),
  updateAccountRemark: (id: number, remark: string | null) =>
    ipcRenderer.invoke('accounts:updateRemark', id, remark),
  accountLogs: (accountId: number) => ipcRenderer.invoke('accounts:logs', accountId),
  listNotifications: (statusFilter?: string) => ipcRenderer.invoke('notifications:list', statusFilter),
  retryNotification: (id: number) => ipcRenderer.invoke('notifications:retry', id),
  backupDb: () => ipcRenderer.invoke('db:backup'),
  restoreDb: (backupName: string) => ipcRenderer.invoke('db:restore', backupName),
  manualCheckAll: () => ipcRenderer.invoke('manual:checkAll'),
  testWebhook: () => ipcRenderer.invoke('webhook:test'),
  openNote: (url: string) => ipcRenderer.invoke('note:open', url),
  getAppVersion: () => ipcRenderer.invoke('app:version'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (callback: (result: unknown) => void) =>
    ipcRenderer.on('update:status', (_event, result) => callback(result)),
  onUpdateProgress: (callback: (progress: unknown) => void) =>
    ipcRenderer.on('update:progress', (_event, progress) => callback(progress))
});
