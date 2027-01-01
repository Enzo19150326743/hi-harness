import type { ContextPack, MemoryContextWindow, RequestContext } from '@hi-harness/contracts';
import type { StorageTransaction } from '@hi-harness/storage';
import type { ConversationRunUpdate } from './ports.js';
import type { TranscriptBinding } from './session-transcript.js';

export const nativeRecords = 'conversation-runs';

/** Native ledger: idempotency and binding. The Run body has one copy in `conversation-run-details`. */
export interface NativeRecord {
  transcript?: TranscriptBinding;
  principalId: string;
  /** The host-selected workspace for this run. Never serialized into a chat snapshot. */
  artifactRoot?: string;
  requestHash: string;
  binding: ConversationRunUpdate['binding'];
  /** Native text item → recorded message id, so replace/append updates one message. */
  items: Record<string, string>;
  followupDraftIds?: readonly string[];
  eventChecks?: ContextPack['eventChecks'];
  backgroundBudgetStage?: ContextPack['backgroundBudgetStage'];
  memoryContext?: MemoryContextWindow;
  isolatedBackground?: true;
  compactionCount?: number;
}

/** Read the bounded evidence stored with the run, even after its frozen request is retired. */
export async function readRunEventChecks(
  tx: StorageTransaction,
  context: RequestContext,
  runId: string,
) {
  const record = await tx.get<NativeRecord>(nativeRecords, runId);
  return record?.value.principalId === context.principalId ? record.value.eventChecks : undefined;
}

// Receipt and evidence commit together, including confirmations after a timeout.
export async function acceptRunEventChecks(
  tx: StorageTransaction,
  principalId: string,
  runId: string,
  checks: NonNullable<ContextPack['eventChecks']>,
) {
  const record = await tx.get<NativeRecord>(nativeRecords, runId);
  if (!record || record.value.principalId !== principalId) return;
  const previous = record.value.eventChecks ?? [];
  const added = checks.filter(
    (check) => !previous.some((old) => old.deliveryId === check.deliveryId),
  );
  if (!added.length) return;
  await tx.put(nativeRecords, {
    id: runId,
    expectedRevision: record.revision,
    value: { ...record.value, eventChecks: [...previous, ...added] },
  });
}
