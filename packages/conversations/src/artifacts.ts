import { createHash, randomUUID } from 'node:crypto';
import type {
  ConversationView,
  SaveConversationArtifactsInput,
  SavedConversationArtifact,
  ConversationArtifact,
  ToolOrigin,
} from '@hi-harness/contracts';
import { ApplicationError } from '@hi-harness/contracts';
import type { StorageTransaction } from '@hi-harness/storage';

/** Separate rows keep artifact batches out of the conversation history aggregate. */
export async function saveConversationArtifacts(
  tx: StorageTransaction,
  conversation: ConversationView,
  principalId: string,
  input: SaveConversationArtifactsInput,
  call?: { origin: ToolOrigin; callId: string },
): Promise<SavedConversationArtifact[]> {
  const operationId = call
    ? createHash('sha256')
        .update(
          JSON.stringify([
            principalId,
            conversation.conversationId,
            call.origin.runId,
            call.callId,
          ]),
        )
        .digest('hex')
    : undefined;
  const fingerprint = createHash('sha256').update(JSON.stringify(input.artifacts)).digest('hex');
  if (operationId) {
    const previous = await tx.get<{ fingerprint: string; items: SavedConversationArtifact[] }>(
      'artifact-calls',
      operationId,
    );
    if (previous) {
      if (previous.value.fingerprint !== fingerprint)
        throw new ApplicationError(
          'conflict',
          'Artifact call ID already used with different input',
        );
      return previous.value.items;
    }
  }
  const timestamp = input.timestamp ?? Date.now();
  const items: SavedConversationArtifact[] = [];
  for (const item of input.artifacts) {
    const saved = { ...item, id: randomUUID() };
    await tx.put('conversation-artifacts', {
      id: saved.id,
      expectedRevision: null,
      value: {
        ...saved,
        conversationId: conversation.conversationId,
        sessionTitle: conversation.title,
        principalId,
        ...(call
          ? {
              runId: call.origin.runId,
              callId: call.callId,
              fileRoot: call.origin.artifactRoot,
              batchIndex: items.length,
            }
          : {}),
        ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
        firstSeen: timestamp,
        lastUpdated: timestamp,
      },
    });
    items.push(saved);
  }
  if (operationId)
    await tx.put('artifact-calls', {
      id: operationId,
      expectedRevision: null,
      value: { fingerprint, items },
    });
  return items;
}

export type StoredArtifact = SavedConversationArtifact & {
  principalId: string;
  conversationId: string;
  firstSeen: number;
  runId?: string;
  callId?: string;
  fileRoot?: string;
  batchIndex?: number;
  /** Internal progress attachments/covers stay hidden from ordinary chat artifact lists & snapshots. */
  hidden?: boolean;
};

export function artifactView(row: StoredArtifact): ConversationArtifact {
  const {
    principalId: _principal,
    conversationId: _conversation,
    firstSeen,
    fileRoot: _root,
    ...rest
  } = row;
  // Explicit projection keeps internal storage and authorization metadata private.
  const {
    id,
    type,
    title,
    subtype,
    path,
    url,
    appCode,
    summary,
    sourceSkill,
    tags,
    turnId,
    runId,
    callId,
  } = rest;
  return {
    id,
    type,
    title,
    createdAt: new Date(firstSeen).toISOString(),
    ...(subtype === undefined ? {} : { subtype }),
    ...(path === undefined ? {} : { path }),
    ...(url === undefined ? {} : { url }),
    ...(appCode === undefined ? {} : { appCode }),
    ...(summary === undefined ? {} : { summary }),
    ...(sourceSkill === undefined ? {} : { sourceSkill }),
    ...(tags === undefined ? {} : { tags }),
    ...(turnId === undefined ? {} : { turnId }),
    ...(runId === undefined ? {} : { runId }),
    ...(callId === undefined ? {} : { callId }),
  };
}

export async function listConversationArtifacts(
  tx: StorageTransaction,
  conversationId: string,
  principalId: string,
): Promise<ConversationArtifact[]> {
  const items: StoredArtifact[] = [];
  let cursor: string | undefined;
  do {
    const page = await tx.list<StoredArtifact>('conversation-artifacts', {
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    for (const row of page.items)
      if (
        row.value.conversationId === conversationId &&
        row.value.principalId === principalId &&
        !row.value.hidden
      )
        items.push(row.value);
    cursor = page.nextCursor;
  } while (cursor);
  return items
    .sort(
      (a, b) =>
        a.firstSeen - b.firstSeen ||
        (a.runId ?? '').localeCompare(b.runId ?? '') ||
        (a.callId ?? '').localeCompare(b.callId ?? '') ||
        (a.batchIndex ?? 0) - (b.batchIndex ?? 0) ||
        a.id.localeCompare(b.id),
    )
    .map(artifactView);
}
