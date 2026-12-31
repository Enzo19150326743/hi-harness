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

test('TRAE CLI is present in the Runtime settings catalog and search', () => {
  assert.ok(runtimeDisplayOrder.includes('trae'));
  assert.equal(harnessLabels['trae'], 'TRAE CLI');
  assert.equal(runtimeIcons['trae'], './source-trae.svg');
  assert.equal(runtimeSearch('trae').matches('trae'), true);
  assert.equal(runtimeSearch('traecli').matches('trae'), true);
});

test('Kimi Code CLI is present in the Runtime settings catalog and search with dedicated icon', () => {
  assert.ok(runtimeDisplayOrder.includes('kimi'));
  assert.equal(harnessLabels.kimi, 'Kimi Code CLI');
  assert.equal(runtimeIcons.kimi, './source-kimi.svg');
  assert.equal(runtimeSearch('kimi').matches('kimi'), true);
  assert.equal(runtimeSearch('moonshot').matches('kimi'), true);
});
