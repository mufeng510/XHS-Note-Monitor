# 数据库设计 — XHS Note Monitor

- 日期：2026-11-25
- 状态：设计稿
- 技术前提：【已确认决策·ADR-001】SQLite，优先 `better-sqlite3`（运行时兼容性待验证）
- 输入：`taskbook.md` §6/§7/§8/§9/§10/§12/§15、`docs/knowledge/decisions.md` DEC-001、`docs/research/feasibility-report.md`

## 0. 标注约定

【硬约束·taskbook§N】/【已确认决策】/【已验证事实】/【设计推断】含义同 `overview.md`。

## 1. 通用约定

- 【设计推断】时间字段统一 `TEXT`，存 ISO 8601 **带本地时区偏移**，如 `2026-11-25T09:15:30+08:00`。按本地自然日聚合用 `date(列)`；与当前时间比较用应用层生成的同一格式字符串，避免 UTC 混淆。
- 【设计推断】布尔用 `INTEGER` + `CHECK IN (0,1)`；枚举用 `TEXT` + `CHECK`；未知值一律 `NULL`，**禁止填推测值**【硬约束·taskbook§6.3】。
- 【设计推断】连接初始化固定执行：
  ```sql
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  PRAGMA synchronous=FULL;
  PRAGMA busy_timeout=5000;
  ```
  WAL 保障崩溃恢复，FULL 保障达标/通知事务可靠【硬约束·taskbook§12.8】。
- 【设计推断】所有写事务由 History Repository 统一封装；业务层不直接拼 SQL。
- 【设计推断】`ON DELETE RESTRICT` 用于保留历史；账号删除采用软删除（`deleted_at`），只有用户显式选择「同时删除历史」时才走专门清理流程【硬约束·taskbook§5】。

## 2. ER 概览

```mermaid
erDiagram
  accounts ||--o{ notes : "has"
  notes ||--o{ note_snapshots : "has"
  notes ||--o| threshold_events : "first reach"
  notifications ||--o| threshold_events : "carried by"
  notes ||--o| notifications : "threshold notice"
  notification_attempts }o--|| notifications : "attempts"
  accounts ||--o{ monitoring_tasks : "runs"
  monitoring_tasks ||--o{ note_snapshots : "produced"
  accounts ||--o{ operation_logs : "scoped"

  accounts {
    integer id PK
    text user_data_dir UK
    text monitor_status
  }
  notes {
    integer id PK
    integer account_id FK
    text platform_note_id
    text note_type "nullable DEC-001"
    integer is_product_note "nullable DEC-001"
    text current_status
  }
  note_snapshots {
    integer id PK
    integer note_id FK
    integer task_id FK
    text collected_at
  }
  threshold_events {
    integer id PK
    integer note_id FK
    text first_reached_at
  }
  notifications {
    integer id PK
    text notification_key UK
    text status
  }
  monitoring_tasks {
    integer id PK
    text task_key UK
    text status
  }
```

> 说明：`threshold_events.notification_id` 与 `notes.latest_snapshot_id` 是可空反向引用，在事务末尾回填，避免插入顺序死锁；SQLite 允许循环外键定义。

---

## 3. 表结构

### 3.0 `schema_migrations`（必要补充表）

【设计推断】与 `PRAGMA user_version` 双轨：user_version 做快速版本判断，本表做审计。

```sql
CREATE TABLE schema_migrations (
  version     INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  applied_at  TEXT NOT NULL,
  checksum    TEXT
);
```

### 3.1 `accounts`

【硬约束·taskbook§5】字段全部覆盖。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 内部账号 ID |
| nickname | TEXT | NOT NULL DEFAULT '' | 昵称，登录后可回填 |
| avatar_url | TEXT | NULL | 头像，取不到则 NULL |
| user_data_dir | TEXT | NOT NULL UNIQUE | 每账号独占浏览器目录【硬约束§4.2】 |
| login_status | TEXT | NOT NULL, CHECK('unknown','logged_in','expired','error') | 登录状态 |
| monitor_status | TEXT | NOT NULL DEFAULT 'new', CHECK('new','active','paused','paused_error') | 当前监控状态 |
| remark | TEXT | NULL | 备注 |
| last_success_at | TEXT | NULL | 最近一次成功监控时间 |
| last_error_at | TEXT | NULL | 最近异常时间 |
| last_error_type | TEXT | NULL | 异常分类（见 overview §7） |
| last_error_message | TEXT | NULL | 异常摘要，不含密钥 |
| monitored_note_count | INTEGER | NOT NULL DEFAULT 0 | 累计监控笔记数量 |
| init_scan_done | INTEGER | NOT NULL DEFAULT 0, CHECK(0,1) | 首次初始化是否完成【设计推断】 |
| created_at / updated_at | TEXT | NOT NULL | 时间戳 |
| deleted_at | TEXT | NULL | 软删除【设计推断】 |

索引：`idx_accounts_monitor_status(monitor_status)`、`idx_accounts_deleted(deleted_at)`；唯一：`user_data_dir`。

### 3.2 `notes`

【硬约束·taskbook§6.3、§11.4】+【已确认决策·DEC-001】。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 本地主键 `note_pk` |
| account_id | INTEGER | NOT NULL FK→accounts(id) ON DELETE RESTRICT | 所属账号 |
| platform_note_id | TEXT | NOT NULL | 平台 noteId（来自 `data-impression`） |
| title | TEXT | NULL | 标题 |
| note_url | TEXT | NULL | 点击封面得到的完整 URL，含可能过期的 `xsec_token`【已验证事实】 |
| cover_url | TEXT | NULL | 封面 |
| published_at | TEXT | NULL | 发布时间 |
| **note_type** | **TEXT** | **NULL，无默认值、不写 CHECK 限制取值范围** | **DEC-001：未知为 NULL；未来可填 'normal'/'video'/'product' 等** |
| **is_product_note** | **INTEGER** | **NULL，CHECK(is_product_note IN (0,1))** | **DEC-001：NULL=未知，第一版一律 NULL；禁止关键词推测填 1** |
| current_status | TEXT | NOT NULL DEFAULT 'monitoring', CHECK('monitoring','reached','expired','unavailable','collect_error') | 笔记状态【硬约束§11.4】 |
| unavailable_confirmations | INTEGER | NOT NULL DEFAULT 0 | 连续确认不可访问次数【设计推断】 |
| first_seen_at / last_seen_at / last_collected_at | TEXT | first_seen NOT NULL，其余 NULL | 发现与采集时间 |
| latest_views / latest_likes | INTEGER | NULL | 最新快照的冗余值，供重判与列表排序 |
| latest_snapshot_id | INTEGER | NULL FK→note_snapshots(id) | 反向引用，事务末回填 |
| created_at / updated_at | TEXT | NOT NULL | 时间戳 |

唯一：`UNIQUE(account_id, platform_note_id)`（跨账号同 ID 也允许，按账号隔离）。
索引：`idx_notes_account_status(account_id, current_status)`、`idx_notes_published(published_at)`、`idx_notes_status(current_status)`。

**DEC-001 落实要点**：`note_type` 与 `is_product_note` 可为 NULL 且第一版恒为 NULL；阈值引擎、通知、统计**不读取**这两列；未来接入人工标注/清单导入时只需 UPDATE 这两列并加过滤条件，不动其它模块。

### 3.3 `note_snapshots`

【硬约束·taskbook§9】每次成功采集追加一行，**永不 UPDATE、永不 DELETE**。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 快照 ID |
| note_id | INTEGER | NOT NULL FK→notes(id) ON DELETE RESTRICT | 归属笔记 |
| task_id | INTEGER | NULL FK→monitoring_tasks(id) ON DELETE SET NULL | 来源任务，写幂等主依据 |
| collected_at | TEXT | NOT NULL | 采集时间（每篇笔记独立捕获时间） |
| views / likes | INTEGER | NULL | 阈值输入；缺失写 NULL，不填 0 |
| comments / collects / shares | INTEGER | NULL | 实测可得的可选字段【已验证事实】 |
| source | TEXT | NOT NULL DEFAULT 'note-manager-list' | 权威来源固定【已验证事实】 |
| collect_status | TEXT | NOT NULL DEFAULT 'ok', CHECK('ok','partial','error') | 采集状态 |
| extra_json | TEXT | NULL | 未来字段扩展位，不存密钥 |

唯一：`UNIQUE(note_id, task_id)`（task_id 为 NULL 时 SQLite 允许多条，业务层另行去重）。
索引：`idx_snapshots_note_time(note_id, collected_at)`、`idx_snapshots_task(task_id)`、`idx_snapshots_collected(collected_at)`。

> 数据时效说明【已验证事实】：列表 74→75、详情 75。快照按采集当时值追加，后续变化**不回改**历史快照；阈值判断只取最新一条。

### 3.4 `threshold_events`

【硬约束·taskbook§7.2/§7.3/§9】每篇笔记**唯一一条**首次达标记录，是通知去重的数据结构基础。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 事件 ID |
| note_id | INTEGER | NOT NULL UNIQUE FK→notes(id) ON DELETE RESTRICT | 一篇笔记一条，唯一约束强制去重 |
| first_reached_at | TEXT | NOT NULL | 首次达标时间 |
| views_at_reach / likes_at_reach | INTEGER | NULL | 当时浏览/点赞值 |
| reach_reason | TEXT | NOT NULL, CHECK('views','likes','both') | 达标原因（OR） |
| threshold_views / threshold_likes | INTEGER | NOT NULL | 当时使用的阈值快照 |
| snapshot_id | INTEGER | NULL FK→note_snapshots(id) | 触发的那条快照 |
| notification_id | INTEGER | NULL FK→notifications(id) | 承载该事件的通知（初始化汇总共用一条） |
| created_at | TEXT | NOT NULL | 时间戳 |

索引：`idx_events_reached(first_reached_at)`、`idx_events_notification(notification_id)`。

### 3.5 `notifications`

【硬约束·taskbook§10】持久化通知任务队列 + 发送记录。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 通知 ID |
| **notification_key** | **TEXT** | **NOT NULL UNIQUE** | **幂等键**：`threshold:{note_pk}` / `init:{run_id}` / `error:{account_id}:{date}:{class}` / `test:{uuid}` |
| type | TEXT | NOT NULL, CHECK('threshold','init_summary','account_error','test') | 通知类型 |
| format | TEXT | NOT NULL, CHECK('generic_json','wecom','feishu','dingtalk') | 入队时锁定的消息格式 |
| payload_json | TEXT | NOT NULL | 渲染后的消息体（通知内容永久保存） |
| idempotency_value | TEXT | NULL | 请求头/体中的幂等标识值（由 key 派生） |
| account_ids_json | TEXT | NOT NULL DEFAULT '[]' | 关联账号（初始化汇总可多个）【设计推断：用 JSON 数组避免中间表】 |
| note_ids_json | TEXT | NOT NULL DEFAULT '[]' | 关联笔记，供回写 `threshold_events.notification_id` |
| status | TEXT | NOT NULL DEFAULT 'pending', CHECK('pending','sending','sent','failed','cancelled') | 队列状态 |
| scheduled_at | TEXT | NOT NULL | 到期时间（退避用） |
| attempt_count / max_attempts | INTEGER | NOT NULL DEFAULT 0 / 3 | 有限重试 |
| created_at / sent_at / last_attempt_at / last_error_at | TEXT | created_at NOT NULL，余 NULL | 时间戳 |
| last_error / http_status / response_snippet | TEXT/INTEGER/TEXT | NULL | 失败原因；**截断且不写密钥/URL** |

索引：`idx_notify_due(status, scheduled_at)`、`idx_notify_account(account_ids_json)`（辅助）、`idx_notify_type(type)`；唯一：`notification_key`。

**幂等机制（关键）**：`notification_key UNIQUE` 保证「同一笔记只通知一次」在数据库层强制成立。阈值修改重判时若 `threshold_events` 已存在则跳过，根本不会尝试插入第二条通知。初始化汇总用单一 `init:{run_id}` 键，所有达标笔记共享一条消息。

**密钥处理**【设计推断】：Webhook URL 只存于 `system_settings`，发送时读取；**不复制进本表**，不进日志，以满足【硬约束·taskbook§10】的安全预期。

### 3.6 `notification_attempts`（必要补充表）

【设计推断】逐次发送审计，支撑「查看发送失败原因」与人工重发追溯；不存密钥。

```sql
CREATE TABLE notification_attempts (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  notification_id  INTEGER NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  attempt_no       INTEGER NOT NULL,
  attempted_at     TEXT NOT NULL,
  ok               INTEGER NOT NULL CHECK (ok IN (0,1)),
  http_status      INTEGER,
  error            TEXT,
  response_snippet TEXT,
  UNIQUE(notification_id, attempt_no)
);
```

### 3.7 `monitoring_tasks`

【硬约束·taskbook§6.4、§12】持久化任务队列 + 历史 + 去重 + 恢复。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 任务 ID |
| **task_key** | **TEXT** | **NOT NULL UNIQUE** | 去重键：`init:{account_id}:{date}` / `normal:{account_id}:{slot}` / `manual:{account_id}:{ts}` |
| account_id | INTEGER | NOT NULL FK→accounts(id) ON DELETE RESTRICT | 绑定账号，异常隔离单位 |
| kind | TEXT | NOT NULL, CHECK('init_scan','normal','manual_check') | 任务类型 |
| status | TEXT | NOT NULL DEFAULT 'queued', CHECK('queued','running','succeeded','failed','cancelled','paused') | 状态机见 scheduler.md |
| priority | INTEGER | NOT NULL DEFAULT 0 | manual 优先 |
| scheduled_at | TEXT | NOT NULL | 计划执行时间 |
| locked_at | TEXT | NULL | 租约时间，崩溃恢复依据 |
| started_at / finished_at | TEXT | NULL | 实际时间 |
| attempts / max_attempts | INTEGER | NOT NULL DEFAULT 0 / 3 | 有限重试 |
| last_error / last_error_type | TEXT | NULL | 失败信息 |
| window_start / window_end | TEXT | NULL | 该任务计算时的自然日窗口快照 |
| notes_seen / snapshots_written | INTEGER | NULL | 执行结果统计 |
| created_at | TEXT | NOT NULL | 创建时间 |

索引：`idx_tasks_due(status, scheduled_at)`、`idx_tasks_account(account_id)`、`idx_tasks_kind(kind)`；唯一：`task_key`。

> 去重说明：重启后按同一 `task_key` 复用/重置任务，不新建重复任务；`succeeded` 任务保持原样【硬约束·taskbook§12.5】。窗口变化导致旧任务失效时取消旧任务并按新窗口生成新键。

### 3.8 `system_settings`

【硬约束·taskbook§13.7】键值表。

```sql
CREATE TABLE system_settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,
  value_type  TEXT NOT NULL CHECK (value_type IN ('string','number','boolean','json')),
  updated_at  TEXT NOT NULL
);
```

【设计推断】初始种子（`value_type` / 默认值）：

| key | type | 默认 | 来源 |
| --- | --- | --- | --- |
| threshold_views | number | 80 | 【硬约束§7.1】 |
| threshold_likes | number | 5 | 【硬约束§7.1】 |
| monitor_days | number | 10 | 【硬约束§6.2】 |
| monitor_start_time | string | '09:00' | 【硬约束§6.4】 |
| monitor_end_time | string | '21:00' | 【硬约束§6.4】 |
| webhook_url | string | '' | 【硬约束§10】敏感，禁止日志输出 |
| webhook_secret | string | '' | 【设计推断】飞书/钉钉加签密钥，禁止日志输出 |
| webhook_format | string | 'generic_json' | 【硬约束§10】 |
| webhook_enabled | boolean | 0 | 【硬约束§10】 |
| webhook_timeout_ms | number | 10000 | 【设计推断】 |
| webhook_max_attempts | number | 3 | 【设计推断】 |
| autostart | boolean | 0 | 【硬约束§12，默认关闭更安全】 |
| collection_interval_minutes | number | 45 | 【设计推断，见 scheduler.md】 |
| daily_cap_per_account | number | 16 | 【设计推断，见 scheduler.md §3.3】 |
| min_gap_minutes | number | 2 | 【设计推断，见 scheduler.md §3.2】 |
| navigation_timeout_ms | number | 30000 | 【设计推断，见 scheduler.md §3.3】 |
| normal_max_attempts | number | 3 | 【设计推断，见 scheduler.md §3.6】 |
| normal_backoff_ms | json | [120000,600000] | 【设计推断，见 scheduler.md §3.6】 |
| collection_timeout_ms | number | 180000 | 【设计推断】 |
| log_level | string | 'info' | 【设计推断】 |
| last_init_run_id | string | '' | 【设计推断，初始化汇总幂等】 |

### 3.9 `operation_logs`

【硬约束·taskbook§3、§9、§19.8】所有关键操作留痕。

| 字段 | 类型 | 约束 | 说明 |
| --- | --- | --- | --- |
| id | INTEGER | PK AUTOINCREMENT | 日志 ID |
| ts | TEXT | NOT NULL | 时间 |
| level | TEXT | NOT NULL, CHECK('debug','info','warn','error') | 级别 |
| module | TEXT | NOT NULL | 12 模块之一 |
| account_id / note_id / task_id | INTEGER | NULL FK（ON DELETE SET NULL） | 关联对象 |
| event | TEXT | NOT NULL | 事件码，如 `TASK_START` / `RISK_CAPTCHA` / `WEBHOOK_FAILED` |
| message | TEXT | NOT NULL | 说明，已脱敏 |
| detail_json | TEXT | NULL | 结构化细节，已脱敏 |

索引：`idx_logs_ts(ts)`、`idx_logs_account_ts(account_id, ts)`、`idx_logs_level(level)`。

---

## 4. 版本迁移机制【设计推断】

1. 启动时连接 DB → 执行 PRAGMA → 确保 `schema_migrations` 表存在。
2. 读取 `PRAGMA user_version` 与 `schema_migrations` 最大版本；迁移文件命名为 `migrations/0001_init.sql`、`0002_xxx.sql`……随源码交付（本设计文档不创建迁移文件）。
3. 逐个应用 `version > 当前版本` 的文件：每个文件一个 `BEGIN IMMEDIATE … COMMIT`；成功后写 `schema_migrations` 并 `PRAGMA user_version=N`。
4. **迁移前备份**：把 DB 文件复制到 `backups/pre-migration-v{N}-{timestamp}.db`【硬约束·taskbook§9 备份恢复】。失败则整体回滚、拒绝启动、提示用户恢复备份，**不半途带病运行**。
5. 迁移幂等：靠版本号跳过已应用项；`checksum` 仅用于检测文件被篡改，不强制比对。
6. DEC-001 后续扩展示例：`0002_product_note_index.sql` 仅为 `notes(note_type, is_product_note)` 加索引或更新说明，**不改阈值/通知/统计代码**。
7. 备份/恢复 UI：复制 DB 文件到用户指定路径 / 从备份文件覆盖（覆盖前先备份当前库）。

---

## 5. 关键查询示例【设计推断】

```sql
-- 1) 首页仪表盘计数（taskbook §13.1）
SELECT
  (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL) AS total_accounts,
  (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL AND monitor_status='active') AS active_accounts,
  (SELECT COUNT(*) FROM accounts WHERE deleted_at IS NULL AND monitor_status='paused_error') AS error_accounts,
  (SELECT COUNT(*) FROM notes WHERE current_status IN ('monitoring','reached')) AS monitoring_notes,
  (SELECT COUNT(*) FROM threshold_events WHERE date(first_reached_at)=date('now','localtime')) AS today_reached,
  (SELECT COUNT(*) FROM threshold_events) AS total_reached,
  (SELECT COUNT(*) FROM notifications WHERE type<>'test' AND date(created_at)=date('now','localtime')) AS today_notices,
  (SELECT MAX(collected_at) FROM note_snapshots) AS last_collect_at;

-- 2) 取下一个到期任务（串行队列）
SELECT * FROM monitoring_tasks
WHERE status='queued' AND scheduled_at <= @now
ORDER BY priority DESC, scheduled_at, id LIMIT 1;

-- 3) 取下一个待发通知（通知循环）
SELECT * FROM notifications
WHERE status='pending' AND scheduled_at <= @now
ORDER BY scheduled_at, id LIMIT 1;

-- 4) 某账号窗口内需监控的笔记（权威筛选）
SELECT n.* FROM notes n
WHERE n.account_id=@accountId
  AND n.published_at >= @windowStart AND n.published_at <= @windowEnd
  AND n.current_status NOT IN ('expired','unavailable');

-- 5) 阈值修改后：尚未通知且新满足条件的笔记（严格 >，OR）
SELECT n.id, n.latest_views, n.latest_likes FROM notes n
LEFT JOIN threshold_events te ON te.note_id=n.id
WHERE te.id IS NULL
  AND n.current_status IN ('monitoring','reached')
  AND (n.latest_views > @viewsThreshold OR n.latest_likes > @likesThreshold);

-- 6) 笔记详情趋势（只读快照，历史不回改）
SELECT collected_at, views, likes, source, collect_status
FROM note_snapshots WHERE note_id=@notePk ORDER BY collected_at;

-- 7) 各账号达标排行（DEC-001 后为全量笔记统计）
SELECT a.nickname, COUNT(*) AS reached FROM threshold_events te
JOIN notes n ON n.id=te.note_id JOIN accounts a ON a.id=n.account_id
GROUP BY a.id ORDER BY reached DESC;

-- 8) 初始化汇总需回写的达标笔记
SELECT te.id, te.note_id, a.nickname FROM threshold_events te
JOIN notes n ON n.id=te.note_id JOIN accounts a ON a.id=n.account_id
WHERE te.notification_id IS NULL AND n.account_id IN (@ids);

-- 9) 崩溃恢复（任务与通知）
UPDATE monitoring_tasks SET status='queued', locked_at=NULL
WHERE status='running';
UPDATE notifications SET status='pending', scheduled_at=@now
WHERE status='sending';
```

---

## 6. 风险清单与验证计划

| 风险 | 级别 | 验证 | 缓解 |
| --- | --- | --- | --- |
| 原生模块兼容性【已验证事实：未验证】 | 高 | 最小 Node 脚本打开 WAL 库并读写 | 锁定 LTS，不用 `node:sqlite` RC |
| 外键循环 + 回填顺序导致约束失败 | 中 | 用事务插入全套关联对象测试 | 可空反向引用 + 事务末回填 |
| 时区偏移字符串聚合错误 | 中 | 跨时区/跨日边界用例 | 统一本地偏移格式 + `date()` 测试 |
| 通知幂等键冲突/重复 | 高 | 同一 note 连续多次达标 + 崩溃重启 | UNIQUE 约束 + `threshold_events` 唯一 |
| 迁移失败导致数据不可用 | 高 | 在备份副本上演练 0001/0002 | 迁移前备份 + 单事务 + 失败拒绝启动 |
| 密钥写入日志或通知表 | 高 | 日志与 DB 全表扫描测试 | 集中配置读取 + 脱敏工具 + 截断响应 |
| 磁盘满导致 WAL 写入失败 | 中 | 模拟磁盘满 | 捕获 SQLITE_FULL，暂停任务并告警 |

**验收映射**：taskbook §9（历史永久保存、备份恢复）、§7.3（通知去重）、§12（写入可靠/恢复）、§15（表清单）均由上述结构支撑。
