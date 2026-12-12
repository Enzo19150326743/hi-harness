import type { createChatClient } from '@hi-harness/client-sdk';
import type { SidechatWorkspace } from '@hi-harness/contracts';

/** Only the lookups a create-time readiness check needs. */
export type ReadinessClient = Pick<
  ReturnType<typeof createChatClient>,
  'profiles' | 'harnessInstallation'
>;

export type RuntimeStatus = 'loading' | 'error' | 'loaded';

export async function readySidechatSources(
  client: ReadinessClient,
  sources: SidechatWorkspace['sources'],
) {
  const kinds = [...new Set(sources.map((source) => source.kind))];
  const results = await Promise.allSettled(
    kinds.map(async (kind) => {
      if (kind === 'pi') {
        // A cached connection can outlive the Pi CLI. Older hosts may omit this API.
        const status = await client.harnessInstallation('pi').catch((error: unknown) => {
          if (error instanceof Error && error.message === 'not_found') return undefined;
          throw error;
        });
        if (status?.pi === false) return [];
      }
      return client.profiles(kind);
    }),
  );

  // Keep every runtime whose lookup succeeded, even when a sibling lookup failed.
  const profiles = results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
  const readyIds = new Set(
    profiles
      .filter((profile) => profile.availability === 'ready')
      .map((profile) => profile.profileId),
  );
  const ready = sources.filter((source) => readyIds.has(source.profileId));

  // With no ready runtime, a failed lookup means the result is unknown, so surface it for
  // Retry. Only when every check succeeded do we know nothing is ready, so show Configure.
  const failed = results.find((result) => result.status === 'rejected');
  if (ready.length === 0 && failed) throw failed.reason;

  return ready;
}

/** Only the writes a new sidechat draft needs. */
export type DraftClient = Pick<
  ReturnType<typeof createChatClient>,
  'createHistoryDraft' | 'selectRuntime'
>;

/**
 * Creates the draft on the runtime the user picked and lets that runtime resolve its model, so
 * the composer shows the model the first turn will use instead of an empty selection.
 */
export async function createSidechatDraft(
  client: DraftClient,
  profileId: string,
  clientConversationId: string,
) {
  const draft = await client.createHistoryDraft(profileId, clientConversationId);
  // A draft may already carry a model, for example when Pi copied the current selection.
  if (draft.model) return draft;
  try {
    return await client.selectRuntime(draft.conversationId, { profileId });
  } catch {
    // Keep the draft: the service resolves the same default again when the first turn starts.
    return draft;
  }
}

/** Orders the picker by harness name, keeps the selection valid, and enables Create. */
export function sidechatCreateSources(
  sources: SidechatWorkspace['sources'],
  runtimeStatus: RuntimeStatus,
  chosenProfileId?: string,
) {
  // Only ready runtimes reach the picker. Name order keeps the default stable across machines
  // instead of following the host's profile registration order.
  const ordered = [...sources].sort(
    (left, right) =>
      left.kind.localeCompare(right.kind) || left.profileId.localeCompare(right.profileId),
  );
  const profileId = ordered.some((source) => source.profileId === chosenProfileId)
    ? (chosenProfileId as string)
    : (ordered[0]?.profileId ?? '');
  return {
    sources: ordered,
    profileId,
    canCreateChat: runtimeStatus === 'loaded' && Boolean(profileId),
  };
}
