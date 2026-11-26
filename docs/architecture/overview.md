# 架构总览 — XHS Note Monitor（第二阶段设计）

- 日期：2026-11-25
- 状态：设计稿（待评审后进入开发）
- 输入：`taskbook.md`（20 节验收）、`docs/research/feasibility-report.md`、`docs/knowledge/decisions.md`（DEC-001）、`docs/decisions/ADR-001.md`、`Agent.md`
- 范围：第一版 Windows 本地桌面应用；个人自用；无外部服务、无 Docker

## 0. 标注约定

| 标记 | 含义 |
| --- | --- |
| 【硬约束·taskbook§N】 | 直接来自任务书，不可协商 |
| 【已确认决策】 | 用户或已落盘 ADR 的明确决定 |
| 【已验证事实】 | 页面实测/技术调研中有证据的事实 |
| 【设计推断】 | 本设计提出的实现建议，未经过运行时验证，可在评审中调整 |

---

## 1. 已验证事实与前提

- 【已验证事实】创作者中心笔记管理页 `https://creator.xiaohongshu.com/new/note-manager` 可正常打开，笔记卡片 `.note-card` 字段稳定：noteId 来自 `data-impression` JSON，标题/时间/浏览量/点赞数可直接读 DOM；列表先 10 条，滚动/等待后补齐（见可行性报告 §2–§3）。
- 【已验证事实】数据存在实时变化与页面间不一致（列表 74/75、详情 75），因此**必须固定单一权威来源**，且快照不可回改（见可行性报告 §4）。
- 【已验证事实】创作者中心未提供商品笔记标识，不能用标题/文案关键词推测（见可行性报告 §5）。
- 【已确认决策·DEC-001】第一版监控最近 N 个自然日的**全部已发布笔记**；数据模型保留可空 `is_product_note` / `note_type`，不填推测值。
- 【已确认决策·ADR-001（提议）】Node.js + TypeScript + Electron + Playwright（`launchPersistentContext`、`headless:false`、每账号独立 `userDataDir`）+ SQLite（优先 `better-sqlite3`，运行时兼容性待验证）+ 单进程串行任务队列 + Webhook 适配器。

---

## 2. 质量属性与功能边界

| 质量属性 | 目标 | 来源 |
| --- | --- | --- |
| 账号安全 | 零逆向、零无头、零代理/指纹/验证码绕过、零并发批量 | 【硬约束·taskbook§3】 |
| 数据可靠 | 历史/快照/达标/通知永久保留；过期不删；事务写入 | 【硬约束·taskbook§9、§12】 |
| 通知可靠 | 采集与通知解耦；持久化队列；幂等；有限退避；崩溃不丢 | 【硬约束·taskbook§7.3、§10】 |
| 异常隔离 | 单账号异常只暂停该账号，其他账号继续 | 【硬约束·taskbook§3、§11】 |
| 可维护性 | 采集与业务解耦，换采集方式不影响 DB/阈值/统计/通知 | 【硬约束·taskbook§15】 |
| 跨平台 | 仅 Windows 10/11 本地运行，开机自启，异常退出可恢复 | 【硬约束·taskbook§4.1、§12】 |
| 简洁性 | 个人自用，不过度工程化 | 【硬约束·taskbook§19】 |

**明确不做**（第一版）：多用户/SaaS、商品笔记过滤、人工标注 UI、多 Webhook 配置、外部服务器、Docker、无头采集、接口逆向。

---

## 3. 进程 / 线程模型

【设计推断】采用 **1 个 Electron 主进程 + 1 个（或按需多个）Renderer 进程 + 每账号 1 个外部 Chromium 浏览器进程**，不引入 Worker 线程或独立 Utility Process。理由：`better-sqlite3` 同步调用短、Playwright API 为异步 I/O，主进程事件循环足够；浏览器崩溃可通过 Playwright 事件在主进程捕获；引入子进程会增加 IPC 与崩溃编排复杂度，违背简洁性原则。

```mermaid
graph TD
  subgraph R["Renderer 进程（Desktop UI）"]
    UI["仪表盘 / 笔记 / 账号 / 设置 / 日志页面"]
  end
  subgraph M["Electron 主进程（Node + TypeScript）"]
    FACADE["App Facade / IPC Handler"]
    AM["2 Account Manager"]
    SCH["7 Scheduler + 内部 Pipeline Runner"]
    TE["8 Threshold Engine（纯函数）"]
    NS["9 Notification Service"]
    HR["10 History Repository / SQLite"]
    SS["11 Statistics Service"]
    LOG["12 Logging and Recovery"]
    FACADE --> AM
    FACADE --> SCH
    FACADE --> SS
    FACADE --> LOG
    AM --> HR
    SCH --> HR
    SCH --> TE
    SCH --> NS
    NS --> HR
    SS --> HR
    LOG -.记录所有模块.-> HR
  end
  subgraph C["采集侧（无业务依赖，输出 DTO）"]
    BM["3 Browser Manager"]
    CCA["4 Creator Center Adapter"]
    ND["5 Note Discovery"]
    DC["6 Data Collector"]
    CCA --> ND
    ND --> DC
    CCA --> BM
  end
  subgraph B["外部 OS 进程（同一时刻最多 1 个活跃）"]
    CH["Chromium<br/>userDataDir=accounts/account_XXX<br/>headless:false"]
  end
  UI -->|"contextBridge IPC（只读命令/事件）"| FACADE
  SCH -->|"调用采集入口"| CCA
  DC -.->|"CollectionBatch / CollectFailure"| SCH
  BM --> CH
```

**关键规则**

- 【硬约束·taskbook§4.2】每账号独立 `userDataDir`；Playwright 持久上下文 `headless:false`；首次由用户人工登录；不复用日常 Edge profile。
- 【设计推断】同一 `userDataDir` 严禁并发打开（Playwright 官方限制），串行队列天然保证这一点。
- 【设计推断】Renderer **不得**直接访问 SQLite、Playwright 或文件系统，全部经 IPC；避免 UI 崩溃或注入影响采集。
- 【设计推断】浏览器最小化属正常运行方式；异常时需 `bringToFront()` 显示给用户（见 §7）。

---

## 4. 12 个逻辑模块与依赖方向

模块划分严格沿用【硬约束·taskbook§15】的 12 个逻辑模块；`Pipeline Runner` 是 Scheduler 模块内的内部编排器（【设计推断】），不额外计为第 13 个模块。

| # | 模块 | 职责 | 允许依赖 | 禁止依赖 |
| --- | --- | --- | --- | --- |
| 1 | Desktop UI | 页面渲染、用户操作、状态展示 | IPC 契约（见 interfaces.md） | SQLite、Playwright、采集侧 |
| 2 | Account Manager | 账号 CRUD、登录态检查、暂停/恢复、备注；软删除保留历史 | History Repository、Browser Manager（仅传路径） | Collector、Threshold、Notification |
| 3 | Browser Manager | 每账号持久上下文生命周期、有头启动、显示窗口、崩溃事件 | Playwright、路径配置 | 业务模块（通过入参解耦） |
| 4 | Creator Center Adapter | 导航到笔记管理页、等待稳定、把 DOM 交给发现/解析 | Browser Manager、Note Discovery | DB、阈值、通知 |
| 5 | Note Discovery | 列表滚动补齐、按 noteId 去重、窗口筛选候选 | DOM 读取结果 | DB、业务模块 |
| 6 | Data Collector | 把卡片解析为标准化 `RawNoteFields`，标记缺失字段 | DOM 读取结果 | DB、阈值、通知 |
| 7 | Scheduler | 触发层、持久化任务队列、串行执行、Pipeline Runner、崩溃恢复任务重置 | 采集侧入口、History Repository、Threshold Engine、Notification Service、Logging | UI |
| 8 | Threshold Engine | 纯函数：`>` 比较、OR 判断、达标原因 | 仅类型定义 | 一切 I/O |
| 9 | Notification Service | 通知队列出队、格式适配、幂等标识、退避重试、手动重发 | History Repository、Webhook 适配器 | 采集侧 |
| 10 | History Repository | SQLite 读写、事务、迁移、备份恢复 | SQLite | 采集侧、UI |
| 11 | Statistics Service | 基于快照/事件的聚合查询（只读） | History Repository | 采集侧 |
| 12 | Logging and Recovery | 操作日志、启动/关闭编排、异常状态恢复 | 被注入的各模块引用 | 采集侧内部细节 |

**依赖方向总原则**：箭头只能从「业务/编排侧」指向「采集侧」，采集侧永不反向依赖业务模块；它只返回结构化数据或结构化失败。这直接满足【硬约束·taskbook§15】的解耦要求。

**备选方案（未采用）**：把采集侧放进独立 Node 子进程做进程级崩溃隔离。放弃原因：Playwright 已在浏览器进程层隔离，主进程只需捕获 `disconnected` 事件；额外 IPC 与重启编排会显著增加复杂度，不符合【硬约束·taskbook§19】。

---

## 5. 采集与业务解耦方式

【设计推断】边界定义为一个 DTO：`CollectionBatch`（成功）或 `CollectFailure`（失败），详见 `interfaces.md`。

- 采集侧只回答三个问题：**看到了哪些笔记字段**、**哪些字段缺失**、**发生了哪类失败**。
- 采集侧**不**知道：阈值是多少、是否通知过、写哪张表、Webhook 格式。
- 业务侧（Pipeline Runner）负责：写快照 → 更新笔记 → 阈值判断 → 生成通知任务 → 记录日志。
- 权威来源固定为**笔记管理列表页**【已验证事实，可行性报告 §4】；详情/公开页数据只作参考，不覆盖快照。
- 换采集方式时只需实现同样的 `Collector` 接口形状，数据库、阈值、统计、通知零改动。

---

## 6. 主数据流

```mermaid
sequenceDiagram
  participant T as 7 Scheduler(tick)
  participant Q as 串行队列/Pipeline Runner
  participant B as 3 Browser Manager
  participant C as 4+5+6 采集侧
  participant R as 10 History Repository
  participant E as 8 Threshold Engine
  participant N as 9 Notification Service
  participant W as Webhook 格式适配器

  T->>Q: 取 due 任务（monitoring_tasks 持久化）
  Q->>B: 获取该账号会话（独立 userDataDir，有头）
  B->>C: BrowserSession
  C->>C: 打开列表 → 等稳定 → 发现 → 解析
  C-->>Q: CollectionBatch / CollectFailure
  Q->>R: 事务写 note_snapshots + 更新 notes + 任务 succeeded
  Q->>E: 最新浏览/点赞 + 当前阈值 + 已通知标记
  E-->>Q: reached / reason / shouldNotify
  Q->>R: 事务写 threshold_events(唯一) + notifications(幂等键)
  N->>R: 拉取 status=pending 且到期的通知
  N->>W: 发送（格式适配器 + 幂等标识）
  W-->>N: 结果
  N->>R: 回写 sent/failed、attempt_count、错误原因
```

**初始化特殊流**【硬约束·taskbook§8】：新增账号先执行 `init_scan`；该账号窗口内全部笔记的达标记录先写入 `threshold_events`，但**不为每篇笔记单独发通知**；待所有账号初始化完成后，创建**一条** `init_summary` 通知（按账号分组），并把相关 `threshold_events.notification_id` 回指到这条通知。该流程在一个事务内完成，避免崩溃后重复汇总。新增账号按同样方式处理，不把历史达标笔记误判为新发布。

**阈值修改流**【硬约束·taskbook§7.4】：设置变更后立刻用最新快照对所有监控中笔记重判；`threshold_events` 已存在的笔记直接跳过（永不重复通知）。

---

## 7. 异常隔离

### 7.1 失败分类与动作【硬约束·taskbook§3、§11；分类细化为设计推断】

| 类别 | 例子 | 重试 | 对账号的动作 | 对浏览器的动作 |
| --- | --- | --- | --- | --- |
| 风控类（不可重试） | 验证码、登录失效、安全验证、访问受限、异常跳转、页面结构明显异常 | **0 次** | 置 `paused_error`，记录类型/时间/状态 | `bringToFront()` 显示窗口，等待人工处理 |
| 普通类（有限重试） | 网络错误、页面加载超时、个别字段缺失 | 最多 3 次总尝试，退避 2min/10min | 超上限才 `paused_error` | 保持最小化，无需弹出 |
| 浏览器崩溃 | `disconnected` / 进程退出 | **0 次自动重启** | 记录原因并 `paused_error` | 不无限重启；用户手动恢复 |
| 笔记不可访问 | 卡片消失/404 | 不适用 | 不影响账号 | 连续 2 次成功采集确认后才置 `unavailable`，历史保留 |

### 7.2 隔离边界

- 任务以 `account_id` 绑定；任何失败只更新该账号与其笔记，不触及队列中的其他账号任务【硬约束·taskbook§3】。
- 单账号持续异常通过 `account_error` 类通知提醒，**每账号每天每类最多 1 条**（幂等键 `error:{account_id}:{local_date}:{class}`）【硬约束·taskbook§11.5，键设计为推断】。
- 用户人工确认后可手动恢复账号；恢复前不自动重试安全验证【硬约束·taskbook§3、§11】。
- 所有异常写 `operation_logs`（类型、时间、处理状态）【硬约束·taskbook§3】。

---

## 8. Windows 开机自启与崩溃恢复

### 8.1 开机自启【硬约束·taskbook§4.1、§12.1】

【设计推断】用 Electron `app.setLoginItemSettings({ openAtLogin, path: app.getPath('exe') })`，开关持久化在 `system_settings.autostart`；不直接写注册表，避免版本/卸载残留问题。首次启动不默认开启，由用户在设置页启用（个人自用更安全）。

### 8.2 启动恢复顺序【设计推断】

1. 打开 SQLite，设置 `journal_mode=WAL`、`foreign_keys=ON`、`synchronous=FULL`、`busy_timeout=5000`。
2. 执行 `schema_migrations`（失败则拒绝启动并提示备份，见 database.md）。
3. 加载 `system_settings`（阈值、时间窗、监控天数、Webhook、autostart）。
4. 任务恢复：`monitoring_tasks.status IN ('running','queued')` 且带租约 → 重置为 `queued`、`locked_at=NULL`；已 `succeeded` 的任务不动（**不重复创建已完成采集任务**）。若窗口因日期/`monitor_days` 变化而失效，取消该陈旧任务并按新窗口重新计算 `task_key`（唯一键去重）。
5. 通知恢复：`status='sending'` → `pending`、`scheduled_at=now`；保留原幂等键，下游按幂等标识去重；`sent` 一律不动（**不重复发送成功通知**）。
6. 账号恢复：`active` 账号若浏览器进程已消失，不自动改状态，下次任务由 Browser Manager 重新打开持久上下文；`paused_error` 不自动恢复，必须用户手动确认。
7. 初始化标记：以 `accounts.init_scan_done` 与 `init_scan` 任务状态判断是否已完成，避免崩溃后重发初始化汇总。
8. 启动调度 tick 与通知出队循环。

### 8.3 优雅退出与异常退出

- 收到 `before-quit` / `window-all-closed`：停止 tick、拒绝新任务、等待当前任务完成或超时、关闭 Playwright 上下文、`PRAGMA wal_checkpoint(TRUNCATE)`、关闭 DB、落日志【设计推断】。
- 异常退出（进程被杀/蓝屏）：依赖 WAL + 事务 + 任务/通知租约重置保证下次恢复；无需人工修复数据库【硬约束·taskbook§12.7–§12.8】。

---

## 9. 风险清单与验证计划

| 风险 | 级别 | 验证方式 | 缓解 |
| --- | --- | --- | --- |
| `better-sqlite3` 原生模块兼容性 | 低（已验证） | `node scripts/verify-runtime.mjs`：Node v24.22.3 + better-sqlite3 13.2.0 内存库建表/读写通过 | 锁定已验证 Node v24.22.3；不用 RC 的 `node:sqlite` |
| Playwright 有头 + 独立 profile 登录态持久化【已验证事实：未验证】 | 高 | 真实账号人工登录 + 重启复用测试 | 失败则暂停并报告限制，不绕过 |
| 列表懒加载未稳定导致漏采 | 中 | 用空窗口/12 条样本做发现测试 | 等稳定 + noteId 去重 + 上限轮次，标 `lazyLoadCompleted` |
| 数据实时变化导致阈值抖动 | 中 | 对比同一笔记连续快照 | 固定权威来源；快照追加不回改 |
| Webhook 密钥泄露到日志 | 高 | 日志扫描测试 | URL/签名只从设置读取，禁止写入 `operation_logs`/`response_snippet` |
| 崩溃后通知重复 | 高 | 强制杀进程 + 重启测试 | 幂等键唯一约束 + `sending→pending` + 下游幂等标识 |
| 浏览器崩溃无限重启 | 中 | 强制结束浏览器进程 | 0 次自动重启，记录原因并暂停账号 |
| 页面结构变化导致误判 | 中 | 选择器失效注入测试 | 关键字段全缺失 → 风控类暂停，不写脏数据 |

**验收映射**：以上设计直接覆盖 taskbook §20 的「恢复」「异常隔离」「人工验证」「通知一次」「历史保留」等条款；具体单元测试/集成测试清单留待第三阶段实施计划。

---

## 10. ADR 建议（不新建文件，仅建议在评审后落盘）

- 已有 `ADR-001` 为技术栈提议；建议评审通过并补记「运行时验证结果」后把状态改为「已接受」。
- 建议新增（由主 Agent 决定是否落盘）：
  - ADR-002：采集侧与业务侧以 DTO 解耦、权威来源固定为笔记列表页。
  - ADR-003：软删除账号 + 历史永久保留 + 迁移前备份。
  - ADR-004：通知幂等键与 `sending→pending` 崩溃恢复策略。
- 本子 Agent 按授权范围**仅写入** `docs/architecture/` 下四个文件，未改动其它文件。
