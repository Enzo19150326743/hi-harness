import assert from 'node:assert/strict';
import test from 'node:test';
import { referenceToken } from '../references/reference-draft.js';
import { messageClipboardText, messageReferences } from './message-references.js';
const reference = {
  id: 'a'.repeat(64),
  sourceId: 'codex:local',
  sourceLabel: 'Codex',
  title: '标题 · 细节',
  iconUrl: '/source-codex.png',
};
test('reference chips consume only their exact footer, preserve prose, and work without live sources', () => {
  const footer = '引用 Codex · 标题 · 细节';
  assert.deepEqual(messageReferences({ text: '问题\n' + footer, references: [reference] }, []), {
    text: '问题',
    references: [reference],
  });
  assert.equal(messageReferences({ text: footer, references: [reference] }, []).text, '');
  assert.equal(
    messageReferences({ text: footer + '\n正文', references: [reference] }, []).text,
    footer + '\n正文',
  );
  assert.deepEqual(messageReferences({ text: footer }, []), { text: footer, references: [] });
});

test('copying a message expands repeated inline references to their labels or source URLs', () => {
  const link = { ...reference, id: 'b'.repeat(64), sourceUrl: 'https://example.test/share?id=24' };
  const local = referenceToken(reference.id);
  const text = `比较 ${local} 和 ${referenceToken(link.id)}，再看 ${local}`;
  assert.equal(
    messageClipboardText({ text, references: [link, reference] }),
    '比较 @Codex · 标题 · 细节 和 https://example.test/share?id=24，再看 @Codex · 标题 · 细节',
  );
});

test('copying an untitled reference uses the same fallback as its chip', () => {
  assert.equal(
    messageClipboardText({
      text: referenceToken(reference.id),
      references: [{ ...reference, title: ' ' }],
    }),
    '@Codex · 未命名会话',
  );
});

test('copying preserves plain text and falls back to the quote only for an empty body', () => {
  const quote = {
    mode: 'message',
    messageId: 'original',
    role: 'assistant',
    text: 'Original message',
    createdAt: '2026-01-01T00:00:00Z',
  } as const;
  assert.equal(messageClipboardText({ text: 'Hello @Alice', quote }), 'Hello @Alice');
  assert.equal(messageClipboardText({ text: '', quote }), quote.text);
});
