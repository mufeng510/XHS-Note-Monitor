import { isRetryable, type FailureClass } from '../core/failures';
import { parseLocal } from '../core/window';
import type { CollectedNote, CollectFailureShape, RawCard, RawNoteFields } from './types';

function toCount(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  return Number(trimmed);
}

function toLocalIso(value: string | null): string | null {
  if (!value) return null;
  const date = parseLocal(value);
  if (Number.isNaN(date.getTime())) return null;
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
}

/** 把页面 evaluate 得到的纯对象标准化；缺失字段写 null，不填 0。 */
export function normalizeCard(raw: RawCard, capturedAt: string): CollectedNote | null {
  if (!raw.noteId) return null;
  const [views, comments, likes, collects, shares] = [
    toCount(raw.stats?.[0]),
    toCount(raw.stats?.[1]),
    toCount(raw.stats?.[2]),
    toCount(raw.stats?.[3]),
    toCount(raw.stats?.[4])
  ];
  const fields: RawNoteFields = {
    platformNoteId: raw.noteId,
    title: raw.title?.trim() || null,
    noteUrl: null, // 由点击封面取得，标准化阶段不构造 URL
    coverUrl: raw.coverUrl?.trim() || null,
    publishedAt: toLocalIso(raw.time),
    views,
    likes,
    comments,
    collects,
    shares,
    noteType: null,
    isProductNote: null
  };
  const missing: string[] = [];
  for (const key of ['title', 'publishedAt', 'views', 'likes'] as const) {
    if (fields[key] === null || fields[key] === '') missing.push(key);
  }
  return { fields, capturedAt, isComplete: missing.length === 0, missingFields: missing };
}

/** 风控信号识别：命中即零重试、暂停账号、显示浏览器。 */
export function detectRisk(pageText: string, url: string): CollectFailureShape | null {
  const patterns: Array<[FailureClass, RegExp]> = [
    ['captcha', /验证码|滑动验证|图形验证|安全验证|人机验证/],
    ['login_expired', /登录失效|请重新登录|登录已过期|扫码登录/],
    ['security_check', /账号安全验证|风险验证|异常登录保护/],
    ['access_restricted', /访问受限|访问被限制|操作频繁|账号被限制/],
    ['unexpected_redirect', /passport|login\?/i]
  ];
  for (const [classification, pattern] of patterns) {
    if (pattern.test(pageText) || (classification === 'unexpected_redirect' && pattern.test(url))) {
      return {
        class: classification,
        message: `页面出现风控信号：${classification}`,
        at: new Date().toISOString(),
        retryable: isRetryable(classification)
      };
    }
  }
  return null;
}
