export type CodexOAuthRequest =
  | { action: 'start' }
  | { action: 'complete'; flowId: string; answer: string }
  | { action: 'cancel'; flowId: string };
export type CodexOAuthResult =
  | { phase: 'waiting'; flowId: string; url: string }
  | { phase: 'signedIn' | 'cancelled' }
  | { phase: 'invalid'; reason: 'format' | 'state' }
  | {
      phase: 'failed';
      error:
        | 'codex_oauth_port_busy'
        | 'busy'
        | 'expired'
        | 'unverified'
        | 'network'
        | 'denied'
        | 'rate'
        | 'code'
        | 'exchange'
        | 'start';
    };

function single(url: URL, key: string) {
  const values = url.searchParams.getAll(key);
  return values.length === 1 ? values[0] : undefined;
}
const unsafe = /[\s#\\\p{Cc}]|%(?![a-f\d]{2})/iu;
export function codexAuthorization(link: string) {
  if (
    link.length > 16384 ||
    unsafe.test(link) ||
    !link.startsWith('https://auth.openai.com/oauth/authorize?')
  )
    return;
  const url = new URL(link),
    state = single(url, 'state'),
    redirect = single(url, 'redirect_uri');
  if (
    !state ||
    !/^[\w.~=-]{1,512}$/.test(state) ||
    !redirect ||
    !/^http:\/\/(?:localhost|127\.0\.0\.1):1455\/auth\/callback$/.test(redirect) ||
    single(url, 'response_type') !== 'code' ||
    single(url, 'code_challenge_method') !== 'S256' ||
    !single(url, 'code_challenge')
  )
    return;
  return { state, port: Number(new URL(redirect).port) };
}
export function codexAuthorizationCode(
  raw: string,
  state: string,
): { code: string } | { reason: 'format' | 'state' } {
  const bad = { reason: 'format' } as const;
  const input = raw.trim();
  if (raw.length > 16384 || unsafe.test(input) || /\p{Cc}/u.test(raw)) return bad;
  let code: string | undefined;
  if (/^http:\/\/(?:localhost|127\.0\.0\.1):1455\/auth\/callback\?/.test(input)) {
    const url = new URL(input);
    if (single(url, 'state') !== state) return { reason: 'state' };
    if (url.searchParams.has('error')) return bad;
    code = single(url, 'code');
  } else if (input.startsWith('code=')) {
    if (input.includes('&')) return bad;
    code = new URLSearchParams(input).get('code') ?? undefined;
  } else code = input;
  return code && /^[a-zA-Z0-9._~+-]{1,4096}={0,2}$/.test(code) ? { code } : bad;
}
