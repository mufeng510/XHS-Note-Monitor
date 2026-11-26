import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/storage/db';
import { createAccount, seedSettings, setSetting } from '../src/storage/repository';
import { processBatch } from '../src/core/pipeline';
import { createInitSummary } from '../src/core/init-summary';
import type { CollectionBatch } from '../src/collector/browser-collector';

const now = new Date(2026, 10, 26, 10, 0, 0);

function batch(accountId: number, taskId: number, noteId: string, views: number, likes: number): CollectionBatch {
  return {
    accountId,
    taskId,
    collectedAt: now.toISOString(),
    notes: [{
      fields: {
        platformNoteId: noteId,
        title: `笔记 ${noteId}`,
        noteUrl: null,
        coverUrl: null,
        publishedAt: '2026-11-26T09:00:00+08:00',
        views,
        likes,
        comments: 0,
        collects: 0,
        shares: 0,
        noteType: null,
        isProductNote: null
      },
      capturedAt: now.toISOString(),
      isComplete: true,
      missingFields: []
    }],
    failures: [],
    listState: { cardsSeen: 1, dedupedCount: 1, lazyLoadCompleted: true }
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-init-'));
  const db = openDatabase({ filename: path.join(dir, 'i.db'), backupBeforeMigration: false });
  seedSettings(db);
  setSetting(db, 'webhook_enabled', '1');
  setSetting(db, 'webhook_url', 'https://example.invalid/hook');
  const a1 = createAccount(db, '账号A', path.join(dir, 'a1'));
  const a2 = createAccount(db, '账号B', path.join(dir, 'a2'));
  for (const taskId of [1, 2, 3]) {
    db.prepare(
      `INSERT INTO monitoring_tasks (id, task_key, account_id, kind, status, scheduled_at, created_at)
       VALUES (?, ?, ?, 'init_scan', 'running', ?, ?)`
    ).run(taskId, `init:${taskId}`, taskId === 3 ? a2 : a1, now.toISOString(), now.toISOString());
  }
  return { db, dir, a1, a2 };
}

test('初始化扫描只记录达标事件；汇总通知合并所有账号为一条且幂等', () => {
  const { db, dir, a1, a2 } = setup();
  for (const [accountId, taskId, noteId] of [
    [a1, 1, 'n1'], [a2, 2, 'n2']
  ] as const) {
    const result = processBatch({
      db, accountId, taskId, batch: batch(accountId, taskId, noteId, 100, 9), now, mode: 'init'
    });
    assert.equal(result.reached, 1);
    assert.equal(result.notificationsCreated, 0, 'init mode must not send per-note notifications');
  }

  const summary = createInitSummary(db, [a1, a2], now);
  assert.equal(summary.created, true);
  assert.equal(summary.totalReached, 2);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type='init_summary'").get() as { n: number }).n, 1);
  const payload = JSON.parse(
    (db.prepare("SELECT payload_json FROM notifications WHERE type='init_summary'").get() as { payload_json: string }).payload_json
  ) as { groups: unknown[]; totalReached: number };
  assert.equal(payload.groups.length, 2);
  assert.equal(payload.totalReached, 2);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM threshold_events WHERE notification_id IS NOT NULL').get() as { n: number }).n,
    2
  );

  const repeated = createInitSummary(db, [a1, a2], now);
  assert.equal(repeated.created, false);
  assert.equal(repeated.id, summary.id);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM notifications').get() as { n: number }).n, 1);

  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('初始化后的新达标笔记单独通知，不与历史汇总重复', () => {
  const { db, dir, a1 } = setup();
  processBatch({ db, accountId: a1, taskId: 1, batch: batch(a1, 1, 'old', 100, 9), now, mode: 'init' });
  createInitSummary(db, [a1], now);
  const later = new Date(now.getTime() + 60 * 60 * 1000);
  const result = processBatch({
    db, accountId: a1, taskId: 2, batch: batch(a1, 2, 'new', 120, 10), now: later, mode: 'normal'
  });
  assert.equal(result.notificationsCreated, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type='threshold'").get() as { n: number }).n, 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type='init_summary'").get() as { n: number }).n, 1);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
