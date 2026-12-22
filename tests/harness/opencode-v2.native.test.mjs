import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sendSyntheticResponse } from '../../packages/harness-adapter/tests/responses-fixture.mjs';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createHarnessInstallations } from '../../apps/runtime-service/dist/install/harness-tools.js';
import { createManagedHarnesses } from '../../apps/runtime-service/dist/launch/managed-harnesses.js';

test(
  'local OpenCode 2 connects, delivers HH tool replies and continues the conversation after Runtime restart',
  {
    skip: process.env.HH_NATIVE_OPENCODE_V2 !== '1',
    timeout: 120_000,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-opencode-v2-'));
    const requests = [];
    const responses = [];
    let quotaExhausted = false;
    const replyCode = (text) => {
      const args = { reason: 'direct_reply', content: { type: 'text', text } };
      // The conversation receives the reply even when the native tool log omits its receipt.
      return 'await tools.hh.request_output(' + JSON.stringify(args) + ')';
    };
    const provider = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      if (quotaExhausted) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            type: 'error',
            error: { type: 'FreeUsageLimitError', message: 'Free usage limit reached.' },
          }),
        );
        return;
      }
      if (req.url.endsWith('/responses')) {
        responses.push(body);
        const id = 'resp_' + responses.length;
        const call =
          body.tools?.some((tool) => tool.name === 'execute') &&
          body.input.at(-1)?.type !== 'function_call_output';
        const item = call
          ? {
              id: 'fc_' + id,
              type: 'function_call',
              call_id: 'call_' + id,
              name: 'execute',
              arguments: JSON.stringify({ code: replyCode('Received via Responses.') }),
            }
          : {
              id: 'msg_' + id,
              type: 'message',
              role: 'assistant',
              content: [{ type: 'output_text', text: 'Done.', annotations: [] }],
            };
        sendSyntheticResponse(res, item, id);
        return;
      }
      if (!req.url.endsWith('/chat/completions')) {
        res.writeHead(404).end();
        return;
      }
      requests.push(body);
      if (body.model === 'fixture') assert.equal(req.headers.authorization, 'Bearer fixture');
      const messages = body.messages ?? [];
      const last = messages.at(-1);
      const followup = messages.some(
        (m) => m.role === 'user' && JSON.stringify(m.content).includes('HH_SECOND_TURN'),
      );
      const restarted = messages.some(
        (m) => m.role === 'user' && JSON.stringify(m.content).includes('HH_THIRD_TURN'),
      );
      const reply = restarted
        ? 'Back after restart.'
        : followup
          ? 'Received the follow-up.'
          : 'Hello from OpenCode 2.';
      const hasTool = (name) => body.tools?.some((t) => t.function?.name === name);
      const userIncludes = (text) =>
        messages.some((m) => m.role === 'user' && JSON.stringify(m.content).includes(text));
      const titleRequest = userIncludes('Write a short title for this side chat');
      const childMessage = userIncludes('HH_DELEGATE_CHILD');
      const delegate =
        last?.role === 'user' &&
        JSON.stringify(last.content).includes('HH_DELEGATE_PARENT') &&
        hasTool('subagent') &&
        !messages.some((m) => m.role === 'tool');
      const call = delegate
        ? {
            name: 'subagent',
            args: {
              agent: 'explore',
              description: 'Fixture lookup',
              prompt: 'HH_DELEGATE_CHILD: return the fixture result.',
            },
          }
        : !childMessage && !titleRequest && hasTool('execute') && last?.role !== 'tool'
          ? { name: 'execute', args: { code: replyCode(reply) } }
          : undefined;
      const delta = call
        ? {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'call_' + requests.length,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.args) },
              },
            ],
          }
        : {
            role: 'assistant',
            content: childMessage
              ? 'Native child fixture result.'
              : titleRequest
                ? 'HH fixture sidechat title'
                : hasTool('execute')
                  ? 'Delivered via the HH tool.'
                  : 'Synthetic title',
          };
      const chunk = (delta, finish_reason) =>
        'data: ' +
        JSON.stringify({
          id: 'completion_' + requests.length,
          object: 'chat.completion.chunk',
          created: 1,
          model: 'fixture',
          ...(finish_reason && {
            usage: {
              prompt_tokens: 12,
              completion_tokens: 5,
              total_tokens: 17,
              prompt_tokens_details: { cached_tokens: 9 },
              completion_tokens_details: { reasoning_tokens: 3 },
            },
          }),
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n';
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(chunk(delta, null) + chunk({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n');
    });
    await new Promise((resolve) => provider.listen(0, '127.0.0.1', resolve));
    // Treat an isolated OS home as the user's pre-existing terminal installation.
    const host = join(root, 'host');
    const home = {
      HOME: host,
      USERPROFILE: host,
      XDG_CONFIG_HOME: join(host, 'config'),
      XDG_DATA_HOME: join(host, 'data'),
      XDG_STATE_HOME: join(host, 'state'),
      XDG_CACHE_HOME: join(host, 'cache'),
    };
    const original = process.env;
    process.env = { ...original, ...home };
    for (const key of Object.keys(process.env))
      if (key.startsWith('OPENCODE_')) delete process.env[key];
    const configDir = join(home.XDG_CONFIG_HOME, 'opencode');
    const providerConfig = {
      model: 'hh-local-test/fixture',
      providers: {
        'hh-local-test': {
          name: 'Local Test',
          package: '@ai-sdk/openai-compatible',
          settings: {
            baseURL: 'http://127.0.0.1:' + provider.address().port + '/v1',
          },
          models: {
            fixture: {
              name: 'Local fixture',
              capabilities: { tools: true },
              limit: { context: 1048576, output: 4096 },
            },
          },
        },
      },
    };
    let service, managed;
    t.after(async () => {
      managed?.close();
      await service?.stop();
      process.env = original;
      provider.closeAllConnections();
      await new Promise((resolve) => provider.close(resolve));
      await rm(root, { recursive: true, force: true });
    });
    await mkdir(configDir, { recursive: true });
    const configFile = join(configDir, 'opencode.json');
    await writeFile(configFile, JSON.stringify(providerConfig));
    const credentials = join(host, 'fixture.json');
    await writeFile(
      credentials,
      JSON.stringify([
        {
          id: 'fixture',
          integrationID: 'hh-local-test',
          label: 'Fixture',
          active: true,
          value: { type: 'key', key: 'fixture' },
        },
      ]),
    );
    await promisify(execFile)('opencode', ['auth', 'import', '--standalone', credentials], {
      cwd: host,
      env: process.env,
    });
    const token = 'opencode-fixture-account-token';
    const runtimeConfigPath = join(root, 'profiles.json');
    await writeFile(
      runtimeConfigPath,
      JSON.stringify({
        profiles: [
          {
            profileId: 'seed-dsh',
            kind: 'dsh',
            cwd: root,
            command: process.execPath,
            commandArgs: [
              fileURLToPath(
                new URL(
                  '../../packages/harness-adapter/tests/fixtures/acp-agent.mjs',
                  import.meta.url,
                ),
              ),
              'deepseek-harness-acp',
            ],
          },
        ],
      }),
    );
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
    async function start() {
      const installations = createHarnessInstallations(root, root);
      managed = createManagedHarnesses(root, root, installations);
      service = await startRuntimeService(config, {
        harnessInstallations: installations,
        connectManagedHarness: managed.connect,
        openCodeSetup: managed.openCodeSetup,
        startLocalRuntimes: managed.restore,
      });
    }
    await start();
    const client = createChatClient({
      request: async (path, method = 'GET', body) => {
        const res = await fetch(service.url + path, {
          method,
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        const val = await res.json();
        assert.equal(res.status, 200, JSON.stringify(val));
        return val;
      },
    });
    const installed = await client.harnessInstallation('opencode');
    assert.equal(installed.opencode, true);
    assert.match(installed.openCodeAcpVersion, /^2\./);
    assert.equal(installed.openCodeVersion, installed.openCodeAcpVersion);
    const desktopScan = await client.harnessInstallations();
    assert.equal(desktopScan.opencode, true);
    assert.equal(desktopScan.openCodeAcpVersion, installed.openCodeAcpVersion);
    const { profileId } = await client.connectHarness('opencode');
    assert.equal((await client.connectHarness('opencode')).profileId, profileId);
    const login = await client.openCodeSetup();
    assert.equal(login.hasCredentials, true);
    assert.doesNotMatch(login.command, /HOME=|XDG_|fixture/);
    assert.ok(login.command.includes('login'));
    const models = await client.models(profileId);
    assert.ok(models.some((m) => m.provider === 'hh-local-test' && m.id === 'fixture'));
    const { conversationId } = await client.main('seed-dsh');
    assert.equal((await client.get(conversationId)).profileId, 'seed-dsh');
    assert.equal(
      models.find((m) => m.provider === 'opencode' && m.id === 'mimo-v2.6-flash-free')
        ?.reasoningEfforts,
      undefined,
    );
    await client.send(conversationId, 'inspect-selection', 'seed-turn');
    let seedReply;
    await t.waitFor(async () => {
      const seed = await client.get(conversationId);
      assert.equal(seed.status, 'succeeded');
      seedReply = seed.messages.find((m) => m.role === 'assistant').text;
    });
    await client.selectRuntime(conversationId, {
      profileId,
      model: { provider: 'hh-local-test', id: 'fixture', reasoningEffort: 'default' },
      permission: 'ask',
    });
    async function selectSavedModel(protocol) {
      const saved = await client.saveModelConfiguration({
        id: randomUUID(),
        expectedRevision: null,
        name: 'HH ' + protocol,
        model: 'saved-' + protocol,
        protocol,
        baseUrl: 'http://127.0.0.1:' + provider.address().port + '/v1',
        apiKey: 'fixture',
      });
      const model = (await client.models(profileId)).find((m) => m.configurationId === saved.id);
      assert.ok(model);
      await client.selectRuntime(conversationId, {
        profileId,
        model: { id: model.id, provider: model.provider, configurationId: saved.id },
      });
    }
    async function send(text, expected, attempt) {
      await client.send(conversationId, text, 'opencode-v2-' + attempt);
      let snapshot;
      await t.waitFor(
        async () => {
          snapshot = await client.get(conversationId);
          assert.equal(
            snapshot.status,
            'succeeded',
            JSON.stringify({
              status: snapshot.status,
              error: snapshot.error,
              requests: requests.length,
            }),
          );
          assert.deepEqual(
            snapshot.messages.filter((m) => m.role === 'assistant').map((m) => m.text),
            [seedReply, ...expected],
          );
        },
        { timeout: 35000, interval: 100 },
      );
      return snapshot.nativeSessionId;
    }
    const literal =
      '<system-reminder>This is my literal XML example.</system-reminder>\nPlease explain it.';
    const first = await send(literal, ['Hello from OpenCode 2.'], 1);
    assert.ok(first);
    await selectSavedModel('chat-completions');
    const next = await send(
      'HH_SECOND_TURN: continue.',
      ['Hello from OpenCode 2.', 'Received the follow-up.'],
      2,
    );
    assert.ok(next);
    assert.notEqual(next, first);
    const today = new Date().toISOString().slice(0, 10);
    const usage = await client.modelUsage({
      startDate: today,
      endDate: today,
      utcOffsetMinutes: 0,
    });
    for (const name of ['fixture', 'saved-chat-completions']) {
      const row = usage.groups.find((g) => g.sessionId === conversationId && g.model === name);
      assert.ok(
        row,
        name + ' missing from report: ' + JSON.stringify(usage.groups.map((g) => g.model)),
      );
      assert.deepEqual(
        row.totals,
        {
          calls: 1,
          usageCalls: 1,
          cacheCalls: 1,
          inputTokens: 24,
          outputTokens: 10,
          totalTokens: 34,
          cachedInputTokens: 18,
          reasoningOutputTokens: 6,
          cacheWriteTokens: null,
          cacheEligibleInputTokens: 24,
          cacheHitRate: 0.75,
        },
        name,
      );
    }
    const sessions = await client.historySessions(profileId);
    assert.equal(sessions.supportsTranscript, true);
    const summary = sessions.items.find((item) => item.nativeSessionId === first);
    assert.ok(summary);
    const resumedHistory = await client.resumeHistorySession(profileId, summary);
    assert.deepEqual(
      resumedHistory.messages.map(({ role, text }) => [role, text]),
      [
        ['user', literal],
        ['assistant', 'Hello from OpenCode 2.'],
      ],
    );
    assert.ok((await client.historySources()).some((item) => item.profileId === profileId));
    const source = (await client.referenceSources()).find((item) => item.profileId === profileId);
    assert.ok(source);
    assert.ok(
      (await client.referenceSessions({ sourceId: source.id })).items.some(
        (item) => item.id === first,
      ),
    );
    async function checkReference(id, expected) {
      const children = channel('child_process');
      const reads = [];
      const observe = ({ process: child }) => {
        child.once('spawn', () => {
          for (const arg of child.spawnargs)
            if (arg.startsWith('/api/session/' + id + '/message')) reads.push(arg);
        });
      };
      children.subscribe(observe);
      try {
        const ref = await client.prepareReference({ sourceId: source.id, id });
        assert.deepEqual(reads, [], 'HH references should not read the native transcript');
        const material = JSON.parse(ref.contextText.slice(ref.contextText.lastIndexOf('\n') + 1));
        assert.equal(material.excerpt, expected);
        assert.equal(await readFile(material.path, 'utf8'), expected);
      } finally {
        children.unsubscribe(observe);
      }
    }
    const firstTranscript = '用户：\n' + literal + '\n\n助手：\nHello from OpenCode 2.';
    await checkReference(first, firstTranscript);
    await checkReference(
      next,
      '用户：\nHH_SECOND_TURN: continue.\n\n助手：\nReceived the follow-up.',
    );
    managed.close();
    await service.stop();
    service = undefined;
    await start();
    await checkReference(first, firstTranscript);
    assert.equal((await client.openCodeSetup()).hasCredentials, true);
    assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), providerConfig);
    await send(
      'HH_THIRD_TURN: continue after restart.',
      ['Hello from OpenCode 2.', 'Received the follow-up.', 'Back after restart.'],
      3,
    );
    await selectSavedModel('responses');
    await send(
      'HH_FOURTH_TURN: try Responses.',
      [
        'Hello from OpenCode 2.',
        'Received the follow-up.',
        'Back after restart.',
        'Received via Responses.',
      ],
      4,
    );
    const afterSwitch = await client.modelUsage({
      startDate: today,
      endDate: today,
      utcOffsetMinutes: 0,
    });
    const operations = await client.modelUsageOperations({
      ...afterSwitch.query,
      sessionId: conversationId,
    });
    const providerTurns = operations.items.filter((op) =>
      ['fixture', 'saved-chat-completions', 'saved-responses'].includes(op.model),
    );
    assert.deepEqual(providerTurns.map((op) => op.model).sort(), [
      'fixture',
      'saved-chat-completions',
      'saved-chat-completions',
      'saved-responses',
    ]);
    for (const { model, usage } of providerTurns) {
      assert.deepEqual(
        usage,
        model === 'saved-responses'
          ? { inputTokens: 200, outputTokens: 20 }
          : { inputTokens: 24, outputTokens: 10, cachedInputTokens: 18, reasoningOutputTokens: 6 },
        model,
      );
    }
    const uncached = afterSwitch.groups.find(
      (g) => g.sessionId === conversationId && g.model === 'saved-responses',
    );
    assert.deepEqual(uncached?.totals, {
      calls: 1,
      usageCalls: 1,
      cacheCalls: 0,
      inputTokens: 200,
      outputTokens: 20,
      totalTokens: 220,
      cachedInputTokens: null,
      reasoningOutputTokens: null,
      cacheWriteTokens: null,
      cacheEligibleInputTokens: null,
      cacheHitRate: null,
    });
    assert.ok(
      responses.some(
        (r) =>
          r.model === 'saved-responses' &&
          r.input.some((item) => item.type === 'function_call_output'),
      ),
    );
    const side = await client.createHistoryDraft(profileId, randomUUID());
    await client.selectRuntime(side.conversationId, {
      profileId,
      model: { id: 'fixture', provider: 'hh-local-test' },
    });
    await client.send(side.conversationId, 'HH_SIDE_OPEN', 'scope-side');
    await t.waitFor(
      async () => {
        const value = await client.get(side.conversationId);
        assert.equal(value.status, 'succeeded');
        assert.equal(value.title, 'HH fixture sidechat title');
      },
      { timeout: 18000 },
    );
    const { createHarness } = await import('../../packages/harness-adapter/dist/index.js');
    const openNative = () =>
      createHarness('opencode', {
        transport: 'acp',
        directory: root,
        env: {
          ...process.env,
          HOME: root,
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            providers: {
              'hh-local-test': {
                ...providerConfig.providers['hh-local-test'],
                settings: {
                  ...providerConfig.providers['hh-local-test'].settings,
                  apiKey: 'fixture',
                },
              },
            },
            model: providerConfig.model,
          }),
          XDG_CONFIG_HOME: join(root, 'child-config'),
          XDG_DATA_HOME: join(root, 'child-data'),
          XDG_STATE_HOME: join(root, 'child-state'),
          XDG_CACHE_HOME: join(root, 'child-cache'),
        },
      });
    let native = openNative();
    try {
      const options = {
        model: { id: 'fixture', provider: 'hh-local-test' },
        systemPrompt: 'HH_NATIVE_INSTRUCTION',
      };
      const parent = await native.createConversation(options);
      const events = [];
      native.subscribeSubagents((event) => events.push(event));
      const delegated = await native.run(parent.id, 'HH_DELEGATE_PARENT', {
        signal: AbortSignal.timeout(16000),
      });
      assert.equal(delegated.status, 'completed');
      const child = events.find(
        (event) => event.parentThreadId === parent.nativeId && event.kind === 'started',
      );
      assert.ok(child, 'Expected owned OpenCode child session');
      await t.waitFor(
        async () => {
          const result = await native.readSubagentResult(child.childThreadId);
          assert.equal(result?.status, 'completed');
          assert.equal(result.text, 'Native child fixture result.');
        },
        { timeout: 12000, interval: 200 },
      );
      await t.waitFor(
        () =>
          assert.ok(
            events.some((e) => e.childThreadId === child.childThreadId && e.kind === 'completed'),
            'Expected native terminal notification',
          ),
        { timeout: 4000 },
      );
      assert.equal(
        (await native.reconcilePersisted(parent.nativeId, delegated.nativeId)).status,
        'completed',
      );
      async function follow(session, input) {
        const result = await native.run(session.id, input, { signal: AbortSignal.timeout(16000) });
        assert.equal(result.status, 'completed', result.failureReason);
        const body = requests.find(
          (r) =>
            r.messages?.at(-1)?.role === 'user' &&
            JSON.stringify(r.messages.at(-1).content).includes(input) &&
            JSON.stringify(r.messages.at(-1).content).includes('[hi-harness turn '),
        );
        assert.ok(body, input);
        const users = body.messages.filter((m) => m.role === 'user');
        assert.equal(JSON.stringify(users).split(options.systemPrompt).length - 1, 1);
        assert.doesNotMatch(JSON.stringify(users.at(-1)), /Runtime instructions:/);
      }
      await follow(parent, 'HH_NATIVE_NEXT');
      const branch = await native.forkConversation(parent.nativeId, options);
      await follow(branch, 'HH_NATIVE_BRANCH');
      await native.closeSession(parent.id);
      await native.dispose();
      native = openNative();
      const restored = await native.continueConversation(parent.nativeId, options);
      await follow(restored, 'HH_NATIVE_RESUMED');
    } finally {
      await native.dispose();
    }
    quotaExhausted = true;
    await client.send(conversationId, 'Test the provider limit.', 'quota-exhausted');
    await t.waitFor(
      async () => {
        const snapshot = await client.get(conversationId);
        assert.equal(snapshot.status, 'failed');
        assert.equal(snapshot.failureReason, 'model_quota_exhausted');
      },
      { timeout: 15000 },
    );
    assert.ok(
      requests.some(
        (r) =>
          JSON.stringify(r.messages).includes('HH_THIRD_TURN') &&
          JSON.stringify(r.messages).includes('Received the follow-up.'),
      ),
    );
    assert.ok(
      requests.some(
        (r) => r.model === 'saved-chat-completions' && r.messages.some((m) => m.role === 'tool'),
      ),
    );
    assert.ok(
      requests.some(
        (r) =>
          JSON.stringify(r.messages).includes('HH_SECOND_TURN') &&
          JSON.stringify(r.messages).includes('Hello from OpenCode 2.'),
      ),
    );
  },
);

test(
  'OpenCode 2 restores a saved MiMo default and uses only the effort levels of the selected model',
  {
    skip: process.env.HH_NATIVE_OPENCODE_V2 !== '1',
    timeout: 45000,
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-opencode-selection-'));
    const { createHarness } = await import('../../packages/harness-adapter/dist/index.js');
    const home = join(directory, 'home');
    const harness = createHarness('opencode', {
      transport: 'acp',
      directory,
      env: {
        ...process.env,
        HOME: home,
        XDG_DATA_HOME: join(home, 'data'),
        XDG_CONFIG_HOME: join(home, 'config'),
        XDG_STATE_HOME: join(home, 'state'),
        XDG_CACHE_HOME: join(home, 'cache'),
      },
    });
    t.after(async () => {
      await harness.dispose();
      await rm(directory, { recursive: true, force: true });
    });
    const models = await harness.listModels();
    const mimo = models.find((m) => m.provider === 'opencode' && m.id === 'mimo-v2.6-flash-free');
    assert.ok(mimo);
    assert.equal(mimo.reasoningEfforts, undefined);
    const selected = { id: mimo.id, provider: mimo.provider };
    const saved = await harness.createConversation({
      model: { ...selected, reasoningEffort: 'default' },
    });
    await assert.rejects(
      harness.setSessionModel(saved.id, { ...selected, reasoningEffort: 'high' }),
      /reasoning effort/,
    );
    const other = models.find((m) => m.reasoningEfforts?.length);
    assert.ok(other);
    assert.equal(harness.canSetSessionModel(saved.id, other), true);
    assert.equal(harness.canSetSessionModel(saved.id, { ...selected, id: 'missing-model' }), false);
    await harness.setSessionModel(saved.id, {
      id: other.id,
      provider: other.provider,
      reasoningEffort: other.reasoningEfforts.at(-1),
    });
    await harness.setSessionModel(saved.id, selected);
    await harness.closeSession(saved.id);
    const resumed = await harness.continueConversation(saved.nativeId, {
      model: selected,
      expectedNativeSessionVersion: saved.nativeId,
    });
    assert.equal(resumed.nativeId, saved.nativeId);
    await assert.rejects(
      harness.resumeSession({ ...saved, config: 'invalid' }, { model: selected }),
      /configuration mismatch/i,
    );
    const fork = await harness.forkConversation(saved.nativeId, {
      model: selected,
      expectedNativeSessionVersion: saved.nativeId,
    });
    assert.notEqual(fork.nativeId, saved.nativeId);
  },
);

test(
  'local OpenCode pages past an older large tool result without losing visible messages',
  {
    skip: process.env.HH_NATIVE_OPENCODE_V2 !== '1',
    timeout: 60000,
  },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'hh-opencode-large-history-'));
    const home = join(directory, 'home');
    const env = {
      ...process.env,
      HOME: home,
      XDG_CONFIG_HOME: join(home, 'config'),
      XDG_DATA_HOME: join(home, 'data'),
      XDG_STATE_HOME: join(home, 'state'),
      XDG_CACHE_HOME: join(home, 'cache'),
    };
    const cli = (...args) => promisify(execFile)('opencode', args, { cwd: directory, env });
    const { createHarness } = await import('../../packages/harness-adapter/dist/index.js');
    const harness = createHarness('opencode', { transport: 'acp', directory, env });
    t.after(async () => {
      await harness.dispose();
      await rm(directory, { recursive: true, force: true });
    });
    const seed = await harness.createConversation({});
    const { info } = JSON.parse(
      (await cli('session', 'export', '--standalone', seed.nativeId)).stdout,
    );
    for (const megabytes of [1, 17]) {
      const id = 'ses_' + randomUUID();
      const msg = () => 'msg_' + randomUUID();
      const fixture = join(directory, 'import.json');
      await writeFile(
        fixture,
        JSON.stringify({
          info: { ...info, id },
          messages: [
            { type: 'user', id: msg(), time: { created: 1 }, text: 'Old question' },
            {
              type: 'assistant',
              id: msg(),
              time: { created: 2, completed: 3 },
              agent: 'build',
              model: { providerID: 'opencode', id: 'fixture' },
              content: [
                {
                  type: 'tool',
                  id: 'call_fixture',
                  name: 'read',
                  time: { created: 2 },
                  state: {
                    status: 'completed',
                    input: {},
                    content: [{ type: 'text', text: 'x'.repeat(megabytes * 1024 * 1024) }],
                  },
                },
              ],
            },
            { type: 'user', id: msg(), time: { created: 4 }, text: 'Recent question' },
          ],
        }),
      );
      await cli('session', 'import', '--standalone', fixture);
      const started = performance.now();
      const latest = await harness.readConversation(id, undefined, 1);
      t.diagnostic(
        megabytes +
          ' MiB historical tool result: first page in ' +
          Math.round(performance.now() - started) +
          ' ms',
      );
      assert.deepEqual(
        latest.messages.map((m) => m.text),
        ['Recent question'],
      );
      assert.ok(latest.nextCursor);
      const older = await harness.readConversation(id, latest.nextCursor, 1);
      assert.deepEqual(
        older.messages.map((m) => m.text),
        ['Old question'],
      );
      assert.deepEqual(
        (await harness.readReference(id)).messages.map((m) => m.text),
        ['Old question', 'Recent question'],
      );
    }
  },
);
