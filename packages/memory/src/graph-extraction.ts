import { currentModelUsageSource } from '@hi-harness/model-usage';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  ApplicationError,
  memoryEntitySubtypes,
  memoryPredicates,
  type MemoryEntityType,
} from '@hi-harness/contracts';
import { createPromptService } from '@hi-harness/prompts';
import type { MemoryIndexJob, StoredMemoryEntityRef, StoredMemoryFact } from './memory-api.js';
import type {
  GraphExtractor,
  GraphLlmConfiguration,
  KnownMemoryEntity,
  MemoryModelCompletion,
} from './ports.js';
import { classifyMemoryChunkNoise, memoryNoisePolicyVersion } from './noise.js';
import { entityAliases, normalizeEntityName } from './links.js';
import { requestModelJson } from './llm.js';
import { localDate, resolveTimeLiteral } from './time.js';

const entitySchema = z.object({
  id: z.string().min(1).max(32),
  name: z.string().min(1).max(200),
  type: z.string(),
  subtype: z.string().optional(),
  identifier: z.string().min(2).max(300).optional(),
  ref: z.string().min(1).max(16).nullish(),
});
const factSchema = z.object({
  statement: z.string().min(1).max(600),
  subject: z.string().min(1).max(32),
  predicate: z.string(),
  object: z.string().min(1).max(32).nullish(),
  value: z.string().max(1000).nullish(),
  polarity: z.enum(['affirmed', 'negated', 'uncertain']),
  status: z.enum(['current', 'proposed', 'superseded', 'cancelled', 'unknown']),
  condition: z.string().max(1000).nullish(),
  time: z.string().max(200).nullish(),
  causes: z.array(z.number().int().nonnegative()).max(8).nullish(),
  evidenceRanges: z
    .array(z.tuple([z.number().int().positive(), z.number().int().positive()]))
    .min(1)
    .max(8),
});
const outputSchema = z.object({
  entities: z.array(z.unknown()).max(200),
  facts: z.array(z.unknown()).max(100),
});
const documentSchema = z.object({
  content: z.string(),
  title: z.string().optional(),
  source: z.object({ occurredAt: z.string().optional() }).passthrough().optional(),
});
const batchOutputSchema = z.object({
  documents: z.array(z.object({ id: z.string() }).passthrough()).max(8),
});

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();

/**
 * An identifier binds only when the source writes it next to the name (「名字[ID]」) or the name
 * itself is the identifier. Presence elsewhere in a quote never binds; same names never merge.
 */
function identity(
  entity: z.infer<typeof entitySchema> & { type: MemoryEntityType },
  quotes: readonly string[],
  memoryId: string,
): Pick<StoredMemoryEntityRef, 'key' | 'identity'> {
  const id = entity.identifier?.trim();
  if (id && !/\s/u.test(id)) {
    const literalId = escape(id);
    const bound = new RegExp(
      `${escape(entity.name.trim())}[ \\t]*(?:\\(${literalId}\\)|（${literalId}）|\\[${literalId}\\]|<${literalId}>)`,
      'u',
    );
    const exact = new RegExp(
      `(?:^|[^\\p{L}\\p{N}_:/?&=.%#@~+\\-])${literalId}(?=$|[^\\p{L}\\p{N}_:/?&=.%#@~+\\-])`,
      'u',
    );
    if (
      quotes.some(
        (quote) =>
          bound.test(quote) ||
          (entity.name.trim() === id && exact.test(quote)) ||
          (entity.name.endsWith(`[${id}]`) && quote.includes(entity.name)),
      )
    )
      return { key: `strong:${entity.type}:${id}`, identity: 'strong' };
  }
  return {
    key: `local:${memoryId}:${entity.type}:${normalize(entity.name)}`,
    identity: 'local',
  };
}

function prepareChunk(
  job: MemoryIndexJob,
  document: z.infer<typeof documentSchema>,
  chunk: MemoryIndexJob['chunks'][number],
  knownEntities: readonly KnownMemoryEntity[],
) {
  const occurredAt = document.source?.occurredAt;
  const mentionedAt = localDate(occurredAt) ? occurredAt : undefined;
  const text = normalizeEntityName(chunk.content);
  const known = knownEntities
    .filter((entity) =>
      entityAliases(entity.name).some((alias) => alias.length >= 2 && text.includes(alias)),
    )
    .slice(0, 40);
  return {
    job,
    chunk,
    content: document.content,
    mentionedAt,
    known,
    source: {
      memoryId: job.memoryId,
      revision: job.revision,
      chunkId: chunk.chunkId,
      sourceStart: chunk.sourceSpan.start,
      sourceEnd: chunk.sourceSpan.end,
      headingPath: chunk.headingPath,
      contextText: chunk.contextText,
      ...(mentionedAt ? { sourceTime: mentionedAt } : {}),
      ...(known.length
        ? {
            knownEntities: known.map((entity, index) => ({
              ref: 'k' + (index + 1),
              name: entity.name,
              type: entity.type,
              subtype: entity.subtype,
            })),
          }
        : {}),
      sourceLines: chunk.content.split('\n').map((text, index) => [index + 1, text]),
    },
  };
}

type PreparedChunk = ReturnType<typeof prepareChunk>;

function invalidResponse() {
  return new ApplicationError('unavailable', 'graph_invalid_response');
}

function groundedFacts(value: unknown, prepared: PreparedChunk, seen = new Set<string>()) {
  const output = outputSchema.safeParse(value);
  if (!output.success) throw invalidResponse();
  const { job, chunk, content, mentionedAt, known } = prepared;
  const grounded = facts(
    output.data,
    chunk,
    content,
    job.memoryId,
    job.revision,
    mentionedAt,
    known,
  );
  if (output.data.facts.length && !grounded.length)
    throw new ApplicationError('unavailable', 'graph_no_grounded_facts');
  return grounded.filter((fact) => !seen.has(fact.factId) && seen.add(fact.factId));
}

function jobFacts(value: unknown, document: PreparedChunk) {
  try {
    return groundedFacts(value, document);
  } catch (error) {
    if (!(error instanceof ApplicationError)) throw error;
    return error;
  }
}

export function createGraphExtractor(
  config: GraphLlmConfiguration,
  options: {
    noiseFilter?: boolean;
    complete?: MemoryModelCompletion;
    usage?: Pick<import('@hi-harness/model-usage').ModelUsageService, 'observe'>;
  } = {},
): GraphExtractor {
  const invoke = (context: MemoryIndexJob['context'], prompt: string, signal: AbortSignal) => {
    const operation = () => requestModelJson(config, options.complete, context, prompt, signal);
    return options.usage
      ? options.usage.observe(
          context,
          {
            id: 'memory-graph:' + randomUUID(),
            scenario: 'memory_graph',
            source: currentModelUsageSource(context) ?? 'background',
            sessionId: 'graph-generate',
            title: '记忆图谱生成',
            ...(config.model ? { model: config.model } : {}),
          },
          operation,
        )
      : operation();
  };
  const noiseFilter = options.noiseFilter !== false;
  // The model produces candidates. Only the validated fact format and explicit admission
  // mode determine whether stored facts can be read together.
  const profile = 'fact-graph-lines-v3:' + (noiseFilter ? 'filtered' : 'unfiltered');
  // Match the exact configuration of pre-upgrade indexes during their first refresh.
  const settings =
    config.provider === 'openai-compatible'
      ? {
          provider: config.provider,
          endpoint: config.endpoint,
          model: config.model,
          maxOutputTokens: config.maxOutputTokens,
          thinking: config.thinking,
        }
      : {
          provider: config.provider,
          model: config.model,
          configurationId: config.configurationId,
          accountProviderId: config.accountProviderId,
          maxOutputTokens: config.maxOutputTokens,
        };
  const legacyProfile = createHash('sha256')
    .update(
      JSON.stringify({
        ...settings,
        prompt: 'memory.extract@2.2.0',
        validation: 'fact-graph-lines-v3',
        noiseFilter: noiseFilter ? memoryNoisePolicyVersion : 'disabled',
      }),
    )
    .digest('hex');
  const prompts = createPromptService();
  let closed = false;
  const controllers = new Set<AbortController>();
  function checkOpen() {
    if (closed) throw new ApplicationError('unavailable', 'memory_provider_closed');
  }
  function noise(
    document: z.infer<typeof documentSchema>,
    chunk: MemoryIndexJob['chunks'][number],
  ) {
    return (
      noiseFilter &&
      classifyMemoryChunkNoise({
        content: chunk.content,
        headingPath: [...(document.title ? [document.title] : []), ...chunk.headingPath],
      })
    );
  }
  async function complete(context: MemoryIndexJob['context'], prompt: string) {
    checkOpen();
    const controller = new AbortController();
    controllers.add(controller);
    try {
      const value = await invoke(context, prompt, controller.signal);
      checkOpen();
      return value;
    } finally {
      controllers.delete(controller);
    }
  }
  async function requestChunk(prepared: PreparedChunk) {
    const prompt = await prompts.render({
      id: 'memory.extract',
      version: '2.2.0',
      variables: { source: JSON.stringify(prepared.source) },
    });
    return complete(prepared.job.context, prompt.text);
  }
  return {
    profile,
    legacyProfile,
    request(context, prompt, signal) {
      checkOpen();
      return invoke(context, prompt, signal);
    },
    async extract(job, input = {}) {
      checkOpen();
      const document = documentSchema.parse(job.document);
      const result: StoredMemoryFact[] = [];
      const seen = new Set<string>();
      for (const chunk of job.chunks) {
        checkOpen();
        if (noise(document, chunk)) continue;
        const prepared = prepareChunk(job, document, chunk, input.knownEntities ?? []);
        result.push(...groundedFacts(await requestChunk(prepared), prepared, seen));
      }
      return result;
    },
    async extractBatch(jobs, input = {}) {
      checkOpen();
      if (jobs.length > 4) throw new ApplicationError('invalid_request', 'graph_batch_too_large');
      const results = new Map<string, readonly StoredMemoryFact[] | Error>();
      const prepared = new Map<string, PreparedChunk>();
      for (const job of jobs) {
        const [chunk] = job.chunks;
        const document = documentSchema.safeParse(job.document);
        if (!chunk || job.chunks.length !== 1 || !document.success) {
          results.set(
            job.jobId,
            new ApplicationError('invalid_request', 'invalid_graph_batch_job'),
          );
          continue;
        }
        if (noise(document.data, chunk)) {
          results.set(job.jobId, []);
          continue;
        }
        prepared.set(
          'd' + (prepared.size + 1),
          prepareChunk(job, document.data, chunk, input.knownEntities ?? []),
        );
      }
      const first = prepared.values().next().value;
      if (!first) return results;
      if (prepared.size === 1) {
        results.set(first.job.jobId, jobFacts(await requestChunk(first), first));
        return results;
      }

      const { text: common } = await prompts.render({
        id: 'memory.extract',
        version: '2.2.0',
        variables: { source: '' },
      });
      const prompt = await prompts.render({
        id: 'memory.extract-batch',
        version: '1.0.0',
        variables: {
          rules: common.replace(/\n资料 JSON：\s*$/u, ''),
          source: JSON.stringify({
            documents: [...prepared].map(([id, { source }]) => ({ id, ...source })),
          }),
        },
      });
      const output = batchOutputSchema.safeParse(await complete(first.job.context, prompt.text));
      for (const [id, document] of prepared) {
        const items = output.success
          ? output.data.documents.filter((candidate) => candidate.id === id)
          : [];
        const facts = items.length === 1 ? jobFacts(items[0], document) : invalidResponse();
        // A received batch answer that grounds nothing for this document is a known outcome, so
        // the document is asked once more on its own: a long batch prompt mixes up line numbers
        // far more often than a single one. Timeouts throw above and are never replayed.
        results.set(
          document.job.jobId,
          facts instanceof Error ? jobFacts(await requestChunk(document), document) : facts,
        );
      }
      return results;
    },
    async close() {
      closed = true;
      for (const controller of controllers) controller.abort();
    },
  };
}

/** Map fine-grained prompt relations and casing variants onto canonical predicates. */
const predicateAliases: Record<string, (typeof memoryPredicates)[number]> = {
  owns: 'responsible_for',
  manages: 'responsible_for',
  assigned_to: 'responsible_for',
  approved_by: 'responsible_for',
  reports_to: 'member_of',
  organizes: 'participates_in',
  commented_on: 'participates_in',
  generates: 'commits_to',
  produces: 'decides',
  cancels: 'decides',
  reads_from: 'depends_on',
  uses_column: 'depends_on',
  built_on: 'depends_on',
  blocked_by: 'depends_on',
  describes: 'defines',
  records: 'defines',
  implements: 'defines',
  calls: 'uses',
  configured_by: 'uses',
  belongs_to: 'part_of',
  has_topic: 'part_of',
  located_in: 'part_of',
  supports: 'part_of',
  version_of: 'part_of',
};

function normalizePredicate(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  return predicateAliases[key] ?? key;
}

// Some model responses put a documented subtype in the type field.
const subtypeOwners = new Map<string, MemoryEntityType>();
for (const type of Object.keys(memoryEntitySubtypes) as MemoryEntityType[])
  for (const subtype of memoryEntitySubtypes[type]) subtypeOwners.set(subtype, type);
for (const subtype of ['place', 'event', 'item', 'food']) subtypeOwners.set(subtype, 'CONCEPT');

/** Validate model output item by item; an unsupported item is dropped, never repaired by guessing. */
function facts(
  parsed: z.infer<typeof outputSchema>,
  chunk: { chunkId: string; sourceSpan: { start: number; end: number } },
  content: string,
  memoryId: string,
  revision: number,
  mentionedAt: string | undefined,
  known: readonly KnownMemoryEntity[],
): StoredMemoryFact[] {
  const entities = new Map<
    string,
    z.infer<typeof entitySchema> & { type: MemoryEntityType; subtype: string }
  >();
  // Only refs actually offered to this chunk are valid. A local declaration shadows a ref,
  // even when malformed: never silently attach its facts to a different known entity.
  const refs = new Map<string, StoredMemoryEntityRef>();
  known.forEach((entity, index) => refs.set('k' + (index + 1), { ...entity }));
  const inferredNames = new Map<string, string>();
  for (const value of parsed.entities) {
    if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string')
      refs.delete(value.id);
    const entity = entitySchema.safeParse(value);
    if (!entity.success || entities.has(entity.data.id)) continue;
    const { id, type: rawType, name } = entity.data;
    const category = rawType.trim().toUpperCase();
    const word = category.toLowerCase();
    const canonical = Object.hasOwn(memoryEntitySubtypes, category);
    const type = canonical ? (category as MemoryEntityType) : subtypeOwners.get(word);
    if (!type || (canonical && entity.data.subtype === undefined)) continue;
    if (!canonical) {
      if (!name.trim()) continue;
      inferredNames.set(id, normalizeEntityName(name));
    }
    const subtype =
      entity.data.subtype?.trim().toLowerCase().replace(/\s+/g, '_').slice(0, 64) ||
      (canonical ? 'other' : word);
    entities.set(id, { ...entity.data, type, subtype });
  }
  const hasEntity = (id: string) => entities.has(id) || refs.has(id);
  type GroundedFact = Omit<z.infer<typeof factSchema>, 'evidenceRanges'> & {
    quotes: { start: number; end: number; text: string }[];
  };
  const lines = content.slice(chunk.sourceSpan.start, chunk.sourceSpan.end).split('\n');
  const offsets = [chunk.sourceSpan.start];
  for (const line of lines) offsets.push(offsets[offsets.length - 1]! + line.length + 1);
  const candidates: (GroundedFact | undefined)[] = parsed.facts.map((value) => {
    const fact = factSchema.safeParse(value);
    if (!fact.success) return undefined;
    const predicate = normalizePredicate(fact.data.predicate);
    if (
      !(memoryPredicates as readonly string[]).includes(predicate) ||
      !hasEntity(fact.data.subject) ||
      (fact.data.object && !hasEntity(fact.data.object)) ||
      (!fact.data.object && !fact.data.value) ||
      fact.data.evidenceRanges.some(([first, last]) => last < first || last > lines.length)
    )
      return undefined;
    const { evidenceRanges, ...fields } = fact.data;
    const quotes = evidenceRanges.map(([first, last]) => {
      const start = offsets[first - 1]!;
      const end = offsets[last - 1]! + lines[last - 1]!.length;
      return { start, end, text: content.slice(start, end) };
    });
    if (quotes.some((quote) => !quote.text.trim())) return undefined;
    // Both recovery paths need evidence in the cited lines, not just elsewhere in the chunk.
    for (const id of [fields.subject, fields.object]) {
      if (!id) continue;
      const direct = refs.get(id);
      const inferred = inferredNames.get(id);
      if (!direct && !inferred) continue;
      const names = direct ? entityAliases(direct.name) : [inferred!];
      if (
        !quotes.some(({ text }) => names.some((name) => normalizeEntityName(text).includes(name)))
      )
        return undefined;
    }
    return { ...fields, predicate, quotes };
  });
  // Identity is decided once per entity from every supporting quote in this chunk.
  const quotesOf = new Map<string, string[]>();
  for (const fact of candidates)
    for (const id of [fact?.subject, fact?.object])
      if (fact && id)
        quotesOf.set(id, [...(quotesOf.get(id) ?? []), ...fact.quotes.map((q) => q.text)]);
  for (const [id, entity] of entities) {
    const own = identity(entity, quotesOf.get(id) ?? [], memoryId);
    const reused = entity.ref ? known[Number(entity.ref.slice(1)) - 1] : undefined;
    // A reference reuses an earlier entity only for the same type; a bound identifier still wins.
    if (
      own.identity === 'local' &&
      /^k\d+$/.test(entity.ref ?? '') &&
      reused?.type === entity.type &&
      (!inferredNames.has(id) || entityAliases(reused.name).includes(inferredNames.get(id)!))
    )
      refs.set(id, { ...reused });
    else refs.set(id, { ...own, name: entity.name, type: entity.type, subtype: entity.subtype });
  }
  // Identity covers every validated field except causes, so a condition, time or quote difference
  // keeps two facts apart while an exact repeat collapses.
  const ids = candidates.map((fact) => {
    if (!fact) return undefined;
    const { causes: _causes, ...content } = fact;
    return createHash('sha256')
      .update(
        JSON.stringify([
          memoryId,
          revision,
          chunk.chunkId,
          content,
          refs.get(fact.subject)!.key,
          fact.object ? refs.get(fact.object)!.key : null,
        ]),
      )
      .digest('hex')
      .slice(0, 32);
  });
  const result: StoredMemoryFact[] = [];
  candidates.forEach((fact, index) => {
    if (!fact) return;
    const quoted = fact.quotes.map((q) => q.text).join('\n');
    // A time literal the quotes do not contain is invented; keep the fact without it.
    const literal = fact.time && quoted.includes(fact.time) ? fact.time : undefined;
    const range = literal ? resolveTimeLiteral(literal, mentionedAt?.slice(0, 10)) : undefined;
    const causes = [
      ...new Set(
        (fact.causes ?? [])
          .filter((cause) => cause < index && ids[cause] !== undefined)
          .map((cause) => ids[cause]!),
      ),
    ];
    result.push({
      factId: ids[index]!,
      chunkId: chunk.chunkId,
      statement: fact.statement,
      predicate: fact.predicate as StoredMemoryFact['predicate'],
      subject: refs.get(fact.subject)!,
      ...(fact.object ? { object: refs.get(fact.object)! } : {}),
      ...(fact.value ? { value: fact.value } : {}),
      polarity: fact.polarity,
      status: fact.status,
      ...(fact.condition ? { condition: fact.condition } : {}),
      ...(literal ? { time: { literal, ...(range ? { range } : {}) } } : {}),
      ...(mentionedAt ? { mentionedAt } : {}),
      causes,
      quotes: fact.quotes.map(({ start, end, text }) => ({ start, end, text })),
    });
  });
  return result;
}
