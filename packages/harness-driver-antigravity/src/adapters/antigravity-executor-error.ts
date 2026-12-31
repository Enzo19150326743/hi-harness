const message = 'failed to construct executor: plan model not specified';
const fullMessage = message + '; you must specify a valid model';

function unwrapAntigravityWarningFrame(text: string): string | undefined {
  if (/\r?\n[ \t]*\r?\n/.test(text)) return undefined;
  return /^\r?\n⚠ ([^\r\n]+)\r?\n$/.exec(text)?.[1];
}

const networkNotice = 'There was a network issue connecting to the server, please try again.';

// agy already retried the request. Replaying the prompt could repeat tool effects.
export function networkFailure(text: string): string | undefined {
  return unwrapAntigravityWarningFrame(text) === networkNotice ? networkNotice : undefined;
}

export const missingPlanModel = {
  message: fullMessage,
  matches(text: string): boolean {
    const body =
      unwrapAntigravityWarningFrame(text) ?? text.replace(/^⚠ /, '').replace(/\r?\n$/, '');
    return body === message || body === fullMessage;
  },
  isPrefix(text: string): boolean {
    const candidate = text.trimStart();
    if ('⚠ '.startsWith(candidate)) return true;
    const body = candidate.replace(/^⚠ /, '');
    return (
      fullMessage.startsWith(body) ||
      body === fullMessage + '\r' ||
      body === message + '\r' ||
      this.matches(text)
    );
  },
};

export function isStaleModelError(text: string, requested: string): boolean {
  const id = /(?:^|:\s*)Unknown model ID:\s*(\S+)$/.exec(text.trim())?.[1]?.replace(/\.$/, '');
  if (
    !id ||
    !requested ||
    id.startsWith('MODEL_PLACEHOLDER_') ||
    requested.startsWith('MODEL_PLACEHOLDER_')
  )
    return false;
  return (
    id === requested ||
    (id.startsWith(requested) &&
      /^[-:](?:off|none|minimal|low|medium|high|xhigh|max|ultra)$/.test(id.slice(requested.length)))
  );
}
