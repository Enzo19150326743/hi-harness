import type { Nodes } from 'mdast';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { unified } from 'unified';

const markdown = unified().use(remarkParse).use(remarkGfm);

function plainText(node: Nodes): string {
  if ('children' in node) return node.children.map(plainText).join('');
  if ('alt' in node) return node.alt ?? '';
  if (node.type === 'break') return '\n';
  return 'value' in node && node.type !== 'html' ? node.value : '';
}

function documentSummary(text: string) {
  let heading: string | undefined;
  function firstBody(node: Nodes): string | undefined {
    if (
      node.type === 'heading' ||
      node.type === 'paragraph' ||
      node.type === 'code' ||
      node.type === 'tableCell'
    ) {
      const line = plainText(node).trim().split(/\r?\n/, 1)[0]?.trim();
      if (node.type !== 'heading') return line || undefined;
      heading ||= line;
    } else if ('children' in node) {
      for (const child of node.children) {
        const body = firstBody(child);
        if (body) return body;
      }
    }
    return undefined;
  }
  return firstBody(markdown.parse(text)) ?? heading;
}

const languageLine = /^<!-- hh:communication-language --> [^\r\n]*(?:\r?\n|$)/gm;
const managedBlock = /<!-- hh-memory:start -->[\s\S]*?<!-- hh-memory:end -->/;

export function archiveDocumentContent(file: 'agent' | 'user', text: string, userTemplate: string) {
  const language = file === 'user' ? text.match(languageLine) : undefined;
  const profile = language ? text.replace(languageLine, '') : text;
  const managed = file === 'user' ? managedBlock.exec(profile) : null;
  const preferences = managed?.[0]
    ?.replace(/<!-- hh-memory:(?:start|end) -->/g, '')
    .replace(/(?:[ \t]*\[偏好 Wiki\]\(<[^>\n]+>\)|（\[详情\]\(<[^>\n]+>\)）)$/gm, '')
    .trim();
  // Seed labels are valid authored Markdown. Only hide the entire untouched seed.
  const prefix = managed ? profile.slice(0, managed.index).trimEnd() : profile;
  const manual =
    file === 'user' &&
    prefix.replaceAll('\r\n', '\n').trimEnd() === userTemplate.replaceAll('\r\n', '\n').trimEnd()
      ? ''
      : prefix;
  const suffix = managed
    ? profile.slice(managed.index + managed[0].length).replace(/^(?:[ \t]*\r?\n)+/, '')
    : '';
  const editable = managed ? [manual, preferences, suffix].filter(Boolean).join('\n\n') : manual;
  return {
    editable,
    maxLength: 8000 - (language?.[0]?.length ?? 0),
    summary: documentSummary(preferences ? [preferences, manual, suffix].join('\n\n') : editable),
  };
}
