import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { removeMatchingLocalFile } from '../dist/index.js';

test('a replacement just before rename is restored without deleting its contents', async (t) => {
  const root = await fs.mkdtemp(join(tmpdir(), 'matching-file-'));
  const path = join(root, 'state');
  const rename = fs.rename;
  t.after(async () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.writeFile(path, 'old');
  await fs.writeFile(path + '.next', 'new');
  t.mock.method(fs, 'rename', async (from, to) => {
    if (from === path) await rename(path + '.next', path);
    return rename(from, to);
  });
  syncBuiltinESMExports();
  await removeMatchingLocalFile(root, path, 32, (text) => text === 'old');
  assert.equal(await fs.readFile(path, 'utf8'), 'new');
  assert.deepEqual(await fs.readdir(root), ['state']);
});
