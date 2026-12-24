import assert from 'node:assert/strict';
import test from 'node:test';
import { completeSwipe, navigate } from '../dist/state/navigation.js';

const push = (stack, route) => navigate(stack, { type: 'push', route });
const back = (stack) => navigate(stack, { type: 'back' });

test('settings and the account shortcut return to their actual source', () => {
  const account = { kind: 'settings', subview: 'account' };
  const settings = { kind: 'settings', subview: 'root' };
  for (const root of [
    { kind: 'main-chat' },
    { kind: 'work', tab: 'tasks' },
    { kind: 'notifications' },
  ]) {
    const original = [root];
    assert.deepEqual(back(push(original, account)), original);
    const inSettings = push(original, settings);
    assert.deepEqual(back(inSettings), original);
    const manage = push(inSettings, account);
    assert.deepEqual(back(manage), inSettings);
    assert.deepEqual(back(push(manage, { kind: 'add-connection' })), manage);
    assert.deepEqual(back(back(push(inSettings, { kind: 'activity' }))), original);
    assert.deepEqual(navigate(manage, { type: 'select', route: { kind: 'main-chat' } }), [
      { kind: 'main-chat' },
    ]);
    assert.deepEqual(back(original), original);
  }
});

test('a linked schedule returns to the goal without a navigation loop', () => {
  const original = [{ kind: 'notifications' }, { kind: 'work', goalId: 'g' }];
  const scheduled = push(original, { kind: 'schedules', schedule: { source: { goalId: 'g' } } });
  assert.deepEqual(back(scheduled), original);
  assert.deepEqual(push(scheduled, { kind: 'work', goalId: 'g' }), original);
  assert.equal(back(original).at(-1).kind, 'notifications');
});

test('short swipes cancel, a deliberate flick or long drag completes, reversing cancels', () => {
  assert.equal(completeSwipe(30, 22, 320), false);
  assert.equal(completeSwipe(50, 950, 320), true);
  assert.equal(completeSwipe(260, 0, 402), true);
  assert.equal(completeSwipe(155, -500, 320), false);
});
