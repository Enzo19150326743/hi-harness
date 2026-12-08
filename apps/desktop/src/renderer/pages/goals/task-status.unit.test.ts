import assert from 'node:assert/strict';
import test from 'node:test';
import { matchesTaskFilter, taskProgressPreview } from './task-status.js';

test('needs-me includes unfinished human work and agent tasks waiting for a decision', () => {
  const tasks = [
    { id: 'decide', worker: 'agent', state: 'awaiting_confirmation' },
    { id: 'delegate', worker: 'agent', state: 'in_progress' },
    { id: 'mine', worker: 'human', state: 'open' },
    { id: 'history', worker: 'human', state: 'done' },
  ] as const;
  assert.deepEqual(
    tasks.filter((task) => matchesTaskFilter(task, 'needs_me')).map((task) => task.id),
    ['decide', 'mine'],
  );
});

test('the progress preview reflects the current assistant task description', () => {
  const task = {
    worker: 'agent',
    state: 'in_progress',
    description: 'Awaiting the original for QY-18.\nTeam size: two.',
  } as const;
  assert.equal(taskProgressPreview(task), 'Awaiting the original for QY-18.');
  assert.equal(taskProgressPreview({ ...task, description: 'Verified QY-18.' }), 'Verified QY-18.');
  assert.equal(taskProgressPreview({ ...task, state: 'done' }), '');
  assert.equal(taskProgressPreview({ ...task, worker: 'human' }), '');
});
