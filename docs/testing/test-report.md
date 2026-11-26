# 测试报告（阶段性，2026-11-26）

## 运行方式

```powershell
npm test
```

等价于 `npm run build && node --test "dist/tests/**/*.test.js"`。

## 结果摘要

| 指标 | 数值 |
| --- | --- |
| 测试总数 | 54 |
| 通过 | 54 |
| 失败 | 0 |
| 命令输出摘要 | `ℹ tests 54 / ℹ pass 54 / ℹ fail 0` |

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

### 真实浏览器 / HTTP / UI（PASS）

- `tests/webhook.test.ts`：企微结构；飞书/钉钉 HMAC 可复算；本地 HTTP 真实 POST（200/500）；超时脱敏；HTTP 200 + 业务码 93000 记为失败且不可重试、错误文本不含响应正文。
- `tests/browser-collector.test.ts`：**有头 Chromium** 打开模拟笔记管理页，验证字段、去重、懒加载稳定判定；验证码页面识别为不可重试。
- `tests/integration.test.ts`：**端到端**真实浏览器采集 → 快照 → OR 阈值 → 本地 Webhook → 第二轮不重复通知。
- `tests/ui.test.ts`：**真实浏览器**加载管理界面，注入 IPC mock，验证仪表盘、达标笔记（筛选/排序/搜索）、笔记详情弹窗（SVG 双曲线、HTML 转义、通知记录）、笔记管理 6 状态筛选、5 面板数据统计、账号备注/检查/日志/删除二次确认、通知失败重发、Webhook 超时/重试配置、日志级别、备份/恢复二次确认、按天数查看、添加账号；并断言 `webhook_secret` 不出现在渲染层。

## 环境证据

- Node v24.22.3 / npm 11.19.1；TypeScript 编译通过。
- `node scripts/verify-runtime.mjs`：better-sqlite3 13.2.0 通过；Playwright 有头持久 profile 重启保留 localStorage 通过。
- Electron 45.5.0 二进制已安装；`npm start` 可启动进程，但当前自动化会话中窗口不可见（GPU 进程退出 / 会话隔离），GUI 以浏览器加载 UI 的方式验证。
- Chromium 1255 已成功下载；全部浏览器测试改用 Playwright 默认匹配版本，无旧版回退，`verify-runtime` 与 53 项测试均通过。
- `npm run dist` 重新生成 NSIS 安装包 `release/XHS Note Monitor Setup 0.1.0.exe`（288.2 MB，2026-11-26 11:36 含本轮全部 UI/后端改动）；构建后原生模块重建未影响 Node 测试。

## 尚未覆盖 / BLOCKED

- 真实小红书账号登录态与采集：需用户在独立 profile 人工登录；未绕过任何安全验证。
- 真实 Webhook 平台发送：已用用户提供的企业微信机器人地址实测（密钥经安全卡片仅入进程环境变量，验证后已 forget）。HTTP 200 但业务码 `errcode=93000`（无效 webhook key），消息未送达；据此发现并修复「仅看 HTTP 状态误判成功」的缺陷：`sendWebhook` 现解析平台业务码，业务失败记为 `status=failed`、错误类别如 `wecom business error 93000`、配置类错误不重试，且不回显响应正文/密钥。待用户提供有效地址后复测成功路径。
- Windows 开机自启、安装包安装启动与 GUI 桌面可见性：代码已实现（任务 14），待用户在桌面会话实测。
- 商品笔记过滤：DEC-001 用户确认第一版延后，非测试遗漏。
- 安装包未做代码签名，Windows 可能提示未知发布者；需用户手动确认。
