# 动态调度设计 — XHS Note Monitor

- 日期：2026-11-25
- 状态：设计稿
- 输入：`taskbook.md` §3、§6.4、§7.4、§8、§11、§12、`docs/decisions/ADR-001.md`、数据库设计（database.md）
- 存储载体：`monitoring_tasks` 表（持久化任务队列 + 去重 + 恢复）

## 0. 标注约定

【硬约束·taskbook§N】/【已确认决策】/【已验证事实】/【设计推断】含义同 `overview.md`。**文中所有分钟/次数数值均为【设计推断】可调参数，非任务书规定；唯一硬编码的是时间窗 09:00–21:00。**

---

## 1. 目标与不可协商约束

1. 【硬约束·taskbook§6.4】动态调度，不是固定频率循环刷新。
2. 【硬约束·taskbook§6.4】默认 09:00–21:00；不在窗口内执行常规采集。
3. 【硬约束·taskbook§6.4】不同账号错开；控制频率；避免无意义重复访问。
4. 【硬约束·taskbook§3】禁止并发批量访问、无意义反复刷新。
5. 【硬约束·taskbook§6.4】已达标笔记降频；临近结束日期合理安排。
6. 【硬约束·taskbook§6.4】单次采集超时 + 有限重试。
7. 【硬约束·taskbook§14】手动检查也必须遵守风控限制，不能绕过。
8. 【硬约束·taskbook§12】崩溃后恢复未完成任务、不重复已完成采集。

---

## 2. 时间模型与监控窗口

- 【设计推断】调度器每分钟 tick 一次（node-cron `* * * * *`，或等价 `setTimeout` 循环）；tick 只「计算并写任务表」，不直接采集。
- 【硬约束·taskbook§6.2】自然日按 Windows 本地时区；`monitor_days=N`（默认 10）时窗口为 `[今天-(N-1)日, 今天]`，含首尾。
- 【设计推断】窗口在**任务入队时**计算并写入 `monitoring_tasks.window_start/window_end`；任务执行时若日期已变化，重新校验窗口，过期任务取消而非执行旧窗口。
- 【已验证事实】实测账号笔记发布时间跨度很大，默认窗口可能为空（可行性报告 §6）；空窗口是合法路径：写 0 条快照、任务仍标 `succeeded`，不视为失败。

---

## 3. 动态调度策略

### 3.1 触发与入队【设计推断】

```
每分钟 tick
  → 读 system_settings: monitor_start_time / monitor_end_time / 频率参数
  → 当前本地时间不在 [start, end) → 不生成常规任务（手动任务仍可入队但受风控校验）
  → 对每个 monitor_status='active' 的账号：
       计算该账号下一次应执行时间 nextAt（见 3.2~3.5）
       若 now >= nextAt 且当日未达 dailyCap：
           INSERT OR IGNORE monitoring_tasks(task_key='normal:{accountId}:{slot}', status='queued', scheduled_at=now)
```

`INSERT OR IGNORE` + `task_key UNIQUE` 保证 tick 重入与重启都**不重复创建**已存在任务【硬约束·taskbook§12.5】。

### 3.2 账号错开【硬约束 + 推断】

- 【设计推断】确定性相位偏移：`offsetMin = (account.id * 7) % intervalMin`。用 ID 派生而非随机数，避免重启后相位漂移、便于测试。
- 【设计推断】全局最小采集间隔 `minGapMinutes = 2`：队列 Runner 在两次采集开始之间强制等待，无论任务来自哪个账号，确保同一时刻最多一个浏览器在访问。

### 3.3 基础频率与上限【推断】

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `collection_interval_minutes` | 45 | 账号常规间隔，可配置 15–240 |
| `daily_cap_per_account` | 16 | 每日每账号任务上限，约等于 12h/45min |
| `min_gap_minutes` | 2 | 全局两次采集最小间隔 |
| `task_total_timeout_ms` | 180000 | 单次采集总超时（见 3.6） |
| `navigation_timeout_ms` | 30000 | 单次页面导航超时 |
| `normal_max_attempts` | 3 | 普通错误总尝试次数 |
| `normal_backoff_ms` | [120000, 600000] | 第 2/3 次尝试前退避 |

### 3.4 已达标降频【硬约束·taskbook§6.4 + 推断】

【设计推断】采集粒度是「账号级页面扫描」，无法对单篇笔记独立抓取，因此降频在账号级实现：取窗口内笔记计算 `reachedRatio = reachedCount / (reachedCount + monitoringCount)`：

| reachedRatio | 间隔倍率 |
| --- | --- |
| < 0.5 | ×1 |
| 0.5 – 0.8 | ×2 |
| ≥ 0.8 | ×3 |

已 `expired` / `unavailable` 笔记不计入分母。降频只影响常规任务；手动检查不受倍率影响但仍受 `min_gap` 与风控约束。

### 3.5 临近结束日期安排【硬约束·taskbook§6.4 + 推断】

【设计推断】对 `published_at >= windowEnd - 1 天` 且状态仍为 `monitoring` 的笔记（即将过期、数据仍可能增长）：

- 若该账号存在此类笔记，间隔倍率取 `max(0.5, 当前倍率)`，即至少比普通频率高一档（但不低于全局 `min_gap`）。
- 【设计推断】在窗口结束前安排一次 `final_check`（仍是 `normal` 任务，`slot='20:30'`），执行后把这些笔记置为 `expired`，永久保留快照/达标/通知记录【硬约束·taskbook§6.2】。

### 3.6 单次采集超时与有限重试【硬约束·taskbook§6.4、§3、§11】

- 【设计推断】每个任务用 `Promise.race` 包一层总超时 `task_total_timeout_ms`；页面导航单独超时 `navigation_timeout_ms`；超时触发 abort 并归类为 `timeout`（普通类）。
- 【设计推断】普通类（网络/超时/个别字段缺失）：总尝试 ≤ 3，退避 2min → 10min；再失败则任务 `failed`、账号 `paused_error`，提示用户。
- 【硬约束·taskbook§3、§11】风控类（验证码、登录失效、安全验证、访问受限、异常跳转、页面结构明显异常）：**0 次自动重试**，任务 `failed`、账号 `paused_error`、显示浏览器、写日志；不得连续自动重试安全验证。
- 【硬约束·taskbook§4.2.10】浏览器进程崩溃：0 次自动重启，记录原因并暂停账号，由用户手动恢复。
- 【设计推断】重试任务复用同一 `task_key`（状态由 `running` → `queued`，`attempts+1`），`scheduled_at` 设为退避后的时间；不新建任务，不增加已达标笔记的通知次数。

### 3.7 手动检查【硬约束·taskbook§14 + 推断】

- 入队 `manual_check` 任务，`priority` 高于常规；只检查指定账号或全部账号。
- 仍然串行、仍受 `min_gap`、超时、风控分类约束；用户**不能**通过手动检查绕过平台限制。
- 手动检查产生的快照/达标/通知与常规流程完全一致。

---

## 4. 任务状态机

```mermaid
stateDiagram-v2
  [*] --> queued: tick 入队 / 手动入队
  queued --> running: 队列 Runner 获取租约(单任务)
  running --> succeeded: 采集成功(含空窗口)
  running --> queued: 普通错误且 attempts < max（退避后重排）
  running --> failed: 普通错误且 attempts >= max
  running --> failed: 风控类错误（0 重试，账号暂停）
  running --> cancelled: 用户暂停账号 / 窗口失效
  queued --> cancelled: 账号暂停 / 窗口变更导致陈旧任务
  succeeded --> [*]
  failed --> [*]
  cancelled --> [*]
```

### 笔记状态联动【硬约束·taskbook§11.4】

```
monitoring --阈值达标--> reached
monitoring/reached --窗口过期--> expired（历史全留）
monitoring --连续 2 次确认不可访问--> unavailable（历史全留）
monitoring --普通采集异常--> collect_error --下次成功--> monitoring
```

### 账号状态联动【硬约束·taskbook§11】

```
new --首次人工登录+init_scan 完成--> active
active --风控异常/重试耗尽--> paused_error（显示浏览器，等人工）
active --用户暂停--> paused
paused / paused_error --用户确认恢复--> active
```

---

## 5. 队列执行规则【设计推断】

1. 全局单 Runner：一次只取 `status='queued' AND scheduled_at<=now` 的一条任务（按 `priority DESC, scheduled_at, id`）。
2. 取任务时写 `locked_at=now`、`status='running'`（同一事务内），起到租约作用。
3. 执行前二次校验账号是否仍 `active`、窗口是否仍有效；失效则 `cancelled`。
4. 执行采集 → 事务写快照/笔记/任务状态；采集失败按 §3.6 分类处理。
5. 采集成功后调用阈值引擎与通知服务；**通知失败不影响采集任务状态**【硬约束·taskbook§10】。
6. 任务结束后释放租约，Runner 等待下一次 tick/下一任务；`min_gap` 计时从本次开始时间起算。
7.  Writer 与通知出队循环相互独立：通知循环按自己的 `scheduled_at` 拉取，不与采集共用队列【硬约束·taskbook§10 采集与通知解耦】。

---

## 6. 崩溃恢复规则【硬约束·taskbook§12 + 推断】

启动时按 `overview.md` §8.2 的顺序执行；与调度直接相关的规则：

1. **任务**：`status='running'` 的任务视为租约过期 → `status='queued'`、`locked_at=NULL`，`attempts` 保留；若 `attempts>=max` 则直接置 `failed` 并暂停账号。`succeeded` 不动。
2. **不重复采集**：`task_key UNIQUE` + `INSERT OR IGNORE`；已完成的任务不会被重建。若窗口因日期或 `monitor_days` 变更而失效，旧任务 `cancelled`，按新窗口生成新键。
3. **通知**：`status='sending'` → `pending`、`scheduled_at=now`，幂等键不变；`sent` 不动（不重复发成功通知）。
4. **初始化**：以 `accounts.init_scan_done` 和 `init_scan` 任务状态判定；未完成则复用同一 `init:{account_id}:{date}` 任务键重跑；初始化汇总通知在全部完成时于一个事务内创建，避免崩溃后重复汇总【硬约束·taskbook§8】。
5. **账号**：`paused_error` 不自动恢复；`active` 但浏览器已关闭时保持 `active`，下次任务由 Browser Manager 重新打开持久上下文。
6. **优雅退出**：停止 tick → 等当前任务结束或超时 → 关闭浏览器上下文 → SQLite WAL checkpoint → 关闭连接。异常退出依赖 WAL + 事务 + 租约重置恢复。

---

## 7. 阈值修改后的重判调度【硬约束·taskbook§7.4】

1. 设置页保存新阈值后立即触发一次 `rejudge` 流程（不等待下一次 tick）。
2. 对 `notes.current_status IN ('monitoring','reached')` 且无 `threshold_events` 的笔记，用最新快照值按严格 `>` 与 OR 逻辑重判。
3. 新满足条件 → 写 `threshold_events` + `notifications`（唯一幂等键 `threshold:{note_pk}`）；已通知过的跳过；未达标的继续常规监控。
4. 重判**不创建采集任务**、不改变任务队列；它只读取已有快照，不触碰浏览器【设计推断，避免无意义访问】。
5. 因阈值变化产生的通知与普通达标通知格式相同（用 `threshold` 类型），不增加重复通知。

---

## 8. 风险清单与验证计划

| 风险 | 级别 | 验证方式 | 缓解 |
| --- | --- | --- | --- |
| 窗口边界（跨日/时区）算错 | 中 | 固定本地时间与 N=1/10 的单元测试 | 统一本地时区格式；任务内二次校验 |
| tick 重入导致任务重复 | 高 | 连续两次 tick + 重启 | `task_key UNIQUE` + `INSERT OR IGNORE` |
| 降频/错开参数把窗口排满或空档 | 中 | 模拟 4/10 账号跑 12h | `daily_cap` + `min_gap` + 相位公式约束 |
| 超时后浏览器未释放 | 高 | 注入超时任务后检查进程 | abort + `disconnected` 事件 + 账号暂停 |
| 风控错误被误当普通错误重试 | 高 | 注入验证码/登录失效 DOM | 错误分类表强制 `retryable=false` |
| 崩溃后旧窗口任务被恢复执行 | 中 | 修改 `monitor_days` 后杀进程重启 | 恢复前重算窗口，陈旧任务取消 |
| 空窗口被误判为采集失败 | 中 | 用实测账号（窗口 0 篇）验证 | 空窗口记 0 快照、任务仍 `succeeded` |

**验收映射**：taskbook §6.4（动态调度/错开/降频/临近结束/超时重试）、§12（恢复/不重复）、§16（任务恢复单元测试）由本设计覆盖。
