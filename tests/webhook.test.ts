import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { renderMessage, renderText } from '../src/notification/formats';
import { sendWebhook } from '../src/notification/sender';
import type { MessagePayload } from '../src/notification/formats';

const threshold: MessagePayload = {
  type: 'threshold',
  accountNickname: '账号A',
  noteTitle: '测试笔记',
  noteUrl: 'https://www.xiaohongshu.com/explore/abc',
  publishedAt: '2026-11-25T10:00:00+08:00',
  views: 81,
  likes: 6,
  viewsThreshold: 80,
  likesThreshold: 5,
  reason: 'both',
  firstReachedAt: '2026-11-25T12:00:00+08:00'
};

test('企业微信 text 消息结构', () => {
  const { body, urlQuery } = renderMessage('wecom', threshold);
  assert.equal(urlQuery, null);
  assert.equal(body.msgtype, 'text');
  const text = (body.text as { content: string }).content;
  assert.match(text, /账号：账号A/);
  assert.match(text, /浏览量：81（阈值 80）/);
  assert.match(text, /浏览量与点赞数均达标/);
});

test('飞书签名可根据 timestamp 复算', () => {
  const secret = 'test-secret';
  const { body } = renderMessage('feishu', threshold, secret);
  assert.equal(body.msg_type, 'text');
  const timestamp = String(body.timestamp);
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
  assert.equal(body.sign, expected);
});

test('钉钉签名进入 URL 查询串且经过 urlEncode', () => {
  const secret = 'test-secret';
  const { body, urlQuery } = renderMessage('dingtalk', threshold, secret);
  assert.equal((body.text as { content: string }).content.length > 0, true);
  assert.ok(urlQuery);
  const params = new URLSearchParams(urlQuery);
  const timestamp = params.get('timestamp');
  assert.ok(timestamp);
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}\n${secret}`).digest('base64');
  assert.equal(params.get('sign'), expected);
});

test('初始化汇总把多账号合并为一条消息并按组展示', () => {
  const payload: MessagePayload = {
    type: 'init_summary',
    windowStart: '2026-11-16',
    windowEnd: '2026-11-25',
    totalReached: 2,
    groups: [
      {
        nickname: '账号A',
        reachedNotes: [{ title: '笔记1', views: 100, likes: 9, noteUrl: 'u1' }]
      },
      {
        nickname: '账号B',
        reachedNotes: [{ title: '笔记2', views: 200, likes: 10, noteUrl: 'u2' }]
      }
    ]
  };
  const text = renderText(payload);
  assert.match(text, /— 账号A —/);
  assert.match(text, /— 账号B —/);
  assert.match(text, /共 2 篇达标笔记/);
  const rendered = renderMessage('generic_json', payload);
  assert.equal((rendered.body as { type: string }).type, 'init_summary');
});

test('真实 HTTP 发送：成功与服务端错误', async () => {
  const seen: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      seen.push(JSON.parse(raw) as Record<string, unknown>);
      if (req.url === '/fail') {
        res.writeHead(500);
        res.end('boom');
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const body = renderMessage('wecom', threshold).body;
  const ok = await sendWebhook(`http://127.0.0.1:${port}/ok`, body, 3000);
  const failed = await sendWebhook(`http://127.0.0.1:${port}/fail`, body, 3000);
  assert.deepEqual(ok, { ok: true, httpStatus: 200, error: null, retryable: false });
  assert.equal(failed.ok, false);
  assert.equal(failed.httpStatus, 500);
  assert.equal(failed.retryable, true);
  assert.equal(seen.length, 2);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('HTTP 200 但平台业务码失败时必须记为失败且不重试（错误文本不含密钥）', async () => {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    // 企业微信无效 key 返回 HTTP 200 + errcode 93000
    res.end('{"errcode":93000,"errmsg":"invalid webhook url"}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const result = await sendWebhook(
    `http://127.0.0.1:${port}/wecom`,
    renderMessage('wecom', threshold).body,
    3000,
    'wecom'
  );
  assert.equal(result.ok, false);
  assert.equal(result.httpStatus, 200);
  assert.equal(result.retryable, false, 'invalid key is a config error, not retryable');
  assert.match(result.error ?? '', /business error 93000/);
  assert.equal((result.error ?? '').includes('invalid webhook url'), false, '不得回显响应正文');
  // 不传 format 时保持旧的 HTTP-only 行为（向后兼容）
  const legacy = await sendWebhook(`http://127.0.0.1:${port}/wecom`, renderMessage('wecom', threshold).body, 3000);
  assert.equal(legacy.ok, true);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test('超时被归类为可重试网络错误且错误文本不含 URL', async () => {
  const server = http.createServer(() => { /* never responds */ });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const secretUrl = `http://127.0.0.1:${port}/secret-token`;
  const result = await sendWebhook(secretUrl, renderMessage('wecom', threshold).body, 200);
  assert.equal(result.ok, false);
  assert.equal(result.retryable, true);
  assert.equal(result.error, 'timeout');
  assert.equal(result.error?.includes('secret-token'), false);
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
