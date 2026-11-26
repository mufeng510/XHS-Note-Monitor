import crypto from 'node:crypto';
import type { WebhookFormat } from './types';

export type { WebhookFormat } from './types';

export interface MessagePayload {
  readonly type: 'threshold' | 'init_summary' | 'account_error' | 'test';
  readonly [key: string]: unknown;
}

export interface RenderedMessage {
  /** POST JSON body */
  readonly body: Record<string, unknown>;
  /** 需要拼到 URL 上的查询串（钉钉加签），不含前导 ? */
  readonly urlQuery: string | null;
}

function str(value: unknown): string {
  return value === null || value === undefined ? '未知' : String(value);
}

function reasonText(reason: unknown): string {
  if (reason === 'views') return '浏览量达标';
  if (reason === 'likes') return '点赞数达标';
  if (reason === 'both') return '浏览量与点赞数均达标';
  return '未知';
}

export function renderText(payload: MessagePayload): string {
  switch (payload.type) {
    case 'threshold': {
      return [
        '【笔记达标提醒】',
        `账号：${str(payload.accountNickname)}`,
        `笔记：${str(payload.noteTitle)}`,
        `链接：${str(payload.noteUrl)}`,
        `发布时间：${str(payload.publishedAt)}`,
        `浏览量：${str(payload.views)}（阈值 ${str(payload.viewsThreshold)}）`,
        `点赞数：${str(payload.likes)}（阈值 ${str(payload.likesThreshold)}）`,
        `达标原因：${reasonText(payload.reason)}`,
        `首次达标时间：${str(payload.firstReachedAt)}`
      ].join('\n');
    }
    case 'init_summary': {
      const groups = Array.isArray(payload.groups) ? payload.groups : [];
      const lines: string[] = [
        `【初始化汇总】${str(payload.windowStart)} ~ ${str(payload.windowEnd)}`,
        `共 ${str(payload.totalReached)} 篇达标笔记`
      ];
      for (const raw of groups) {
        const group = raw as { nickname?: unknown; reachedNotes?: unknown };
        lines.push('', `— ${str(group.nickname)} —`);
        const notes = Array.isArray(group.reachedNotes) ? group.reachedNotes : [];
        for (const rawNote of notes) {
          const note = rawNote as { title?: unknown; views?: unknown; likes?: unknown; noteUrl?: unknown };
          lines.push(
            `· ${str(note.title)}｜浏览 ${str(note.views)}｜点赞 ${str(note.likes)}｜${str(note.noteUrl)}`
          );
        }
      }
      return lines.join('\n');
    }
    case 'account_error': {
      return [
        '【账号异常】',
        `账号：${str(payload.nickname)}`,
        `异常类型：${str(payload.errorClass)}`,
        `时间：${str(payload.occurredAt)}`,
        `处理提示：${str(payload.hint)}`
      ].join('\n');
    }
    case 'test':
      return 'XHS Note Monitor 测试消息：Webhook 配置正常。';
  }
}

function hmacSha256Base64(data: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(data).digest('base64');
}

/**
 * 把通用 payload 渲染为平台消息体。
 * secret 仅用于签名，绝不进入 body 的日志字段；钉钉签名通过 urlQuery 返回。
 */
export function renderMessage(
  format: WebhookFormat,
  payload: MessagePayload,
  secret?: string
): RenderedMessage {
  const text = renderText(payload);
  switch (format) {
    case 'generic_json':
      return { body: { ...payload, text }, urlQuery: null };
    case 'wecom':
      return { body: { msgtype: 'text', text: { content: text } }, urlQuery: null };
    case 'feishu': {
      const body: Record<string, unknown> = { msg_type: 'text', content: { text } };
      if (secret) {
        const timestamp = String(Math.floor(Date.now() / 1000));
        body.timestamp = timestamp;
        body.sign = hmacSha256Base64(`${timestamp}\n${secret}`, secret);
      }
      return { body, urlQuery: null };
    }
    case 'dingtalk': {
      const body: Record<string, unknown> = { msgtype: 'text', text: { content: text } };
      let urlQuery: string | null = null;
      if (secret) {
        const timestamp = String(Date.now());
        const sign = encodeURIComponent(hmacSha256Base64(`${timestamp}\n${secret}`, secret));
        urlQuery = `timestamp=${timestamp}&sign=${sign}`;
      }
      return { body, urlQuery };
    }
  }
}
