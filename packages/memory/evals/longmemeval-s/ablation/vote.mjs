import { infer } from './inference.mjs';
import { read, OUT, workers, save, model, hash } from './common.mjs';
import { existsSync, mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const dir = OUT + '/votes/';
mkdirSync(dir, { recursive: true, mode: 0o700 });
const pairs = Object.entries(read(OUT + '/prompts.json'));
const votes = new Map();
for (let round = 1; round <= 5; round++) {
  await workers(
    pairs.map(([key, prompt]) => async () => {
      assert.equal(hash(prompt), key);
      const prev = votes.get(key) ?? '';
      if (round > 3 && new Set(prev.slice(0, 3)).size === 1) return;
      const file = dir + round + '-' + key + '.json';
      if (!existsSync(file)) {
        assert(process.env.REPLAY_ONLY !== '1');
        const r = await infer(prompt, model);
        assert(r.text.trim());
        save(file, r);
      }
      const x = read(file);
      assert.match(x.text.trim(), /^(yes|no)[.]?$/i);
      const v = prev + (x.text.toLowerCase().includes('yes') ? 'Y' : 'N');
      votes.set(key, v);
      console.log('vote', round, key, v);
    }),
    Number(process.env.WORKERS || 2),
  );
}
save(OUT + '/votes.json', Object.fromEntries(votes));
