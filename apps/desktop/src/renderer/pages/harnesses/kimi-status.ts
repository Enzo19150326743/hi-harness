export const KIMI_LOGIN_COMMAND = 'kimi login';
export const KIMI_DOCS_URL =
  'https://moonshotai.github.io/kimi-code/en/guides/getting-started.html';

export type KimiUnavailableKind = 'auth' | 'missing_cli' | 'unavailable';

/**
 * Map a Runtime-supplied profile unavailability reason into a closed UI category
 * without exposing raw internal errors or misclassifying generic failures as auth errors.
 */
export function classifyKimiUnavailable(reason?: string): KimiUnavailableKind {
  if (!reason) return 'unavailable';
  const normalized = reason.toLowerCase();
  if (
    normalized.includes('model_authorization_failed') ||
    normalized.includes('kimi login') ||
    normalized.includes('authentication required')
  ) {
    return 'auth';
  }
  if (
    normalized.includes('harness_cli_missing') ||
    normalized.includes('no usable kimi code cli')
  ) {
    return 'missing_cli';
  }
  return 'unavailable';
}
