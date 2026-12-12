import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tokenizeMemoryText } from '../../../dist/chunking.js';
const base = 'local/abd/';
export const chunks = JSON.parse(readFileSync(base + 'chunks.json'));
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
process.umask(0o077);
const [rows] = JSON.parse(readFileSync(base + 'material.json'));
const bySource = new Map(),
  threads = new Map(),
  chunkMap = new Map();
for (const x of chunks) {
  if (!chunkMap.has(x.source)) chunkMap.set(x.source, []);
  chunkMap.get(x.source).push(x);
}
for (const row of rows) {
  const key = row.conversation_id || 'single-' + row.id;
  if (!threads.has(key)) threads.set(key, []);
  const thread = threads.get(key);
  const heads =
    row.kind === 'event'
      ? [
          ...row.text.matchAll(
            /^\[(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [+-]\d\d:\d\d)\] [^\n]{1,120}：\r?$/gm,
          ),
        ]
      : [];
  const starts = heads.map((m) => m.index);
  starts[0] = 0;
  const msgs = starts.map((start, j) => {
    const end = starts[j + 1] ?? row.text.length;
    const m = {
      thread,
      idx: thread.length,
      start,
      end,
      row,
      time: heads[j]?.[1].replace(' ', 'T').replace(' ', '') || row.available_at,
    };
    thread.push(m);
    return m;
  });
  bySource.set(row.id, { row, msgs });
}
const len = (s) => Array.from(s).length;
const size = (o) => len(JSON.stringify(o));
const rawId = (x) => 'raw-' + x.id;
const match = (text, terms) =>
  tokenizeMemoryText(text).reduce((n, t) => n + (terms.has(t) ? Math.min(8, len(t)) : 0), 0);
// A preserves the runtime preview. C, N and D share the same hit anchors.
// N spends spare preview space on neighbors. D expands only a requested document.
export function frame(q, arm, r, query) {
  const terms = new Set(tokenizeMemoryText(query));
  const pool = [],
    picks = [],
    docs = {};
  const segments = [];
  for (const [index, hit] of r.items.entries()) {
    const x = chunks[+hit.memoryId.slice(4)];
    const { row, msgs } = bySource.get(x.source);
    const start = Array.from(row.text).slice(0, x.offset).join('').length;
    const end = start + x.text.length;
    assert(row.available_at < q.before && row.text.slice(start, end) === x.text);
    const inside = msgs.filter((m) => m.start < end && m.end > start);
    const score = (m) =>
      match(row.text.slice(Math.max(m.start, start), Math.min(m.end, end)), terms);
    const m = inside.reduce((a, b) => (score(b) > score(a) ? b : a));
    const c = { m, rank: index + 1, x, start, end, rel: 0 };
    picks.push(c);
    segments.push({
      chunk: x.id,
      source: x.source,
      rank: index + 1,
      offset: x.offset,
      message: m.idx,
      overlap: score(m),
      messages: inside.length,
    });
  }
  if (arm === 'A') {
    const output = { partial: false, items: [] },
      spans = [];
    for (const [i, h] of r.items.entries()) {
      const { x, start } = picks[i],
        row = bySource.get(x.source).row;
      const { memoryId, revision, chunkId, content, sourceSpan, matchedBy, truncated } = h;
      const { kind, id, occurredAt } = h.source;
      output.items.push({
        memoryId,
        revision,
        chunkId,
        readPath: 'local/' + memoryId,
        content,
        sourceSpan,
        source: { kind, id, occurredAt },
        matchedBy,
        truncated,
      });
      const offset = Buffer.byteLength(row.text.slice(0, start));
      const excerpt = content.slice(x.content.length - x.text.length);
      assert(x.text.startsWith(excerpt));
      spans.push({
        source: x.source,
        start: offset,
        end: offset + Buffer.byteLength(excerpt),
        rel: 0,
        rank: i + 1,
      });
      docs[memoryId] = { content: x.content };
    }
    return {
      output,
      spans,
      docs,
      segments,
      tokens: encode(JSON.stringify(output)).length,
      chars: size(output),
    };
  }
  pool.push(...picks);
  if (arm === 'N')
    for (const c of picks)
      for (const rel of [-1, 1]) {
        const m = c.m.thread[c.m.idx + rel];
        if (m && m.row.available_at < q.before) pool.push({ ...c, m, rel });
      }
  const seen = new Set(),
    output = { items: [] },
    spans = [];
  for (const c of pool) {
    const { m, rank, rel } = c,
      row = m.row;
    const key = row.id + '-' + m.start;
    if (seen.has(key)) continue;
    seen.add(key);
    let start = m.start,
      end = m.end;
    const arr = Array.from(row.text.slice(start, end));
    if (arr.length > 200) {
      let offset = rel === -1 ? arr.length - 200 : 0;
      if (rel === 0) {
        const lower = len(row.text.slice(start, Math.max(start, c.start)));
        const upper = len(row.text.slice(start, Math.min(end, c.end)));
        const first = Math.max(0, lower - 100),
          last = Math.min(upper - 1, arr.length - 200);
        offset = Math.min(lower, arr.length - 200);
        let best = -1;
        for (let pos = first; pos <= last; pos += 30) {
          const score = match(
            arr.slice(Math.max(lower, pos), Math.min(upper, pos + 200)).join(''),
            terms,
          );
          if (score > best) {
            best = score;
            offset = pos;
          }
        }
      }
      start += arr.slice(0, offset).join('').length;
      end = start + arr.slice(offset, offset + 200).join('').length;
    }
    const content = row.text.slice(start, end);
    if (!content.trim()) continue;
    const x =
      rel === 0
        ? c.x
        : chunkMap.get(row.id)?.find((x) => x.offset + len(x.text) > len(row.text.slice(0, start)));
    if (!x) continue;
    const readPath = 'local/' + rawId(x);
    const item = {
      rank,
      position: rel === 0 ? '命中' : rel < 0 ? '前' : '后',
      conversation: row.conversation_id,
      at: m.time,
      readPath,
      content,
    };
    output.items.push(item);
    if (size(output) > 3000) {
      const remaining = 3000 - size(output) + len(content);
      if (remaining < 12) {
        output.items.pop();
        continue;
      }
      const cc = Array.from(content);
      item.content = cc.slice(0, remaining).join('');
      while (size(output) > 3000) item.content = Array.from(item.content).slice(0, -1).join('');
      if (!item.content.trim()) {
        output.items.pop();
        continue;
      }
      end = start + item.content.length;
    }
    assert(len(item.content) <= 200 && row.available_at < q.before);
    const byteStart = Buffer.byteLength(row.text.slice(0, start));
    spans.push({
      source: row.id,
      start: byteStart,
      end: byteStart + Buffer.byteLength(item.content),
      rel,
      rank,
      idx: m.idx,
      center: segments[rank - 1].message,
      conv: row.conversation_id,
      time: row.available_at,
    });
    docs[rawId(x)] = { content: x.content, source: x.source, offset: x.offset, text: x.text };
  }
  if (arm === 'D')
    for (const c of picks) {
      const id = rawId(c.x);
      if (!docs[id]) continue;
      const extra = [];
      let content = '';
      for (const rel of [-2, -1, 0, 1, 2]) {
        const m = c.m.thread[c.m.idx + rel];
        if (!m || m.row.available_at >= q.before) continue;
        if (rel && m.start < c.end && m.end > c.start && m.row.id === c.x.source) continue;
        const row = m.row;
        const raw = rel === 0 ? c.x.text : row.text.slice(m.start, m.end);
        const msg =
          rel === 0
            ? raw
            : Array.from(raw)
                .slice(rel < 0 ? -200 : 0, rel < 0 ? undefined : 200)
                .join('');
        const left = rel === 0 ? c.start : rel < 0 ? m.end - msg.length : m.start;
        const label =
          rel === 0 ? c.x.content.slice(0, -raw.length) : '[' + m.time + ' ' + row.id + ']\n';
        content += (content ? '\n' : '') + label;
        const start = Buffer.byteLength(row.text.slice(0, left));
        extra.push({
          source: row.id,
          start,
          end: start + Buffer.byteLength(msg),
          at: Buffer.byteLength(content),
          rel,
        });
        content += msg;
      }
      assert(len(content) <= 3000);
      docs[id] = { content, extra };
    }
  assert(size(output) <= 3000);
  return {
    output,
    spans,
    docs,
    segments,
    tokens: encode(JSON.stringify(output)).length,
    chars: size(output),
  };
}
