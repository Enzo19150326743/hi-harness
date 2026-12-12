import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readConfig, startRuntimeService } from '../../../apps/runtime-service/dist/index.js';
import { writeLaunchConfiguration } from '../dist/settings.js';

async function setupResources(t) {
  const root = await mkdtemp(join(tmpdir(), 'hh-local-host-profiles-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'data');
  const resources = join(root, 'resources');
  await import('node:fs/promises').then(({ mkdir }) =>
    Promise.all([mkdir(dir, { recursive: true }), mkdir(resources, { recursive: true })]),
  );
  await writeFile(
    join(resources, 'desktop-defaults.json'),
    JSON.stringify({
      decision: {
        enabled: false,
        provider: 'openai',
        endpoint: 'https://api.openai.com/v1',
        model: 'gpt-4.1-mini',
        tokenEnv: 'OPENAI_API_KEY',
      },
      channels: [],
    }),
  );
  return { dir, resources };
}

test('writeLaunchConfiguration registers default Antigravity profile in a clean installed directory and exposes it via Runtime profiles API', async (t) => {
  const { dir, resources } = await setupResources(t);
  await writeLaunchConfiguration(dir, resources, false);

  const written = JSON.parse(await readFile(join(dir, 'runtime-profiles.json'), 'utf8'));
  const antigravity = written.profiles.find((profile) => profile.profileId === 'antigravity');
  assert.deepEqual(antigravity, {
    profileId: 'antigravity',
    kind: 'antigravity',
    cwd: join(dir, 'runtime-workspace'),
  });
  const claudeCode = written.profiles.find((profile) => profile.profileId === 'claude-code');
  assert.deepEqual(claudeCode, {
    profileId: 'claude-code',
    kind: 'claude-code',
    cwd: join(dir, 'runtime-workspace'),
  });

  const hhRaw = JSON.parse(await readFile(join(dir, 'hh.json'), 'utf8'));
  const config = readConfig(
    {},
    {
      ...hhRaw,
      logLevel: 'silent',
      gateway: { port: 0 },
      storage: { dataRoot: dir },
      runtimeConfigPath: join(dir, 'runtime-profiles.json'),
      ingestionConfigPath: join(dir, 'ingestion.json'),
      memory: { enabled: false },
      agent: { config: { workspaceRoot: join(dir, 'agents') } },
      accounts: [
        { tenantId: 'test-tenant', accountId: 'local-user', token: 'test-token-value-123456' },
      ],
    },
  );
  const service = await startRuntimeService(config);
  t.after(() => service.stop());

  const res = await fetch(service.url + '/v1/runtime-profiles?kind=antigravity', {
    headers: { authorization: 'Bearer test-token-value-123456' },
  });
  assert.equal(res.status, 200);
  const profiles = await res.json();
  assert.equal(
    profiles.some((p) => p.profileId === 'antigravity' && p.kind === 'antigravity'),
    true,
  );

  const claudeRes = await fetch(service.url + '/v1/runtime-profiles?kind=claude-code', {
    headers: { authorization: 'Bearer test-token-value-123456' },
  });
  assert.equal(claudeRes.status, 200);
  const claudeProfiles = await claudeRes.json();
  assert.equal(
    claudeProfiles.some((p) => p.profileId === 'claude-code' && p.kind === 'claude-code'),
    true,
  );
});

test('writeLaunchConfiguration adds Antigravity alongside existing Codex/Pi profiles and preserves user Antigravity customization', async (t) => {
  const { dir, resources } = await setupResources(t);

  await writeFile(
    join(dir, 'runtime-profiles.json'),
    JSON.stringify({
      profiles: [
        { profileId: 'codex', kind: 'codex', cwd: join(dir, 'runtime-workspace') },
        { profileId: 'pi', kind: 'pi', cwd: join(dir, 'runtime-workspace') },
      ],
    }),
  );
  await writeLaunchConfiguration(dir, resources, false);
  const upgraded = JSON.parse(await readFile(join(dir, 'runtime-profiles.json'), 'utf8'));
  assert.equal(
    upgraded.profiles.some(
      (profile) => profile.profileId === 'antigravity' && profile.kind === 'antigravity',
    ),
    true,
  );
  assert.equal(
    upgraded.profiles.some(
      (profile) => profile.profileId === 'claude-code' && profile.kind === 'claude-code',
    ),
    true,
  );

  const customProfile = {
    profileId: 'antigravity',
    kind: 'antigravity',
    cwd: join(dir, 'custom-agy-cwd'),
    command: '/opt/custom/agy',
    model: { id: 'gemini-4-hydrogen-medium' },
  };
  const customClaudeProfile = {
    profileId: 'claude-code',
    kind: 'claude-code',
    cwd: join(dir, 'custom-claude-cwd'),
    command: '/opt/custom/claude',
    model: 'sonnet',
  };
  await writeFile(
    join(dir, 'runtime-profiles.json'),
    JSON.stringify({
      profiles: [
        { profileId: 'codex', kind: 'codex', cwd: join(dir, 'runtime-workspace') },
        { profileId: 'pi', kind: 'pi', cwd: join(dir, 'runtime-workspace') },
        customProfile,
        customClaudeProfile,
      ],
    }),
  );
  await writeLaunchConfiguration(dir, resources, false);
  const preserved = JSON.parse(await readFile(join(dir, 'runtime-profiles.json'), 'utf8'));
  assert.deepEqual(
    preserved.profiles.filter((profile) => profile.kind === 'antigravity'),
    [customProfile],
  );
  assert.deepEqual(
    preserved.profiles.filter((profile) => profile.kind === 'claude-code'),
    [customClaudeProfile],
  );
});
