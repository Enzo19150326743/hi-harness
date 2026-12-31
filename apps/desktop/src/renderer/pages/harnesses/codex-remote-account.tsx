import { isCodexSignedIn } from './codex-status.js';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@heroui/react/button';
import { Input } from '@heroui/react/input';
import {
  codexAuthorization,
  codexAuthorizationCode,
  type CodexOAuthRequest,
  type CodexOAuthResult,
} from '@hi-harness/contracts';
import { client, gatewayRequest } from '../../host/chat-client.js';
import { desktopIdentity } from '../../host/account-client.js';
import { desktopBridge, windowsHost } from '../../host/desktop-bridge.js';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';

import type { CodexCliStatus } from './harness-settings.js';
import './codex-account.css';

export function CodexRemoteAccount({
  profileId,
  status,
  busy,
  checking,
  refresh,
}: {
  profileId?: string | undefined;
  status: CodexCliStatus;
  busy: boolean;
  checking: boolean;
  refresh(): void;
}) {
  const [working, setWorking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const [flow, setFlow] = useState<Extract<CodexOAuthResult, { phase: 'waiting' }>>();
  const [answer, setAnswer] = useState('');
  const live = useRef<string | undefined>(undefined);
  const sequence = useRef(0);
  const [retry, setRetry] = useState(false);
  const browserButton = useRef<HTMLButtonElement>(null);
  const browserLink = useRef<HTMLAnchorElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (working) return;
    if (flow) browserLink.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      browserButton.current?.focus();
    }
  }, [flow, working, retry]);
  useEffect(
    () => () => {
      sequence.current++;
      if (live.current)
        void client
          .codexOAuth({ action: 'cancel', flowId: live.current }, profileId)
          .catch(() => {});
    },
    [profileId],
  );
  async function authorize(input: CodexOAuthRequest) {
    if (input.action === 'complete' && flow) {
      const auth = codexAuthorization(flow.url);
      if (!auth) return;
      const check = codexAuthorizationCode(input.answer, auth.state);
      if ('reason' in check) {
        setError(t(`settings.oauth.${check.reason}`));
        return;
      }
    }
    const request = ++sequence.current;
    setWorking(true);
    setError(null);
    setCopied(false);
    try {
      const next = await client.codexOAuth(input, profileId);
      if (request !== sequence.current) {
        if (next.phase === 'waiting')
          void client
            .codexOAuth({ action: 'cancel', flowId: next.flowId }, profileId)
            .catch(() => {});
        return;
      }
      if (next.phase === 'waiting') {
        if (!codexAuthorization(next.url)) {
          void client
            .codexOAuth({ action: 'cancel', flowId: next.flowId }, profileId)
            .catch(() => {});
          setError(t('settings.oauth.start'));
          return;
        }
        live.current = next.flowId;
        setFlow(next);
        setAnswer('');
        setRetry(false);
        return;
      }
      if (next.phase === 'invalid') {
        setError(t(`settings.oauth.${next.reason}`));
        return;
      }
      if (next.phase === 'failed' && next.error === 'expired' && input.action === 'complete') {
        void client
          .codexOAuth({ action: 'cancel', flowId: input.flowId }, profileId)
          .catch(() => {});
      }
      live.current = undefined;
      returnFocus.current = next.phase === 'cancelled';
      setFlow(undefined);
      if (next.phase === 'failed') {
        setRetry(input.action === 'complete' || retry);
        setError(t(`settings.oauth.${next.error}`));
        return;
      }
      setAnswer('');
      setRetry(false);
      if (next.phase === 'signedIn') refresh();
    } catch {
      if (request === sequence.current) setError(t('settings.oauth.network'));
    } finally {
      if (request === sequence.current) setWorking(false);
    }
  }
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const signedIn = isCodexSignedIn(status.loginStatus);
  async function logout() {
    setWorking(true);
    setError(null);
    try {
      const result = (await gatewayRequest(
        '/v1/harness-installations/codex/logout' +
          (profileId ? '?profileId=' + encodeURIComponent(profileId) : ''),
        'POST',
        {},
      )) as { loginStatus?: string };
      if (result.loginStatus !== 'signedOut') throw new Error('codex_logout_failed');
      if (mounted.current) {
        refresh();
      }
    } catch {
      if (mounted.current) setError(t('settings.codexRemote.failed'));
    } finally {
      if (mounted.current) setWorking(false);
    }
  }

  async function copyCode(code: string) {
    try {
      const bridge = desktopBridge();
      if (bridge) {
        await bridge.postMessage({ method: 'copyText', text: code, identity: desktopIdentity() });
      } else {
        await navigator.clipboard.writeText(code);
      }
      setCopied(true);
      window.setTimeout(() => {
        if (mounted.current) setCopied(false);
      }, 2000);
    } catch {
      setError(t('desktop.decisionRequest.copyFailed'));
    }
  }

  return (
    <section className="cr-section" aria-labelledby="codex-remote-account-heading">
      <div className="cr-row">
        <div className="cr-copy">
          <h3 id="codex-remote-account-heading">{t('settings.codexAccount.account')}</h3>
          <p role="status">
            {t(
              signedIn
                ? 'settings.codexAccount.signedIn'
                : status.loginStatus === 'unknown'
                  ? 'settings.codex.loginUnknown'
                  : 'settings.codexAccount.signedOut',
            )}
            {' · '}
            {t('settings.codexRemote.note')}
          </p>
        </div>
        <div className="cr-row-actions">
          <Button
            type="button"
            isIconOnly
            variant="ghost"
            size="sm"
            className="cr-recheck"
            aria-label={t('settings.codexAccount.recheck')}
            data-ui-tooltip={t('settings.codexAccount.recheck')}
            isDisabled={checking || busy || working}
            onPress={() => refresh()}
          >
            <Icon name="refresh" />
          </Button>
        </div>
      </div>

      {flow || retry ? (
        <div className="cr-prompt">
          {flow && (
            <>
              <div className="agy-login-step">
                <span>
                  1.{' '}
                  <a
                    className="pill"
                    ref={browserLink}
                    href={flow.url}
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
                  onPress={() => void copyCode(flow.url)}
                >
                  {t(copied ? 'settings.codexRemote.copied' : 'settings.harnessSettings.cliLink')}
                </Button>
              </div>
              <p className="agy-login-paste">2. {t('settings.oauth.hint')}</p>
            </>
          )}
          <Input
            aria-label={t('settings.oauth.input')}
            placeholder={t('settings.oauth.input')}
            variant="secondary"
            fullWidth
            type="password"
            autoComplete="off"
            value={answer}
            disabled={working || retry}
            aria-invalid={!!error}
            onChange={(e) => {
              setAnswer(e.target.value);
              setError(null);
            }}
          />
          {error && (
            <p role="alert" className="agy-login-error">
              {error}
            </p>
          )}
          <div className="cr-actions cr-login-actions">
            <Button
              size="sm"
              type="button"
              isDisabled={working}
              onPress={() =>
                void authorize(
                  flow ? { action: 'complete', flowId: flow.flowId, answer } : { action: 'start' },
                )
              }
            >
              {t(flow ? 'settings.harnessSettings.cliSubmit' : 'settings.oauth.restart')}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="secondary"
              onPress={() => {
                if (flow) void authorize({ action: 'cancel', flowId: flow.flowId });
                else {
                  returnFocus.current = true;
                  setRetry(false);
                  setAnswer('');
                  setError(null);
                }
              }}
            >
              {t('settings.harnessSettings.cliCancel')}
            </Button>
          </div>
        </div>
      ) : (
        <div className="cr-actions cr-login-actions">
          {status.browserAuthSupported && (
            <Button
              ref={browserButton}
              size="sm"
              type="button"
              isDisabled={busy || working || status.cliAvailability !== 'available'}
              onPress={() => void authorize({ action: 'start' })}
            >
              {t(signedIn ? 'settings.codexRemote.switchAction' : 'settings.oauth.login')}
            </Button>
          )}
          {signedIn && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="cr-sign-out"
              isDisabled={busy || working}
              onPress={() => void logout()}
            >
              {t('settings.codexAccount.signOut')}
            </Button>
          )}
        </div>
      )}

      {error && !flow && !retry && (
        <p className="agy-login-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
