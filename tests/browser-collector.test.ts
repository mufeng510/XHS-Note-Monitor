import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { chromium, type BrowserContext } from 'playwright';
import { collect, type CollectorConfig } from '../src/collector/browser-collector';

function card(id: string, title: string, time: string, stats: number[]): string {
  // 真实页面把 JSON 作为 HTML 转义属性（&quot;），浏览器读取时会自动还原。
  const impression = JSON.stringify({
    noteTarget: { type: 'NoteTarget', value: { noteId: id } }
  }).replace(/"/g, '&quot;');
  return `
    <div class="note-card" data-impression="${impression}">
      <div class="note-card__cover"><img class="content" src="http://example.test/cover.jpg"></div>
      <div class="note-card__body">
        <span class="note-card__title">${title}</span>
        <span class="note-card__time">${time}</span>
        <div class="note-card__row note-card__row--stats">
          ${stats.map((n) => `<div class="note-card__stat">${n}</div>`).join('')}
        </div>
      </div>
    </div>`;
}

function fixtureHtml(body: string): string {
  return `<!doctype html><html><body><main>${body}</main></body></html>`;
}

async function withServer(html: string, fn: (url: string) => Promise<void>): Promise<void> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await fn(`http://127.0.0.1:${port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function localChromiumPath(): string | undefined {
  const candidate = path.join(
    process.env.LOCALAPPDATA ?? '',
    'ms-playwright', 'chromium-1243', 'chrome-win64', 'chrome.exe'
  );
  return fs.existsSync(candidate) ? candidate : undefined;
}

async function withContext(fn: (context: BrowserContext) => Promise<void>): Promise<void> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-collector-'));
  const context = await chromium.launchPersistentContext(profile, {
    headless: false,
    viewport: { width: 900, height: 700 }
  });
  try {
    await fn(context);
  } finally {
    await context.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

const config = (url: string): CollectorConfig => ({
  noteManagerUrl: url,
  navigationTimeoutMs: 15000,
  totalTimeoutMs: 30000,
  lazyWaitMs: 60,
  maxScrollRounds: 6
});

test('真实有头浏览器：从模拟笔记管理页提取字段', async () => {
  const html = fixtureHtml(`
    ${card('id-1', '笔记一', '2026-11-25 10:00', [81, 1, 6, 2, 0])}
    ${card('id-2', '笔记二', '2026-11-20 09:00', [20, 0, 1, 0, 0])}
    ${card('id-1', '重复卡片', '2026-11-25 10:00', [81, 1, 6, 2, 0])}
  `);
  await withServer(html, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      const result = await collect(page, config(url), 1, 100);
      assert.equal(result.ok, true);
      if (!result.ok) return;
      assert.equal(result.batch.notes.length, 2);
      assert.equal(result.batch.listState.cardsSeen, 3);
      assert.equal(result.batch.listState.dedupedCount, 2);
      assert.equal(result.batch.listState.lazyLoadCompleted, true);
      assert.equal(result.batch.notes[0].fields.views, 81);
      assert.equal(result.batch.notes[0].fields.likes, 6);
      assert.equal(result.batch.notes[0].fields.publishedAt?.startsWith('2026-11-25T10:00:00'), true);
      assert.equal(result.batch.notes[0].fields.isProductNote, null);
    });
  });
});

test('真实有头浏览器：验证码页面被识别为不可重试风控失败', async () => {
  const html = fixtureHtml('<p>请输入验证码以继续访问</p>');
  await withServer(html, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      const result = await collect(page, config(url), 1, 101);
      assert.equal(result.ok, false);
      if (result.ok) return;
      assert.equal(result.failure.class, 'captcha');
      assert.equal(result.failure.retryable, false);
    });
  });
});
