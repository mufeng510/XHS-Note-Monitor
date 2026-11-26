import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate,
  evaluateAll,
  type ThresholdConfig,
  type ThresholdNoteInput
} from '../src/core/threshold';

const DEFAULT: ThresholdConfig = { views: 80, likes: 5 };

function note(overrides: Partial<ThresholdNoteInput> = {}): ThresholdNoteInput {
  return {
    notePk: 1,
    platformNoteId: 'n1',
    accountId: 1,
    latestViews: 0,
    latestLikes: 0,
    alreadyReached: false,
    status: 'monitoring',
    ...overrides
  };
}

test('taskbook §7.2 table: strict greater-than and OR logic', () => {
  const cases: Array<[number, number, boolean]> = [
    [81, 0, true],
    [20, 6, true],
    [81, 6, true],
    [80, 5, false],
    [80, 6, true],
    [100, 5, true]
  ];
  for (const [views, likes, expected] of cases) {
    assert.equal(
      evaluate(note({ latestViews: views, latestLikes: likes }), DEFAULT).reached,
      expected,
      `views=${views}, likes=${likes}`
    );
  }
});

test('reason distinguishes views-only, likes-only and both', () => {
  assert.equal(evaluate(note({ latestViews: 81, latestLikes: 5 }), DEFAULT).reason, 'views');
  assert.equal(evaluate(note({ latestViews: 80, latestLikes: 6 }), DEFAULT).reason, 'likes');
  assert.equal(evaluate(note({ latestViews: 81, latestLikes: 6 }), DEFAULT).reason, 'both');
});

test('null metrics are unknown, never treated as zero', () => {
  assert.equal(evaluate(note({ latestViews: null, latestLikes: 5 }), DEFAULT).reached, false);
  assert.equal(evaluate(note({ latestViews: 80, latestLikes: null }), DEFAULT).reached, false);
  const d = evaluate(note({ latestViews: null, latestLikes: 6 }), DEFAULT);
  assert.equal(d.reached, true);
  assert.deepEqual(
    d.reached ? { v: d.viewsAtReach, l: d.likesAtReach } : null,
    { v: null, l: 6 }
  );
});

test('threshold values are snapshotted into the decision', () => {
  const d = evaluate(note({ latestViews: 101, latestLikes: 0 }), { views: 100, likes: 10 });
  assert.deepEqual(d.reached ? d.thresholds : null, { views: 100, likes: 10 });
});

test('already notified note never triggers a second notification', () => {
  const outcomes = evaluateAll([note({ alreadyReached: true, latestViews: 999, latestLikes: 999 })], DEFAULT);
  assert.equal(outcomes[0].decision.reached, true);
  assert.equal(outcomes[0].shouldNotify, false);
});

test('threshold change rejudges unnotified notes only', () => {
  const notes = [
    note({ notePk: 1, latestViews: 60, latestLikes: 2 }),
    note({ notePk: 2, latestViews: 60, latestLikes: 2, alreadyReached: true }),
    note({ notePk: 3, latestViews: 90, latestLikes: 2 })
  ];
  const low = evaluateAll(notes, { views: 50, likes: 2 });
  assert.deepEqual(low.map((o) => o.shouldNotify), [true, false, true]);
  const high = evaluateAll(notes, { views: 100, likes: 10 });
  assert.deepEqual(high.map((o) => o.shouldNotify), [false, false, false]);
});

test('expired / unavailable / collect_error notes are not notified', () => {
  const statuses = ['expired', 'unavailable', 'collect_error'] as const;
  for (const status of statuses) {
    const o = evaluateAll([note({ status, latestViews: 100 })], DEFAULT)[0];
    assert.equal(o.decision.reached, true);
    assert.equal(o.shouldNotify, false);
  }
});
