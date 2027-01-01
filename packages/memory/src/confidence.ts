import type { MemoryCandidate, MemoryDocument, MemorySource } from './generation-api.js';

// Apply only after independent, current evidence contradicts an existing memory.
export const conflictDeletionThreshold = 0.3;

// Untrusted sources (external events, third-party quotes, or non-preference-eligible messages)
// are capped below direct user confirmation (0.8-0.95) so they degrade confidence instead of failing a batch.
export const untrustedMaxConfidence = 0.75;

// Older stored records retain neutral ranking. Clamp only newly extracted claims.
export function initialConfidence(candidate: MemoryCandidate): number {
  const [lo, hi] =
    candidate.certainty === 'confirmed'
      ? ([0.8, 0.95] as const)
      : candidate.certainty === 'reported'
        ? ([0.6, 0.7] as const)
        : ([0.5, 0.59] as const);
  return Math.max(lo, Math.min(hi, candidate.confidence ?? (lo + hi) / 2));
}

// The adjudicator estimates how much new information the evidence adds.
// The organizer estimates how reliable that evidence is. Apply each only once.
export function updateConfidence(
  current: number,
  evidence: MemoryCandidate,
  strength: number,
  relation: 'support' | 'contradict',
) {
  const weight = strength * initialConfidence(evidence);
  return relation === 'contradict' ? current * (1 - weight) : current + weight * (1 - current);
}

export const globalPromotionMinConfidence = 0.85;
export const globalPromotionMinEvidenceCount = 2;

export function isTrustedUserSource(source: MemorySource) {
  return (
    source.role === 'user' && source.origin === 'session' && source.preferenceEligible === true
  );
}

/** Only direct Main evidence can authorize automatic reuse across groups. */
export function allGroupsOwner(sources: readonly MemorySource[]) {
  const owner = sources[0]?.followupOwner;
  if (
    owner &&
    sources.every(
      (s) =>
        s.followupOwner === owner &&
        !s.goalId &&
        s.sourceId.startsWith('message:') &&
        isTrustedUserSource(s),
    )
  )
    return owner;
}

function sourceKeys(source: MemorySource) {
  const keys = [source.sourceId, source.text.trim()];
  if (source.sourceRef) keys.push(source.sourceRef);
  return keys;
}

export function independentTrustedSourceCount(sources: readonly MemorySource[]) {
  const seen = new Set<string>();
  let count = 0;
  for (const source of sources) {
    if (!isTrustedUserSource(source)) continue;
    const keys = sourceKeys(source);
    if (!keys.some((key) => seen.has(key))) count++;
    for (const key of keys) seen.add(key);
  }
  return count;
}

export function meetsGlobalPromotionThreshold(
  sources: readonly MemorySource[],
  confidence: number,
) {
  return (
    confidence >= globalPromotionMinConfidence &&
    independentTrustedSourceCount(sources) >= globalPromotionMinEvidenceCount
  );
}

export function independentSources(previous: MemoryDocument, sources: readonly MemorySource[]) {
  const seen = new Set(previous.sources.flatMap(sourceKeys));
  return sources.filter((source) => !sourceKeys(source).some((key) => seen.has(key)));
}

export function unseenMessages(previous: MemoryDocument, sources: readonly MemorySource[]) {
  const seen = new Set(previous.sources.flatMap((s) => [s.sourceId, s.sourceRef]));
  return sources.filter((s) => !seen.has(s.sourceId) && (!s.sourceRef || !seen.has(s.sourceRef)));
}
