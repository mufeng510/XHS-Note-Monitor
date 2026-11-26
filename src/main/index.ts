import { app, BrowserWindow, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type { BrowserContext } from 'playwright';
import { openDatabase, type Db } from '../storage/db';
import {
  createAccount,
  dashboard,
  enqueueNotification,
  enqueueTask,
  getSetting,
  listAccounts,
  listNotesInWindow,
  recoverOnStartup,
  seedSettings,
  setAccountStatus,
  setSetting,
  SETTING_DEFAULTS
} from '../storage/repository';
import { Scheduler } from '../scheduler/scheduler';
import { drain } from '../notification/service';

let db: Db;
let scheduler: Scheduler;
const contexts = new Map<number, BrowserContext>();

function chromiumPath(): string | undefined {
  // 打包版：优先使用安装包内随附的 Chromium
  const bundled = path.join(
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? '',
    'playwright', 'chromium-1255', 'chrome-win64', 'chrome.exe'
  );
  if (fs.existsSync(bundled)) return bundled;
  // 开发版：Playwright 默认下载的浏览器
  try {
    const expected = chromium.executablePath();
    if (fs.existsSync(expected)) return expected;
  } catch {
    // ignore
  }
  return undefined;
}

async function openAccountContext(accountId: number, userDataDir: string): Promise<BrowserContext> {
  const existing = contexts.get(accountId);
  if (existing) return existing;
  fs.mkdirSync(userDataDir, { recursive: true });
  const executablePath = chromiumPath();
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: false,
    viewport: { width: 1280, height: 800 },
    ...(executablePath ? { executablePath } : {})
  });
  context.on('close', () => {
    contexts.delete(accountId);
    setAccountStatus(db, accountId, 'paused_error');
  });
  contexts.set(accountId, context);
  return context;
}

function registerIpc(): void {
  ipcMain.handle('dashboard:get', () => dashboard(db));

  ipcMain.handle('accounts:list', () => listAccounts(db));

  ipcMain.handle('accounts:add', (_event, nickname: string) => {
    const base = path.join(app.getPath('userData'), 'accounts');
    const next = fs.existsSync(base)
      ? fs.readdirSync(base).filter((n) => n.startsWith('account_')).length + 1
      : 1;
    const dir = path.join(base, `account_${String(next).padStart(3, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    return createAccount(db, nickname, dir);
  });

  ipcMain.handle('accounts:status', (_event, id: number, status: string) => {
    setAccountStatus(db, id, status);
  });

  ipcMain.handle('accounts:openBrowser', async (_event, id: number) => {
    const account = listAccounts(db).find((a) => a.id === id);
    if (!account) return false;
    const context = await openAccountContext(id, account.user_data_dir);
    const page = context.pages()[0] ?? await context.newPage();
    await page.goto('https://creator.xiaohongshu.com/new/note-manager');
    await page.bringToFront();
    return true;
  });

  ipcMain.handle('settings:get', () => {
    const out: Record<string, string> = {};
    for (const s of SETTING_DEFAULTS) {
      if (s.key === 'webhook_secret') continue; // 密钥不暴露给渲染进程
      out[s.key] = getSetting(db, s.key) ?? s.value;
    }
    return out;
  });

  ipcMain.handle('settings:set', (_event, key: string, value: string) => {
    setSetting(db, key, value);
    if (key === 'autostart') {
      app.setLoginItemSettings({ openAtLogin: value === '1' });
    }
  });

  ipcMain.handle('notes:reached', () => {
    return db
      .prepare(
        `SELECT n.id, n.platform_note_id, n.title, n.note_url, n.cover_url, n.published_at,
                n.latest_views, n.latest_likes, te.reach_reason, te.first_reached_at,
                a.nickname AS account_nickname
         FROM threshold_events te
         JOIN notes n ON n.id = te.note_id
         JOIN accounts a ON a.id = n.account_id
         ORDER BY te.first_reached_at DESC LIMIT 200`
      )
      .all();
  });

  ipcMain.handle('notes:list', (_event, days: number) =>
    listNotesInWindow(db, days, new Date())
  );

  ipcMain.handle('logs:recent', () => {
    return db.prepare('SELECT ts, level, module, event, message FROM operation_logs ORDER BY ts DESC LIMIT 200').all();
  });

  ipcMain.handle('manual:checkAll', () => {
    const now = new Date().toISOString();
    let created = 0;
    for (const account of listAccounts(db)) {
      if (account.monitor_status !== 'active') continue;
      const key = `manual:${account.id}:${Date.now()}`;
      if (enqueueTask(db, { key, accountId: account.id, kind: 'manual_check', scheduledAt: now })) {
        created += 1;
      }
    }
    return created;
  });

  ipcMain.handle('webhook:test', async () => {
    const now = new Date().toISOString();
    enqueueNotification(db, {
      key: `test:${Date.now()}`,
      type: 'test',
      format: (getSetting(db, 'webhook_format') ?? 'generic_json') as 'generic_json' | 'wecom' | 'feishu' | 'dingtalk',
      payloadJson: JSON.stringify({ type: 'test' }),
      scheduledAt: now
    });
    return drain(db, { now: new Date(), limit: 1 });
  });

  ipcMain.handle('note:open', (_event, url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: 'XHS Note Monitor',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, '../../ui/index.html'));
}

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  db = openDatabase({ filename: path.join(userData, 'monitor.db'), backupDir: path.join(userData, 'backups') });
  seedSettings(db);
  recoverOnStartup(db, new Date().toISOString());
  app.setLoginItemSettings({ openAtLogin: getSetting(db, 'autostart') === '1' });

  scheduler = new Scheduler({
    db,
    openPage: async (accountId, userDataDir) => {
      const context = await openAccountContext(accountId, userDataDir);
      return context.pages()[0] ?? await context.newPage();
    }
  });
  registerIpc();
  createWindow();
  scheduler.start(60_000);
  void scheduler.runNext(new Date());
});

app.on('window-all-closed', () => {
  scheduler?.stop();
  db?.close();
  app.quit();
});
