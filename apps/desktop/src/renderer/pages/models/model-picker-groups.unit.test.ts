import assert from 'node:assert/strict';
import test from 'node:test';
import type { RuntimeModel } from '@hi-harness/contracts';
import {
  modelBaseKey,
  modelSelectionKey,
  resolveEffectiveEffort,
  formatEffortLabel,
} from './model-catalog.js';
import {
  sectionLimits,
  pickerSections,
  resolvePickerLevels,
  visibleGroups,
} from './model-picker-groups.js';

const model = (id: string): RuntimeModel => ({ id, name: id, source: 'native' });
test('seven primary rows preserve the active choice and defaults and search reaches hidden metadata', () => {
  const models = Array.from({ length: 11 }, (_, i) => model('model-' + i));
  Object.assign(models[7]!, {
    vendor: 'Acme',
    provider: 'Local',
    sourceName: 'Workspace',
    groupLabel: 'Core',
  });
  models[9]!.isDefault = true;
  const groups = pickerSections(models, 'Codex')[0]!.groups;
  const { items, more } = visibleGroups(groups, '', false, models[10]);
  assert.equal(items.length, 7);
  assert.equal(more, 4);
  assert.deepEqual(
    items.slice(-2).map((g) => g.models[0]!.id),
    ['model-9', 'model-10'],
  );
  for (const term of ['ACME', 'local', 'workspace', 'core', 'model-7'])
    assert.deepEqual(visibleGroups(groups, term, false).items, [groups[7]]);
  assert.equal(visibleGroups(groups, '', true).items.length, 11);
  assert.equal(visibleGroups(groups, 'model-', false).more, 0);
});
test('sections preserve source order, collapse and sort legacy levels, and retain disabled variants', () => {
  const legacy = { groupKey: 'g', catalogSource: { id: 'provider', label: 'Custom', order: 1 } };
  const sections = pickerSections(
    [
      model('native'),
      { ...model('two'), ...legacy, levelKey: 'high', available: false },
      { ...model('one'), ...legacy, levelKey: 'low' },
      model('native'),
    ],
    'Codex',
  );
  assert.deepEqual(
    sections.map((s) => s.label),
    ['Custom', 'Codex'],
  );
  assert.deepEqual(
    sections.map((s) => s.groups.length),
    [1, 1],
  );
  const levels = resolvePickerLevels(sections[0]!.groups[0]!, { id: 'one' });
  assert.deepEqual(
    levels.map((l) => [l.model, l.selected, l.disabled]),
    [
      [{ id: 'one' }, true, false],
      [{ id: 'two' }, false, true],
    ],
  );
  assert.deepEqual(resolvePickerLevels(sections[1]!.groups[0]!), []);
});
test('native effort is part of exact selection only and unsupported effort falls back safely', () => {
  const native = {
    ...model('x'),
    reasoningEfforts: ['high', 'low', 'low'],
    defaultReasoningEffort: 'low',
  };
  const selected = { id: 'x', reasoningEffort: 'high' };
  assert.equal(modelBaseKey(selected), modelBaseKey(native));
  assert.notEqual(modelSelectionKey(selected), modelSelectionKey(native));
  assert.equal(resolveEffectiveEffort(native, { id: 'other', reasoningEffort: 'max' }), 'low');
  assert.equal(resolveEffectiveEffort(model('pi'), selected), undefined);
  assert.equal(formatEffortLabel('future'), 'Future');
  const levels = resolvePickerLevels({ id: 'g', models: [native] }, selected);
  assert.deepEqual(
    levels.map((l) => [l.model.reasoningEffort, l.selected]),
    [
      ['low', false],
      ['high', true],
    ],
  );
});

test('seven slots are shared by source and spare slots return to larger sections', () => {
  const sources = pickerSections(
    Array.from({ length: 6 }, (_, index) => [
      model('native-' + index),
      { ...model('company-' + index), source: 'custom' as const, catalogSource: { id: 'COMPANY' } },
      { ...model('custom-' + index), source: 'custom' as const },
    ]).flat(),
    'Codex',
  );
  const counts = (sections: typeof sources) => [...sectionLimits(sections).values()];
  assert.deepEqual(counts(sources), [3, 2, 2]);
  assert.deepEqual(counts(sources.slice(0, 2)), [4, 3]);
  sources[1]!.groups.length = 1;
  assert.deepEqual(counts(sources.slice(0, 2)), [6, 1]);
});

test('multiple default models never overflow a section quota and keep the active selection first', () => {
  const models = Array.from({ length: 6 }, (_, index) => ({
    ...model('multi-' + index),
    ...(index < 4 ? { isDefault: true } : {}),
  }));
  const groups = pickerSections(models, 'OpenCode')[0]!.groups;
  const { items, more } = visibleGroups(groups, '', false, models[5], 3);
  assert.equal(items.length, 3);
  assert.equal(more, 3);
  assert.deepEqual(
    items.map((g) => g.models[0]!.id),
    ['multi-0', 'multi-1', 'multi-5'],
  );
});

test('dynamic model-specific efforts order off/on and never carry unsupported effort across models', () => {
  const tiered = {
    ...model('kimi-tiered'),
    reasoningEfforts: ['max', 'low', 'high'],
    defaultReasoningEffort: 'high',
  };
  const binary = {
    ...model('kimi-binary'),
    reasoningEfforts: ['on', 'off'],
    defaultReasoningEffort: 'off',
  };
  const binaryNoDefault = {
    ...model('kimi-binary-nodefault'),
    reasoningEfforts: ['on', 'off'],
  };
  const binaryLevels = resolvePickerLevels({ id: 'g', models: [binary] }, undefined);
  assert.deepEqual(
    binaryLevels.map((level) => [level.model.reasoningEffort, level.selected]),
    [
      ['off', true],
      ['on', false],
    ],
  );
  // Switching from 'max' on a tiered model to an off/on model must not carry 'max'.
  assert.equal(resolveEffectiveEffort(binary, { id: tiered.id, reasoningEffort: 'max' }), 'off');
  assert.equal(
    resolveEffectiveEffort(binaryNoDefault, { id: tiered.id, reasoningEffort: 'max' }),
    undefined,
  );
  assert.equal(resolveEffectiveEffort(binary, { id: tiered.id, reasoningEffort: 'on' }), 'on');
});
