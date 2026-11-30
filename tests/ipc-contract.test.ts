import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 渲染层与 IPC 的返回契约必须一致。UI 用 `{ok, path, error}` 渲染结果；
 * 曾经主进程返回纯字符串路径，导致备份文件生成成功却显示「备份失败」（2026-11-30 实测）。
 * UI mock 无法发现这类问题，因此这里直接守住主进程返回形状。
 */
test('备份/恢复 IPC 返回 UI 约定的结果对象', () => {
  const src = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8');
  const backup = src.slice(src.indexOf("ipcMain.handle('db:backup'"), src.indexOf("ipcMain.handle('db:restore'"));
  const restore = src.slice(src.indexOf("ipcMain.handle('db:restore'"), src.indexOf("ipcMain.handle('note:open'"));
  assert.match(backup, /return \{ ok: true, path: destination \}/);
  assert.match(backup, /return \{ ok: false, error:/);
  assert.match(restore, /return \{ ok: true, path: safety \}/);
  assert.match(restore, /return \{ ok: false, error:/);
});

test('登录状态检测 IPC 返回状态字符串并落库', () => {
  const src = fs.readFileSync(path.resolve('src/main/index.ts'), 'utf8');
  const handler = src.slice(
    src.indexOf("ipcMain.handle('accounts:checkLogin'"),
    src.indexOf("ipcMain.handle('accounts:manualCheck'")
  );
  assert.match(handler, /detectLoginStatus\(page,/);
  assert.match(handler, /setAccountLoginStatus\(db, id, status\)/);
  assert.match(handler, /return status;/);
});
