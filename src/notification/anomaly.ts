import type { Db } from '../storage/db';
import { enqueueNotification, getSetting, setSetting } from '../storage/repository';

type WebhookFormat = 'generic_json' | 'wecom' | 'feishu' | 'dingtalk';

const GENERATION_PREFIX = 'account_error_generation:';
const PENDING_PREFIX = 'account_error_pending:';

export interface AccountAnomalyInput {
  readonly accountId: number;
  readonly nickname: string;
  /** FailureClass，或 UI/浏览器关闭等外部设置的异常态标记 */
  readonly errorClass: string;
  readonly occurredAt: string;
  readonly now: Date;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function readCounter(db: Db, key: string): number {
  const raw = getSetting(db, key);
  if (raw === undefined) return 0;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

/**
 * 账号异常每日提醒（taskbook §11.5）。
 *
 * 幂等键 = account_error:{账号}:{本地自然日}:{恢复代次}：
 * - 同一账号同一天、同一异常周期最多入队一次（enqueueNotification 按 key 去重）；
 * - 账号恢复后递增恢复代次，同一天再次异常也能重新提醒，且不删除历史通知；
 * - 只写通知队列，不触碰采集任务，也不修改账号状态：验证码/安全验证永不自动重试。
 *
 * 任何写队列失败都被吞掉：异常通知失败绝不影响采集。
 */
export function notifyAccountAnomaly(
  db: Db,
  input: AccountAnomalyInput
): { created: boolean; key: string } {
  let key = `account_error:${input.accountId}:${localDay(input.now)}:0`;
  try {
    const generationKey = `${GENERATION_PREFIX}${input.accountId}`;
    key = `account_error:${input.accountId}:${localDay(input.now)}:${readCounter(db, generationKey)}`;
    const format = (getSetting(db, 'webhook_format') ?? 'generic_json') as WebhookFormat;
    const queued = enqueueNotification(db, {
      key,
      type: 'account_error',
      format,
      payloadJson: JSON.stringify({
        type: 'account_error',
        accountId: input.accountId,
        nickname: input.nickname,
        errorClass: input.errorClass,
        occurredAt: input.occurredAt,
        hint: '请在应用中人工登录后恢复监控；异常期间不会自动重试，也不绕过验证码或安全验证。'
      }),
      accountIds: [input.accountId],
      scheduledAt: input.now.toISOString()
    });
    setSetting(db, `${PENDING_PREFIX}${input.accountId}`, '1');
    return { created: queued.created, key };
  } catch {
    return { created: false, key };
  }
}

/**
 * 账号恢复：清除当天去重标记（递增恢复代次），允许同一天再次异常时重新提醒。
 * 没有待清除的异常标记时不写库，避免每次成功采集都产生设置更新。
 */
export function clearAccountAnomalyReminder(db: Db, accountId: number): boolean {
  try {
    const pendingKey = `${PENDING_PREFIX}${accountId}`;
    if (getSetting(db, pendingKey) !== '1') return false;
    const generationKey = `${GENERATION_PREFIX}${accountId}`;
    setSetting(db, generationKey, String(readCounter(db, generationKey) + 1));
    setSetting(db, pendingKey, '0');
    return true;
  } catch {
    return false;
  }
}
