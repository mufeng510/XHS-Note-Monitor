# 故障排查记录

每条：日期、来源（实测 / 官方）、现象、根因、修复、验证方式、适用范围。

## 2026-11-28 — 安装包能启动但界面全部无法点击（实测）

- **现象**：用 GitHub Release v0.1.0 的 NSIS 安装包安装后，窗口能打开、界面可见，但导航按钮、设置按钮等所有控件点击均无反应；仪表盘数据也不渲染。
- **来源**：本地复现，CDP 连接打包版 Electron 渲染进程实测。
- **根因**：
  1. `preload.ts` 用 `contextBridge.exposeInMainWorld('api', ...)` 暴露接口，Electron 将 `window.api` 定义为**不可配置**（`configurable:false`、`writable:false`）的全局属性；
  2. `renderer.js` 顶层原本写 `const api = window.api || {}`。按 ECMAScript 全局声明规则，顶层 `const api` 与已存在的不可配置全局属性同名时抛出 `SyntaxError: Identifier 'api' has already been declared`；
  3. 脚本在第一行中止，后续所有事件监听器与 `refreshAll()` 均未执行，因此整页「看得见、点不动」。
- **实测证据**：
  - 渲染页报错：`Identifier 'api' has already been declared`；
  - `Object.getOwnPropertyDescriptor(window, 'api')` → `{configurable:false, writable:false}`；
  - `#stats` 为空，点击导航后 `section.active` 仍是 `dashboard`；
  - 用 `<script>` 动态注入顶层 `const api = ...` 复现同一 SyntaxError，改名为 `const ipcBridge = ...` 则无错。
- **修复**：把 renderer 内部变量改名为 `ipcBridge`（`src/ui/renderer.js`），不再与桥接全局名冲突。同时把 `tests/ui.test.ts` 的 mock 从普通赋值改为 `Object.defineProperty(w, 'api', {configurable:false, writable:false, ...})`，忠实模拟 contextBridge，并新增 pageerror 断言。
- **验证**：`npm run typecheck` 通过；`npm test` 54/54 通过；开发版与重新打包版均用 CDP 实测：导航点击切换 section、设置页从真实 IPC 读到阈值 80、无 pageerror。
- **为何旧测试漏掉**：旧测试用 `w.api = {...}` 注入，属性可配置/可写，不会触发该 SyntaxError；仅在真实 contextBridge 环境下才暴露。
- **适用范围**：所有用 `contextBridge.exposeInMainWorld('X', ...)` 且渲染脚本顶层有同名 `const/let X` 的 Electron 应用。规则：渲染脚本顶层变量不要与暴露的全局同名。

## 2026-11-28 — 自动更新检查失败 / 下载被拒（实测）

- **现象一**：开发版启动 3 秒后「检查更新」显示 `GitHub 返回 HTTP 404`，但 `gh api repos/mufeng510/XHS-Note-Monitor/releases/latest` 正常返回 `v0.1.1`。
- **根因**：仓库为 private，匿名 GitHub API 无法访问私有仓库的 Releases。
- **处理**：经用户确认后执行 `gh repo edit mufeng510/XHS-Note-Monitor --visibility public --accept-visibility-change-consequences`。匿名 API 随即返回 200 / `v0.1.1`，自动更新恢复正常。**副作用**：源码、Actions 历史与日志公开，改回私有后自动更新会再次失效。
- **现象二**：即使 API 正常，下载安装包仍会在重定向后被拒绝。
- **根因**：`https://github.com/.../releases/download/...` 会 302 到 `release-assets.githubusercontent.com`；原校验只接受 `github.com` 最终 URL。
- **修复**：区分「初始 URL 白名单」（必须本项目 Releases 路径）与「最终落地 URL 白名单」（允许 GitHub 自有 CDN 域名），均强制 HTTPS。
- **现象三**：静默安装辅助进程原计划用 `electron.exe -e <script>`，实测不执行。
- **修复**：改为写出 `.ps1` 脚本，用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File` 分离式启动；脚本延迟 2 秒、以 `/S` 静默安装、安装成功（exit 0）后重启应用。
- **验证**：`npm test` 65/65；开发版与打包版 CDP 实测 `up-to-date` 与 `available` 两条路径均 PASS，无 pageerror。

## 2026-11-30 — 人工登录后账号「登录状态」一直显示 unknown（实测 + 代码核查）

- **现象**：用户在打包版中添加账号、点击「打开浏览器」并完成小红书扫码登录后，账号管理页「登录状态」列始终显示 `unknown`；但重新打开浏览器时页面确实是已登录的创作者中心。
- **来源**：用户实测报告 + 源码核查 + 修复版真实登录复测。
- **根因**：`accounts.login_status` 在迁移中默认 `unknown`，UI 原样显示该字段；但**应用自身没有任何代码路径写入该字段**——除了一次性脚本 `scripts/import-real-collection.mjs` 手工 `UPDATE` 外，主进程、调度器、UI 均只读不写。preload 也没有 `checkLogin` 接口，UI 没有「检查登录」按钮。因此无论人工登录是否成功，状态永远不会变化。
- **修复**：
  1. 新增 `src/collector/login-status.ts`：用账号独立 profile 的正常有头浏览器打开笔记管理页，只读页面展示内容与 URL 判定 `logged_in` / `expired` / `error`（复用 `detectRisk` 识别登录失效信号，不绕验证码、不用无头、不调未公开接口）。
  2. `repository.ts` 新增 `setAccountLoginStatus` 并约束取值；`scheduler.ts` 在采集成功时置 `logged_in`、登录失效类失败时置 `expired`。
  3. 主进程新增 `accounts:checkLogin` / `accounts:manualCheck` IPC；preload 暴露 `checkLogin` 与缺失的 `manualCheckAccount`；UI 新增「检查登录」按钮、中文状态标签与结果提示；登录确认后把 `new` 账号置为 `active`，使其可被调度器采集。
- **实测证据**：
  - `npm run typecheck` 通过；`npm test` 72/72（新增 7 项登录态检测与持久化测试）。
  - 修复版重新打包（`npm run dist`）后，用户在桌面会话人工扫码登录；CDP 点击「检查登录」输出：`BEFORE: 未知（未检测）` → `AFTER: 已登录`，`RESULT: 账号 1 登录状态：已登录。`，数据库 `accounts.login_status = 'logged_in'`。
  - 打包前同一账号状态为 `unknown`，证明是上述代码路径缺失而非页面识别问题。
- **会话隔离注意**：自动化 shell 在 session 0，用户桌面在 session 1；从 shell 启动的窗口用户不可见。需用户运行 `run-debug-app.bat` 在 session 1 启动应用并开调试端口，浏览器登录窗口也必须在 session 1。
- **适用范围**：任何只在数据库中定义状态字段、却没有写入路径的 UI 展示；上线前应核查每个状态字段是否有明确的写入方与触发时机。

## 2026-11-30 — 备份/恢复实际成功却显示「备份失败：未知错误」（真实环境实测）

- **现象**：在真实打包版点击「备份数据库」，界面显示「备份失败：未知错误」，但备份目录下确实生成了 `manual-backup-*.db` 文件。
- **来源**：桌面会话真实环境端到端测试（与登录态问题同一轮）。
- **根因**：`db:backup` IPC 返回纯字符串路径，`db:restore` 返回安全备份路径字符串；而渲染层期望 `{ok, path, error}` 结果对象，于是 `result.ok` 为假、显示默认错误文案。UI 测试里 mock 直接返回 `{ok:true, path}`，与真实 IPC 契约不一致，因此漏检——与 2026-11-28「contextBridge 全局名冲突」属同一类问题（mock 与真实环境不符）。
- **修复**：两个 IPC 统一返回 `{ok:true, path}` / `{ok:false, error}`（含异常捕获）；新增 `tests/ipc-contract.test.ts` 直接守住主进程返回形状，弥补 UI mock 无法发现契约漂移的盲区。
- **验证**：`npm test` 74/74；重新打包后在桌面会话实测：点击备份显示「备份成功：<路径>」；用刚生成的备份恢复显示「数据库恢复成功，建议重启应用。」，恢复后 11 篇笔记、`login_status=logged_in` 均保留。
- **适用范围**：凡 UI 用 `{ok,...}` 渲染 IPC 结果，主进程必须返回同一形状；错误路径也要返回对象而不是 throw/`undefined`。

## 2026-11-30 — 操作日志页面恒为空（真实环境实测）

- **现象**：真实环境下「日志」页与账号「日志」弹窗始终显示「暂无日志」；`operation_logs` 表 0 行。
- **来源**：真实环境完整测试 + 源码核查。
- **根因**：`operation_logs` 表及读取查询都已实现，但源码中**没有任何写入路径**（只有 `SELECT`），与任务书 §19.8「所有关键操作必须有日志」不符。
- **修复**：`repository.ts` 新增 `logOperation` 统一写入口（字段长度上限）；账号监控/登录状态变化、登录检测、手动检查入队、账号增删与备注、`db:backup` / `db:restore` 均写日志；采集流水线写 `NOTE_SNAPSHOT`（debug）/ `NOTE_REACHED` / `NOTIFICATION_QUEUED` / `BATCH_PROCESSED`；调度器写 `TASK_CLAIMED` / `TASK_COLLECT_FAILED` / `TASK_SUCCEEDED` / `TASK_BROWSER_CRASHED`。状态未变化时去重，不产生噪音日志。另修复 `listAccountLogs` 的 SELECT 漏掉 `task_id`（类型已声明但查询未取，导致该字段恒为 `undefined`）。
- **验证**：`npm test` 76/76；真实环境手动检查后日志页显示 `MANUAL_CHECK_QUEUED`、`MONITOR_STATUS_CHANGED`、`TASK_CLAIMED`、`BATCH_PROCESSED`、`TASK_SUCCEEDED`，账号日志弹窗同步可见；无 pageerror。
- **适用范围**：数据库表已建、UI 已读，但缺少写入方的「僵尸功能」；交付前应对照任务书逐项核查写入路径。
