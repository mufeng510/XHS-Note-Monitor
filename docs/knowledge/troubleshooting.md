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
