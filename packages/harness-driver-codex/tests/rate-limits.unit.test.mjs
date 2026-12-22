import assert from 'node:assert/strict';
import test from 'node:test';
import { codexRateLimits } from '../dist/adapters/codex-rate-limits.js';

test('legacy Codex quota windows omit account details and preserve a real zero', () => {
  assert.deepEqual(
    codexRateLimits({
      rateLimits: {
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: null },
        secondary: { usedPercent: 0, windowDurationMins: 10080, resetsAt: 1893456000 },
        credits: { balance: 'private' },
      },
      rateLimitsByLimitId: null,
    }),
    [
      { remainingPercent: 0, windowMinutes: 300 },
      { remainingPercent: 100, windowMinutes: 10080, resetsAt: 1893456000 },
    ],
  );
});

test('the keyed view wins over its legacy mirror and skips malformed windows independently', () => {
  assert.deepEqual(
    codexRateLimits({
      rateLimits: { limitId: 'codex', primary: { usedPercent: 0 }, secondary: null },
      rateLimitsByLimitId: {
        codex: { primary: { usedPercent: null }, secondary: { usedPercent: 72 } },
        fast: {
          limitName: 'Fast model',
          primary: { usedPercent: 10 },
          secondary: { usedPercent: -1 },
        },
        missing: { primary: { usedPercent: 101 }, secondary: null },
      },
    }),
    [{ remainingPercent: 28 }, { name: 'Fast model', remainingPercent: 90 }],
  );
  for (const value of [null, {}, { rateLimits: { primary: null, secondary: null } }]) {
    assert.deepEqual(codexRateLimits(value), []);
  }
});
