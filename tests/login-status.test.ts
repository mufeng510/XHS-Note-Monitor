import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { detectLoginStatus, type LoginStatusConfig } from '../src/collector/login-status';
import { openDatabase } from '../src/storage/db';
import { createAccount, setAccountLoginStatus } from '../src/storage/repository';

function fixtureHtml(body: string): string {
  return `<!doctype html><html><body>${body}</body></html>`;
}

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
  fn: (url: string) => Promise<void>
): Promise<void> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  try {
    await fn(`http://127.0.0.1:${port}/`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function withContext(fn: (context: BrowserContext) => Promise<void>): Promise<void> {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-login-status-'));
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

function config(url: string, waitTimeoutMs = 2000): LoginStatusConfig {
  return { noteManagerUrl: url, navigationTimeoutMs: 10000, waitTimeoutMs };
}

test('登录态检测：有笔记卡片判定为已登录', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixtureHtml('<div class="note-card">笔记</div>'));
  }, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      assert.equal(await detectLoginStatus(page, config(url)), 'logged_in');
    });
  });
});

test('登录态检测：创作中心标识判定为已登录', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixtureHtml('<h1>笔记管理</h1>'));
  }, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      assert.equal(await detectLoginStatus(page, config(url)), 'logged_in');
    });
  });
});

test('登录态检测：扫码登录提示判定为已失效', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixtureHtml('<div>请使用手机扫码登录</div>'));
  }, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      assert.equal(await detectLoginStatus(page, config(url)), 'expired');
    });
  });
});

test('登录态检测：跳转到 passport 登录页判定为已失效', async () => {
  await withServer((req, res) => {
    if (req.url?.includes('passport')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(fixtureHtml('<div>登录</div>'));
      return;
    }
    res.writeHead(302, { location: '/passport/login?source=creator' });
    res.end();
  }, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      assert.equal(await detectLoginStatus(page, config(url)), 'expired');
    });
  });
});

test('登录态检测：无法访问判定为错误', async () => {
  await withContext(async (context) => {
    const page = context.pages()[0] ?? await context.newPage();
    assert.equal(
      await detectLoginStatus(page, { noteManagerUrl: 'http://127.0.0.1:1/', navigationTimeoutMs: 3000, waitTimeoutMs: 500 }),
      'error'
    );
  });
});

test('登录态检测：空白页超时判定为错误', async () => {
  await withServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(fixtureHtml(''));
  }, async (url) => {
    await withContext(async (context) => {
      const page = context.pages()[0] ?? await context.newPage();
      assert.equal(await detectLoginStatus(page, config(url, 600)), 'error');
    });
  });
});

test('登录状态持久化：写入后可从数据库读回', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opencode-login-db-'));
  const db = openDatabase({ filename: path.join(dir, 'monitor.db'), backupBeforeMigration: false });
  try {
    const id = createAccount(db, '登录态测试', path.join(dir, 'profile'));
    const read = (): string | undefined =>
      (db.prepare('SELECT login_status FROM accounts WHERE id = ?').get(id) as { login_status: string } | undefined)?.login_status;
    assert.equal(read(), 'unknown');
    for (const status of ['logged_in', 'expired', 'error', 'unknown'] as const) {
      setAccountLoginStatus(db, id, status);
      assert.equal(read(), status);
    }
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
