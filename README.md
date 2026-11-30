# XHS Note Monitor

Windows 本地桌面工具：管理多个小红书账号，在允许时段内以合规方式读取创作者中心「笔记管理」页展示的数据，按阈值判断达标并通过 Webhook 通知。个人自用，无外部服务。

## 当前状态（2026-11-26）

已完成：核心后端模块、SQLite 持久化、动态调度、通知队列、Electron 管理界面（仪表盘 / 达标笔记 / 笔记管理 / 笔记详情历史曲线 / 数据统计 / 按天数查看 / 账号管理 / 通知管理 / 系统设置 / 日志）、账号异常每日提醒、已达标笔记降频、数据库备份恢复 UI、Windows NSIS 安装包、**76 项自动化测试**（含真实有头浏览器与端到端流程）。Webhook 发送器已能识别「HTTP 200 + 平台业务码失败」并记录脱敏错误原因。账号管理页提供「检查登录」按钮，人工登录后可检测并持久化登录状态（修复前该状态一直为 `unknown`）。

**尚未完成**：安装包代码签名；用户桌面实测开机自启；发布含 2026-11-28 修复的新 Release。真实账号登录态与采集（`docs/testing/real-account-verification.md`）及真实 Webhook 送达（企业微信，业务码 0 成功）均已完成现场验证。

> **重要（2026-11-28）**：GitHub Release v0.1.0 的安装包存在「窗口能打开但所有控件点不动」的缺陷（渲染脚本与 contextBridge 全局名冲突）。已在 `v0.1.1` 修复。**请至少安装 v0.2.1，不要再使用 v0.1.0 的旧文件。** 详见 `docs/knowledge/troubleshooting.md`。

## 环境要求

- Windows 10/11
- Node.js v24.22.3（已验证；`npm` 11.19.1）
- Playwright 浏览器：推荐匹配版本；当前开发机 chromium-1243 可用，见「已知限制」

## 安装与运行

开发运行：

```powershell
npm install
npm run build
npm start
```

生成 Windows 安装包（含匹配的 Chromium）：

```powershell
npm run dist
```

产物位于 `release/XHS Note Monitor Setup 0.2.1.exe`（约 290 MB）。首次安装无需单独安装 Playwright 浏览器。

开发测试：

```powershell
npm test          # 76 项测试
npm run typecheck # TypeScript 类型检查
```

## CI 自动构建与发布

`.github/workflows/release.yml` 在 `windows-latest` 上完成：`npm ci` → 原生模块重建 → 下载匹配 Chromium → `npm test` → `npm run dist` → 上传 artifact。

- **手动构建**：在 GitHub 仓库 Actions 页面运行 `Build & Release`（`workflow_dispatch`），只产出安装包 artifact，不发布 Release。
- **发布 Release**：推送 `v` 开头的标签即自动构建并发布安装包到 GitHub Releases：

```powershell
git tag v0.2.1
git push origin v0.2.1
```

发布需要仓库开启 Actions 的 `contents: write` 权限（workflow 已声明）。安装包未代码签名，下载时 Windows 可能提示「未知发布者」。

**已验证（2026-11-26）**：推送 `v0.1.0` 后 CI 全流程通过（run `45755762559`），Release 已发布：
https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.1.0
资产 `XHS.Note.Monitor.Setup.0.1.0.exe`（约 286 MB）。打包步骤使用 `--publish never`，由 `action-gh-release` 统一发布，避免 electron-builder 隐式发布缺少令牌而失败。**注意：该版本有「无法点击」缺陷，请勿使用。**

**已验证（2026-11-28）**：推送 `v0.1.1` 后 CI 全流程通过（run `46128210029`，7m3s，54/54 测试通过），Release 已发布：
https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.1.1
资产 `XHS.Note.Monitor.Setup.0.1.1.exe`（约 286 MB）。此版本修复了安装包全部控件无法点击的问题，但不含自动更新功能。

**已验证（2026-11-28）**：推送 `v0.2.0` 后 CI 全流程通过（run `46151965190`，5m7s，65/65 测试通过），Release 已发布并标记为 Latest：
https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.2.0
资产 `XHS.Note.Monitor.Setup.0.2.0.exe`（约 288 MB）。此版本新增自动更新；匿名 GitHub API 已确认可返回 `v0.2.0`。

**已验证（2026-11-30，当前版本）**：推送 `v0.2.1` 后 CI 全流程通过（run `46435795879`，3m58s，76/76 测试通过），Release 已发布并标记为 Latest：
https://github.com/mufeng510/XHS-Note-Monitor/releases/tag/v0.2.1
资产 `XHS.Note.Monitor.Setup.0.2.1.exe`。修复「人工登录后登录状态一直显示 unknown」与「备份实际成功却显示失败」两个缺陷，补齐关键操作日志；匿名 GitHub API 已确认返回 `v0.2.1`。请安装此版本。

## 自动更新

应用启动约 3 秒后会在后台检查 GitHub 上最新的 Release（失败时静默跳过，不影响使用），运行期间每 6 小时复查一次；也可以在「系统设置 → 程序更新」点击「检查更新」。

- 发现新版本时顶部显示横幅：`发现新版本 vX.Y.Z（当前 vA.B.C），安装包 …`，提供「立即更新 / 稍后 / 查看版本说明」。
- 点击「立即更新」后下载官方安装包（实时显示进度），下载完成后应用退出，由 NSIS 静默安装并在安装成功后自动重启。
- 只接受本项目 GitHub Releases 的 HTTPS 安装包（含 GitHub 自有 CDN 重定向），不会执行第三方来源的文件。
- 开发环境（`npm start`）可检查更新但不会安装；请使用安装包运行的正式版体验完整更新流程。

> 自动更新依赖 GitHub 仓库为公开状态（匿名 API 可访问）。仓库已于 2026-11-28 调整为 public，请勿改回私有，否则更新检查会失败。

## 使用流程

1. 打开应用 →「账号管理」→ 输入昵称 →「添加账号」。
2. 点击该账号的「打开浏览器」→ 在打开的正常浏览器窗口中**人工扫码/登录**小红书创作者中心。登录状态保存在 `accounts/account_NNN` 对应的独立用户数据目录（实际位置在应用 userData 目录下）。
3. 在「系统设置」配置浏览量与点赞数阈值、监控天数、监控时段、Webhook。
4. 「按天数看笔记」可输入任意天数（如 10），列出最近 N 个自然日内采集到的笔记、发布时间、浏览量与点赞数；未采集过的笔记不会凭空出现。
5. 首次初始化扫描会把窗口内达标笔记按账号分组，合并成**一条** Webhook 汇总消息；之后新达标的笔记单独通知，且每篇只通知一次。
6. 出现验证码/登录失效/安全验证时，应用会暂停该账号并把对应浏览器显示出来；人工处理后点「恢复」。**不会自动绕过验证码。**

## 核心规则

- 默认阈值：浏览量 > 80 或 点赞数 > 5（严格大于，OR 逻辑）。
- 默认监控范围：最近 10 个自然日（Windows 本地时区，含首尾），默认采集时段 09:00–21:00。
- 每篇笔记只通知一次；修改阈值后立即重判，已通知的不重复。
- 快照、达标记录、通知记录永久保留，笔记过期不删除历史。

## 项目结构

```
src/core/        阈值引擎、自然日窗口、流水线、初始化汇总、失败分类
src/storage/     SQLite 迁移与仓储
src/collector/   采集侧（DOM 解析 + Playwright 有头采集），不依赖业务模块
src/notification/ Webhook 格式适配、签名、发送、队列服务
src/scheduler/   动态调度与串行执行
src/main/        Electron 主进程与 IPC
src/ui/          管理界面（仪表盘 / 达标笔记 / 账号 / 设置 / 日志）
docs/            任务书调研、架构决策、测试报告
```

## 已知限制（重要）

1. **商品笔记过滤未实现**：创作者中心当前页面未提供商品笔记标识，按任务书不得用标题/文案关键词推测。用户已确认（DEC-001）：第一版监控最近 N 个自然日的**全部已发布笔记**。数据模型保留可空 `is_product_note` / `note_type` 字段以便后续扩展。
2. **Chromium 版本**：Playwright 1.65.1 对应的 chromium-1255 已下载并验证；安装包已随附该浏览器。
3. **真实 Webhook 未验证**：真实账号登录与采集已验证；但未向真实企业微信/飞书/钉钉机器人发送消息（需用户提供测试地址与密钥）。Webhook 相关自动化测试使用本地 HTTP 服务。
4. **GUI 验证方式**：自动化会话无法直接看到 Electron 窗口；改用 CDP 连接 Electron 渲染进程验证真实界面交互（已通过），并在真实浏览器中用忠实模拟 contextBridge 的 IPC mock 跑完整 UI 测试。开机自启仍需用户在桌面会话实测。
5. **安装包未做代码签名**：安装时 Windows 可能提示「未知发布者」，需用户手动确认；这是个人自用工具的预期行为。

## 合规说明

不使用无头浏览器、不逆向未公开接口、不伪造签名、不绕过登录或验证码、不做指纹伪装或代理轮换、不并发批量访问。异常时只暂停异常账号并交由人工处理。

详细设计与证据见 `Agent.md`、`docs/research/feasibility-report.md`、`docs/testing/test-report.md`。
