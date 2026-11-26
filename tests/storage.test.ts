import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/storage/db';
import {
  dashboard,
  createAccount,
  deleteAccount,
  enqueueNotification,
  getNoteDetail,
  getNotificationByKey,
  getNumberSetting,
  getSnapshots,
  listAccountLogs,
  listAccounts,
  listNotifications,
  listNotesInWindow,
  hasThresholdEvent,
  insertThresholdEvent,
  recoverOnStartup,
  saveSnapshot,
  seedSettings,
  setSetting,
  statsAccountReached,
  statsAccountTrend,
  statsDailyNew,
  statsLikesRanking,
  statsViewsRanking,
  updateAccountRemark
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

test('getNoteDetail returns base info, snapshot history, reach event and linked notifications', () => {
  const { db, dir } = tempDb('detail');
  const accountId = createAccount(db, '账号A', path.join(dir, 'profile'));
  const note = {
    platformNoteId: 'detail-1', title: '详情笔记', noteUrl: 'https://example.test/n1',
    coverUrl: null, publishedAt: '2026-11-25 10:00'
  };
  const first = saveSnapshot(db, accountId, note, {
    views: 10, likes: 1, collectedAt: '2026-11-25T10:00:00+08:00'
  });
  const second = saveSnapshot(db, accountId, note, {
    views: 90, likes: 6, collectedAt: '2026-11-25T11:00:00+08:00'
  });
  const threshold = enqueueNotification(db, {
    key: 'threshold:detail', type: 'threshold', format: 'generic_json',
    payloadJson: '{"type":"threshold"}', accountIds: [accountId], notePks: [first.notePk],
    scheduledAt: '2026-11-25T12:00:00+08:00'
  });
  enqueueNotification(db, {
    key: 'init:2026-11-25:detail', type: 'init_summary', format: 'generic_json',
    payloadJson: '{"type":"init_summary"}', accountIds: [accountId], notePks: [first.notePk],
    scheduledAt: '2026-11-25T12:00:00+08:00'
  });
  enqueueNotification(db, {
    key: 'threshold:unrelated', type: 'threshold', format: 'generic_json',
    payloadJson: '{}', notePks: [9999], scheduledAt: '2026-11-25T12:00:00+08:00'
  });
  assert.equal(
    insertThresholdEvent(db, {
      notePk: first.notePk, firstReachedAt: '2026-11-25T11:00:00+08:00',
      viewsAtReach: 90, likesAtReach: 6, reason: 'both',
      thresholdViews: 80, thresholdLikes: 5, snapshotId: second.snapshotId,
      notificationId: threshold.id
    }),
    true
  );

  const detail = getNoteDetail(db, first.notePk);
  assert.ok(detail);
  assert.equal(detail.note.nickname, '账号A');
  assert.equal(detail.note.platform_note_id, 'detail-1');
  assert.equal(detail.note.latest_views, 90);
  assert.deepEqual(detail.snapshots.map((s) => s.views), [10, 90]);
  assert.equal(detail.thresholdEvents.length, 1);
  assert.equal(detail.thresholdEvents[0].notification_id, threshold.id);
  assert.deepEqual(detail.notifications.map((n) => n.notification_key), [
    'threshold:detail', 'init:2026-11-25:detail'
  ], 'both direct and init-summary notifications must be included');
  assert.equal(getNoteDetail(db, 9999), undefined);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('deleteAccount preserves history and updates remark on existing column', () => {
  const { db, dir } = tempDb('delete-account');
  const accountId = createAccount(db, '待删除', path.join(dir, 'profile'));
  const note = {
    platformNoteId: 'keep-1', title: '保留的历史', noteUrl: null, coverUrl: null,
    publishedAt: '2026-11-25 10:00'
  };
  const saved = saveSnapshot(db, accountId, note, {
    views: 90, likes: 6, collectedAt: '2026-11-25T11:00:00+08:00'
  });
  const queued = enqueueNotification(db, {
    key: 'threshold:keep', type: 'threshold', format: 'generic_json',
    payloadJson: '{}', notePks: [saved.notePk], scheduledAt: '2026-11-25T12:00:00+08:00'
  });
  insertThresholdEvent(db, {
    notePk: saved.notePk, firstReachedAt: '2026-11-25T11:00:00+08:00',
    viewsAtReach: 90, likesAtReach: 6, reason: 'both',
    thresholdViews: 80, thresholdLikes: 5, snapshotId: saved.snapshotId,
    notificationId: queued.id
  });

  assert.equal(updateAccountRemark(db, accountId, '测试备注'), true);
  assert.equal(
    (db.prepare('SELECT remark FROM accounts WHERE id = ?').get(accountId) as { remark: string }).remark,
    '测试备注'
  );

  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const before = ['notes', 'note_snapshots', 'threshold_events', 'notifications'].map(count);

  assert.equal(deleteAccount(db, accountId), true);
  assert.equal(deleteAccount(db, accountId), false, 'second delete is a no-op');
  assert.deepEqual(listAccounts(db), [], 'deleted account is gone from active list');
  assert.equal(count('accounts'), 1, 'row kept so FK-restricted history stays intact');
  assert.deepEqual(
    ['notes', 'note_snapshots', 'threshold_events', 'notifications'].map(count),
    before,
    'taskbook §5: history must not be deleted with the account'
  );
  const detail = getNoteDetail(db, saved.notePk);
  assert.ok(detail);
  assert.equal(detail.snapshots.length, 1);
  assert.equal(detail.notifications.length, 1);
  assert.equal(updateAccountRemark(db, accountId, '删除后不可改'), false);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('statistics rank accounts/notes and count daily reached and account trends', () => {
  const { db, dir } = tempDb('stats');
  const a = createAccount(db, 'A', path.join(dir, 'a'));
  const b = createAccount(db, 'B', path.join(dir, 'b'));
  const c = createAccount(db, 'C', path.join(dir, 'c'));
  const now = new Date(2026, 10, 26, 12, 0, 0);
  const addNote = (accountId: number, id: string, views: number, likes: number, collectedAt: string) =>
    saveSnapshot(db, accountId, {
      platformNoteId: id, title: id, noteUrl: null, coverUrl: null, publishedAt: null
    }, { views, likes, collectedAt });
  const n1 = addNote(a, 's1', 100, 1, '2026-11-25T10:00:00+08:00');
  const n2 = addNote(a, 's2', 50, 9, '2026-11-25T10:00:00+08:00');
  const n3 = addNote(b, 's3', 80, 6, '2026-11-25T10:00:00+08:00');
  addNote(c, 's4', 5, 2, '2026-11-25T10:00:00+08:00');
  const old = addNote(c, 'old', 1, 1, '2026-11-15T10:00:00+08:00');
  saveSnapshot(db, a, {
    platformNoteId: 's1', title: 's1', noteUrl: null, coverUrl: null, publishedAt: null
  }, { views: 120, likes: 3, collectedAt: '2026-11-26T10:00:00+08:00' });

  for (const [pk, at] of [
    [n1.notePk, '2026-11-25T11:00:00+08:00'],
    [n2.notePk, '2026-11-25T15:00:00+08:00'],
    [n3.notePk, '2026-11-26T11:00:00+08:00'],
    [old.notePk, '2026-11-15T11:00:00+08:00']
  ] as const) {
    assert.equal(insertThresholdEvent(db, {
      notePk: pk, firstReachedAt: at, viewsAtReach: 90, likesAtReach: 6,
      reason: 'both', thresholdViews: 80, thresholdLikes: 5, snapshotId: null
    }), true);
  }

  assert.deepEqual(statsAccountReached(db), [
    { account_id: a, nickname: 'A', reached_count: 2 },
    { account_id: b, nickname: 'B', reached_count: 1 },
    { account_id: c, nickname: 'C', reached_count: 1 }
  ]);
  assert.equal(statsViewsRanking(db, 2).length, 2);
  assert.deepEqual(statsViewsRanking(db).slice(0, 2).map((r) => [r.platform_note_id, r.latest_views]), [
    ['s1', 120], ['s3', 80]
  ]);
  assert.deepEqual(statsLikesRanking(db).slice(0, 2).map((r) => [r.platform_note_id, r.latest_likes]), [
    ['s2', 9], ['s3', 6]
  ]);
  assert.deepEqual(statsDailyNew(db, 3, now), [
    { day: '2026-11-25', count: 2 }, { day: '2026-11-26', count: 1 }
  ]);
  assert.deepEqual(
    statsAccountTrend(db, 3, now).filter((r) => r.day === '2026-11-26'),
    [{ day: '2026-11-26', account_id: a, nickname: 'A', note_count: 1, snapshot_count: 1, total_views: 120, total_likes: 3 }]
  );
  const dayOne = statsAccountTrend(db, 3, now).find(
    (r) => r.day === '2026-11-25' && r.account_id === a
  );
  assert.deepEqual(dayOne, {
    day: '2026-11-25', account_id: a, nickname: 'A', note_count: 2,
    snapshot_count: 2, total_views: 150, total_likes: 10
  });
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('listAccountLogs filters by account, orders newest first and honors limit', () => {
  const { db, dir } = tempDb('account-logs');
  const a = createAccount(db, 'A', path.join(dir, 'a'));
  const b = createAccount(db, 'B', path.join(dir, 'b'));
  const insert = db.prepare(
    `INSERT INTO operation_logs (ts, level, module, account_id, event, message)
     VALUES (?, 'info', 'Scheduler', ?, ?, 'ok')`
  );
  insert.run('2026-11-25T10:00:00+08:00', a, 'A1');
  insert.run('2026-11-25T11:00:00+08:00', a, 'A2');
  insert.run('2026-11-25T10:30:00+08:00', b, 'B1');
  insert.run('2026-11-25T12:00:00+08:00', null, 'GLOBAL');

  const logs = listAccountLogs(db, a);
  assert.deepEqual(logs.map((l) => l.event), ['A2', 'A1']);
  assert.equal(logs[0].account_id, a);
  assert.equal(listAccountLogs(db, a, 1).length, 1);
  assert.deepEqual(listAccountLogs(db, 9999), []);
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('listNotifications filters by status and rejects unknown filters', () => {
  const { db, dir } = tempDb('notify-list');
  const now = '2026-11-25T12:00:00+08:00';
  for (const key of ['failed-key', 'pending-key', 'sent-key']) {
    enqueueNotification(db, {
      key, type: 'test', format: 'generic_json', payloadJson: '{}', scheduledAt: now
    });
  }
  db.prepare("UPDATE notifications SET status = 'failed' WHERE notification_key = ?").run('failed-key');
  db.prepare("UPDATE notifications SET status = 'sent' WHERE notification_key = ?").run('sent-key');

  assert.equal(listNotifications(db).length, 3);
  assert.deepEqual(listNotifications(db, 'failed').map((n) => n.notification_key), ['failed-key']);
  assert.equal(listNotifications(db, 'all').length, 3);
  assert.equal(listNotifications(db, 'pending', 1).length, 1);
  assert.throws(
    () => listNotifications(db, 'bogus' as 'all'),
    /invalid notification status filter/
  );
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
