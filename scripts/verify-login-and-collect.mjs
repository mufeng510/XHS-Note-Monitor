// 用用户人工登录后的独立 profile 验证登录态，并实际采集笔记。
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { collect } from '../dist/src/collector/browser-collector.js';
import { monitorWindow, inWindow } from '../dist/src/core/window.js';

const profile = path.join(
  process.env.APPDATA ?? '',
  'XHS Note Monitor', 'accounts', 'account_001'
);
if (!fs.existsSync(profile)) throw new Error(`profile missing: ${profile}`);

const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  viewport: { width: 1280, height: 800 }
});
const page = context.pages()[0] ?? await context.newPage();

try {
  const result = await collect(page, {
    navigationTimeoutMs: 30000,
    totalTimeoutMs: 90000,
    lazyWaitMs: 1500,
    maxScrollRounds: 12
  }, 1, 1);

  if (!result.ok) {
    console.log(JSON.stringify({ ok: false, failure: result.failure }, null, 2));
    process.exitCode = 1;
  } else {
    const text = await page.evaluate(() => document.body.innerText.slice(0, 400));
    const nickname = (text.match(/我是[^\n]*/) || [])[0] ?? null;
    const notes = result.batch.notes.map((n) => ({
      id: n.fields.platformNoteId,
      title: n.fields.title,
      publishedAt: n.fields.publishedAt,
      views: n.fields.views,
      likes: n.fields.likes
    }));
    const windows = {};
    const now = new Date();
    for (const days of [10, 60, 365]) {
      const w = monitorWindow(now, days);
      windows[`${days}d`] = {
        range: `${w.start}..${w.end}`,
        notes: notes.filter((n) => inWindow(n.publishedAt, w)).map((n) => n.title)
      };
    }
    console.log(JSON.stringify({
      ok: true,
      nickname,
      profile,
      url: page.url(),
      listState: result.batch.listState,
      total: notes.length,
      notes,
      windows
    }, null, 2));
  }
} finally {
  await context.close();
}
