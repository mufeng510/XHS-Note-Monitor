import type { Db } from './db';

export interface SettingDefault {
  readonly key: string;
  readonly value: string;
  readonly valueType: 'string' | 'number' | 'boolean' | 'json';
}

/** taskbook 默认值 + 调度推断参数的初始种子。 */
export const SETTING_DEFAULTS: readonly SettingDefault[] = [
  { key: 'threshold_views', value: '80', valueType: 'number' },
  { key: 'threshold_likes', value: '5', valueType: 'number' },
  { key: 'monitor_days', value: '10', valueType: 'number' },
  { key: 'monitor_start_time', value: '09:00', valueType: 'string' },
  { key: 'monitor_end_time', value: '21:00', valueType: 'string' },
  { key: 'webhook_url', value: '', valueType: 'string' },
  { key: 'webhook_secret', value: '', valueType: 'string' },
  { key: 'webhook_format', value: 'generic_json', valueType: 'string' },
  { key: 'webhook_enabled', value: '0', valueType: 'boolean' },
  { key: 'webhook_timeout_ms', value: '10000', valueType: 'number' },
  { key: 'webhook_max_attempts', value: '3', valueType: 'number' },
  { key: 'autostart', value: '0', valueType: 'boolean' },
  { key: 'collection_interval_minutes', value: '45', valueType: 'number' },
  { key: 'daily_cap_per_account', value: '16', valueType: 'number' },
  { key: 'min_gap_minutes', value: '2', valueType: 'number' },
  { key: 'navigation_timeout_ms', value: '30000', valueType: 'number' },
  { key: 'normal_max_attempts', value: '3', valueType: 'number' },
  { key: 'normal_backoff_ms', value: '[120000,600000]', valueType: 'json' },
  { key: 'collection_timeout_ms', value: '180000', valueType: 'number' },
  { key: 'log_level', value: 'info', valueType: 'string' },
  { key: 'last_init_run_id', value: '', valueType: 'string' }
] as const;

export function seedSettings(db: Db): void {
  const stmt = db.prepare(
    'INSERT OR IGNORE INTO system_settings (key, value, value_type, updated_at) VALUES (?, ?, ?, ?)'
  );
  const ts = new Date().toISOString();
  const run = db.transaction(() => {
    for (const s of SETTING_DEFAULTS) stmt.run(s.key, s.value, s.valueType, ts);
  });
  run();
}

export function getSetting(db: Db, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM system_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.prepare(
    `INSERT INTO system_settings (key, value, value_type, updated_at) VALUES (?, ?, 'string', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(key, value, new Date().toISOString());
}

export function getNumberSetting(db: Db, key: string): number {
  const raw = getSetting(db, key);
  if (raw === undefined) throw new Error(`missing setting: ${key}`);
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) throw new Error(`invalid numeric setting: ${key}=${raw}`);
  return parsed;
}

export interface AccountRow {
  readonly id: number;
  readonly nickname: string;
  readonly user_data_dir: string;
  readonly login_status: string;
  readonly monitor_status: string;
}

export function createAccount(db: Db, nickname: string, userDataDir: string): number {
  const ts = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO accounts (nickname, user_data_dir, created_at, updated_at)
       VALUES (?, ?, ?, ?)`
    )
    .run(nickname, userDataDir, ts, ts);
  return Number(result.lastInsertRowid);
}

export function listAccounts(db: Db): readonly AccountRow[] {
  return db
    .prepare(
      `SELECT id, nickname, user_data_dir, login_status, monitor_status
       FROM accounts WHERE deleted_at IS NULL ORDER BY id`
    )
    .all() as AccountRow[];
}

export function setAccountStatus(db: Db, id: number, status: string): void {
  const previous = db.prepare('SELECT monitor_status FROM accounts WHERE id = ?').get(id) as
    | { monitor_status: string }
    | undefined;
  db.prepare('UPDATE accounts SET monitor_status = ?, updated_at = ? WHERE id = ?').run(
    status,
    new Date().toISOString(),
    id
  );
  if (!previous || previous.monitor_status !== status) {
    logOperation(db, {
      module: 'Account',
      event: 'MONITOR_STATUS_CHANGED',
      message: `监控状态 ${previous?.monitor_status ?? '(missing)'} → ${status}`,
      accountId: id,
      detail: { from: previous?.monitor_status ?? null, to: status }
    });
  }
  // 账号从异常态恢复时递增异常提醒代次：同一自然日再次异常可重新提醒，历史通知保留。
  // 与 notification/anomaly.ts 的 clearAccountAnomalyReminder 保持同一键约定且幂等。
  if (status === 'active' && previous && previous.monitor_status !== 'active') {
    const pendingKey = `account_error_pending:${id}`;
    if (getSetting(db, pendingKey) === '1') {
      const generationKey = `account_error_generation:${id}`;
      const raw = getSetting(db, generationKey);
      const current = raw === undefined ? 0 : Number(raw);
      setSetting(db, generationKey, String(Number.isFinite(current) ? current + 1 : 1));
      setSetting(db, pendingKey, '0');
    }
  }
}

export type AccountLoginStatus = 'unknown' | 'logged_in' | 'expired' | 'error';

/** 更新登录状态；与 accounts 表 CHECK 约束保持一致。 */
export function setAccountLoginStatus(db: Db, id: number, status: AccountLoginStatus): void {
  const previous = db.prepare('SELECT login_status FROM accounts WHERE id = ?').get(id) as
    | { login_status: string }
    | undefined;
  db.prepare(
    'UPDATE accounts SET login_status = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL'
  ).run(status, new Date().toISOString(), id);
  if (!previous || previous.login_status !== status) {
    logOperation(db, {
      module: 'Account',
      event: 'LOGIN_STATUS_CHANGED',
      message: `登录状态 ${previous?.login_status ?? '(missing)'} → ${status}`,
      accountId: id,
      detail: { from: previous?.login_status ?? null, to: status }
    });
  }
}

export interface NoteInput {
  readonly platformNoteId: string;
  readonly title: string | null;
  readonly noteUrl: string | null;
  readonly coverUrl: string | null;
  readonly publishedAt: string | null;
}

export interface SnapshotInput {
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments?: number | null;
  readonly collects?: number | null;
  readonly shares?: number | null;
  readonly collectedAt: string;
  readonly taskId?: number | null;
  readonly source?: string;
}

/** 笔记 upsert + 追加快照 + 更新最新冗余值，单事务；快照永不修改。 */
export function saveSnapshot(
  db: Db,
  accountId: number,
  note: NoteInput,
  snapshot: SnapshotInput
): { notePk: number; snapshotId: number } {
  const ts = new Date().toISOString();
  return db.transaction(() => {
    const existing = db
      .prepare('SELECT id FROM notes WHERE account_id = ? AND platform_note_id = ?')
      .get(accountId, note.platformNoteId) as { id: number } | undefined;

    let notePk: number;
    if (existing) {
      notePk = existing.id;
      db.prepare(
        `UPDATE notes SET title = COALESCE(?, title), note_url = COALESCE(?, note_url),
         cover_url = COALESCE(?, cover_url), published_at = COALESCE(?, published_at),
         last_seen_at = ?, last_collected_at = ?, latest_views = ?, latest_likes = ?,
         updated_at = ? WHERE id = ?`
      ).run(
        note.title,
        note.noteUrl,
        note.coverUrl,
        note.publishedAt,
        snapshot.collectedAt,
        snapshot.collectedAt,
        snapshot.views,
        snapshot.likes,
        ts,
        notePk
      );
    } else {
      const result = db
        .prepare(
          `INSERT INTO notes (account_id, platform_note_id, title, note_url, cover_url,
             published_at, first_seen_at, last_seen_at, last_collected_at,
             latest_views, latest_likes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          accountId,
          note.platformNoteId,
          note.title,
          note.noteUrl,
          note.coverUrl,
          note.publishedAt,
          snapshot.collectedAt,
          snapshot.collectedAt,
          snapshot.collectedAt,
          snapshot.views,
          snapshot.likes,
          ts,
          ts
        );
      notePk = Number(result.lastInsertRowid);
    }

    const snapResult = db
      .prepare(
        `INSERT INTO note_snapshots (note_id, task_id, collected_at, views, likes,
           comments, collects, shares, source, collect_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ok')`
      )
      .run(
        notePk,
        snapshot.taskId ?? null,
        snapshot.collectedAt,
        snapshot.views,
        snapshot.likes,
        snapshot.comments ?? null,
        snapshot.collects ?? null,
        snapshot.shares ?? null,
        snapshot.source ?? 'note-manager-list'
      );
    const snapshotId = Number(snapResult.lastInsertRowid);
    db.prepare('UPDATE notes SET latest_snapshot_id = ? WHERE id = ?').run(snapshotId, notePk);
    return { notePk, snapshotId };
  })();
}

export function getSnapshots(db: Db, notePk: number): readonly {
  id: number;
  collected_at: string;
  views: number | null;
  likes: number | null;
}[] {
  return db
    .prepare(
      'SELECT id, collected_at, views, likes FROM note_snapshots WHERE note_id = ? ORDER BY collected_at, id'
    )
    .all(notePk) as Array<{
    id: number;
    collected_at: string;
    views: number | null;
    likes: number | null;
  }>;
}

export interface ThresholdEventInput {
  readonly notePk: number;
  readonly firstReachedAt: string;
  readonly viewsAtReach: number | null;
  readonly likesAtReach: number | null;
  readonly reason: 'views' | 'likes' | 'both';
  readonly thresholdViews: number;
  readonly thresholdLikes: number;
  readonly snapshotId: number | null;
  readonly notificationId?: number | null;
}

/** 唯一约束保证每篇笔记只记录一次首次达标；重复调用返回 false。 */
export function insertThresholdEvent(db: Db, event: ThresholdEventInput): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO threshold_events
       (note_id, first_reached_at, views_at_reach, likes_at_reach, reach_reason,
        threshold_views, threshold_likes, snapshot_id, notification_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      event.notePk,
      event.firstReachedAt,
      event.viewsAtReach,
      event.likesAtReach,
      event.reason,
      event.thresholdViews,
      event.thresholdLikes,
      event.snapshotId,
      event.notificationId ?? null,
      new Date().toISOString()
    );
  return result.changes === 1;
}

export function hasThresholdEvent(db: Db, notePk: number): boolean {
  return Boolean(db.prepare('SELECT 1 FROM threshold_events WHERE note_id = ?').get(notePk));
}

export interface NewNotification {
  readonly key: string;
  readonly type: 'threshold' | 'init_summary' | 'account_error' | 'test';
  readonly format: 'generic_json' | 'wecom' | 'feishu' | 'dingtalk';
  readonly payloadJson: string;
  readonly accountIds?: readonly number[];
  readonly notePks?: readonly number[];
  readonly scheduledAt: string;
}

/** 幂等入队：相同 key 永远返回同一条通知记录。 */
export function enqueueNotification(db: Db, input: NewNotification): {
  id: number;
  created: boolean;
} {
  const existing = db
    .prepare('SELECT id FROM notifications WHERE notification_key = ?')
    .get(input.key) as { id: number } | undefined;
  if (existing) return { id: existing.id, created: false };
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO notifications
       (notification_key, type, format, payload_json, account_ids_json, note_ids_json,
        scheduled_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      input.key,
      input.type,
      input.format,
      input.payloadJson,
      JSON.stringify(input.accountIds ?? []),
      JSON.stringify(input.notePks ?? []),
      input.scheduledAt,
      new Date().toISOString()
    );
  if (result.changes === 0) {
    const row = db
      .prepare('SELECT id FROM notifications WHERE notification_key = ?')
      .get(input.key) as { id: number };
    return { id: row.id, created: false };
  }
  return { id: Number(result.lastInsertRowid), created: true };
}

export function getNotificationByKey(db: Db, key: string): { id: number; status: string } | undefined {
  return db
    .prepare('SELECT id, status FROM notifications WHERE notification_key = ?')
    .get(key) as { id: number; status: string } | undefined;
}

/** 崩溃恢复：sending → pending；running 任务 → queued。已 sent/succeeded 不动。 */
export function recoverOnStartup(db: Db, now: string): void {
  db.transaction(() => {
    db.prepare(
      `UPDATE notifications SET status = 'pending', scheduled_at = ?, last_attempt_at = NULL
       WHERE status = 'sending'`
    ).run(now);
    db.prepare(
      `UPDATE monitoring_tasks SET status = 'queued', locked_at = NULL
       WHERE status = 'running'`
    ).run();
  })();
}

/** 任务入队：唯一 task_key + INSERT OR IGNORE 保证 tick 重入/重启不重复。 */
export function enqueueTask(db: Db, input: {
  readonly key: string;
  readonly accountId: number;
  readonly kind: 'init_scan' | 'normal' | 'manual_check';
  readonly scheduledAt: string;
  readonly windowStart?: string;
  readonly windowEnd?: string;
  readonly priority?: number;
}): boolean {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO monitoring_tasks
       (task_key, account_id, kind, status, priority, scheduled_at, window_start, window_end, created_at)
       VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)`
    )
    .run(
      input.key,
      input.accountId,
      input.kind,
      input.priority ?? 0,
      input.scheduledAt,
      input.windowStart ?? null,
      input.windowEnd ?? null,
      new Date().toISOString()
    );
  return result.changes === 1;
}

export interface TaskClaim {
  readonly id: number;
  readonly accountId: number;
  readonly taskKey: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
}

/** 取一个到期任务并写租约（单事务），保证单 Runner 串行。 */
export function claimNextTask(db: Db, now: string): TaskClaim | undefined {
  const run = db.transaction(() => {
    const row = db
      .prepare(
        `SELECT id, account_id, task_key, attempts, max_attempts, window_start, window_end
         FROM monitoring_tasks
         WHERE status = 'queued' AND scheduled_at <= ?
         ORDER BY priority DESC, scheduled_at, id LIMIT 1`
      )
      .get(now) as
      | {
          id: number;
          account_id: number;
          task_key: string;
          attempts: number;
          max_attempts: number;
          window_start: string | null;
          window_end: string | null;
        }
      | undefined;
    if (!row) return undefined;
    db.prepare(
      "UPDATE monitoring_tasks SET status = 'running', attempts = ?, locked_at = ?, started_at = COALESCE(started_at, ?) WHERE id = ?"
    ).run(row.attempts + 1, now, now, row.id);
    return {
      id: row.id,
      accountId: row.account_id,
      taskKey: row.task_key,
      attempts: row.attempts + 1,
      maxAttempts: row.max_attempts,
      windowStart: row.window_start,
      windowEnd: row.window_end
    };
  });
  return run();
}

export function finishTask(db: Db, id: number, outcome: {
  readonly status: 'succeeded' | 'failed' | 'cancelled' | 'queued';
  readonly error?: string | null;
  readonly errorType?: string | null;
  readonly retryAt?: string | null;
  readonly notesSeen?: number;
  readonly snapshotsWritten?: number;
}): void {
  db.prepare(
    `UPDATE monitoring_tasks SET status = ?, locked_at = NULL, finished_at = ?,
       last_error = ?, last_error_type = ?, scheduled_at = COALESCE(?, scheduled_at),
       notes_seen = ?, snapshots_written = ? WHERE id = ?`
  ).run(
    outcome.status,
    new Date().toISOString(),
    outcome.error ?? null,
    outcome.errorType ?? null,
    outcome.retryAt ?? null,
    outcome.notesSeen ?? null,
    outcome.snapshotsWritten ?? null,
    id
  );
}

/** 按最近 N 个自然日列出笔记（窗口含首尾），供 UI「按天数查看」使用。 */
export function listNotesInWindow(db: Db, days: number, now: Date): readonly {
  id: number;
  platform_note_id: string;
  title: string | null;
  note_url: string | null;
  cover_url: string | null;
  published_at: string | null;
  latest_views: number | null;
  latest_likes: number | null;
  current_status: string;
  nickname: string;
}[] {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  start.setDate(start.getDate() - (days - 1));
  const pad = (n: number) => String(n).padStart(2, '0');
  const startStr = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`;
  const endStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return db
    .prepare(
      `SELECT n.id, n.platform_note_id, n.title, n.note_url, n.cover_url, n.published_at,
              n.latest_views, n.latest_likes, n.current_status, a.nickname
       FROM notes n JOIN accounts a ON a.id = n.account_id
       WHERE n.published_at >= ? AND n.published_at <= ?
       ORDER BY n.published_at DESC`
    )
    .all(`${startStr} 00:00:00`, `${endStr} 23:59:59`) as Array<{
    id: number;
    platform_note_id: string;
    title: string | null;
    note_url: string | null;
    cover_url: string | null;
    published_at: string | null;
    latest_views: number | null;
    latest_likes: number | null;
    current_status: string;
    nickname: string;
  }>;
}

export interface DashboardSummary {
  readonly totalAccounts: number;
  readonly activeAccounts: number;
  readonly errorAccounts: number;
  readonly monitoringNotes: number;
  readonly todayReached: number;
  readonly totalReached: number;
  readonly todayNotifications: number;
  readonly lastCollectAt: string | null;
}

export function dashboard(db: Db): DashboardSummary {
  const row = db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL) AS totalAccounts,
        (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL AND monitor_status='active') AS activeAccounts,
        (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL AND monitor_status='paused_error') AS errorAccounts,
        (SELECT COUNT(*) FROM notes WHERE current_status IN ('monitoring','reached')) AS monitoringNotes,
        (SELECT COUNT(*) FROM threshold_events WHERE date(first_reached_at)=date('now','localtime')) AS todayReached,
        (SELECT COUNT(*) FROM threshold_events) AS totalReached,
        (SELECT COUNT(*) FROM notifications WHERE type<>'test' AND date(created_at)=date('now','localtime')) AS todayNotifications,
        (SELECT MAX(collected_at) FROM note_snapshots) AS lastCollectAt`
    )
    .get() as DashboardSummary;
  return row;
}

// ---------------------------------------------------------------------------
// 笔记详情、账号操作与统计查询（供 IPC / 管理后台只读使用）
// ---------------------------------------------------------------------------

/** 笔记详情基础信息；deleted_at 非空（软删除）的账号仍可显示历史。 */
export interface NoteDetailBase {
  readonly id: number;
  readonly account_id: number;
  readonly nickname: string;
  readonly platform_note_id: string;
  readonly title: string | null;
  readonly note_url: string | null;
  readonly cover_url: string | null;
  readonly published_at: string | null;
  readonly current_status: string;
  readonly latest_views: number | null;
  readonly latest_likes: number | null;
  readonly first_seen_at: string;
  readonly last_collected_at: string | null;
}

export interface NoteDetailSnapshot {
  readonly id: number;
  readonly task_id: number | null;
  readonly collected_at: string;
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly collects: number | null;
  readonly shares: number | null;
  readonly source: string;
  readonly collect_status: string;
}

export interface NoteDetailThresholdEvent {
  readonly id: number;
  readonly first_reached_at: string;
  readonly views_at_reach: number | null;
  readonly likes_at_reach: number | null;
  readonly reach_reason: string;
  readonly threshold_views: number;
  readonly threshold_likes: number;
  readonly snapshot_id: number | null;
  readonly notification_id: number | null;
  readonly created_at: string;
}

export interface NoteDetailNotification {
  readonly id: number;
  readonly notification_key: string;
  readonly type: string;
  readonly format: string;
  readonly status: string;
  readonly payload_json: string;
  readonly scheduled_at: string;
  readonly attempt_count: number;
  readonly max_attempts: number;
  readonly sent_at: string | null;
  readonly last_error: string | null;
  readonly http_status: number | null;
}

export interface NoteDetail {
  readonly note: NoteDetailBase;
  readonly snapshots: readonly NoteDetailSnapshot[];
  readonly thresholdEvents: readonly NoteDetailThresholdEvent[];
  readonly notifications: readonly NoteDetailNotification[];
}

/**
 * 笔记详情：基础信息 + 完整快照历史 + 达标事件 + 关联通知。
 * 通知既通过 threshold_events.notification_id 关联，也通过 note_ids_json
 * 关联（初始化汇总一条通知承载多篇笔记）。
 */
export function getNoteDetail(db: Db, notePk: number): NoteDetail | undefined {
  const note = db
    .prepare(
      `SELECT n.id, n.account_id, a.nickname, n.platform_note_id, n.title, n.note_url,
              n.cover_url, n.published_at, n.current_status, n.latest_views, n.latest_likes,
              n.first_seen_at, n.last_collected_at
       FROM notes n JOIN accounts a ON a.id = n.account_id WHERE n.id = ?`
    )
    .get(notePk) as NoteDetailBase | undefined;
  if (!note) return undefined;

  const snapshots = db
    .prepare(
      `SELECT id, task_id, collected_at, views, likes, comments, collects, shares,
              source, collect_status
       FROM note_snapshots WHERE note_id = ? ORDER BY collected_at, id`
    )
    .all(notePk) as NoteDetailSnapshot[];
  const thresholdEvents = db
    .prepare(
      `SELECT id, first_reached_at, views_at_reach, likes_at_reach, reach_reason,
              threshold_views, threshold_likes, snapshot_id, notification_id, created_at
       FROM threshold_events WHERE note_id = ? ORDER BY first_reached_at, id`
    )
    .all(notePk) as NoteDetailThresholdEvent[];
  const notifications = db
    .prepare(
      `SELECT id, notification_key, type, format, status, payload_json, scheduled_at,
              attempt_count, max_attempts, sent_at, last_error, http_status
       FROM notifications
       WHERE id IN (SELECT notification_id FROM threshold_events
                    WHERE note_id = ? AND notification_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM json_each(note_ids_json) WHERE value = ?)
       ORDER BY id`
    )
    .all(notePk, notePk) as NoteDetailNotification[];

  return { note, snapshots, thresholdEvents, notifications };
}

/** taskbook §5：删除账号默认保留历史。按既有软删除约定只置 deleted_at。 */
export function deleteAccount(db: Db, id: number): boolean {
  const ts = new Date().toISOString();
  const result = db
    .prepare('UPDATE accounts SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .run(ts, ts, id);
  return result.changes === 1;
}

export function updateAccountRemark(db: Db, id: number, remark: string | null): boolean {
  const result = db
    .prepare('UPDATE accounts SET remark = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
    .run(remark, new Date().toISOString(), id);
  return result.changes === 1;
}

export type OperationLogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface OperationLogInput {
  readonly level?: OperationLogLevel;
  readonly module: string;
  readonly event: string;
  readonly message: string;
  readonly accountId?: number | null;
  readonly noteId?: number | null;
  readonly taskId?: number | null;
  readonly detail?: Record<string, unknown> | null;
}

/** 关键操作日志统一写入口；字段长度与内容做上限，避免日志表膨胀或泄露大段文本。 */
export function logOperation(db: Db, input: OperationLogInput): void {
  db.prepare(
    `INSERT INTO operation_logs
     (ts, level, module, account_id, note_id, task_id, event, message, detail_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    new Date().toISOString(),
    input.level ?? 'info',
    String(input.module).slice(0, 64),
    input.accountId ?? null,
    input.noteId ?? null,
    input.taskId ?? null,
    String(input.event).slice(0, 64),
    String(input.message).slice(0, 1000),
    input.detail ? JSON.stringify(input.detail).slice(0, 4000) : null
  );
}

export interface AccountLogRow {
  readonly id: number;
  readonly ts: string;
  readonly level: string;
  readonly module: string;
  readonly account_id: number | null;
  readonly note_id: number | null;
  readonly task_id: number | null;
  readonly event: string;
  readonly message: string;
  readonly detail_json: string | null;
}

/** 账号监控日志：operation_logs 按账号过滤，最新在前。 */
export function listAccountLogs(db: Db, accountId: number, limit = 200): readonly AccountLogRow[] {
  return db
    .prepare(
      `SELECT id, ts, level, module, account_id, note_id, task_id, event, message, detail_json
       FROM operation_logs WHERE account_id = ? ORDER BY ts DESC, id DESC LIMIT ?`
    )
    .all(accountId, clampLimit(limit, 200)) as AccountLogRow[];
}

export type NotificationStatusFilter =
  | 'pending'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'cancelled'
  | 'all';

const NOTIFICATION_STATUS_FILTERS: readonly NotificationStatusFilter[] = [
  'pending', 'sending', 'sent', 'failed', 'cancelled', 'all'
];

export interface NotificationRow {
  readonly id: number;
  readonly notification_key: string;
  readonly type: string;
  readonly format: string;
  readonly status: string;
  readonly payload_json: string;
  readonly scheduled_at: string;
  readonly attempt_count: number;
  readonly max_attempts: number;
  readonly created_at: string;
  readonly sent_at: string | null;
  readonly last_error: string | null;
  readonly http_status: number | null;
}

/** 通知记录列表；可选状态过滤用于失败通知查看与人工重试。 */
export function listNotifications(
  db: Db,
  statusFilter: NotificationStatusFilter | undefined = undefined,
  limit = 200
): readonly NotificationRow[] {
  if (statusFilter !== undefined && !NOTIFICATION_STATUS_FILTERS.includes(statusFilter)) {
    throw new Error(`invalid notification status filter: ${statusFilter}`);
  }
  const where = statusFilter && statusFilter !== 'all' ? 'WHERE status = ?' : '';
  const params: Array<string | number> =
    statusFilter && statusFilter !== 'all'
      ? [statusFilter, clampLimit(limit, 200)]
      : [clampLimit(limit, 200)];
  return db
    .prepare(
      `SELECT id, notification_key, type, format, status, payload_json, scheduled_at,
              attempt_count, max_attempts, created_at, sent_at, last_error, http_status
       FROM notifications ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
    )
    .all(...params) as NotificationRow[];
}

export interface AccountReachedRow {
  readonly account_id: number;
  readonly nickname: string;
  readonly reached_count: number;
}

/** 各账号达标笔记数量排行；含零达标账号，软删除账号的历史也计入。 */
export function statsAccountReached(db: Db, limit = 20): readonly AccountReachedRow[] {
  return db
    .prepare(
      `SELECT a.id AS account_id, a.nickname, COUNT(te.id) AS reached_count
       FROM accounts a
       LEFT JOIN notes n ON n.account_id = a.id
       LEFT JOIN threshold_events te ON te.note_id = n.id
       GROUP BY a.id ORDER BY reached_count DESC, a.id LIMIT ?`
    )
    .all(clampLimit(limit, 20)) as AccountReachedRow[];
}

export interface NoteRankingRow {
  readonly id: number;
  readonly account_id: number;
  readonly nickname: string;
  readonly platform_note_id: string;
  readonly title: string | null;
  readonly note_url: string | null;
  readonly current_status: string;
  readonly latest_views: number | null;
  readonly latest_likes: number | null;
}

/** 笔记浏览量排行（NULL 值不参与，缺失不视为 0）。 */
export function statsViewsRanking(db: Db, limit = 20): readonly NoteRankingRow[] {
  return rankingBy(db, 'latest_views', limit);
}

/** 笔记点赞数排行（NULL 值不参与，缺失不视为 0）。 */
export function statsLikesRanking(db: Db, limit = 20): readonly NoteRankingRow[] {
  return rankingBy(db, 'latest_likes', limit);
}

function rankingBy(db: Db, column: 'latest_views' | 'latest_likes', limit: number): readonly NoteRankingRow[] {
  return db
    .prepare(
      `SELECT n.id, n.account_id, a.nickname, n.platform_note_id, n.title, n.note_url,
              n.current_status, n.latest_views, n.latest_likes
       FROM notes n JOIN accounts a ON a.id = n.account_id
       WHERE n.${column} IS NOT NULL
       ORDER BY n.${column} DESC, n.id LIMIT ?`
    )
    .all(clampLimit(limit, 20)) as NoteRankingRow[];
}

export interface DailyReachedRow {
  /** 本地自然日 YYYY-MM-DD */
  readonly day: string;
  readonly count: number;
}

/** 最近 days 个本地自然日的每日新增达标数（只返回有达标的日期）。 */
export function statsDailyNew(
  db: Db,
  days = 10,
  now: Date = new Date()
): readonly DailyReachedRow[] {
  const range = localDayRange(days, now);
  return db
    .prepare(
      `SELECT date(first_reached_at) AS day, COUNT(*) AS count
       FROM threshold_events
       WHERE date(first_reached_at) BETWEEN ? AND ?
       GROUP BY date(first_reached_at) ORDER BY day`
    )
    .all(range.start, range.end) as DailyReachedRow[];
}

export interface AccountTrendRow {
  /** 本地自然日 YYYY-MM-DD */
  readonly day: string;
  readonly account_id: number;
  readonly nickname: string;
  readonly note_count: number;
  readonly snapshot_count: number;
  readonly total_views: number;
  readonly total_likes: number;
}

/** 各账号笔记数据变化趋势：按账号 + 自然日汇总快照浏览量/点赞数。 */
export function statsAccountTrend(
  db: Db,
  days = 10,
  now: Date = new Date()
): readonly AccountTrendRow[] {
  const range = localDayRange(days, now);
  return db
    .prepare(
      `SELECT date(s.collected_at) AS day, a.id AS account_id, a.nickname,
              COUNT(DISTINCT n.id) AS note_count, COUNT(s.id) AS snapshot_count,
              COALESCE(SUM(s.views), 0) AS total_views,
              COALESCE(SUM(s.likes), 0) AS total_likes
       FROM note_snapshots s
       JOIN notes n ON n.id = s.note_id
       JOIN accounts a ON a.id = n.account_id
       WHERE date(s.collected_at) BETWEEN ? AND ?
       GROUP BY date(s.collected_at), a.id ORDER BY day, a.id`
    )
    .all(range.start, range.end) as AccountTrendRow[];
}

function clampLimit(value: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(500, Math.trunc(parsed)));
}

function clampDays(value: number, fallback: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(1, Math.min(365, Math.trunc(parsed)));
}

function localDayRange(days: number, now: Date): { readonly start: string; readonly end: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (clampDays(days, 10) - 1));
  return {
    start: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
    end: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  };
}
