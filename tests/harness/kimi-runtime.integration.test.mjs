import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createHarnessInstallations } from '../../apps/runtime-service/dist/install/harness-tools.js';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';
import { Harness } from '../../packages/harness-adapter/dist/index.js';
import { createDriver } from '../../packages/harness-driver-kimi/dist/build.js';
import { cliFixture, cliName } from '../support/cli-fixture.mjs';

const mockKimi = fileURLToPath(
  new URL('../../packages/harness-driver-kimi/tests/fixtures/mock-acp.mjs', import.meta.url),
);

function kimiDiscoveryPeer(agentName, version, traceFile) {
  return cliFixture(`
    if (!process.argv.includes('acp')) process.exit(1);
    require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (!msg.method) return;
      require('node:fs').appendFileSync(${JSON.stringify(traceFile)}, msg.method + '\\n');
      if (msg.method === 'initialize') {
        console.log(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: ${JSON.stringify(agentName)}, version: ${JSON.stringify(version)} },
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true, audio: false, embeddedContext: true },
              sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {} },
              mcpCapabilities: { http: true, sse: true },
            },
          },
        }));
        return;
      }
      process.exit(1);
    });
  `);
}

function sixModelAuthPromptFixture(traceFile) {
  return `
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const models = [
      { id: 'kimi-m1', efforts: ['low', 'high', 'max'], current: 'high' },
      { id: 'kimi-m2', efforts: ['on', 'off'], current: 'on' },
      { id: 'kimi-m3', efforts: ['low', 'high', 'max'], current: 'low' },
      { id: 'kimi-m4', efforts: ['on', 'off'], current: 'off' },
      { id: 'kimi-m5', efforts: ['low', 'high', 'max'], current: 'max' },
      { id: 'kimi-m6', efforts: ['on', 'off'], current: 'on' },
    ];
    const sessions = new Map();
    let seq = 1;
    function configOptions(session) {
      const entry = models.find((m) => m.id === session.model) || models[0];
      return [
        {
          id: 'model',
          category: 'model',
          name: 'Model',
          type: 'select',
          currentValue: entry.id,
          options: models.map((m) => ({ value: m.id, name: m.id })),
        },
        {
          id: 'thinking',
          category: 'thought_level',
          name: 'Thinking',
          type: 'select',
          currentValue: session.thinking,
          options: entry.efforts.map((value) => ({ value, name: value })),
        },
        {
          id: 'mode',
          category: 'mode',
          name: 'Mode',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'plan', name: 'Plan' },
            { value: 'auto', name: 'Auto' },
            { value: 'yolo', name: 'YOLO' },
          ],
        },
      ];
    }
    function send(msg) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
    }
    createInterface({ input: process.stdin }).on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (!msg.method || msg.id === undefined) return;
      appendFileSync(${JSON.stringify(traceFile)}, msg.method + '\\n');
      if (msg.method === 'initialize') {
        send({
          id: msg.id,
          result: {
            protocolVersion: 1,
            agentInfo: { name: 'Kimi Code CLI', version: '2.10.2' },
            agentCapabilities: {
              loadSession: true,
              promptCapabilities: { image: true, audio: false, embeddedContext: true },
              sessionCapabilities: { list: {}, resume: {}, close: {}, delete: {} },
              mcpCapabilities: { http: true, sse: true },
            },
          },
        });
      } else if (msg.method === 'session/new') {
        const sessionId = 'six-ses-' + seq++;
        const session = { model: models[0].id, thinking: models[0].current };
        sessions.set(sessionId, session);
        send({ id: msg.id, result: { sessionId, configOptions: configOptions(session) } });
      } else if (msg.method === 'session/set_config_option') {
        const session = sessions.get(msg.params.sessionId);
        if (msg.params.configId === 'model') {
          const target = models.find((m) => m.id === msg.params.value);
          if (!target) {
            send({ id: msg.id, error: { code: -32602, message: 'Unknown model' } });
            return;
          }
          session.model = target.id;
          session.thinking = target.current;
        } else if (msg.params.configId === 'thinking') {
          session.thinking = msg.params.value;
        }
        send({ id: msg.id, result: { configOptions: configOptions(session) } });
      } else if (msg.method === 'session/delete' || msg.method === 'session/close') {
        sessions.delete(msg.params.sessionId);
        send({ id: msg.id, result: {} });
      } else if (msg.method === 'session/prompt') {
        send({
          id: msg.id,
          error: {
            code: -32000,
            message: 'AUTH_REQUIRED: active subscription required',
          },
        });
      } else {
        send({ id: msg.id, error: { code: -32601, message: 'Method not found' } });
      }
    });
  `;
}

function useEnv(t, overrides) {
  const previous = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function startService(t, root, profiles, dependencies = {}) {
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(runtimeConfigPath, JSON.stringify({ profiles }));
  const token = 'kimi-runtime-test-token-for-local-gateway';
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      storage: { dataRoot: root },
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      accounts: [{ tenantId: 'test', accountId: 'owner', token, manageHarnesses: true }],
    },
  );
  const service = await startRuntimeService(config, dependencies);
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  });
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(service.url + path, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    if (response.status !== 200)
      throw Object.assign(new Error(JSON.stringify(value)), { status: response.status, value });
    return value;
  };
  return { client: createChatClient({ request }), request, service };
}

test('Kimi CLI discovery verifies ACP initialize without prompting and rejects impostors', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-discover-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binDir = join(root, 'bin');
  const impostorDir = join(root, 'impostor');
  await mkdir(binDir, { recursive: true });
  await mkdir(impostorDir, { recursive: true });
  const trace = join(root, 'trace.txt');
  const command = join(binDir, cliName('kimi'));
  await writeFile(command, await kimiDiscoveryPeer('Kimi Code CLI', '2.10.2', trace), {
    mode: 0o700,
  });

  useEnv(t, { PATH: binDir, HOME: root });
  const manager = createHarnessInstallations(
    root,
    root,
    {},
    {
      darwinLoginPathDirs: async () => [],
    },
  );
  assert.deepEqual(await manager.discover('kimi', true), {
    command,
    args: [],
    version: '2.10.2',
  });
  assert.equal(await readFile(trace, 'utf8'), 'initialize\n');

  const impostorTrace = join(root, 'impostor-trace.txt');
  await writeFile(
    join(impostorDir, cliName('kimi')),
    await kimiDiscoveryPeer('other-cli', '2.10.2', impostorTrace),
    { mode: 0o700 },
  );
  process.env.PATH = impostorDir;
  const impostorManager = createHarnessInstallations(
    root,
    root,
    {},
    {
      darwinLoginPathDirs: async () => [],
    },
  );
  assert.equal(await impostorManager.discover('kimi', true), undefined);
});

test('Kimi Runtime distinguishes missing CLI from invalid explicit command', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-missing-'));
  let discoverCalls = 0;
  const missingInstallations = {
    ...createHarnessInstallations(root, root, {}, { darwinLoginPathDirs: async () => [] }),
    async discover(kind) {
      if (kind === 'kimi') discoverCalls += 1;
      return undefined;
    },
  };
  const missing = await startService(t, root, [{ profileId: 'kimi', kind: 'kimi', cwd: root }], {
    harnessInstallations: missingInstallations,
  });

  const [missingProfile] = await missing.client.profiles('kimi');
  assert.equal(missingProfile?.availability, 'unavailable');
  await assert.rejects(
    missing.client.models('kimi'),
    (error) => error.status === 503 && error.value?.error === 'harness_cli_missing',
  );
  assert.ok(discoverCalls >= 1);

  const rootExplicit = await mkdtemp(join(tmpdir(), 'hh-kimi-explicit-missing-'));
  let explicitDiscoverCalls = 0;
  const explicitInstallations = {
    ...createHarnessInstallations(
      rootExplicit,
      rootExplicit,
      {},
      {
        darwinLoginPathDirs: async () => [],
      },
    ),
    async discover(kind) {
      if (kind === 'kimi') explicitDiscoverCalls += 1;
      return undefined;
    },
  };
  const invalidExplicit = await startService(
    t,
    rootExplicit,
    [
      {
        profileId: 'kimi-explicit',
        kind: 'kimi',
        cwd: rootExplicit,
        command: join(rootExplicit, cliName('nonexistent-kimi')),
      },
    ],
    { harnessInstallations: explicitInstallations },
  );

  const explicitProfiles = await invalidExplicit.client.profiles('kimi');
  const explicitProfile = explicitProfiles.find((entry) => entry.profileId === 'kimi-explicit');
  assert.equal(explicitProfile?.availability, 'unavailable');
  assert.equal(explicitProfile?.unavailableReason, 'kimi ACP connection unavailable');
  await assert.rejects(
    invalidExplicit.client.models('kimi-explicit'),
    (error) => error.status === 503 && error.value?.error === 'unavailable',
  );
  assert.equal(explicitDiscoverCalls, 0);
});

test('Kimi Runtime reports AUTH_REQUIRED (-32000) during session/new at models, main, and driver boundaries', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-auth-new-'));
  useEnv(t, { MOCK_KIMI_AUTH_ERROR_ON: 'session/new' });
  const { client } = await startService(t, root, [
    {
      profileId: 'kimi',
      kind: 'kimi',
      cwd: root,
      command: process.execPath,
      commandArgs: [mockKimi],
    },
  ]);

  const [signedOutProfile] = await client.profiles('kimi');
  assert.equal(signedOutProfile?.availability, 'unavailable');
  assert.match(signedOutProfile?.unavailableReason ?? '', /kimi login/);

  // Gateway preserves its fixed { error: code } contract without exposing raw exception text.
  await assert.rejects(
    client.models('kimi'),
    (error) => error.status === 503 && error.value?.error === 'unavailable',
  );
  // Creating the main conversation resolves models via session/new, so AUTH_REQUIRED fails here.
  await assert.rejects(
    client.main('kimi'),
    (error) => error.status === 503 && error.value?.error === 'unavailable',
  );

  // Verify the sanitized, actionable login guidance produced by KimiDriver.
  const direct = new Harness(
    createDriver({
      cwd: root,
      command: process.execPath,
      commandArgs: [mockKimi],
      env: { ...process.env, MOCK_KIMI_AUTH_ERROR_ON: 'session/new' },
    }),
  );
  t.after(() => direct.dispose());
  await assert.rejects(
    direct.listModels(),
    (error) =>
      error?.code === -32000 &&
      error?.reason === 'model_authorization_failed' &&
      /kimi login/.test(String(error?.message ?? '')),
  );
  await assert.rejects(
    direct.createConversation(),
    (error) =>
      error?.code === -32000 &&
      error?.reason === 'model_authorization_failed' &&
      /kimi login/.test(String(error?.message ?? '')),
  );
});

test('Kimi Runtime lists 6 models without prompting and surfaces AUTH_REQUIRED on first prompt', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-auth-prompt-'));
  const trace = join(root, 'trace.txt');
  const script = join(root, 'six-model-kimi.mjs');
  await writeFile(script, sixModelAuthPromptFixture(trace));
  const { client } = await startService(t, root, [
    {
      profileId: 'kimi',
      kind: 'kimi',
      cwd: root,
      command: process.execPath,
      commandArgs: [script],
    },
  ]);

  const models = await client.models('kimi');
  assert.equal(models.length, 6);
  assert.deepEqual(models[0]?.reasoningEfforts, ['low', 'high', 'max']);
  assert.deepEqual(models[1]?.reasoningEfforts, ['on', 'off']);
  assert.ok(existsSync(trace));
  assert.equal(
    (await readFile(trace, 'utf8'))
      .trim()
      .split('\n')
      .filter((method) => method === 'session/prompt').length,
    0,
  );

  const main = await client.main('kimi');
  assert.equal(main.permission, 'ask');
  await client.send(main.conversationId, 'First prompt', 'kimi-auth-prompt-1');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const failed = snapshot.events.find(
        ({ event }) => event.type === 'terminal' && event.state === 'failed',
      );
      assert.ok(failed, snapshot.status);
      assert.equal(failed.event.failureReason, 'model_authorization_failed');
    },
    { timeout: 12_000, interval: 60 },
  );
});

test('Kimi Runtime handles lifecycle, model/reasoning selection, and ask-mode approvals', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-e2e-'));
  const sideEffectFile = join(root, 'effects.txt');
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_SIDE_EFFECT_FILE: sideEffectFile,
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const { client } = await startService(t, root, [
    {
      profileId: 'kimi',
      kind: 'kimi',
      cwd: root,
      command: process.execPath,
      commandArgs: [mockKimi],
    },
  ]);

  const [profile] = await client.profiles('kimi');
  assert.equal(profile?.availability, 'ready', profile?.unavailableReason);
  assert.equal(profile?.kind, 'kimi');

  const models = await client.models('kimi');
  assert.deepEqual(
    models.map((model) => ({ id: model.id, efforts: model.reasoningEfforts })),
    [
      { id: 'alpha', efforts: ['low', 'high', 'max'] },
      { id: 'beta', efforts: ['on', 'off'] },
    ],
  );

  const main = await client.main('kimi');
  assert.equal(main.permission, 'ask');

  await client.selectRuntime(main.conversationId, {
    profileId: 'kimi',
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  await client.send(main.conversationId, 'INSPECT_SUMMARY', 'kimi-e2e-1');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const reply = snapshot.messages.find((m) => m.role === 'assistant');
      assert.ok(reply, snapshot.status);
      assert.match(reply.text, /"model":"beta"/);
      assert.match(reply.text, /"thinking":"off"/);
      assert.match(reply.text, /"mode":"default"/);
      assert.match(reply.text, /"blockCount":/);
    },
    { timeout: 12_000, interval: 60 },
  );

  // Rejecting a permission request must produce zero side effects.
  await client.send(main.conversationId, 'PERMISSION_SIDE_EFFECT', 'kimi-e2e-deny');
  const denyApproval = await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const pending = snapshot.events.find(({ event }) => event.type === 'approval_required');
      assert.ok(pending, snapshot.status);
      return pending;
    },
    { timeout: 12_000, interval: 60 },
  );
  await client.respondApproval(main.conversationId, denyApproval.event.approvalRef, 'deny');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const replies = snapshot.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      assert.equal(replies[1].text, 'OUTCOME=deny;EFFECTS=0');
    },
    { timeout: 12_000, interval: 60 },
  );
  assert.equal(existsSync(sideEffectFile), false);

  // Approving a fresh permission request must use allow_once and execute exactly one side effect.
  await client.send(main.conversationId, 'PERMISSION_SIDE_EFFECT', 'kimi-e2e-allow');
  const allowApproval = await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const pending = snapshot.events.find(
        ({ event }) =>
          event.type === 'approval_required' &&
          event.approvalRef !== denyApproval.event.approvalRef,
      );
      assert.ok(pending, snapshot.status);
      return pending;
    },
    { timeout: 12_000, interval: 60 },
  );
  await client.respondApproval(main.conversationId, allowApproval.event.approvalRef, 'allow');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const replies = snapshot.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 3);
      assert.equal(replies[2].text, 'OUTCOME=once;EFFECTS=1');
    },
    { timeout: 12_000, interval: 60 },
  );
  assert.equal((await readFile(sideEffectFile, 'utf8')).trim(), '1');
});

test('Kimi Runtime auto-registers kimi when profiles is empty and harnessInstallations is present', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-auto-profile-'));
  const installations = {
    ...createHarnessInstallations(root, root, {}, { darwinLoginPathDirs: async () => [] }),
    async discover(kind) {
      if (kind === 'kimi')
        return { command: process.execPath, args: [mockKimi], version: '2.10.2' };
      return undefined;
    },
  };
  const { client } = await startService(t, root, [], { harnessInstallations: installations });
  const profiles = await client.profiles('kimi');
  assert.ok(profiles.some((profile) => profile.profileId === 'kimi' && profile.kind === 'kimi'));
});

test('Kimi in-app login supports cancellation and refreshes profile and models without restarting Runtime', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-inapp-login-'));
  const kimiHome = join(root, '.kimi-code');
  const pidFile = join(root, 'login.pid');
  useEnv(t, {
    HOME: root,
    USERPROFILE: root,
    KIMI_CODE_HOME: kimiHome,
    MOCK_KIMI_REQUIRE_CREDENTIAL_FILE: '1',
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
    MOCK_KIMI_LOGIN_PID_FILE: pidFile,
    MOCK_KIMI_LOGIN_DELAY_MS: '15000',
    MOCK_KIMI_LOGIN_EXIT_CODE: '0',
  });
  const installations = {
    ...createHarnessInstallations(root, root, {}, { darwinLoginPathDirs: async () => [] }),
    async discover(kind) {
      if (kind === 'kimi')
        return { command: process.execPath, args: [mockKimi], version: '2.11.0' };
      return undefined;
    },
  };
  const { client, request } = await startService(t, root, [], {
    harnessInstallations: installations,
  });

  // 1. Initially signed out: CLI is installed, profile is unavailable (needs sign-in), setup is not ready.
  const [initialProfile] = await client.profiles('kimi');
  assert.equal(initialProfile?.availability, 'unavailable');
  assert.match(initialProfile?.unavailableReason ?? '', /kimi login/);
  const initialSetup = await client.harnessSetupStatus('kimi');
  assert.equal(initialSetup.installed, true);
  assert.equal(initialSetup.localRuntime, true);
  assert.equal(initialSetup.modelReady, false);
  assert.equal(initialSetup.region, 'mainland-cn');

  // Gateway rejects invalid region inputs at the boundary.
  await assert.rejects(
    request('/v1/harness-installations/kimi/configure', 'POST', { region: 'invalid' }),
    (error) => error.status === 400,
  );

  // 2. Start slow global browser login, verify parsed device code + URL + region, then cancel cleanly.
  const startedSlow = await client.startKimiLogin({ region: 'global' });
  assert.equal(startedSlow.status, 'started');
  assert.equal(startedSlow.setup.actionPending, true);
  assert.equal(startedSlow.setup.region, 'global');
  assert.equal(
    startedSlow.setup.verificationUrl,
    'https://auth.kimi.ai/activate?user_code=GLOB-1234',
  );
  assert.equal(startedSlow.setup.userCode, 'GLOB-1234');
  await t.waitFor(() => assert.equal(existsSync(pidFile), true), { timeout: 5_000, interval: 40 });
  const cancelled = await client.cancelKimiLogin();
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.setup.actionPending, false);
  assert.equal(cancelled.setup.verificationUrl, undefined);
  assert.equal(cancelled.setup.userCode, undefined);
  assert.equal(cancelled.setup.modelReady, false);

  // 3. Complete browser login: profile and model catalog refresh immediately without restarting Runtime.
  process.env.MOCK_KIMI_LOGIN_DELAY_MS = '300';
  const startedReal = await client.startKimiLogin({ region: 'mainland-cn' });
  assert.equal(startedReal.status, 'started');
  assert.equal(startedReal.setup.region, 'mainland-cn');
  await t.waitFor(
    async () => {
      const setup = await client.harnessSetupStatus('kimi');
      assert.equal(setup.actionPending, false);
      assert.equal(setup.modelReady, true);
    },
    { timeout: 10_000, interval: 60 },
  );
  const [readyProfile] = await client.profiles('kimi');
  assert.equal(readyProfile?.availability, 'ready', readyProfile?.unavailableReason);
  const models = await client.models('kimi');
  assert.deepEqual(
    models.map((m) => m.id),
    ['alpha', 'beta'],
  );

  // 4. Removing credentials externally (e.g. `kimi logout` in terminal) and clicking Check again invalidates cached connection.
  await rm(join(kimiHome, 'credentials'), { recursive: true, force: true });
  await client.harnessInstallation('kimi');
  const [afterLogout] = await client.profiles('kimi');
  assert.equal(afterLogout?.availability, 'unavailable');
  assert.match(afterLogout?.unavailableReason ?? '', /kimi login/);
});
