import { frame, chunks } from './frame.mjs';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { encode } from 'gpt-tokenizer/encoding/o200k_base';
const base = 'local/abd/live/';
const read = (f) => JSON.parse(readFileSync(base + f + '.json'));
const [rows, qs] = read('../material');
const records = new Map(rows.map((row) => [row.id, row]));
const counter = {};
for (const q of qs)
  for (const arm of 'ACND') {
    const id = q.id + '-' + arm,
      dir = 'runs/' + id + '/';
    if (!existsSync(base + dir + 'done.json')) continue;
    const snap = read(dir + 'reply'),
      calls = read(dir + 'calls'),
      seen = new Set();
    const ev = snap.events.map((e) => e.event);
    assert.equal(snap.status, 'succeeded');
    assert.equal(snap.model.id, 'gpt-6.2-sol');
    const tools = ev.filter((e) => e.type === 'tool_completed');
    const searches = tools.filter((e) => e.name === 'memory_search_originals');
    const issued = new Map();
    const trace = [],
      alternatives = [],
      observed = [],
      opened = [];
    assert.equal(calls.length, searches.length, id);
    for (const e of tools) {
      if (!['memory_search_originals', 'memory_get'].includes(e.name)) continue;
      const out = JSON.parse(e.output);
      const cost = encode(e.output).length;
      if (e.name === 'memory_search_originals') {
        const c = calls.find((v) => !seen.has(v) && JSON.stringify(v.output) === e.output);
        assert(c, id + ' different results');
        seen.add(c);
        assert.equal(c.tokens, cost);
        if (arm !== 'A') assert(Array.from(e.output).length <= 3000);
        const r = { items: c.hits };
        const opts = {};
        for (const a of 'ACND') {
          const check = frame(q, a, r, c.input.query);
          if (a === arm) {
            assert.deepEqual(check.output, out);
            c.spans = check.spans;
            for (const [k, v] of Object.entries(check.docs)) issued.set(k, v);
          }
          opts[a] = { spans: check.spans, tokens: check.tokens };
        }
        alternatives.push(opts);
        for (const [i, s] of c.spans.entries()) {
          const row = records.get(s.source),
            item = out.items[i];
          assert(row.available_at < q.before);
          const original = Buffer.from(row.text).subarray(s.start, s.end).toString();
          if (arm === 'A') assert(item.content.endsWith(original));
          else assert.equal(original, item.content);
          if (arm !== 'A') assert(Array.from(item.content).length <= 200);
          if (s.rel) {
            assert.equal(arm, 'N');
            assert.equal(s.idx - s.center, s.rel);
            assert.equal(Math.abs(s.rel), 1);
            assert.equal(
              records.get(c.segments[s.rank - 1].source).conversation_id,
              row.conversation_id,
            );
          }
          observed.push(s);
        }
        trace.push({
          type: 'search',
          query: c.input.query,
          tokens: cost,
          chars: c.chars,
          items: out.items,
          spans: c.spans,
          segments: c.segments,
        });
      } else {
        const rec = { type: 'get', tokens: cost, out };
        if (out.path?.startsWith('local/raw-') && out.text) {
          const x = chunks[Number(out.path.slice(10))],
            row = records.get(x.source);
          assert(row.available_at < q.before);
          const doc = issued.get('raw-' + x.id);
          assert(doc, id + ' unissued read');
          const ll = doc.content.split(/\r?\n/);
          const start = out.from - 1;
          assert.equal(
            ll
              .slice(start, start + out.lines)
              .join('\n')
              .slice(0, out.text.length),
            out.text,
            id + ' read mismatch',
          );
          const lo = ll.slice(0, start).reduce((n, t) => n + Buffer.byteLength(t) + 1, 0);
          const hi = lo + Buffer.byteLength(out.text);
          const offset = Buffer.byteLength(Array.from(row.text).slice(0, x.offset).join(''));
          const all = doc.extra ?? [
            {
              source: x.source,
              start: offset,
              end: offset + Buffer.byteLength(x.text),
              at: Buffer.byteLength(x.content) - Buffer.byteLength(x.text),
              rel: 0,
            },
          ];
          rec.spans = [];
          for (const s of all) {
            const a = Math.max(lo, s.at),
              b = Math.min(hi, s.at + s.end - s.start);
            if (a >= b) continue;
            const ref = records.get(s.source);
            assert(ref.available_at < q.before);
            assert(
              ref.id === row.id ||
                (ref.conversation_id && ref.conversation_id === row.conversation_id),
            );
            assert(Math.abs(s.rel) <= 2);
            const span = {
              source: s.source,
              start: s.start + a - s.at,
              end: s.start + b - s.at,
              rel: s.rel,
            };
            const text = Buffer.from(ref.text).subarray(span.start, span.end);
            assert(text.equals(Buffer.from(out.text).subarray(a - lo, b - lo)));
            if (s.rel) assert(Array.from(text.toString()).length <= 200);
            opened.push(span);
            rec.spans.push(span);
          }
          rec.span = rec.spans[0];
        }
        trace.push(rec);
      }
    }
    const usage = read(dir + 'usage');
    const answer = snap.messages
      .filter((m) => m.role === 'assistant')
      .map((m) => m.text)
      .join('\n\n');
    counter[id] = {
      arm,
      qid: q.id,
      runId: snap.runId,
      model: snap.model.id,
      answer,
      trace,
      observed,
      opened,
      alternatives,
      usage,
      other: tools
        .filter(
          (e) => !['request_output', 'memory_search_originals', 'memory_get'].includes(e.name),
        )
        .map((e) => e.name),
    };
  }
console.log('verified', Object.keys(counter).length);
writeFileSync(base + 'checked.json', JSON.stringify(counter), { mode: 0o600 });
