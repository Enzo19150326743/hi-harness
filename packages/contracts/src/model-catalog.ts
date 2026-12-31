import { ApplicationError } from './errors.js';
import type { ModelCatalogEntry } from './model.js';

function catalogText(value: unknown): string | undefined {
  if (typeof value !== 'string') return;
  const text = value.trim();
  if (text && text.length <= 256 && !/[\u0000-\u001f\u007f]/.test(text)) return text;
}

/** Normalize OpenAI and Codex model lists without leaking provider metadata. */
export function parseModelCatalog(payload: unknown): ModelCatalogEntry[] {
  const invalid = () => new ApplicationError('unavailable', 'Invalid model catalog');
  if (!payload || typeof payload !== 'object') throw invalid();
  const standard = 'data' in payload;
  const entries = standard ? payload.data : 'models' in payload ? payload.models : undefined;
  if (!Array.isArray(entries)) throw invalid();

  const names = new Map<string, string>();
  for (const entry of entries) {
    if (standard && typeof entry?.id !== 'string') throw invalid();
    const id = catalogText(standard ? entry.id : entry?.slug);
    if (!id) continue;
    // A later duplicate may supply the first useful display name.
    if (!names.has(id) || names.get(id) === id)
      names.set(id, catalogText(entry.display_name) ?? id);
  }
  if (entries.length && !names.size) throw invalid();
  return [...names.keys()].sort().map((id) => ({ id, name: names.get(id)! }));
}
