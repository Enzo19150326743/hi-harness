import assert from 'node:assert/strict';
import test from 'node:test';
import { applyEvent, summarize } from '../dist/record.js';

const startedAt = '2026-12-01T08:00:00.000Z';

const makeRecord = () => {
  const run = {
    runId: 'r1',
    conversationId: 'c1',
    sessionId: 's1',
    trigger: { kind: 'human' },
    status: 'starting',
    startedAt,
    messages: [],
  };
  return { snapshot: { messages: [] }, record: { principalId: 'p1', run, items: {} } };
};

const fold = ({ snapshot, record }, event, now) => {
  let seq = record.run.messages.length;
  applyEvent(snapshot, record, event, () => ++seq, now);
};

test('summarize reports the first streamed text as firstReplyAt and keeps it for later items', () => {
  const state = makeRecord();
  const firstReplyAt = '2026-12-01T08:00:03.000Z';
  fold(state, { type: 'started' }, startedAt);
  fold(state, { type: 'text', itemId: 'a', mode: 'append', text: 'Hi' }, firstReplyAt);
  fold(
    state,
    { type: 'text', itemId: 'b', mode: 'append', text: ' there' },
    '2026-12-01T08:00:09.000Z',
  );
  fold(state, { type: 'terminal', state: 'succeeded' }, '2026-12-01T08:00:15.000Z');
  assert.equal(summarize(state.record.run).firstReplyAt, firstReplyAt);
  assert.equal(state.snapshot.runs.at(-1).firstReplyAt, firstReplyAt);
});

test('a run that never writes text has no firstReplyAt', () => {
  const state = makeRecord();
  fold(state, { type: 'started' }, startedAt);
  fold(state, { type: 'tool_started', callId: 't1', name: 'search' }, '2026-12-01T08:00:02.000Z');
  fold(
    state,
    { type: 'tool_completed', callId: 't1', name: 'search', failed: false },
    '2026-12-01T08:00:05.000Z',
  );
  fold(state, { type: 'terminal', state: 'succeeded' }, '2026-12-01T08:00:06.000Z');
  assert.equal(summarize(state.record.run).firstReplyAt, undefined);
});

test('runs recorded before firstReplyAt still derive it from the first text message', () => {
  const run = {
    runId: 'r2',
    conversationId: 'c2',
    sessionId: 's2',
    trigger: { kind: 'event' },
    status: 'succeeded',
    startedAt,
    endedAt: '2026-12-01T08:00:20.000Z',
    messages: [
      {
        id: 'r2:1',
        seq: 1,
        createdAt: '2026-12-01T08:00:02.000Z',
        role: 'assistant',
        origin: { kind: 'agent', id: 'hh' },
        content: [{ type: 'tool_call', callId: 't1', name: 'search' }],
      },
      {
        id: 'r2:2',
        seq: 2,
        createdAt: '2026-12-01T08:00:04.000Z',
        role: 'assistant',
        origin: { kind: 'agent', id: 'hh' },
        content: [{ type: 'text', text: 'Hello' }],
      },
    ],
  };
  assert.equal(summarize(run).firstReplyAt, '2026-12-01T08:00:04.000Z');
  const toolOnly = structuredClone(run);
  toolOnly.messages = toolOnly.messages.filter((m) =>
    m.content.every((part) => part.type !== 'text'),
  );
  assert.equal(summarize(toolOnly).firstReplyAt, undefined);
});
