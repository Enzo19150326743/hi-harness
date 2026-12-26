import assert from 'node:assert/strict';
import test from 'node:test';
import {
  harnessLabels,
  runtimeDisplayOrder,
  runtimeIcons,
  runtimeSearch,
} from './runtime-labels.js';

test('Qwen Code is present in the Runtime settings catalog and search', () => {
  assert.ok(runtimeDisplayOrder.includes('qwen-code'));
  assert.equal(harnessLabels['qwen-code'], 'Qwen Code');
  assert.equal(runtimeIcons['qwen-code'], './source-qwen.svg');
  assert.equal(runtimeSearch('qwen').matches('qwen-code'), true);
});
