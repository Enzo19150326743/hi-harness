import assert from 'node:assert/strict';
import test from 'node:test';
import { KIMI_ACP_AGENT_NAME, KimiDriver } from '@hi-harness/harness-driver-kimi';
import { createDriver, modelProtocols } from '@hi-harness/harness-driver-kimi/build';
import { nativePlugins } from '@hi-harness/harness-driver-kimi/native-plugins';

test('KimiDriver exposes expected identity, capabilities, and factory exports', () => {
  assert.equal(KIMI_ACP_AGENT_NAME, 'Kimi Code CLI');
  assert.deepEqual(KimiDriver.customModelProtocols, []);
  assert.deepEqual(modelProtocols, []);
  assert.deepEqual(nativePlugins, {});

  const driver = createDriver({ cwd: process.cwd() });
  assert.ok(driver instanceof KimiDriver);
  assert.equal(driver.name, 'kimi');
  assert.deepEqual(driver.capabilities, {
    tools: true,
    systemPrompt: true,
    sessionCwd: true,
    resume: true,
    events: true,
    models: true,
    modelSelection: true,
    permission: true,
  });
});

test('KimiDriver validates configuration strictly before spawning', () => {
  assert.throws(() => new KimiDriver(undefined), /must be an object/);
  assert.throws(() => new KimiDriver(null), /must be an object/);
  assert.throws(() => new KimiDriver({ cwd: '' }), /absolute path/);
  assert.throws(() => new KimiDriver({ cwd: 'relative/path' }), /absolute path/);
  assert.throws(() => new KimiDriver({ cwd: process.cwd(), command: '' }), /non-empty string/);
  assert.throws(() => new KimiDriver({ cwd: process.cwd(), command: '   ' }), /non-empty string/);
  assert.throws(
    () => new KimiDriver({ cwd: process.cwd(), commandArgs: 'acp' }),
    /array of strings/,
  );
  assert.throws(
    () => new KimiDriver({ cwd: process.cwd(), commandArgs: ['--flag', 42] }),
    /array of strings/,
  );
  assert.throws(() => new KimiDriver({ cwd: process.cwd(), env: [] }), /must be an object/);
  assert.throws(() => new KimiDriver({ cwd: process.cwd(), env: null }), /must be an object/);
  assert.throws(() => new KimiDriver({ cwd: process.cwd(), timeoutMs: 0 }), /Invalid Kimi timeout/);
  assert.throws(
    () => new KimiDriver({ cwd: process.cwd(), timeoutMs: 1.5 }),
    /Invalid Kimi timeout/,
  );
  assert.throws(
    () => new KimiDriver({ cwd: process.cwd(), timeoutMs: 2_147_483_648 }),
    /Invalid Kimi timeout/,
  );
  assert.throws(
    () => new KimiDriver({ cwd: process.cwd(), probeOnly: 'yes' }),
    /probeOnly must be a boolean/,
  );
  assert.ok(new KimiDriver({ cwd: process.cwd(), probeOnly: true }) instanceof KimiDriver);
});
