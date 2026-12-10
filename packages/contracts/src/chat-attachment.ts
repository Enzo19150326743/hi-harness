export interface ParsedAttachmentLink {
  kind: 'file' | 'image';
  name: string;
  path: string;
}

export function attachmentMarkdown(file: { path: string; name: string; kind: 'file' | 'image' }) {
  const name = file.name.replace(/[\[\]\\]/g, '\\$&');
  const segments = file.path.split('/');
  return (
    (file.kind === 'image' ? '!' : '') +
    '[' +
    name +
    '](<' +
    segments
      .map((part, index) =>
        index === 0 && /^[A-Za-z]:$/.test(part)
          ? part
          : encodeURIComponent(part).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
      )
      .join('/') +
    '>)'
  );
}

const attachmentLinePattern = /^(!?)\[((?:\\.|[^\]\\])*)\]\(<((?:\/|[A-Za-z]:\/)[^>\r\n]+)>\)$/;

function decodeAttachmentPath(raw: string): string | undefined {
  try {
    return raw
      .split('/')
      .map((part, index) =>
        index === 0 && /^[A-Za-z]:$/.test(part) ? part : decodeURIComponent(part),
      )
      .join('/');
  } catch {
    return undefined;
  }
}

/** Extract `.hh-attachments/` links from user-submitted markdown while preserving remaining text. */
export function extractAttachmentLinks(text: string): {
  text: string;
  attachments: ParsedAttachmentLink[];
} {
  const attachments: ParsedAttachmentLink[] = [];
  const kept: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const match = attachmentLinePattern.exec(line.trim());
    if (match && match[3]!.includes('/.hh-attachments/')) {
      const path = decodeAttachmentPath(match[3]!);
      if (path) {
        attachments.push({
          kind: match[1] === '!' ? 'image' : 'file',
          name: match[2]!.replace(/\\([\[\]\\])/g, '$1'),
          path,
        });
        continue;
      }
    }
    kept.push(line);
  }
  return {
    text: kept.join('\n').trim(),
    attachments,
  };
}
