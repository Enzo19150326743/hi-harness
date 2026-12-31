import { readFileSync, writeFileSync, mkdirSync, existsSync, renameSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import assert from 'node:assert/strict';
export const model = 'gpt-6-luna';
export const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const ids = read(new URL('ids.json', import.meta.url));
export const { DATA, OUT, MODEL_DIR } = process.env;
if (OUT) mkdirSync(OUT, { recursive: true, mode: 0o700 });
export const hash = (s) => createHash('sha256').update(s).digest('hex');
export function save(file, data) {
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
export function date(raw) {
  const m = /^(\d{4})\/(\d{2})\/(\d{2})\s+\([^)]+\)\s+(\d{2}):(\d{2})$/.exec(raw.trim());
  return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':00Z';
}
export function cases() {
  const all = read(DATA);
  const sample =
    process.env.LME_HOLDOUT === '1'
      ? read(new URL('probe60.json', import.meta.url)).filter((id) => !ids.includes(id))
      : ids;
  return sample.map((id) => {
    const q = all.find((v) => v.question_id === id);
    if (!q?.answer_session_ids.length) throw Error('Missing question ' + id);
    return q;
  });
}
export async function request(prompt, validate, root = OUT) {
  const key = hash(model + '\n' + prompt);
  mkdirSync(join(root, 'cache'), { recursive: true, mode: 0o700 });
  const path = join(root, 'cache', key + '.json');
  const attempts = existsSync(path) ? read(path) : [];
  for (let i = 0; i < 3; i++) {
    if (!attempts[i]) {
      if (process.env.REPLAY_ONLY === '1') throw Error('Missing cached inference ' + key);
      const { infer } = await import('./inference.mjs');
      const result = await infer(prompt, model);
      if (!result.usage) throw Error('Missing usage');
      attempts.push(result);
      save(path, attempts);
    }
    try {
      const data = validate(
        JSON.parse(
          attempts[i].text.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ''),
        ),
      );
      const sum = (fn) => attempts.slice(0, i + 1).reduce((n, v) => n + fn(v), 0);
      return {
        data,
        key,
        calls: i + 1,
        ms: sum((v) => v.ms),
        input: sum((v) => v.usage.inputTokens),
        cached: sum((v) => v.usage.cachedInputTokens ?? 0),
        output: sum((v) => v.usage.outputTokens),
      };
    } catch (err) {
      if (i === 2) throw err;
    }
  }
}
export async function workers(tasks, n = 2) {
  assert(Number.isInteger(n) && n >= 1 && n <= 4);
  const queue = tasks.slice();
  await Promise.all(
    Array.from({ length: n }, async () => {
      while (queue.length) await queue.shift()();
    }),
  );
}
