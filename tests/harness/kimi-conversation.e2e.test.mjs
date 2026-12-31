import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { attachmentMarkdown } from '../../packages/contracts/dist/chat-attachment.js';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';

const mockKimi = fileURLToPath(
  new URL('../../packages/harness-driver-kimi/tests/fixtures/mock-acp.mjs', import.meta.url),
);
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

async function readWireEvents(logFile) {
  const raw = await readFile(logFile, 'utf8');
  return raw
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function startKimiService(t, root, options = {}) {
  const { sessions } = options;
  const runtimeConfigPath = join(root, 'profiles.json');
  const profiles = [
    {
      profileId: 'kimi',
      kind: 'kimi',
      cwd: root,
      command: process.execPath,
      commandArgs: [mockKimi],
    },
  ];
  await writeFile(runtimeConfigPath, JSON.stringify({ profiles, sessions }));
  const token = 'kimi-e2e-test-token-for-local-gateway';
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
  const start = () => startRuntimeService(config);
  let service = await start();
  t.after(async () => {
    await service.stop();
    await rm(root, { recursive: true, force: true });
  });
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(service.url + path, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
        connection: 'close',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const value = await response.json();
    if (response.status !== 200)
      throw Object.assign(new Error(JSON.stringify(value)), { status: response.status, value });
    return value;
  };
  const client = createChatClient({ request });
  return {
    client,
    workspace: async () => (await request('/v1/me/workspace')).workspace,
    async restart() {
      await service.stop();
      service = await start();
    },
  };
}

test('Kimi-only Runtime discovers, selects model, creates main chat, and handles follow-up turns', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-only-e2e-'));
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: join(root, 'wire.jsonl'),
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  const allProfiles = await env.client.profiles(undefined, 'selection');
  assert.deepEqual(
    allProfiles.map((entry) => ({ profileId: entry.profileId, kind: entry.kind })),
    [{ profileId: 'kimi', kind: 'kimi' }],
  );
  const [kimiProfile] = await env.client.profiles('kimi');
  assert.equal(kimiProfile?.availability, 'ready', kimiProfile?.unavailableReason);

  const models = await env.client.models('kimi');
  assert.deepEqual(
    models.map((m) => m.id),
    ['alpha', 'beta'],
  );

  const main = await env.client.main('kimi');
  assert.equal(main.profileId, 'kimi');
  assert.equal(main.permission, 'ask');
  await env.client.selectRuntime(main.conversationId, {
    profileId: 'kimi',
    model: { id: 'alpha', reasoningEffort: 'max' },
  });
  await env.client.send(main.conversationId, 'INSPECT_SUMMARY', 'kimi-only-t1');
  let nativeSessionId = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(main.conversationId);
      assert.equal(snap.status, 'succeeded');
      const reply = snap.messages.find((m) => m.role === 'assistant');
      assert.ok(reply);
      const parsed = JSON.parse(reply.text);
      assert.equal(parsed.model, 'alpha');
      assert.equal(parsed.thinking, 'max');
      assert.ok(snap.nativeSessionId);
      nativeSessionId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.client.selectRuntime(main.conversationId, {
    profileId: 'kimi',
    model: { id: 'beta', reasoningEffort: 'on' },
  });
  await env.client.send(main.conversationId, 'INSPECT_SUMMARY', 'kimi-only-t2');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(main.conversationId);
      assert.equal(snap.status, 'succeeded');
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      const parsed = JSON.parse(replies[1].text);
      assert.equal(parsed.model, 'beta');
      assert.equal(parsed.thinking, 'on');
      assert.equal(snap.nativeSessionId, nativeSessionId);
    },
    { timeout: 12_000, interval: 60 },
  );
});

test('Kimi Runtime forwards attachments, streams events, cancels cleanly, and stays usable', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-attach-stream-e2e-'));
  const logFile = join(root, 'wire.jsonl');
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: logFile,
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  const { conversationId } = await env.client.main('kimi');
  const workspace = await env.workspace();
  const attachmentDir = join(workspace, '.hh-attachments', 'kimi-a1');
  await mkdir(attachmentDir, { recursive: true });
  const notesFile = join(attachmentDir, 'notes.md');
  await writeFile(notesFile, 'Kimi attachment context line\n');
  const pngFile = join(attachmentDir, 'sample.png');
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );
  await writeFile(pngFile, pngBytes);

  await env.client.send(
    conversationId,
    'INSPECT_ATTACHMENTS\n\n' +
      attachmentMarkdown({ path: notesFile, name: 'notes.md', kind: 'file' }) +
      '\n' +
      attachmentMarkdown({ path: pngFile, name: 'sample.png', kind: 'image' }),
    'kimi-attach-1',
  );
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      const reply = snap.messages.find((m) => m.role === 'assistant');
      assert.ok(reply);
      const parsed = JSON.parse(reply.text);
      assert.ok(
        parsed.richBlocks.some(
          (block) =>
            block.type === 'image' &&
            block.mimeType === 'image/png' &&
            block.bytes === pngBytes.toString('base64').length,
        ),
        reply.text,
      );
    },
    { timeout: 12_000, interval: 60 },
  );

  // Confirm attachment metadata reached the ACP peer.
  const firstPrompts = (await readWireEvents(logFile)).filter(
    (event) => event.method === 'session/prompt',
  );
  assert.equal(firstPrompts.length, 1);
  const expectedNotesUri = pathToFileURL(await realpath(notesFile)).href;
  assert.ok(
    firstPrompts[0]?.blocks?.some(
      (block) =>
        block.type === 'resource_link' &&
        block.name === 'notes.md' &&
        block.mimeType === 'text/markdown' &&
        block.uri === expectedNotesUri,
    ),
    JSON.stringify(firstPrompts[0]?.blocks),
  );
  assert.ok(
    firstPrompts[0]?.blocks?.some(
      (block) => block.type === 'image' && block.mimeType === 'image/png',
    ),
    JSON.stringify(firstPrompts[0]?.blocks),
  );

  // Streaming turn emits text events and delivers the complete reply.
  await env.client.send(conversationId, 'STREAM', 'kimi-stream-1');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      assert.equal(replies[1].text, 'one-two-three');
      assert.ok(snap.events.some(({ event }) => event.type === 'text'));
    },
    { timeout: 12_000, interval: 60 },
  );

  // Cancellation stops an active turn and leaves the session usable for the next turn.
  await env.client.send(conversationId, 'HANG', 'kimi-hang-1');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.ok(
        snap.events.some(({ event }) => event.type === 'text' && event.text.includes('started-')),
        snap.status,
      );
    },
    { timeout: 12_000, interval: 60 },
  );
  await env.client.interrupt(conversationId);
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'cancelled');
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.client.send(conversationId, 'INSPECT_SUMMARY', 'kimi-after-cancel-1');
  let beforeRestartNativeId = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      const replies = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 3);
      assert.match(replies[2].text, /"model":"alpha"/);
      beforeRestartNativeId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  // Rebuild attachment references from history without resending raw image blocks.
  await env.restart();
  await env.client.send(conversationId, 'INSPECT_SUMMARY', 'kimi-after-restart-context');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.equal(snap.messages.filter((m) => m.role === 'assistant').length, 4);
      assert.ok(snap.nativeSessionId);
      assert.notEqual(snap.nativeSessionId, beforeRestartNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );
  const restoredPrompt = (await readWireEvents(logFile))
    .filter((event) => event.method === 'session/prompt')
    .at(-1);
  assert.ok(restoredPrompt?.blocks?.some((block) => block.text?.includes('sample.png')));
  assert.ok(restoredPrompt?.blocks?.some((block) => block.text?.includes('notes.md')));
  assert.ok(restoredPrompt?.blocks?.every((block) => block.type === 'text'));
});

test('Kimi main chat and Side Chat isolate native sessions, models, and reasoning levels', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-sidechat-e2e-'));
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: join(root, 'wire.jsonl'),
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);

  const main = await env.client.main('kimi');
  await env.client.selectRuntime(main.conversationId, {
    profileId: 'kimi',
    model: { id: 'alpha', reasoningEffort: 'max' },
  });
  await env.client.send(main.conversationId, 'INSPECT_SUMMARY', 'kimi-main-1');

  const side = await env.client.createHistoryDraft('kimi', 'kimi-sidechat-1');
  assert.equal(side.kind, 'kimi');
  assert.equal(side.permission, 'ask');
  await env.client.selectRuntime(side.conversationId, {
    profileId: 'kimi',
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  await env.client.send(side.conversationId, 'INSPECT_SUMMARY', 'kimi-side-1');

  let mainNativeId = '';
  let sideNativeId = '';
  await t.waitFor(
    async () => {
      const mainSnap = await env.client.get(main.conversationId);
      const sideSnap = await env.client.get(side.conversationId);
      assert.equal(mainSnap.status, 'succeeded');
      assert.equal(sideSnap.status, 'succeeded');
      const mainReply = JSON.parse(mainSnap.messages.find((m) => m.role === 'assistant').text);
      const sideReply = JSON.parse(sideSnap.messages.find((m) => m.role === 'assistant').text);
      assert.equal(mainReply.model, 'alpha');
      assert.equal(mainReply.thinking, 'max');
      assert.equal(sideReply.model, 'beta');
      assert.equal(sideReply.thinking, 'off');
      assert.ok(mainSnap.nativeSessionId);
      assert.ok(sideSnap.nativeSessionId);
      assert.notEqual(mainSnap.nativeSessionId, sideSnap.nativeSessionId);
      mainNativeId = mainSnap.nativeSessionId;
      sideNativeId = sideSnap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  // Switching the Side Chat model and reasoning level must not affect the main conversation.
  await env.client.selectRuntime(side.conversationId, {
    profileId: 'kimi',
    model: { id: 'alpha', reasoningEffort: 'low' },
  });
  await env.client.send(side.conversationId, 'INSPECT_SUMMARY', 'kimi-side-2');
  await env.client.send(main.conversationId, 'INSPECT_SUMMARY', 'kimi-main-2');
  await t.waitFor(
    async () => {
      const mainSnap = await env.client.get(main.conversationId);
      const sideSnap = await env.client.get(side.conversationId);
      const mainReplies = mainSnap.messages.filter((m) => m.role === 'assistant');
      const sideReplies = sideSnap.messages.filter((m) => m.role === 'assistant');
      assert.equal(mainReplies.length, 2);
      assert.equal(sideReplies.length, 2);
      const mainSecond = JSON.parse(mainReplies[1].text);
      const sideSecond = JSON.parse(sideReplies[1].text);
      assert.equal(mainSecond.model, 'alpha');
      assert.equal(mainSecond.thinking, 'max');
      assert.equal(sideSecond.model, 'alpha');
      assert.equal(sideSecond.thinking, 'low');
      assert.equal(mainSnap.nativeSessionId, mainNativeId);
      assert.equal(sideSnap.nativeSessionId, sideNativeId);
    },
    { timeout: 12_000, interval: 60 },
  );
});

for (const outputEnabled of [true, false]) {
  test(`Kimi Goal lifecycle completes via real tools (${outputEnabled ? 'with' : 'without'} request_output)`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'hh-kimi-goal-e2e-'));
    const logFile = join(root, 'wire.jsonl');
    useEnv(t, {
      MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
      MOCK_KIMI_LOG: logFile,
      MOCK_KIMI_AUTH_ERROR_ON: undefined,
    });
    const env = await startKimiService(t, root, {
      sessions: {
        goal: {
          toolNames: outputEnabled
            ? ['goals_edit', 'goals_publish_progress', 'request_output']
            : ['goals_edit', 'goals_publish_progress'],
        },
      },
    });
    const goal = await env.client.followGoal({
      title: 'Kimi lifecycle goal',
      description: 'Verify Goal progress and completion over Kimi ACP',
      rules: [],
    });
    const goalChat = await env.client.goalConversation(goal.goalId, 'kimi');
    assert.equal(goalChat.permission, 'ask');

    const progressInput = {
      goalId: goal.goalId,
      kind: 'update',
      emoji: '✅',
      summary: 'Kimi verified progress recording.',
    };
    await env.client.send(
      goalChat.conversationId,
      'HH_TEST_PROGRESS ' + JSON.stringify(progressInput),
      'kimi-goal-progress',
    );
    await t.waitFor(
      async () => {
        const progress = await env.client.progress(goal.goalId);
        assert.ok(
          progress.items.some((item) => item.summary === progressInput.summary),
          'Expected recorded Goal progress',
        );
        const snap = await env.client.get(goalChat.conversationId);
        assert.equal(snap.status, 'succeeded');
        assert.deepEqual(
          snap.messages.filter((m) => m.role === 'assistant').map((m) => m.text),
          outputEnabled ? ['Goal progress delivered'] : [],
        );
      },
      { timeout: 12_000, interval: 60 },
    );

    const currentGoal = await env.client.goal(goal.goalId);
    const completeInput = {
      goalId: goal.goalId,
      expectedRevision: currentGoal.revision,
      patch: { state: 'achieved' },
    };
    await env.client.send(
      goalChat.conversationId,
      'HH_TEST_EDIT ' + JSON.stringify(completeInput),
      'kimi-goal-complete',
    );
    await t.waitFor(
      async () => {
        assert.equal((await env.client.goal(goal.goalId)).state, 'achieved');
        const snap = await env.client.get(goalChat.conversationId);
        assert.equal(snap.status, 'succeeded');
        assert.deepEqual(
          snap.messages.filter((m) => m.role === 'assistant').map((m) => m.text),
          outputEnabled ? ['Goal progress delivered', 'Goal update delivered'] : [],
        );
      },
      { timeout: 12_000, interval: 60 },
    );

    const firstPrompt = (await readWireEvents(logFile)).find(
      (event) => event.method === 'session/prompt',
    );
    const systemText = firstPrompt?.blocks?.[0]?.text ?? '';
    if (outputEnabled) {
      assert.match(systemText, /send all substantive user-facing content through request_output/);
    } else {
      assert.match(systemText, /final text is internal/i);
      assert.doesNotMatch(systemText, /request_output/);
    }
  });
}

test('Kimi Side Chat recovers the same native session across Runtime restart without duplicate input or effects', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-recovery-e2e-'));
  const logFile = join(root, 'wire.jsonl');
  const sideEffectFile = join(root, 'effects.txt');
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: logFile,
    MOCK_KIMI_SIDE_EFFECT_FILE: sideEffectFile,
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  // Runtime Service restores persisted native session IDs for history/Side Chat conversations.
  const { conversationId } = await env.client.createHistoryDraft('kimi', 'kimi-recover-draft');
  await env.client.selectRuntime(conversationId, {
    profileId: 'kimi',
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  await env.client.send(conversationId, 'INSPECT_SUMMARY', 'kimi-recover-1');
  let nativeSessionId = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      nativeSessionId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.restart();

  await env.client.send(conversationId, 'INSPECT_SUMMARY', 'kimi-recover-2');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.equal(snap.nativeSessionId, nativeSessionId);
      const userMessages = snap.messages.filter((m) => m.role === 'user');
      const assistantMessages = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(userMessages.length, 2);
      assert.equal(assistantMessages.length, 2);
      const parsed = JSON.parse(assistantMessages[1].text);
      assert.equal(parsed.model, 'beta');
      assert.equal(parsed.thinking, 'off');
      assert.equal(parsed.effects, 0);
    },
    { timeout: 12_000, interval: 60 },
  );

  const wire = await readWireEvents(logFile);
  assert.ok(
    wire.some(
      (event) => event.method === 'session/resume' && event.params?.sessionId === nativeSessionId,
    ),
    'Expected session/resume for the persisted native session ID',
  );
  assert.equal(
    wire.filter((event) => event.method === 'session/prompt').length,
    2,
    'Expected exactly one session/prompt per user turn',
  );
});

test('Kimi never auto-redispatches an ambiguous turn after mid-prompt disconnect', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-disconnect-e2e-'));
  const logFile = join(root, 'wire.jsonl');
  const sideEffectFile = join(root, 'effects.txt');
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: logFile,
    MOCK_KIMI_SIDE_EFFECT_FILE: sideEffectFile,
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  const { conversationId } = await env.client.createHistoryDraft('kimi', 'kimi-disconnect-draft');
  await env.client.send(conversationId, 'INSPECT_SUMMARY', 'kimi-disc-1');
  let nativeSessionId = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      nativeSessionId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.client.send(conversationId, 'STUCK_DISCONNECT', 'kimi-disc-2');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.ok(
        snap.status === 'unknown_outcome' || snap.status === 'failed',
        `Expected unknown_outcome or failed, got ${snap.status}`,
      );
    },
    { timeout: 12_000, interval: 60 },
  );
  assert.equal((await readFile(sideEffectFile, 'utf8')).trim(), '1');
  assert.equal(
    (await readWireEvents(logFile)).filter((event) => event.method === 'session/prompt').length,
    2,
  );

  // Restarting Runtime must not redispatch the interrupted prompt.
  await env.restart();
  const afterRestart = await env.client.get(conversationId);
  assert.ok(afterRestart.status === 'unknown_outcome' || afterRestart.status === 'failed');
  assert.equal((await readFile(sideEffectFile, 'utf8')).trim(), '1');
  assert.equal(
    (await readWireEvents(logFile)).filter((event) => event.method === 'session/prompt').length,
    2,
  );

  // A subsequent explicit turn remains usable on the recovered native session.
  await env.client.send(conversationId, 'INSPECT_SUMMARY', 'kimi-disc-3');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.equal(snap.nativeSessionId, nativeSessionId);
      const lastReply = JSON.parse(snap.messages.filter((m) => m.role === 'assistant').at(-1).text);
      assert.equal(lastReply.effects, 1);
    },
    { timeout: 12_000, interval: 60 },
  );
});

test('Kimi main conversation rebuilds persisted history in a fresh native session after restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-main-recovery-e2e-'));
  const logFile = join(root, 'wire.jsonl');
  const sideEffectFile = join(root, 'effects.txt');
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: logFile,
    MOCK_KIMI_SIDE_EFFECT_FILE: sideEffectFile,
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  const { conversationId } = await env.client.main('kimi');
  await env.client.selectRuntime(conversationId, {
    profileId: 'kimi',
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  const firstMarker = 'FIRST_MAIN_TURN_UNIQUE_91a';
  const secondMarker = 'SECOND_MAIN_TURN_UNIQUE_77b';
  await env.client.send(conversationId, 'INSPECT_SUMMARY ' + firstMarker, 'kimi-main-rec-1');
  let nativeSessionId = '';
  let firstAssistantText = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      nativeSessionId = snap.nativeSessionId;
      firstAssistantText = snap.messages.find((m) => m.role === 'assistant').text;
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.restart();

  await env.client.send(conversationId, 'INSPECT_SUMMARY ' + secondMarker, 'kimi-main-rec-2');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      assert.notEqual(snap.nativeSessionId, nativeSessionId);
      const userMessages = snap.messages.filter((m) => m.role === 'user');
      const assistantMessages = snap.messages.filter((m) => m.role === 'assistant');
      assert.equal(userMessages.length, 2);
      assert.equal(assistantMessages.length, 2);
      const parsed = JSON.parse(assistantMessages[1].text);
      assert.equal(parsed.model, 'beta');
      assert.equal(parsed.thinking, 'off');
      assert.equal(parsed.effects, 0);
    },
    { timeout: 12_000, interval: 60 },
  );

  const wire = await readWireEvents(logFile);
  assert.ok(
    !wire.some(
      (event) =>
        ['session/resume', 'session/load'].includes(event.method) &&
        event.params?.sessionId === nativeSessionId,
    ),
  );
  const prompts = wire.filter((event) => event.method === 'session/prompt');
  assert.equal(prompts.length, 2);
  const secondPromptText = prompts[1].blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  assert.equal(
    secondPromptText.split(secondMarker).length - 1,
    1,
    'Expected the new main turn marker exactly once',
  );
  assert.ok(secondPromptText.includes(firstMarker));
  assert.ok(secondPromptText.includes(firstAssistantText));
});

test('Kimi main conversation starts fresh after cancellation, model change and restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-main-blocked-model-'));
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: join(root, 'wire.jsonl'),
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  const { conversationId } = await env.client.main('kimi');
  await env.client.selectRuntime(conversationId, {
    profileId: 'kimi',
    model: { id: 'alpha', reasoningEffort: 'high' },
  });
  await env.client.send(conversationId, 'INSPECT_SUMMARY BEFORE_CANCEL', 'kimi-blk-1');
  let blockedNativeId = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      blockedNativeId = snap.nativeSessionId;
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.client.send(conversationId, 'HANG', 'kimi-blk-2');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.ok(
        snap.events.some(({ event }) => event.type === 'text' && event.text.includes('started-')),
      );
    },
    { timeout: 12_000, interval: 60 },
  );
  await env.client.interrupt(conversationId);
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'cancelled');
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.client.selectRuntime(conversationId, {
    profileId: 'kimi',
    model: { id: 'beta', reasoningEffort: 'off' },
  });
  await env.restart();
  await env.client.send(conversationId, 'INSPECT_SUMMARY AFTER_BLOCKED_SWITCH', 'kimi-blk-3');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      assert.notEqual(snap.nativeSessionId, blockedNativeId);
      const lastReply = JSON.parse(snap.messages.filter((m) => m.role === 'assistant').at(-1).text);
      assert.equal(lastReply.model, 'beta');
      assert.equal(lastReply.thinking, 'off');
    },
    { timeout: 12_000, interval: 60 },
  );
});

test('Kimi main conversation never auto-redispatches an uncertain turn after disconnect and restart', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-kimi-main-disconnect-e2e-'));
  const logFile = join(root, 'wire.jsonl');
  const sideEffectFile = join(root, 'effects.txt');
  useEnv(t, {
    MOCK_KIMI_STATE_FILE: join(root, 'state.json'),
    MOCK_KIMI_LOG: logFile,
    MOCK_KIMI_SIDE_EFFECT_FILE: sideEffectFile,
    MOCK_KIMI_AUTH_ERROR_ON: undefined,
  });
  const env = await startKimiService(t, root);
  const { conversationId } = await env.client.main('kimi');
  await env.client.send(conversationId, 'INSPECT_SUMMARY OLD_USER_MARKER', 'kimi-main-disc-1');
  let initialNativeId = '';
  let firstAssistantText = '';
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      initialNativeId = snap.nativeSessionId;
      firstAssistantText = snap.messages.find((m) => m.role === 'assistant').text;
    },
    { timeout: 12_000, interval: 60 },
  );

  await env.client.send(conversationId, 'STUCK_DISCONNECT', 'kimi-main-disc-2');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.ok(
        snap.status === 'unknown_outcome' || snap.status === 'failed',
        `Expected unknown_outcome or failed, got ${snap.status}`,
      );
    },
    { timeout: 12_000, interval: 60 },
  );
  assert.equal((await readFile(sideEffectFile, 'utf8')).trim(), '1');
  assert.equal(
    (await readWireEvents(logFile)).filter((event) => event.method === 'session/prompt').length,
    2,
  );

  await env.restart();
  const afterRestart = await env.client.get(conversationId);
  assert.ok(afterRestart.status === 'unknown_outcome' || afterRestart.status === 'failed');
  assert.equal((await readFile(sideEffectFile, 'utf8')).trim(), '1');
  assert.equal(
    (await readWireEvents(logFile)).filter((event) => event.method === 'session/prompt').length,
    2,
  );

  // Explicit follow-up after uncertain dispatch must start a fresh native session and never replay Turn 2.
  const followUpMarker = 'AFTER_UNCERTAIN_FOLLOWUP_99z';
  await env.client.send(conversationId, 'INSPECT_SUMMARY ' + followUpMarker, 'kimi-main-disc-3');
  await t.waitFor(
    async () => {
      const snap = await env.client.get(conversationId);
      assert.equal(snap.status, 'succeeded');
      assert.ok(snap.nativeSessionId);
      assert.notEqual(snap.nativeSessionId, initialNativeId);
      const lastReply = JSON.parse(snap.messages.filter((m) => m.role === 'assistant').at(-1).text);
      assert.equal(lastReply.effects, 1);
      assert.notEqual(
        snap.messages.filter((m) => m.role === 'assistant').at(-1).text,
        firstAssistantText,
      );
    },
    { timeout: 12_000, interval: 60 },
  );
  assert.equal((await readFile(sideEffectFile, 'utf8')).trim(), '1');
  const prompts = (await readWireEvents(logFile)).filter(
    (event) => event.method === 'session/prompt',
  );
  assert.equal(prompts.length, 3);
  const thirdText = prompts[2].blocks
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n');
  assert.ok(thirdText.includes(followUpMarker));
  assert.ok(thirdText.includes('OLD_USER_MARKER'));
});
