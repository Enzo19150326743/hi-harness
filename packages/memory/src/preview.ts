/** Keep the match near the first third of a UTF-8 preview. The match offset is UTF-16. */
export function clipMemoryPreview(content: string, center: number, maxBytes: number): string {
  const bytes = Buffer.from(content);
  if (bytes.length <= maxBytes) return content;

  const suffix = '…（全文见路径）';
  const budget = maxBytes - Buffer.byteLength(suffix);
  const anchor = Buffer.byteLength(content.slice(0, center));
  const left = anchor - Math.floor(budget / 3);
  const prefix = left > 0 ? '…' : '';
  const available = budget - Buffer.byteLength(prefix);
  if (available <= 0) return '';

  // Shift back near the end of a note, then move both cuts off UTF-8 continuation bytes.
  let start = Math.max(0, Math.min(left, bytes.length - available));
  while ((bytes[start]! & 0xc0) === 0x80) start++;
  let end = Math.min(bytes.length, start + available);
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return prefix + bytes.toString('utf8', start, end) + suffix;
}

interface PhraseState {
  length: number;
  suffix: PhraseState | undefined;
  next: Map<string, PhraseState>;
}

// A suffix automaton indexes every contiguous substring in linear space. Separators keep
// phrases from different parts of the query apart, even when they share character pairs.
function indexPhrases(phrases: string[]) {
  const root: PhraseState = { length: 0, suffix: undefined, next: new Map() };
  let last = root;
  for (const char of phrases.join(' ')) {
    const current: PhraseState = { length: last.length + 1, suffix: root, next: new Map() };
    let state: PhraseState | undefined = last;
    while (state && !state.next.has(char)) {
      state.next.set(char, current);
      state = state.suffix;
    }
    if (state) {
      const target = state.next.get(char)!;
      if (target.length === state.length + 1) {
        current.suffix = target;
      } else {
        // Split the shared transition so shorter suffixes can continue independently.
        const split = { ...target, length: state.length + 1, next: new Map(target.next) };
        while (state?.next.get(char) === target) {
          state.next.set(char, split);
          state = state.suffix;
        }
        current.suffix = target.suffix = split;
      }
    }
    last = current;
  }
  return root;
}

/** UTF-16 offset of the earliest longest shared Han phrase of at least two code points. */
export function findHanPreviewAnchor(content: string, query: string): number {
  const phrases = query.match(/\p{Script=Han}{2,}/gu);
  if (!phrases) return 0;
  const root = indexPhrases(phrases);
  let best = 1;
  let anchor = 0;
  for (const run of content.matchAll(/\p{Script=Han}{2,}/gu)) {
    let state = root;
    let length = 0;
    let offset = run.index;
    const starts: number[] = [];
    for (const char of run[0]) {
      starts.push(offset);
      offset += char.length;
      while (state.suffix && !state.next.has(char)) {
        state = state.suffix;
        length = state.length;
      }
      state = state.next.get(char) ?? root;
      length = state === root ? 0 : length + 1;
      if (length > best) {
        best = length;
        anchor = starts[starts.length - length]!;
      }
    }
  }
  return anchor;
}
