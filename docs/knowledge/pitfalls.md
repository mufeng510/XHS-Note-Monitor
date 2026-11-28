# 已验证踩坑记录

每条：日期、来源（实测）、现象、解决方式、适用范围。

## 2026-11-25/26

1. **Playwright `addInitScript` 参数不能含函数**（实测）：传入带 async 方法的 mock 对象时，方法在序列化中丢失，页面脚本报错且仪表盘不渲染。解决：只传可序列化数据，函数写在 init script 内部。
2. **Playwright 版本与浏览器二进制必须匹配**（实测）：1.65.1 期望 chromium-1255；首次下载因 CDN 断连失败，重试后成功。测试与安装包均改用默认匹配版本，旧回退已移除。
3. **localStorage 在 `data:` URL 被禁用**（实测）：持久化 profile 验证不要使用 `data:` 页面，改用本地 HTTP 服务。
4. **同一 userDataDir 不能并发打开**（官方文档 + 实测）：第二次启动会报 browser closed；验证脚本使用带时间戳的新 profile 目录。
5. **`file:` 页面可直接加载本地脚本**（实测）：管理界面可在真实浏览器中通过 `pathToFileURL` 加载并注入 IPC mock 验证，无需依赖 Electron 窗口可见。
6. **本机 npm 11 的 install-scripts 审批**（实测）：`npm install` 提示 better-sqlite3 安装脚本未批准；当前预编译产物可用；Electron 二进制需手动执行 `node node_modules/electron/install.js` 下载。
7. **SQLite 外键**：快照写入要求 `monitoring_tasks` 中存在对应 task_id；单测中需先插入任务行（实测）。
8. **渲染脚本顶层变量不能与 contextBridge 暴露名同名**（实测，2026-11-28）：`exposeInMainWorld('api', ...)` 产生的 `window.api` 不可配置，顶层 `const api = ...` 会抛 `SyntaxError: Identifier 'api' has already been declared`，整页脚本不执行、全部控件点不动。改用不同变量名（如 `ipcBridge`）；详情见 `docs/knowledge/troubleshooting.md`。
9. **UI 测试 mock 必须忠实模拟 contextBridge**（实测，2026-11-28）：普通赋值 `window.api = {...}` 不会触发上述冲突，导致测试通过但安装包失效。mock 应用 `Object.defineProperty(..., {configurable:false, writable:false})` 定义，并断言无 pageerror。
10. **私有仓库的 GitHub Releases API 匿名访问返回 404**（实测，2026-11-28）：`gh api` 因已认证可用，但普通 HTTPS 请求失败。自动更新若依赖匿名 API，仓库必须公开。
11. **GitHub Release 资产下载会重定向到 `release-assets.githubusercontent.com`**（实测，2026-11-28）：只校验初始 URL 为 github.com 会在下载时误判；最终落地 URL 校验需放行 GitHub 自有 CDN 域名（`objects.githubusercontent.com` / `release-assets.githubusercontent.com`）。
12. **Electron 可执行文件不支持 Node 的 `-e` 参数**（实测，2026-11-28）：`electron.exe -e "..."` 不会执行脚本。需要在应用退出后继续运行的逻辑，应写出独立脚本文件（本机用 PowerShell `.ps1`）再分离式启动。
