import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inWindow, localDateOf, monitorWindow, parseLocal } from '../src/core/window';

test('taskbook example: 2026-11-25 with 10 days covers 11-16..11-25 inclusive', () => {
  const now = new Date(2026, 10, 25, 23, 59, 0);
  assert.deepEqual(monitorWindow(now, 10), { start: '2026-11-16', end: '2026-11-25' });
});

test('N=1 covers only today', () => {
  const now = new Date(2026, 10, 25, 0, 1, 0);
  assert.deepEqual(monitorWindow(now, 1), { start: '2026-11-25', end: '2026-11-25' });
});

test('window crosses month and year boundaries', () => {
  assert.deepEqual(monitorWindow(new Date(2026, 0, 2), 5), {
    start: '2025-12-29',
    end: '2026-01-02'
  });
  assert.deepEqual(monitorWindow(new Date(2026, 2, 1), 3), {
    start: '2026-02-27',
    end: '2026-03-01'
  });
});

test('invalid day counts are rejected', () => {
  assert.throws(() => monitorWindow(new Date(2026, 10, 25), 0));
  assert.throws(() => monitorWindow(new Date(2026, 10, 25), 1.5));
});

test('page-style timestamps are interpreted in local time', () => {
  const d = parseLocal('2026-03-07 22:38');
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 2);
  assert.equal(d.getDate(), 7);
  assert.equal(d.getHours(), 22);
  assert.equal(localDateOf('2026-03-07 22:38'), '2026-03-07');
});

test('inWindow uses local natural day and treats unknown as out', () => {
  const window = { start: '2026-11-16', end: '2026-11-25' };
  assert.equal(inWindow('2026-11-16 00:01', window), true);
  assert.equal(inWindow('2026-11-25 23:59', window), true);
  assert.equal(inWindow('2026-11-15 23:59', window), false);
  assert.equal(inWindow('2026-11-26 00:01', window), false);
  assert.equal(inWindow(null, window), false);
  assert.equal(inWindow(undefined, window), false);
});
