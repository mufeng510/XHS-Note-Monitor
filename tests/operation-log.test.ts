import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDatabase } from '../src/storage/db';
import {
  createAccount,
  listAccountLogs,
  logOperation,
  saveSnapshot,
  seedSettings,
  setAccountLoginStatus,
  setAccountStatus,
  type OperationLogInput
} from '../src/storage/repository';
import { processBatch } from '../src/core/pipeline';
import type { CollectionBatch } from '../src/collector/browser-collector';

const now = new Date(2026, 10, 26, 10, 0, 0);

const TASK_ID = 7;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-oplog-'));
  const db = openDatabase({ filename: path.join(dir, 'o.db'), backupBeforeMigration: false });
  seedSettings(db);
  const accountId = createAccount(db, '日志账号', path.join(dir, 'profile'));
  // operation_logs 的 note_id / task_id 有外键约束，先准备真实被引用的行。
  db.prepare(
    `INSERT INTO monitoring_tasks (id, task_key, account_id, kind, status, scheduled_at, created_at)
     VALUES (?, ?, ?, 'manual_check', 'running', ?, ?)`
  ).run(TASK_ID, 'test:oplog', accountId, now.toISOString(), now.toISOString());
  const { notePk } = saveSnapshot(
    db,
    accountId,
    {
      platformNoteId: 'oplog-seed',
      title: '日志种子笔记',
      noteUrl: null,
      coverUrl: null,
      publishedAt: null
    },
    { views: 1, likes: 1, collectedAt: now.toISOString(), taskId: TASK_ID }
  );
  return { db, dir, accountId, noteId: notePk, taskId: TASK_ID };
}

function events(db: ReturnType<typeof openDatabase>): readonly string[] {
  return (db.prepare('SELECT event FROM operation_logs ORDER BY id').all() as Array<{ event: string }>).map(
    (r) => r.event
  );
}

test('关键操作日志可写入并按账号读取', () => {
  const { db, dir, accountId, noteId, taskId } = setup();
  try {
    const before = (db.prepare('SELECT COUNT(*) AS n FROM operation_logs').get() as { n: number }).n;
    assert.equal(before, 0);

    const input: OperationLogInput = {
      level: 'warn',
      module: 'Test',
      event: 'TEST_EVENT',
      message: '写入一条测试日志',
      accountId,
      noteId,
      taskId,
      detail: { key: 'value' }
    };
    logOperation(db, input);
    const rows = listAccountLogs(db, accountId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].event, 'TEST_EVENT');
    assert.equal(rows[0].level, 'warn');
    assert.equal(rows[0].account_id, accountId);
    assert.equal(rows[0].note_id, noteId);
    assert.equal(rows[0].task_id, taskId);
    assert.equal(JSON.parse(rows[0].detail_json ?? '{}').key, 'value');
    assert.equal(listAccountLogs(db, accountId + 100).length, 0);

    setAccountStatus(db, accountId, 'active');
    setAccountLoginStatus(db, accountId, 'logged_in');
    // 重复写同一状态不再追加日志，避免采集循环产生噪音。
    setAccountLoginStatus(db, accountId, 'logged_in');
    assert.deepEqual(events(db), ['TEST_EVENT', 'MONITOR_STATUS_CHANGED', 'LOGIN_STATUS_CHANGED']);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('采集流水线写入快照、达标与批次日志', () => {
  const { db, dir, accountId } = setup();
  try {
    const batch: CollectionBatch = {
      accountId,
      taskId: TASK_ID,
      collectedAt: now.toISOString(),
      notes: [{
        fields: {
          platformNoteId: 'log-note-1',
          title: '日志测试笔记',
          noteUrl: null,
          coverUrl: null,
          publishedAt: '2026-11-26T09:00:00+08:00',
          views: 100,
          likes: 9,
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
    const result = processBatch({ db, accountId, taskId: TASK_ID, batch, now });
    assert.equal(result.reached, 1);
    const found = events(db);
    assert.ok(found.includes('NOTE_SNAPSHOT'));
    assert.ok(found.includes('NOTE_REACHED'));
    assert.ok(found.includes('NOTIFICATION_QUEUED'));
    assert.ok(found.includes('BATCH_PROCESSED'));
    assert.ok(found.includes('MONITOR_STATUS_CHANGED'));
    const logs = listAccountLogs(db, accountId);
    assert.ok(logs.length >= 5);
    assert.ok(logs.some((l) => l.note_id !== null));
    assert.ok(logs.some((l) => l.task_id === TASK_ID));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
