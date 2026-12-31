import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { isolateAgyHome } from './antigravity-home.mjs';
import { createGeminiSetupManager } from '../../apps/runtime-service/dist/install/gemini-setup.js';

test('Antigravity clear invalidates connections even when cache cleanup fails', async (t) => {
  const home = await isolateAgyHome(t);
  const cache = join(home, '.gemini', 'antigravity-cli', 'cache');
  await mkdir(cache, { recursive: true });
  const path = join(cache, 'acp-auth-state.json');
  await writeFile(path, JSON.stringify({ methodId: 'gemini-api-key' }));
  const { default: fs } = await import('node:fs/promises');
  const { syncBuiltinESMExports } = await import('node:module');
  const rename = fs.rename;
  t.mock.method(fs, 'rename', async (from, to) => {
    if (from === path) throw Object.assign(Error('denied'), { code: 'EACCES' });
    return rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  let invalidated = 0;
  const manager = createGeminiSetupManager({
    directory: join(home, 'data'),
    antigravityHome: home,
    kind: 'antigravity',
    localRuntime: false,
    discover: async () => undefined,
    invalidate: async () => {
      invalidated++;
    },
  });
  const result = await manager.configure({ clear: true }, true);
  assert.equal(result.status, 'completed');
  assert.equal(result.refreshFailed, true);
  assert.equal(invalidated, 1);
});
