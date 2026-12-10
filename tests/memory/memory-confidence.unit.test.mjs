import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initialConfidence,
  updateConfidence,
  independentSources,
} from '../../packages/memory/dist/confidence.js';
import {
  memoryGenerationPrompt,
  estimateMemorySourceTokens,
} from '../../packages/memory/dist/generation-request.js';

test('the same relationship strength moves a score less for an inference than a confirmation', () => {
  const inferred = { certainty: 'inferred', confidence: 1 };
  const confirmed = { certainty: 'confirmed', confidence: 0.9 };
  assert.equal(initialConfidence(inferred), 0.59);
  assert.equal(initialConfidence({ certainty: 'reported', confidence: 0 }), 0.6);
  for (const relation of ['support', 'contradict']) {
    const next = (e, strength) => updateConfidence(0.65, e, strength, relation);
    assert.equal(next(inferred, 0), 0.65);
    assert.ok(Math.abs(next(inferred, 0.5) - 0.65) < Math.abs(next(confirmed, 0.5) - 0.65));
    assert.ok(next(confirmed, 1) > 0 && next(confirmed, 1) < 1);
  }
  assert.equal(updateConfidence(0.65, confirmed, 0.5, 'contradict'), 0.65 * (1 - 0.45));
});

test('repeated source identifiers, origin references and copies provide no new support', () => {
  const original = { sourceId: 'a', sourceRef: 'r', text: 'first event' };
  const fresh = { sourceId: 'b', sourceRef: 's', text: 'another event' };
  assert.deepEqual(
    independentSources({ sources: [original] }, [
      { ...fresh, sourceId: 'a' },
      { ...fresh, sourceRef: 'r' },
      { ...fresh, text: ' first event ' },
      fresh,
    ]),
    [fresh],
  );
});

test('compact prompt preserves authorship, distinct receipt time and fragment numbering', () => {
  const source = Object.freeze({
    role: 'user',
    sourceId: 'source',
    text: 'literal text',
    sourceTime: 't',
    receivedAt: 't',
    origin: 'session',
    kind: 'session',
    part: 1,
    parts: 1,
  });
  const part = {
    ...source,
    receivedAt: 'later',
    part: 2,
    parts: 3,
    role: 'assistant',
    sourceId: 'reply',
  };
  const prompt = memoryGenerationPrompt({
    systemPrompt: 'organize',
    outputSchema: {},
    sessions: [source, part],
    events: [],
  });
  const { sessions } = JSON.parse(prompt.split('<input>\n')[1].split('\n</input>')[0]);
  assert.deepEqual(sessions[0], {
    role: 'user',
    sourceId: 'source',
    text: 'literal text',
    sourceTime: 't',
    origin: 'session',
  });
  assert.deepEqual(
    sessions[1],
    Object.fromEntries(Object.entries(part).filter(([k]) => k !== 'kind')),
  );
  assert.equal(estimateMemorySourceTokens(source), estimateMemorySourceTokens(sessions[0]));
  assert.equal(source.receivedAt, 't');
});

test('adjudication keeps current messages and grounded historical quotes but omits unrelated historical text', () => {
  const prior = {
    sourceId: 'old',
    sourceRef: 'origin',
    role: 'user',
    text: 'my choice and other details',
    conversationId: 'a',
  };
  const current = { ...prior, sourceId: 'new', text: 'new direct evidence' };
  const request = {
    systemPrompt: 'judge',
    outputSchema: {},
    sessions: [current],
    events: [],
    adjudication: {
      candidate: { content: 'new choice' },
      similar: [
        {
          memoryId: '1',
          content: 'choice',
          validTo: '2026-06-01T10:00:00Z',
          sources: [prior],
          evidence: [{ sourceId: 'old', quote: 'my choice' }],
        },
      ],
    },
  };
  const prompt = memoryGenerationPrompt(request);
  const data = JSON.parse(prompt.split('<input>\n')[1].split('\n</input>')[0]);
  assert.equal(data.sessions[0].text, current.text);
  assert.equal(data.adjudication.similar[0].validTo, request.adjudication.similar[0].validTo);
  assert.deepEqual(data.adjudication.similar[0].evidence, [
    { sourceId: 'old', sourceRef: 'origin', quote: 'my choice', role: 'user', conversationId: 'a' },
  ]);
  assert.ok(!prompt.includes('other details'));
  assert.equal(request.adjudication.similar[0].sources[0].text, prior.text);
});
