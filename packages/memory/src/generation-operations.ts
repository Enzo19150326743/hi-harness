import { z } from 'zod';
import {
  candidateSchema,
  projectCodes,
  type MemoryCandidate,
  type MemoryDocument,
  type MemoryGenerationC4bTargetTrace,
  type MemoryRequest,
  type MemorySource,
} from './generation-api.js';
import {
  allGroupsOwner,
  conflictDeletionThreshold,
  globalPromotionMinConfidence,
  independentSources,
  unseenMessages,
  meetsGlobalPromotionThreshold,
  isTrustedUserSource,
  initialConfidence,
  untrustedMaxConfidence,
} from './confidence.js';
import { memorySourceTimeInZone } from './generation-projection.js';
import { forgetSubject } from './generation-forget.js';
import { resolveTimeLiteral } from './time.js';

const date = z.string().nullable();
const target = z.strictObject({
  memory_path: z.string().min(1),
  type: z.enum(['conflict', 'merge']),
  global: z.boolean(),
});
const operation = z.strictObject({
  type: z.enum(['add', 'edit']),
  memory_type: candidateSchema.shape.type,
  check_scope: z.string().nullish(),
  check_source: z
    .strictObject({
      kind: z.enum(['quoted_group', 'quoted_resource', 'unresolved', 'all_groups']),
      quote: z.string().min(1),
    })
    .nullish(),
  description: z.string().trim().min(1).max(150),
  content: candidateSchema.shape.content,
  confidence: z.number().min(0.4).max(0.95),
  edit_target: z.string().min(1).nullish(),
  global: z.boolean().nullish(),
  target: z.array(target),
  occur_date: date,
  valid_to: date,
  update_time: z.string().regex(/^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/),
  title: z.string().trim().min(1).max(20),
  evidence: candidateSchema.shape.evidence,
});
const deletion = z.strictObject({
  type: z.literal('delete'),
  content: operation.shape.content,
  confidence: operation.shape.confidence,
  global: z.boolean(),
  target: z.array(target.extend({ type: z.literal('conflict') })).min(1),
  update_time: operation.shape.update_time,
});
// Read v1.18 replies without advertising the old action to new models.
const forget = z.strictObject({
  type: z.literal('forget'),
  sourceId: z.string().min(1),
  memory_path: z.string().min(1),
});
// Structured outputs require every field. Keep accepting omitted nullable
// fields from older adapters when reading add/edit operations.
export const operationsSchema = z
  .array(
    z.union([
      operation.extend({
        global: z.boolean(),
        edit_target: operation.shape.edit_target.unwrap(),
        check_scope: operation.shape.check_scope.unwrap(),
        check_source: operation.shape.check_source.unwrap(),
      }),
      deletion,
    ]),
  )
  .max(200);
const acceptedOperationItem = z.union([operation, deletion, forget]);
type Operation = z.infer<typeof operation>;
export function wikiFileName(memoryId: string): string {
  return `${memoryId.replaceAll(':', '-')}.md`;
}

const UPDATE_TIME_RE = /^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

function formatUpdateTime(raw: string): string {
  const parsed = Date.parse(raw);
  const iso = Number.isFinite(parsed) ? new Date(parsed).toISOString() : new Date().toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}

function normalizeRawOperation(raw: unknown, fallbackNow: string): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  if (typeof obj.title === 'string') {
    const trimmed = obj.title.trim();
    if (trimmed.length > 20) obj.title = trimmed.slice(0, 20).trim();
  }
  if (typeof obj.description === 'string') {
    const trimmed = obj.description.trim();
    if (trimmed.length > 150) obj.description = trimmed.slice(0, 150).trim();
  }
  if (typeof obj.confidence === 'number' && Number.isFinite(obj.confidence)) {
    obj.confidence = Math.min(0.95, Math.max(0.4, obj.confidence));
  }
  if (typeof obj.update_time === 'string' && !UPDATE_TIME_RE.test(obj.update_time)) {
    obj.update_time = formatUpdateTime(obj.update_time);
  } else if (obj.update_time === undefined && obj.type !== 'forget') {
    obj.update_time = formatUpdateTime(fallbackNow);
  }
  if (obj.edit_target === '') obj.edit_target = null;
  return obj;
}

function eligibleExistingMemories(request: MemoryRequest) {
  const existing = request.existingContext;
  if (!existing) return [];
  return existing.memories.filter(
    (m) => !existing.superseded[m.memoryId] && m.origin !== 'user' && m.applicability === 'user',
  );
}

export function operationContext(request: MemoryRequest) {
  const existing = request.existingContext;
  if (!existing) return [];
  return eligibleExistingMemories(request).map((m, index) => ({
    memory_path: `M${index + 1}`,
    memory_type: m.type,
    check_scope: m.checkScope,
    ...(m.checkGroup !== undefined
      ? {
          group_restriction:
            m.checkGroup === 'all_groups' ? 'all_groups' : m.checkGroup ? 'bound' : 'unresolved',
        }
      : {}),
    title: m.title,
    description: m.description,
    content: m.content,
    confidence: m.confidence,
    global: existing.promotedIds.includes(m.memoryId),
    // Keep full provenance in storage, not obsolete instructions in the next extraction.
    evidence: (m.checkScope && m.changes?.length ? m.evidence.slice(-1) : m.evidence).map(
      ({ sourceId, quote }) => ({ sourceId, quote }),
    ),
    occur_date: m.occurDate ?? m.occurredAt,
    valid_to: m.validToDate ?? m.validTo,
    update_time: m.updatedAt ?? m.createdAt,
  }));
}

function calendarDate(raw: string | null, anchor: string) {
  if (raw === null) return null;
  const result = resolveTimeLiteral(raw.replaceAll('|', '-'), anchor.slice(0, 10));
  if (result?.precision !== 'day') throw Error('memory_invalid_calendar_date');
  return result.from;
}

function safeBoundary(day: string | null, zone: string, end = false): string | null {
  if (!day) return null;
  try {
    return boundary(day, zone, end);
  } catch {
    return null;
  }
}

// Preserve day precision separately. The store uses local day boundaries for time filtering.
function boundary(day: string | null, zone: string, end = false) {
  if (!day) return null;
  const clock = day + (end ? 'T23:59:59.999' : 'T00:00:00.000');
  let instant = clock + 'Z';
  for (let i = 0; i < 3; i++) {
    const local = memorySourceTimeInZone(instant, zone);
    if (local.slice(0, 23) === clock) return local;
    instant = new Date(Date.parse(clock + local.slice(23))).toISOString();
  }
  throw Error('memory_invalid_local_date');
}

export function parseOperations(output: unknown, request: MemoryRequest) {
  if (!Array.isArray(output) && !(output && typeof output === 'object' && 'operations' in output))
    return undefined;
  const rawItems = Array.isArray(output)
    ? output
    : Array.isArray((output as { operations?: unknown }).operations)
      ? (output as { operations: unknown[] }).operations
      : null;
  if (!rawItems) return undefined;
  const list: z.infer<typeof acceptedOperationItem>[] = [];
  for (const rawItem of rawItems.slice(0, 200)) {
    const parsed = acceptedOperationItem.safeParse(
      normalizeRawOperation(rawItem, request.environment.now),
    );
    if (parsed.success) list.push(parsed.data);
  }
  const eligible = eligibleExistingMemories(request);
  const aliasToWikiPath = new Map<string, string>();
  eligible.forEach((m, index) => {
    const canonical = wikiFileName(m.memoryId);
    aliasToWikiPath.set(`M${index + 1}`, canonical);
    aliasToWikiPath.set(canonical, canonical);
    aliasToWikiPath.set(m.memoryId, canonical);
  });
  const resolveMemoryPath = (raw: string) => {
    const trimmed = raw.trim();
    return aliasToWikiPath.get(trimmed) ?? aliasToWikiPath.get(trimmed.toUpperCase()) ?? trimmed;
  };
  const allowed = new Set(eligible.map((m) => wikiFileName(m.memoryId)));
  const docs = new Map(request.existingContext?.memories.map((m) => [wikiFileName(m.memoryId), m]));
  const byKey = new Map<string, Operation>();
  const suggested = new Map<string, Set<string>>();
  function suggest(sourceId: string, path: string) {
    const canonical = resolveMemoryPath(path);
    const doc = docs.get(canonical);
    if (!doc || !allowed.has(canonical)) return;
    const targets = suggested.get(sourceId) ?? new Set<string>();
    targets.add(doc.memoryId);
    suggested.set(sourceId, targets);
  }
  const allSources = [...request.sessions, ...request.events];
  const memories = list.flatMap((op, index) => {
    if (op.type === 'forget') {
      suggest(op.sourceId, op.memory_path);
      return [];
    }
    if (!z.iso.date().safeParse(op.update_time.slice(0, 10)).success)
      op.update_time = formatUpdateTime(request.environment.now);
    if (op.type === 'delete') {
      // A suggestion narrows matching only. planForgetting checks the original
      // request, subject, scope and chronology before removing any document.
      const source = request.sessions.find(
        (s) => s.text.trim() === op.content.trim() && forgetSubject(s),
      );
      if (source) {
        for (const t of op.target) {
          const canonical = resolveMemoryPath(t.memory_path);
          const doc = docs.get(canonical);
          if (doc && t.global === request.existingContext!.promotedIds.includes(doc.memoryId))
            suggest(source.sourceId, canonical);
        }
      }
      return [];
    }
    const key = String(index);
    const canBeGlobal =
      op.memory_type === 'user' ||
      op.memory_type === 'reflection' ||
      op.memory_type === 'observation';
    if (!canBeGlobal) op.global = null;
    else if (op.memory_type === 'observation' && op.global === false) op.global = null;
    else if ((op.memory_type === 'user' || op.memory_type === 'reflection') && op.global == null)
      op.global = false;

    const seen = new Set<string>();
    const normalizedTargets: Operation['target'] = [];
    for (const t of op.target) {
      const canonical = resolveMemoryPath(t.memory_path);
      const prior = docs.get(canonical);
      if (!prior || !allowed.has(canonical) || seen.has(canonical)) continue;
      seen.add(canonical);
      normalizedTargets.push({
        memory_path: canonical,
        type: t.type,
        global: request.existingContext!.promotedIds.includes(prior.memoryId),
      });
    }
    op.target = normalizedTargets;

    const resolvedEditTarget = op.edit_target ? resolveMemoryPath(op.edit_target) : null;
    const edit = resolvedEditTarget ? docs.get(resolvedEditTarget) : undefined;
    if (
      op.type === 'edit' &&
      resolvedEditTarget &&
      allowed.has(resolvedEditTarget) &&
      edit &&
      edit.type === op.memory_type &&
      !op.target.some((t) => t.memory_path === resolvedEditTarget && t.type === 'conflict')
    ) {
      op.edit_target = resolvedEditTarget;
    } else {
      if (op.type === 'edit') op.type = 'add';
      op.edit_target = null;
    }

    // A group check must never become resident in the global user profile,
    // even when an organizer labels a later correction as global.
    if (
      op.memory_type === 'user' &&
      (op.check_source ||
        edit?.checkGroup !== undefined ||
        op.target.some((t) => docs.get(t.memory_path)?.checkGroup !== undefined))
    )
      op.global = false;
    byKey.set(key, op);
    const sources = allSources.filter((s) => op.evidence.some((e) => s.sourceId === e.sourceId));
    const first = sources.find((s) => s.sourceId === op.evidence[0]?.sourceId) ?? allSources[0];
    if (!first) return [];
    const zone = first.timezone ?? request.environment.timezone;
    const anchor = memorySourceTimeInZone(new Date(first.sourceTime).toISOString(), zone);
    let occurDate: string | null = null;
    let validToDate: string | null = null;
    try {
      occurDate = calendarDate(op.occur_date, anchor);
      validToDate = calendarDate(op.valid_to, anchor);
      if (occurDate && validToDate && occurDate > validToDate) {
        occurDate = null;
        validToDate = null;
      }
    } catch {
      occurDate = null;
      validToDate = null;
    }
    const candidate: MemoryCandidate & { key: string } = {
      key,
      type: op.memory_type,
      title: op.title,
      content: op.content,
      evidence: op.evidence,
      confidence: op.confidence,
      certainty:
        op.memory_type === 'reflection'
          ? 'inferred'
          : op.confidence >= 0.8
            ? 'confirmed'
            : op.memory_type === 'user' && op.confidence < 0.8
              ? 'inferred'
              : 'reported',
      applicability: 'user',
      preferenceScope: op.memory_type === 'user' ? (op.global ? 'general' : 'situational') : null,
      originalTime: op.occur_date,
      occurredAt: safeBoundary(occurDate, zone),
      validTo: safeBoundary(validToDate, zone, true),
      validFrom: null,
      uncertainty: null,
    };
    return [candidate];
  });
  const visibleIds = suggested.size ? new Set(eligible.map((m) => m.memoryId)) : undefined;
  return { memories, byKey, docs, suggested, visibleIds };
}

// A shorter literal can name the same project. A mixed title is insufficient
// evidence to transfer a binding, but also cannot remove the restriction.
function correctionScope(previous?: string, next?: string) {
  if (
    !previous ||
    !next ||
    previous.normalize('NFKC').toLowerCase() === next.normalize('NFKC').toLowerCase()
  )
    return 'same';
  const before = projectCodes(previous);
  const after = projectCodes(next);
  if (before.length === 1 && after.length === 1)
    return before[0] === after[0] ? 'same' : 'different';
  return 'ambiguous';
}

export function verifiedCheckOwner(doc: MemoryDocument) {
  const { checkGroup, inheritedCheckBinding } = doc;
  if (!checkGroup || checkGroup === 'all_groups') return;
  return doc.sources.find(
    (s) =>
      s.followupOwner &&
      (s.followupGroup === checkGroup ||
        (inheritedCheckBinding?.group === checkGroup &&
          inheritedCheckBinding.sourceId === s.sourceId)) &&
      !s.goalId &&
      isTrustedUserSource(s) &&
      s.sourceId.startsWith('message:') &&
      doc.evidence.some((e) => e.sourceId === s.sourceId && e.quote.trim()),
  )?.followupOwner;
}

// A grounded quotation may have been recovered from a different message.
// Such recovery must never change the source restriction of a check.
function checkAuthor(op: Operation, candidate: MemoryCandidate, sources: readonly MemorySource[]) {
  const phrase = op.check_source?.quote;
  const subject = op.check_scope?.trim();
  // The subject itself is not independent evidence of a source condition.
  if (
    !phrase?.trim() ||
    phrase.trim().normalize('NFKC').toLowerCase() === subject?.normalize('NFKC').toLowerCase()
  )
    return;
  const latest = Math.max(
    ...sources.filter(isTrustedUserSource).map((s) => Date.parse(s.sourceTime)),
  );
  const matches = sources.filter((source) => {
    if (
      !isTrustedUserSource(source) ||
      source.goalId ||
      !source.sourceId.startsWith('message:') ||
      Date.parse(source.sourceTime) !== latest ||
      !source.text.includes(phrase)
    )
      return false;
    const cited = (ref: MemoryCandidate['evidence'][number]) =>
      ref.sourceId === source.sourceId && ref.quote.includes(phrase);
    return (
      op.evidence.some(cited) &&
      candidate.evidence.some(cited) &&
      (!subject ||
        candidate.evidence.some(
          (ref) => ref.sourceId === source.sourceId && ref.quote.includes(subject),
        ))
    );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function planOperation(
  op: Operation,
  candidate: MemoryCandidate,
  sources: MemorySource[],
  docs: Map<string, MemoryDocument>,
  batchId: string,
  id: string,
  now: string,
  forgotten: Set<string>,
  promoted: Set<string>,
) {
  const changes: MemoryDocument[] = [];
  const removals: { memoryId: string; confidence: number }[] = [];
  const targetDetails: MemoryGenerationC4bTargetTrace[] = [];
  const trusted = sources.some(isTrustedUserSource);
  const effectiveConfidence = trusted
    ? op.confidence
    : Math.min(op.confidence, untrustedMaxConfidence);
  function qualifiesForPromotion(evidence: MemorySource[], confidence: number) {
    return trusted && op.global === true && meetsGlobalPromotionThreshold(evidence, confidence);
  }
  const effectiveGlobal =
    op.global == null || (!trusted && op.memory_type === 'observation')
      ? null
      : qualifiesForPromotion(sources, effectiveConfidence);
  const effectiveCertainty =
    !trusted && candidate.certainty === 'confirmed'
      ? op.memory_type === 'user' || op.memory_type === 'reflection'
        ? 'inferred'
        : 'reported'
      : candidate.certainty;
  const effectivePreferenceScope =
    op.memory_type === 'user' ? (effectiveGlobal ? 'general' : 'situational') : null;

  const result: MemoryDocument = {
    ...candidate,
    confidence: effectiveConfidence,
    certainty: effectiveCertainty,
    preferenceScope: effectivePreferenceScope,
    memoryId: id,
    batchId,
    createdAt: now,
    origin: 'memory-compress',
    sources,
    description: op.description,
    initialConfidence: effectiveConfidence,
    updateTime: op.update_time,
    occurDate: candidate.occurredAt?.slice(0, 10) ?? null,
    validToDate: candidate.validTo?.slice(0, 10) ?? null,
    ...(effectiveGlobal == null ? {} : { global: effectiveGlobal }),
  };
  // A bad or missing scope disables proactive reuse without losing the memory.
  const scope = op.check_scope?.trim();
  if (
    scope &&
    scope.length >= 2 &&
    scope.length <= 48 &&
    trusted &&
    op.memory_type === 'user' &&
    op.global === false &&
    candidate.evidence.some(({ quote }) => quote.includes(scope))
  )
    result.checkScope = scope;
  // The host supplies the group ID. The model cites the author's condition.
  const author = checkAuthor(op, candidate, sources);
  if (op.check_source && op.memory_type === 'user' && op.global === false) {
    const { kind } = op.check_source;
    const key = author?.followupGroup;
    const resource = key?.includes(':');
    result.checkGroup =
      kind === 'all_groups' && author && allGroupsOwner(sources)
        ? 'all_groups'
        : key && kind === (resource ? 'quoted_resource' : 'quoted_group')
          ? key
          : null;
  } else if (
    result.checkScope &&
    op.check_source === undefined &&
    sources.some((s) => s.followupGroup !== undefined)
  ) {
    // A legacy organizer cannot distinguish a scoped reply from an ordinary one.
    result.checkGroup = null;
  }
  const targets = [...op.target];
  if (op.edit_target && !targets.some((t) => t.memory_path === op.edit_target))
    targets.push({
      memory_path: op.edit_target,
      type: 'merge',
      global: promoted.has(docs.get(op.edit_target)!.memoryId),
    });
  let appliedMerge = false;
  let skippedUntrustedTarget = false;
  const editTargetConflicted = Boolean(
    op.edit_target &&
      targets.some((t) => t.memory_path === op.edit_target && t.type === 'conflict'),
  );
  let obsolete = false;
  let inheritedGroup: string | null | undefined;
  let inheritedOwner: string | undefined;
  for (const t of targets) {
    const old = docs.get(t.memory_path)!;
    if (forgotten.has(old.memoryId)) continue;
    if ((promoted.has(old.memoryId) || old.type === 'user') && !trusted) {
      skippedUntrustedTarget = true;
      continue;
    }
    const merge = t.type === 'merge';
    if (merge) appliedMerge = true;
    const edit = merge && t.memory_path === op.edit_target;
    const latest = Math.max(...old.sources.map((s) => Date.parse(s.sourceTime)));
    const fresh = independentSources(old, sources);
    // External timestamps cannot make a stale or replayed user citation current.
    const hasCurrentSource = fresh.some(
      (source) =>
        (!trusted || isTrustedUserSource(source)) && Date.parse(source.sourceTime) >= latest,
    );
    let restored = false;
    // A user can switch back to an earlier value verbatim. Record the new
    // message for ordering, but do not count its text as independent support.
    if (!hasCurrentSource && edit && old.type === 'user' && old.content !== candidate.content) {
      const repeated = unseenMessages(old, sources).filter(
        (s) =>
          isTrustedUserSource(s) &&
          Date.parse(s.sourceTime) > latest &&
          !old.sources.some(
            (prior) =>
              Date.parse(prior.sourceTime) === latest && prior.text.trim() === s.text.trim(),
          ),
      );
      restored = repeated.length > 0;
      fresh.push(...repeated);
    }
    const isNewer = hasCurrentSource || restored;
    const prior = old.confidence ?? old.initialConfidence ?? initialConfidence(old);
    // The group restriction survives either side of the deletion threshold.
    if (isNewer && !merge && old.checkGroup !== undefined) {
      const relation = correctionScope(old.checkScope, result.checkScope);
      if (relation !== 'different') {
        const owner = verifiedCheckOwner(old);
        if (
          relation === 'ambiguous' ||
          (inheritedGroup !== undefined && old.checkGroup !== inheritedGroup) ||
          (inheritedOwner && owner && owner !== inheritedOwner)
        ) {
          inheritedGroup = null;
        } else {
          inheritedGroup = old.checkGroup;
          inheritedOwner ??= owner;
        }
      }
    }
    if (!isNewer) {
      // The very same sentence can point at a new group when quoted in a new
      // reply. Record the changed binding without counting extra support.
      const moved = !!(
        author &&
        t.type === 'merge' &&
        t.memory_path === op.edit_target &&
        result.checkScope &&
        old.checkScope === result.checkScope &&
        old.sources.some((s) => s.text.trim() === author.text.trim()) &&
        result.checkGroup &&
        old.checkGroup !== result.checkGroup &&
        author.followupGroup === result.checkGroup &&
        Date.parse(author.sourceTime) > latest &&
        old.sources.every(
          (s) =>
            s.sourceId !== author.sourceId &&
            (!author.sourceRef || s.sourceRef !== author.sourceRef),
        )
      );
      if (moved && author && result.checkGroup) {
        changes.push({
          ...old,
          updatedAt: now,
          checkGroup: result.checkGroup,
          sources: [...old.sources, author],
          evidence: [
            ...old.evidence,
            ...candidate.evidence.filter((e) => e.sourceId === author.sourceId),
          ],
        });
      }
      if (t.type === 'conflict') obsolete = true;
      targetDetails.push({
        targetMemoryId: old.memoryId,
        relation: t.type,
        priorConfidence: prior,
        afterConfidence: prior,
        deletedByThreshold: false,
        isNewer: moved,
        obsolete: t.type === 'conflict',
      });
      continue;
    }
    const confidence = restored
      ? prior
      : merge
        ? prior + effectiveConfidence * (1 - prior)
        : prior * (1 - effectiveConfidence);
    if (!merge && confidence < conflictDeletionThreshold) {
      // A direct correction replaces an existing profile entry without a second mention.
      if (
        op.global &&
        trusted &&
        effectiveConfidence >= globalPromotionMinConfidence &&
        promoted.has(old.memoryId)
      ) {
        result.global = true;
        if (result.type === 'user') result.preferenceScope = 'general';
      }
      removals.push({ memoryId: old.memoryId, confidence });
      targetDetails.push({
        targetMemoryId: old.memoryId,
        relation: t.type,
        priorConfidence: prior,
        afterConfidence: confidence,
        deletedByThreshold: true,
        isNewer: true,
        obsolete: false,
      });
      continue;
    }
    targetDetails.push({
      targetMemoryId: old.memoryId,
      relation: t.type,
      priorConfidence: prior,
      afterConfidence: confidence,
      deletedByThreshold: false,
      isNewer: true,
      obsolete: false,
    });
    const change: MemoryDocument = {
      ...old,
      ...(edit
        ? {
            ...result,
            memoryId: old.memoryId,
            batchId: old.batchId,
            createdAt: old.createdAt,
            initialConfidence: old.initialConfidence ?? prior,
            changes: [
              ...(old.changes ?? []).slice(-4),
              { at: now, previousTitle: old.title, previousContent: old.content.slice(0, 1200) },
            ],
          }
        : {}),
      updatedAt: now,
      updateTime: op.update_time,
      confidence,
      sources: [...old.sources, ...fresh],
      evidence: [
        ...old.evidence,
        ...candidate.evidence.filter((e) => fresh.some((s) => s.sourceId === e.sourceId)),
      ],
    };
    if (
      edit &&
      old.checkGroup !== undefined &&
      author &&
      (!fresh.some((s) => s.sourceId === author.sourceId) ||
        Date.parse(author.sourceTime) <= latest)
    )
      change.checkGroup = old.checkGroup;
    if (edit && op.global == null) delete change.global;
    if (edit && op.global) {
      change.global = qualifiesForPromotion(change.sources, confidence);
      if (change.type === 'user')
        change.preferenceScope = change.global ? 'general' : 'situational';
    }
    if (!merge && promoted.has(old.memoryId)) {
      change.global = false;
      if (change.type === 'user') change.preferenceScope = 'situational';
    }
    if (change.checkGroup !== undefined) {
      change.global = false;
      change.preferenceScope = 'situational';
    }
    if (edit || !merge) delete change.automaticPreference;
    if (!merge || (edit && !result.checkScope)) delete change.checkScope;
    changes.push(change);
  }
  if (obsolete) return { changes: [], removals: [], addition: undefined, targetDetails };
  if (result.type === 'user' && result.checkGroup === undefined && inheritedGroup !== undefined) {
    result.checkGroup = inheritedGroup;
    if (inheritedGroup && inheritedOwner) {
      // A correction may quote another room. Preserve that locator verbatim,
      // and tie the inherited restriction to the correcting author's evidence.
      if (
        sources.some(
          (s) => s.followupOwner !== inheritedOwner || s.goalId || !isTrustedUserSource(s),
        )
      ) {
        result.checkGroup = null;
      } else {
        const ref = result.evidence.find(
          (e) => e.quote.trim() && sources.some((s) => s.sourceId === e.sourceId),
        );
        if (ref) result.inheritedCheckBinding = { group: inheritedGroup, sourceId: ref.sourceId };
      }
    }
  }
  return {
    changes,
    removals,
    addition:
      (op.type === 'add' || editTargetConflicted || skippedUntrustedTarget) && !appliedMerge
        ? result
        : undefined,
    targetDetails,
  };
}
