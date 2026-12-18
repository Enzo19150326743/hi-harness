import assert from 'node:assert/strict';
import test from 'node:test';
import { findHanPreviewAnchor } from '../dist/index.js';

test('Han preview offsets use UTF-16 and favor the first equally long phrase', () => {
  const content = '📋说明：𠮷野家。项目组。';
  const query = 'x'.repeat(32_000) + '项目组去了𠮷野家吗？';
  assert.equal(findHanPreviewAnchor(content, query), content.indexOf('𠮷野家'));
  assert.equal(findHanPreviewAnchor(content, '𠮷'), 0);
});

test('a match can start inside a shorter hit but cannot span punctuation', () => {
  const content = '前言：甲乙丙丁戊。';
  assert.equal(findHanPreviewAnchor(content, '甲乙，乙丙丁戊'), content.indexOf('乙丙丁戊'));
  assert.equal(findHanPreviewAnchor(content, '甲乙，丙丁戊'), content.indexOf('丙丁戊'));
});
