import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPreRecallClauses } from '../dist/generation.js';

function userMsg(id, text) {
  return {
    sourceId: id,
    role: 'user',
    text,
    sourceTime: '2026-12-16T10:00:00.000Z',
  };
}

function assistantMsg(id, text) {
  return {
    sourceId: id,
    role: 'assistant',
    text,
    sourceTime: '2026-12-16T10:00:00.000Z',
  };
}

function eventMsg(id, text) {
  return {
    sourceId: id,
    role: 'event',
    origin: 'event',
    text,
    sourceTime: '2026-12-16T10:00:00.000Z',
  };
}

test('extractPreRecallClauses covers all incremental user turns even when >4 turns and last turn is verbose', () => {
  const verboseTail = Array.from(
    { length: 25 },
    (_, idx) => `Tail detail sentence number ${idx + 1} about stretching routines.`,
  ).join('\n');
  const messages = [
    userMsg('m0', 'My 5K personal best improved to 25:50 today.'),
    assistantMsg('a0', 'Great job on the 5K personal best!'),
    userMsg('m1', 'I switched to Saucony Endorphin Speed shoes.'),
    userMsg('m2', 'I train on Tuesdays and Thursdays now.'),
    userMsg('m3', 'My resting heart rate dropped to 52 bpm.'),
    userMsg('m4', 'I also signed up for the autumn half marathon.'),
    userMsg('m5', verboseTail),
  ];

  const clauses = extractPreRecallClauses([{ messages }], [], 24);
  assert.equal(clauses.length, 24);
  assert.ok(clauses.some((c) => c.includes('25:50')));
  assert.ok(clauses.some((c) => c.includes('Saucony Endorphin Speed')));
  assert.ok(clauses.some((c) => c.includes('Tuesdays and Thursdays')));
  assert.ok(clauses.some((c) => c.includes('52 bpm')));
  assert.ok(clauses.some((c) => c.includes('autumn half marathon')));
  assert.ok(clauses.some((c) => c.includes('Tail detail sentence number 1')));
  assert.ok(!clauses.some((c) => c.includes('Great job on the 5K')));
});

test('extractPreRecallClauses covers all 20 admitted events in an event batch', () => {
  const events = Array.from({ length: 20 }, (_, i) =>
    eventMsg(
      `ev:${i}`,
      `Event ${i} status changed to phase ${i + 1}.\nExtra detail for event ${i}.`,
    ),
  );

  const clauses = extractPreRecallClauses([], events, 24);
  assert.equal(clauses.length, 24);
  for (let i = 0; i < 20; i++) {
    assert.ok(
      clauses.some((c) => c.includes(`Event ${i} status changed`)),
      `expected event ${i} to be covered in pre-recall clauses`,
    );
  }
});

test('extractPreRecallClauses covers both sessions and events when both are present', () => {
  const sessions = [{ messages: [userMsg('m1', 'User moved standup to 10am.')] }];
  const events = [
    eventMsg('e1', 'Release freeze moved to Friday.'),
    eventMsg('e2', 'On-call owner switched to Alice.'),
  ];

  const clauses = extractPreRecallClauses(sessions, events, 24);
  assert.ok(clauses.some((c) => c.includes('standup to 10am')));
  assert.ok(clauses.some((c) => c.includes('Release freeze moved to Friday')));
  assert.ok(clauses.some((c) => c.includes('On-call owner switched to Alice')));
});

test('extractPreRecallClauses balances multi-session batches across every session without starving earlier sessions', () => {
  const sessions = Array.from({ length: 8 }, (_, s) => ({
    messages: Array.from({ length: 6 }, (_, t) =>
      userMsg(`s${s}:t${t}`, `Session ${s} turn ${t} update about project ${s}.`),
    ),
  }));

  const clauses = extractPreRecallClauses(sessions, [], 24);
  assert.equal(clauses.length, 24);
  for (let s = 0; s < 8; s++) {
    const forSession = clauses.filter((c) => c.startsWith(`Session ${s} `));
    assert.equal(forSession.length, 3, `expected 3 balanced clauses for session ${s}`);
    assert.ok(forSession.some((c) => c.includes('turn 0')));
    assert.ok(forSession.some((c) => c.includes('turn 5')));
  }
});

test('extractPreRecallClauses spans first-to-last groups evenly when sources exceed maxClauses and deduplicates', () => {
  const events = Array.from({ length: 40 }, (_, i) =>
    eventMsg(`ev:${i}`, `Distinct event ${i} milestone reached.`),
  );

  const clauses = extractPreRecallClauses([], events, 24);
  assert.equal(clauses.length, 24);
  assert.ok(clauses.some((c) => c.includes('Distinct event 0 ')));
  assert.ok(clauses.some((c) => c.includes('Distinct event 39 ')));
  assert.equal(new Set(clauses).size, clauses.length);
  assert.deepEqual(extractPreRecallClauses([], events, 0), []);
});
