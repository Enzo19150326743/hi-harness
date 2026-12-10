import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
process.umask(0o077);
fs.mkdirSync('local', { recursive: true });
export function python(code, ...args) {
  return JSON.parse(
    execFileSync('python3', ['-c', code, ...args], { maxBuffer: 150 * 1024 * 1024 }),
  );
}
export const [rows, qs] = python(
  'from fixture import load,json; r,q=load();print(json.dumps([[x for x in r if x["available_at"]<q[-1]["before"]],q],ensure_ascii=False))',
);
export const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
export function save(file, x) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(x));
  fs.renameSync(file + '.tmp', file);
}
export const read = (f) => JSON.parse(fs.readFileSync(f));
export async function pool(a, n, fn) {
  const it = a.entries();
  await Promise.all(
    Array.from({ length: n }, async () => {
      for (const [i, x] of it) await fn(x, i);
    }),
  );
}
let key;
export async function api(path, body) {
  key ??= process.env.OPENAI_API_KEY || fs.readFileSync(0, 'utf8').trim();
  assert(key, 'OpenAI credential required');
  for (let i = 0; ; i++) {
    let res;
    try {
      res = await fetch('https://api.openai.com/v1/' + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180000),
      });
    } catch (e) {
      if (i >= 5) throw e;
      await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
      continue;
    }
    if (res.ok) return res.json();
    const code = (await res.json().catch(() => null))?.error?.code;
    if (
      i >= 5 ||
      ['insufficient_quota', 'credit_balance_exhausted'].includes(code) ||
      (res.status !== 429 && res.status < 500)
    )
      throw Error('OpenAI ' + res.status + ' ' + code);
    await new Promise((r) =>
      setTimeout(r, Math.max(Number(res.headers.get('retry-after')) || 0, 2 ** i) * 1000),
    );
  }
}
export async function embed(input) {
  const r = await api('embeddings', {
    model: 'text-embedding-3-small',
    dimensions: 512,
    input,
    encoding_format: 'base64',
  });
  assert.equal(r.data.length, input.length);
  return {
    tokens: r.usage.total_tokens,
    vectors: r.data.map((x, i) => {
      assert.equal(x.index, i);
      const b = Buffer.from(x.embedding, 'base64');
      assert.equal(b.length, 2048);
      return new Float32Array(b.buffer, b.byteOffset, 512);
    }),
  };
}
export async function infer(name, instructions, input, schema) {
  const body = {
    model: 'gpt-4.1-2025-04-14',
    store: false,
    temperature: 0,
    instructions,
    input: JSON.stringify(input),
    text: { format: { type: 'json_schema', name, strict: true, schema } },
    max_output_tokens: name === 'generate' ? 18000 : 4000,
  };
  const f = 'local/' + name + '-' + hash(body) + '.json';
  if (fs.existsSync(f)) return read(f);
  const r = await api('responses', body);
  assert.equal(r.status, 'completed');
  const data = JSON.parse(
    r.output.find((x) => x.type === 'message').content.find((x) => x.type === 'output_text').text,
  );
  const result = { data, input: r.usage.input_tokens, output: r.usage.output_tokens };
  save(f, result);
  return result;
}
export function object(properties) {
  return {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}
export function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}
export const top = (pairs, n) =>
  pairs
    .filter((x) => x[1] > 0)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, n);
export function rrf(...lists) {
  const scores = new Map();
  for (const list of lists)
    for (const [i, [id]] of list.entries()) scores.set(id, (scores.get(id) ?? 0) + 1 / (11 + i));
  return top([...scores], 50).map((x) => x[0]);
}
