import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { createHarness } from '../../packages/harness-adapter/dist/index.js';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attachmentMarkdown } from '../../packages/contracts/dist/chat-attachment.js';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';

const peer = fileURLToPath(
  new URL('../../packages/harness-adapter/tests/fixtures/acp-agent.mjs', import.meta.url),
);
async function startClient(t, root, profiles, harnessInstallations, sessions) {
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(runtimeConfigPath, JSON.stringify({ profiles, sessions }));
  const token = 'acp-test-token-for-local-gateway';
  const config = readConfig(
    {},
    {
      version: 1,
      logLevel: 'silent',
      gateway: { port: 0 },
      runtimeConfigPath,
      storage: { dataRoot: root },
      agent: { config: { workspaceRoot: join(root, 'agents') } },
      accounts: [
        { tenantId: 'test', accountId: 'owner', token, manageHarnesses: !!harnessInstallations },
      ],
    },
  );
  const start = () => startRuntimeService(config, { harnessInstallations });
  let service = await start();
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
  const client = createChatClient({ request });
  return {
    ...client,
    workspace: async () => (await request('/v1/me/workspace')).workspace,
    async restart() {
      await service.stop();
      service = await start();
    },
    goalDirectory: (id) => join(service.storage.databasePath, '..', '..', 'goals', id),
  };
}

const antigravityMock = fileURLToPath(
  new URL('../../packages/harness-driver-antigravity/tests/fixtures/mock-acp.mjs', import.meta.url),
);

test('Antigravity recovers on the next user turn after exhausting model recovery', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-agy-recovery-'));
  const log = join(root, 'prompts');
  await writeFile(log + '.state', 'up');
  const kind = 'antigravity';
  const client = await startClient(
    t,
    root,
    [
      {
        profileId: kind,
        kind,
        cwd: root,
        command: process.execPath,
        commandArgs: [antigravityMock, 'acp', '--recovery-log', log],
      },
    ],
    undefined,
    { main: { toolNames: [] } },
  );
  const { conversationId } = await client.main(kind);
  async function turn(text, status) {
    const sent = await client.send(conversationId, 'recovery:' + text, 'turn-' + text);
    const result = await t.waitFor(
      async () => {
        const chat = await client.get(conversationId);
        assert.equal(chat.turnMessageId, sent.turnMessageId);
        assert.ok(['succeeded', 'failed'].includes(chat.status));
        return chat;
      },
      { timeout: 12000 },
    );
    assert.equal(result.status, status, text + ' ' + result.failureReason);
    return result.nativeSessionId;
  }
  const id = await turn('One', 'succeeded');
  assert.ok(id);
  assert.equal(await turn('Hello', 'failed'), id);
  await writeFile(log + '.state', 'down');
  assert.equal(await turn('Unavailable', 'failed'), id);
  await writeFile(log + '.state', 'up');
  assert.equal(await turn('Two', 'succeeded'), id);
  assert.equal(await turn('Three', 'succeeded'), id);
  const prompts = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    prompts.map((p) => p.text),
    ['One', 'Hello', 'Hello', 'Two', 'Three'],
  );
  assert.ok(prompts.every((p) => p.sid === id));
  assert.deepEqual((await readFile(log + '.resumes', 'utf8')).trim().split('\n'), [id, id, id]);
  assert.notEqual(prompts[1].pid, prompts[2].pid);
  assert.notEqual(prompts[2].pid, prompts[3].pid);
});

for (const scope of ['main', 'goal', 'custom']) {
  test(`Runtime scopes Antigravity subagent hooks to managed directories (${scope})`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-agy-conversation-'));
    const kind = 'antigravity';
    const log = join(root, 'activity.json');
    const client = await startClient(
      t,
      root,
      [
        {
          profileId: kind,
          kind,
          cwd: root,
          command: process.execPath,
          commandArgs: [antigravityMock, 'acp', '--activity-log', log],
        },
      ],
      undefined,
      {
        main: { toolNames: [], ...(scope === 'custom' && { cwd: root }) },
        goal: { toolNames: [] },
      },
    );
    const goal =
      scope === 'goal'
        ? await client.followGoal({ title: 'Hook fixture', description: 'Read a file', rules: [] })
        : undefined;
    const chat = goal ? await client.goalConversation(goal.goalId, kind) : await client.main(kind);
    await client.send(chat.conversationId, 'Read a file', 'test-activity');
    await t.waitFor(
      async () => assert.equal((await client.get(chat.conversationId)).status, 'succeeded'),
      { timeout: 12000 },
    );
    const expected = goal
      ? client.goalDirectory(goal.goalId)
      : scope === 'main'
        ? join(await client.workspace(), 'main')
        : root;
    assert.deepEqual(JSON.parse(await readFile(log, 'utf8')), {
      cwd: expected,
      observer: scope !== 'custom',
    });
  });
}

for (const [kind, name] of [['dsh', 'deepseek-harness-acp']]) {
  test(`the chat client runs ${kind} on its connected Runtime Service`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-acp-chat-'));
    const profileId = 'host-' + kind;
    const wire = join(root, 'prompts.jsonl');
    const profile = {
      profileId,
      kind,
      cwd: root,
      command: process.execPath,
      commandArgs: [peer, name, wire],
    };
    const client = await startClient(t, root, [profile]);
    const [entry] = await client.profiles(kind);
    assert.equal(entry.availability, 'ready', entry.unavailableReason);
    const models = await client.models(profileId);
    assert.deepEqual(
      models.map(({ id, name, isDefault }) => ({ id, name, isDefault })),
      [
        { id: 'fixture-default', name: 'Fixture Default', isDefault: true },
        { id: 'fixture-alternate', name: 'Fixture Alternate', isDefault: false },
      ],
    );
    const { conversationId, nativeSessionId, model } = await client.main(profileId);
    assert.equal(nativeSessionId, '');
    assert.equal(model?.id, 'fixture-default');
    const selected = await client.selectRuntime(conversationId, {
      profileId,
      model: { id: 'fixture-alternate' },
    });
    assert.equal(selected.profileId, profileId);
    assert.equal(selected.nativeSessionId, '');
    assert.equal(selected.model?.id, 'fixture-alternate');
    await client.send(conversationId, 'Read the fixture', 'acp-task');
    const receipt = await t.waitFor(
      async () => {
        const snapshot = await client.get(conversationId);
        const approval = snapshot.events.find(({ event }) => event.type === 'approval_required');
        assert.ok(approval, snapshot.status);
        assert.ok(snapshot.events.some(({ event }) => event.type === 'text'));
        return approval;
      },
      { timeout: 12000, interval: 60 },
    );
    await assert.rejects(
      client.selectRuntime(conversationId, { profileId, model: { id: 'fixture-default' } }),
      { status: 409, value: { error: 'model_switch_busy' } },
    );
    assert.equal((await client.get(conversationId)).model?.id, 'fixture-alternate');
    await client.respondApproval(conversationId, receipt.event.approvalRef, 'allow');
    await t.waitFor(
      async () => {
        const snapshot = await client.get(conversationId);
        assert.equal(snapshot.profileId, profileId);
        assert.ok(snapshot.nativeSessionId);
        assert.deepEqual(
          snapshot.messages
            .filter((message) => message.role === 'assistant')
            .map((message) => message.text),
          ['Fixture alternate response one'],
        );
        assert.equal((await client.run(conversationId, receipt.runId)).status, 'succeeded');
      },
      { timeout: 12000, interval: 60 },
    );
    const [instructions] = JSON.parse((await readFile(wire, 'utf8')).trim().split('\n')[0]);
    assert.match(
      instructions.text,
      /send all substantive user-facing content through request_output/,
    );
    assert.doesNotMatch(instructions.text, /put the complete answer in your final response/i);
    await client.send(conversationId, 'HH_TEST_MISSED_REPLY', 'acp-recovery');
    await t.waitFor(
      async () => {
        const snapshot = await client.get(conversationId);
        assert.deepEqual(
          snapshot.messages
            .filter((message) => message.role === 'assistant')
            .map((message) => message.text),
          ['Fixture alternate response one', 'Recovered reply'],
        );
      },
      { timeout: 12000, interval: 60 },
    );
    const turns = (await readFile(wire, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert.ok(turns.length >= 2);
    for (const blocks of turns.slice(1))
      assert.ok(!blocks.some((block) => block.text?.startsWith('Runtime instructions:\n')));
  });

  async function replyScenario(t, sessions) {
    const root = await mkdtemp(join(tmpdir(), 'hh-dsh-reply-'));
    const wire = join(root, 'prompts.jsonl');
    const client = await startClient(
      t,
      root,
      [
        {
          profileId: kind,
          kind,
          cwd: root,
          command: process.execPath,
          commandArgs: [peer, name, wire],
        },
      ],
      undefined,
      sessions,
    );
    const prompts = async () =>
      (await readFile(wire, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
    return { client, prompts };
  }

  test('DSH Main without request_output delivers exactly one direct reply', async (t) => {
    const { client, prompts } = await replyScenario(t, { main: { toolNames: [] } });
    const { conversationId } = await client.main(kind);
    await client.send(conversationId, 'HH_TEST_INTERNAL_RESULT', 'direct-main');
    await t.waitFor(
      async () => assert.equal((await client.get(conversationId)).status, 'succeeded'),
      { timeout: 12000 },
    );
    const [mainPrompt] = await prompts();
    assert.doesNotMatch(mainPrompt[0].text, /request_output/);
    assert.match(mainPrompt[0].text, /put the complete answer in your final response/i);
    const main = await client.get(conversationId);
    assert.deepEqual(
      main.messages.filter((m) => m.role === 'assistant').map((m) => m.text),
      ['Fixture final result'],
    );

    assert.equal((await prompts()).length, 1);
  });

  test('a scheduled DSH Goal keeps its completed native final text internal', async (t) => {
    const { client, prompts } = await replyScenario(t, {
      goal: { toolNames: ['schedules_create'] },
    });
    const goal = await client.followGoal({
      title: 'Scheduled fixture',
      description: 'Run a background check',
      rules: [],
    });
    const goalChat = await client.goalConversation(goal.goalId, kind);
    await client.send(goalChat.conversationId, 'HH_TEST_PLAN_BACKGROUND', 'plan-goal');
    await t.waitFor(
      async () => {
        const snapshot = await client.get(goalChat.conversationId);
        const captured = await prompts();
        const background = captured.find(
          (blocks) =>
            blocks.at(-1)?.text.includes('HH_TEST_INTERNAL_RESULT') &&
            blocks[0].text.includes('final text is internal'),
        );
        assert.ok(background, 'Expected the scheduled Goal to reach the ACP peer');
        assert.doesNotMatch(background[0].text, /request_output/);
        assert.equal(snapshot.status, 'succeeded');
        const run = await client.run(goalChat.conversationId, snapshot.runId);
        assert.equal(run.trigger.kind, 'platform');
        assert.equal(run.status, 'succeeded');
        assert.ok(
          run.messages.some(
            (m) =>
              m.role === 'assistant' &&
              m.content.some((c) => c.type === 'text' && c.text === 'Fixture final result'),
          ),
        );
        assert.deepEqual(
          snapshot.messages.filter((m) => m.role === 'assistant'),
          [],
        );
      },
      { timeout: 18000 },
    );
  });

  for (const outputEnabled of [true, false]) {
    test(`${kind} Goal with ${outputEnabled ? 'authorized' : 'unavailable'} reply delivery`, async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'hh-acp-goal-'));
      const wire = join(root, 'prompts.jsonl');
      const client = await startClient(
        t,
        root,
        [
          {
            profileId: kind,
            kind,
            cwd: root,
            command: process.execPath,
            commandArgs: [peer, name, wire],
          },
        ],
        undefined,
        { goal: { toolNames: outputEnabled ? ['goals_edit', 'request_output'] : ['goals_edit'] } },
      );
      const goal = await client.followGoal({
        title: 'ACP fixture',
        description: 'Local Goal tool test',
        rules: [],
      });
      const { conversationId } = await client.goalConversation(goal.goalId, kind);
      const edit = {
        goalId: goal.goalId,
        expectedRevision: goal.revision,
        patch: { title: 'Edited through ACP' },
      };
      await client.send(conversationId, 'HH_TEST_EDIT ' + JSON.stringify(edit), 'goal-edit');
      await t.waitFor(
        async () => {
          assert.equal((await client.goal(goal.goalId)).title, edit.patch.title);
          const snapshot = await client.get(conversationId);
          assert.equal(snapshot.status, 'succeeded');
          assert.deepEqual(
            snapshot.messages.filter((m) => m.role === 'assistant').map((m) => m.text),
            outputEnabled ? ['Goal update delivered'] : [],
          );
        },
        { timeout: 12000 },
      );
      const [instructions] = JSON.parse((await readFile(wire, 'utf8')).trim().split('\n')[0]);
      if (outputEnabled) {
        assert.match(
          instructions.text,
          /send all substantive user-facing content through request_output/,
        );
        assert.doesNotMatch(instructions.text, /put the complete answer in your final response/i);
      } else {
        assert.match(instructions.text, /final text is internal/i);
        assert.doesNotMatch(instructions.text, /request_output/);
        assert.match(instructions.text, /A goals_notify receipt proves internal acceptance only/);
      }
    });
  }

  test(
    `installed ${kind} model updates a local HH Goal`,
    { skip: !process.env['HH_LIVE_GOAL_' + kind.toUpperCase()], timeout: 120000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'hh-live-acp-goal-'));
      const command = process.env['HH_LIVE_GOAL_' + kind.toUpperCase()];
      const client = await startClient(
        t,
        root,
        [{ profileId: kind, kind, command, cwd: root }],
        undefined,
        { goal: { toolNames: ['goals_edit'] } },
      );
      const goal = await client.followGoal({
        title: 'Local acceptance test',
        description: 'Temporary test Goal',
        rules: [],
      });
      const { conversationId } = await client.goalConversation(goal.goalId, kind);
      const title = 'Verified ' + kind + ' Goal update';
      await client.send(
        conversationId,
        'Use the mounted goals_edit tool to set this test Goal title to "' +
          title +
          '". Goal ID ' +
          goal.goalId +
          ', expectedRevision ' +
          goal.revision +
          '. Only this tool is needed. Then confirm.',
        'native-goal-edit',
      );
      const deadline = AbortSignal.timeout(90000);
      const answered = new Set();
      while ((await client.goal(goal.goalId)).title !== title) {
        deadline.throwIfAborted();
        const snapshot = await client.get(conversationId);
        if (snapshot.status === 'awaiting_approval') {
          const approval = snapshot.events.findLast(
            ({ event }) => event.type === 'approval_required',
          )?.event;
          if (approval && !answered.has(approval.approvalRef)) {
            const details = approval.request.details;
            assert.match(
              details.title,
              /goals_edit/i,
              'Unexpected native approval: ' + details.title,
            );
            answered.add(approval.approvalRef);
            await client.respondApproval(conversationId, approval.approvalRef, 'allow');
          }
        }
        if (snapshot.status === 'failed')
          assert.fail(
            'Native Goal turn: ' +
              snapshot.status +
              ' ' +
              JSON.stringify(
                snapshot.events
                  .slice(-1)
                  .map(({ event }) => ({ type: event.type, reason: event.failureReason })),
              ),
          );
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      const updated = await client.goal(goal.goalId);
      assert.ok(updated.revision > goal.revision);
      const finished = await t.waitFor(
        async () => {
          const snapshot = await client.get(conversationId);
          assert.equal(snapshot.status, 'succeeded');
          return snapshot;
        },
        { timeout: 20000 },
      );
      await client.restart();
      // Reattach the Adapter to exactly the persisted native ID. Use a narrowly scoped
      // tools host for the resumed turn; the Gateway owns validation and the Goal write.
      const sdk = createHarness(kind, { cwd: client.goalDirectory(goal.goalId), command });
      t.after(() => sdk.dispose());
      const rule = 'Verified after native resume';
      sdk.mount({
        id: 'hh-goal-test',
        version: '1',
        tools: [
          {
            name: 'goals_edit',
            description: 'Append one rule to this test Goal.',
            inputSchema: {
              type: 'object',
              properties: { rule: { type: 'string', enum: [rule] } },
              required: ['rule'],
              additionalProperties: false,
            },
            execute: async ({ rule }) => {
              const written = await client.addGoalRule(goal.goalId, rule, updated.revision);
              return { revision: written.revision };
            },
          },
        ],
      });
      const resumed = await sdk.continueConversation(finished.nativeSessionId);
      assert.equal(resumed.nativeId, finished.nativeSessionId);
      const run = sdk.startRun(
        resumed.id,
        'Use goals_edit now to append the rule "' +
          rule +
          '". Use the currently mounted schema. Do not use other tools.',
        { signal: AbortSignal.timeout(45000) },
      );
      for await (const event of run.events()) {
        if (event.type === 'approval.requested') {
          assert.match(event.request.details.title, /goals_edit/i);
          await sdk.respondApproval(run.id, event.request.id, 'allow');
        }
      }
      assert.equal((await run.result).status, 'completed');
      assert.ok((await client.goal(goal.goalId)).rules.includes(rule));
    },
  );

  test(`installing ${kind} refreshes the discovered CLI and preserves explicit commands`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-acp-reinstall-'));
    const pinnedScript = join(root, 'pinned.mjs');
    await copyFile(peer, pinnedScript);
    const profiles = [
      { profileId: 'managed', kind, cwd: root, command: kind },
      {
        profileId: 'pinned',
        kind,
        cwd: root,
        command: process.execPath,
        commandArgs: [pinnedScript, name],
      },
    ];
    let entry = { command: join(root, 'removed-cli'), args: [], version: '1.0' };
    const client = await startClient(t, root, profiles, {
      discover: async (requested) => (requested === kind ? entry : undefined),
      async install() {
        entry = { command: process.execPath, args: [peer, name], version: '2.0' };
        return entry;
      },
    });
    const availability = async () =>
      Object.fromEntries((await client.profiles(kind)).map((p) => [p.profileId, p.availability]));
    assert.deepEqual(await availability(), { managed: 'unavailable', pinned: 'ready' });
    // Only the already-running pinned peer can serve the next query.
    await rm(pinnedScript);
    assert.equal((await client.installHarness(kind)).version, '2.0');
    assert.deepEqual(await availability(), { managed: 'ready', pinned: 'ready' });
    const { conversationId } = await client.main('managed');
    await client.send(conversationId, 'Read the fixture', 'active-during-recheck');
    const approval = await t.waitFor(
      async () => {
        const found = (await client.get(conversationId)).events.find(
          (e) => e.event.type === 'approval_required',
        );
        assert.ok(found);
        return found;
      },
      { timeout: 12000 },
    );
    entry = undefined;
    assert.equal((await client.harnessInstallation(kind))[kind], false);
    assert.deepEqual(await availability(), { managed: 'unavailable', pinned: 'ready' });
    await client.respondApproval(conversationId, approval.event.approvalRef, 'allow');
    await t.waitFor(
      async () =>
        assert.equal((await client.run(conversationId, approval.runId)).status, 'succeeded'),
      { timeout: 12000 },
    );
    const script = join(root, 'replacement.mjs');
    await copyFile(peer, script);
    entry = { command: process.execPath, args: [script, name], version: '3.0' };
    assert.equal((await client.harnessInstallation(kind))[kind], true);
    assert.deepEqual(await availability(), { managed: 'ready', pinned: 'ready' });
    // Replace the script in place without changing the version or path.
    await writeFile(
      script,
      (await readFile(peer, 'utf8')).replace('Fixture Alternate', 'Replacement model'),
    );
    assert.equal((await client.harnessInstallation(kind))[kind], true);
    assert.ok((await client.models('managed')).some((model) => model.name === 'Replacement model'));
    assert.deepEqual(await availability(), { managed: 'ready', pinned: 'ready' });
  });
}

test('DSH references freeze visible text from a different project without resuming the source', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-dsh-references-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = root;
  t.after(() => {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
  });
  const profile = {
    kind: 'dsh',
    cwd: root,
    command: process.execPath,
    commandArgs: [peer, 'deepseek-harness-acp'],
  };
  const client = await startClient(t, root, [
    { ...profile, profileId: 'my-dsh' },
    {
      ...profile,
      profileId: 'private-dsh',
      scope: { tenantId: 'test', accountId: 'other', agentId: 'agent' },
    },
  ]);
  const chat = await client.main('my-dsh');
  assert.deepEqual(await client.referenceSources(), []);
  const id = 'history-page-2-session';
  const directory = join(root, 'sessions', '--projects-archive--', id);
  await mkdir(directory, { recursive: true });
  const path = join(directory, 'session.v4.jsonl');
  const reply = 'Historical answer. ' + 'x'.repeat(3200) + ' End of transcript.';
  const rows = [
    { type: 'session', version: 4, id, cwd: '/projects/archive' },
    {
      type: 'user/message',
      seq: 1,
      surfaceOp: 'append',
      data: {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: 'The original question.' }],
      },
    },
    {
      type: 'assistant/message',
      seq: 2,
      surfaceOp: 'append',
      data: { message: { role: 'assistant', content: [{ type: 'text', text: reply }] } },
    },
  ];
  await writeFile(path, rows.map((row) => JSON.stringify(row)).join('\n') + '\n');
  const [source] = await client.referenceSources();
  assert.deepEqual(
    (await client.referenceSources()).map((item) => item.id),
    ['dsh:my-dsh'],
  );
  assert.equal(source.profileId, 'my-dsh');
  const first = await client.referenceSessions({ sourceId: source.id });
  assert.deepEqual(first.items[0].project, { id: '/projects/current', name: 'current' });
  assert.equal(first.nextCursor, 'page-2');
  const second = await client.referenceSessions({ sourceId: source.id, cursor: first.nextCursor });
  assert.equal(second.items[0].project.name, 'archive');
  const filtered = await client.referenceSessions({ sourceId: source.id, query: 'archive' });
  assert.deepEqual(filtered, second);
  assert.equal(second.items[0].id, id);
  const ref = await client.prepareReference({ sourceId: source.id, id });
  const frozen = '用户：\nThe original question.\n\n助手：\n' + reply;
  await rm(path);
  assert.equal((await client.previewReference(ref.id)).content, frozen);
  assert.ok(ref.contextText.includes('The original question.'));
  assert.ok(ref.contextText.includes('Historical answer.'));
  assert.ok(!ref.contextText.includes('End of transcript.'));
  await assert.rejects(client.prepareReference({ sourceId: source.id, id }), { status: 404 });
  assert.equal((await client.get(chat.conversationId)).nativeSessionId, chat.nativeSessionId);
  await assert.rejects(client.prepareReference({ sourceId: source.id, id: 'missing' }), {
    status: 404,
  });
  await assert.rejects(client.referenceSessions({ sourceId: 'dsh:private-dsh' }), { status: 404 });
});

test('switching models after an idle ACP disconnect creates a new session on the next turn', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-acp-disconnect-'));
  const profileId = 'host-dsh';
  const peers = new Map();
  const children = channel('child_process');
  const observe = ({ process: child }) => {
    child.once('spawn', () => {
      if (child.spawnargs.includes(peer)) peers.set(child.pid, child);
    });
  };
  children.subscribe(observe);
  t.after(() => children.unsubscribe(observe));
  const client = await startClient(t, root, [
    {
      profileId,
      kind: 'dsh',
      cwd: root,
      command: process.execPath,
      commandArgs: [peer, 'deepseek-harness-acp'],
    },
  ]);
  const { conversationId } = await client.main(profileId);
  async function turn(index) {
    await client.send(conversationId, 'inspect-selection', 'turn-' + index);
    return t.waitFor(
      async () => {
        const snap = await client.get(conversationId);
        const replies = snap.messages.filter((message) => message.role === 'assistant');
        assert.equal(replies.length, index);
        return JSON.parse(replies.at(-1).text);
      },
      { timeout: 12000, interval: 60 },
    );
  }
  const first = await turn(1);
  assert.equal(first.model, 'fixture-default');
  const child = peers.get(Number(first.sessionId.split('-')[1]));
  assert.ok(child);
  const closed = once(child, 'close');
  child.kill();
  await closed;

  const model = { id: 'fixture-alternate' };
  const selected = await client.selectRuntime(conversationId, { profileId, model });
  assert.equal(selected.model?.id, model.id);
  assert.equal(selected.nativeSessionId, first.sessionId);
  const next = await turn(2);
  assert.notEqual(next.sessionId, first.sessionId);
  assert.equal(next.model, model.id);
});

test('DSH switches model and reasoning effort in-session, discovers paginated history, and gates attachments', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-acp-features-'));
  const profileId = 'host-dsh';
  const prevRejectEffort = process.env.ACP_FIXTURE_REJECT_EFFORT;
  process.env.ACP_FIXTURE_REJECT_EFFORT = 'off';
  t.after(() => {
    if (prevRejectEffort === undefined) delete process.env.ACP_FIXTURE_REJECT_EFFORT;
    else process.env.ACP_FIXTURE_REJECT_EFFORT = prevRejectEffort;
  });
  const client = await startClient(t, root, [
    {
      profileId,
      kind: 'dsh',
      cwd: root,
      command: process.execPath,
      commandArgs: [peer, 'deepseek-harness-acp'],
    },
  ]);

  // Item 6: In-session model + reasoningEffort switch preserving the same native session ID.
  const { conversationId } = await client.main(profileId);
  await client.send(conversationId, 'inspect-selection', 'turn-1');
  let nativeId = '';
  await t.waitFor(
    async () => {
      const snap = await client.get(conversationId);
      // request_output can deliver the reply before the ACP turn releases the session.
      assert.equal(snap.status, 'succeeded');
      const reply = snap.messages.filter((m) => m.role === 'assistant').at(-1);
      assert.ok(reply);
      const parsed = JSON.parse(reply.text);
      nativeId = parsed.sessionId;
      assert.equal(parsed.model, 'fixture-default');
      assert.equal(parsed.reasoningEffort, 'high');
      assert.equal(snap.status, 'succeeded');
    },
    { timeout: 12000, interval: 60 },
  );

  await client.selectRuntime(conversationId, {
    profileId,
    model: { id: 'fixture-alternate', reasoningEffort: 'low' },
  });
  await client.send(conversationId, 'inspect-selection', 'turn-2');
  await t.waitFor(
    async () => {
      const snap = await client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      const parsed = JSON.parse(replies[1].text);
      assert.equal(parsed.sessionId, nativeId);
      assert.equal(parsed.model, 'fixture-alternate');
      assert.equal(parsed.reasoningEffort, 'low');
      assert.equal(snap.status, 'succeeded');
    },
    { timeout: 12000, interval: 60 },
  );

  // When the CLI rejects a config switch, HH must reject it and preserve the previously confirmed selection.
  await assert.rejects(() =>
    client.selectRuntime(conversationId, {
      profileId,
      model: { id: 'fixture-default', reasoningEffort: 'off' },
    }),
  );
  const afterRejected = await client.get(conversationId);
  assert.equal(afterRejected.model?.id, 'fixture-alternate');
  assert.equal(afterRejected.model?.reasoningEffort, 'low');
  assert.equal(afterRejected.nativeSessionId, nativeId);

  // Item 7: Paginated DSH history summaries and resuming a page-2 session without transcript read.
  const page1 = await client.historySessions(profileId);
  assert.equal(page1.supportsTranscript, false);
  assert.equal(page1.items[0].nativeSessionId, 'history-page-1-session');
  assert.equal(page1.nextCursor, 'page-2');

  const page2 = await client.historySessions(profileId, { cursor: page1.nextCursor });
  assert.equal(page2.items[0].nativeSessionId, 'history-page-2-session');
  const resumed = await client.resumeHistorySession(profileId, page2.items[0]);
  assert.equal(resumed.historySummaryOnly, true);
  assert.equal(resumed.nativeSessionId, 'history-page-2-session');
  await client.send(resumed.conversationId, 'inspect-selection', 'resumed-turn');
  await t.waitFor(
    async () => {
      const snap = await client.get(resumed.conversationId);
      const reply = snap.messages.filter((m) => m.role === 'assistant').at(-1);
      assert.ok(reply);
      assert.equal(JSON.parse(reply.text).sessionId, 'history-page-2-session');
    },
    { timeout: 12000, interval: 60 },
  );

  // Without inline image support DSH can use read_image on the saved attachment.
  const workspace = await client.workspace();
  const attachmentDir = join(workspace, '.hh-attachments', 'a1');
  await mkdir(attachmentDir, { recursive: true });
  const docFile = join(attachmentDir, 'notes.md');
  const pngName = '截图 #1.png';
  const pngFile = join(attachmentDir, pngName);
  await writeFile(docFile, '# notes\n');
  await writeFile(pngFile, Buffer.from('89504e470d0a1a0a', 'hex'));

  await client.send(
    conversationId,
    [
      'Check both attachments',
      attachmentMarkdown({ path: docFile, name: 'notes.md', kind: 'file' }),
      attachmentMarkdown({ path: pngFile, name: pngName, kind: 'image' }),
    ].join('\n\n'),
    'turn-resource-link',
  );
  await t.waitFor(
    async () => {
      const snap = await client.get(conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 3);
      const blocks = JSON.parse(replies[2].text);
      assert.deepEqual(blocks, [
        {
          type: 'resource_link',
          name: 'notes.md',
          uri: pathToFileURL(await realpath(docFile)).href,
          mimeType: 'text/markdown',
        },
        {
          type: 'resource_link',
          name: pngName,
          uri: pathToFileURL(await realpath(pngFile)).href,
          mimeType: 'image/png',
        },
      ]);
    },
    { timeout: 12000, interval: 60 },
  );

  await truncate(pngFile, 20 * 1024 * 1024 + 1);
  for (const [reason, file] of [
    ['oversized', pngName],
    ['missing', 'missing.png'],
  ]) {
    const sent = await client.send(
      conversationId,
      'Check image\n\n' +
        attachmentMarkdown({ path: join(attachmentDir, file), name: file, kind: 'image' }),
      'turn-rejected-' + reason,
    );
    await t.waitFor(
      async () => {
        const snap = await client.get(conversationId);
        assert.equal(snap.turnMessageId, sent.turnMessageId);
        assert.equal(snap.status, 'failed');
        assert.equal(
          snap.failureReason,
          reason === 'oversized' ? 'image_input_limit' : 'image_input_unavailable',
        );
      },
      { timeout: 12000, interval: 60 },
    );
  }
});

for (const [supported, caption] of [
  [true, 'Inspect screenshot'],
  [true, ''],
  [false, ''],
]) {
  test(
    'side chat opening image: ' +
      (supported ? 'supported' : 'unsupported') +
      ' ' +
      (caption ? 'with caption' : 'alone'),
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'hh-opening-image-'));
      const wire = join(root, 'opening.jsonl');
      const previous = process.env.ACP_FIXTURE_IMAGE;
      if (supported) process.env.ACP_FIXTURE_IMAGE = '1';
      else delete process.env.ACP_FIXTURE_IMAGE;
      t.after(() => {
        if (previous === undefined) delete process.env.ACP_FIXTURE_IMAGE;
        else process.env.ACP_FIXTURE_IMAGE = previous;
      });
      const profileId = 'host-dsh-image';
      const client = await startClient(t, root, [
        {
          profileId,
          kind: 'dsh',
          cwd: root,
          command: process.execPath,
          commandArgs: [
            peer,
            'deepseek-harness-acp',
            ...(supported ? [wire] : ['--disallowedTools', 'read_image']),
          ],
        },
      ]);
      const { conversationId } = await client.createHistoryDraft(profileId, 'opening-image');
      const dir = join(await client.workspace(), '.hh-attachments', 'sample');
      await mkdir(dir, { recursive: true });
      const path = join(dir, 'demo.png');
      const bytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        'base64',
      );
      await writeFile(path, bytes);
      const input = [caption, attachmentMarkdown({ path, name: 'demo.png', kind: 'image' })]
        .filter(Boolean)
        .join('\n\n');
      await client.send(conversationId, input, 'first-image', { response: 'receipt' });
      await t.waitFor(
        async () => {
          const snap = await client.get(conversationId);
          if (!supported) {
            assert.equal(snap.failureReason, 'image_input_unsupported');
            return;
          }
          const reply = snap.messages.find((m) => m.role === 'assistant');
          const [image] = JSON.parse(reply.text);
          assert.equal(image.type, 'image');
          assert.equal(image.mimeType, 'image/png');
          assert.equal(image.bytes, bytes.toString('base64').length);
        },
        { timeout: 12000, interval: 60 },
      );
      if (supported) {
        const prompts = (await readFile(wire, 'utf8'))
          .trim()
          .split('\n')
          .flatMap((line) => JSON.parse(line));
        const images = prompts.filter((block) => block.type === 'image');
        assert.deepEqual(
          images.map((block) => block.data),
          [bytes.toString('base64')],
        );
      }
      const { title } = await client.get(conversationId);
      if (!caption) assert.equal(title, 'demo.png');
      else assert.doesNotMatch(title, /\.hh-attachments/);
    },
  );
}
test('DSH rejects image attachments when read_image is disabled and inline imageInput is unavailable', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-dsh-no-read-image-'));
  const profileId = 'host-dsh-restricted';
  const client = await startClient(t, root, [
    {
      profileId,
      kind: 'dsh',
      cwd: root,
      command: process.execPath,
      commandArgs: [peer, 'deepseek-harness-acp', '--disallowedTools', 'read_image'],
    },
  ]);

  const { conversationId } = await client.main(profileId);
  const workspace = await client.workspace();
  const attachmentDir = join(workspace, '.hh-attachments', 'img-restricted');
  await mkdir(attachmentDir, { recursive: true });
  const pngFile = join(attachmentDir, 'shot.png');
  await writeFile(pngFile, Buffer.from('89504e470d0a1a0a', 'hex'));

  await client.send(
    conversationId,
    'Inspect restricted screenshot\n\n' +
      attachmentMarkdown({ path: pngFile, name: 'shot.png', kind: 'image' }),
    'turn-restricted-image',
  );
  await t.waitFor(
    async () => {
      const snap = await client.get(conversationId);
      assert.equal(snap.status, 'failed');
      assert.equal(snap.failureReason, 'image_input_unsupported');
    },
    { timeout: 12000, interval: 60 },
  );
});

test('ACP forwards image blocks when peer advertises image support and fails cleanly when storage is unreadable', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-acp-image-'));
  const prevImage = process.env.ACP_FIXTURE_IMAGE;
  process.env.ACP_FIXTURE_IMAGE = '1';
  t.after(() => {
    if (prevImage === undefined) delete process.env.ACP_FIXTURE_IMAGE;
    else process.env.ACP_FIXTURE_IMAGE = prevImage;
  });
  const wire = join(root, 'image-prompts.jsonl');
  const profileId = 'host-dsh-image';
  const client = await startClient(t, root, [
    {
      profileId,
      kind: 'dsh',
      cwd: root,
      command: process.execPath,
      commandArgs: [peer, 'deepseek-harness-acp', wire],
    },
  ]);

  const { conversationId } = await client.main(profileId);
  const workspace = await client.workspace();
  const attachmentDir = join(workspace, '.hh-attachments', 'img1');
  await mkdir(attachmentDir, { recursive: true });
  const pngFile = join(attachmentDir, 'shot.png');
  const pngBytes = Buffer.from('89504e470d0a1a0a', 'hex');
  await writeFile(pngFile, pngBytes);

  await client.send(
    conversationId,
    'Inspect screenshot\n\n' +
      attachmentMarkdown({ path: pngFile, name: 'shot.png', kind: 'image' }),
    'turn-image-ok',
  );
  await t.waitFor(
    async () => {
      const snap = await client.get(conversationId);
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 1);
      const blocks = JSON.parse(replies[0].text);
      assert.equal(blocks[0].type, 'image');
      assert.equal(blocks[0].mimeType, 'image/png');
      assert.equal(blocks[0].bytes, pngBytes.toString('base64').length);
    },
    { timeout: 12000, interval: 60 },
  );

  const prompts = async () =>
    (await readFile(wire, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  const waitForReply = (count) =>
    t.waitFor(
      async () => {
        const snap = await client.get(conversationId);
        assert.equal(snap.status, 'succeeded');
        assert.equal(snap.messages.filter((m) => m.role === 'assistant').length, count);
      },
      { timeout: 12000, interval: 60 },
    );
  // A cold start restores a textual reference, including after the file disappears.
  await client.restart();
  await client.send(conversationId, 'inspect-selection', 'plain-after-restart');
  await waitForReply(2);
  const restored = (await prompts()).at(-1);
  assert.ok(restored.some((block) => block.text?.includes('shot.png')));
  assert.ok(restored.every((block) => block.type === 'text'));
  await rm(pngFile);
  await client.restart();
  const newFile = join(attachmentDir, 'new.png');
  await writeFile(newFile, pngBytes);
  await client.send(
    conversationId,
    'HH_TEST_MISSED_REPLY\n' +
      attachmentMarkdown({ path: newFile, name: 'new.png', kind: 'image' }),
    'new-image',
  );
  await waitForReply(3);
  const [fresh, recovery] = (await prompts()).slice(-2);
  assert.equal(fresh.filter((block) => block.type === 'image').length, 1);
  assert.ok(fresh.some((block) => block.text?.includes('shot.png')));
  assert.ok(
    recovery.some((block) => block.text?.includes('The host started this final recovery turn')),
  );
  assert.ok(recovery.every((block) => block.type === 'text'));
  const sent = (await prompts()).length;

  // Even when the peer advertises image support, an unreadable attachment path fails explicitly.
  const missingPng = join(attachmentDir, 'missing.png');
  await client.send(
    conversationId,
    'Missing screenshot\n\n' +
      attachmentMarkdown({ path: missingPng, name: 'missing.png', kind: 'image' }),
    'turn-image-missing',
  );
  await t.waitFor(
    async () => {
      const snap = await client.get(conversationId);
      assert.equal(snap.status, 'failed');
      assert.equal(snap.failureReason, 'image_input_unavailable');
    },
    { timeout: 12000, interval: 60 },
  );
  assert.equal((await prompts()).length, sent);
});

test('DSH setup status distinguishes installed CLI vs configured provider', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-acp-setup-'));
  const dshHome = join(root, 'dsh-home');
  const prevDshHome = process.env.DSH_HOME;
  const prevDeepSeekKey = process.env.DEEPSEEK_API_KEY;
  process.env.DSH_HOME = dshHome;
  delete process.env.DEEPSEEK_API_KEY;
  t.after(() => {
    if (prevDshHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDshHome;
    if (prevDeepSeekKey === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = prevDeepSeekKey;
  });

  const client = await startClient(t, root, [{ profileId: 'dsh', kind: 'dsh', cwd: root }], {
    discover: async (requested) =>
      requested === 'dsh'
        ? { command: process.execPath, args: [peer, 'deepseek-harness-acp'], version: '0.2.2' }
        : undefined,
    install: async () => {
      throw new Error('unexpected_install');
    },
  });

  // DSH clean environment: installed=true, providerConfigured=false, modelReady=false.
  const dshClean = await client.harnessSetupStatus('dsh');
  assert.equal(dshClean.installed, true);
  assert.equal(dshClean.providerConfigured, false);
  assert.equal(dshClean.modelReady, false);
  assert.equal(dshClean.configHome, dshHome);

  // After configuring credentials in DSH_HOME/storages, providerConfigured and modelReady turn true.
  await mkdir(join(dshHome, 'storages'), { recursive: true });
  await writeFile(join(dshHome, 'storages', 'credentials.json'), JSON.stringify({ apiKey: 'ok' }));
  const dshReady = await client.harnessSetupStatus('dsh');
  assert.equal(dshReady.installed, true);
  assert.equal(dshReady.providerConfigured, true);
  assert.equal(dshReady.modelReady, true);
});

test('OpenCode ACP configuration resolves scoped homes and rechecks only the managed CLI', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-opencode-profile-'));
  const scope = { tenantId: 'test', accountId: 'owner', agentId: 'default' };
  const native = { kind: 'opencode', transport: 'acp', directory: root, scope };
  const installed = { command: process.execPath, args: [peer, 'OpenCode'], version: '2.4.6' };
  let entry = installed;
  const client = await startClient(
    t,
    root,
    [
      { ...native, profileId: 'managed-acp', home: './managed' },
      {
        ...native,
        profileId: 'pinned-acp',
        home: './pinned',
        command: process.execPath,
        commandArgs: installed.args,
      },
      {
        ...native,
        profileId: 'other-account',
        home: './other',
        scope: { ...scope, accountId: 'other' },
      },
    ],
    { discover: async (kind) => (kind === 'opencode' ? entry : undefined) },
  );
  const availability = async () =>
    Object.fromEntries(
      (await client.profiles('opencode')).map((p) => [p.profileId, p.availability]),
    );
  assert.deepEqual(await availability(), { 'managed-acp': 'ready', 'pinned-acp': 'ready' });
  const sources = await client.referenceSources();
  assert.ok(!sources.some((source) => source.profileId === 'other-account'));
  assert.ok(sources.some((source) => source.profileId === 'pinned-acp'));
  const history = await client.historySessions('pinned-acp');
  assert.equal(history.items[0].nativeSessionId, 'history-page-1-session');
  const draft = await client.createHistoryDraft('pinned-acp', 'opencode-sidechat');
  assert.equal(draft.permission, 'ask');
  entry = undefined;
  assert.equal((await client.harnessInstallation('opencode')).opencode, false);
  assert.deepEqual(await availability(), { 'managed-acp': 'unavailable', 'pinned-acp': 'ready' });
  entry = installed;
  assert.equal((await client.harnessInstallation('opencode')).openCodeAcpVersion, '2.4.6');
  assert.deepEqual(await availability(), { 'managed-acp': 'ready', 'pinned-acp': 'ready' });
});

test('WorkBuddy side chat uses the verified original CLI after a history miss and fails closed on an account change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-workbuddy-switch-'));
  const kind = 'workbuddy';
  const script = fileURLToPath(
    new URL(
      '../../packages/harness-driver-workbuddy/tests/fixtures/codebuddy.mjs',
      import.meta.url,
    ),
  );
  const entry = (scenario) => ({
    command: process.execPath,
    args: [script, root, scenario],
    version: '2.191.0',
  });
  const original = entry('normal');
  let selected = original;
  let fallback = original;
  let lookups = 0;
  const installations = {
    discover: async (name) => (name === kind ? selected : undefined),
    install: async () => (selected = entry('no-history')),
    findWorkBuddySource: async () => {
      lookups++;
      return fallback;
    },
  };
  const client = await startClient(t, root, [{ profileId: kind, kind, cwd: root }], installations, {
    main: { toolNames: [] },
  });
  const { conversationId } = await client.createHistoryDraft(kind, 'workbuddy-upgrade');
  async function turn(label, status) {
    await client.send(conversationId, label, label);
    return t.waitFor(
      async () => {
        const chat = await client.get(conversationId);
        assert.equal(chat.status, status);
        assert.equal(chat.messages.filter((m) => m.role === 'user').at(-1).text, label);
        return chat;
      },
      { timeout: 12000 },
    );
  }
  const first = await turn('original', 'succeeded');
  assert.ok(first.nativeSessionId);
  await client.installHarness(kind);
  assert.equal((await turn('upgrade', 'succeeded')).nativeSessionId, first.nativeSessionId);
  await client.restart();
  assert.equal((await turn('restart', 'succeeded')).nativeSessionId, first.nativeSessionId);
  assert.equal(lookups, 2);
  fallback = undefined;
  await client.restart();
  const unavailable = await turn('missing', 'failed');
  assert.equal(unavailable.failureReason, 'runtime_session_validation_unavailable');
  assert.equal(unavailable.nativeSessionId, first.nativeSessionId);
  assert.equal(unavailable.messages.filter((m) => m.role === 'assistant').length, 3);
  selected = entry('other-account');
  fallback = original;
  await client.restart();
  assert.equal(
    (await turn('wrong-account', 'failed')).failureReason,
    'runtime_session_validation_unavailable',
  );
  assert.equal(lookups, 3);
  selected = original;
  await client.restart();
  assert.equal((await turn('restored', 'succeeded')).nativeSessionId, first.nativeSessionId);
  const methods = (await readFile(join(root, 'methods'), 'utf8')).split('\n');
  assert.equal(methods.filter((m) => m === 'session/prompt').length, 4);
});

test('WorkBuddy reports a model revoked after selection without dispatching or switching to a paid variant', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-workbuddy-flash-'));
  const kind = 'workbuddy';
  const script = fileURLToPath(
    new URL(
      '../../packages/harness-driver-workbuddy/tests/fixtures/codebuddy.mjs',
      import.meta.url,
    ),
  );
  const client = await startClient(
    t,
    root,
    [{ profileId: kind, kind, cwd: root }],
    {
      discover: async (name) =>
        name === kind
          ? { command: process.execPath, args: [script, root, 'flash'], version: '2.185.0' }
          : undefined,
    },
    { main: { toolNames: [] } },
  );
  const main = await client.main(kind);
  assert.equal(main.model.id, 'fast');
  const model = { id: 'hy4.1-flash' };
  await client.selectRuntime(main.conversationId, { profileId: kind, model });
  await writeFile(join(root, 'revoke-flash'), '');
  await client.send(main.conversationId, 'hello', 'flash-disabled');
  const failed = await t.waitFor(
    async () => {
      const chat = await client.get(main.conversationId);
      assert.equal(chat.status, 'failed');
      return chat;
    },
    { timeout: 12000 },
  );
  assert.equal(failed.failureReason, 'model_request_rejected');
  assert.equal(failed.model.id, model.id);
  assert.ok(!(await readFile(join(root, 'methods'), 'utf8')).includes('session/prompt'));
});

test('WorkBuddy rebuilds Main and Goal from hi harness history and resumes only the native side chat after restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-workbuddy-chat-'));
  const kind = 'workbuddy';
  const script = fileURLToPath(
    new URL(
      '../../packages/harness-driver-workbuddy/tests/fixtures/codebuddy.mjs',
      import.meta.url,
    ),
  );
  let scenario = 'login-wait';
  const installations = {
    discover: async (name) =>
      name === kind
        ? { command: process.execPath, args: [script, root, scenario], version: '2.185.0' }
        : undefined,
  };
  const client = await startClient(t, root, [{ profileId: kind, kind, cwd: root }], installations, {
    main: { toolNames: [] },
    goal: { toolNames: ['goals_publish_progress', 'goals_edit'] },
  });
  assert.equal((await client.harnessInstallation(kind)).workbuddy, true);
  assert.deepEqual(await client.referenceSources(), []);
  assert.equal((await client.profiles(kind))[0].availability, 'unavailable');
  assert.equal((await client.startWorkBuddyLogin()).status, 'started');
  assert.equal((await client.harnessSetupStatus(kind)).actionPending, true);
  assert.equal((await client.cancelWorkBuddyLogin()).status, 'cancelled');
  assert.equal((await client.harnessSetupStatus(kind)).actionPending, false);
  scenario = 'login';
  const login = await client.startWorkBuddyLogin();
  assert.equal(login.authorizationUrl, 'https://www.workbuddy.cn/test-login');
  await t.waitFor(
    async () => assert.equal((await client.harnessSetupStatus(kind)).modelReady, true),
    { timeout: 12000 },
  );
  assert.equal((await client.profiles(kind))[0].availability, 'ready');
  const main = await client.main(kind);
  assert.equal(main.model.id, 'fast');
  assert.equal(main.nativeSessionId, '');
  const model = { id: 'deep', reasoningEffort: 'high' };
  await client.selectRuntime(main.conversationId, { profileId: kind, model });
  const file = join(await client.workspace(), '.hh-attachments', 't1', 'notes.md');
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, '# Example');
  async function runTurn(id, text, key) {
    await client.send(id, text, key);
    return t.waitFor(
      async () => {
        const snapshot = await client.get(id);
        assert.ok(
          ['succeeded', 'failed', 'cancelled', 'unknown_outcome'].includes(snapshot.status),
        );
        return snapshot;
      },
      { timeout: 12000 },
    );
  }
  async function send(id, text, key, expected) {
    const replies = (s) => s.messages.filter((m) => m.role === 'assistant');
    const count = replies(await client.get(id)).length;
    const snapshot = await runTurn(id, text, key);
    assert.equal(snapshot.status, 'succeeded', snapshot.failureReason);
    assert.equal(replies(snapshot).length, count + 1);
    assert.equal(replies(snapshot).at(-1).text, expected);
    assert.ok(snapshot.nativeSessionId);
    return snapshot.nativeSessionId;
  }
  const original = await send(
    main.conversationId,
    'Check file\n\n' + attachmentMarkdown({ path: file, name: 'notes.md', kind: 'file' }),
    'first',
    'deep/high/default notes.md',
  );
  const side = await client.createHistoryDraft(kind, 'workbuddy-side');
  await client.selectRuntime(side.conversationId, {
    profileId: kind,
    model: { id: 'deep', reasoningEffort: 'low' },
  });
  const sideId = await send(side.conversationId, 'hello', 'side', 'deep/low/default');
  assert.notEqual(sideId, original);
  const goal = await client.followGoal({
    title: 'WorkBuddy Goal',
    description: 'Update via MCP',
    rules: [],
  });
  const chat = await client.goalConversation(goal.goalId, kind);
  const planned = await runTurn(chat.conversationId, 'Plan the check', 'plan');
  assert.equal(planned.status, 'succeeded', planned.failureReason);
  assert.ok(planned.nativeSessionId);

  await client.restart();
  const resumed = await client.get(main.conversationId);
  assert.equal(resumed.model.reasoningEffort, 'high');
  const nextMain = await send(main.conversationId, 'follow up', 'second', 'deep/high/default');
  assert.notEqual(nextMain, original);
  assert.equal(
    await send(side.conversationId, 'continue', 'side-follow-up', 'deep/low/default'),
    sideId,
  );
  const edit = {
    goalId: goal.goalId,
    expectedRevision: goal.revision,
    patch: { title: 'WorkBuddy updated' },
  };
  const finished = await runTurn(
    chat.conversationId,
    'HH_TEST_EDIT ' + JSON.stringify(edit),
    'goal',
  );
  const calls = finished.events
    .map(({ event }) => event)
    .filter((e) => e.type === 'tool_completed');
  for (const call of calls) assert.equal(call.failed, false, call.name + ' failed: ' + call.output);
  assert.equal(finished.status, 'succeeded', finished.failureReason);
  assert.ok(finished.nativeSessionId);
  assert.notEqual(finished.nativeSessionId, planned.nativeSessionId);
  const prompts = (await readFile(join(root, 'prompts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  assert.match(prompts.find((p) => p.sessionId === nextMain).input, /Check file/);
  assert.match(
    prompts.find((p) => p.sessionId === finished.nativeSessionId).input,
    /Plan the check/,
  );
  assert.deepEqual(
    calls.map((call) => call.name),
    ['goals_edit', 'goals_publish_progress', 'goals_edit'],
  );
  const completed = await client.goal(goal.goalId);
  assert.equal(completed.title, edit.patch.title);
  assert.equal(completed.state, 'achieved');
  assert.equal(
    (await client.progress(goal.goalId)).items[0].summary,
    'The local fixture completed its check.',
  );
  const methods = (await readFile(join(root, 'methods'), 'utf8')).split('\n');
  assert.equal(methods.filter((m) => m === 'authenticate').length, 2);
  assert.equal(methods.filter((m) => m === 'session/load').length, 1);
});

test(
  'installed WorkBuddy restores native side chat context after restarting the Runtime',
  { skip: !process.env.HH_LIVE_WORKBUDDY_MODEL, timeout: 120000 },
  async (t) => {
    const { createHarnessInstallations } = await import(
      '../../apps/runtime-service/dist/install/harness-tools.js'
    );
    const { randomUUID } = await import('node:crypto');
    const root = await mkdtemp(join(tmpdir(), 'hh-workbuddy-live-'));
    const kind = 'workbuddy';
    const client = await startClient(
      t,
      root,
      [{ profileId: kind, kind, cwd: root }],
      createHarnessInstallations(root, root),
      { main: { toolNames: [] } },
    );
    const { conversationId } = await client.createHistoryDraft(kind, 'workbuddy-live');
    const model = {
      id: process.env.HH_LIVE_WORKBUDDY_MODEL,
      ...(process.env.HH_LIVE_WORKBUDDY_EFFORT && {
        reasoningEffort: process.env.HH_LIVE_WORKBUDDY_EFFORT,
      }),
    };
    await client.selectRuntime(conversationId, { profileId: kind, model });
    const nonce = 'WB' + randomUUID().slice(0, 8);
    const sent = new Set();
    async function turn(text, index) {
      await client.send(conversationId, text, 'native-' + index);
      return t.waitFor(
        async () => {
          const snapshot = await client.get(conversationId);
          if (snapshot.status === 'awaiting_approval') {
            const ref = snapshot.events.filter((e) => e.event.type === 'approval_required').at(-1)
              ?.event.approvalRef;
            if (ref && !sent.has(ref)) {
              sent.add(ref);
              await client.respondApproval(conversationId, ref, 'deny');
            }
          }
          assert.equal(snapshot.status, 'succeeded');
          const replies = snapshot.messages.filter((m) => m.role === 'assistant');
          assert.equal(replies.length, index);
          assert.ok(replies.at(-1).text.includes(nonce));
          assert.equal(snapshot.model.id, model.id);
          if (model.reasoningEffort)
            assert.equal(snapshot.model.reasoningEffort, model.reasoningEffort);
          return snapshot.nativeSessionId;
        },
        { timeout: 50000, interval: 250 },
      );
    }
    const nativeId = await turn(
      'Remember ' + nonce + '. Reply with only this code. Do not use tools.',
      1,
    );
    assert.ok(nativeId);
    await client.restart();
    assert.equal(
      await turn('Reply with just the code in my previous message. Do not use tools.', 2),
      nativeId,
    );
  },
);
