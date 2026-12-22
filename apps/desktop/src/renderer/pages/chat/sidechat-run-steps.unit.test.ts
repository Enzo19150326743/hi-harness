import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatSnapshot } from '@hi-harness/contracts';
import { runToolLabel } from './run-progress.js';
import { buildRunSteps, displayCommand, stepKind, summarizeSteps } from './sidechat-run-steps.js';

test('pair overlapping calls in start order across a bounded snapshot', () => {
  const events: ChatSnapshot['events'] = [];
  function add(type: 'tool_started' | 'tool_completed', callId: string, runId = 'r') {
    const base = {
      callId,
      name: 'CommandExecution',
      nativeRunId: runId,
      sequence: events.length + 1,
    };
    events.push({
      runId,
      event:
        type === 'tool_started'
          ? { ...base, type, input: callId }
          : { ...base, type, output: 'out ' + callId, failed: callId === 'b' },
    });
  }
  add('tool_started', 'a', 'previous');
  add('tool_completed', 'a');
  add('tool_started', 'b');
  add('tool_started', 'c');
  add('tool_completed', 'c');
  add('tool_completed', 'b');
  add('tool_started', 'b');
  const steps = buildRunSteps(events, 'r');
  assert.deepEqual(
    steps.map((s) => [s.input, s.output, s.isError]),
    [
      ['', 'out a', false],
      ['b', 'out b', true],
      ['c', 'out c', false],
      ['b', '', false],
    ],
  );
  assert.equal(summarizeSteps(steps), '运行 4 条命令');
  assert.deepEqual(buildRunSteps(undefined, 'r'), []);
});

test('show descriptions or compact commands while preserving quoted arguments', () => {
  assert.equal(
    displayCommand('/bin/zsh -lc "cd /tmp/project && export CI=1; pnpm test && echo done"'),
    'pnpm test',
  );
  assert.equal(displayCommand('bash -c \'export A=1\ncd dir && echo "a && b"\''), 'echo "a && b"');
  assert.equal(displayCommand('{"cmd":"git status","description":"Check status"}'), 'Check status');
  assert.equal(displayCommand('{"command":"git   status"}'), 'git status');
  assert.equal(displayCommand('a'.repeat(100)), 'a'.repeat(79) + '…');
});

test('preview truncated wrappers and preserve shell arguments and redirections', () => {
  assert.equal(displayCommand('/bin/zsh -lc "cd /tmp/app && pnpm test …'), 'pnpm test …');
  assert.equal(displayCommand('pnpm test 2>&1 && echo done'), 'pnpm test 2>&1');
  assert.equal(displayCommand('echo a\\&b'), 'echo a\\&b');
  assert.equal(displayCommand('echo "a\\"; b" && done'), 'echo "a\\"; b"');
  assert.equal(displayCommand("echo 'a&b' &>log; done"), "echo 'a&b' &>log");
});

test('group aliases by first appearance and include unseen or unclassified calls in the remainder', () => {
  const steps = [
    'CommandExecution',
    'Read',
    'exec_command',
    'apply_patch',
    'Grep',
    'webSearch',
    'custom',
  ].map((name) => ({ kind: stepKind(name) }) as const);
  assert.deepEqual(
    steps.map((s) => s.kind),
    ['command', 'read', 'command', 'edit', 'search', 'web', 'other'],
  );
  assert.equal(summarizeSteps(steps, 9), '运行 2 条命令、读取 1 个文件、其他 6 项');
  assert.equal(summarizeSteps([]), '');
  assert.equal(runToolLabel('CommandExecution'), '执行命令');
  assert.equal(runToolLabel('custom'), '执行操作');
});
