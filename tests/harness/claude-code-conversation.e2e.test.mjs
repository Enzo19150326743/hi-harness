import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readConfig, startRuntimeService } from '../../apps/runtime-service/dist/index.js';
import { createChatClient } from '../../packages/client-sdk/dist/index.js';

const mockClaude = fileURLToPath(
  new URL(
    '../../packages/harness-driver-claude-code/tests/fixtures/mock-claude.mjs',
    import.meta.url,
  ),
);

async function startService(t, root, profiles) {
  const runtimeConfigPath = join(root, 'profiles.json');
  await writeFile(runtimeConfigPath, JSON.stringify({ profiles }));
  const token = 'claude-code-e2e-token-for-local-gateway';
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
  const service = await startRuntimeService(config);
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

test('Runtime Service runs Claude Code chat tasks, approvals, errors, and Goal runs end-to-end', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hh-claude-code-e2e-'));
  const profileId = 'claude-code';
  const { client, request } = await startService(t, root, [
    {
      profileId,
      kind: 'claude-code',
      cwd: root,
      command: process.execPath,
      commandArgs: [mockClaude],
    },
  ]);

  const [profile] = await client.profiles('claude-code');
  assert.equal(profile?.availability, 'ready', profile?.unavailableReason);

  const models = await client.models(profileId);
  assert.equal(models.length, 3);
  assert.equal(models[0]?.id, 'default');
  assert.deepEqual(models[0]?.reasoningEfforts, ['low', 'medium', 'high', 'max']);

  // Default main chat preserves Claude Code's native permission mode (permission === undefined)
  const main = await client.main(profileId);
  assert.equal(main.permission, undefined);
  assert.equal(main.model?.id, 'default');

  await client.send(main.conversationId, 'Hello Claude Code', 'cc-main-1');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const reply = snapshot.messages.find((m) => m.role === 'assistant');
      assert.ok(reply, snapshot.status);
      assert.match(reply.text, /model=default/);
      assert.match(reply.text, /perm=default/);
    },
    { timeout: 12_000, interval: 60 },
  );

  // Explicit session permission override (`ask`) routes native tool approval through hi harness
  const updated = await client.selectRuntime(main.conversationId, {
    profileId,
    model: { id: 'opus', reasoningEffort: 'high' },
    permission: 'ask',
  });
  assert.equal(updated.permission, 'ask');
  assert.equal(updated.model?.id, 'opus');

  await client.send(main.conversationId, 'CALL_NATIVE_BASH', 'cc-main-2');
  const approval = await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const pending = snapshot.events.find(({ event }) => event.type === 'approval_required');
      assert.ok(pending, snapshot.status);
      return pending;
    },
    { timeout: 12_000, interval: 60 },
  );
  await client.respondApproval(main.conversationId, approval.event.approvalRef, 'allow');

  await t.waitFor(
    async () => {
      const snapshot = await client.get(main.conversationId);
      const replies = snapshot.messages.filter((m) => m.role === 'assistant');
      assert.equal(replies.length, 2);
      assert.match(replies[1].text, /model=opus/);
      assert.match(replies[1].text, /effort=high/);
      assert.match(replies[1].text, /bash=allowed/);
    },
    { timeout: 12_000, interval: 60 },
  );

  // Errors surface cleanly on the run
  await client.send(main.conversationId, 'TRIGGER_401', 'cc-main-err');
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

  // Goal run & scheduled background Goal run using the same Claude Code runtime
  const createdGoal = await request('/v1/goals', 'POST', {
    title: 'Track release readiness',
    description: 'Check release status daily',
  });
  const goalId = createdGoal.goalId;
  assert.ok(goalId);
  const goalChat = await client.goalConversation(goalId, profileId);
  await client.send(goalChat.conversationId, 'PLAN_SCHEDULED_GOAL', 'cc-goal-1');
  await t.waitFor(
    async () => {
      const snapshot = await client.get(goalChat.conversationId);
      const reply = snapshot.messages.find((m) => m.role === 'assistant');
      assert.ok(reply, snapshot.status);
      assert.match(reply.text, /scheduled=ok/);
    },
    { timeout: 12_000, interval: 60 },
  );

  // Wait for the scheduled background run to fire on the Goal session and verify AskUserQuestion is denied without hanging
  await t.waitFor(
    async () => {
      const snapshot = await client.get(goalChat.conversationId);
      assert.equal(snapshot.status, 'succeeded');
      const combined = snapshot.events
        .filter(({ event }) => event.type === 'text')
        .map(({ event }) => event.text)
        .join('');
      assert.match(combined, /answer=denied:/);
      const run = await client.run(goalChat.conversationId, snapshot.runId);
      assert.equal(run.trigger.kind, 'platform');
    },
    { timeout: 15_000, interval: 80 },
  );
});
