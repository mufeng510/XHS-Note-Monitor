import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium } from 'playwright';
import { openDatabase } from '../src/storage/db';
import {
  createAccount,
  seedSettings,
  setSetting
} from '../src/storage/repository';
import { collect } from '../src/collector/browser-collector';
import { processBatch } from '../src/core/pipeline';
import { drain } from '../src/notification/service';

function noteCardHtml(): string {
  const impression = JSON.stringify({
    noteTarget: { type: 'NoteTarget', value: { noteId: 'integration-note-1' } }
  }).replace(/"/g, '&quot;');
  return `<!doctype html><html><body><main>
    <div class="note-card" data-impression="${impression}">
      <div class="note-card__cover"><img class="content" src="http://example.test/c.jpg"></div>
      <div class="note-card__body">
        <span class="note-card__title">达标笔记</span>
        <span class="note-card__time">2026-11-25 10:00</span>
        <div class="note-card__row note-card__row--stats">
          <div class="note-card__stat">81</div><div class="note-card__stat">1</div>
          <div class="note-card__stat">6</div><div class="note-card__stat">2</div>
          <div class="note-card__stat">0</div>
        </div>
      </div>
    </div>
  </main></body></html>`;
}

test('端到端：真实浏览器采集 → 快照 → OR 阈值 → Webhook → 重复运行不重复通知', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-e2e-'));
  const db = openDatabase({ filename: path.join(dir, 'e2e.db'), backupBeforeMigration: false });
  seedSettings(db);
  const accountId = createAccount(db, '测试账号', path.join(dir, 'profile'));

  const received: string[] = [];
  const hook = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      received.push(raw);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"errcode":0}');
    });
  });
  await new Promise<void>((resolve) => hook.listen(0, '127.0.0.1', resolve));
  const hookPort = (hook.address() as AddressInfo).port;
  setSetting(db, 'webhook_enabled', '1');
  setSetting(db, 'webhook_format', 'wecom');
  setSetting(db, 'webhook_url', `http://127.0.0.1:${hookPort}/hook`);

  const pageServer = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(noteCardHtml());
  });
  await new Promise<void>((resolve) => pageServer.listen(0, '127.0.0.1', resolve));
  const pagePort = (pageServer.address() as AddressInfo).port;

  const profile = path.join(dir, 'browser-profile');
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 900, height: 700 }
  });
  const page = context.pages()[0] ?? await context.newPage();
  const config = {
    noteManagerUrl: `http://127.0.0.1:${pagePort}/`,
    navigationTimeoutMs: 15000,
    totalTimeoutMs: 30000,
    lazyWaitMs: 60,
    maxScrollRounds: 6
  };
  const now = new Date(2026, 10, 25, 12, 0, 0);
  for (const taskId of [100, 101]) {
    db.prepare(
      `INSERT INTO monitoring_tasks (id, task_key, account_id, kind, status, scheduled_at, created_at)
       VALUES (?, ?, ?, 'manual_check', 'running', ?, ?)`
    ).run(taskId, `manual:${accountId}:${taskId}`, accountId, now.toISOString(), now.toISOString());
  }

  try {
    for (let round = 0; round < 2; round += 1) {
      const result = await collect(page, config, accountId, 100 + round);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      const pipeline = processBatch({ db, accountId, taskId: 100 + round, batch: result.batch, now });
      assert.equal(pipeline.snapshotsWritten, 1);
      await drain(db, { now });
    }

    assert.equal(received.length, 1, 'same note must be notified only once');
    assert.match(received[0], /账号：测试账号/);
    assert.match(received[0], /浏览量：81（阈值 80）/);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM note_snapshots').get() as { n: number }).n,
      2
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM threshold_events').get() as { n: number }).n,
      1
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM notifications').get() as { n: number }).n,
      1
    );
  } finally {
    await context.close();
    pageServer.closeAllConnections();
    hook.closeAllConnections();
    await new Promise<void>((resolve) => pageServer.close(() => resolve()));
    await new Promise<void>((resolve) => hook.close(() => resolve()));
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
