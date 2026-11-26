// Runtime verification for phase 2: SQLite native module + Playwright persistent headed context.
import Database from 'better-sqlite3';
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';

const result = { node: process.version, sqlite: null, playwright: null };

try {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, value TEXT);');
  db.prepare('INSERT INTO t (value) VALUES (?)').run('ok');
  result.sqlite = { ok: true, value: db.prepare('SELECT value FROM t').get().value };
  db.close();
} catch (e) {
  result.sqlite = { ok: false, error: String(e) };
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><title>profile-test</title><body>hello</body>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/`;

const profile = path.join(os.tmpdir(), 'opencode', `xhs-pw-profile-verify-${Date.now()}`);
fs.mkdirSync(profile, { recursive: true });
// Playwright 1.65 now uses its matching chromium-1255 (installed).
const launchOptions = { headless: false, viewport: { width: 800, height: 600 } };

try {
  const first = await chromium.launchPersistentContext(profile, launchOptions);
  const page = first.pages()[0] ?? await first.newPage();
  await page.goto(url);
  await page.evaluate(() => localStorage.setItem('verify', 'persisted'));
  await first.close();

  const second = await chromium.launchPersistentContext(profile, launchOptions);
  const page2 = second.pages()[0] ?? await second.newPage();
  await page2.goto(url);
  const stored = await page2.evaluate(() => localStorage.getItem('verify'));
  result.playwright = { ok: stored === 'persisted', stored, profile };
  await second.close();
} catch (e) {
  result.playwright = { ok: false, error: String(e).slice(0, 800), profile };
} finally {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

console.log(JSON.stringify(result, null, 2));
