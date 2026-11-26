// 打开一个独立、持久化 profile 的有头浏览器，供用户人工登录小红书创作者中心。
// 登录态保存在 Electron 应用为 account_001 准备的用户数据目录中。
import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const profile = path.join(
  process.env.APPDATA ?? '',
  'XHS Note Monitor', 'accounts', 'account_001'
);
fs.mkdirSync(profile, { recursive: true });

const context = await chromium.launchPersistentContext(profile, {
  headless: false,
  viewport: { width: 1280, height: 800 },
  args: ['--start-maximized']
});
const page = context.pages()[0] ?? await context.newPage();
await page.goto('https://creator.xiaohongshu.com/new/note-manager', {
  waitUntil: 'domcontentloaded'
});
console.log(`LOGIN_BROWSER_READY profile=${profile}`);
console.log(`TITLE=${await page.title()}`);
console.log(`URL=${page.url()}`);

// 保持进程存活，直到用户关闭浏览器窗口。
await new Promise((resolve) => context.on('close', resolve));
console.log('LOGIN_BROWSER_CLOSED');
