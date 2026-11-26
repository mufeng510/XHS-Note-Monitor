import type { WebhookFormat, WebhookSendResult } from './types';

/**
 * 执行一次 Webhook POST。错误描述中不包含 URL / 签名 / 密钥 / 响应正文。
 *
 * 可选 format：传入时解析平台响应体的业务码（企业微信 errcode / 飞书 code / 钉钉 errcode）。
 * 因为企微/飞书/钉钉在业务失败时也可能返回 HTTP 200，仅看 HTTP 状态会把失败误记为成功。
 */
export async function sendWebhook(
  url: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  format?: WebhookFormat
): Promise<WebhookSendResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    let parsed: Record<string, unknown> | null = null;
    if (format) {
      try {
        const text = await response.text();
        const value: unknown = text ? JSON.parse(text) : null;
        if (value && typeof value === 'object') parsed = value as Record<string, unknown>;
      } catch {
        // 响应体无法解析时不据此判定业务失败，仍按 HTTP 状态处理
      }
    }
    const httpOk = response.ok;
    const business = parsed ? businessResult(format, parsed) : null;
    if (httpOk && !business) {
      return { ok: true, httpStatus: response.status, error: null, retryable: false };
    }
    if (business && !business.ok) {
      // 配置/密钥类错误不可重试；限频与服务端类错误可重试。
      return {
        ok: false,
        httpStatus: response.status,
        error: business.error,
        retryable: business.retryable
      };
    }
    return {
      ok: false,
      httpStatus: response.status,
      error: `HTTP ${response.status}`,
      retryable: response.status >= 500 || response.status === 429
    };
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return {
      ok: false,
      httpStatus: null,
      error: aborted ? 'timeout' : 'network error',
      retryable: true
    };
  } finally {
    clearTimeout(timer);
  }
}

function businessResult(
  format: WebhookFormat | undefined,
  parsed: Record<string, unknown>
): { ok: boolean; error: string; retryable: boolean } | null {
  let code: unknown;
  if (format === 'wecom' || format === 'dingtalk') code = parsed.errcode;
  else if (format === 'feishu') code = parsed.code;
  if (code === undefined || code === null) return null;
  const numeric = Number(code);
  if (!Number.isFinite(numeric) || numeric === 0) return null;
  // 常见限频/服务端错误码可重试；key 无效、签名错误等配置类错误不重试。
  const retryable = numeric === 45009 || numeric === 429 || numeric >= 50000 && numeric <= 50099;
  return { ok: false, error: `${format} business error ${numeric}`, retryable };
}
