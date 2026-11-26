import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium, type Page } from 'playwright';
import { openDatabase } from '../src/storage/db';
import {
  createAccount,
  enqueueTask,
  seedSettings,
  setAccountStatus,
  setSetting
} from '../src/storage/repository';
import { Scheduler } from '../src/scheduler/scheduler';

function fixture(): string {
  const impression = JSON.stringify({
    noteTarget: { type: 'NoteTarget', value: { noteId: 'scheduler-note' } }
  }).replace(/"/g, '&quot;');
  return `<!doctype html><html><body><main>
    <div class="note-card" data-impression="${impression}">
      <div class="note-card__cover"><img class="content" src="http://example.test/c.jpg"></div>
      <div class="note-card__body">
        <span class="note-card__title">调度测试笔记</span>
        <span class="note-card__time">2026-11-26 10:00</span>
        <div class="note-card__row note-card__row--stats">
          <div class="note-card__stat">81</div><div class="note-card__stat">0</div>
          <div class="note-card__stat">6</div><div class="note-card__stat">0</div>
          <div class="note-card__stat">0</div>
        </div>
      </div>
    </div>
  </main></body></html>`;
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-sched-'));
  const db = openDatabase({ filename: path.join(dir, 's.db'), backupBeforeMigration: false });
  seedSettings(db);
  const accountId = createAccount(db, '调度账号', path.join(dir, 'profile'));
  setAccountStatus(db, accountId, 'active');
  return { db, dir, accountId };
}

test('tick respects the 09:00-21:00 window and deduplicates by task_key', () => {
  const { db, dir, accountId } = setup();
  const scheduler = new Scheduler({ db, openPage: async () => { throw new Error('not used'); } });

  scheduler.tick(new Date(2026, 10, 26, 8, 0));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM monitoring_tasks').get() as { n: number }).n, 0);

  const now = new Date(2026, 10, 26, 10, 0);
  scheduler.tick(now);
  scheduler.tick(now);
  const tasks = db.prepare('SELECT task_key FROM monitoring_tasks').all() as Array<{ task_key: string }>;
  assert.equal(tasks.length, 1);
  assert.match(tasks[0].task_key, new RegExp(`^normal:${accountId}:2026-11-26:`));

  scheduler.tick(new Date(2026, 10, 26, 22, 0));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM monitoring_tasks').get() as { n: number }).n, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('runNext executes a real browser collection and persists snapshot + threshold event', async () => {
  const { db, dir, accountId } = setup();
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixture());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const profile = path.join(dir, 'browser');
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 900, height: 700 }
  });
  const page = context.pages()[0] ?? await context.newPage();

  const scheduler = new Scheduler({
    db,
    noteManagerUrl: `http://127.0.0.1:${port}/`,
    openPage: async () => page,
    closePage: async () => {}
  });
  const now = new Date(2026, 10, 26, 10, 0);
  scheduler.tick(now);
  try {
    assert.equal(await scheduler.runNext(now), true);
    const task = db.prepare('SELECT status FROM monitoring_tasks').get() as { status: string };
    assert.equal(task.status, 'succeeded');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM note_snapshots').get() as { n: number }).n, 1);
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM threshold_events').get() as { n: number }).n, 1);
    // 全局最小间隔：同一时刻不执行第二次采集
    assert.equal(await scheduler.runNext(now), false);
  } finally {
    await context.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** 用真实本地日期构造时刻，保证 created_at 的 date() 与调度自然日一致。 */
function atLocal(hour: number, minute: number): Date {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date;
}

function dateString(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function insertNote(
  db: ReturnType<typeof setup>['db'],
  accountId: number,
  publishedAt: string,
  status: 'monitoring' | 'reached'
): void {
  const ts = new Date().toISOString();
  db.prepare(
    `INSERT INTO notes
       (account_id, platform_note_id, published_at, current_status, first_seen_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(accountId, `sched-${accountId}-${publishedAt}`, publishedAt, status, ts, ts, ts);
}

function taskCount(db: ReturnType<typeof setup>['db']): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM monitoring_tasks').get() as { n: number }).n;
}

function anomalyCount(db: ReturnType<typeof setup>['db']): number {
  return (
    db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'account_error'").get() as {
      n: number;
    }
  ).n;
}

test('tick lowers collection frequency when all in-window notes are reached', () => {
  const reached = setup();
  const normal = setup();
  const todayStr = dateString(atLocal(9, 0));
  insertNote(reached.db, reached.accountId, `${todayStr} 08:00`, 'reached');
  insertNote(normal.db, normal.accountId, `${todayStr} 08:00`, 'monitoring');
  // 策略来自 system_settings：已达标账号间隔 = 基础间隔 × 3
  setSetting(reached.db, 'reached_interval_multiplier', '3');

  const reachedScheduler = new Scheduler({
    db: reached.db,
    openPage: async () => { throw new Error('not used'); }
  });
  const normalScheduler = new Scheduler({
    db: normal.db,
    openPage: async () => { throw new Error('not used'); }
  });

  // 09:45 → 10:00 跨越基础 45 分钟档位，但未跨越 135 分钟档位
  for (const at of [atLocal(9, 45), atLocal(10, 0)]) {
    reachedScheduler.tick(at);
    normalScheduler.tick(at);
  }
  assert.equal(taskCount(reached.db), 1, 'all-reached account must keep the longer interval');
  assert.equal(taskCount(normal.db), 2, 'account with unreached notes keeps the base interval');

  reached.db.close();
  normal.db.close();
  fs.rmSync(reached.dir, { recursive: true, force: true });
  fs.rmSync(normal.dir, { recursive: true, force: true });
});

test('notes near the window end get a priority task; older notes keep the normal slot', () => {
  const { db, dir, accountId } = setup();
  const today = atLocal(9, 0);
  const old = new Date(today);
  old.setDate(old.getDate() - 9); // monitor_days = 10：窗口起始日
  insertNote(db, accountId, `${dateString(today)} 08:00`, 'monitoring');

  const olderAccountId = createAccount(db, '旧笔记账号', path.join(dir, 'profile2'));
  setAccountStatus(db, olderAccountId, 'active');
  insertNote(db, olderAccountId, `${dateString(old)} 08:00`, 'monitoring');

  const scheduler = new Scheduler({
    db,
    openPage: async () => { throw new Error('not used'); }
  });
  scheduler.tick(today);

  const tasks = db
    .prepare('SELECT account_id, task_key, priority FROM monitoring_tasks ORDER BY account_id')
    .all() as Array<{ account_id: number; task_key: string; priority: number }>;
  assert.equal(tasks.length, 2);
  const near = tasks.find((t) => t.account_id === accountId);
  const older = tasks.find((t) => t.account_id === olderAccountId);
  assert.match(near!.task_key, new RegExp(`^near_end:${accountId}:`));
  assert.equal(near!.priority, 1);
  assert.match(older!.task_key, new RegExp(`^normal:${olderAccountId}:`));
  assert.equal(older!.priority, 0);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('security_check failure is not auto-retried and raises at most one anomaly reminder per day', async () => {
  const { db, dir, accountId } = setup();
  const firstAt = new Date(2026, 10, 26, 10, 0);
  const secondAt = new Date(2026, 10, 26, 11, 0);
  let collectCalls = 0;

  try {
    enqueueTask(db, {
      key: 'manual:security-1',
      accountId,
      kind: 'manual_check',
      scheduledAt: firstAt.toISOString()
    });
    const scheduler = new Scheduler({
      db,
      openPage: async () => ({} as Page),
      closePage: async () => {},
      collect: async () => {
        collectCalls += 1;
        return {
          ok: false as const,
          failure: {
            class: 'security_check' as const,
            message: '需要人工完成安全验证',
            at: firstAt.toISOString(),
            retryable: false
          }
        };
      }
    });

    assert.equal(await scheduler.runNext(firstAt), true);
    assert.equal(collectCalls, 1);
    const task = db
      .prepare('SELECT status, attempts FROM monitoring_tasks WHERE task_key = ?')
      .get('manual:security-1') as { status: string; attempts: number };
    assert.equal(task.status, 'failed');
    assert.equal(task.attempts, 1);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS n FROM monitoring_tasks WHERE status = 'queued'").get() as { n: number }).n,
      0,
      'security_check must never be auto-retried'
    );
    assert.equal(
      (db.prepare('SELECT monitor_status FROM accounts WHERE id = ?').get(accountId) as { monitor_status: string }).monitor_status,
      'paused_error'
    );
    assert.equal(anomalyCount(db), 1);

    scheduler.tick(new Date(2026, 10, 26, 12, 0));
    assert.equal(anomalyCount(db), 1, 'same-day tick must not add a second reminder');

    setAccountStatus(db, accountId, 'active');
    enqueueTask(db, {
      key: 'manual:security-2',
      accountId,
      kind: 'manual_check',
      scheduledAt: secondAt.toISOString()
    });
    assert.equal(await scheduler.runNext(secondAt), true);
    assert.equal(collectCalls, 2);
    assert.equal(anomalyCount(db), 2, 'recovery clears dedupe: same-day re-entry re-reminds');

    scheduler.tick(new Date(2026, 10, 27, 9, 0));
    assert.equal(anomalyCount(db), 3, 'next day re-reminds while still paused_error');
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
