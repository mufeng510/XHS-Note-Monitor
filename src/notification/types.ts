export type WebhookFormat = 'generic_json' | 'wecom' | 'feishu' | 'dingtalk';

/** 适配器只关心一次 HTTP 发送，不知道通知记录 ID；由通知服务包成通知结果。 */
export interface WebhookSendResult {
  readonly ok: boolean;
  readonly httpStatus: number | null;
  readonly error: string | null;
  readonly retryable: boolean;
}
