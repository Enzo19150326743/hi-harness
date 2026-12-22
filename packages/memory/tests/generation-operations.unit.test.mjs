import assert from 'node:assert/strict';
import test from 'node:test';
import { planOperation, wikiFileName } from '../dist/generation-operations.js';

function makeDoc(memoryId, content, sourceTime = '2026-12-01T10:00:00.000Z', confidence = 0.9) {
  return {
    memoryId,
    batchId: 'batch-old',
    createdAt: sourceTime,
    updatedAt: sourceTime,
    origin: 'memory-compress',
    type: 'observation',
    title: `Old ${memoryId}`,
    description: content,
    content,
    confidence,
    initialConfidence: confidence,
    certainty: 'confirmed',
    applicability: 'user',
    preferenceScope: null,
    originalTime: null,
    occurredAt: null,
    validTo: null,
    validFrom: null,
    uncertainty: null,
    occurDate: null,
    validToDate: null,
    updateTime: '2026-12-01 10:00:00',
    evidence: [{ sourceId: `src-${memoryId}`, quote: content }],
    sources: [
      {
        sourceId: `src-${memoryId}`,
        role: 'user',
        origin: 'session',
        preferenceEligible: true,
        sourceTime,
        receivedAt: sourceTime,
        timezone: 'UTC',
        text: content,
      },
    ],
  };
}

function makeCandidate(content, confidence = 0.9, sourceId = 'src-new') {
  return {
    type: 'observation',
    title: 'Updated fact',
    content,
    confidence,
    certainty: 'confirmed',
    applicability: 'user',
    preferenceScope: null,
    originalTime: null,
    occurredAt: null,
    validTo: null,
    validFrom: null,
    uncertainty: null,
    evidence: [{ sourceId, quote: content }],
  };
}

function makeSource(content, sourceTime = '2026-12-10T10:00:00.000Z', sourceId = 'src-new') {
  return {
    sourceId,
    role: 'user',
    origin: 'session',
    preferenceEligible: true,
    sourceTime,
    receivedAt: sourceTime,
    timezone: 'UTC',
    text: content,
  };
}

test('planOperation preserves new fact as addition when edit_target is also marked conflict and deleted below threshold', () => {
  const oldDoc = makeDoc('m1', 'User has 30 dozen eggs in the fridge.');
  const path = wikiFileName(oldDoc.memoryId);
  const docs = new Map([[path, oldDoc]]);
  const content = 'User has 20 dozen eggs in the fridge.';
  const op = {
    type: 'edit',
    memory_type: 'observation',
    check_scope: null,
    description: content,
    content,
    confidence: 0.9,
    edit_target: path,
    global: false,
    target: [{ memory_path: path, type: 'conflict', global: false }],
    occur_date: null,
    valid_to: null,
    update_time: '2026-12-10 10:00:00',
    title: 'Egg stock',
    evidence: [{ sourceId: 'src-new', quote: content }],
  };

  const planned = planOperation(
    op,
    makeCandidate(content, 0.9),
    [makeSource(content)],
    docs,
    'batch-new',
    'batch-new:0000',
    '2026-12-10T10:00:00.000Z',
    new Set(),
    new Set(),
  );

  assert.equal(planned.removals.length, 1);
  assert.equal(planned.removals[0].memoryId, 'm1');
  assert.ok(planned.removals[0].confidence < 0.3);
  assert.deepEqual(planned.changes, []);
  assert.ok(planned.addition, 'new memory must not be silently dropped');
  assert.equal(planned.addition.content, content);
  assert.equal(planned.addition.confidence, 0.9);
});

test('planOperation decays conflicted edit_target without overwriting its content and emits new fact as addition when above threshold', () => {
  const oldDoc = makeDoc('m1', 'User has 30 dozen eggs in the fridge.');
  const path = wikiFileName(oldDoc.memoryId);
  const docs = new Map([[path, oldDoc]]);
  const content = 'User has 20 dozen eggs in the fridge.';
  const op = {
    type: 'edit',
    memory_type: 'observation',
    check_scope: null,
    description: content,
    content,
    confidence: 0.5,
    edit_target: path,
    global: false,
    target: [{ memory_path: path, type: 'conflict', global: false }],
    occur_date: null,
    valid_to: null,
    update_time: '2026-12-10 10:00:00',
    title: 'Egg stock',
    evidence: [{ sourceId: 'src-new', quote: content }],
  };

  const planned = planOperation(
    op,
    makeCandidate(content, 0.5),
    [makeSource(content)],
    docs,
    'batch-new',
    'batch-new:0000',
    '2026-12-10T10:00:00.000Z',
    new Set(),
    new Set(),
  );

  assert.deepEqual(planned.removals, []);
  assert.equal(planned.changes.length, 1);
  assert.equal(planned.changes[0].memoryId, 'm1');
  assert.equal(planned.changes[0].content, oldDoc.content);
  assert.equal(planned.changes[0].title, oldDoc.title);
  assert.equal(planned.changes[0].confidence, 0.45);
  assert.ok(planned.addition, 'new memory must still be added at full confidence');
  assert.equal(planned.addition.content, content);
  assert.equal(planned.addition.confidence, 0.5);
});

test('planOperation still skips obsolete edit+conflict operations when new evidence is older', () => {
  const oldDoc = makeDoc('m1', 'User has 20 dozen eggs in the fridge.', '2026-12-10T10:00:00.000Z');
  const path = wikiFileName(oldDoc.memoryId);
  const docs = new Map([[path, oldDoc]]);
  const content = 'User has 30 dozen eggs in the fridge.';
  const op = {
    type: 'edit',
    memory_type: 'observation',
    check_scope: null,
    description: content,
    content,
    confidence: 0.9,
    edit_target: path,
    global: false,
    target: [{ memory_path: path, type: 'conflict', global: false }],
    occur_date: null,
    valid_to: null,
    update_time: '2026-12-01 10:00:00',
    title: 'Egg stock',
    evidence: [{ sourceId: 'src-old-late', quote: content }],
  };

  const planned = planOperation(
    op,
    makeCandidate(content, 0.9, 'src-old-late'),
    [makeSource(content, '2026-12-01T10:00:00.000Z', 'src-old-late')],
    docs,
    'batch-late',
    'batch-late:0000',
    '2026-12-11T10:00:00.000Z',
    new Set(),
    new Set(),
  );

  assert.deepEqual(planned.changes, []);
  assert.deepEqual(planned.removals, []);
  assert.equal(planned.addition, undefined);
});

test('planOperation updates edit_target in place while deleting conflicted sibling entries', () => {
  const m2 = makeDoc('m2', 'User bought three tops at H&M.');
  const m5 = makeDoc('m5', 'User has three tops from H&M.');
  const path2 = wikiFileName(m2.memoryId);
  const path5 = wikiFileName(m5.memoryId);
  const docs = new Map([
    [path2, m2],
    [path5, m5],
  ]);
  const content = 'User has bought five tops at H&M in total.';
  const op = {
    type: 'edit',
    memory_type: 'observation',
    check_scope: null,
    description: content,
    content,
    confidence: 0.9,
    edit_target: path5,
    global: false,
    target: [
      { memory_path: path5, type: 'merge', global: false },
      { memory_path: path2, type: 'conflict', global: false },
    ],
    occur_date: null,
    valid_to: null,
    update_time: '2026-12-10 10:00:00',
    title: 'H&M tops count',
    evidence: [{ sourceId: 'src-new', quote: content }],
  };

  const planned = planOperation(
    op,
    makeCandidate(content, 0.9),
    [makeSource(content)],
    docs,
    'batch-new',
    'batch-new:0000',
    '2026-12-10T10:00:00.000Z',
    new Set(),
    new Set(),
  );

  assert.equal(planned.removals.length, 1);
  assert.equal(planned.removals[0].memoryId, 'm2');
  assert.equal(planned.changes.length, 1);
  assert.equal(planned.changes[0].memoryId, 'm5');
  assert.equal(planned.changes[0].content, content);
  assert.equal(planned.addition, undefined);
});
