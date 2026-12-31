import { answer } from './reader.mjs';
import { selected, pathFor } from './fixture.mjs';
import { OUT, read, save, workers } from './common.mjs';
import assert from 'node:assert/strict';
await workers(
  selected().map((q) => async () => {
    for (const arm of process.argv.includes('--controls') ? 'ZN' : 'ZNABCDE') {
      let evidence, rankKey;
      if (arm === 'Z') evidence = '';
      if ('ABCDE'.includes(arm)) {
        const row = read(pathFor(q, 'aligned-' + arm + '.json'));
        rankKey = row.key;
        evidence = read(pathFor(q, 'aligned-' + rankKey + '-injection.json')).text;
        assert.equal(typeof evidence, 'string');
      }
      save(pathFor(q, 'response-' + arm + '.json'), {
        ...(await answer(q, evidence, rankKey ? OUT : OUT + '/controls')),
        rankKey,
      });
      console.log('answered', q.question_id, arm);
    }
  }),
  Number(process.env.WORKERS || 1),
);
