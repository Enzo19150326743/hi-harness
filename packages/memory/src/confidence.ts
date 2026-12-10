import type { MemoryCandidate, MemoryDocument, MemorySource } from './generation-api.js';

// Apply only after independent, current evidence contradicts an existing memory.
export const conflictDeletionThreshold = 0.3;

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

export function independentSources(previous: MemoryDocument, sources: readonly MemorySource[]) {
  const seen = new Set(previous.sources.flatMap((s) => [s.sourceId, s.sourceRef, s.text.trim()]));
  return sources.filter(
    (s) =>
      !seen.has(s.sourceId) && (!s.sourceRef || !seen.has(s.sourceRef)) && !seen.has(s.text.trim()),
  );
}
