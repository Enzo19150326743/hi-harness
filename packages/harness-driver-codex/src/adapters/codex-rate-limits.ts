import { z } from 'zod';
import type { HarnessRateLimit } from '@hi-harness/harness-adapter/driver';

const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive().nullish(),
  resetsAt: z.number().int().positive().nullish(),
});
const bucket = z.object({
  limitId: z.string().nullish(),
  limitName: z.string().nullish(),
  primary: z.unknown(),
  secondary: z.unknown(),
});
const response = z.object({
  rateLimits: z.unknown(),
  rateLimitsByLimitId: z.record(z.string(), z.unknown()).nullish(),
});

export function codexRateLimits(value: unknown): HarnessRateLimit[] {
  const parsed = response.safeParse(value);
  if (!parsed.success) return [];
  const { rateLimits, rateLimitsByLimitId } = parsed.data;
  // Older app servers only provide the default bucket. Newer ones may also
  // mirror it in the map alongside separately metered models.
  const buckets = new Map(Object.entries(rateLimitsByLimitId ?? {}));
  const fallback = bucket.safeParse(rateLimits);
  if (fallback.success) {
    const key = fallback.data.limitId ?? 'codex';
    if (!buckets.has(key)) buckets.set(key, fallback.data);
  }
  const limits: HarnessRateLimit[] = [];
  for (const [key, raw] of buckets) {
    const entry = bucket.safeParse(raw);
    if (!entry.success) continue;
    const name = entry.data.limitName?.trim() || (key === 'codex' ? '' : key);
    for (const limit of [entry.data.primary, entry.data.secondary]) {
      const window = windowSchema.safeParse(limit);
      if (!window.success) continue;
      const { usedPercent, windowDurationMins, resetsAt } = window.data;
      limits.push({
        ...(name && { name }),
        remainingPercent: 100 - usedPercent,
        ...(windowDurationMins && { windowMinutes: windowDurationMins }),
        ...(resetsAt && { resetsAt }),
      });
    }
  }
  return limits;
}
