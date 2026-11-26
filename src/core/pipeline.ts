import type { Db } from '../storage/db';
import {
  getNumberSetting,
  getSetting,
  hasThresholdEvent,
  insertThresholdEvent,
  enqueueNotification,
  saveSnapshot,
  setAccountStatus
} from '../storage/repository';
import { evaluate, type ThresholdConfig } from './threshold';
import { inWindow, monitorWindow } from './window';
import type { CollectionBatch } from '../collector/browser-collector';

export interface PipelineContext {
  readonly db: Db;
  readonly accountId: number;
  readonly taskId: number;
  readonly batch: CollectionBatch;
  readonly now: Date;
  /** init 模式只记录达标事件，不为每篇笔记单独发通知（taskbook §8） */
  readonly mode?: 'normal' | 'init';
}

export interface PipelineResult {
  readonly notesSeen: number;
  readonly snapshotsWritten: number;
  readonly reached: number;
  readonly notificationsCreated: number;
}

/**
 * 采集批次 → 快照 → 阈值判断 → 达标事件 → 通知入队。
 * 权威来源是笔记列表页；快照追加不回改；每篇笔记只通知一次。
 */
export function processBatch(ctx: PipelineContext): PipelineResult {
  const { db, accountId, taskId, batch, now } = ctx;
  const initMode = ctx.mode === 'init';
  const days = getNumberSetting(db, 'monitor_days');
  const window = monitorWindow(now, days);
  const thresholds: ThresholdConfig = {
    views: getNumberSetting(db, 'threshold_views'),
    likes: getNumberSetting(db, 'threshold_likes')
  };
  const format = (getSetting(db, 'webhook_format') ?? 'generic_json') as
    | 'generic_json' | 'wecom' | 'feishu' | 'dingtalk';
  const nicknameRow = db
    .prepare('SELECT nickname FROM accounts WHERE id = ?')
    .get(accountId) as { nickname: string } | undefined;
  const nickname = nicknameRow?.nickname ?? '';

  let snapshotsWritten = 0;
  let reached = 0;
  let notificationsCreated = 0;

  const run = db.transaction(() => {
    for (const note of batch.notes) {
      const fields = note.fields;
      if (!inWindow(fields.publishedAt, window)) continue;

      const { notePk, snapshotId } = saveSnapshot(db, accountId, fields, {
        views: fields.views,
        likes: fields.likes,
        comments: fields.comments,
        collects: fields.collects,
        shares: fields.shares,
        collectedAt: note.capturedAt,
        taskId
      });
      snapshotsWritten += 1;

      const alreadyReached = hasThresholdEvent(db, notePk);
      const decision = evaluate(
        {
          notePk,
          platformNoteId: fields.platformNoteId,
          accountId,
          latestViews: fields.views,
          latestLikes: fields.likes,
          alreadyReached,
          status: 'monitoring'
        },
        thresholds
      );
      if (!decision.reached || alreadyReached) continue;

      reached += 1;
      db.prepare("UPDATE notes SET current_status = 'reached', updated_at = ? WHERE id = ?").run(
        now.toISOString(),
        notePk
      );
      insertThresholdEvent(db, {
        notePk,
        firstReachedAt: now.toISOString(),
        viewsAtReach: decision.viewsAtReach,
        likesAtReach: decision.likesAtReach,
        reason: decision.reason,
        thresholdViews: thresholds.views,
        thresholdLikes: thresholds.likes,
        snapshotId
      });
      if (!initMode) {
        const queued = enqueueNotification(db, {
          key: `threshold:${notePk}`,
          type: 'threshold',
          format,
          payloadJson: JSON.stringify({
            type: 'threshold',
            accountNickname: nickname,
            noteTitle: fields.title,
            noteUrl: fields.noteUrl,
            coverUrl: fields.coverUrl,
            publishedAt: fields.publishedAt,
            views: fields.views,
            likes: fields.likes,
            viewsThreshold: thresholds.views,
            likesThreshold: thresholds.likes,
            reason: decision.reason,
            firstReachedAt: now.toISOString()
          }),
          accountIds: [accountId],
          notePks: [notePk],
          scheduledAt: now.toISOString()
        });
        if (queued.created) notificationsCreated += 1;
        db.prepare('UPDATE threshold_events SET notification_id = ? WHERE note_id = ?').run(
          queued.id,
          notePk
        );
      }
    }
    setAccountStatus(db, accountId, 'active');
    db.prepare(
      'UPDATE accounts SET last_success_at = ?, monitored_note_count = monitored_note_count + ? WHERE id = ?'
    ).run(now.toISOString(), snapshotsWritten, accountId);
  });
  run();

  return {
    notesSeen: batch.notes.length,
    snapshotsWritten,
    reached,
    notificationsCreated
  };
}
