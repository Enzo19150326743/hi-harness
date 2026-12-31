import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readConfig, startRuntimeService } from '../dist/index.js';
import { systemTool } from '../dist/install/codex.js';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
test('exposure requires explicit origin, credentials and private LAN address', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'exposure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { HH_HOST: '0.0.0.0', HH_DATA_DIR: root, HH_PORT: '0' };
  assert.equal(readConfig({}).gateway.host, '127.0.0.1');
  assert.throws(() => readConfig(env), /TLS/);
  assert.throws(() => readConfig({ ...env, HH_GATEWAY_EXPOSURE: 'unknown' }));
  for (const mode of ['lan', 'trusted-proxy']) {
    const base = { ...env, HH_GATEWAY_EXPOSURE: mode };
    assert.throws(() => readConfig(base));
    assert.throws(() => readConfig({ ...base, HH_PUBLIC_URL: 'http://8.8.8.8' }));
    const good = {
      ...base,
      HH_PUBLIC_URL: mode === 'lan' ? 'http://100.64.0.1:8080' : 'https://box.example.com',
    };
    assert.equal(readConfig(good).gateway.exposure, mode);
    for (const input of [good, { ...good, HH_API_TOKEN: 'a'.repeat(16) }])
      await assert.rejects(startRuntimeService(readConfig(input)), /explicit account tokens/);
  }
  assert.throws(() =>
    readConfig({
      ...env,
      HH_GATEWAY_EXPOSURE: 'lan',
      HH_HOST: '8.8.8.8',
      HH_PUBLIC_URL: 'http://box.lan',
    }),
  );
});
test(
  'POSIX system tool skips relative paths and non-executables',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'tools-'));
    const old = process.env.PATH;
    t.after(() => {
      process.env.PATH = old;
      return rm(root, { recursive: true, force: true });
    });
    process.env.PATH = '.:relative:' + root;
    await writeFile(join(root, 'curl'), '#!/bin/sh', { mode: 0o700 });
    await writeFile(join(root, 'tar'), '#!/bin/sh', { mode: 0o600 });
    assert.equal(await systemTool('curl'), join(root, 'curl'));
    assert.equal(await systemTool('tar'), '/usr/bin/tar');
  },
);
