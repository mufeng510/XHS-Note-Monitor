import { app, BrowserWindow, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import type { BrowserContext } from 'playwright';
import { detectLoginStatus } from '../collector/login-status';
import { openDatabase, type Db } from '../storage/db';
import {
  createAccount,
  dashboard,
  deleteAccount,
  enqueueNotification,
  enqueueTask,
  getNoteDetail,
  getNumberSetting,
  getSetting,
  listAccountLogs,
  listAccounts,
  listNotifications,
  listNotesInWindow,
  logOperation,
  recoverOnStartup,
  seedSettings,
  setAccountLoginStatus,
  setAccountStatus,
  setSetting,
  SETTING_DEFAULTS,
  statsAccountReached,
  statsAccountTrend,
  statsDailyNew,
  statsLikesRanking,
  statsViewsRanking,
  updateAccountRemark,
  type NotificationStatusFilter
} from '../storage/repository';
import { Scheduler } from '../scheduler/scheduler';
import { drain, retryManually } from '../notification/service';
import { checkForUpdate, downloadUpdate, installUpdateSilently, type UpdateResult } from './updater';

let db: Db;
let scheduler: Scheduler;
let mainWindow: BrowserWindow | undefined;
let updateTimer: NodeJS.Timeout | undefined;
const contexts = new Map<number, BrowserContext>();

function dbFile(): string {
  return path.join(app.getPath('userData'), 'monitor.db');
}

function backupDir(): string {
  return path.join(app.getPath('userData'), 'backups');
}

function backupStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function positiveInt(value: unknown): number | undefined {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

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

function startScheduler(): void {
  scheduler = new Scheduler({
    db,
    openPage: async (accountId, userDataDir) => {
      const context = await openAccountContext(accountId, userDataDir);
      return context.pages()[0] ?? await context.newPage();
    }
  });
  scheduler.start(60_000);
  void scheduler.runNext(new Date());
}

async function performUpdateCheck(): Promise<UpdateResult> {
  const result = await checkForUpdate(app.getVersion());
  mainWindow?.webContents.send('update:status', result);
  return result;
}

function startUpdateChecks(): void {
  // 启动后稍等再检查，避免与数据库初始化 / 调度抢资源。
  setTimeout(() => void performUpdateCheck(), 3_000);
  // 长时间运行时每 6 小时复查一次；短时间断网自动恢复。
  updateTimer = setInterval(() => void performUpdateCheck(), 6 * 60 * 60 * 1000);
}

function registerIpc(): void {
  ipcMain.handle('app:version', () => app.getVersion());

  ipcMain.handle('update:check', () => performUpdateCheck());

  ipcMain.handle('update:install', async () => {
    if (!app.isPackaged) throw new Error('开发环境不支持安装更新，请使用安装包运行');
    const result = await checkForUpdate(app.getVersion());
    if (result.status !== 'available' || !result.info) {
      throw new Error(result.message ?? '当前没有可用更新');
    }
    const installer = await downloadUpdate(result.info, (progress) => {
      mainWindow?.webContents.send('update:progress', progress);
    });
    installUpdateSilently(installer, process.execPath);
    // 留出时间让 IPC 回复到达渲染进程，再退出由安装包接管。
    setTimeout(() => app.exit(0), 500);
    return true;
  });

  ipcMain.handle('dashboard:get', () => dashboard(db));

  ipcMain.handle('accounts:list', () => listAccounts(db));

  ipcMain.handle('accounts:add', (_event, nickname: string) => {
    const base = path.join(app.getPath('userData'), 'accounts');
    const next = fs.existsSync(base)
      ? fs.readdirSync(base).filter((n) => n.startsWith('account_')).length + 1
      : 1;
    const dir = path.join(base, `account_${String(next).padStart(3, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    const id = createAccount(db, nickname, dir);
    logOperation(db, {
      module: 'Account',
      event: 'ACCOUNT_CREATED',
      message: `新增账号 #${id}「${nickname}」`,
      accountId: id
    });
    return id;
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

  // 人工登录完成后由用户触发：用同一独立 profile 打开正常页面判定登录态并落库。
  ipcMain.handle('accounts:checkLogin', async (_event, id: number) => {
    const account = listAccounts(db).find((a) => a.id === id);
    if (!account) return undefined;
    const context = await openAccountContext(id, account.user_data_dir);
    const page = context.pages()[0] ?? await context.newPage();
    const status = await detectLoginStatus(page, {
      navigationTimeoutMs: getNumberSetting(db, 'navigation_timeout_ms'),
      waitTimeoutMs: Math.min(getNumberSetting(db, 'navigation_timeout_ms'), 15_000)
    });
    setAccountLoginStatus(db, id, status);
    logOperation(db, {
      module: 'Account',
      event: 'LOGIN_CHECKED',
      message: `账号 ${id} 登录检测完成：${status}`,
      accountId: id,
      detail: { status }
    });
    // 登录确认后，新账号即可进入监控（否则 monitor_status=new 会被调度器跳过）。
    if (status === 'logged_in' && account.monitor_status === 'new') {
      setAccountStatus(db, id, 'active');
    }
    await page.bringToFront();
    return status;
  });

  // 单账号手动检查：显式触发的任务允许从 new 状态进入采集，processBatch 会置为 active。
  ipcMain.handle('accounts:manualCheck', (_event, id: number) => {
    const account = listAccounts(db).find((a) => a.id === id);
    if (!account) return false;
    const key = `manual:${id}:${Date.now()}`;
    const created = enqueueTask(db, {
      key,
      accountId: id,
      kind: 'manual_check',
      scheduledAt: new Date().toISOString()
    });
    logOperation(db, {
      module: 'Account',
      event: 'MANUAL_CHECK_QUEUED',
      message: `账号 ${id} 手动检查${created ? '已入队' : '入队跳过（同键任务已存在）'}`,
      accountId: id
    });
    return created;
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

  ipcMain.handle('notes:detail', (_event, notePk: number) => {
    const pk = positiveInt(notePk);
    return pk === undefined ? undefined : getNoteDetail(db, pk);
  });

  ipcMain.handle('stats:accountReached', (_event, limit?: number) =>
    statsAccountReached(db, limit ?? 20)
  );
  ipcMain.handle('stats:viewsRanking', (_event, limit?: number) =>
    statsViewsRanking(db, limit ?? 20)
  );
  ipcMain.handle('stats:likesRanking', (_event, limit?: number) =>
    statsLikesRanking(db, limit ?? 20)
  );
  ipcMain.handle('stats:dailyNew', (_event, days?: number) =>
    statsDailyNew(db, days ?? 10, new Date())
  );
  ipcMain.handle('stats:accountTrend', (_event, days?: number) =>
    statsAccountTrend(db, days ?? 10, new Date())
  );

  ipcMain.handle('accounts:delete', (_event, id: number) => {
    const accountId = positiveInt(id);
    const ok = accountId === undefined ? false : deleteAccount(db, accountId);
    if (ok && accountId !== undefined) {
      logOperation(db, {
        level: 'warn',
        module: 'Account',
        event: 'ACCOUNT_DELETED',
        message: `账号 #${accountId} 已软删除，历史数据保留`,
        accountId
      });
    }
    return ok;
  });
  ipcMain.handle('accounts:updateRemark', (_event, id: number, remark: string | null) => {
    const accountId = positiveInt(id);
    const ok = accountId === undefined ? false : updateAccountRemark(db, accountId, remark);
    if (ok && accountId !== undefined) {
      logOperation(db, {
        module: 'Account',
        event: 'ACCOUNT_REMARK_UPDATED',
        message: `账号 #${accountId} 备注已更新`,
        accountId
      });
    }
    return ok;
  });
  ipcMain.handle('accounts:logs', (_event, accountId: number) => {
    const id = positiveInt(accountId);
    return id === undefined ? [] : listAccountLogs(db, id);
  });

  ipcMain.handle('notifications:list', (_event, statusFilter?: NotificationStatusFilter) =>
    listNotifications(db, statusFilter)
  );
  ipcMain.handle('notifications:retry', (_event, id: number) => {
    const notificationId = positiveInt(id);
    return notificationId === undefined
      ? false
      : retryManually(db, notificationId, new Date());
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

  ipcMain.handle('db:backup', async () => {
    try {
      const dir = backupDir();
      fs.mkdirSync(dir, { recursive: true });
      const destination = path.join(dir, `manual-backup-${backupStamp()}.db`);
      await db.backup(destination);
      logOperation(db, {
        module: 'Database',
        event: 'DB_BACKUP',
        message: `数据库备份成功：${destination}`,
        detail: { path: destination }
      });
      return { ok: true, path: destination };
    } catch (error) {
      const message = String(error).slice(0, 200);
      try {
        logOperation(db, { level: 'error', module: 'Database', event: 'DB_BACKUP_FAILED', message });
      } catch {
        // 日志失败不影响错误返回
      }
      return { ok: false, error: message };
    }
  });

  // 破坏性操作：仅由 UI 显式调用；调用前 UI 必须二次确认。
  ipcMain.handle('db:restore', async (_event, backupName: string) => {
    try {
      const dir = backupDir();
      const source = path.resolve(dir, path.basename(String(backupName)));
      if (path.dirname(source) !== path.resolve(dir) || !source.endsWith('.db')) {
        return { ok: false, error: 'invalid backup file name' };
      }
      if (!fs.existsSync(source)) return { ok: false, error: 'backup file not found' };

      // 覆盖前先完整备份当前库，便于二次回滚。
      fs.mkdirSync(dir, { recursive: true });
      const safety = path.join(dir, `pre-restore-${backupStamp()}.db`);
      await db.backup(safety);

      scheduler.stop();
      for (const context of contexts.values()) await context.close().catch(() => undefined);
      contexts.clear();
      db.close();

      const file = dbFile();
      fs.copyFileSync(source, file);
      for (const suffix of ['-wal', '-shm']) {
        const sidecar = `${file}${suffix}`;
        if (fs.existsSync(sidecar)) fs.rmSync(sidecar, { force: true });
      }
      db = openDatabase({ filename: file, backupDir: dir });
      seedSettings(db);
      recoverOnStartup(db, new Date().toISOString());
      startScheduler();
      logOperation(db, {
        level: 'warn',
        module: 'Database',
        event: 'DB_RESTORE',
        message: `数据库已从 ${path.basename(source)} 恢复，回滚副本 ${path.basename(safety)}`,
        detail: { source: path.basename(source), safety: path.basename(safety) }
      });
      return { ok: true, path: safety };
    } catch (error) {
      const message = String(error).slice(0, 200);
      try {
        logOperation(db, { level: 'error', module: 'Database', event: 'DB_RESTORE_FAILED', message });
      } catch {
        // 日志失败不影响错误返回；恢复失败时旧连接可能已关闭，无法写日志。
      }
      return { ok: false, error: message };
    }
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
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  mainWindow = win;
}

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  fs.mkdirSync(userData, { recursive: true });
  db = openDatabase({ filename: dbFile(), backupDir: backupDir() });
  seedSettings(db);
  recoverOnStartup(db, new Date().toISOString());
  app.setLoginItemSettings({ openAtLogin: getSetting(db, 'autostart') === '1' });

  registerIpc();
  createWindow();
  startScheduler();
  startUpdateChecks();
});

app.on('window-all-closed', () => {
  if (updateTimer) clearInterval(updateTimer);
  scheduler?.stop();
  db?.close();
  app.quit();
});
