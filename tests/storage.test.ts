import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/storage/db';
import {
  dashboard,
  createAccount,
  enqueueNotification,
  getNotificationByKey,
  getNumberSetting,
  getSnapshots,
  listNotesInWindow,
  hasThresholdEvent,
  insertThresholdEvent,
  recoverOnStartup,
  saveSnapshot,
  seedSettings,
  setSetting
} from '../src/storage/repository';

function tempDb(name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-xhs-'));
  const filename = path.join(dir, `${name}.db`);
  const db = openDatabase({ filename, backupBeforeMigration: false });
  seedSettings(db);
  return { db, dir, filename };
}

test('migrations apply once and settings hold taskbook defaults', () => {
  const { db, dir } = tempDb('migration');
  const versions = db.prepare('SELECT version FROM schema_migrations').all();
  assert.deepEqual(versions, [{ version: 1 }]);
  assert.equal(getNumberSetting(db, 'threshold_views'), 80);
  assert.equal(getNumberSetting(db, 'threshold_likes'), 5);
  assert.equal(getNumberSetting(db, 'monitor_days'), 10);
  setSetting(db, 'threshold_views', '100');
  assert.equal(getNumberSetting(db, 'threshold_views'), 100);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('snapshots are append-only and threshold event is unique', () => {
  const { db, dir } = tempDb('history');
  const accountId = createAccount(db, 'test', path.join(dir, 'profile'));
  const note = {
    platformNoteId: 'abc123',
    title: 'title',
    noteUrl: null,
    coverUrl: null,
    publishedAt: '2026-11-25T10:00:00+08:00'
  };
  const first = saveSnapshot(db, accountId, note, {
    views: 10,
    likes: 1,
    collectedAt: '2026-11-25T10:05:00+08:00'
  });
  const second = saveSnapshot(db, accountId, note, {
    views: 81,
    likes: 6,
    collectedAt: '2026-11-25T11:05:00+08:00'
  });
  assert.equal(first.notePk, second.notePk);
  const snapshots = getSnapshots(db, first.notePk);
  assert.equal(snapshots.length, 2);
  assert.deepEqual(
    snapshots.map((s) => s.views),
    [10, 81]
  );
  assert.equal(snapshots[0].views, 10, 'first snapshot must not be rewritten');

  const event = {
    notePk: first.notePk,
    firstReachedAt: '2026-11-25T11:05:00+08:00',
    viewsAtReach: 81,
    likesAtReach: 6,
    reason: 'both' as const,
    thresholdViews: 80,
    thresholdLikes: 5,
    snapshotId: second.snapshotId
  };
  assert.equal(insertThresholdEvent(db, event), true);
  assert.equal(insertThresholdEvent(db, event), false);
  assert.equal(hasThresholdEvent(db, first.notePk), true);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('notification key is idempotent', () => {
  const { db, dir } = tempDb('notify');
  const input = {
    key: 'threshold:1',
    type: 'threshold' as const,
    format: 'generic_json' as const,
    payloadJson: '{"hello":"world"}',
    scheduledAt: '2026-11-25T12:00:00+08:00'
  };
  const a = enqueueNotification(db, input);
  const b = enqueueNotification(db, input);
  assert.equal(a.created, true);
  assert.equal(b.created, false);
  assert.equal(a.id, b.id);
  assert.equal(getNotificationByKey(db, input.key)?.status, 'pending');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('startup recovery resets only sending notifications and running tasks', () => {
  const { db, dir } = tempDb('recover');
  const accountId = createAccount(db, 'test', path.join(dir, 'profile'));
  const now = '2026-11-25T12:00:00+08:00';
  for (const [key, status] of [
    ['s1', 'sending'],
    ['s2', 'sent'],
    ['s3', 'failed']
  ] as const) {
    enqueueNotification(db, {
      key,
      type: 'test',
      format: 'generic_json',
      payloadJson: '{}',
      scheduledAt: now
    });
    db.prepare('UPDATE notifications SET status = ? WHERE notification_key = ?').run(status, key);
  }
  for (const [key, status] of [
    ['t1', 'running'],
    ['t2', 'succeeded'],
    ['t3', 'queued']
  ] as const) {
    db.prepare(
      `INSERT INTO monitoring_tasks (task_key, account_id, kind, status, scheduled_at, created_at)
       VALUES (?, ?, 'normal', ?, ?, ?)`
    ).run(key, accountId, status, now, now);
  }
  recoverOnStartup(db, now);
  assert.deepEqual(
    db
      .prepare('SELECT notification_key, status FROM notifications ORDER BY notification_key')
      .all(),
    [
      { notification_key: 's1', status: 'pending' },
      { notification_key: 's2', status: 'sent' },
      { notification_key: 's3', status: 'failed' }
    ]
  );
  assert.deepEqual(
    db
      .prepare('SELECT task_key, status FROM monitoring_tasks ORDER BY task_key')
      .all(),
    [
      { task_key: 't1', status: 'queued' },
      { task_key: 't2', status: 'succeeded' },
      { task_key: 't3', status: 'queued' }
    ]
  );
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('listNotesInWindow filters by local natural days inclusively', () => {
  const { db, dir } = tempDb('window-list');
  const accountId = createAccount(db, 'test', path.join(dir, 'profile'));
  const now = new Date(2026, 10, 26, 12, 0, 0);
  for (const [id, published] of [
    ['in-start', '2026-11-17 00:01'],
    ['in-end', '2026-11-26 23:59'],
    ['out-before', '2026-11-16 23:59'],
    ['out-after', '2026-11-27 00:01']
  ] as const) {
    saveSnapshot(db, accountId, {
      platformNoteId: id, title: id, noteUrl: null, coverUrl: null, publishedAt: published
    }, { views: 1, likes: 0, collectedAt: now.toISOString() });
  }
  const rows = listNotesInWindow(db, 10, now);
  assert.deepEqual(rows.map((r) => r.platform_note_id).sort(), ['in-end', 'in-start']);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('dashboard reads persisted state', () => {
  const { db, dir } = tempDb('dashboard');
  const accountId = createAccount(db, 'test', path.join(dir, 'profile'));
  db.prepare("UPDATE accounts SET monitor_status = 'active' WHERE id = ?").run(accountId);
  saveSnapshot(db, accountId, {
    platformNoteId: 'n1',
    title: 't',
    noteUrl: null,
    coverUrl: null,
    publishedAt: null
  }, { views: 1, likes: 0, collectedAt: '2026-11-25T12:00:00+08:00' });
  const summary = dashboard(db);
  assert.equal(summary.totalAccounts, 1);
  assert.equal(summary.activeAccounts, 1);
  assert.equal(summary.monitoringNotes, 1);
  assert.equal(summary.lastCollectAt, '2026-11-25T12:00:00+08:00');
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
