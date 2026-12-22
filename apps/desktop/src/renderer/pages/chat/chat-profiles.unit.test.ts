import assert from 'node:assert/strict';
import test from 'node:test';
import type { ChatProfile } from '@hi-harness/contracts';
import { readChatProfiles, resolveChatProfiles } from './chat-profiles.js';

function fixture() {
  const calls: unknown[] = [];
  const profiles: ChatProfile[] = ['pi', 'codex', 'opencode'].map((kind) => ({
    kind,
    profileId: kind,
    hostId: 'local',
    availability: kind === 'codex' ? 'unavailable' : 'ready',
  }));
  const load = (id?: string) =>
    readChatProfiles(
      {
        async profiles(...args) {
          calls.push(args);
          if (args[1] === 'selection') return profiles;
          assert.ok(args[2]);
          return profiles
            .filter((p) => p.profileId === args[2])
            .map((p) => ({ ...p, availability: 'ready' as const }));
        },
      },
      id,
    );
  return { load, calls };
}
test('a first-open Goal probes the inherited snapshot profile without writing a selection', async () => {
  const { load, calls } = fixture();
  const { target } = await resolveChatProfiles(
    load,
    await load(),
    undefined,
    'codex',
    false,
    false,
  );
  assert.equal(target?.availability, 'ready');
  assert.deepEqual(calls, [
    [undefined, 'selection'],
    [undefined, true, 'codex'],
  ]);
});
test('cold Main probes only preferred Codex or the first available candidate', async () => {
  for (const preferCodex of [true, false]) {
    const { load, calls } = fixture();
    const { target } = await resolveChatProfiles(
      load,
      await load(),
      undefined,
      undefined,
      true,
      preferCodex,
    );
    const id = preferCodex ? 'codex' : 'pi';
    assert.equal(target?.profileId, id);
    assert.deepEqual(calls, [
      [undefined, 'selection'],
      [undefined, true, id],
    ]);
  }
});
test('a saved profile needs one targeted probe unless the snapshot changed', async () => {
  const { load, calls } = fixture();
  const initial = await load('pi');
  await resolveChatProfiles(load, initial, 'pi', 'pi', false, false);
  assert.equal(calls.length, 1);
  const { target } = await resolveChatProfiles(load, initial, 'pi', 'codex', false, false);
  assert.equal(target?.profileId, 'codex');
  assert.deepEqual(calls, [
    [undefined, true, 'pi'],
    [undefined, true, 'codex'],
  ]);
});
