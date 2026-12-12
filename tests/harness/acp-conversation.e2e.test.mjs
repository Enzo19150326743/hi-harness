import assert from 'node:assert/strict';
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
  const id = second.items[0].id;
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
      const reply = snap.messages.filter((m) => m.role === 'assistant').at(-1);
      assert.ok(reply);
      const parsed = JSON.parse(reply.text);
      nativeId = parsed.sessionId;
      assert.equal(parsed.model, 'fixture-default');
      assert.equal(parsed.reasoningEffort, 'high');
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
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      const parsed = JSON.parse(replies[1].text);
      assert.equal(parsed.sessionId, nativeId);
      assert.equal(parsed.model, 'fixture-alternate');
      assert.equal(parsed.reasoningEffort, 'low');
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
        assert.equal(snap.failureReason, 'image_input_unsupported');
      },
      { timeout: 12000, interval: 60 },
    );
  }
});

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
  const profileId = 'host-dsh-image';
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
      assert.equal(snap.failureReason, 'image_input_unsupported');
    },
    { timeout: 12000, interval: 60 },
  );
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
