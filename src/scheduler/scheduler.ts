import type { Page } from 'playwright';
import type { Db } from '../storage/db';
import {
  claimNextTask,
  enqueueTask,
  finishTask,
  getNumberSetting,
  getSetting,
  listAccounts,
  logOperation,
  setAccountLoginStatus,
  setAccountStatus,
  type AccountRow
} from '../storage/repository';
import { collect, type CollectorConfig } from '../collector/browser-collector';
import { isRetryable } from '../core/failures';
import { processBatch } from '../core/pipeline';
import { monitorWindow, type MonitorWindow } from '../core/window';
import {
  clearAccountAnomalyReminder,
  notifyAccountAnomaly
} from '../notification/anomaly';

export interface SchedulerOptions {
  readonly db: Db;
  readonly now?: () => Date;
  /** 按账号打开独立 profile 的页面；测试可注入模拟页面 */
  readonly openPage: (accountId: number, userDataDir: string) => Promise<Page>;
  readonly closePage?: (accountId: number) => Promise<void>;
  /** 测试用：覆盖采集入口 URL */
  readonly noteManagerUrl?: string;
  /** 测试用：注入采集入口，避免真实浏览器；生产使用 browser-collector */
  readonly collect?: typeof collect;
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

/** 正数设置项；缺失或非法时回退默认值（新键无需迁移即可生效）。 */
function positiveSetting(db: Db, key: string, fallback: number): number {
  const raw = getSetting(db, key);
  if (raw === undefined) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

/** 按本地时区把 YYYY-MM-DD 平移若干天。 */
function shiftDay(value: string, delta: number): string {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day + delta);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

interface AccountNoteStats {
  /** 当前监控窗口内的笔记数 */
  readonly total: number;
  /** 其中已达标数 */
  readonly reached: number;
  /** 其中发布时间接近窗口结束日、且尚未达标的笔记数 */
  readonly nearEndUnreached: number;
}

/**
 * 只用现有 notes / threshold_events 表计算账号的监控窗口笔记概况，
 * 不新增仓储函数；采集本身仍按账号整批读取列表页。
 */
function accountNoteStats(
  db: Db,
  accountId: number,
  window: MonitorWindow,
  nearEndDays: number
): AccountNoteStats {
  const nearStart = shiftDay(window.end, -(nearEndDays - 1));
  const row = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN n.current_status = 'reached' OR te.note_id IS NOT NULL
                       THEN 1 ELSE 0 END) AS reached,
              SUM(CASE WHEN n.published_at >= ? AND n.published_at <= ?
                        AND n.current_status <> 'reached' AND te.note_id IS NULL
                       THEN 1 ELSE 0 END) AS near_end
       FROM notes n LEFT JOIN threshold_events te ON te.note_id = n.id
       WHERE n.account_id = ? AND n.published_at >= ? AND n.published_at <= ?`
    )
    .get(
      `${nearStart} 00:00:00`,
      `${window.end} 23:59:59`,
      accountId,
      `${window.start} 00:00:00`,
      `${window.end} 23:59:59`
    ) as { total: number; reached: number | null; near_end: number | null };
  return {
    total: row.total,
    reached: row.reached ?? 0,
    nearEndUnreached: row.near_end ?? 0
  };
}

/**
 * 动态调度器：tick 只写任务表；Runner 单进程串行执行。
 * 采集频率相关参数来自 system_settings，不在代码中写死。
 */
export class Scheduler {
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastStartMs = 0;

  constructor(private readonly options: SchedulerOptions) {}

  private now(): Date {
    return this.options.now?.() ?? new Date();
  }

  private notifyAnomaly(accountId: number, nickname: string, errorClass: string, now: Date): void {
    try {
      notifyAccountAnomaly(this.options.db, {
        accountId,
        nickname,
        errorClass,
        occurredAt: now.toISOString(),
        now
      });
    } catch {
      // 通知失败不影响采集任务
    }
  }

  private notifyPausedAccount(account: AccountRow, now: Date): void {
    const row = this.options.db
      .prepare('SELECT last_error_type FROM accounts WHERE id = ?')
      .get(account.id) as { last_error_type: string | null } | undefined;
    this.notifyAnomaly(account.id, account.nickname, row?.last_error_type || 'paused_error', now);
  }

  /** 每分钟调用：计算到期任务并入队，不直接采集。 */
  tick(now: Date = this.now()): void {
    const db = this.options.db;
    const start = timeToMinutes(getSetting(db, 'monitor_start_time') ?? '09:00');
    const end = timeToMinutes(getSetting(db, 'monitor_end_time') ?? '21:00');
    const current = minutesOfDay(now);
    if (current < start || current >= end) return;

    const baseInterval = Math.max(1, Math.floor(getNumberSetting(db, 'collection_interval_minutes')));
    const reachedMultiplier = positiveSetting(db, 'reached_interval_multiplier', 2);
    const nearEndDays = positiveSetting(db, 'near_window_end_days', 2);
    const cap = getNumberSetting(db, 'daily_cap_per_account');
    const window = monitorWindow(now, getNumberSetting(db, 'monitor_days'));
    const day = localDay(now);

    for (const account of listAccounts(db)) {
      // 异常态账号不采集；补发每日异常提醒（同一天由通知键去重）。
      if (account.monitor_status === 'paused_error') {
        this.notifyPausedAccount(account, now);
        continue;
      }
      if (account.monitor_status !== 'active') continue;

      // 账号恢复后清除当天去重标记：同一天再次异常可以重新提醒。
      clearAccountAnomalyReminder(db, account.id);

      const stats = accountNoteStats(db, account.id, window, nearEndDays);
      // 全部已达标账号使用更长间隔；只延长、不缩短，整体采集不会变快。
      const interval =
        stats.total > 0 && stats.reached >= stats.total
          ? Math.max(baseInterval, baseInterval * reachedMultiplier)
          : baseInterval;
      const offset = (account.id * 7) % interval;
      const slot = Math.floor((current - offset) / interval);
      if (slot < 0) continue;

      const todayCount = (
        db
          .prepare(
            `SELECT COUNT(*) AS n FROM monitoring_tasks
             WHERE account_id = ? AND kind = 'normal' AND date(created_at) = ?`
          )
          .get(account.id, day) as { n: number }
      ).n;
      if (todayCount >= cap) continue;

      // 窗口末端附近、尚未达标的笔记使用独立的高优先级任务键：
      // 仍受同一 stagger 与每日上限约束，不额外增加访问次数。
      const nearEnd = stats.nearEndUnreached > 0;
      enqueueTask(db, {
        key: `${nearEnd ? 'near_end' : 'normal'}:${account.id}:${day}:${slot}`,
        accountId: account.id,
        kind: 'normal',
        scheduledAt: now.toISOString(),
        windowStart: window.start,
        windowEnd: window.end,
        priority: nearEnd ? 1 : 0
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
    logOperation(db, {
      level: 'debug',
      module: 'Scheduler',
      event: 'TASK_CLAIMED',
      message: `任务 ${claim.id}（${claim.taskKey}）开始执行，第 ${claim.attempts} 次`,
      accountId: claim.accountId,
      taskId: claim.id
    });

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
      const result = await (this.options.collect ?? collect)(page, config, claim.accountId, claim.id);
      if (!result.ok) {
        const failure = result.failure;
        const retryable = isRetryable(failure.class) && claim.attempts < claim.maxAttempts;
        logOperation(db, {
          level: 'warn',
          module: 'Scheduler',
          event: 'TASK_COLLECT_FAILED',
          message: `任务 ${claim.id} 采集团失败（${failure.class}）：${failure.message}${retryable ? '，将重试' : ''}`,
          accountId: claim.accountId,
          taskId: claim.id,
          detail: { errorType: failure.class, retryable }
        });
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
          if (!isRetryable(failure.class)) {
            setAccountStatus(db, claim.accountId, 'paused_error');
            if (failure.class === 'login_expired' || failure.class === 'unexpected_redirect') {
              setAccountLoginStatus(db, claim.accountId, 'expired');
            }
            this.notifyAnomaly(claim.accountId, account.nickname, failure.class, now);
          }
        }
        return true;
      }

      setAccountLoginStatus(db, claim.accountId, 'logged_in');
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
      logOperation(db, {
        module: 'Scheduler',
        event: 'TASK_SUCCEEDED',
        message: `任务 ${claim.id} 成功：读取 ${outcome.notesSeen} 篇，写入 ${outcome.snapshotsWritten} 条快照`,
        accountId: claim.accountId,
        taskId: claim.id,
        detail: { notesSeen: outcome.notesSeen, snapshotsWritten: outcome.snapshotsWritten }
      });
      // 采集成功即恢复：processBatch 已把账号置为 active，这里清除异常去重标记。
      clearAccountAnomalyReminder(db, claim.accountId);
      return true;
    } catch (error) {
      const message = String(error).slice(0, 200);
      const retryable = claim.attempts < claim.maxAttempts;
      logOperation(db, {
        level: 'error',
        module: 'Scheduler',
        event: 'TASK_BROWSER_CRASHED',
        message: `任务 ${claim.id} 浏览器异常：${message}`,
        accountId: claim.accountId,
        taskId: claim.id,
        detail: { retryable }
      });
      finishTask(db, claim.id, {
        status: retryable ? 'queued' : 'failed',
        error: message,
        errorType: 'browser_crashed',
        retryAt: retryable ? new Date(now.getTime() + 600_000).toISOString() : null
      });
      setAccountStatus(db, claim.accountId, 'paused_error');
      this.notifyAnomaly(claim.accountId, account.nickname, 'browser_crashed', now);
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
