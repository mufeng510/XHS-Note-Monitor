import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/storage/db';
import { enqueueNotification, seedSettings, setSetting } from '../src/storage/repository';
import { drain, retryManually } from '../src/notification/service';
import { clearAccountAnomalyReminder, notifyAccountAnomaly } from '../src/notification/anomaly';
import type { WebhookSendResult } from '../src/notification/types';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-notify-'));
  const db = openDatabase({ filename: path.join(dir, 'test.db'), backupBeforeMigration: false });
  seedSettings(db);
  setSetting(db, 'webhook_enabled', '1');
  setSetting(db, 'webhook_url', 'https://example.invalid/hook');
  return { db, dir };
}

const now = new Date('2026-11-25T12:00:00Z');

function payload() {
  return JSON.stringify({
    type: 'threshold',
    accountNickname: '账号A',
    noteTitle: '笔记',
    noteUrl: 'u',
    publishedAt: null,
    views: 81,
    likes: 6,
    viewsThreshold: 80,
    likesThreshold: 5,
    reason: 'both',
    firstReachedAt: '2026-11-25T12:00:00+08:00'
  });
}

function row(db: ReturnType<typeof setup>['db'], key: string) {
  return db
    .prepare('SELECT status, attempt_count, scheduled_at FROM notifications WHERE notification_key = ?')
    .get(key) as { status: string; attempt_count: number; scheduled_at: string };
}

test('disabled webhook sends nothing', async () => {
  const { db, dir } = setup();
  setSetting(db, 'webhook_enabled', '0');
  enqueueNotification(db, {
    key: 'threshold:1', type: 'threshold', format: 'wecom',
    payloadJson: payload(), scheduledAt: now.toISOString()
  });
  assert.deepEqual(await drain(db, { now }), []);
  assert.equal(row(db, 'threshold:1').status, 'pending');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('successful send marks sent and never resends', async () => {
  const { db, dir } = setup();
  const calls: string[] = [];
  const send = async (url: string): Promise<WebhookSendResult> => {
    calls.push(url);
    return { ok: true, httpStatus: 200, error: null, retryable: false };
  };
  enqueueNotification(db, {
    key: 'threshold:2', type: 'threshold', format: 'wecom',
    payloadJson: payload(), scheduledAt: now.toISOString()
  });
  await drain(db, { now, send });
  assert.equal(row(db, 'threshold:2').status, 'sent');
  assert.equal(row(db, 'threshold:2').attempt_count, 1);
  await drain(db, { now, send });
  assert.equal(calls.length, 1, 'sent notification must not be sent again');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('retryable failure backs off; exhausted attempts fail the notification', async () => {
  const { db, dir } = setup();
  setSetting(db, 'webhook_max_attempts', '2');
  // service reads max_attempts from the row default (3); update directly to shorten the test
  enqueueNotification(db, {
    key: 'threshold:3', type: 'threshold', format: 'wecom',
    payloadJson: payload(), scheduledAt: now.toISOString()
  });
  db.prepare('UPDATE notifications SET max_attempts = 2 WHERE notification_key = ?').run('threshold:3');
  const failing = async (): Promise<WebhookSendResult> => ({
    ok: false, httpStatus: 503, error: 'HTTP 503', retryable: true
  });

  await drain(db, { now, send: failing });
  const first = row(db, 'threshold:3');
  assert.equal(first.status, 'pending');
  assert.equal(first.attempt_count, 1);
  assert.ok(first.scheduled_at > now.toISOString());

  const later = new Date(now.getTime() + 130_000);
  await drain(db, { now: later, send: failing });
  assert.equal(row(db, 'threshold:3').status, 'failed');
  assert.equal(row(db, 'threshold:3').attempt_count, 2);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM notification_attempts').get() as { n: number }).n,
    2
  );

  assert.equal(retryManually(db, 1, later), true);
  assert.equal(row(db, 'threshold:3').status, 'pending');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('crash recovery of sending notification preserves idempotency key', async () => {
  const { db, dir } = setup();
  enqueueNotification(db, {
    key: 'init:run-1', type: 'init_summary', format: 'generic_json',
    payloadJson: JSON.stringify({ type: 'init_summary', windowStart: '2026-11-16', windowEnd: '2026-11-25', groups: [], totalReached: 0 }),
    scheduledAt: now.toISOString()
  });
  db.prepare("UPDATE notifications SET status = 'sending' WHERE notification_key = 'init:run-1'").run();
  assert.equal(retryManually(db, 1, now), false, 'sending is not "failed"');
  db.prepare("UPDATE notifications SET status = 'pending' WHERE notification_key = 'init:run-1'").run();
  const re = enqueueNotification(db, {
    key: 'init:run-1', type: 'init_summary', format: 'generic_json',
    payloadJson: '{}', scheduledAt: now.toISOString()
  });
  assert.equal(re.created, false);
  assert.equal(row(db, 'init:run-1').status, 'pending');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function anomalyInput(now: Date) {
  return {
    accountId: 7,
    nickname: '异常账号',
    errorClass: 'captcha',
    occurredAt: now.toISOString(),
    now
  };
}

test('account anomaly reminder deduplicates by account and local natural day', () => {
  const { db, dir } = setup();
  const morning = new Date(2026, 10, 26, 9, 0);
  const evening = new Date(2026, 10, 26, 20, 0);

  const first = notifyAccountAnomaly(db, anomalyInput(morning));
  const second = notifyAccountAnomaly(db, anomalyInput(evening));

  assert.equal(first.created, true);
  assert.equal(second.created, false, 'same account + same local day must remind at most once');
  assert.equal(first.key, second.key);
  const rows = db
    .prepare("SELECT notification_key, type FROM notifications WHERE type = 'account_error'")
    .all() as Array<{ notification_key: string; type: string }>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].notification_key, first.key);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('recovery clears dedupe: same-day re-entry and the next day each create a fresh reminder', () => {
  const { db, dir } = setup();
  const day1Morning = new Date(2026, 10, 26, 9, 0);
  const day1Evening = new Date(2026, 10, 26, 19, 0);
  const day2 = new Date(2026, 10, 27, 9, 0);

  const first = notifyAccountAnomaly(db, anomalyInput(day1Morning));
  assert.equal(first.created, true);
  assert.equal(notifyAccountAnomaly(db, anomalyInput(day1Evening)).created, false);

  assert.equal(clearAccountAnomalyReminder(db, 7), true, 'recovery clears the dedupe marker');
  assert.equal(clearAccountAnomalyReminder(db, 7), false, 'no pending anomaly: nothing to clear');

  const afterRecovery = notifyAccountAnomaly(db, anomalyInput(day1Evening));
  assert.equal(afterRecovery.created, true, 'same day after recovery must allow a fresh reminder');
  assert.notEqual(afterRecovery.key, first.key);

  const nextDay = notifyAccountAnomaly(db, anomalyInput(day2));
  assert.equal(nextDay.created, true, 'cross-day anomaly must re-remind');
  assert.notEqual(nextDay.key, afterRecovery.key);

  assert.equal(
    (db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'account_error'").get() as { n: number }).n,
    3
  );
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('anomaly notification enqueue failure never throws into the collection path', () => {
  const { db, dir } = setup();
  db.close();
  assert.doesNotThrow(() => notifyAccountAnomaly(db, anomalyInput(new Date(2026, 10, 26, 9, 0))));
  assert.doesNotThrow(() => clearAccountAnomalyReminder(db, 7));
  fs.rmSync(dir, { recursive: true, force: true });
});
