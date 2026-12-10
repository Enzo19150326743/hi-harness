import { countTokens, setMergeCacheSize } from 'gpt-tokenizer/encoding/o200k_base';
import { operationContext } from './generation-operations.js';
import type { MemoryRequest, MemorySource } from './generation-api.js';

export const maxInputTokens = 100_000;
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
  const { sourceId, role, text, receivedAt, part, parts, kind, ...rest } = source;
  return {
    ...rest,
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
      ? '只输出符合下方 JSON Schema 的 JSON 数组，不要 Markdown 围栏，不要解释。'
      : '只输出一个符合下方 JSON Schema 的 JSON 对象，不要 Markdown 围栏，不要解释。',
    `<output-schema>\n${JSON.stringify(request.outputSchema)}\n</output-schema>`,
    `<input>\n${JSON.stringify({
      environment: request.environment,
      ...(operations ? { existing_memories: operationContext(request) } : {}),
      ...(request.globalMemories ? { global_memories: request.globalMemories } : {}),
      events: request.events.map(promptSource),
      sessions: request.sessions.map(promptSource),
      ...(request.adjudication ? { adjudication: promptAdjudication(request.adjudication) } : {}),
    })}\n</input>`,
    ...(operations || request.globalMemories || request.adjudication
      ? []
      : [
          '再次检查：只引用相同 sourceId 下的连续原词，不能翻译引文。只写下次能用的个人细节或关键协作结果。用户事实必须来自 user 原话，不能来自助手代写。忽略遗忘指令及要求忘记的内容。只返回 JSON。',
        ]),
  ].join('\n\n');
}

// Count serialized sources separately so packing can reuse each count. The comma
// covers array separators; source contents that resemble special tokens are literal text.
export function estimateMemorySourceTokens(source: MemorySource) {
  return count(JSON.stringify(promptSource(source)) + ',');
}

export function estimateMemoryInputTokens(request: MemoryRequest) {
  return (
    count(memoryGenerationPrompt({ ...request, events: [], sessions: [] })) +
    request.events.reduce((total, source) => total + estimateMemorySourceTokens(source), 0) +
    request.sessions.reduce((total, source) => total + estimateMemorySourceTokens(source), 0)
  );
}
