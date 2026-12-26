import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appendDraftText,
  applyPrefill,
  ConversationDrafts,
  emptyComposerDraft,
} from './composer-draft.js';

test('a local send failure recovers the exact draft without replacing later edits', () => {
  const drafts = new ConversationDrafts();
  const original = { ...emptyComposerDraft, text: '  first\nline two  ' };
  const newer = { ...emptyComposerDraft, text: 'new input' };
  drafts.set('other', newer);
  drafts.set('main', original);
  drafts.set('main', emptyComposerDraft);
  assert.equal(drafts.restoreUnsent('main', original), true);
  assert.equal(drafts.get('main'), original);
  assert.equal(drafts.get('other'), newer);
  drafts.set('main', newer);
  assert.equal(drafts.restoreUnsent('main', original), false);
  assert.equal(drafts.get('main'), newer);
});

test('switching conversations preserves independent drafts and sending one clears only that draft', () => {
  const drafts = new ConversationDrafts();
  const attachment = { kind: 'image' as const, name: 'photo.png', path: '/photo.png' };
  const reference = {
    id: 'ref',
    title: 'Note',
    sourceId: 'notes',
    sourceLabel: 'Notes',
    contextText: 'Excerpt',
  };
  const a = { text: 'first', attachments: [attachment], references: [reference] };
  const b = { ...emptyComposerDraft, text: 'second' };
  assert.equal(drafts.hasDraftOutside('A'), false);
  drafts.set('A', a);
  assert.equal(drafts.hasDraftOutside('A'), false);
  assert.equal(drafts.get('B'), emptyComposerDraft);
  const whitespace = { ...emptyComposerDraft, text: ' \t\n' };
  drafts.set('B', whitespace);
  assert.equal(drafts.hasDraftOutside('A'), false);
  assert.equal(drafts.get('B').text, whitespace.text);
  drafts.set('C', { ...whitespace, attachments: [attachment] });
  assert.equal(drafts.hasDraftOutside('A'), true);
  drafts.set('C', { ...emptyComposerDraft, references: [reference] });
  assert.equal(drafts.hasDraftOutside('A'), true);
  drafts.set('C', emptyComposerDraft);
  drafts.set('B', b);
  assert.equal(drafts.hasDraftOutside('A'), true);
  assert.equal(drafts.get('A'), a);
  drafts.set('A', emptyComposerDraft);
  assert.equal(drafts.get('A'), emptyComposerDraft);
  assert.equal(drafts.get('B'), b);
  assert.equal(drafts.hasDraftOutside('B'), false);
  assert.equal(drafts.hasDraftOutside('A'), true);
});

test('appending to an empty or whitespace-only draft preserves the formatting of meaningful text', () => {
  assert.equal(appendDraftText(' \t\n　', '  section'), '  section');
  assert.equal(appendDraftText('  note  ', 'section'), '  note  \n\nsection');
});

test('prefills keep the context of retained text and drop the context of cleared or replaced text', () => {
  const first = applyPrefill(emptyComposerDraft, { text: 'first', contextText: 'context A' });
  const second = { text: 'second', contextText: 'context B' };
  const combined = applyPrefill(first, second);
  assert.equal(combined.text, 'first\n\nsecond');
  assert.equal(combined.contextText, 'context A\n\ncontext B');
  assert.equal(applyPrefill(first, { text: 'next' }).contextText, 'context A');
  assert.equal(applyPrefill({ ...first, text: '' }, second).contextText, 'context B');
  assert.equal(applyPrefill(first, { ...second, replace: true }).contextText, 'context B');
});

test('clearing the text drops its hidden material even when attachments or whitespace remain', () => {
  const drafts = new ConversationDrafts();
  const attachment = { kind: 'image' as const, name: 'photo.png', path: '/photo.png' };
  const prefill = applyPrefill(emptyComposerDraft, {
    text: 'summarize',
    contextText: 'meeting notes',
  });
  drafts.set('A', { ...prefill, text: 'summarize briefly', attachments: [attachment] });
  assert.equal(drafts.get('A').contextText, 'meeting notes');
  drafts.set('A', { ...drafts.get('A'), text: ' \t' });
  assert.equal(drafts.get('A').contextText, undefined);
  assert.deepEqual(drafts.get('A').attachments, [attachment]);
  drafts.set('A', { ...drafts.get('A'), text: 'new question' });
  assert.equal(drafts.get('A').contextText, undefined);
  drafts.set('A', { ...prefill, text: '' });
  assert.equal(drafts.get('A'), emptyComposerDraft);
});

test('a deferred shortcut belongs to its conversation and ends when cleared or replaced', () => {
  const drafts = new ConversationDrafts();
  const shortcut = { text: 'review tasks', guide: 'task instructions' };
  drafts.set('A', { ...emptyComposerDraft, text: shortcut.text, shortcut });
  assert.equal(drafts.get('B').shortcut, undefined);
  assert.equal(drafts.get('A').shortcut, shortcut);
  assert.equal(
    applyPrefill(drafts.get('A'), { text: shortcut.text, replace: true }).shortcut,
    undefined,
  );
  drafts.set('A', { ...drafts.get('A'), text: ' ' });
  drafts.set('A', { ...drafts.get('A'), text: shortcut.text });
  assert.equal(drafts.get('A').shortcut, undefined);
});
