import type { Page } from 'playwright';
import type { Db } from '../storage/db';
import {
  claimNextTask,
  enqueueTask,
  finishTask,
  getNumberSetting,
  getSetting,
  listAccounts,
  setAccountStatus
} from '../storage/repository';
import { collect, type CollectorConfig } from '../collector/browser-collector';
import { isRetryable } from '../core/failures';
import { processBatch } from '../core/pipeline';
import { monitorWindow } from '../core/window';

export interface SchedulerOptions {
  readonly db: Db;
  readonly now?: () => Date;
  /** 按账号打开独立 profile 的页面；测试可注入模拟页面 */
  readonly openPage: (accountId: number, userDataDir: string) => Promise<Page>;
  readonly closePage?: (accountId: number) => Promise<void>;
  /** 测试用：覆盖采集入口 URL */
  readonly noteManagerUrl?: string;
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function minutesOfDay(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

function timeToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + m;
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 动态调度器：tick 只写任务表；Runner 单进程串行执行。
 * 所有频率参数来自 system_settings，不在代码中写死。
 */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStartMs = 0;

  constructor(private readonly options: SchedulerOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  /** 每分钟调用：计算到期任务并入队，不直接采集。 */
  tick(now: Date = this.now()): void {
    const db = this.options.db;
    const start = timeToMinutes(getSetting(db, 'monitor_start_time') ?? '09:00');
    const end = timeToMinutes(getSetting(db, 'monitor_end_time') ?? '21:00');
    const current = minutesOfDay(now);
    if (current < start || current >= end) return;

    const interval = getNumberSetting(db, 'collection_interval_minutes');
    const cap = getNumberSetting(db, 'daily_cap_per_account');
    const window = monitorWindow(now, getNumberSetting(db, 'monitor_days'));
    const day = localDay(now);

    for (const account of listAccounts(db)) {
      if (account.monitor_status !== 'active') continue;
      const offset = (account.id * 7) % interval;
      const slot = Math.floor((current - offset) / interval);
      if (slot < 0) continue;
      const key = `normal:${account.id}:${day}:${slot}`;
      const todayCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM monitoring_tasks
             WHERE account_id = ? AND kind = 'normal' AND date(created_at) = ?`
          )
          .get(account.id, day) as { n: number }
      ).n;
      if (todayCount >= cap) continue;
      enqueueTask(db, {
        key,
        accountId: account.id,
        kind: 'normal',
        scheduledAt: now.toISOString(),
        windowStart: window.start,
        windowEnd: window.end
      });
    }
  }

  /** 取一个到期任务并执行；返回是否确实执行了任务。 */
  async runNext(now: Date = this.now()): Promise<boolean> {
    const db = this.options.db;
    const minGapMs = getNumberSetting(db, 'min_gap_minutes') * 60_000;
    if (this.lastStartMs && now.getTime() - this.lastStartMs < minGapMs) return false;

    const claim = claimNextTask(db, now.toISOString());
    if (!claim) return false;
    this.lastStartMs = now.getTime();

    const account = listAccounts(db).find((a) => a.id === claim.accountId);
    if (!account || account.monitor_status !== 'active') {
      finishTask(db, claim.id, { status: 'cancelled', error: 'account not active' });
      return true;
    }

    const config: CollectorConfig = {
      ...(this.options.noteManagerUrl ? { noteManagerUrl: this.options.noteManagerUrl } : {}),
      navigationTimeoutMs: getNumberSetting(db, 'navigation_timeout_ms'),
      totalTimeoutMs: getNumberSetting(db, 'collection_timeout_ms'),
      lazyWaitMs: 1500,
      maxScrollRounds: 8
    };

    let page: Page | undefined;
    try {
      page = await this.options.openPage(claim.accountId, account.user_data_dir);
      const result = await collect(page, config, claim.accountId, claim.id);
      if (!result.ok) {
        const failure = result.failure;
        const retryable = isRetryable(failure.class) && claim.attempts < claim.maxAttempts;
        if (retryable) {
          const backoff = claim.attempts === 1 ? 120_000 : 600_000;
          finishTask(db, claim.id, {
            status: 'queued',
            error: failure.message,
            errorType: failure.class,
            retryAt: new Date(now.getTime() + backoff).toISOString()
          });
        } else {
          finishTask(db, claim.id, {
            status: 'failed',
            error: failure.message,
            errorType: failure.class
          });
          if (!isRetryable(failure.class)) setAccountStatus(db, claim.accountId, 'paused_error');
        }
        return true;
      }

      const outcome = processBatch({
        db,
        accountId: claim.accountId,
        taskId: claim.id,
        batch: result.batch,
        now
      });
      finishTask(db, claim.id, {
        status: 'succeeded',
        notesSeen: outcome.notesSeen,
        snapshotsWritten: outcome.snapshotsWritten
      });
      return true;
    } catch (error) {
      const message = String(error).slice(0, 200);
      const retryable = claim.attempts < claim.maxAttempts;
      finishTask(db, claim.id, {
        status: retryable ? 'queued' : 'failed',
        error: message,
        errorType: 'browser_crashed',
        retryAt: retryable ? new Date(now.getTime() + 600_000).toISOString() : null
      });
      setAccountStatus(db, claim.accountId, 'paused_error');
      return true;
    } finally {
      if (page && this.options.closePage) await this.options.closePage(claim.accountId);
    }
  }

  start(intervalMs = 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      try {
        this.tick(this.now());
        void this.runNext(this.now());
      } catch {
        // tick/runNext 内部已记录失败；避免未捕获异常终止进程。
      }
    }, intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
