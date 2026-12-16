import type { HarnessModel } from './api.js';

const DEFAULT_GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com';

function isChatGeminiModelId(id: string): boolean {
  if (!/^gemini-[a-zA-Z0-9._-]+$/.test(id)) return false;
  if (
    /-(?:tts|image|transcribe|robotics|computer-use|embedding|customtools|latest)(?:-|$)/i.test(id)
  )
    return false;
  if (/(?:nano-banana|omni|aqa|bisect)/i.test(id)) return false;
  return true;
}

export async function fetchGeminiApiModels(
  apiKey?: string,
  baseUrl?: string,
): Promise<{ models: HarnessModel[]; cacheable: boolean }> {
  const key = apiKey?.trim();
  if (!key) return { models: [], cacheable: true };
  const discovered = new Map<string, HarnessModel>();
  const result = (complete: boolean) => ({
    models: [...discovered.values()],
    cacheable: complete && discovered.size > 0,
  });
  const origin = (baseUrl?.trim() || DEFAULT_GEMINI_API_BASE_URL).replace(/\/+$/, '');
  try {
    const url = new URL(`${origin}/v1beta/models?pageSize=200`);
    const signal = AbortSignal.timeout(5_000);
    const tokens = new Set<string>();
    while (true) {
      const response = await fetch(url, {
        headers: { 'x-goog-api-key': key },
        redirect: 'error',
        signal,
      });
      if (!response.ok) return result(false);
      const payload = (await response.json()) as {
        models?: {
          name?: string;
          displayName?: string;
          description?: string;
          supportedGenerationMethods?: string[];
        }[];
        nextPageToken?: string;
      };
      if (!Array.isArray(payload.models)) return result(false);
      for (const entry of payload.models) {
        if (!entry) continue;
        const methods = entry.supportedGenerationMethods;
        if (!Array.isArray(methods) || !methods.includes('generateContent')) continue;
        const rawName = typeof entry.name === 'string' ? entry.name.trim() : '';
        const id = rawName.replace(/^models\//, '');
        if (!id || !isChatGeminiModelId(id)) continue;
        const name = typeof entry.displayName === 'string' ? entry.displayName.trim() : '';
        const description =
          (typeof entry.description === 'string' && entry.description.trim()) || name;
        discovered.set(id, {
          id,
          name: name || id,
          source: 'native',
          ...(description ? { description } : {}),
        });
      }
      const token = payload.nextPageToken;
      if (token === undefined || token === '') return result(true);
      if (typeof token !== 'string' || tokens.has(token)) return result(false);
      tokens.add(token);
      url.searchParams.set('pageToken', token);
    }
  } catch {
    return result(false);
  }
}
