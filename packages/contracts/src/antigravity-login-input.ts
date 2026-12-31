const callback = 'https://antigravity.google/oauth-callback';
const unsafe = /[\p{Cc}\u2028\u2029]/u;

function single(url: URL, name: string) {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}
export function agyLoginLink(line: string): string | null {
  const link = line.trim();
  if (
    link.length > 16384 ||
    !/^https:\/\/accounts\.google\.com\/o\/oauth2\/(?:v2\/)?auth\?/.test(link) ||
    /[\s#\\]/.test(link) ||
    unsafe.test(link)
  )
    return null;
  const url = new URL(link);
  const state = single(url, 'state');
  return single(url, 'response_type') === 'code' &&
    single(url, 'redirect_uri') === callback &&
    state &&
    state.length <= 512 &&
    !/\s/.test(state) &&
    !unsafe.test(state)
    ? link
    : null;
}

export function agyLoginAnswer(
  pasted: string,
  expectedState: string | null,
): { answer: string } | { reason: 'format' | 'state' } {
  const invalid = { reason: 'format' } as const;
  if (pasted.length > 16384 || unsafe.test(pasted)) return invalid;
  const answer = pasted.trim();
  if (!answer || /\s/.test(answer)) return invalid;
  if (!answer.startsWith(callback + '?'))
    return /^[a-zA-Z0-9_./~+-]+$/.test(answer) && !answer.startsWith('//') ? { answer } : invalid;
  if (/[\\#]/.test(answer)) return invalid;
  const url = new URL(answer);
  const code = single(url, 'code');
  if (!code || /\s/.test(code) || unsafe.test(code)) return invalid;
  if (!expectedState || single(url, 'state') !== expectedState) return { reason: 'state' };
  return { answer };
}
