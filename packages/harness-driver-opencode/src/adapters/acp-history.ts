import { z } from 'zod';
import { recordedInstructions } from '@hi-harness/harness-adapter/driver-acp';
import {
  WorkspaceError,
  type RunResult,
  type SubagentResultRange,
} from '@hi-harness/harness-adapter/driver';
import type { OpenCodeAcpOptions } from '../contract.js';
import {
  nativeMessages,
  sessionInfo,
  positionSchema,
  type Message,
  type Position,
} from './acp-messages.js';

// Older HH archives contain the conversation compiler's direct-user boundary but no receipt ID.
const legacyUserBoundary =
  '\n<system-reminder>\n[Turn initiated directly by the user]\n</system-reminder>\n\n';
const turnPrefix = /^\[hi-harness turn ([0-9a-f-]{36})\]\n/;
export function receiptHeader(id: string) {
  return '[hi-harness turn ' + id + ']\n';
}
export function inputHeader(id: string, length: number) {
  return '\n[hi-harness input ' + id + ' chars ' + length + ']\n';
}

function visibleInput(text: string, id: string): string {
  const marker = new RegExp('\\n\\[hi-harness input ' + id + ' chars (\\d+)\\]\\n', 'g');
  const visible: string[] = [];
  for (let match; (match = marker.exec(text)); ) {
    const end = marker.lastIndex + Number(match[1]);
    if (!Number.isSafeInteger(end) || end > text.length) break;
    visible.push(text.slice(marker.lastIndex, end));
    marker.lastIndex = end;
  }
  if (visible.length) return visible.join('\n');
  // Previously the input marker preceded the compiled prompt. Only the host's direct-user
  // envelope identifies its end; a reminder in the user's own text belongs in the reference.
  const oldMarker = '\n[hi-harness input ' + id + ']\n';
  const start = text.indexOf(oldMarker);
  if (start < 0) return '';
  const input = text.slice(start + oldMarker.length);
  const boundary = /^\[Turn initiated directly by the user\]\n<\/system-reminder>\n\n/m.exec(input);
  if (boundary) return input.slice(boundary.index + boundary[0].length);
  if (/^\[Turn not initiated by the user\]$/m.test(input)) return '';
  return input.replace(/^\n/, '');
}

function turnId(row: Message) {
  return row.type === 'user' ? turnPrefix.exec(row.text)?.[1] : undefined;
}

function rowInstructions(row: Message) {
  const runId = turnId(row);
  if (!runId) return;
  const text = row.text.slice(receiptHeader(runId).length).replace(/^\n/, '');
  return recordedInstructions(text);
}

// Stop at the latest completed checkpoint. Earlier messages remain in the
// archive but no longer represent the active context.
export async function restoredInstructions(options: OpenCodeAcpOptions, id: string) {
  try {
    const deadline = Date.now() + (options.timeoutMs ?? 15_000);
    for await (const { row } of nativeMessages(options, id, 'desc', {
      token: null,
      skip: 0,
      size: 32,
    })) {
      if (row.type === 'compaction' && row.status === 'completed') return;
      const parsed = rowInstructions(row);
      if (parsed) return parsed.hash;
      if (Date.now() >= deadline) return;
    }
  } catch (error) {
    if (!(error instanceof WorkspaceError)) throw error;
    // Native history is optional. Re-send if it cannot prove delivery.
  }
}

function visibleMessage(row: Message, nativeRunId?: string) {
  const role = row.type;
  let text = row.text;
  if (role === 'user') {
    if (nativeRunId) text = visibleInput(text, nativeRunId);
    else if (text.startsWith('Runtime instructions:\n')) {
      const at = text.indexOf(legacyUserBoundary);
      if (at < 0) return;
      text = text.slice(at + legacyUserBoundary.length);
    }
  } else if (role !== 'assistant' || row.time.completed === undefined) return;
  if (!text.trim()) return;
  return {
    id: row.id,
    role: role as 'user' | 'assistant',
    text,
    createdAt: new Date(row.time.created).toISOString(),
    ...(nativeRunId && { nativeRunId }),
  };
}
type Visible = NonNullable<ReturnType<typeof visibleMessage>>;

export async function historyReference(options: OpenCodeAcpOptions, id: string) {
  const info = await sessionInfo(options, id);
  const messages: Visible[] = [];
  let nativeRunId: string | undefined;
  for await (const { row } of nativeMessages(options, id, 'asc', {
    token: null,
    skip: 0,
    size: 32,
  })) {
    if (row.type === 'user' || row.type === 'idle') nativeRunId = turnId(row);
    const item = visibleMessage(row, nativeRunId);
    if (item) messages.push(item);
  }
  if ((await sessionInfo(options, id)).time.updated !== info.time.updated)
    throw new WorkspaceError('rejected', 'OpenCode session changed during history read');
  return {
    id,
    title: info.title || id,
    updatedAt: new Date(info.time.updated).toISOString(),
    ...(info.location && { cwd: info.location.directory }),
    messages,
  };
}

export async function historyPage(
  options: OpenCodeAcpOptions,
  id: string,
  cursor: string | undefined,
  limit: number,
) {
  const info = await sessionInfo(options, id);
  const stamp = info.time.updated;
  const session = {
    nativeSessionId: id,
    nativeSessionVersion: id,
    title: info.title || id,
    updatedAt: stamp,
    ...(info.location && { cwd: info.location.directory }),
  };
  let position: Position = { token: null, skip: 0, size: Math.min(limit, 32) };
  if (cursor) {
    try {
      const saved = z
        .tuple([z.literal(id), z.literal(stamp), positionSchema])
        .parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
      position = saved[2].skip ? saved[2] : { ...position, token: saved[2].token };
    } catch {
      throw new WorkspaceError('rejected', 'Invalid or stale OpenCode history cursor');
    }
  }
  const selected: { item: Visible; after: Position | undefined }[] = [];
  let turnStart = 0;
  for await (const { row, after } of nativeMessages(options, id, 'desc', position)) {
    const boundary = row.type === 'user' || row.type === 'idle';
    const nativeRunId = turnId(row);
    // In reverse order the turn ID arrives after the assistant text, sometimes on a later page.
    if (nativeRunId) {
      for (let i = turnStart; i < selected.length; i++) selected[i]!.item.nativeRunId = nativeRunId;
    }
    if (selected.length < limit) {
      const item = visibleMessage(row, nativeRunId);
      if (item) selected.push({ item, after });
    }
    if (boundary) {
      if (selected.length === limit) break;
      turnStart = selected.length;
    }
  }
  const next = selected.at(-1)?.after;
  return {
    session,
    messages: selected.reverse().map(({ item }) => item),
    ...(selected.length === limit &&
      next && {
        nextCursor: Buffer.from(JSON.stringify([id, stamp, next])).toString('base64url'),
      }),
  };
}

function terminalStatus(outcome: string | undefined): RunResult['status'] {
  switch (outcome) {
    case 'succeeded':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'interrupted':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

export async function childResult(
  options: OpenCodeAcpOptions,
  id: string,
): Promise<RunResult | null> {
  let terminal: Message | undefined;
  const replies: string[] = [];
  for await (const { row } of nativeMessages(options, id, 'desc', {
    token: null,
    skip: 0,
    size: 8,
  })) {
    if (!terminal) {
      if (row.type !== 'idle') return null;
      terminal = row;
    } else if (row.type === 'idle' || row.type === 'user') break;
    else {
      const reply = visibleMessage(row);
      if (reply) replies.push(reply.text);
    }
  }
  if (!terminal) return null;
  const text = replies.reverse().join('\n');
  return { nativeId: terminal.id, status: terminalStatus(terminal.outcome), text };
}

// OpenCode identifies a completed child turn by its idle record, not a user-message ID.
export async function childResultsSince(
  options: OpenCodeAcpOptions,
  id: string,
  afterNativeId: string,
): Promise<SubagentResultRange> {
  const before = await sessionInfo(options, id);
  const results: RunResult[] = [];
  const ids = new Set<string>();
  let terminal: Message | undefined;
  let replies: string[] = [];
  const finish = () => {
    if (!terminal) return;
    results.push({
      nativeId: terminal.id,
      status: terminalStatus(terminal.outcome),
      text: replies.reverse().join('\n'),
    });
    terminal = undefined;
    replies = [];
  };
  let latestNativeId: string | undefined;
  for await (const { row } of nativeMessages(options, id, 'desc', {
    token: null,
    skip: 0,
    size: 32,
  })) {
    if (!row.id || ids.has(row.id)) return null;
    ids.add(row.id);
    if (row.type === 'idle') {
      finish();
      if (terminalStatus(row.outcome) === 'unknown') return null;
      if (row.id === afterNativeId) {
        if ((await sessionInfo(options, id)).time.updated !== before.time.updated) return null;
        return results.reverse();
      }
      latestNativeId ??= row.id;
      terminal = row;
    } else if (!terminal) {
      if (!latestNativeId || row.type === 'user' || row.type === 'assistant') return null;
    } else if (row.type === 'user') finish();
    else {
      const reply = visibleMessage(row);
      if (reply) replies.push(reply.text);
    }
    if (ids.size === 512) break;
  }
  // A cursor can lead to an empty final page. Check the stamp after iteration ends.
  if (!latestNativeId || (await sessionInfo(options, id)).time.updated !== before.time.updated)
    return null;
  return { status: 'gap', latestNativeId };
}

export interface TurnReceipt {
  result: RunResult;
  compactedAfterTurn: boolean;
  compactionId?: string;
}

/** Only a terminal record for this exact, unique marked user turn confirms a lost acknowledgement. */
export async function turnReceipt(
  options: OpenCodeAcpOptions,
  sessionId: string,
  id: string,
): Promise<TurnReceipt> {
  const unknown: RunResult = { nativeId: id, status: 'unknown', text: '' };
  let found = false,
    active = false,
    compactedAfterTurn = false,
    text = '';
  let compactionId: string | undefined;
  let result = unknown;
  for await (const { row } of nativeMessages(options, sessionId, 'asc', {
    token: null,
    skip: 0,
    size: 32,
  })) {
    if (row.type === 'compaction' && row.status === 'completed') {
      compactionId = row.id;
      if (found) compactedAfterTurn = true;
    } else if (row.type === 'user') {
      if (rowInstructions(row)) compactionId = undefined;
      active = row.text.startsWith(receiptHeader(id));
      if (active && found) return { result: unknown, compactedAfterTurn: false };
      found ||= active;
    } else if (active && row.type === 'assistant' && row.time.completed !== undefined) {
      text += row.text;
    } else if (active && row.type === 'idle') {
      result = { nativeId: id, status: terminalStatus(row.outcome), text };
      active = false;
    }
  }
  return { result, compactedAfterTurn, ...(compactionId && { compactionId }) };
}
