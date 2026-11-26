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
  reachedNotes: [{
    id: 1, platform_note_id: 'n1', title: '达标笔记', note_url: 'https://example.test/n1',
    cover_url: null, published_at: '2026-11-25 10:00', latest_views: 81, latest_likes: 6,
    reach_reason: 'both', first_reached_at: '2026-11-25T12:00:00+08:00', account_nickname: '账号A'
  }],
  accounts: [
    { id: 1, nickname: '账号A', login_status: 'logged_in', monitor_status: 'active', user_data_dir: 'x' },
    { id: 2, nickname: '账号B', login_status: 'expired', monitor_status: 'paused_error', user_data_dir: 'y' }
  ],
  settings: {
    threshold_views: '80', threshold_likes: '5', monitor_days: '10', monitor_start_time: '09:00',
    monitor_end_time: '21:00', webhook_url: '', webhook_format: 'wecom', webhook_enabled: '0', autostart: '0'
  },
  logs: [{ ts: '2026-11-26T09:00:00', level: 'info', module: 'Scheduler', event: 'TICK', message: 'ok' }],
  windowNotes: [{
    id: 1, platform_note_id: 'n1', title: '窗口内笔记', note_url: null, cover_url: null,
    published_at: '2026-11-25 10:00', latest_views: 81, latest_likes: 6,
    current_status: 'reached', nickname: '账号A'
  }]
};

test('管理界面在真实浏览器中渲染仪表盘、达标笔记、账号与设置', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-ui-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 1280, height: 800 }
  });
  const page = context.pages()[0] ?? await context.newPage();
  await page.addInitScript((data) => {
    let accounts = data.accounts.slice();
    (window as unknown as { api: unknown }).api = {
      dashboard: async () => data.dashboard,
      reachedNotes: async () => data.reachedNotes,
      listAccounts: async () => accounts,
      notesInWindow: async () => data.windowNotes,
      addAccount: async () => { accounts = accounts.concat([{ id: 3, nickname: '账号C', login_status: 'unknown', monitor_status: 'new', user_data_dir: 'z' }]); return 3; },
      setAccountStatus: async () => {},
      openBrowser: async () => true,
      getSettings: async () => data.settings,
      setSetting: async () => {},
      recentLogs: async () => data.logs,
      manualCheckAll: async () => 2,
      testWebhook: async () => [{ ok: true }],
      openNote: async () => {}
    };
  }, apiData);
  const url = pathToFileURL(path.resolve('src/ui/index.html')).href;
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('#stats .stat b')?.textContent === '3');
    const statText = await page.locator('#stats').innerText();
    assert.match(statText, /账号总数/);
    assert.match(statText, /今日新增达标/);

    const notesText = await page.locator('#notes-table tbody').innerText();
    assert.match(notesText, /达标笔记/);
    assert.match(notesText, /账号A/);

    await page.locator('nav button[data-tab="accounts"]').click();
    await page.waitForSelector('#accounts.active');
    const accountsText = await page.locator('#accounts-table tbody').innerText();
    assert.match(accountsText, /账号A/);
    assert.match(accountsText, /账号B/);

    await page.locator('nav button[data-tab="settings"]').click();
    await page.waitForSelector('#settings.active');
    assert.equal(await page.locator('#threshold_views').inputValue(), '80');
    assert.equal(await page.locator('#webhook_format').inputValue(), 'wecom');

    await page.locator('nav button[data-tab="window-notes"]').click();
    await page.waitForSelector('#window-notes.active');
    assert.match(await page.locator('#window-notes-table tbody').innerText(), /窗口内笔记/);
    await page.locator('#window-days').fill('30');
    await page.locator('#refresh-window-notes').click();
    assert.match(await page.locator('#window-range').innerText(), /共 1 篇/);

    await page.locator('nav button[data-tab="accounts"]').click();
    await page.waitForSelector('#accounts.active');
    await page.locator('#add-account').click();
    await page.waitForFunction(() => document.querySelectorAll('#accounts-table tbody tr').length === 3);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
});
