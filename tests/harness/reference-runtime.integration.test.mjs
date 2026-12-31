import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { dataScopeKey } from '@hi-harness/contracts';
import { piInstallations } from '../fixtures/pi-cli.mjs';
import { createRuntimeHost } from '../../apps/runtime-service/dist/harnesses.js';
import { startGateway } from '../../packages/gateway/dist/index.js';
import { createSessionReferenceService } from '../../packages/context/dist/index.js';
import { testDirectory } from '../support/test-directory.mjs';

test('Pi references read the existing native directory only for its owning profile and principal', async (t) => {
  const root = await testDirectory('hh-reference-pi-');
  const scope = { tenantId: 'test', accountId: 'owner', agentId: 'default' };
  const owner = { scope, principalId: 'owner' };
  const profileId = 'local-pi';
  const host = createRuntimeHost({
    profiles: [
      {
        profileId,
        hostId: 'local',
        kind: 'pi',
        nativeHistory: true,
        driver: { kind: 'pi', options: { cwd: root }, historyDirectory: root },
      },
    ],
    harnessInstallations: piInstallations,
  });
  t.after(() => host.close());
  const key = JSON.stringify([dataScopeKey(scope), owner.principalId, profileId]);
  const dir = join(root, createHash('sha256').update(key).digest('hex'), 'sessions');
  await mkdir(dir, { recursive: true });
  const references = createSessionReferenceService({
    root,
    providers: async (ctx) => host.referenceProviders(ctx),
  });
  assert.deepEqual(await references.sources(owner), []);
  const rows = [
    { type: 'session', version: 3, id: 'pi-native', cwd: root },
    {
      type: 'message',
      id: 'user',
      parentId: null,
      message: {
        role: 'user',
        content:
          '<system-reminder>hidden\n[Turn initiated directly by the user]\n</system-reminder>\n\nRelease plan',
      },
    },
    {
      type: 'message',
      id: 'answer',
      parentId: 'user',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hidden' },
          { type: 'text', text: 'Ready' },
        ],
        provider: 'local',
        model: 'test',
      },
    },
  ];
  await writeFile(
    join(dir, 'session.jsonl'),
    rows
      .map((row) =>
        JSON.stringify({
          ...row,
          timestamp: '2026-10-30T12:00:00Z',
        }),
      )
      .join('\n') + '\n',
  );
  const [provider] = host.referenceProviders(owner);
  assert.deepEqual(
    (await references.sources(owner)).map((s) => s.id),
    ['pi:local-pi'],
  );
  assert.deepEqual(await references.sources({ ...owner, principalId: 'other' }), []);
  assert.equal(provider.id, 'pi:local-pi');
  assert.equal(provider.crossProfile, true);
  const page = await provider.list('release');
  assert.equal(page.items[0].id, 'pi-native');
  assert.equal(page.items[0].title, 'Release plan');
  assert.equal(
    (await provider.read({ id: page.items[0].id })).content,
    '用户：\nRelease plan\n\n助手：\nReady',
  );
  const [other] = host.referenceProviders({ ...owner, principalId: 'other' });
  assert.deepEqual((await other.list('')).items, []);
  await assert.rejects(other.read({ id: 'pi-native' }), { code: 'not_found' });
});

test('Codex references distinguish a missing CLI from a failed reader startup and retry on reopen', async () => {
  const root = await testDirectory('hh-reference-startup-');
  let entry;
  const host = createRuntimeHost({
    profiles: [
      {
        profileId: 'codex',
        hostId: 'local',
        kind: 'codex',
        driver: { kind: 'codex', options: { cwd: root }, historyHome: root },
      },
    ],
    harnessInstallations: { discover: async () => entry },
  });
  const context = {
    principalId: 'test',
    scope: { tenantId: 'local', accountId: 'test', agentId: 'default' },
  };
  const gateway = await startGateway(
    { host: '127.0.0.1', port: 0 },
    {
      authenticate: async () => context,
      sessionReferences: createSessionReferenceService({
        root,
        providers: async (ctx) => host.referenceProviders(ctx),
      }),
    },
  );
  async function list() {
    const response = await fetch(gateway.url + '/v1/chat/references/list', {
      method: 'POST',
      headers: { authorization: 'Bearer fixture', 'content-type': 'application/json' },
      body: JSON.stringify({ sourceId: 'codex:codex' }),
    });
    return { status: response.status, body: await response.json() };
  }
  async function sources() {
    const response = await fetch(gateway.url + '/v1/chat/references', {
      headers: { authorization: 'Bearer fixture' },
    });
    assert.equal(response.status, 200);
    return (await response.json()).map((source) => source.id);
  }
  try {
    // The inference entry point shares CLI discovery with references.
    await assert.rejects(host.checkInference(context, 'codex'), (error) => {
      assert.equal(error.message, 'harness_cli_missing');
      assert.equal(error.code, undefined);
      return true;
    });
    const missing = { status: 503, body: { error: 'harness_cli_missing' } };
    assert.deepEqual(await sources(), []);
    assert.deepEqual(await list(), missing);
    entry = { command: process.execPath, args: ['-e', 'process.exit(1)', '--'] };
    assert.deepEqual(await sources(), ['codex:codex']);
    assert.deepEqual(await list(), { status: 503, body: { error: 'harness_startup_failed' } });
    entry = undefined;
    assert.deepEqual(await list(), missing);
  } finally {
    await gateway.close();
    await host.close();
  }
});
