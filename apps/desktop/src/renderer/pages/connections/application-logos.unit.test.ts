import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import { createApplicationLogos } from './application-logos.js';

test('cards and details share retries, while successful or abandoned logos stay idle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls: string[] = [];
  const seen: string[] = [];
  const watch = createApplicationLogos(async (_plugin, key) => {
    calls.push(key);
    if (key === 'mail' && calls.length === 1) throw new Error('transport unavailable');
    return {
      logo:
        key === 'ok' || (key === 'mail' && calls.filter((k) => k === key).length === 3) ? key : '',
    };
  });
  const card = watch('p', 'mail', (logo) => seen.push('card:' + logo));
  const detail = watch('p', 'mail', (logo) => seen.push('detail:' + logo));
  const ok = watch('p', 'ok', (logo) => seen.push(logo));
  const hidden = watch('p', 'hidden', () => assert.fail());
  const broken = watch('p', 'broken', () => assert.fail());
  await settle();
  assert.deepEqual(seen, ['ok']);
  hidden();
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(10000);
    await settle();
  }
  assert.deepEqual(seen, ['ok', 'card:mail', 'detail:mail']);
  assert.deepEqual(calls, ['mail', 'ok', 'hidden', 'broken', 'mail', 'broken', 'mail', 'broken']);
  [card, detail, ok, broken].forEach((stop) => stop());
});

test('a filter change cancels queued work and discards old results', async () => {
  let finish!: (image: { logo: string }) => void;
  const pending = new Promise<{ logo: string }>((resolve) => {
    finish = resolve;
  });
  const calls: string[] = [];
  const watch = createApplicationLogos(async (_, key) => {
    calls.push(key);
    return pending;
  });
  const stop = Array.from({ length: 18 }, (_, i) =>
    watch('p', String(i), () => assert.fail('obsolete result')),
  );
  const started = calls.length;
  assert.ok(started > 0 && started < stop.length);
  stop.forEach((end) => end());
  finish({ logo: 'old' });
  await settle();
  assert.equal(calls.length, started);
});
