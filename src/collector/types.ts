import type { FailureClass } from '../core/failures';

export interface RawNoteFields {
  readonly platformNoteId: string;
  readonly title: string | null;
  readonly noteUrl: string | null;
  readonly coverUrl: string | null;
  readonly publishedAt: string | null;
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly collects: number | null;
  readonly shares: number | null;
  /** DEC-001：第一版恒为 null，禁止关键词推测 */
  readonly noteType: string | null;
  readonly isProductNote: boolean | null;
}

export interface CollectedNote {
  readonly fields: RawNoteFields;
  readonly capturedAt: string;
  readonly isComplete: boolean;
  readonly missingFields: readonly string[];
}

/** 页面 evaluate 返回的原始卡片数据（纯对象，便于单测）。 */
export interface RawCard {
  readonly noteId: string | null;
  readonly title: string | null;
  readonly time: string | null;
  readonly stats: readonly (string | null)[];
  readonly coverUrl: string | null;
}

export interface CollectFailureShape {
  readonly class: FailureClass;
  readonly message: string;
  readonly at: string;
  readonly retryable: boolean;
}
