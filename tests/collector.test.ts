import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectRisk, normalizeCard } from '../src/collector/parse';
import type { RawCard } from '../src/collector/types';

const sample: RawCard = {
  noteId: '69ac3851000000001600aa4a',
  title: '🎯拒当韭菜！普通人的科技股理财方案分享',
  time: '2026-03-07 22:38',
  stats: ['74', '1', '3', '2', '0'],
  coverUrl: 'http://sns-na-i6.xhscdn.com/spectrum/abc'
};

test('normalizes verified page fields with correct stat order', () => {
  const note = normalizeCard(sample, '2026-11-25T12:00:00+08:00');
  assert.ok(note);
  assert.equal(note.fields.platformNoteId, sample.noteId);
  assert.equal(note.fields.views, 74);
  assert.equal(note.fields.comments, 1);
  assert.equal(note.fields.likes, 3);
  assert.equal(note.fields.collects, 2);
  assert.equal(note.fields.shares, 0);
  assert.equal(note.fields.publishedAt?.startsWith('2026-03-07T22:38:00'), true);
  assert.equal(note.isComplete, true);
  assert.equal(note.fields.isProductNote, null, 'DEC-001: never guess product note');
  assert.equal(note.fields.noteType, null);
  assert.equal(note.fields.noteUrl, null, 'URL is obtained by clicking cover, not constructed');
});

test('missing values stay null and are reported, never filled with zero', () => {
  const note = normalizeCard(
    { noteId: 'x', title: null, time: null, stats: [null, null, '5', null, null], coverUrl: null },
    '2026-11-25T12:00:00+08:00'
  );
  assert.ok(note);
  assert.equal(note.fields.views, null);
  assert.equal(note.fields.likes, 5);
  assert.equal(note.isComplete, false);
  assert.deepEqual(note.missingFields, ['title', 'publishedAt', 'views']);
});

test('card without noteId is rejected', () => {
  assert.equal(normalizeCard({ ...sample, noteId: null }, 'now'), null);
});

test('risk signals are non-retryable', () => {
  for (const text of ['请输入验证码', '登录失效，请重新登录', '账号安全验证', '访问受限']) {
    const failure = detectRisk(text, 'https://creator.xiaohongshu.com/new/note-manager');
    assert.ok(failure, text);
    assert.equal(failure.retryable, false, text);
  }
});

test('normal note-manager text does not trigger a false risk signal', () => {
  assert.equal(detectRisk('笔记管理 全部 12 已发布 审核中 未通过', 'https://creator.xiaohongshu.com/new/note-manager'), null);
});
