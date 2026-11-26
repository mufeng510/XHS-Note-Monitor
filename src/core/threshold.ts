/**
 * 阈值引擎：纯函数，严格遵循 taskbook §7.1/§7.2/§7.4。
 * 不访问数据库、网络、时间；所有输入由调用方注入。
 */

export interface ThresholdConfig {
  readonly views: number;
  readonly likes: number;
}

export type ReachReason = 'views' | 'likes' | 'both';

export interface ThresholdNoteInput {
  readonly notePk: number;
  readonly platformNoteId: string;
  readonly accountId: number;
  readonly latestViews: number | null;
  readonly latestLikes: number | null;
  /** 已存在 threshold_events 时为 true，永不再次通知 */
  readonly alreadyReached: boolean;
  readonly status: 'monitoring' | 'reached' | 'expired' | 'unavailable' | 'collect_error';
}

export type ThresholdDecision =
  | { readonly reached: false; readonly reason: null }
  | {
      readonly reached: true;
      readonly reason: ReachReason;
      readonly viewsAtReach: number | null;
      readonly likesAtReach: number | null;
      readonly thresholds: ThresholdConfig;
    };

export interface ThresholdOutcome {
  readonly notePk: number;
  readonly decision: ThresholdDecision;
  readonly shouldNotify: boolean;
}

const MONITORABLE = new Set<ThresholdNoteInput['status']>(['monitoring', 'reached']);

/**
 * OR 逻辑 + 严格大于。null 指标不参与比较，也不当作 0。
 * 两个指标同时满足时 reason='both'。
 */
export function evaluate(
  note: ThresholdNoteInput,
  thresholds: ThresholdConfig
): ThresholdDecision {
  const viewsHit = note.latestViews !== null && note.latestViews > thresholds.views;
  const likesHit = note.latestLikes !== null && note.latestLikes > thresholds.likes;

  if (!viewsHit && !likesHit) {
    return { reached: false, reason: null };
  }

  const reason: ReachReason = viewsHit && likesHit ? 'both' : viewsHit ? 'views' : 'likes';
  return {
    reached: true,
    reason,
    viewsAtReach: note.latestViews,
    likesAtReach: note.latestLikes,
    thresholds: { views: thresholds.views, likes: thresholds.likes }
  };
}

/** 批量重判：已通知过的笔记 shouldNotify 恒为 false。 */
export function evaluateAll(
  notes: readonly ThresholdNoteInput[],
  thresholds: ThresholdConfig
): readonly ThresholdOutcome[] {
  return notes.map((note) => {
    const decision = evaluate(note, thresholds);
    return {
      notePk: note.notePk,
      decision,
      shouldNotify:
        decision.reached && !note.alreadyReached && MONITORABLE.has(note.status)
    };
  });
}
