import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { archiveDocumentContent } from '../dist/renderer/pages/archive/archive-document-content.js';

const template = readFileSync(
  new URL('../../../packages/prompts/templates/memory/user.v1.md', import.meta.url),
  'utf8',
);

test('reading and editing a fresh runtime template starts with an empty profile', () => {
  const content = archiveDocumentContent('user', template, template);
  assert.equal(content.summary, undefined);
  assert.equal(content.editable, '');
});

test('profile display keeps filled sections and prioritizes active preferences', () => {
  const profile = template.replace('- 母语：', '- 母语：中文');
  const managed =
    '<!-- hh-memory:start -->\n- 先给结论 [偏好 Wiki](<wiki/preference.md>)\n<!-- hh-memory:end -->';
  const actual = archiveDocumentContent('user', profile + '\n' + managed + '\n', template);
  assert.equal(actual.summary, '先给结论');
  assert.equal(actual.editable, profile.trimEnd() + '\n\n- 先给结论');
});

test('editing keeps custom headings, notes, and empty fields outside the seed', () => {
  const custom = '# 自定义画像\n\n> 这里是我自己的说明。\n\n- 母语：\n\n## 待补充';
  assert.equal(archiveDocumentContent('user', custom, template).editable, custom);
  const combined = template + '\n## 自定义分组\n\n- 待确认：';
  assert.equal(archiveDocumentContent('user', combined, template).editable, combined);
});

test('the profile preview shows learned text without Markdown or wiki paths', () => {
  const block =
    '<!-- hh-memory:start -->\n## Preferences\n\n- **Reports**：Lead with results（[详情](<../wiki/id.md>)）\n<!-- hh-memory:end -->';
  const profile = archiveDocumentContent('user', template + block, template);
  assert.equal(profile.summary, 'Reports：Lead with results');
  assert.equal(profile.editable, '## Preferences\n\n- **Reports**：Lead with results');
});

test('language metadata stays hidden without dropping authored links or persona text', () => {
  const marker = '<!-- hh:communication-language --> Preferred communication language: English\n';
  const custom = '# Notes\n\n[偏好 Wiki](<notes.md>)';
  assert.equal(archiveDocumentContent('user', marker + template, template).editable, '');
  assert.equal(archiveDocumentContent('user', marker + custom, template).editable, custom);
  assert.equal(
    archiveDocumentContent('agent', marker + custom, template).editable,
    marker + custom,
  );
});

test('an authored section after a generated block stays in order and the language line reserves space', () => {
  const marker = '<!-- hh:communication-language --> Preferred communication language: French\n';
  const profile = archiveDocumentContent(
    'user',
    marker +
      '# Intro\n<!-- hh-memory:start -->\n- First\n<!-- hh-memory:end -->\n## Last\n\n- Second',
    template,
  );
  assert.equal(profile.editable, '# Intro\n\n- First\n\n## Last\n\n- Second');
  assert.equal(profile.maxLength, 8000 - marker.length);
});

test('profile summaries prefer plain body text and fall back to a formatted heading', () => {
  const heading = '# **我的** [笔记](notes.md)';
  const summary = (text) => archiveDocumentContent('user', text, template).summary;
  assert.equal(
    summary(heading + '\n\n1. **图表**：*只在* `draw_it` 时画图。'),
    '图表：只在 draw_it 时画图。',
  );
  assert.equal(summary(heading), '我的 笔记');
});
