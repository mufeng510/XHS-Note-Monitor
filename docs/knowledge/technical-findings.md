# 技术调研结论（2026-11-25）

> 来源标记：【官】官方文档 /【包】官方包元数据（npm/PyPI/NuGet 实测查询）/【推】推断 /【未验证】未做运行时实测。
> 本节由技术调研子 Agent 汇总，dev-lead 审阅后落盘；包版本查询日期 2026-11-25，运行时兼容性尚未独立复验。

## 1. 桌面 UI 候选与版本

| 方案 | 当前版本 | 许可证 | 备注 |
| --- | --- | --- | --- |
| Electron | 45.5.0 | MIT | 【包】npm 元数据，发布 2026-11-24；官方 Forge 打包工具链【官，未实测】 |
| Tauri (API/CLI) | 2.12.5 / 2.12.6 | Apache-2.0 OR MIT | 【包】2026-11-16；`tauri build` 可产 MSI/NSIS，可嵌入 WebView2【官，2026-11-05】 |
| pywebview | 6.2.1 | BSD-3 | 【包】PyPI |
| Microsoft.Web.WebView2 | 1.0.4370.26 | — | 【包】NuGet；Win10 1804+/Win11 多自带运行时【官】 |
| WPF (.NET) | — | MIT | Windows only |

【推】AI 维护友好度：Electron ≈ pywebview > WPF > Tauri（Rust 门槛）。Electron 与 Playwright 同属 Node 生态，管理界面为 Web 技术，最契合「内嵌现代 Web 后台 + 易打包 Windows 安装包」。

## 2. 浏览器自动化

- Playwright npm **1.65.1**、Python **1.65.2**，均 Apache-2.0【包】。
- 【官】`launchPersistentContext(userDataDir, { headless: false })`：持久上下文保存 cookies/localStorage；**同一 userDataDir 不能同时开多个实例**；默认 headless=true，必须显式设 false。
- 【官】官方明确警告：不支持自动化 Chrome/Edge 的日常默认用户 profile，须使用独立目录。因此**无法直接复用用户在 Edge 里已登录的会话**；生产方案必须是每账号独立 profile + 首次人工登录（与任务书 4.2 一致）。
- 【官】浏览器扩展仅 Chromium 持久上下文支持（`--load-extension`）；Chrome/Edge 已移除侧载参数。生产采集不依赖扩展。
- 【推】多账号 = 每账号一个 `userDataDir`，串行调度，满足风控「不并发」。

## 3. 数据库与调度

- better-sqlite3 13.2.0（MIT，2026-11-14）【包】；node-cron 4.6.0（ISC，2026-07-05）【包】；APScheduler 3.11.3（MIT）【包】；Python `sqlite3` 内置【官】。
- 【官】Node 26.13.1 LTS（2026-11-10）；`node:sqlite` 自 v22.5.0 引入但为 **Stability 1.2（Release candidate）**，生产慎用。
- 【推】在「禁止并发批量」约束下，单进程串行任务队列（`setTimeout` + 去重 + 持久化任务表）即可，cron 仅作触发层。

## 4. Webhook 官方格式（POST JSON）

| 渠道 | 消息体 | 安全设置 |
| --- | --- | --- |
| 企业微信 | `{"msgtype":"text","text":{"content":"..."}}`；markdown ≤4096B | 无签名；保护 webhook key；≤20 条/分【官】 |
| 飞书 | `{"msg_type":"text","content":{"text":"..."}}` | 可选签名：`timestamp`(秒,±1h)、`sign`=Base64(HmacSHA256(`timestamp\nsecret`)) 放 body；≤20KB，100 次/分、5 次/秒【官】 |
| 钉钉 | `{"msgtype":"text","text":{"content":"..."}}`；markdown 必填 `title`+`text` | 加签：`sign`=urlEncode(Base64(HmacSHA256(`timestamp_ms\nsecret`)))，`timestamp`/`sign` 拼 URL；±1h【官】 |
| 通用 JSON | 无统一官方规范，**NOT VERIFIED** | 【推】自定义 POST JSON + 自签 HMAC header |

## 5. 来源表（访问日期 2026-11-25）

- registry.npmjs.org（npm view 版本号/许可/发布日期）【包】
- pypi.org/pypi/*/json（pywebview、APScheduler、Playwright）【包】
- api.nuget.org/v3-flatcontainer/microsoft.web.webview2/index.json【包】
- nodejs.org/dist/index.json、nodejs.org/api/sqlite.html【官】
- playwright.dev/docs/api/class-browsertype#browsertype-launch-persistent-context【官】
- playwright.dev/docs/chrome-extensions、playwright.dev/docs/browser-contexts【官】
- developer.work.weixin.qq.com/document/path/91770【官】
- open.feishu.cn/document/client-docs/bot-v3/add-custom-bot【官】
- open.dingtalk.com/document/robots/{customize-robot-security-settings,basic-message-types,custom-robot-access}【官】
- v2.tauri.app/distribute/windows-installer/【官】

## 6. 运行时验证结果（2026-11-25，已实测）

- ✅ `node scripts/verify-runtime.mjs`：Node **v24.22.3** + better-sqlite3 **13.2.0** 内存库建表/插入/读取通过。
- ✅ Playwright **1.65.1** 有头持久上下文：同一独立 profile 两次启动，localStorage 写入后重启仍可读（`stored: persisted`）。
- ✅ Chromium **1255** 已成功下载（`npx playwright install chromium` 第二次尝试成功）；全部测试改用默认匹配版本并通过。先前 CDN 断连失败已解决。
- ✅ 四类 Webhook 消息体与加签已用本地 HTTP 服务实测（成功、5xx 可重试、超时脱敏）。
- 各平台真实 Webhook 发送与限频退避：**NOT VERIFIED**（需用户提供测试用 webhook，禁止在日志中记录密钥）。
- Chrome/Edge 企业策略可能限制 profile 使用：【推】需按用户实际环境验证。
