# 测试报告（阶段性，2026-11-26）

## 运行方式

```powershell
npm test
```

等价于 `npm run build && node --test "dist/tests/**/*.test.js"`。

## 结果摘要

| 指标 | 数值 |
| --- | --- |
| 测试总数 | 76 |
| 通过 | 76 |
| 失败 | 0 |
| 命令输出摘要 | `ℹ tests 76 / ℹ pass 76 / ℹ fail 0`（2026-11-30，含登录态检测 7 项、IPC 契约 2 项、操作日志 2 项） |

## 覆盖清单

### 业务规则（PASS）

- `tests/threshold.test.ts`：任务书 §7.2 六行真值表；严格 `>`；OR；`both`；null 不当 0；阈值快照；已通知不重复；修改阈值重判；过期/不可访问/采集异常不通知。
- `tests/window.test.ts`：任务书 2026-11-25 / 10 天 → 11-16..11-25；N=1；跨月跨年；非法天数；页面时间本地时区；边界与未知时间。
- `tests/init-summary.test.ts`：初始化模式只记达标事件不逐篇通知；多账号合并为一条汇总；幂等不重复；新增账号与历史汇总不混淆。
- `tests/collector.test.ts`：字段标准化、统计顺序、缺失保留 null、无 noteId 拒绝、风控信号不可重试、正常页面无误报。

### 存储与恢复（PASS）

- `tests/storage.test.ts`：迁移幂等与默认设置；快照追加不回改；达标事件唯一；通知键幂等；启动恢复 `sending→pending` / `running→queued`；仪表盘；笔记详情完整性、删除账号保留历史、备注写入、统计口径（排行/每日达标/趋势）、账号日志过滤、通知列表过滤与非法参数校验。
- `tests/notification-service.test.ts`：禁用不发送；成功后不重发；失败退避与耗尽；手动重发；崩溃恢复保留幂等键；异常每日提醒同日去重、恢复清代次后跨次重提醒、入队失败不影响采集。
- `tests/scheduler.test.ts`：09:00–21:00 时间窗；`task_key` 去重；真实浏览器执行任务并落快照/达标事件；全局最小间隔；全部达标账号降低频率、临窗口末端笔记优先任务、`security_check` 不自动重试且每日最多一次异常提醒。
- 关键修复：`claimNextTask` 现写回 `attempts`（此前恒为 0 导致 `maxAttempts` 失效）；账号恢复（`setAccountStatus(active)`）递增异常提醒代次，使同日再次异常可重新提醒。

### 登录状态检测（PASS，2026-11-30 新增）

- `tests/login-status.test.ts`：**有头 Chromium** 打开本地模拟页，验证 `.note-card` / 创作中心标识 → `logged_in`，扫码登录文案 / passport 跳转 → `expired`，不可访问 / 空白页超时 → `error`；并验证 `setAccountLoginStatus` 持久化后可回读。
- `tests/ui.test.ts`：新增「检查登录」按钮的 IPC 调用断言与结果文案断言；账号表登录状态列显示中文标签。
- `tests/ipc-contract.test.ts`：守住 `db:backup` / `db:restore` 返回 `{ok, path, error}` 与 UI 契约一致，并守住 `accounts:checkLogin` 落库路径（2026-11-30 真实环境发现备份误报失败的回归测试）。
- `tests/operation-log.test.ts`（2026-11-30 新增）：验证 `logOperation` 写入与按账号过滤、状态变更去重，以及采集流水线写入 `NOTE_SNAPSHOT` / `NOTE_REACHED` / `NOTIFICATION_QUEUED` / `BATCH_PROCESSED`。
- **真实登录实测（修复版打包产物）**：用户在其桌面会话（session 1）人工扫码登录独立 profile；CDP 点击「检查登录」后，UI 从「未知（未检测）」变为「已登录」，结果文案「账号 1 登录状态：已登录。」，数据库 `accounts.login_status = 'logged_in'`。详见 `docs/knowledge/troubleshooting.md`。

### 自动更新（PASS）

- `tests/version.test.ts`：版本递增、补零、`v` 前缀、预发布后缀、异常输入。
- `tests/updater.test.ts`：下载 URL 白名单（仅本项目 Releases）、GitHub CDN 重定向域名、解析新版本、同版本/更旧不提示、非法标签/无可信安装包降级、API 失败降级、静默安装脚本（延迟、`/S`、重启、单引号转义）。
- `tests/ui.test.ts`：更新横幅出现、进度百分比、点击安装触发 IPC、稍后隐藏、手动检查重新显示。
- **CDP 实测（开发版 + 重新打包版）**：`up-to-date` 路径启动显示「已是最新版本」、手动 `checkUpdate()` 返回 `up-to-date`；临时降版本后 `available` 路径横幅显示「发现新版本 v0.1.1（当前 v0.1.0），安装包 286.3 MB」、安装按钮可用、无 pageerror。

### 真实浏览器 / HTTP / UI（PASS）

- `tests/webhook.test.ts`：企微结构；飞书/钉钉 HMAC 可复算；本地 HTTP 真实 POST（200/500）；超时脱敏；HTTP 200 + 业务码 93000 记为失败且不可重试、错误文本不含响应正文。
- `tests/browser-collector.test.ts`：**有头 Chromium** 打开模拟笔记管理页，验证字段、去重、懒加载稳定判定；验证码页面识别为不可重试。
- `tests/integration.test.ts`：**端到端**真实浏览器采集 → 快照 → OR 阈值 → 本地 Webhook → 第二轮不重复通知。
- `tests/ui.test.ts`：**真实浏览器**加载管理界面，用 `Object.defineProperty(w, 'api', {configurable:false, writable:false})` 忠实模拟 Electron contextBridge 注入 IPC mock，并断言渲染进程无 pageerror；验证仪表盘、达标笔记（筛选/排序/搜索）、笔记详情弹窗（SVG 双曲线、HTML 转义、通知记录）、笔记管理 6 状态筛选、5 面板数据统计、账号备注/检查/日志/删除二次确认、通知失败重发、Webhook 超时/重试配置、日志级别、备份/恢复二次确认、按天数查看、添加账号；并断言 `webhook_secret` 不出现在渲染层。
- **回归修复**：原 UI mock 用普通赋值注入，漏掉了「渲染脚本顶层 `const api` 与 contextBridge 的不可配置 `window.api` 冲突」缺陷（安装包界面完全无法点击）。现 mock 忠实模拟后，该测试能捕获此类问题。详见 `docs/knowledge/troubleshooting.md`。

## 环境证据

- Node v24.22.3 / npm 11.19.1；TypeScript 编译通过。
- `node scripts/verify-runtime.mjs`：better-sqlite3 13.2.0 通过；Playwright 有头持久 profile 重启保留 localStorage 通过。
- Electron 45.5.0 二进制已安装。早期会话中窗口不可见（GPU/会话隔离），GUI 只能用浏览器加载 UI 验证；2026-11-28 改用 CDP 连接 Electron 渲染进程，可在无需可见窗口的情况下验证真实界面交互。
- Chromium 1255 已成功下载；全部浏览器测试改用 Playwright 默认匹配版本，无旧版回退，`verify-runtime` 与 54 项测试均通过。
- `npm run dist` 生成 NSIS 安装包 `release/XHS Note Monitor Setup 0.1.1.exe`（2026-11-28，含点击失效修复）；构建后原生模块重建未影响 Node 测试。
- GitHub Release v0.1.1 已发布（2026-11-28，CI run `46128210029` 成功，7m3s）：https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.1.1 ，资产 `XHS.Note.Monitor.Setup.0.1.1.exe`（300,192,761 字节）。CI 中 `npm test` 54/54 通过。
- GitHub Release v0.2.0 已发布（2026-11-28，CI run `46151965190` 成功，5m7s）：https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.2.0 ，资产 `XHS.Note.Monitor.Setup.0.2.0.exe`（302,258,662 字节）。CI 中 `npm test` 65/65 通过；匿名 API `releases/latest` 返回 `v0.2.0`。
- GitHub Release v0.2.1 已发布（2026-11-30，CI run `46435795879` 成功，3m58s）：https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.2.1 ，资产 `XHS.Note.Monitor.Setup.0.2.1.exe`。CI 中 `npm test` 76/76 通过；匿名 API `releases/latest` 返回 `v0.2.1`。含登录态检测、备份/恢复契约修复与操作日志补齐。
- **CDP 实测（2026-11-28，开发版 + 重新打包版均 PASS）**：`window.api` 描述符 `configurable:false`（确为 contextBridge 环境）；点击导航按钮后 `section.active` 从 `dashboard` 切到 `accounts`；设置页经真实 IPC 读回阈值 `80`；笔记表格存在；无 pageerror。命令输出摘要：`INITIAL: {"statsFilled":true,"active":"dashboard","apiDescriptor":false}` / `NAV CLICK -> active section: accounts PASS` / `SETTINGS LOADED threshold_views: "80" PASS` / `RESULT: PASS`。
- **会话隔离（2026-11-30 实测）**：自动化 shell 运行在 session 0（services），用户桌面为 session 1（console/jerry）。从 session 0 启动的 Electron/Chromium 窗口在用户桌面完全不可见；需由用户在 session 1 运行 `run-debug-app.bat`（用 `--remote-debugging-port=9222` 启动修复版），再由 CDP 连接验证。登录账号的真实浏览器同样必须在 session 1 启动才能被用户扫码。

## 真实环境完整测试（2026-11-30，桌面会话 + 修复版打包产物）

用户在 session 1 运行 `run-debug-app.bat` 启动修复版并人工扫码登录；CDP 连接真实 IPC 逐项走查，非 mock。

| 检查项 | 结果 | 证据摘要 |
| --- | --- | --- |
| 登录状态修复 | PASS | UI 由「未知（未检测）」→「已登录」，DB `login_status=logged_in` |
| 恢复账号 + 真实采集 | PASS | `manual_check` 任务 succeeded，`notes_seen=12`；默认 10 天窗口无笔记故落库 0（与历史真实账号验证一致） |
| 设置监控天数为 365 后再次采集 | PASS | 11 篇笔记 / 11 快照 / 9 达标事件 / 10 通知落库 |
| 仪表盘 | PASS | 8 项指标渲染：账号总数 1、正常 1、异常 0、监控笔记 11、今日达标 9、累计达标 9、今日通知 10 |
| 达标笔记列表 / 搜索 / 详情 | PASS | 9 行；搜索过滤生效；详情含浏览量/点赞数 SVG 曲线 |
| 笔记管理 + 状态筛选 | PASS | 11 行；状态筛选可用 |
| 数据统计五面板 | PASS | 账号排行 / 浏览 / 点赞 / 每日达标 / 趋势均有真实数据 |
| 按天数查看（365） | PASS | `2025-12-01 至 2026-11-30，共 11 篇` |
| 通知列表 | PASS | 10 条（9 threshold + 1 account_error） |
| 数据库备份 / 恢复 | PASS（修复后） | 修复前 UI 误报「备份失败」但文件已生成；修复后显示「备份成功：<路径>」，恢复显示「数据库恢复成功」，恢复后数据与登录态保留 |
| 渲染进程 pageerror | PASS | 全程 0 条 |
| 操作日志页面 | PASS（补齐后） | 补齐前 `operation_logs` 表 0 行（只有读取、无写入路径）；补齐后真实环境日志页显示 `MANUAL_CHECK_QUEUED` / `MONITOR_STATUS_CHANGED` / `TASK_CLAIMED` / `BATCH_PROCESSED` / `TASK_SUCCEEDED`，账号「日志」弹窗同步可见。 |

- 测试结束后已把 `monitor_days` 恢复为默认 10。
- 期间发现并修复了备份/恢复 IPC 返回契约缺陷，见 `docs/knowledge/troubleshooting.md`。

## 尚未覆盖 / BLOCKED

- 真实小红书账号登录态与采集：需用户在独立 profile 人工登录；未绕过任何安全验证。
- 真实 Webhook 平台发送（PASS）：用户通过单输入框安全卡片提供完整企业微信机器人链接（URL 含 key，仅入进程环境变量，未写入代码/日志/项目，未复用记忆）。第一次链接返回业务码 `93000`（无效 key）未送达，据此发现并修复「仅看 HTTP 状态误判成功」的缺陷；用户提供有效链接后复测：HTTP 200、`errcode=0`、`status=sent`、一次发送成功。应用自身通知服务路径（`service.ts drain`）实测通过。
- Windows 开机自启：代码已实现（任务 14），待用户在桌面会话实测。
- GUI 桌面可见性：用户已确认安装包启动后窗口可见；2026-11-28 修复点击失效后，开发版与打包版的全部交互均经 CDP 实测通过。仍在用户桌面会话中重装新版安装包做最终确认。
- 商品笔记过滤：DEC-001 用户确认第一版延后，非测试遗漏。
- 安装包未做代码签名，Windows 可能提示未知发布者；需用户手动确认。
