import { FeedbackToast } from '../../ui/result-toast.js';
import { useState, useRef, useEffect } from 'react';
import { Disclosure } from '@heroui/react/disclosure';
import { Button } from '@heroui/react/button';
import { desktopIdentity } from '../../host/account-client.js';
import { t } from '../../i18n/locale.js';
import { Icon } from '../../ui/components.js';
import type { CodexCliStatus } from './harness-settings.js';
import './codex-account.css';
import '../onboarding/setup-cli.css';

export function CodexAccountButtons({
  local,
  signedIn,
  showSource = true,
  localKey,
  disabled,
  onLocal,
  onBrowser,
  onLogout,
}: {
  local: boolean;
  signedIn: boolean;
  showSource?: boolean;
  localKey: string | undefined;
  disabled: boolean;
  onLocal(key: string): void;
  onBrowser(): void;
  onLogout?(): void;
}) {
  return (
    <div className="cr-actions cr-login-actions">
      {signedIn && showSource && (
        <span className="cr-account-source">
          {t(
            local
              ? 'settings.onboarding.usingLocalAccount'
              : 'settings.onboarding.otherAccountSignedIn',
          )}
        </span>
      )}
      {!local && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          isDisabled={disabled || !localKey}
          onPress={() => {
            if (localKey) onLocal(localKey);
          }}
        >
          {t('settings.codexAccount.useLocal')}
        </Button>
      )}
      {(!signedIn || local) && (
        <Button type="button" variant="outline" size="sm" isDisabled={disabled} onPress={onBrowser}>
          {t(signedIn ? 'settings.codexAccount.switch' : 'settings.onboarding.signInOtherAccount')}
        </Button>
      )}
      {signedIn && onLogout && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="cr-sign-out"
          isDisabled={disabled}
          onPress={onLogout}
        >
          {t('settings.codexAccount.signOut')}
        </Button>
      )}
    </div>
  );
}

export function CodexAccount({
  bridge,
  status,
  busy,
  refresh,
  checking,
  manualRestart = false,
}: {
  bridge: NonNullable<NonNullable<NonNullable<Window['webkit']>['messageHandlers']>['hh']>;
  status: CodexCliStatus;
  busy: boolean;
  refresh(): void;
  checking: boolean;
  manualRestart?: boolean;
}) {
  const [step, setStep] = useState<'idle' | 'logout' | 'browser' | 'saving'>('idle');
  const [accountOpen, setAccountOpen] = useState(false);
  const [error, setError] = useState(false);
  const cancelled = useRef(false);
  const local = status.loginStatus === 'localChatgpt';
  const signedIn = local || status.loginStatus === 'chatgpt' || status.loginStatus === 'apiKey';
  const waiting = step === 'browser' || status.browserLoginPending;
  const idle = step === 'idle' && !waiting && !status.accountChangePending;
  const locked =
    busy ||
    (!manualRestart && !status.canApplyCodex) ||
    status.restartRequired ||
    status.cliAvailability !== 'available';

  const attemptedLocal = useRef<string | undefined>(undefined);
  useEffect(() => {
    const key = status.localAccountKey;
    if (
      !key ||
      !status.preferLocalAccount ||
      signedIn ||
      locked ||
      waiting ||
      step !== 'idle' ||
      attemptedLocal.current === key ||
      status.accountChangePending
    )
      return;
    attemptedLocal.current = key;
    void change('local');
  }, [status, locked, signedIn, waiting, step]);

  async function change(mode: 'browser' | 'local' | 'logout') {
    setStep(mode === 'browser' ? 'browser' : 'saving');
    cancelled.current = false;
    setError(false);
    try {
      await bridge.postMessage({
        method: 'changeCodexAccount',
        identity: desktopIdentity(),
        mode,
        ...(!manualRestart ? { waitForActivation: true } : {}),
        ...(mode === 'local' ? { key: status.localAccountKey } : {}),
      });
    } catch {
      if (!cancelled.current) setError(true);
    } finally {
      setStep('idle');
      refresh();
    }
  }
  const refreshButton = (
    <div className="cr-row-actions">
      <Button
        type="button"
        isIconOnly={!signedIn || !idle}
        variant="ghost"
        size="sm"
        className="cr-recheck"
        aria-label={t('settings.codexAccount.recheck')}
        data-ui-tooltip={signedIn && idle ? undefined : t('settings.codexAccount.recheck')}
        isDisabled={checking || busy}
        onPress={refresh}
      >
        <Icon name="refresh" />
        {signedIn && idle && t('settings.codexAccount.recheck')}
      </Button>
    </div>
  );
  const accountButtons = (
    <CodexAccountButtons
      local={local}
      signedIn={signedIn}
      showSource={false}
      localKey={status.localAccountKey}
      disabled={locked}
      onLocal={() => void change('local')}
      onBrowser={() => void change('browser')}
      onLogout={() => {
        setError(false);
        setStep('logout');
      }}
    />
  );
  if (signedIn && idle) {
    return (
      <Disclosure className="cr-signed" isExpanded={accountOpen} onExpandedChange={setAccountOpen}>
        <Disclosure.Heading>
          <Disclosure.Trigger className="cr-navigation">
            <span className="cr-account-label">
              <span>{t('settings.codexAccount.account')}</span>
              <small>
                {t(
                  local
                    ? 'settings.onboarding.usingLocalAccount'
                    : 'settings.onboarding.otherAccountSignedIn',
                )}
              </small>
            </span>
            <span className="rt-value">{t('settings.models.manage')}</span>
            <Disclosure.Indicator />
          </Disclosure.Trigger>
        </Disclosure.Heading>
        <Disclosure.Content>
          <Disclosure.Body className="cr-section cr-account-tools">
            {refreshButton}
            {accountButtons}
          </Disclosure.Body>
        </Disclosure.Content>
        {error && <FeedbackToast tone="danger">{t('settings.codexAccount.failed')}</FeedbackToast>}
      </Disclosure>
    );
  }
  return (
    <section className="cr-section" aria-labelledby="codex-account-heading">
      <div className="cr-row">
        <div className="cr-copy">
          <h3 id="codex-account-heading">{t('settings.codexAccount.account')}</h3>
          <p role="status">
            {t(
              signedIn
                ? 'settings.codexAccount.signedIn'
                : status.loginStatus === 'unknown'
                  ? 'settings.codex.loginUnknown'
                  : 'settings.codexAccount.signedOut',
            )}
            {idle && (
              <>
                {' · '}
                {t(
                  local
                    ? 'settings.codexAccount.localInNote'
                    : signedIn
                      ? 'settings.codexAccount.browserInNote'
                      : status.loginStatus === 'unknown'
                        ? 'settings.codexAccount.unknownNote'
                        : 'settings.codexAccount.outNote',
                )}
              </>
            )}
          </p>
        </div>
        {idle && refreshButton}
      </div>
      {status.accountChangePending || step === 'saving' ? (
        <p role="status">
          {t(
            manualRestart && status.accountChangePending
              ? 'settings.codexAccount.windowsRestart'
              : 'settings.codexAccount.applying',
          )}
        </p>
      ) : waiting ? (
        <div className="cr-prompt">
          <strong role="status">{t('settings.codexAccount.waitBrowser')}</strong>
          <p>{t('settings.codexAccount.waitNote')}</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="cr-link"
            onPress={async () => {
              cancelled.current = true;
              try {
                await bridge.postMessage({
                  method: 'cancelCodexLogin',
                  identity: desktopIdentity(),
                });
              } catch {
                setError(true);
              }
              refresh();
            }}
          >
            {t('settings.codexAccount.cancel')}
          </Button>
        </div>
      ) : step === 'logout' ? (
        <div className="cr-prompt">
          <strong>{t('settings.codexAccount.exitQuestion')}</strong>
          <p>{t('settings.codexAccount.exitNote')}</p>
          <div className="cr-actions">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="cr-button"
              isDisabled={locked}
              onPress={() => void change('logout')}
            >
              {t('settings.codexAccount.signOut')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="cr-link"
              onPress={() => setStep('idle')}
            >
              {t('settings.codexAccount.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        accountButtons
      )}
      {error && <FeedbackToast tone="danger">{t('settings.codexAccount.failed')}</FeedbackToast>}
    </section>
  );
}
