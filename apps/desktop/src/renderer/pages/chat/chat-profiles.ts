import type { ChatProfile } from '@hi-harness/contracts';
import type { client } from '../../host/chat-client.js';

export function readChatProfiles(api: Pick<typeof client, 'profiles'>, profileId?: string) {
  return profileId
    ? api.profiles(undefined, true, profileId)
    : api.profiles(undefined, 'selection');
}

// Selection is a directory, not a readiness check. In particular it marks cold Codex profiles unavailable.
export async function resolveChatProfiles(
  load: (id?: string) => Promise<ChatProfile[]>,
  initial: ChatProfile[],
  requestedId: string | undefined,
  snapshotId: string | undefined,
  desktopMain: boolean,
  preferCodex: boolean,
) {
  let selectedId = snapshotId ?? requestedId;
  if (!selectedId && desktopMain) {
    const preferred =
      preferCodex && initial.find((p) => p.profileId === 'codex' && p.kind === 'codex');
    const candidate = preferred || initial.find((p) => p.availability === 'ready') || initial[0];
    selectedId = candidate?.profileId;
  }
  const items = selectedId && selectedId !== requestedId ? await load(selectedId) : initial;
  const target = selectedId
    ? items.find((p) => p.profileId === selectedId)
    : items.find((p) => p.availability === 'ready');
  return { items, target, selectedId };
}
