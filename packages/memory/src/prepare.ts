import { createHash } from 'node:crypto';
import { z } from 'zod';
import { createPromptService } from '@hi-harness/prompts';
import {
  inputSchema,
  type MemoryModel,
  type MemoryExistingContext,
  type MemoryRequest,
  type MemorySource,
  type PreparedBatch,
} from './generation-api.js';
import {
  estimateMemoryInputTokens,
  estimateMemorySourceTokens,
  memoryInputBudget,
} from './generation-request.js';

import { operationsSchema } from './generation-operations.js';
export const memoryOrganizerVersion = '1.25.0';
const maxSessionContextMessages = 16;
const maxSessionContextChars = 8_000;
export const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Remove binary payloads only; short corrections, dates and repeated natural language survive. */
export function cleanMemoryText(text: string): string {
  return text.replace(/data:[\w.+/-]+;base64,[A-Za-z0-9+/=]+/g, '[binary data omitted]').trim();
}

export async function prepareMemoryBatches(
  input: unknown,
  model: Omit<MemoryModel, 'generate'>,
  existingContext?: MemoryExistingContext,
) {
  const parsed = inputSchema.parse(input);
  new Intl.DateTimeFormat('en', { timeZone: parsed.environment.timezone });
  if (!Number.isInteger(model.contextWindow) || memoryInputBudget(model.contextWindow) <= 1024)
    throw new Error('memory_invalid_context_window');
  const budget = memoryInputBudget(model.contextWindow);

  const prompt = await createPromptService().render({
    id: 'memory.organize',
    version: memoryOrganizerVersion,
    variables: {},
  });
  type Part = MemorySource & { kind: 'event' | 'session'; part: number; parts: number };
  const outputSchema = z.toJSONSchema(operationsSchema) as Record<string, unknown>;
  const request = (parts: Part[], sessionContext?: MemorySource[]): MemoryRequest => ({
    systemPrompt: prompt.text,
    ...(existingContext ? { existingContext } : {}),
    environment: parsed.environment,
    events: parts.filter((p) => p.kind === 'event'),
    ...(sessionContext?.length ? { sessionContext } : {}),
    sessions: parts.filter((p) => p.kind === 'session'),
    outputSchema,
  });
  const baseTokens = estimateMemoryInputTokens(request([])) + (model.inputTokenReserve ?? 0);
  const sourceBudget = budget - baseTokens;
  if (sourceBudget <= 0) throw new Error('memory_environment_exceeds_budget');
  const sourceTokens = new Map<Part, number>();
  const seen = new Map<string, string>();
  let filtered = 0;
  const groups: Part[][] = [];
  const add = (sources: MemorySource[], kind: Part['kind']) => {
    const group: Part[] = [];
    for (const source of sources) {
      if (source.timezone) new Intl.DateTimeFormat('en', { timeZone: source.timezone });
      const hash = fingerprint({ ...source, kind });
      const prior = seen.get(source.sourceId);
      if (prior && prior !== hash) throw new Error('memory_conflicting_source_id');
      if (prior) {
        filtered++;
        continue;
      }
      seen.set(source.sourceId, hash);
      const text = cleanMemoryText(source.text);
      if (!text) {
        filtered++;
        continue;
      }
      const split = (text: string): string[] => {
        if (
          estimateMemorySourceTokens({
            ...source,
            text,
            kind,
            part: 999999,
            parts: 999999,
          } as Part) <= sourceBudget
        )
          return [text];
        const chars = Array.from(text);
        if (chars.length <= 1) throw new Error('memory_source_metadata_exceeds_budget');
        const midpoint = Math.floor(chars.length / 2);
        return [
          ...split(chars.slice(0, midpoint).join('')),
          ...split(chars.slice(midpoint).join('')),
        ];
      };
      const fragments = split(text);
      fragments.forEach((text, index) => {
        const part = { ...source, text, kind, part: index + 1, parts: fragments.length };
        sourceTokens.set(part, estimateMemorySourceTokens(part));
        group.push(part);
      });
    }
    if (group.length) groups.push(group);
  };
  const eventChats = new Map<string, MemorySource[]>();
  for (const event of parsed.events) {
    const chat = event.sourceConversation;
    const key = chat
      ? JSON.stringify(['chat', chat.app, chat.connectionId ?? null, chat.id])
      : JSON.stringify(['event', event.sourceId]);
    const group = eventChats.get(key) ?? [];
    group.push(event);
    eventChats.set(key, group);
  }
  for (const events of eventChats.values())
    add(
      events.sort((a, b) => Date.parse(a.sourceTime) - Date.parse(b.sourceTime)),
      'event',
    );
  const sessionContexts = new Map<string, MemorySource[]>();
  for (const session of parsed.sessions) {
    if (
      session.messages.some((m) => m.conversationId && m.conversationId !== session.conversationId)
    )
      throw new Error('memory_session_identity_mismatch');
    add(
      session.messages.map((m) => ({ ...m, conversationId: session.conversationId })),
      'session',
    );
    if (session.contextMessages?.length) {
      const batchSourceIds = new Set(session.messages.map((m) => m.sourceId));
      const cleaned: MemorySource[] = [];
      for (const m of session.contextMessages) {
        if (m.conversationId && m.conversationId !== session.conversationId)
          throw new Error('memory_session_identity_mismatch');
        if (m.timezone) new Intl.DateTimeFormat('en', { timeZone: m.timezone });
        if (batchSourceIds.has(m.sourceId)) continue;
        const text = cleanMemoryText(m.text);
        if (!text) continue;
        cleaned.push({ ...m, text, conversationId: session.conversationId });
      }
      // Keep the newest prior turns within bounded count and character limits.
      const bounded: MemorySource[] = [];
      let chars = 0;
      for (let i = cleaned.length - 1; i >= 0 && bounded.length < maxSessionContextMessages; i--) {
        const item = cleaned[i]!;
        if (bounded.length > 0 && chars + item.text.length > maxSessionContextChars) break;
        const text =
          item.text.length > maxSessionContextChars
            ? Array.from(item.text).slice(-maxSessionContextChars).join('')
            : item.text;
        bounded.push(text === item.text ? item : { ...item, text });
        chars += text.length;
      }
      bounded.reverse();
      if (bounded.length) {
        const prior = sessionContexts.get(session.conversationId) ?? [];
        sessionContexts.set(session.conversationId, [...prior, ...bounded]);
      }
    }
  }
  const batches: PreparedBatch[] = [];
  let pending: Part[] = [];
  let pendingTokens = 0;
  const flush = () => {
    if (!pending.length) return;
    const convIds = [
      ...new Set(
        pending
          .filter((p) => p.kind === 'session' && p.conversationId)
          .map((p) => p.conversationId!),
      ),
    ];
    let context = convIds.flatMap((id) => sessionContexts.get(id) ?? []);
    let body = request(pending, context);
    let inputTokenUpperBound =
      context.length > 0
        ? estimateMemoryInputTokens(body) + (model.inputTokenReserve ?? 0)
        : baseTokens + pendingTokens;
    // Gracefully drop oldest optional background context if a batch approaches budget.
    while (context.length > 0 && inputTokenUpperBound > budget) {
      context = context.slice(1);
      body = request(pending, context);
      inputTokenUpperBound =
        context.length > 0
          ? estimateMemoryInputTokens(body) + (model.inputTokenReserve ?? 0)
          : baseTokens + pendingTokens;
    }
    if (inputTokenUpperBound > budget) throw new Error('memory_input_exceeds_budget');
    const { existingContext: _existing, sessionContext: _sessionContext, ...stableBody } = body;
    // Live relevance and read-only lookback context must not turn a committed source batch into new work on retry.
    const identityRequest = {
      ...stableBody,
      environment: { user: body.environment.user, timezone: body.environment.timezone, now: null },
    };
    batches.push({
      batchId: fingerprint({ model: model.model, request: identityRequest }),
      request: body,
      inputTokenUpperBound,
      sources: pending,
    });
    pending = [];
    pendingTokens = 0;
  };
  for (const group of groups) {
    // When a conversation fits in one request, keep it together even if the current batch is full.
    const groupTokens = group.reduce((total, part) => total + sourceTokens.get(part)!, 0);
    if (pendingTokens + groupTokens > sourceBudget) flush();
    for (const part of group) {
      const tokens = sourceTokens.get(part)!;
      if (pendingTokens + tokens > sourceBudget) flush();
      pending.push(part);
      pendingTokens += tokens;
    }
  }
  flush();
  return { batches, filtered };
}
