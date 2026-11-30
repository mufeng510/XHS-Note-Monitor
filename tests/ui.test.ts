import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

// Playwright 的 addInitScript 参数只能传可序列化数据；函数须在 init script 内部定义。
const apiData = {
  dashboard: {
    totalAccounts: 3, activeAccounts: 2, errorAccounts: 1, monitoringNotes: 12,
    todayReached: 4, totalReached: 30, todayNotifications: 2, lastCollectAt: '2026-11-26T09:30:00+08:00'
  },
  reachedNotes: [
    {
      id: 1, platform_note_id: 'n1', title: '达标笔记', note_url: 'https://example.test/n1',
      cover_url: null, published_at: '2026-11-25 10:00', latest_views: 81, latest_likes: 6,
      reach_reason: 'both', first_reached_at: '2026-11-25T12:00:00+08:00', account_nickname: '账号A'
    },
    {
      id: 2, platform_note_id: 'n2', title: '另一篇笔记', note_url: null,
      cover_url: null, published_at: '2026-11-20 10:00', latest_views: 200, latest_likes: 1,
      reach_reason: 'views', first_reached_at: '2026-11-20T12:00:00+08:00', account_nickname: '账号B'
    }
  ],
  accounts: [
    { id: 1, nickname: '账号A', remark: '', login_status: 'logged_in', monitor_status: 'active', user_data_dir: 'x', last_success_at: '2026-11-26 09:00', last_error_at: '', monitored_note_count: 8 },
    { id: 2, nickname: '账号B', remark: '备用', login_status: 'expired', monitor_status: 'paused_error', user_data_dir: 'y', last_success_at: '', last_error_at: '2026-11-25 20:00', monitored_note_count: 4 }
  ],
  settings: {
    threshold_views: '80', threshold_likes: '5', monitor_days: '10', monitor_start_time: '09:00',
    monitor_end_time: '21:00', webhook_url: '', webhook_format: 'wecom', webhook_enabled: '0',
    webhook_timeout_ms: '10000', webhook_max_attempts: '3', log_level: 'info', autostart: '0'
  },
  logs: [{ ts: '2026-11-26T09:00:00', level: 'info', module: 'Scheduler', event: 'TICK', message: 'ok' }],
  windowNotes: [{
    id: 1, platform_note_id: 'n1', title: '窗口内笔记', note_url: null, cover_url: null,
    published_at: '2026-11-25 10:00', latest_views: 81, latest_likes: 6,
    current_status: 'reached', nickname: '账号A'
  }],
  detail: {
    note: {
      id: 1, platform_note_id: 'n1', title: '详情 <img src=x onerror=alert(1)>', account_nickname: '账号A',
      published_at: '2026-11-25 10:00', current_status: 'reached', latest_views: 81, latest_likes: 6,
      note_url: 'https://example.test/n1'
    },
    snapshots: [
      { collected_at: '2026-11-25 11:00', views: 60, likes: 3, collect_status: 'ok' },
      { collected_at: '2026-11-25 12:00', views: 81, likes: 6, collect_status: 'ok' }
    ],
    thresholdEvents: [{
      first_reached_at: '2026-11-25T12:00:00+08:00', reach_reason: 'both',
      views_at_reach: 81, likes_at_reach: 6, threshold_views: 80, threshold_likes: 5
    }],
    notifications: [{ id: 9, type: 'reached', status: 'failed', attempt_count: 3, last_error: 'timeout' }]
  },
  notifications: [
    { id: 9, type: 'reached', status: 'failed', scheduled_at: '2026-11-25T12:05:00+08:00', attempt_count: 3, last_error: 'timeout', note_ids_json: [1] }
  ],
  accountLogs: [{ ts: '2026-11-25T20:00:00', level: 'error', module: 'Collector', event: 'RISK', message: 'captcha' }],
  stats: {
    accountReached: [{ nickname: '账号A', reached_count: 5 }, { nickname: '账号B', reached_count: 2 }],
    viewsRanking: [{ title: '另一篇笔记', latest_views: 200 }, { title: '达标笔记', latest_views: 81 }],
    likesRanking: [{ title: '达标笔记', latest_likes: 6 }],
    dailyNew: [{ day: '2026-11-25', new_reached: 2 }],
    accountTrend: [{ nickname: '账号A', day: '2026-11-25', views: 81, likes: 6 }]
  }
};

test('管理界面在真实浏览器中渲染全部页面与交互', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-ui-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1280, height: 800 }
  });
  const page = context.pages()[0] ?? await context.newPage();
  await page.addInitScript((data) => {
    const w = window as unknown as {
      api: unknown;
      __savedSettings: Array<[string, string]>;
      __calls: Record<string, unknown[]>;
      __emitUpdateStatus: (result: unknown) => void;
      __emitUpdateProgress: (progress: unknown) => void;
    };
    let accounts = data.accounts.slice();
    const settings = Object.assign({}, data.settings);
    w.__savedSettings = [];
    w.__calls = { updateRemark: [], manualCheck: [], checkLogin: [], retry: [], deleteAccount: [], restore: [], installUpdate: [] };
    // Electron 的 contextBridge.exposeInMainWorld('api', ...) 会定义不可配置的属性。
    // 必须按同样方式注入，才能捕获渲染脚本顶层 `const api` 与之冲突导致整页失效的问题。
    Object.defineProperty(w, 'api', {
      configurable: false,
      writable: false,
      enumerable: true,
      value: {
        dashboard: async () => data.dashboard,
        reachedNotes: async () => data.reachedNotes,
        listAccounts: async () => accounts,
        notesInWindow: async () => data.windowNotes,
        notesDetail: async () => data.detail,
        statsAccountReached: async () => data.stats.accountReached,
        statsViewsRanking: async () => data.stats.viewsRanking,
        statsLikesRanking: async () => data.stats.likesRanking,
        statsDailyNew: async () => data.stats.dailyNew,
        statsAccountTrend: async () => data.stats.accountTrend,
        addAccount: async () => {
          accounts = accounts.concat([{ id: 3, nickname: '账号C', remark: '', login_status: 'unknown', monitor_status: 'new', user_data_dir: 'z', last_success_at: '', last_error_at: '', monitored_note_count: 0 }]);
          return 3;
        },
        setAccountStatus: async () => {},
        openBrowser: async () => true,
        checkLogin: async (id: number) => { w.__calls.checkLogin.push(id); return 'logged_in'; },
        manualCheckAccount: async (id: number) => { w.__calls.manualCheck.push(id); },
        updateAccountRemark: async (id: number, remark: string) => { w.__calls.updateRemark.push([id, remark]); },
        accountLogs: async () => data.accountLogs,
        deleteAccount: async (id: number) => { w.__calls.deleteAccount.push(id); },
        listNotifications: async () => data.notifications,
        retryNotification: async (id: number) => { w.__calls.retry.push(id); return true; },
        backupDb: async () => ({ ok: true, path: 'C:\\backup\\monitor.db' }),
        restoreDb: async () => { w.__calls.restore.push(true); return { ok: true }; },
        getSettings: async () => settings,
        setSetting: async (key: string, value: string) => { w.__savedSettings.push([key, value]); settings[key as keyof typeof settings] = value; },
        recentLogs: async () => data.logs,
        manualCheckAll: async () => 2,
        testWebhook: async () => [{ ok: true }],
        openNote: async () => {},
        getAppVersion: async () => '9.9.9',
        checkUpdate: async () => ({
          status: 'available',
          info: {
            version: '9.9.10', currentVersion: '9.9.9',
            releaseUrl: 'https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v9.9.10',
            downloadUrl: 'https://github.com/mufeng510/XHS-Note-Monitor/releases/download/v9.9.10/setup.exe',
            fileName: 'setup.exe', size: 300000000, publishedAt: null
          }
        }),
        installUpdate: async () => { w.__calls.installUpdate.push(true); return true; },
        onUpdateStatus: (callback: (result: unknown) => void) => { w.__emitUpdateStatus = callback; },
        onUpdateProgress: (callback: (progress: unknown) => void) => { w.__emitUpdateProgress = callback; }
      }
    });
  }, apiData);
  const url = pathToFileURL(path.resolve('src/ui/index.html')).href;
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#stats .stat b')?.textContent === '3');
    assert.deepEqual(pageErrors, [], '渲染进程不得有脚本错误（否则全部交互失效）');
    const statText = await page.locator('#stats').innerText();
    assert.match(statText, /账号总数/);
    assert.match(statText, /今日新增达标/);

    // 自动更新：主进程推送新版本 → 横幅 → 进度 → 安装 → 稍后
    assert.match(await page.locator('#current-version').innerText(), /v9\.9\.9/);
    const updateInfo = {
      version: '9.9.10', currentVersion: '9.9.9',
      releaseUrl: 'https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v9.9.10',
      downloadUrl: 'https://github.com/mufeng510/XHS-Note-Monitor/releases/download/v9.9.10/setup.exe',
      fileName: 'setup.exe', size: 300000000, publishedAt: null
    };
    await page.evaluate((info) => (window as unknown as { __emitUpdateStatus: (r: unknown) => void }).__emitUpdateStatus({ status: 'available', info }), updateInfo);
    assert.equal(await page.locator('#update-banner').isVisible(), true);
    assert.match(await page.locator('#update-banner-text').innerText(), /9\.9\.10/);
    await page.evaluate(() => (window as unknown as { __emitUpdateProgress: (p: unknown) => void }).__emitUpdateProgress({ downloaded: 150000000, total: 300000000, percent: 50 }));
    assert.match(await page.locator('#update-banner-text').innerText(), /50%/);
    await page.locator('[data-action="update-install"]').click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.installUpdate), [true]);
    await page.locator('[data-action="update-dismiss"]').click();
    assert.equal(await page.locator('#update-banner').isVisible(), false);

    // 达标笔记：筛选 / 排序 / 搜索
    await page.locator('nav button[data-tab="notes"]').click();
    await page.waitForSelector('#notes.active');
    assert.equal(await page.locator('#notes-table tbody tr').count(), 2);
    assert.match(await page.locator('#notes-table tbody').innerText(), /账号A/);
    await page.locator('#notes-search').fill('另一');
    assert.equal(await page.locator('#notes-table tbody tr').count(), 1);
    assert.match(await page.locator('#notes-table tbody').innerText(), /另一篇笔记/);
    await page.locator('[data-action="reset-notes-filter"]').click();
    await page.locator('#notes-sort').selectOption('views_desc');
    assert.match(await page.locator('#notes-table tbody tr').first().innerText(), /另一篇笔记/);

    // 笔记详情：字段、SVG 曲线、转义、通知重试入口
    await page.locator('#notes-table [data-action="detail"]').first().click();
    await page.waitForSelector('#detail-modal:not([hidden])');
    const detailText = await page.locator('#detail-content').innerText();
    assert.match(detailText, /浏览量历史曲线/);
    assert.match(detailText, /点赞数历史曲线/);
    assert.match(detailText, /timeout/);
    assert.equal(await page.locator('#detail-content svg polyline').count(), 2);
    assert.equal(await page.locator('#detail-content img').count(), 0, '标题中的 HTML 必须被转义');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#detail-modal', { state: 'hidden' });

    // 笔记管理：状态筛选
    await page.locator('nav button[data-tab="note-manager"]').click();
    await page.waitForSelector('#note-manager.active');
    assert.equal(await page.locator('#manager-table tbody tr').count(), 2);
    await page.locator('#manager-status').selectOption('reached');
    assert.equal(await page.locator('#manager-table tbody tr').count(), 2);
    await page.locator('#manager-status').selectOption('collect_error');
    assert.match(await page.locator('#manager-table tbody').innerText(), /没有符合条件的笔记/);

    // 数据统计：五个面板
    await page.locator('nav button[data-tab="stats-page"]').click();
    await page.waitForSelector('#stats-page.active');
    assert.match(await page.locator('#stats-account-reached').innerText(), /账号A/);
    assert.match(await page.locator('#stats-views-ranking').innerText(), /200/);
    assert.match(await page.locator('#stats-likes-ranking').innerText(), /点赞数/);
    assert.match(await page.locator('#stats-daily-new').innerText(), /2026-11-25/);
    assert.match(await page.locator('#stats-account-trend').innerText(), /账号A/);

    // 账号管理：备注 / 手动检查 / 日志 / 删除二次确认
    await page.locator('nav button[data-tab="accounts"]').click();
    await page.waitForSelector('#accounts.active');
    assert.match(await page.locator('#accounts-table tbody').innerText(), /账号A/);
    assert.match(await page.locator('#accounts-table thead').innerText(), /备注/);
    await page.locator('[data-action="edit-remark"]').first().click();
    await page.locator('#remark-input').fill('测试备注');
    await page.locator('[data-action="save-remark"]').click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.updateRemark), [[1, '测试备注']]);
    await page.locator('[data-action="manual-check"]').first().click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.manualCheck), [1]);
    await page.locator('[data-action="check-login"]').first().click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.checkLogin), [1]);
    assert.match(await page.locator('#account-action-result').innerText(), /已登录/);
    assert.match(await page.locator('#accounts-table tbody').innerText(), /已登录/);
    await page.locator('[data-action="view-logs"]').first().click();
    assert.match(await page.locator('#account-log-view').innerText(), /captcha/);
    await page.keyboard.press('Escape');
    await page.locator('[data-action="delete-account"]').first().click();
    assert.equal(await page.locator('#confirm-modal').isVisible(), true);
    await page.locator('[data-action="confirm-ok"]').click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.deleteAccount), [1]);

    // 通知管理：失败筛选与手动重发
    await page.locator('nav button[data-tab="notifications"]').click();
    await page.waitForSelector('#notifications.active');
    assert.match(await page.locator('#notifications-table tbody').innerText(), /timeout/);
    await page.locator('[data-action="retry-notification"]').first().click();
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.retry), [9]);

    // 系统设置：新增字段回填、保存、密钥不出现
    await page.locator('nav button[data-tab="settings"]').click();
    await page.waitForSelector('#settings.active');
    assert.equal(await page.locator('#threshold_views').inputValue(), '80');
    assert.equal(await page.locator('#webhook_format').inputValue(), 'wecom');
    assert.equal(await page.locator('#webhook_timeout_ms').inputValue(), '10000');
    assert.equal(await page.locator('#webhook_max_attempts').inputValue(), '3');
    assert.equal(await page.locator('#log_level').inputValue(), 'info');
    assert.equal(await page.locator('body').innerHTML().then((h) => h.includes('webhook_secret')), false);
    await page.locator('#webhook_timeout_ms').fill('15000');
    await page.locator('[data-action="save-webhook"]').click();
    const saved = await page.evaluate(() => (window as unknown as { __savedSettings: Array<[string, string]> }).__savedSettings);
    assert.ok(saved.some(([k, v]) => k === 'webhook_timeout_ms' && v === '15000'));
    await page.locator('#log_level').selectOption('warn');
    await page.locator('[data-action="save-log"]').click();
    assert.match(await page.locator('#log-result').innerText(), /warn/);

    // 手动检查更新：mock 返回新版本后横幅重新出现
    await page.locator('[data-action="check-update"]').click();
    assert.equal(await page.locator('#update-banner').isVisible(), true);
    await page.locator('[data-action="update-dismiss"]').click();

    // 数据库备份与恢复（恢复需二次确认）
    await page.locator('[data-action="backup-db"]').click();
    assert.match(await page.locator('#db-result').innerText(), /备份成功/);
    await page.locator('#restore-path').fill('C:\\backup\\monitor.db');
    await page.locator('[data-action="restore-db"]').click();
    assert.equal(await page.locator('#confirm-modal').isVisible(), true);
    await page.locator('[data-action="confirm-ok"]').click();
    assert.match(await page.locator('#db-result').innerText(), /恢复成功/);
    assert.deepEqual(await page.evaluate(() => (window as unknown as { __calls: Record<string, unknown[]> }).__calls.restore), [true]);

    // 按天数查看
    await page.locator('nav button[data-tab="window-notes"]').click();
    await page.waitForSelector('#window-notes.active');
    assert.match(await page.locator('#window-notes-table tbody').innerText(), /窗口内笔记/);
    await page.locator('#window-days').fill('30');
    await page.locator('[data-action="refresh-window-notes"]').click();
    assert.match(await page.locator('#window-range').innerText(), /共 1 篇/);

    // 添加账号
    await page.locator('nav button[data-tab="accounts"]').click();
    await page.waitForSelector('#accounts.active');
    await page.locator('#new-nickname').fill('账号C');
    await page.locator('[data-action="add-account"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#accounts-table tbody tr').length === 3);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
