# Agent.md — XHS Note Monitor

> 项目知识入口。每次完成重要功能或调整架构时更新本文件；详细内容放 `docs/`。

## 项目目标

Windows 10/11 本地桌面应用，个人自用。管理 4~10 个小红书账号，按独立浏览器环境人工登录并保存会话；在允许时段内以合规方式读取创作者中心笔记管理页展示的商品笔记数据（浏览量、点赞数等）；按 OR 阈值判断达标并通过全局 Webhook 通知；永久保存历史数据与通知记录；提供本地管理后台。

任务书：`taskbook.md`（需求与验收的唯一基准）。

## 当前开发进度（2026-11-25）

- 阶段：第三阶段核心功能与交付物已完成（后端 + 调度 + Electron UI + 初始化汇总 + NSIS 安装包）；真实平台验证待用户提供条件。
- 已完成：通读任务书；Browse 页面可行性实测；技术栈调研；架构设计（`docs/architecture/`）；运行时验证；阈值引擎、自然日窗口、SQLite 迁移与仓储、Webhook 适配器与队列、采集侧解析与有头浏览器采集、流水线编排。
- 测试：`npm test` → 41/41 通过，含真实有头浏览器、端到端流程与管理界面渲染；报告 `docs/testing/test-report.md`。
- 架构文档：`docs/architecture/overview.md`、`database.md`、`scheduler.md`、`interfaces.md`（已审阅并修正 3 处不一致）。
- 技术调研结论：`docs/knowledge/technical-findings.md`；选型决策：`docs/decisions/ADR-001.md`（已接受）。
- 已实现但受限：Electron 进程可启动但当前会话窗口不可见（GPU/会话隔离），UI 已用真实浏览器加载验证。
- 已完成：Chromium 1255 下载并移除旧版回退；`npm run dist` 生成 `release/XHS Note Monitor Setup 0.1.0.exe`（288 MB，随附 Chromium）。
- 真实账号验证已完成（2026-11-26）：用户人工登录独立 profile，重启复用登录态成功；真实采集 12 篇，发布时间/浏览量/点赞数全部可读；10/60/365 天窗口筛选正确；11 篇落库。`docs/testing/real-account-verification.md`。
- 补齐规划已建立并入队（2026-11-26）：16 项任务，plan `e151f011-6a6e-410c-b00f-a67d5c130d37`，路径 `C:\Users\jerry\.config\openchamber\projects\path_QzovVXNlcnMvamVycnkvRG9jdW1lbnRzL1hIUy1Ob3RlLU1vbml0b3I\plans\1795660595174-xhs-note-monitor-2026-11-26.md`；依赖链 0→1→2→{阶段 B 核心 UI, 阶段 C 可靠性}→阶段 D 交付验证。
- **补齐执行已完成（2026-11-26）**：任务 0–13 全部完成并标记队列，`npm test` → **53/53 通过**，`npm run dist` 重建安装包（288 MB，含本轮改动）。新增笔记详情 SVG 曲线、数据统计、笔记管理、达标列表筛选排序、账号管理/备注/删除确认、通知重发、Webhook 超时/重试配置、备份恢复、日志设置；新增异常每日提醒与达标降频；修复 `claimNextTask` 的 attempts 写回与账号恢复代次递增两个真实 bug。
- 真实 Webhook 实测（2026-11-26）：用户提供企业微信地址，经安全卡片仅入进程环境变量（验证后已 forget）。HTTP 200 但 `errcode=93000`（无效 key），未送达；据此修复 `sendWebhook` 仅看 HTTP 状态的缺陷，现解析平台业务码、业务失败记为 failed、配置错误不重试、错误文本脱敏。`npm test` → 54/54，`npm run dist` 重建安装包（12:00）。
- 真实 Webhook 成功验证（2026-11-26）：用户提供有效企业微信机器人链接（单输入框，URL 含 key），经应用通知服务 drain 实测 HTTP 200 + `errcode=0` + `status=sent`，一次发送成功；密钥未写入任何项目文件或日志。任务 15 已完成。
- CI/CD 已实现并验证（2026-11-26）：`.github/workflows/release.yml` 在 windows-latest 上完成 npm ci→原生重建→Chromium→测试(54)→打包(--publish never)→上传 artifact→action-gh-release。推送 `v0.1.0` 后 run `45755762559` 全流程通过，Release 已发布安装包（286 MB），地址见 README。修复过一次 electron-builder 隐式发布缺 GH_TOKEN 的失败（加 `--publish never`）。
- **安装包点击失效已修复（2026-11-28）**：用户实测 GitHub Release v0.1.0 安装包「能打开但所有控件点不动」。CDP 复现确认：preload 的 `contextBridge` 把 `window.api` 定义为不可配置全局属性，renderer 顶层 `const api = window.api || {}` 抛 `SyntaxError`，整页脚本未执行。改名 `ipcBridge` 修复；UI 测试 mock 改为 `Object.defineProperty` 忠实模拟并加 pageerror 断言。`npm test` 54/54，开发版与重新打包版 CDP 实测导航/设置/表格交互全部 PASS。修复版本 v0.1.1 已发布（2026-11-28，CI run `46128210029` 成功，Release Latest，资产 `XHS.Note.Monitor.Setup.0.1.1.exe`）；v0.1.0 仍为有问题的旧构建，请勿使用。详见 `docs/knowledge/troubleshooting.md`。
- **自动更新已实现（2026-11-28）**：启动 3 秒后台检查 + 每 6 小时复查 GitHub Releases；发现新版本显示横幅，一键下载（带进度）→ NSIS `/S` 静默安装 → 自动重启。仅接受本项目 Releases 的 HTTPS 资产（含 GitHub CDN 重定向）；开发环境只检查不安装。`npm test` → **65/65 通过**；开发版与重新打包版 CDP 实测：启动检查显示「已是最新版本」、临时降版本后横幅正确出现「发现新版本 v0.1.1（当前 v0.1.0）」、无 pageerror。因仓库原为私有导致匿名 API 404，经用户确认已改为 public（副作用：Actions 历史/日志公开）。详见 `docs/knowledge/troubleshooting.md`。
- v0.2.0 已发布验证（2026-11-28，CI run `46151965190` 成功，Release Latest，资产 `XHS.Note.Monitor.Setup.0.2.0.exe`；匿名 API 返回 `v0.2.0`）。
- **登录状态 unknown 缺陷已修复（2026-11-30）**：用户实测人工登录后「登录状态」始终为 `unknown`。根因是 `accounts.login_status` 除了一次性导入脚本外没有任何应用写入路径。新增 `src/collector/login-status.ts`（正常有头浏览器读页面判定）、`setAccountLoginStatus`、IPC `accounts:checkLogin` / `accounts:manualCheck`、preload `checkLogin` / `manualCheckAccount`、UI「检查登录」按钮与中文状态标签；采集成功/登录失效时同步状态。`npm test` **76/76**；修复版打包后用户在桌面会话真实扫码登录，CDP 实测 UI 由「未知（未检测）」→「已登录」、DB `login_status='logged_in'`。
- **真实环境完整测试（2026-11-30）**：桌面会话逐项走查仪表盘、真实采集（12 卡片 → 365 天窗口落库 11 篇/11 快照/9 达标/10 通知）、达标笔记与详情、笔记管理、五面板统计、按天数查看、通知、备份恢复；全程无 pageerror。期间发现并修复「备份实际成功但界面误报失败」的 IPC 返回契约缺陷（`db:backup`/`db:restore` 统一返回 `{ok,path,error}`，新增 `tests/ipc-contract.test.ts`）。随后补齐操作日志缺口：新增 `logOperation` 统一写入口，在账号状态变更、登录检测、采集流水线（快照/达标/通知/批次）、调度任务结果、备份恢复等关键节点写 `operation_logs`，并修复 `listAccountLogs` 未 SELECT `task_id` 的问题；新增 `tests/operation-log.test.ts`。`npm test` **76/76**，产物重新打包；真实环境日志页与账号日志弹窗均显示 `TASK_CLAIMED` / `BATCH_PROCESSED` / `TASK_SUCCEEDED` 等真实记录，无 pageerror。详见 `docs/knowledge/troubleshooting.md` 与 `docs/testing/test-report.md`。
- **v0.2.1 已发布验证（2026-11-30）**：CI run `46435795879` 成功（3m58s，76/76 测试），Release Latest，资产 `XHS.Note.Monitor.Setup.0.2.1.exe`；匿名 API 返回 `v0.2.1`。含登录态检测、备份/恢复契约修复、操作日志补齐。
- 尚未完成：任务 14（用户桌面会话安装并实测自启与自动更新）、安装包代码签名。

## 关键约束（风控红线）

- 禁止：逆向未公开接口、伪造签名、绕过登录/验证码、浏览器指纹伪装、代理轮换、无头浏览器、并发批量访问、无意义反复刷新。
- 允许：正常浏览器环境、正常登录流程、打开正常页面、读取正常展示内容、人工处理验证码/安全验证。
- 异常（验证码/登录失效/安全验证/访问受限/页面异常）时只暂停异常账号，显示浏览器，不连续自动重试，并记录异常类型/时间/状态。
- 无法通过正常页面可靠获取的数据，不得用未授权方式补足；保留人工辅助/数据导入扩展能力。

## 已验证事实

- 创作者中心 URL：`https://creator.xiaohongshu.com/new/note-manager`；Edge 同 profile 新标签页可复用登录态。
- 笔记卡片选择器与字段见 `docs/research/feasibility-report.md`；列表先加载 10 条，滚动/等待补齐。
- 数据存在实时变化与页面间不一致（列表 74/75，详情 75，明细标注按天更新）。

## 已确认决策（覆盖任务书原范围）

- **DEC-001（用户确认，2026-11-25）**：第一版先监控最近 N 个自然日的**全部已发布笔记**，不做商品笔记过滤。原因：创作者中心未提供商品笔记标识，且任务书禁止关键词推测。数据模型保留 `is_product_note`/`note_type` 空值字段以便后续扩展；须在 README「已知限制」说明。详见 `docs/knowledge/decisions.md`。

## 拟议模块边界（待架构定稿）

Desktop UI · Account Manager · Browser Manager · Creator Center Adapter · Note Discovery · Data Collector · Scheduler · Threshold Engine · Notification Service · History Repository · Statistics Service · Logging and Recovery。数据采集模块必须与业务逻辑解耦。

## 数据库（拟议）

SQLite；表：accounts / notes / note_snapshots / threshold_events / notifications / monitoring_tasks / system_settings / operation_logs；需要版本迁移机制。

## 核心业务规则（不可变形）

- 监控范围：最近 N 个自然日（默认 10），按 Windows 本地时区，含首尾。
- 阈值：浏览量默认 80、点赞数默认 5；严格大于（`>`）；OR 逻辑。
- 每篇笔记只通知一次；修改阈值后立即重判，已通知的不重复发。
- 首次初始化按账号分组汇总为一条 Webhook；新增账号按首次初始化处理。
- 历史/快照/达标/通知记录永久保留，过期不删。
- 通知队列持久化、幂等、有限重试与退避。

## 开发环境与命令

- 工作目录：`C:\Users\jerry\Documents\XHS-Note-Monitor`，分支 `main`；仓库初始仅有 `taskbook.md`。
- 浏览器控制：OpenCode Browse（连接用户已登录 Edge）；新站点测试用 Playwright CLI；两者不混用同一标签页。
- 本机约束（来自全局 Skill）：无 winget/scoop/choco；Docker 未安装（相关任务 BLOCKED）。

## 知识索引

- `taskbook.md`：需求与验收标准
- `docs/research/feasibility-report.md`：页面可行性实测
- `docs/knowledge/technical-findings.md`：技术调研结论（版本/来源/未验证项）
- `docs/knowledge/decisions.md`：用户确认的业务决策（DEC-001）
- `docs/decisions/ADR-001.md`：技术栈选型 ADR
- `docs/architecture/`：系统架构 / 数据库 / 调度 / 接口设计
- `docs/testing/test-report.md`：测试覆盖与证据
