import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { distribution } from '../../../scripts/dev/distribution.mjs';

// Only the selected distribution has a generated catalog.
test(
  'the public distribution bundles only its default pet',
  { skip: distribution.package !== '@hi-harness/distribution-public' },
  async () => {
    const catalog = new URL('../dist/plugin-catalog.json', import.meta.url);
    const { plugins, desktop } = JSON.parse(await readFile(catalog, 'utf8'));
    assert.equal(desktop.defaultPetId, 'hi');
    assert.deepEqual(
      plugins.filter(({ manifest }) => manifest.kind === 'pet').map(({ manifest }) => manifest.id),
      ['hi'],
    );
  },
);
