# 模块间 TypeScript 接口 / 类型草案

- 日期：2026-11-25
- 状态：设计稿
- 范围：**只定义形状（shapes），不含任何实现**。方法签名只声明入参与返回类型，不写函数体。
- 输入：`taskbook.md` §6/§7/§10/§15、`docs/knowledge/decisions.md` DEC-001、`overview.md`、`database.md`、`scheduler.md`

## 0. 标注约定

【硬约束·taskbook§N】/【已确认决策】/【已验证事实】/【设计推断】含义同 `overview.md`。下列具体数值（超时、间隔）均为【设计推断】，由设置项注入，不硬编码在类型里。

---

## 1. 基础值类型（共享）

```ts
/** 本地时区 ISO 8601 字符串，如 2026-11-25T09:15:30+08:00 */
export type LocalISO = string;
/** 本地自然日，YYYY-MM-DD */
export type LocalDate = string;

export type AccountId = number;       // accounts.id
export type NotePk = number;          // notes.id（本地主键）
export type PlatformNoteId = string;  // 平台 noteId，来自 data-impression
export type TaskId = number;
export type NotificationId = number;

/** 笔记状态，与数据库 CHECK 一致 */
export type NoteStatus =
  | 'monitoring' | 'reached' | 'expired' | 'unavailable' | 'collect_error';

/** 账号监控状态 */
export type AccountMonitorStatus = 'new' | 'active' | 'paused' | 'paused_error';

/** 登录状态 */
export type LoginStatus = 'unknown' | 'logged_in' | 'expired' | 'error';

/** 失败分类：retryable=false 的类对应风控红线，禁止自动重试 */
export type FailureClass =
  | 'network'                  // retryable
  | 'timeout'                  // retryable
  | 'field_missing'            // retryable（若大面积缺失则升级为 page_structure_changed）
  | 'login_expired'            // 风控
  | 'captcha'                  // 风控
  | 'security_check'           // 风控
  | 'access_restricted'        // 风控
  | 'unexpected_redirect'      // 风控
  | 'page_structure_changed'   // 风控
  | 'browser_crashed'          // 风控
  | 'note_unavailable';        // 特殊：不影响账号，仅笔记状态

export interface RiskFailureShape {
  readonly class: FailureClass;
  readonly message: string;
  readonly at: LocalISO;
  readonly retryable: boolean;
}
```

---

## 2. Collector 返回结构（采集侧唯一出口）

【硬约束·taskbook§15】采集模块独立于业务模块；采集侧只产出下列 DTO，**不引用**数据库、阈值、通知类型。

### 2.1 输入配置

```ts
export interface CollectorConfig {
  /** 该账号独占的 userDataDir 绝对路径；禁止与其他账号共享 */
  readonly userDataDir: string;
  /** 恒为 false —— 任务书硬约束，不接受 true */
  readonly headless: false;
  readonly navigationTimeoutMs: number;
  readonly totalTimeoutMs: number;
  /** 懒加载等待与滚动上限（见可行性报告 §3） */
  readonly lazyWaitMs: number;
  readonly maxScrollRounds: number;
  /** 权威来源固定为笔记管理列表页 */
  readonly source: 'note-manager-list';
}

export interface CollectInput {
  readonly accountId: AccountId;
  readonly taskId: TaskId;
  readonly windowStart: LocalDate;
  readonly windowEnd: LocalDate;
}
```

### 2.2 笔记字段（可空语义）

```ts
export interface RawNoteFields {
  readonly platformNoteId: PlatformNoteId;
  readonly title: string | null;
  /** 点击封面后取得的完整 URL，含可能过期的 xsec_token */
  readonly noteUrl: string | null;
  readonly coverUrl: string | null;
  readonly publishedAt: LocalISO | null;
  readonly views: number | null;
  readonly likes: number | null;
  readonly comments: number | null;
  readonly collects: number | null;
  readonly shares: number | null;
  /** DEC-001：未知为 null，第一版恒为 null，禁止关键词推测 */
  readonly noteType: string | null;
  /** DEC-001：未知为 null，第一版恒为 null */
  readonly isProductNote: boolean | null;
}

export type NoteFieldKey = keyof RawNoteFields;

export interface CollectedNote {
  readonly fields: RawNoteFields;
  /** 单篇笔记的捕获时间 */
  readonly capturedAt: LocalISO;
  /** 关键字段（id/标题/时间/浏览/点赞）是否齐全 */
  readonly isComplete: boolean;
  readonly missingFields: readonly NoteFieldKey[];
}
```

### 2.3 失败与批次

```ts
export interface CollectFailure extends RiskFailureShape {
  /** Rationale: retryable=false 时 Pipeline Runner 必须暂停账号且不重试 */
  readonly retryable: boolean;
}

export interface ListState {
  readonly cardsSeen: number;
  readonly dedupedCount: number;
  /** 是否等到「正在加载中」结束再收尾；false 时结果不可作为全量 */
  readonly lazyLoadCompleted: boolean;
}

export interface CollectionBatch {
  readonly accountId: AccountId;
  readonly taskId: TaskId;
  readonly windowStart: LocalDate;
  readonly windowEnd: LocalDate;
  readonly collectedAt: LocalISO;
  readonly notes: readonly CollectedNote[];
  readonly failures: readonly CollectFailure[];
  readonly listState: ListState;
}

/** 采集侧唯一结果类型：成功带批次，失败带结构化分类（可附带部分结果） */
export type CollectResult =
  | { readonly ok: true; readonly batch: CollectionBatch }
  | { readonly ok: false; readonly failure: CollectFailure; readonly partial?: CollectionBatch };

/** Collector 接口形状（无实现） */
export interface Collector {
  readonly config: CollectorConfig;
  collect(input: CollectInput): Promise<CollectResult>;
}
```

### 2.4 采集侧内部模块形状（同样只有形状）

```ts
/** 浏览器会话句柄；由 Browser Manager 提供，不暴露 Playwright 类型给业务层 */
export interface BrowserSession {
  readonly accountId: AccountId;
  readonly userDataDir: string;
  readonly isOpen: boolean;
  bringToFront(): Promise<void>;
  close(): Promise<void>;
}

export interface BrowserManager {
  /** 同一 userDataDir 只能有一个会话；已有会话则复用 */
  open(accountId: AccountId, userDataDir: string, config: CollectorConfig): Promise<BrowserSession>;
  get(accountId: AccountId): BrowserSession | undefined;
  close(accountId: AccountId): Promise<void>;
  onBrowserCrashed(handler: (accountId: AccountId, reason: string) => void): void;
}

export interface CreatorCenterAdapter {
  /** 导航到列表页并等待稳定，返回可解析的页面句柄 */
  openNoteManager(session: BrowserSession, config: CollectorConfig): Promise<PageHandle>;
}

export interface PageHandle {
  /** 由发现模块读取当前 DOM 快照摘要；不暴露底层浏览器对象给业务层 */
  readonly ready: boolean;
}

export interface NoteDiscovery {
  /** 滚动/等待补齐 + 按 noteId 去重 + 窗口过滤 */
  discover(page: PageHandle, input: CollectInput, config: CollectorConfig): Promise<ListState>;
}

export interface DataCollector {
  /** 把当前已发现的卡片解析为标准化字段数组 */
  parse(page: PageHandle, config: CollectorConfig): Promise<readonly CollectedNote[]>;
}
```

---

## 3. 阈值引擎输入 / 输出（纯函数形状）

【硬约束·taskbook§7.1/§7.2/§7.3/§7.4】严格 `>`、OR、每篇仅一次、改阈值后重判。

```ts
export interface ThresholdConfig {
  /** 默认 80 */
  readonly views: number;
  /** 默认 5 */
  readonly likes: number;
}

export interface ThresholdNoteInput {
  readonly notePk: NotePk;
  readonly platformNoteId: PlatformNoteId;
  readonly accountId: AccountId;
  readonly latestViews: number | null;
  readonly latestLikes: number | null;
  /** 是否存在 threshold_events —— true 时永不再次通知 */
  readonly alreadyReached: boolean;
  readonly status: NoteStatus;
  readonly publishedAt: LocalISO | null;
}

export interface ThresholdInput {
  readonly note: ThresholdNoteInput;
  readonly thresholds: ThresholdConfig;
  readonly now: LocalISO;
}

export type ReachReason = 'views' | 'likes' | 'both';

export type ThresholdDecision =
  | { readonly reached: false; readonly reason: null }
  | {
      readonly reached: true;
      readonly reason: ReachReason;
      readonly viewsAtReach: number | null;
      readonly likesAtReach: number | null;
      /** 触发时的阈值快照，写入 threshold_events */
      readonly thresholds: ThresholdConfig;
    };

export interface ThresholdOutcome {
  readonly notePk: NotePk;
  readonly decision: ThresholdDecision;
  /** = decision.reached && !note.alreadyReached && 状态允许监控 */
  readonly shouldNotify: boolean;
}

/** 纯函数接口：不得访问 DB / 网络 / 时间；now 由调用方注入 */
export interface ThresholdEngine {
  evaluate(input: ThresholdInput): ThresholdDecision;
  /** 阈值修改后批量重判（taskbook §7.4） */
  evaluateAll(inputs: readonly ThresholdInput[]): readonly ThresholdOutcome[];
}
```

> 判定语义（由实现保证，形状中不体现）：`views > thresholds.views || likes > thresholds.likes`；两者都满足时 `reason='both'`；值为 `null` 的指标不参与比较，也不当作 0。

---

## 4. 通知任务结构（持久化队列 + 幂等）

【硬约束·taskbook§10】采集与通知解耦；持久化任务、幂等、有限退避、手动重发。

```ts
export type NotificationType = 'threshold' | 'init_summary' | 'account_error' | 'test';
export type WebhookFormat = 'generic_json' | 'wecom' | 'feishu' | 'dingtalk';
export type NotificationStatus = 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';

/** 幂等键形状（与 notifications.notification_key UNIQUE 对应） */
export type NotificationKey =
  | `threshold:${NotePk}`
  | `init:${string}`                          // run id
  | `error:${AccountId}:${LocalDate}:${FailureClass}`
  | `test:${string}`;

/** 入队时的输入形状；URL 由发送时从 system_settings 读取，不进 DTO/日志 */
export interface NewNotification {
  readonly key: NotificationKey;
  readonly type: NotificationType;
  readonly format: WebhookFormat;
  readonly accountIds: readonly AccountId[];
  readonly notePks: readonly NotePk[];
  readonly payload: Record<string, unknown>;
  readonly scheduledAt: LocalISO;
}

/** 持久化通知任务（对应 notifications 表行） */
export interface NotificationTask {
  readonly id: NotificationId;
  readonly key: NotificationKey;
  readonly type: NotificationType;
  readonly format: WebhookFormat;
  readonly payload: Record<string, unknown>;
  /** 请求头/体中携带的幂等标识，下游据此去重 */
  readonly idempotency: { readonly name: string; readonly value: string } | null;
  readonly accountIds: readonly AccountId[];
  readonly notePks: readonly NotePk[];
  readonly status: NotificationStatus;
  readonly scheduledAt: LocalISO;
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly createdAt: LocalISO;
}

export interface NotificationResult {
  readonly notificationId: NotificationId;
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly attemptedAt: LocalISO;
  readonly error: string | null;
  readonly retryable: boolean;
  /** null 表示不再重试 */
  readonly nextDelayMs: number | null;
}

/** 通知服务接口形状（无实现） */
export interface NotificationService {
  /** 幂等：相同 key 已存在时返回既有任务，不新建 */
  enqueue(input: NewNotification): NotificationTask;
  /** 拉取到期任务并逐条发送；采集失败不影响本方法 */
  drain(limit: number): Promise<readonly NotificationResult[]>;
  /** 手动重试失败通知，沿用原幂等键 */
  retryManually(id: NotificationId): Promise<NotificationResult>;
}
```

### 4.1 消息体形状【硬约束·taskbook§10】

```ts
export interface ThresholdPayload {
  readonly type: 'threshold';
  readonly accountNickname: string;
  readonly noteTitle: string | null;
  readonly noteUrl: string | null;
  readonly coverUrl: string | null;
  readonly publishedAt: LocalISO | null;
  readonly views: number;
  readonly likes: number;
  readonly viewsThreshold: number;
  readonly likesThreshold: number;
  readonly reason: ReachReason;
  readonly firstReachedAt: LocalISO;
}

export interface InitSummaryGroup {
  readonly accountId: AccountId;
  readonly nickname: string;
  readonly reachedNotes: readonly {
    readonly platformNoteId: PlatformNoteId;
    readonly title: string | null;
    readonly noteUrl: string | null;
    readonly views: number;
    readonly likes: number;
    readonly reason: ReachReason;
    readonly firstReachedAt: LocalISO;
  }[];
}

/** 首次初始化：所有账号合并为一条 Webhook，按账号分组（taskbook §8） */
export interface InitSummaryPayload {
  readonly type: 'init_summary';
  readonly windowStart: LocalDate;
  readonly windowEnd: LocalDate;
  readonly groups: readonly InitSummaryGroup[];
  readonly totalReached: number;
}

/** 账号持续异常每日最多一条 */
export interface AccountErrorPayload {
  readonly type: 'account_error';
  readonly accountId: AccountId;
  readonly nickname: string;
  readonly errorClass: FailureClass;
  readonly occurredAt: LocalISO;
  readonly hint: string;
}
```

### 4.2 Webhook 适配器形状

```ts
/** 适配器只关心一次 HTTP 发送，不知道通知记录 ID；由通知服务包成 NotificationResult */
export interface WebhookSendResult {
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly error: string | null;
  readonly retryable: boolean;
}

export interface WebhookAdapter {
  readonly format: WebhookFormat;
  /** 把通用 payload 渲染为目标平台消息体；不接触网络、不记录 URL */
  render(payload: Record<string, unknown>): Record<string, unknown>;
  send(url: string, body: Record<string, unknown>, timeoutMs: number): Promise<WebhookSendResult>;
}
```

---

## 5. 其余模块接口形状（简版）

```ts
export interface AccountRecord {
  readonly id: AccountId;
  readonly nickname: string;
  readonly avatarUrl: string | null;
  readonly userDataDir: string;
  readonly loginStatus: LoginStatus;
  readonly monitorStatus: AccountMonitorStatus;
  readonly remark: string | null;
  readonly lastSuccessAt: LocalISO | null;
  readonly lastErrorAt: LocalISO | null;
  readonly lastErrorType: FailureClass | null;
  readonly monitoredNoteCount: number;
  readonly initScanDone: boolean;
}

export interface AccountManager {
  listActive(): Promise<readonly AccountRecord[]>;
  get(id: AccountId): Promise<AccountRecord | undefined>;
  create(nickname: string): Promise<AccountRecord>;   // userDataDir 由本模块生成
  remove(id: AccountId, alsoDeleteHistory: boolean): Promise<void>; // 二次确认由 UI 负责
  pause(id: AccountId, reason: FailureClass | 'user'): Promise<void>;
  resume(id: AccountId): Promise<void>;
  markError(id: AccountId, failure: CollectFailure): Promise<void>;
  markSuccess(id: AccountId, at: LocalISO): Promise<void>;
}

export interface NoteRecord {
  readonly notePk: NotePk;
  readonly accountId: AccountId;
  readonly platformNoteId: PlatformNoteId;
  readonly title: string | null;
  readonly noteUrl: string | null;
  readonly publishedAt: LocalISO | null;
  readonly noteType: string | null;      // DEC-001: 可为 null
  readonly isProductNote: boolean | null;// DEC-001: 可为 null
  readonly status: NoteStatus;
  readonly latestViews: number | null;
  readonly latestLikes: number | null;
}

export interface HistoryRepository {
  /** 追加快照 + 更新 notes 最新值，单一事务 */
  saveBatch(batch: CollectionBatch, notes: readonly NoteRecord[]): Promise<void>;
  getNotesForWindow(accountId: AccountId, start: LocalDate, end: LocalDate): Promise<readonly NoteRecord[]>;
  getUnnotifiedReached(threshold: ThresholdConfig): Promise<readonly ThresholdNoteInput[]>;
  insertThresholdEvent(notePk: NotePk, decision: Extract<ThresholdDecision, { reached: true }>): Promise<void>;
  getSnapshots(notePk: NotePk): Promise<readonly { readonly at: LocalISO; readonly views: number | null; readonly likes: number | null }[]>;
  /** 任务租约与状态 */
  claimNextTask(now: LocalISO): Promise<TaskClaim | undefined>;
  finishTask(taskId: TaskId, outcome: TaskOutcome): Promise<void>;
  readSetting<T>(key: string): Promise<T | undefined>;
  writeSetting(key: string, value: unknown): Promise<void>;
}

export interface TaskClaim {
  readonly id: TaskId;
  readonly accountId: AccountId;
  readonly taskKey: string;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly windowStart: LocalDate;
  readonly windowEnd: LocalDate;
}

export type TaskOutcome =
  | { readonly status: 'succeeded'; readonly notesSeen: number; readonly snapshotsWritten: number }
  | { readonly status: 'queued'; readonly retryAt: LocalISO }
  | { readonly status: 'failed'; readonly failure: CollectFailure }
  | { readonly status: 'cancelled'; readonly reason: string };

export interface Scheduler {
  tick(now: LocalISO): Promise<void>;
  enqueueManual(accountIds: readonly AccountId[]): Promise<readonly TaskId[]>;
  rejudgeAfterThresholdChange(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

export interface DashboardSummary {
  readonly totalAccounts: number;
  readonly activeAccounts: number;
  readonly errorAccounts: number;
  readonly monitoringNotes: number;
  readonly todayReached: number;
  readonly totalReached: number;
  readonly todayNotifications: number;
  readonly lastCollectAt: LocalISO | null;
}

export interface StatisticsService {
  dashboard(): Promise<DashboardSummary>;
  reachedByAccount(): Promise<readonly { readonly nickname: string; readonly count: number }[]>;
  topByViews(limit: number): Promise<readonly NoteRecord[]>;
  topByLikes(limit: number): Promise<readonly NoteRecord[]>;
  dailyNewReached(from: LocalDate, to: LocalDate): Promise<readonly { readonly day: LocalDate; readonly count: number }[]>;
}

export interface LogEntry {
  readonly ts: LocalISO;
  readonly level: 'debug' | 'info' | 'warn' | 'error';
  readonly module: string;
  readonly accountId: AccountId | null;
  readonly event: string;
  readonly message: string;
  /** 已脱敏；禁止含 Webhook URL / 签名 */
  readonly detailJson: string | null;
}

export interface LoggingAndRecovery {
  log(entry: LogEntry): void;
  recoverOnStartup(): Promise<void>;
  prepareShutdown(): Promise<void>;
}

/** Renderer 与主进程之间的 IPC 形状（renderer 不直接访问 DB/Playwright） */
export interface RendererBridge {
  dashboard(): Promise<DashboardSummary>;
  listAccounts(): Promise<readonly AccountRecord[]>;
  runManualCheck(accountIds: readonly AccountId[]): Promise<void>;
  updateThreshold(config: ThresholdConfig): Promise<void>;
  testWebhook(): Promise<NotificationResult>;
  onEvent(handler: (event: { readonly type: string; readonly payload: unknown }) => void): void;
}
```

---

## 6. 边界不变量（实现时必须保持，形状不强制）

1. 采集侧任何类型不得出现 `ThresholdConfig`、`NotificationTask`、`HistoryRepository` 等符号。
2. `CollectResult` 失败分支的 `retryable` 仅由失败分类决定，业务层不得覆盖风控类为可重试。
3. `alreadyReached=true` 的笔记，`ThresholdEngine.evaluateAll` 输出的 `shouldNotify` 必须为 `false`。
4. `NewNotification.key` 相同的两次入队必须返回同一条 `NotificationTask`（DB UNIQUE 保证）。
5. `InitSummaryPayload` 永远只有一条通知，即使 `groups` 含多个账号。
6. 所有 `LocalISO` 使用本地时区偏移；`noteType` / `isProductNote` 第一版恒为 `null`（DEC-001）。
