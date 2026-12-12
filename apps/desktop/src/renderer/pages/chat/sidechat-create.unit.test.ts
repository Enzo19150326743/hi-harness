import assert from 'node:assert/strict';
import test from 'node:test';
import type { SidechatWorkspace } from '@hi-harness/contracts';
import {
  createSidechatDraft,
  readySidechatSources,
  sidechatCreateSources,
  type DraftClient,
  type ReadinessClient,
} from './sidechat-create.js';

type Sources = SidechatWorkspace['sources'];
const source = (profileId: string, kind: string) =>
  ({ profileId, kind }) as unknown as Sources[number];
const profiles = (profileId: string, availability: string) => ({ profileId, availability });

function fake(
  ready: Record<string, { profileId: string; availability: string }[]>,
  pi: boolean | 'not_found' = true,
) {
  return {
    profiles: async (kind: string) => ready[kind] ?? [],
    harnessInstallation: async () => {
      if (pi === 'not_found') throw new Error('not_found');
      return { pi };
    },
  } as unknown as ReadinessClient;
}

test('no ready runtime keeps Create disabled', async () => {
  const sources = await readySidechatSources(fake({ codex: [profiles('codex', 'missing')] }), [
    source('codex', 'codex'),
  ]);
  assert.deepEqual(sources, []);
  assert.equal(sidechatCreateSources(sources, 'loaded').canCreateChat, false);
});

test('one ready runtime creates directly with that profile', async () => {
  const sources = await readySidechatSources(fake({ codex: [profiles('codex', 'ready')] }), [
    source('codex', 'codex'),
  ]);
  const next = sidechatCreateSources(sources, 'loaded');
  assert.equal(sources.length, 1);
  assert.equal(next.profileId, 'codex');
  assert.equal(next.canCreateChat, true);
});

test('several ready runtimes open the picker in harness-name order', async () => {
  const sources = await readySidechatSources(
    fake({
      pi: [profiles('pi', 'ready')],
      codex: [profiles('codex', 'ready')],
      dsh: [profiles('dsh', 'ready')],
    }),
    [source('pi', 'pi'), source('codex', 'codex'), source('dsh', 'dsh')],
  );
  const next = sidechatCreateSources(sources, 'loaded');
  assert.deepEqual(
    next.sources.map((item) => item.kind),
    ['codex', 'dsh', 'pi'],
  );
  assert.equal(next.profileId, 'codex');
});

test('without a ready Codex the first ready runtime in name order is the default', async () => {
  const sources = await readySidechatSources(
    fake({
      pi: [profiles('pi', 'ready')],
      codex: [profiles('codex', 'missing')],
      dsh: [profiles('dsh', 'ready')],
    }),
    [source('pi', 'pi'), source('dsh', 'dsh'), source('codex', 'codex')],
  );
  const next = sidechatCreateSources(sources, 'loaded');
  assert.deepEqual(
    next.sources.map((item) => item.kind),
    ['dsh', 'pi'],
  );
  assert.equal(next.profileId, 'dsh');
});

test('two profiles of one kind keep only the ready one', async () => {
  const sources = await readySidechatSources(
    fake({
      codex: [profiles('codex-a', 'ready'), profiles('codex-b', 'expired')],
    }),
    [source('codex-a', 'codex'), source('codex-b', 'codex')],
  );
  assert.deepEqual(
    sources.map((item) => item.profileId),
    ['codex-a'],
  );
  // A stale selection falls back to the ready profile instead of creating nothing.
  assert.equal(sidechatCreateSources(sources, 'loaded', 'codex-b').profileId, 'codex-a');
});

test('a removed Pi CLI is filtered and an unknown installation API keeps the source', async () => {
  const ready = {
    pi: [profiles('pi', 'ready')],
    codex: [profiles('codex', 'ready')],
  };
  const inputs = [source('pi', 'pi'), source('codex', 'codex')];
  assert.deepEqual(
    (await readySidechatSources(fake(ready, false), inputs)).map((item) => item.profileId),
    ['codex'],
  );
  assert.deepEqual(
    (await readySidechatSources(fake(ready, 'not_found'), inputs)).map((item) => item.profileId),
    ['pi', 'codex'],
  );
});

test('a failed lookup rejects so the editor can retry', async () => {
  const failing = {
    profiles: async () => {
      throw new Error('unreachable');
    },
    harnessInstallation: async () => ({ pi: true }),
  } as unknown as ReadinessClient;
  await assert.rejects(readySidechatSources(failing, [source('codex', 'codex')]), /unreachable/);
  // Retry re-runs the lookup; Create stays disabled until it succeeds.
  assert.equal(sidechatCreateSources([], 'error').canCreateChat, false);
  assert.equal(sidechatCreateSources([], 'loading').canCreateChat, false);
});

test('a Pi installation timeout keeps a ready Codex available', async () => {
  const codex = source('codex', 'codex');
  const pi = source('pi', 'pi');
  const client: ReadinessClient = {
    ...fake({ codex: [profiles('codex', 'ready')], pi: [profiles('pi', 'ready')] }),
    harnessInstallation: async () => {
      throw new Error('Pi installation timeout');
    },
  };
  assert.deepEqual(await readySidechatSources(client, [codex, pi]), [codex]);

  // A successful lookup with only unavailable profiles still leaves the outcome unknown.
  await assert.rejects(
    readySidechatSources(
      {
        ...fake({ codex: [profiles('codex', 'missing')] }),
        harnessInstallation: client.harnessInstallation,
      },
      [codex, pi],
    ),
    /Pi installation timeout/,
  );
});

type Draft = { conversationId: string; profileId: string; model?: { id: string } };

function draftClient(draft: Draft, selection?: Draft | Error) {
  const calls: { conversationId: string; profileId: string }[] = [];
  const client = {
    createHistoryDraft: async (profileId: string) => ({ ...draft, profileId }),
    selectRuntime: async (conversationId: string, input: { profileId: string }) => {
      calls.push({ conversationId, ...input });
      if (selection instanceof Error) throw selection;
      return selection ?? draft;
    },
  } as unknown as DraftClient;
  return { client, calls };
}

test('a new draft resolves the model the chosen runtime will use', async () => {
  const { client, calls } = draftClient(
    { conversationId: 'side', profileId: 'codex' },
    {
      conversationId: 'side',
      profileId: 'codex',
      model: { id: 'account-default' },
    },
  );
  const created = await createSidechatDraft(client, 'codex', 'client-id');
  assert.deepEqual(created.model, { id: 'account-default' });
  assert.deepEqual(calls, [{ conversationId: 'side', profileId: 'codex' }]);
});

test('a draft that already carries a model keeps it without another write', async () => {
  const { client, calls } = draftClient({
    conversationId: 'side',
    profileId: 'pi',
    model: { id: 'pi-default' },
  });
  assert.equal((await createSidechatDraft(client, 'pi', 'client-id')).model?.id, 'pi-default');
  assert.deepEqual(calls, []);
});

test('an unavailable catalog keeps the draft for the first turn to resolve', async () => {
  const draft: Draft = { conversationId: 'side', profileId: 'codex' };
  const { client, calls } = draftClient(draft, new Error('unavailable'));
  assert.deepEqual(await createSidechatDraft(client, 'codex', 'client-id'), draft);
  assert.equal(calls.length, 1);
});
