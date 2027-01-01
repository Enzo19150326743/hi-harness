import assert from 'node:assert/strict';
import test from 'node:test';
import { parseOperations, planOperation, wikiFileName } from '../dist/generation-operations.js';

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

const first = { ...makeSource('Keep replies short.', undefined, 'one'), sourceRef: 'msg-1' };
const second = { ...makeSource('I prefer brief replies.', undefined, 'two'), sourceRef: 'msg-2' };

function planPreference(
  sources,
  { old, confidence = 0.9, conflict = false, promoted = false, global = true } = {},
) {
  const content = sources[0].text;
  const path = old && wikiFileName(old.memoryId);
  const candidate = {
    ...makeCandidate(content, confidence),
    type: old?.type ?? 'user',
    certainty: confidence >= 0.8 ? 'confirmed' : 'inferred',
    evidence: sources.map(({ sourceId, text }) => ({ sourceId, quote: text })),
  };
  return planOperation(
    {
      type: old && !conflict ? 'edit' : 'add',
      memory_type: candidate.type,
      global,
      description: content,
      confidence,
      edit_target: old && !conflict ? path : null,
      target: old
        ? [{ memory_path: path, type: conflict ? 'conflict' : 'merge', global: old.global }]
        : [],
      update_time: '2026-12-10 10:00:00',
    },
    candidate,
    sources,
    new Map(old ? [[path, old]] : []),
    'batch',
    old ? 'replacement' : 'initial',
    first.sourceTime,
    new Set(),
    new Set(promoted ? [old.memoryId] : []),
  );
}

test('one direct mention stays searchable as a situational preference', () => {
  const { addition } = planPreference([first]);
  assert.equal(addition.global, false);
  assert.equal(addition.preferenceScope, 'situational');
  assert.equal(addition.content, first.text);
  assert.deepEqual(addition.sources, [first]);
});

test('repeated IDs, references and trimmed text cannot corroborate on add or edit', () => {
  const old = planPreference([first]).addition;
  for (const duplicate of [
    { ...second, sourceId: first.sourceId },
    { ...second, sourceRef: first.sourceRef },
    { ...second, text: '  ' + first.text + ' ' },
  ]) {
    assert.equal(planPreference([first, duplicate]).addition.global, false);
    assert.deepEqual(planPreference([duplicate], { old }).changes, []);
  }
});

test('independent support promotes only when requested and combined confidence reaches the threshold', () => {
  const old = planPreference([first], { confidence: 0.7 }).addition;
  const merge = (global) => planPreference([second], { old, confidence: 0.5, global }).changes[0];
  assert.equal(merge(false).global, false);
  const updated = merge(true);
  assert.equal(updated.confidence, 0.85);
  assert.equal(updated.global, true);
  assert.equal(updated.preferenceScope, 'general');
  assert.equal(updated.memoryId, old.memoryId);
  assert.equal(planPreference([first, second]).addition.global, true);
});

test('two weak inferences stay below the promotion threshold', () => {
  const old = planPreference([first], { confidence: 0.6 }).addition;
  const [updated] = planPreference([second], { old, confidence: 0.6 }).changes;
  assert.equal(updated.confidence, 0.84);
  assert.equal(updated.global, false);
});

test('untrusted evidence cannot corroborate a preference in either order or alongside a replay', () => {
  const old = planPreference([first]).addition;
  for (const source of [
    { ...second, origin: 'event' },
    { ...second, role: 'assistant' },
    { ...second, preferenceEligible: false },
  ]) {
    assert.deepEqual(planPreference([source], { old }).changes, []);
    assert.equal(planPreference([first, source]).addition.global, false);
    const untrusted = planPreference([source]).addition;
    assert.equal(planPreference([first], { old: untrusted }).changes[0].global, false);
    assert.deepEqual(planPreference([first, source], { old }).changes, []);
  }
});

test('restoring an earlier preference alongside untrusted or stale evidence keeps confidence unchanged', () => {
  const changed = makeSource('Give detailed replies.', '2026-12-12T10:00:00.000Z', 'changed');
  const base = planPreference([first]).addition;
  const [old] = planPreference([changed], { old: base }).changes;
  const again = makeSource(first.text, '2026-12-13T10:00:00.000Z', 'again');
  const card = {
    ...makeSource('Concise', '2026-12-13T10:00:00.000Z', 'card'),
    preferenceEligible: false,
  };
  const stale = makeSource('I like short replies.', '2026-12-11T10:00:00.000Z', 'stale');
  const late = { ...again, sourceTime: stale.sourceTime };
  assert.deepEqual(planPreference([stale], { old }).changes, []);
  for (const citation of [card, stale]) {
    assert.deepEqual(planPreference([late, citation], { old }).changes, []);
    const { changes } = planPreference([again, citation], { old });
    assert.equal(changes.length, 1, citation.sourceId);
    assert.equal(changes[0].content, first.text);
    assert.equal(changes[0].confidence, old.confidence);
    assert.ok(changes[0].sources.some((source) => source.sourceId === again.sourceId));
  }
});

test('a direct correction inherits promotion only from a promoted conflict target', () => {
  const old = planPreference([first, second]).addition;
  const correction = makeSource('Give detailed replies.');
  const replace = (overrides) =>
    planPreference([correction], {
      old,
      conflict: true,
      promoted: true,
      confidence: 0.85,
      ...overrides,
    }).addition;
  assert.equal(replace().global, true);
  assert.equal(replace().preferenceScope, 'general');
  assert.equal(replace({ promoted: false }).global, false);
  assert.equal(replace({ confidence: 0.84 }).global, false);
  assert.equal(replace({ global: false }).global, false);
});

test('an event cannot promote a reflection using historical or stale user evidence', () => {
  const old = {
    ...makeDoc('reflection', 'Prefer concise responses.', first.sourceTime, 0.84),
    type: 'reflection',
    sources: [first, second],
    global: false,
  };
  const event = { ...makeSource('A short reply was requested.'), origin: 'event', role: 'event' };
  const [updated] = planPreference([event], { old }).changes;
  assert.ok(updated.confidence >= 0.85);
  assert.equal(updated.global, false);
  const stale = makeSource('Keep it brief.', '2026-12-01T10:00:00.000Z', 'stale');
  assert.deepEqual(planPreference([stale, event], { old }).changes, []);
});

test('an edit can withdraw global eligibility from an existing observation', () => {
  const old = { ...makeDoc('obs', 'Project ownership'), global: true };
  const [updated] = planPreference([first], { old, promoted: true, global: null }).changes;
  assert.equal(updated.global, undefined);
});

function planCheck(
  sources,
  condition,
  { old, replace, siblings = [], confidence = 0.9, global = false, cited, forgotten } = {},
) {
  const { text, sourceTime } = sources[0];
  const evidence = sources.map(({ sourceId, text }) => ({ sourceId, quote: text }));
  const edit = old && !replace;
  const op = {
    type: edit ? 'edit' : 'add',
    memory_type: 'user',
    title: 'RX42 pricing',
    description: text,
    content: text,
    confidence,
    check_scope: 'RX42',
    check_source: condition,
    global,
    edit_target: edit ? 'M1' : null,
    target: replace
      ? [old, ...siblings].map((doc) => ({
          memory_path: wikiFileName(doc.memoryId),
          type: 'conflict',
          global: false,
        }))
      : [],
    occur_date: null,
    valid_to: null,
    update_time: '2026-12-10 10:00:00',
    evidence: cited ?? evidence,
  };
  const { byKey, memories, docs } = parseOperations([op], {
    sessions: sources,
    events: [],
    environment: { now: sourceTime, timezone: 'UTC' },
    existingContext: { memories: old ? [old, ...siblings] : [], superseded: {}, promotedIds: [] },
  });
  const [candidate] = memories;
  return planOperation(
    byKey.get(candidate.key),
    { ...candidate, evidence },
    sources,
    docs,
    'batch',
    old ? 'replacement' : 'initial',
    sourceTime,
    new Set(forgotten ? [old.memoryId] : []),
    new Set(),
  );
}

const thisGroup = { kind: 'quoted_group', quote: 'only in this group' };
const allGroups = { kind: 'all_groups', quote: 'all groups' };
const check = {
  ...makeSource('Count RX42 fees only in this group.', '2026-12-01T10:00:00.000Z', 'message:1'),
  followupGroup: 'room-a',
};

test('a quoted update identifies a group only when the user explicitly limits the check', () => {
  const ordinary = { ...check, text: 'Count RX42 fees.' };
  assert.equal(planCheck([ordinary], null).addition.checkGroup, undefined);
  for (const kind of ['quoted_group', 'quoted_resource', 'all_groups']) {
    assert.equal(planCheck([ordinary], { kind, quote: 'RX42' }).addition.checkGroup, null);
  }
  // A legacy organizer cannot say whether the author intended a restriction.
  assert.equal(planCheck([check], undefined).addition.checkGroup, null);
  const bound = planCheck([check], thisGroup, { global: true }).addition;
  assert.equal(bound.checkGroup, 'room-a');
  assert.equal(bound.global, false);
  for (const override of [
    { followupGroup: null },
    { sourceId: 'event:1' },
    { goalId: 'private' },
    { role: 'assistant' },
    { preferenceEligible: false },
    { origin: 'event' },
  ]) {
    assert.equal(planCheck([{ ...check, ...override }], thisGroup).addition.checkGroup, null);
  }
});

test('a newer identical instruction can move a check without adding corroboration', () => {
  const old = planCheck([check], thisGroup).addition;
  const next = { ...makeSource(check.text, undefined, 'message:2'), followupGroup: 'room-b' };
  const [moved] = planCheck([next], thisGroup, { old }).changes;
  assert.equal(moved.memoryId, old.memoryId);
  assert.equal(moved.checkGroup, 'room-b');
  assert.equal(moved.confidence, old.confidence);
  assert.equal(moved.evidence.at(-1).sourceId, next.sourceId);
  assert.deepEqual(planCheck([check], thisGroup, { old: moved }).changes, []);
  const stale = { ...check, sourceId: 'message:3' };
  assert.deepEqual(planCheck([stale], thisGroup, { old: moved }).changes, []);
  const withdrawn = planCheck([next], thisGroup, { old, forgotten: true });
  assert.deepEqual(withdrawn.changes, []);
  assert.equal(withdrawn.addition, undefined);
});

test('edits and replacements preserve the restriction until the user changes it', () => {
  const old = planCheck([check], thisGroup).addition;
  const correction = makeSource('Count RX42 shipping too.', undefined, 'message:2');
  const [edited] = planCheck([correction], null, { old, global: true }).changes;
  assert.equal(edited.checkGroup, 'room-a');
  assert.equal(edited.global, false);
  const replaced = planCheck([correction], null, { old, replace: true });
  assert.equal(replaced.removals[0].memoryId, old.memoryId);
  assert.equal(replaced.addition.checkGroup, 'room-a');
  const broaden = makeSource('Count RX42 fees in all groups.', undefined, 'message:3');
  assert.equal(planCheck([broaden], allGroups).addition.checkGroup, null);
  assert.equal(planCheck([broaden], allGroups, { old }).changes[0].checkGroup, null);
  const direct = { ...broaden, followupOwner: 'alice' };
  const owned = planCheck([{ ...check, followupOwner: 'alice' }], thisGroup).addition;
  assert.equal(planCheck([direct], allGroups, { old: owned }).changes[0].checkGroup, 'all_groups');
  const event = { ...broaden, role: 'event', origin: 'event' };
  assert.deepEqual(planCheck([event], allGroups, { old }).changes, []);
});

test('a recovered quote or an earlier question cannot broaden a check', () => {
  const old = planCheck([check], thisGroup).addition;
  const question = makeSource('RX42 in all groups?', '2026-12-05T10:00:00.000Z', 'message:2');
  const reply = makeSource('No, keep RX42 here.', undefined, 'message:3');
  const earlier = planCheck([reply, question], allGroups, { old });
  assert.equal(earlier.changes[0].checkGroup, null);
  // Evidence recovery matched the text in a different message from the one originally cited.
  const cited = [{ sourceId: reply.sourceId, quote: question.text }];
  const recovered = planCheck([question], allGroups, { old, cited });
  assert.equal(recovered.changes[0].checkGroup, null);
});

test('corrections inherit only applicable restrictions, even when a conflicted rule survives', () => {
  const old = planCheck([check], thisGroup).addition;
  const correction = makeSource('Count RX42 shipping instead.', undefined, 'message:2');
  const other = { ...old, memoryId: 'other', checkGroup: 'room-b', checkScope: 'LY97' };
  for (const confidence of [0.6, 0.9]) {
    const replace = (target, siblings = []) =>
      planCheck([correction], null, { old: target, siblings, replace: true, confidence });
    assert.equal(replace(other).addition.checkGroup, undefined);
    assert.equal(
      replace({ ...old, checkScope: '「Marina」ＲＸ４２' }).addition.checkGroup,
      'room-a',
    );
    assert.equal(replace({ ...old, checkScope: 'RX42 / LY97' }).addition.checkGroup, null);
    assert.equal(replace({ ...old, checkScope: 'RX42-US' }).addition.checkGroup, undefined);
    assert.equal(replace(old, [other]).addition.checkGroup, 'room-a');
    assert.equal(replace(old, [{ ...other, checkScope: 'ｒｘ４２' }]).addition.checkGroup, null);
    assert.equal(replace({ ...old, checkGroup: null }).addition.checkGroup, null);
    // An intervening edit can clear the project tag while retaining its group.
    assert.equal(replace({ ...old, checkScope: undefined }).addition.checkGroup, 'room-a');
  }
});

test('a conflict cannot borrow a verified source from another principal or invent an owner', () => {
  const old = planCheck([{ ...check, followupOwner: 'alice' }], thisGroup).addition;
  const correction = makeSource('Count RX42 shipping instead.', undefined, 'message:2');
  const replace = (followupOwner) =>
    planCheck([{ ...correction, followupOwner }], null, { old, replace: true }).addition;
  for (const owner of ['bob', undefined]) {
    const denied = replace(owner);
    assert.equal(denied.checkGroup, null);
    assert.equal(denied.sources[0].followupGroup, undefined);
  }
  const corrected = replace('alice');
  assert.deepEqual(corrected.sources, [{ ...correction, followupOwner: 'alice' }]);
  assert.deepEqual(corrected.inheritedCheckBinding, {
    group: 'room-a',
    sourceId: correction.sourceId,
  });
  assert.deepEqual(corrected.evidence, [{ sourceId: correction.sourceId, quote: correction.text }]);
});
