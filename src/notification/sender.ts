import type { WebhookSendResult } from './types';

/**
 * 执行一次 Webhook POST。错误描述中不包含 URL / 签名 / 密钥。
 */
export async function sendWebhook(
  url: string,
  body: Record<string, unknown>,
  timeoutMs: number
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
    if (response.ok) {
      return { ok: true, httpStatus: response.status, error: null, retryable: false };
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
