/** 自然日窗口计算：按 Windows 本地时区，taskbook §6.2（含首尾）。 */

export interface MonitorWindow {
  readonly start: string; // YYYY-MM-DD
  readonly end: string;   // YYYY-MM-DD
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** 用本地时区把 Date / ISO 字符串格式化为 YYYY-MM-DD。 */
export function localDateOf(input: Date | string): string {
  const date = input instanceof Date ? input : parseLocal(input);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 支持带偏移 ISO 与页面展示型 'YYYY-MM-DD HH:mm'（按本地时间解释）。 */
export function parseLocal(input: string): Date {
  const pageStyle = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(input);
  if (pageStyle) {
    return new Date(
      Number(pageStyle[1]),
      Number(pageStyle[2]) - 1,
      Number(pageStyle[3]),
      Number(pageStyle[4]),
      Number(pageStyle[5]),
      Number(pageStyle[6] ?? 0)
    );
  }
  return new Date(input);
}

/** N 个自然日窗口：[今天-(N-1), 今天]。 */
export function monitorWindow(now: Date, days: number): MonitorWindow {
  if (!Number.isInteger(days) || days < 1) {
    throw new Error(`monitor_days must be a positive integer, got ${days}`);
  }
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  return { start: localDateOf(start), end: localDateOf(end) };
}

/** 发布时间是否落在窗口内；未知发布时间返回 false（不得推测）。 */
export function inWindow(publishedAt: string | null | undefined, window: MonitorWindow): boolean {
  if (!publishedAt) return false;
  const date = localDateOf(publishedAt);
  return date >= window.start && date <= window.end;
}
