import assert from 'node:assert/strict';
import test from 'node:test';
import { createClock } from '../dist/clock.js';

const context = {
  scope: { tenantId: 'scheduler', accountId: 'owner', agentId: 'default' },
  principalId: 'owner',
};

test('later schedule changes do not postpone the wall-clock recheck', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  const scheduler = createClock(() => now);
  t.after(() => scheduler.close());
  const runs = [];
  scheduler.start();
  scheduler.clock.schedule(context, 'first', 120_000, async () => runs.push('first'));

  now = 30_000;
  t.mock.timers.tick(30_000);
  scheduler.clock.schedule(context, 'later', 180_000, async () => runs.push('later'));
  scheduler.clock.cancel(context, 'later');

  now = 125_000;
  t.mock.timers.tick(30_000);
  await Promise.resolve();
  assert.deepEqual(runs, ['first']);
});

test('inserting an earlier schedule replaces the pending wakeup', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  const scheduler = createClock(() => now);
  t.after(() => scheduler.close());
  const runs = [];
  scheduler.start();
  scheduler.clock.schedule(context, 'later', 5_000, async () => runs.push('later'));
  scheduler.clock.schedule(context, 'earlier', 1_000, async () => runs.push('earlier'));

  now = 1_000;
  t.mock.timers.tick(1_000);
  await Promise.resolve();
  assert.deepEqual(runs, ['earlier']);
  await scheduler.drain();

  now = 5_000;
  t.mock.timers.tick(4_000);
  await Promise.resolve();
  assert.deepEqual(runs, ['earlier', 'later']);
});
