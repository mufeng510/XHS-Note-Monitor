import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium } from 'playwright';
import { openDatabase } from '../src/storage/db';
import { createAccount, seedSettings, setAccountStatus } from '../src/storage/repository';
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
