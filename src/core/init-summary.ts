import type { Db } from '../storage/db';
import { enqueueNotification, getSetting, getNumberSetting, setSetting } from '../storage/repository';
import { monitorWindow } from './window';

interface ReachedRow {
  note_pk: number;
  account_id: number;
  nickname: string;
  title: string | null;
  note_url: string | null;
  views: number | null;
  likes: number | null;
  reason: string;
  first_reached_at: string;
}

function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 首次初始化汇总：所有账号合并为一条 Webhook，按账号分组。
 * 幂等键含账号集合，新增账号后会产生一条新的汇总，但不会重复旧账号的达标通知。
 */
export function createInitSummary(db: Db, accountIds: readonly number[], now: Date): {
  id: number;
  created: boolean;
  totalReached: number;
} {
  const ids = [...accountIds].sort((a, b) => a - b);
  const placeholders = ids.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT n.id AS note_pk, n.account_id, a.nickname, n.title, n.note_url,
              n.latest_views AS views, n.latest_likes AS likes,
              te.reach_reason AS reason, te.first_reached_at
       FROM threshold_events te
       JOIN notes n ON n.id = te.note_id
       JOIN accounts a ON a.id = n.account_id
       WHERE te.notification_id IS NULL AND n.account_id IN (${placeholders})
       ORDER BY n.account_id, te.first_reached_at`
    )
    .all(...ids) as ReachedRow[];

  const format = (getSetting(db, 'webhook_format') ?? 'generic_json') as
    | 'generic_json' | 'wecom' | 'feishu' | 'dingtalk';
  const window = monitorWindow(now, getNumberSetting(db, 'monitor_days'));
  const grouped = new Map<number, { nickname: string; reachedNotes: unknown[] }>();
  for (const row of rows) {
    if (!grouped.has(row.account_id)) {
      grouped.set(row.account_id, { nickname: row.nickname, reachedNotes: [] });
    }
    grouped.get(row.account_id)!.reachedNotes.push({
      platformNoteId: row.note_pk,
      title: row.title,
      noteUrl: row.note_url,
      views: row.views,
      likes: row.likes,
      reason: row.reason,
      firstReachedAt: row.first_reached_at
    });
  }

  const key = `init:${localDay(now)}:${ids.join('-')}`;
  const queued = enqueueNotification(db, {
    key,
    type: 'init_summary',
    format,
    payloadJson: JSON.stringify({
      type: 'init_summary',
      windowStart: window.start,
      windowEnd: window.end,
      groups: [...grouped.entries()].map(([accountId, group]) => ({
        accountId,
        nickname: group.nickname,
        reachedNotes: group.reachedNotes
      })),
      totalReached: rows.length
    }),
    accountIds: ids,
    notePks: rows.map((r) => r.note_pk),
    scheduledAt: now.toISOString()
  });
  if (queued.created) {
    const update = db.prepare('UPDATE threshold_events SET notification_id = ? WHERE note_id = ?');
    db.transaction(() => {
      for (const row of rows) update.run(queued.id, row.note_pk);
      setSetting(db, 'last_init_run_id', key);
    })();
  }
  return { id: queued.id, created: queued.created, totalReached: rows.length };
}
