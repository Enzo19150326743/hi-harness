import assert from 'node:assert/strict';
import test from 'node:test';
import { scheduleDisplayState } from './schedule-status.js';

test('a completed one-time reminder needs a receipt for that occurrence', () => {
  const once = {
    state: 'completed',
    rule: { kind: 'once', at: '2026-12-08T10:00:00+08:00' },
    lastFiredAt: null,
  } as const;
  assert.equal(scheduleDisplayState(once), 'missed');
  assert.equal(scheduleDisplayState({ ...once, lastFiredAt: '2026-12-07T02:00:00Z' }), 'missed');
  assert.equal(scheduleDisplayState({ ...once, lastFiredAt: '2026-12-08T02:00:00Z' }), 'completed');
  for (const state of ['active', 'paused', 'cancelled'] as const)
    assert.equal(scheduleDisplayState({ ...once, state }), state);
});
