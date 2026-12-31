import { Button } from '@heroui/react/button';
import { Card } from '@heroui/react/card';
import { Disclosure } from '@heroui/react/disclosure';
import { Input } from '@heroui/react/input';
import { useEffect, useRef, useState } from 'react';
import type { NativeCliSetupStatus } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import { AntigravityLogin } from './antigravity-login.js';
import { CliCode } from '../../ui/cli-code.js';
import { FeedbackToast } from '../../ui/result-toast.js';

export function GeminiSetupCard({
  kind,
  revision,
  canManage,
  disabled,
  onRefreshed,
}: {
  kind: 'gemini' | 'antigravity';
  revision: number;
  canManage: boolean;
  disabled: boolean;
  onRefreshed(): void;
}) {
  const [setup, setSetup] = useState<NativeCliSetupStatus>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const readId = useRef(0);
  const canRead = canManage && typeof client.harnessSetupStatus === 'function';
  const [apiKey, setApiKey] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState<'save' | 'clear' | null>(null);
  const [error, setError] = useState<MessageKey | undefined>(undefined);
  const [notice, setNotice] = useState<MessageKey | undefined>(undefined);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const id = ++readId.current;
    setLoadFailed(false);
    if (!canRead) {
      setSetup(undefined);
      return;
    }
    void client.harnessSetupStatus(kind).then(
      (value) => {
        if (mounted.current && id === readId.current) setSetup(value);
      },
      () => {
        if (mounted.current && id === readId.current) setLoadFailed(true);
      },
    );
  }, [kind, revision, canRead, retry]);

  async function configure(action: 'save' | 'clear') {
    const trimmed = apiKey.trim();
    if ((action === 'save' && !trimmed) || busy || typeof client.configureGemini !== 'function')
      return;
    setBusy(action);
    setError(undefined);
    setNotice(undefined);
    try {
      const input = action === 'clear' ? { clear: true } : { apiKey: trimmed };
      const result = await client.configureGemini(input, kind);
      if (!mounted.current) return;
      // A status request started before the mutation may still be in flight.
      readId.current++;
      setSetup(result.setup);
      setLoadFailed(false);
      if (result.status === 'cancelled') {
        setNotice('settings.harnessSettings.geminiUpdateSuperseded');
        onRefreshed();
      } else if (result.status === 'failed') {
        setError(
          result.setup.maskedCredential
            ? 'settings.harnessSettings.geminiKeyPreserved'
            : 'settings.harnessSettings.geminiConfigureFailed',
        );
      } else {
        setApiKey('');
        setRevealed(false);
        if (result.refreshFailed) setError('settings.harnessSettings.cliRefreshFailed');
        else
          setNotice(
            action === 'clear'
              ? 'settings.harnessSettings.geminiKeyCleared'
              : 'settings.harnessSettings.geminiConfigureSuccess',
          );
        onRefreshed();
      }
    } catch {
      if (mounted.current) setError('settings.harnessSettings.geminiConfigureFailed');
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  const agy = kind === 'antigravity';
  const signIn = agy
    ? 'settings.harnessSettings.antigravitySignIn'
    : 'settings.harnessSettings.geminiSignIn';
  if (!canRead) return <p>{t(signIn)}</p>;
  const retryPrompt = loadFailed && (
    <div className="cr-row">
      <p role="alert">{t('settings.harnessSettings.geminiSetupLoadFailed')}</p>
      <Button
        size="sm"
        variant="secondary"
        type="button"
        isDisabled={disabled || busy !== null}
        onPress={() => setRetry((count) => count + 1)}
      >
        {t('settings.connections.retry')}
      </Button>
    </div>
  );
  if (!setup) return retryPrompt || <p role="status">{t('settings.harnessSettings.loading2')}</p>;

  const canConfigure = canManage && setup.installed && setup.canManage;
  const unreadable = setup.savedCredentialUnreadable === true;
  const savedKey =
    setup.maskedCredential &&
    t('settings.harnessSettings.geminiSavedKeyHint', {
      masked: setup.maskedCredential,
    });

  return (
    <div className="grouped-settings cr-groups">
      <Card className="settings-group cr-account-group">
        <section className="cr-section">
          <div className="cr-row">
            <div className="cr-copy">
              <h3>{t('settings.harnessSettings.geminiSetupHeading')}</h3>
            </div>
            <span className="cr-gemini-method">
              {t(
                setup.providerConfigured
                  ? 'settings.decisionSettings.apiKey'
                  : 'settings.harnessSettings.geminiCliAccount',
              )}
            </span>
          </div>
          {agy && setup.installed && !loadFailed && (
            <AntigravityLogin
              onSignedIn={onRefreshed}
              key={JSON.stringify([setup.host, setup.user, setup.commandHint, setup.localRuntime])}
              setup={setup}
              disabled={disabled || busy !== null}
            />
          )}
          <p role="status">
            {!agy && (
              <>
                {t(
                  setup.installed
                    ? 'settings.harnessSettings.geminiCliInstalled'
                    : 'settings.harnessSettings.geminiCliMissing',
                )}
                {' · '}
              </>
            )}
            {(!agy || setup.providerConfigured) &&
              t(
                setup.apiKeyVerified
                  ? 'settings.harnessSettings.geminiKeyVerified'
                  : setup.providerConfigured
                    ? 'settings.harnessSettings.geminiKeyUnverified'
                    : 'settings.harnessSettings.geminiLoginUnverified',
              )}
            {(!agy || setup.providerConfigured) && ' · '}
            {t(
              setup.modelReady
                ? 'settings.harnessSettings.modelResponded'
                : 'settings.harnessSettings.geminiInferenceUnverified',
            )}
          </p>
          {savedKey && (!canConfigure || unreadable) && <p>{savedKey}</p>}

          {retryPrompt}
          {unreadable && (
            <div className="cr-row">
              <p role="alert">{t('settings.harnessSettings.geminiKeyUnreadable')}</p>
              {setup.canManage && (
                <Button
                  size="sm"
                  variant="secondary"
                  type="button"
                  isDisabled={disabled || busy !== null}
                  onPress={() => void configure('clear')}
                >
                  {t('settings.harnessSettings.geminiResetKey')}
                </Button>
              )}
            </div>
          )}
        </section>
        {canConfigure && !unreadable && (
          <Disclosure
            className="cr-signed"
            defaultExpanded={notice === 'settings.harnessSettings.geminiKeyCleared'}
            onExpandedChange={(open) => {
              if (!open) setRevealed(false);
            }}
          >
            <Disclosure.Heading>
              <Disclosure.Trigger className="cr-navigation">
                <span>{t('settings.decisionSettings.apiKey')}</span>
                <span className="rt-value">
                  {savedKey ||
                    t(
                      setup.providerConfigured
                        ? 'settings.harnessSettings.geminiEnvironmentKey'
                        : 'settings.harnessSettings.geminiKeyOptional',
                    )}
                </span>
                <Disclosure.Indicator />
              </Disclosure.Trigger>
            </Disclosure.Heading>
            <Disclosure.Content>
              <Disclosure.Body>
                <form
                  className="cr-gemini-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void configure('save');
                  }}
                >
                  <Input
                    aria-label={t('settings.decisionSettings.apiKey')}
                    variant="secondary"
                    fullWidth
                    type={revealed ? 'text' : 'password'}
                    autoComplete="new-password"
                    disabled={disabled || busy !== null}
                    placeholder={t('settings.harnessSettings.geminiApiKeyPlaceholder')}
                    value={apiKey}
                    onChange={(event) => {
                      setApiKey(event.target.value);
                      setNotice(undefined);
                      setError(undefined);
                    }}
                  />
                  <p className="cr-gemini-key-guide">
                    {t(
                      agy
                        ? 'settings.harnessSettings.antigravityApiKeyHint'
                        : 'settings.harnessSettings.geminiApiKeySourceHint',
                    )}
                  </p>
                  <div className="cr-actions">
                    <a
                      className="settings-key-link"
                      href="https://aistudio.google.com/apikey"
                      target="_blank"
                      rel="noreferrer"
                    >
                      {t('settings.harnessSettings.geminiGetApiKey')}
                    </a>
                    <Button
                      size="sm"
                      variant="primary"
                      type="submit"
                      isDisabled={disabled || busy !== null || !apiKey.trim()}
                    >
                      {busy === 'save'
                        ? t('settings.harnessSettings.geminiConfiguring')
                        : t(
                            agy
                              ? 'settings.harnessSettings.antigravityVerifyKey'
                              : 'settings.harnessSettings.geminiConfigureButton',
                          )}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      type="button"
                      isDisabled={disabled || busy !== null}
                      onPress={() => setRevealed((current) => !current)}
                    >
                      {t(
                        revealed
                          ? 'settings.harnessSettings.geminiHideKey'
                          : 'settings.harnessSettings.geminiShowKey',
                      )}
                    </Button>
                    {setup.maskedCredential && (
                      <Button
                        size="sm"
                        variant="secondary"
                        type="button"
                        isDisabled={disabled || busy !== null}
                        onPress={() => void configure('clear')}
                      >
                        {t('settings.harnessSettings.geminiClearKey')}
                      </Button>
                    )}
                  </div>
                </form>
              </Disclosure.Body>
            </Disclosure.Content>
          </Disclosure>
        )}

        {setup.installed && !canConfigure && (
          <p>
            {t('settings.harnessSettings.geminiRemoteGuidance', {
              host: setup.host,
              user: setup.user,
            })}
          </p>
        )}
        {!agy && setup.installed && !canConfigure && setup.commandHint && (
          <CliCode>{setup.commandHint}</CliCode>
        )}
        {notice && <p role="status">{t(notice)}</p>}
        {error && (
          <FeedbackToast tone="danger" onDismiss={() => setError(undefined)}>
            {t(error)}
          </FeedbackToast>
        )}
      </Card>
    </div>
  );
}
