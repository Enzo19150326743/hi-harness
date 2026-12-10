import assert from 'node:assert/strict';
import test from 'node:test';
import { checksFor } from './ci-scope.mjs';

test('CI selects the union of checks for the changed paths', () => {
  const flags = (paths) => {
    const { drivers, ...checks } = checksFor(paths);
    return [...Object.keys(checks).filter((key) => checks[key]), ...drivers];
  };
  assert.deepEqual(flags(['README.md', 'docs/guides/setup.md']), ['docs']);
  assert.deepEqual(flags(['website/build.mjs']), ['website']);
  assert.deepEqual(flags(['plugins/agent-definitions/assistant/prompt.md']), ['core']);
  assert.deepEqual(flags(['packages/harness-driver-pi/README.md']), ['docs']);
  assert.deepEqual(flags(['packages/prompts/src/index.ts']), ['core', 'macos', 'windows']);
  assert.deepEqual(flags(['scripts/build/runtime-assets.mjs']), ['core', 'windows']);
  assert.deepEqual(flags(['apps/desktop/dev/windows.mjs']), ['core', 'windows']);
  assert.deepEqual(flags(['apps/desktop/native/Client.swift']), ['core', 'macos']);
  assert.deepEqual(flags(['apps/desktop/native-windows/Client.cs']), ['core', 'windows']);
  assert.deepEqual(flags(['apps/desktop/src/renderer/main.ts']), ['core', 'macos', 'windows']);
  assert.deepEqual(flags(['packages/harness-driver-pi/src/index.ts', 'website/index.html']), [
    'core',
    'website',
    'pi',
  ]);
  assert.deepEqual(flags(['packages/harness-driver-dsh/src/index.ts']), ['core', 'dsh']);
  assert.deepEqual(flags(['packages/harness-adapter/tests/driver-fixture.mjs']), [
    'core',
    'codex',
    'pi',
    'openclaw',
    'opencode',
    'dsh',
  ]);
  assert.deepEqual(flags(['pnpm-lock.yaml']), [
    'core',
    'macos',
    'windows',
    'docs',
    'website',
    'codex',
    'pi',
    'openclaw',
    'opencode',
    'dsh',
  ]);
});
