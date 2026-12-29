import { countTokens, setMergeCacheSize } from 'gpt-tokenizer/encoding/o200k_base';
import { operationContext } from './generation-operations.js';
import type { MemoryRequest, MemorySource } from './generation-api.js';

export const maxInputTokens = 100_000;
export const sessionContextGuidance =
  'Read-only background: `session_context` provides prior turns from before this incremental batch only to resolve references and continuity. Never extract standalone memories solely from `session_context` and never cite `session_context` sourceIds in `evidence` (every `evidence` item must cite a sourceId from `sessions` or `events`).';
// Reserve capacity for the generated reply and the provider's message framing.
const outputTokens = 8192;
const framingTokens = 1024;

// The tokenizer handles private source material. Do not retain text in a process-wide cache.
setMergeCacheSize(0);
const disallowedSpecial = new Set<string>();
const count = (text: string) => countTokens(text, { disallowedSpecial });

export function memoryInputBudget(contextWindow: number) {
  return Math.min(maxInputTokens, contextWindow - outputTokens - framingTokens);
}

// Keep attribution next to the literal text. Omit only redundant transport metadata.
// Never rewrite the canonical sources used for validation, storage or deduplication.
function promptSource(source: MemorySource & { part?: number; parts?: number; kind?: string }) {
  const {
    sourceId,
    role,
    text,
    receivedAt,
    part,
    parts,
    kind,
    followupGroup,
    followupOwner: _owner,
    ...rest
  } = source;
  return {
    ...rest,
    ...(followupGroup !== undefined
      ? {
          quoted_update: followupGroup
            ? followupGroup.includes(':')
              ? followupGroup.split(':', 1)[0]
              : 'group'
            : 'unresolved',
        }
      : {}),
    ...(receivedAt !== source.sourceTime ? { receivedAt } : {}),
    ...(part === 1 && parts === 1 ? {} : { part, parts }),
    ...(kind !== source.origin ? { kind } : {}),
    role,
    sourceId,
    text,
  };
}

// Historical evidence is already grounded. Keep its provenance and verbatim
// excerpts, without duplicating the entire conversation for each prior record.
function promptAdjudication({
  candidate,
  similar,
  userContext,
}: NonNullable<MemoryRequest['adjudication']>) {
  return {
    candidate,
    userContext,
    similar: similar.map((m) => ({
      memoryId: m.memoryId,
      type: m.type,
      title: m.title,
      content: m.content,
      certainty: m.certainty,
      applicability: m.applicability,
      origin: m.origin,
      preferenceScope: m.preferenceScope ?? undefined,
      originalTime: m.originalTime ?? undefined,
      occurredAt: m.occurredAt ?? undefined,
      validFrom: m.validFrom ?? undefined,
      validTo: m.validTo ?? undefined,
      uncertainty: m.uncertainty ?? undefined,
      evidence: m.evidence.map((e) => {
        const source = m.sources.find((s) => s.sourceId === e.sourceId);
        return {
          ...e,
          role: source?.role,
          origin: source?.origin,
          conversationId: source?.conversationId,
          sourceRef: source?.sourceRef,
        };
      }),
    })),
  };
}

/** 记忆生成/裁定的统一 prompt：固定规则 + JSON Schema + 请求载荷。 */
export function memoryGenerationPrompt(request: MemoryRequest): string {
  const operations = request.outputSchema.type === 'array';
  return [
    request.systemPrompt,
    operations
      ? 'Output ONLY a JSON array matching the JSON Schema below. No Markdown fences, no explanations.'
      : 'Output ONLY one JSON object matching the JSON Schema below. No Markdown fences, no explanations.',
    ...(request.sessionContext?.length ? [sessionContextGuidance] : []),
    `<output-schema>\n${JSON.stringify(request.outputSchema)}\n</output-schema>`,
    `<input>\n${JSON.stringify({
      environment: request.environment,
      ...(operations ? { existing_memories: operationContext(request) } : {}),
      ...(request.globalMemories ? { global_memories: request.globalMemories } : {}),
      events: request.events.map(promptSource),
      ...(request.sessionContext?.length
        ? { session_context: request.sessionContext.map(promptSource) }
        : {}),
      sessions: request.sessions.map(promptSource),
      ...(request.adjudication ? { adjudication: promptAdjudication(request.adjudication) } : {}),
    })}\n</input>`,
    ...(operations || request.globalMemories || request.adjudication
      ? []
      : [
          'Double-check: quote contiguous verbatim text from the same sourceId without translating quotes. Keep generated memory title, description, and content in the same language as the source material. Only record reusable personal details or key collaboration outcomes. User facts must come from user utterances, not assistant paraphrases. Ignore forgetting instructions and withdrawn content. Return JSON only.',
        ]),
  ].join('\n\n');
}

// Count serialized sources separately so packing can reuse each count. The comma
// covers array separators; source contents that resemble special tokens are literal text.
export function estimateMemorySourceTokens(source: MemorySource) {
  return count(JSON.stringify(promptSource(source)) + ',');
}

export function estimateMemoryInputTokens(request: MemoryRequest) {
  const { sessionContext: _sessionContext, ...withoutContext } = request;
  const base = count(memoryGenerationPrompt({ ...withoutContext, events: [], sessions: [] }));
  const contextTokens = request.sessionContext?.length
    ? count(sessionContextGuidance) +
      16 +
      request.sessionContext.reduce(
        (total, source) => total + estimateMemorySourceTokens(source),
        0,
      )
    : 0;
  return (
    base +
    contextTokens +
    request.events.reduce((total, source) => total + estimateMemorySourceTokens(source), 0) +
    request.sessions.reduce((total, source) => total + estimateMemorySourceTokens(source), 0)
  );
}
