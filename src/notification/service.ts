import type { Db } from '../storage/db';
import { getSetting } from '../storage/repository';
import { renderMessage, type MessagePayload } from './formats';
import { sendWebhook } from './sender';
import type { WebhookFormat, WebhookSendResult } from './types';

export interface DrainOptions {
  readonly now: Date;
  readonly limit?: number;
  /** 测试可注入发送函数；生产使用真实 HTTP */
  readonly send?: (url: string, body: Record<string, unknown>, timeoutMs: number, format?: WebhookFormat) => Promise<WebhookSendResult>;
}

interface PendingRow {
  id: number;
  notification_key: string;
  format: WebhookFormat;
  payload_json: string;
  attempt_count: number;
  max_attempts: number;
}

function backoffMs(attempt: number): number {
  // 第 2 次尝试前 2 分钟，第 3 次前 10 分钟；有限退避。
  return attempt === 1 ? 120_000 : 600_000;
}

function appendQuery(url: string, query: string | null): string {
  if (!query) return url;
  return url.includes('?') ? `${url}&${query}` : `${url}?${query}`;
}

/** 通知队列出队循环：与采集解耦，失败不影响采集。 */
export async function drain(db: Db, options: DrainOptions): Promise<WebhookSendResult[]> {
  const enabled = getSetting(db, 'webhook_enabled') === '1';
  if (!enabled) return [];
  const url = getSetting(db, 'webhook_url') ?? '';
  if (!url) return [];

  const secret = getSetting(db, 'webhook_secret') ?? '';
  const timeoutMs = Number(getSetting(db, 'webhook_timeout_ms') ?? '10000');
  const nowIso = options.now.toISOString();
  const limit = options.limit ?? 10;
  const send = options.send ?? sendWebhook;

  const rows = db
    .prepare(
      `SELECT id, notification_key, format, payload_json, attempt_count, max_attempts
       FROM notifications WHERE status = 'pending' AND scheduled_at <= ?
       ORDER BY scheduled_at, id LIMIT ?`
    )
    .all(nowIso, limit) as PendingRow[];

  const results: WebhookSendResult[] = [];
  for (const row of rows) {
    const attempt = row.attempt_count + 1;
    // 租约：标记 sending，崩溃后由 recoverOnStartup 重置为 pending（保留幂等键）。
    db.prepare("UPDATE notifications SET status = 'sending', last_attempt_at = ? WHERE id = ?").run(
      nowIso,
      row.id
    );

    let rendered: ReturnType<typeof renderMessage>;
    try {
      const payload = JSON.parse(row.payload_json) as MessagePayload;
      rendered = renderMessage(row.format, payload, secret || undefined);
    } catch {
      const result: WebhookSendResult = {
        ok: false,
        httpStatus: null,
        error: 'invalid payload',
        retryable: false
      };
      finish(db, row.id, result, attempt, false, options.now);
      results.push(result);
      continue;
    }

    const result = await send(appendQuery(url, rendered.urlQuery), rendered.body, timeoutMs, row.format);
    const retry = result.retryable && attempt < row.max_attempts;
    finish(db, row.id, result, attempt, retry, options.now);
    results.push(result);
  }
  return results;
}

function finish(
  db: Db,
  id: number,
  result: WebhookSendResult,
  attempt: number,
  retry: boolean,
  now: Date
): void {
  const ts = now.toISOString();
  db.transaction(() => {
    db.prepare(
      `UPDATE notifications SET
         attempt_count = ?, status = ?, scheduled_at = ?, sent_at = ?, last_error_at = ?,
         last_error = ?, http_status = ?, response_snippet = NULL
       WHERE id = ?`
    ).run(
      attempt,
      result.ok ? 'sent' : retry ? 'pending' : 'failed',
      retry ? new Date(now.getTime() + backoffMs(attempt)).toISOString() : ts,
      result.ok ? ts : null,
      result.ok ? null : ts,
      result.error,
      result.httpStatus,
      id
    );
    db.prepare(
      `INSERT OR IGNORE INTO notification_attempts
       (notification_id, attempt_no, attempted_at, ok, http_status, error, response_snippet)
       VALUES (?, ?, ?, ?, ?, ?, NULL)`
    ).run(id, attempt, ts, result.ok ? 1 : 0, result.httpStatus, result.error);
  })();
}

/** 手动重发失败通知：重置为 pending，沿用原幂等键。 */
export function retryManually(db: Db, id: number, now: Date): boolean {
  const result = db
    .prepare(
      `UPDATE notifications SET status = 'pending', scheduled_at = ?, attempt_count = 0
       WHERE id = ? AND status = 'failed'`
    )
    .run(now.toISOString(), id);
  return result.changes === 1;
}
