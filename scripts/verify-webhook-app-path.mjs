// 用应用自身的通知服务（service.ts drain + 业务码判定）发送测试消息。
// URL/密钥仅从环境变量读取；结果脱敏输出（HTTP 状态 / 平台业务码 / 错误类别）。
import { openDatabase } from '../dist/src/storage/db.js';
import { seedSettings, enqueueNotification, setSetting, getSetting } from '../dist/src/storage/repository.js';
import { drain } from '../dist/src/notification/service.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const url = process.env.WEBHOOK_URL ?? '';
const secret = process.env.WEBHOOK_SECRET ?? '';
if (!/^https?:\/\//.test(url)) {
  console.log(JSON.stringify({ ok: false, error: 'invalid_or_missing_url' }));
  process.exit(1);
}
const value = url.toLowerCase();
const format = value.includes('qyapi.weixin.qq.com') || value.includes('work.weixin.qq.com') ? 'wecom'
  : value.includes('feishu.cn') || value.includes('larksuite.com') ? 'feishu'
  : value.includes('dingtalk') ? 'dingtalk' : 'generic_json';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xhs-webhook-app-'));
const db = openDatabase({ filename: path.join(dir, 'test.db'), backupBeforeMigration: false });
seedSettings(db);
setSetting(db, 'webhook_url', url);
setSetting(db, 'webhook_format', format);
setSetting(db, 'webhook_enabled', '1');
if (secret) setSetting(db, 'webhook_secret', secret);
const now = new Date();
enqueueNotification(db, {
  key: `live:test:${Date.now()}`,
  type: 'test',
  format,
  payloadJson: JSON.stringify({ type: 'test' }),
  scheduledAt: now.toISOString()
});
const results = await drain(db, { now });
const row = db.prepare("SELECT status, http_status, last_error, attempt_count FROM notifications ORDER BY id DESC LIMIT 1").get();
// last_error 由 sender 生成，已脱敏（仅业务码/HTTP 状态，不含 URL/密钥/响应正文）
console.log(JSON.stringify({
  ok: Boolean(results[0]?.ok),
  format,
  httpStatus: row?.http_status ?? null,
  status: row?.status ?? null,
  errorCategory: row?.last_error ?? null,
  attemptCount: row?.attempt_count ?? null,
  note: '密钥仅存在于临时数据库并随临时目录删除；未写入日志或项目文件'
}));
db.close();
fs.rmSync(dir, { recursive: true, force: true });
process.exit(results[0]?.ok ? 0 : 2);
