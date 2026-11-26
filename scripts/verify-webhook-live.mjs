// 真实 Webhook 验证：URL/密钥仅从环境变量读取，不写入代码、文件、日志。
// 根据 URL 自动识别平台格式，发送测试消息，解析响应体业务码（errcode/code），只输出脱敏结果。
import { renderMessage } from '../dist/src/notification/formats.js';

const url = process.env.WEBHOOK_URL ?? '';
const secret = process.env.WEBHOOK_SECRET ?? '';

function detectFormat(raw) {
  const value = raw.toLowerCase();
  if (value.includes('qyapi.weixin.qq.com') || value.includes('work.weixin.qq.com')) return 'wecom';
  if (value.includes('feishu.cn') || value.includes('larksuite.com')) return 'feishu';
  if (value.includes('dingtalk.com') || value.includes('dingtalk')) return 'dingtalk';
  return 'generic_json';
}

if (!/^https?:\/\//.test(url)) {
  console.log(JSON.stringify({ ok: false, error: 'invalid_or_missing_url' }));
  process.exit(1);
}

const format = detectFormat(url);
const rendered = renderMessage(format, { type: 'test' }, secret || undefined);
const finalUrl = rendered.urlQuery ? `${url}${url.includes('?') ? '&' : '?'}${rendered.urlQuery}` : url;

const controller = new AbortController();
const timer = setTimeout(() => controller.abort(), 10000);
let httpStatus = null;
let networkError = null;
let parsed = null;
try {
  const response = await fetch(finalUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(rendered.body),
    signal: controller.signal
  });
  httpStatus = response.status;
  const text = await response.text();
  if (text) {
    try { parsed = JSON.parse(text); } catch { parsed = { unparsable: true }; }
  }
} catch (error) {
  networkError = error instanceof Error && error.name === 'AbortError' ? 'timeout' : 'network error';
} finally {
  clearTimeout(timer);
}

// 平台业务码判定（不输出响应正文，避免泄露任何回显内容）。
let businessOk = false;
let businessCode = null;
if (httpStatus !== null && !networkError) {
  if (format === 'wecom') {
    businessCode = parsed?.errcode ?? null;
    businessOk = httpStatus >= 200 && httpStatus < 300 && businessCode === 0;
  } else if (format === 'feishu') {
    businessCode = parsed?.code ?? null;
    businessOk = httpStatus >= 200 && httpStatus < 300 && businessCode === 0;
  } else if (format === 'dingtalk') {
    businessCode = parsed?.errcode ?? null;
    businessOk = httpStatus >= 200 && httpStatus < 300 && businessCode === 0;
  } else {
    businessOk = httpStatus >= 200 && httpStatus < 300;
  }
}

console.log(JSON.stringify({
  ok: businessOk,
  format,
  httpStatus,
  businessCode,
  networkError,
  signed: Boolean(secret),
  note: '只输出 HTTP 状态与平台业务码，未回显 URL/密钥/签名/响应正文'
}));
process.exit(businessOk ? 0 : 2);
