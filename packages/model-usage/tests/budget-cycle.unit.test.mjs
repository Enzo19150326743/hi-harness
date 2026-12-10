import assert from 'node:assert/strict';
import test from 'node:test';
import { budgetCycleAt, budgetTimeProgress } from '../dist/budget-time.js';

test('the local budget resets at the exact configured minute', () => {
  const midnight = Date.parse('2026-11-25T00:00:00Z');
  const before = budgetCycleAt(midnight - 1, 'Asia/Shanghai');
  const current = budgetCycleAt(midnight, 'Asia/Shanghai');
  assert.equal(before.end, midnight);
  assert.equal(current.start, midnight);
  assert.equal(current.end, Date.parse('2026-11-26T00:00:00Z'));
});

test('a daylight-saving change produces a continuous local budget cycle', () => {
  for (const [start, end] of [
    ['2026-03-07T13:00:00Z', '2026-03-08T12:00:00Z'],
    ['2026-10-31T12:00:00Z', '2026-11-01T13:00:00Z'],
  ]) {
    const cycle = budgetCycleAt(Date.parse(start), 'America/New_York');
    assert.deepEqual(cycle, { start: Date.parse(start), end: Date.parse(end) });
    assert.equal(budgetCycleAt(cycle.end, 'America/New_York').start, cycle.end);
  }
});

test('weighted progress counts daytime fully and clamps readings outside the cycle', () => {
  const start = Date.parse('2026-11-25T08:00:00Z');
  const end = Date.parse('2026-11-26T08:00:00Z');
  const progress = (time) => budgetTimeProgress(start, end, time, 'UTC');
  assert.equal(progress(Date.parse('2026-11-25T20:00:00Z')), 12 / 15);
  assert.equal(progress(start - 1), 0);
  assert.equal(progress(end + 1), 1);
});

for (const { label, timezone, reset, previous, boundary, next } of [
  {
    label: 'a reset in a one-hour spring gap',
    timezone: 'America/New_York',
    reset: '02:30',
    previous: '2026-03-07T07:30:00Z',
    boundary: '2026-03-08T07:30:00Z',
    next: '2026-03-09T06:30:00Z',
  },
  {
    label: 'a reset in a repeated fall hour',
    timezone: 'America/New_York',
    reset: '01:30',
    previous: '2026-10-31T05:30:00Z',
    boundary: '2026-11-01T05:30:00Z',
    next: '2026-11-02T06:30:00Z',
  },
  {
    label: 'a reset in a half-hour spring gap',
    timezone: 'Australia/Lord_Howe',
    reset: '02:15',
    previous: '2026-10-02T15:45:00Z',
    boundary: '2026-10-03T15:45:00Z',
    next: '2026-10-04T15:15:00Z',
  },
  {
    label: 'midnight in a fractional UTC offset',
    timezone: 'Asia/Kathmandu',
    reset: '00:00',
    previous: '2026-11-23T18:15:00Z',
    boundary: '2026-11-24T18:15:00Z',
    next: '2026-11-25T18:15:00Z',
  },
]) {
  test(label + ' ends the old cycle and starts the next one at the same instant', () => {
    const at = Date.parse(boundary);
    assert.deepEqual(budgetCycleAt(at - 1, timezone, reset), {
      start: Date.parse(previous),
      end: at,
    });
    for (const instant of [at, at + 1, Date.parse(next) - 1]) {
      assert.deepEqual(budgetCycleAt(instant, timezone, reset), {
        start: at,
        end: Date.parse(next),
      });
    }
  });
}

for (const { label, timezone, start, end, samples } of [
  {
    label: 'a short nighttime transition cycle',
    timezone: 'UTC',
    start: '2026-11-25T02:00:00Z',
    end: '2026-11-25T06:00:00Z',
    samples: [['2026-11-25T04:30:00Z', 0.625]],
  },
  {
    label: 'a transition spanning two clipped work periods',
    timezone: 'UTC',
    start: '2026-11-25T18:00:00Z',
    end: '2026-11-26T10:00:00Z',
    samples: [
      ['2026-11-25T20:00:00Z', 2 / 7],
      ['2026-11-26T00:00:00Z', 3 / 7],
      ['2026-11-26T08:00:00Z', 5 / 7],
      ['2026-11-26T09:00:00Z', 6 / 7],
    ],
  },
  {
    label: 'a spring-forward work cycle',
    timezone: 'America/New_York',
    start: '2026-03-07T13:00:00Z',
    end: '2026-03-08T12:00:00Z',
    samples: [
      ['2026-03-08T01:00:00Z', 12 / 14.75],
      ['2026-03-08T07:00:00Z', 13.5 / 14.75],
    ],
  },
  {
    label: 'a fall-back work cycle',
    timezone: 'America/New_York',
    start: '2026-10-31T12:00:00Z',
    end: '2026-11-01T13:00:00Z',
    samples: [
      ['2026-11-01T00:00:00Z', 12 / 15.25],
      ['2026-11-01T05:30:00Z', 13.375 / 15.25],
      ['2026-11-01T06:30:00Z', 13.625 / 15.25],
    ],
  },
  {
    label: 'a half-hour daylight-saving shift',
    timezone: 'Australia/Lord_Howe',
    start: '2026-10-02T21:30:00Z',
    end: '2026-10-03T21:00:00Z',
    samples: [['2026-10-03T09:30:00Z', 12 / 14.875]],
  },
  {
    label: 'a quarter-hour local offset',
    timezone: 'Asia/Kathmandu',
    start: '2026-11-25T02:15:00Z',
    end: '2026-11-26T02:15:00Z',
    samples: [
      ['2026-11-25T08:15:00Z', 6 / 15],
      ['2026-11-25T14:15:00Z', 12 / 15],
    ],
  },
]) {
  test(label + ' weights the actual elapsed time in local work hours', () => {
    const from = Date.parse(start);
    const to = Date.parse(end);
    const progress = (instant) => budgetTimeProgress(from, to, instant, timezone);
    assert.equal(progress(from), 0);
    for (const [instant, expected] of samples) {
      assert.equal(progress(Date.parse(instant)), expected, instant);
    }
    assert.equal(progress(to), 1);
  });
}
