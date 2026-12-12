import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { runtimeMemoryConfiguration } from '../../../../../apps/runtime-service/dist/launch/memory-configuration.js';
import { createEmbeddingProvider, parseMemoryConfiguration } from '../../../dist/index.js';
import { originalDocument } from '../chat-documents.mjs';
process.umask(0o077);
if (!process.env.ABD_HH_HOME) throw Error('Specify ABD_HH_HOME with the local GTE model');
const dir = resolve(process.env.ABD_HH_HOME);
const emb = await runtimeMemoryConfiguration({ enabled: true }, dir);
const cfg = parseMemoryConfiguration(emb.memory, dir)?.embedding;
if (cfg?.provider !== 'local-onnx' || cfg.model !== 'towing/gte-small-zh')
  throw Error('local only');
const model = await createEmbeddingProvider(cfg, undefined, emb.transport);
const [r] = JSON.parse(readFileSync('local/abd/material.json'));
const chunks = [];
for (const row of r) {
  const chars = Array.from(row.text);
  for (let offset = 0; offset < chars.length; offset += 1200) {
    const text = chars.slice(offset, offset + 1200).join('');
    if (!text.trim()) continue;
    const x = {
      id: chunks.length,
      source: row.id,
      time: row.available_at,
      conversation: row.conversation_id,
      role: row.role ?? 'event',
      text,
      offset,
    };
    chunks.push({ ...x, content: originalDocument(x).content });
  }
}
writeFileSync('local/abd/chunks.json', JSON.stringify(chunks));
const ordered = chunks.slice().sort((a, b) => a.content.length - b.content.length);
const start = Date.now();
for (let i = 0; i < ordered.length; i += 256) {
  const f = 'local/abd/vec' + i + '.bin';
  if (existsSync(f)) throw Error('Use a fresh local/abd directory per replay');
  const a = ordered.slice(i, i + 256).map((x) => ({
    chunkId: String(x.id),
    headingPath: [],
    content: x.content,
    sourceSpan: { start: 0, end: x.content.length },
  }));
  const vs = await model.embedDocuments(a);
  const buf = Buffer.alloc(vs.length * (512 + 1) * 4);
  vs.forEach((x, j) => {
    buf.writeUInt32LE(+x.chunkId, j * 2052);
    Buffer.from(Float32Array.from(x.vector).buffer).copy(buf, j * 2052 + 4);
  });
  writeFileSync(f, buf);
  console.log(i, ordered.length, a.at(-1).content.length, Date.now() - start);
}
await model.close();
