// 把真实账号采集结果导入应用数据库，供管理界面查看。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { openDatabase } from '../dist/src/storage/db.js';
import {
  createAccount, dashboard, enqueueTask, listAccounts, listNotesInWindow,
  seedSettings, setSetting
} from '../dist/src/storage/repository.js';
import { collect } from '../dist/src/collector/browser-collector.js';
import { processBatch } from '../dist/src/core/pipeline.js';
import { createInitSummary } from '../dist/src/core/init-summary.js';

const userData = path.join(process.env.APPDATA ?? '', 'XHS Note Monitor');
const profile = path.join(userData, 'accounts', 'account_001');
fs.mkdirSync(userData, { recursive: true });

const db = openDatabase({ filename: path.join(userData, 'monitor.db'), backupDir: path.join(userData, 'backups') });
seedSettings(db);
let account = listAccounts(db).find((a) => a.user_data_dir === profile);
if (!account) {
  const id = createAccount(db, '我是葡萄干', profile);
  account = { id, nickname: '我是葡萄干', user_data_dir: profile, login_status: 'logged_in', monitor_status: 'active' };
}
db.prepare("UPDATE accounts SET login_status = 'logged_in', monitor_status = 'active' WHERE id = ?").run(account.id);

const context = await chromium.launchPersistentContext(profile, {
  headless: false, viewport: { width: 1280, height: 800 }
});
const now = new Date();
try {
  const page = context.pages()[0] ?? await context.newPage();
  const result = await collect(page, {
    navigationTimeoutMs: 30000, totalTimeoutMs: 90000, lazyWaitMs: 1500, maxScrollRounds: 12
  }, account.id, 1);
  if (!result.ok) throw new Error(JSON.stringify(result.failure));

  // 首次导入用 365 天窗口，让历史笔记也落库；随后恢复默认 10 天监控窗口。
  setSetting(db, 'monitor_days', '365');
  enqueueTask(db, {
    key: `init:${account.id}:${now.toISOString()}`,
    accountId: account.id, kind: 'init_scan', scheduledAt: now.toISOString()
  });
  const taskId = (db.prepare('SELECT MAX(id) AS id FROM monitoring_tasks').get()).id;
  const pipeline = processBatch({
    db, accountId: account.id, taskId, batch: result.batch, now, mode: 'init'
  });
  db.prepare("UPDATE monitoring_tasks SET status = 'succeeded' WHERE id = ?").run(taskId);
  const summary = createInitSummary(db, [account.id], now);
  setSetting(db, 'monitor_days', '10');

  console.log(JSON.stringify({
    account: account.nickname,
    pipeline,
    initSummary: { created: summary.created, totalReached: summary.totalReached },
    dashboard: dashboard(db),
    days10: listNotesInWindow(db, 10, now).length,
    days60: listNotesInWindow(db, 60, now).map((n) => ({ title: n.title, publishedAt: n.published_at })),
    days365: listNotesInWindow(db, 365, now).length
  }, null, 2));
} finally {
  await context.close();
  db.close();
}
