import { Button } from '@heroui/react/button';
import { Input } from '@heroui/react/input';
import { useEffect, useRef, useState } from 'react';
import {
  agyLoginAnswer,
  agyLoginLink,
  type AntigravityLoginRequest as Request,
  type AntigravityLoginResult as Result,
  type NativeCliSetupStatus,
} from '@hi-harness/contracts';
import { desktopBridge, windowsHost } from '../../host/desktop-bridge.js';
import { desktopIdentity } from '../../host/account-client.js';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { CliCode } from '../../ui/cli-code.js';

const messages = {
  signedIn: 'settings.harnessSettings.cliSignedIn',
  required: 'settings.harnessSettings.cliRequired',
  unverified: 'settings.harnessSettings.cliRetry',
  failed: 'settings.harnessSettings.cliFailed',
  expired: 'settings.harnessSettings.cliExpired',
  busy: 'settings.harnessSettings.cliBusy',
  waiting: 'settings.harnessSettings.cliSteps',
  verifying: 'settings.harnessSettings.cliVerifying',
  invalid: 'settings.harnessSettings.cliInvalid',
  cancelled: 'settings.harnessSettings.geminiLoginUnverified',
} as const;
const cancel = (flowId: string) =>
  client.antigravityLogin({ action: 'cancel', flowId }).catch(() => undefined);

export function AntigravityLogin({
  setup,
  onSignedIn,
  disabled,
}: {
  onSignedIn(): void;
  setup: NativeCliSetupStatus;
  disabled: boolean;
}) {
  const [outcome, setResult] = useState<Result>();
  const result: Result | undefined =
    outcome ?? (setup.cliLogin ? { phase: setup.cliLogin } : undefined);
  const [busy, setBusy] = useState<Request['action']>();
  const [answer, setAnswer] = useState('');
  const [invalid, setInvalid] = useState<'format' | 'state'>();
  const [copied, setCopied] = useState<boolean>();
  const current = useRef<string | undefined>(undefined);
  const sequence = useRef(0);
  const loginButton = useRef<HTMLButtonElement>(null);
  const loginLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (busy) return;
    if (result?.phase === 'waiting') {
      const link = loginLink.current;
      link?.focus();
      link?.closest('.remote-setup .cr-section')?.scrollIntoView({ block: 'nearest' });
    }
    if (result?.phase === 'cancelled') loginButton.current?.focus();
  }, [result?.phase, busy]);
  const waiting = result?.phase === 'waiting' ? result : undefined;
  function validAnswer(value: string) {
    if (!waiting) return false;
    const parsed = agyLoginAnswer(value, new URL(waiting.url).searchParams.get('state'));
    if ('reason' in parsed) {
      setInvalid(parsed.reason);
      return false;
    }
    return true;
  }
  const canLogin =
    (!setup.localRuntime && !result) ||
    (result && ['required', 'failed', 'expired', 'cancelled'].includes(result.phase));
  const command = setup.commandHint || 'agy acp --login';
  useEffect(
    () => () => {
      sequence.current++;
      if (current.current) void cancel(current.current);
    },
    [],
  );
  useEffect(() => {
    if (!waiting || busy) return;
    let live = true;
    let failures = 0;
    async function poll(flowId: string) {
      const next = await client
        .antigravityLogin({ action: 'status', flowId })
        .catch(() => undefined);
      if (!live) return;
      failures = next ? 0 : failures + 1;
      if (failures >= 3 || (next && next.phase !== 'waiting' && next.phase !== 'verifying')) {
        if (!next) void cancel(flowId);
        current.current = undefined;
        setAnswer('');
        if (next?.phase === 'signedIn') onSignedIn();
        setResult(next ?? { phase: 'unverified' });
        return;
      }
      timer = setTimeout(() => void poll(flowId), 5000);
    }
    let timer = setTimeout(() => void poll(waiting.flowId), 5000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [waiting, busy]);
  async function run(input: Request) {
    if (!setup.canManage || (input.action !== 'cancel' && (disabled || busy))) return;
    const id = ++sequence.current;
    setCopied(undefined);
    setInvalid(undefined);
    setBusy(input.action);
    if (input.action === 'complete' || input.action === 'cancel') setAnswer('');
    try {
      const next = await client.antigravityLogin(input);
      if (id !== sequence.current) {
        if (next.phase === 'waiting') void cancel(next.flowId);
        return;
      }
      if (next.phase === 'invalid') {
        setInvalid(next.reason ?? 'format');
        return;
      }
      if (next.phase === 'waiting' && agyLoginLink(next.url) !== next.url) {
        void cancel(next.flowId);
        setResult({ phase: 'failed' });
        return;
      }
      current.current = next.phase === 'waiting' ? next.flowId : undefined;
      setResult(next);
      if (next.phase === 'signedIn') onSignedIn();
    } catch {
      if (id === sequence.current) {
        if (current.current) void cancel(current.current);
        current.current = undefined;
        setResult({ phase: 'unverified' });
      }
    } finally {
      if (id === sequence.current) setBusy(undefined);
    }
  }
  async function copy(value: string) {
    try {
      const bridge = desktopBridge();
      if (bridge)
        await bridge.postMessage({ method: 'copyText', text: value, identity: desktopIdentity() });
      else await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  const label =
    busy === 'complete'
      ? 'settings.harnessSettings.cliVerifying'
      : busy
        ? 'settings.harnessSettings.loading'
        : result
          ? messages[result.phase]
          : 'settings.harnessSettings.geminiLoginUnverified';
  return (
    <>
      <div className="cr-row">
        <p role="status" className="cr-copy">
          {t(label)}
        </p>
        {setup.canManage && !waiting && (
          <>
            <Button
              size="sm"
              variant="secondary"
              type="button"
              isDisabled={disabled || !!busy}
              onPress={() => void run({ action: 'check' })}
            >
              {t('settings.harnessSettings.cliCheck')}
            </Button>
            {canLogin && (
              <Button
                ref={loginButton}
                size="sm"
                type="button"
                isDisabled={disabled || !!busy}
                onPress={() => void run({ action: 'start' })}
              >
                {t('settings.harnessSettings.cliLogin')}
              </Button>
            )}
          </>
        )}
      </div>
      {waiting && setup.canManage && (
        <>
          {!busy && (
            <>
              <div className="agy-login-step">
                <span>
                  1.
                  {/* Native hosts route user-activated, same-frame links to the system browser. */}
                  <a
                    className="pill"
                    ref={loginLink}
                    href={waiting.url}
                    target={desktopBridge() || windowsHost() ? '_self' : '_blank'}
                    rel="noopener noreferrer"
                  >
                    {t('settings.harnessSettings.cliOpen')}
                  </a>
                </span>
                <Button
                  size="sm"
                  type="button"
                  variant="secondary"
                  onPress={() => void copy(waiting.url)}
                >
                  {t(
                    copied ? 'desktop.referencePreview.copied' : 'settings.harnessSettings.cliLink',
                  )}
                </Button>
              </div>
              <p className="agy-login-paste">2. {t('settings.harnessSettings.cliPaste')}</p>
              <Input
                aria-invalid={!!invalid}
                aria-label={t('settings.harnessSettings.cliPaste')}
                variant="secondary"
                fullWidth
                type="password"
                autoComplete="off"
                value={answer}
                onPaste={(e) => {
                  if (!validAnswer(e.clipboardData.getData('text'))) {
                    e.preventDefault();
                    setAnswer('');
                  }
                }}
                onChange={(e) => {
                  setAnswer(e.target.value);
                  setInvalid(undefined);
                }}
              />
              {invalid && (
                <p className="agy-login-error" role="alert">
                  {t(
                    invalid === 'state'
                      ? 'settings.harnessSettings.cliStateMismatch'
                      : 'settings.harnessSettings.cliInvalid',
                  )}
                </p>
              )}
            </>
          )}
          <div className="cr-row">
            {!busy && (
              <Button
                size="sm"
                type="button"
                isDisabled={disabled || !answer}
                onPress={() => {
                  if (validAnswer(answer))
                    void run({ action: 'complete', flowId: waiting.flowId, answer });
                }}
              >
                {t('settings.harnessSettings.cliSubmit')}
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              type="button"
              isDisabled={busy === 'cancel'}
              onPress={() => void run({ action: 'cancel', flowId: waiting.flowId })}
            >
              {t('settings.harnessSettings.cliCancel')}
            </Button>
          </div>
        </>
      )}
      {!busy && canLogin && (
        <details>
          <summary>{t('settings.remote.command')}</summary>
          <p>{t('settings.harnessSettings.cliHost')}</p>
          <div className="cr-row">
            <div className="cr-copy">
              <CliCode>{command}</CliCode>
            </div>
            <Button size="sm" variant="secondary" type="button" onPress={() => void copy(command)}>
              {t(copied ? 'desktop.referencePreview.copied' : 'settings.harnessSettings.cliCopy')}
            </Button>
          </div>
        </details>
      )}
      {result?.phase === 'signedIn' && result.refreshFailed && (
        <p role="alert">{t('settings.harnessSettings.cliRefreshFailed')}</p>
      )}
      {copied === false && <p role="alert">{t('desktop.decisionRequest.copyFailed')}</p>}
    </>
  );
}
