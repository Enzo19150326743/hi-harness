import { Button } from '@heroui/react/button';
import { Card } from '@heroui/react/card';
import { Disclosure } from '@heroui/react/disclosure';
import type { KimiLoginRegion, NativeCliSetupStatus } from '@hi-harness/contracts';
import { useEffect, useRef, useState } from 'react';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { CliCode } from '../../ui/cli-code.js';
import { FeedbackToast } from '../../ui/result-toast.js';
import { KIMI_DOCS_URL, KIMI_LOGIN_COMMAND, type KimiUnavailableKind } from './kimi-status.js';

// Cancellation targets the single Runtime login. A late response from a closed
// card must not cancel a newer sign-in from a reopened card.
let latestStart = 0;

function cancelBackgroundLogin() {
  void client.cancelKimiLogin().catch(() => {});
}

function formatKimiCommandForRegion(baseCommand: string, region: KimiLoginRegion): string {
  const withoutRegion = baseCommand.replace(/\s+--region\s+(?:mainland-cn|global)\b/g, '').trim();
  return region === 'global' ? `${withoutRegion} --region global` : withoutRegion;
}

export function KimiSetupCard({
  status,
  unavailableKind,
  canManage = false,
  loginCommand,
  revision = 0,
  disabled = false,
  showBlockingToast = false,
  compact = false,
  onRefreshed,
}: {
  status: 'checking' | 'ready' | 'unavailable' | 'disconnected' | 'error';
  unavailableKind?: KimiUnavailableKind | undefined;
  canManage?: boolean;
  loginCommand?: string | undefined;
  revision?: number;
  disabled?: boolean;
  showBlockingToast?: boolean;
  compact?: boolean;
  onRefreshed?: (() => void) | undefined;
}) {
  const [setup, setSetup] = useState<NativeCliSetupStatus | null>();
  const [region, setRegion] = useState<KimiLoginRegion>('mainland-cn');
  const [regionTouched, setRegionTouched] = useState(false);
  const [pending, setPending] = useState(false);
  const [busy, setBusy] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [loginError, setLoginError] = useState<{ id: number }>();
  const [copiedTarget, setCopiedTarget] = useState<'command' | 'code'>();
  const [copyError, setCopyError] = useState<{ id: number }>();
  const [dismissedKey, setDismissedKey] = useState<string>();
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const eventSeq = useRef(0);
  const generation = useRef(0);
  const loginRef = useRef<number | undefined>(undefined);
  const regionTouchedRef = useRef(false);
  const refresh = useRef(onRefreshed);
  refresh.current = onRefreshed;
  regionTouchedRef.current = regionTouched;

  // Cancel any active kimi login process if the user closes this drawer or dialog.
  useEffect(
    () => () => {
      generation.current++;
      if (copyTimer.current) clearTimeout(copyTimer.current);
      if (loginRef.current === latestStart) cancelBackgroundLogin();
    },
    [],
  );

  useEffect(() => {
    if (!canManage || typeof client.harnessSetupStatus !== 'function') {
      setSetup(null);
      return;
    }
    let active = true;
    const id = generation.current;
    void client
      .harnessSetupStatus('kimi')
      .then((result) => {
        if (!active || id !== generation.current) return;
        setSetup(result);
        if (result.region && !regionTouchedRef.current) setRegion(result.region);
        if (result.actionPending) {
          loginRef.current = latestStart;
          setPending(true);
        }
      })
      .catch(() => {
        if (active && id === generation.current) setSetup(null);
      });
    return () => {
      active = false;
    };
  }, [canManage, revision]);

  useEffect(() => {
    if (!pending || busy || typeof client.harnessSetupStatus !== 'function') return;
    const id = generation.current;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let checkingNow = false;

    async function poll() {
      if (disposed || checkingNow) return;
      checkingNow = true;
      try {
        const result = await client.harnessSetupStatus('kimi');
        if (disposed || id !== generation.current) return;
        failures = 0;
        setSetup(result);
        if (result.actionPending) {
          timer = setTimeout(() => void poll(), 1200);
          return;
        }
        loginRef.current = undefined;
        setPending(false);
        if (result.modelReady) {
          setLoginError(undefined);
          setDetailsOpen(false);
          refresh.current?.();
        } else {
          setLoginError({ id: ++eventSeq.current });
        }
      } catch {
        if (disposed || id !== generation.current) return;
        if (++failures < 3) {
          timer = setTimeout(() => void poll(), 1200 * failures);
          return;
        }
        if (loginRef.current === latestStart) cancelBackgroundLogin();
        loginRef.current = undefined;
        setPending(false);
        setLoginError({ id: ++eventSeq.current });
      } finally {
        checkingNow = false;
      }
    }

    const onFocus = () => {
      if (document.visibilityState === 'hidden') return;
      if (timer) clearTimeout(timer);
      void poll();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    timer = setTimeout(() => void poll(), 1200);
    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [pending, busy]);

  const baseCommand = setup?.commandHint || loginCommand || KIMI_LOGIN_COMMAND;
  const commandText = formatKimiCommandForRegion(baseCommand, region);
  const canSignInInApp =
    canManage &&
    typeof client.startKimiLogin === 'function' &&
    Boolean(setup && setup.localRuntime && setup.installed);
  const verificationUrl = pending ? setup?.verificationUrl : undefined;
  const userCode = pending ? setup?.userCode : undefined;

  function chooseRegion(next: KimiLoginRegion) {
    if (pending || busy || disabled) return;
    setRegion(next);
    setRegionTouched(true);
  }

  async function toggleSignIn() {
    if (busy) return;
    const id = ++generation.current;
    const attempt = pending ? undefined : ++latestStart;
    loginRef.current = attempt;
    setBusy(true);
    setLoginError(undefined);
    try {
      const result = pending
        ? await client.cancelKimiLogin()
        : await client.startKimiLogin({ region });
      if (id !== generation.current) {
        // The first cancel may have reached the service before start.
        if (attempt === latestStart && result.status === 'started') cancelBackgroundLogin();
        return;
      }
      const running = result.status === 'started';
      if (!running) loginRef.current = undefined;
      setSetup(result.setup);
      setPending(running);
      if (result.status === 'completed') {
        setDetailsOpen(false);
        refresh.current?.();
      }
      if (result.status === 'failed') setLoginError({ id: ++eventSeq.current });
    } catch {
      if (id === generation.current) {
        if (attempt === latestStart) cancelBackgroundLogin();
        loginRef.current = pending ? latestStart : undefined;
        setLoginError({ id: ++eventSeq.current });
      }
    } finally {
      if (id === generation.current) setBusy(false);
    }
  }

  async function copyValue(value: string, target: 'command' | 'code') {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTarget(target);
      setCopyError(undefined);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedTarget(undefined), 2000);
    } catch {
      setCopiedTarget(undefined);
      setCopyError({ id: ++eventSeq.current });
    }
  }

  const blockingKind =
    showBlockingToast &&
    !pending &&
    status === 'unavailable' &&
    (unavailableKind === 'auth' || unavailableKind === 'missing_cli')
      ? unavailableKind
      : undefined;
  const blockingMessage =
    blockingKind === 'auth'
      ? t('settings.harnessSettings.kimiAuthRequired')
      : blockingKind === 'missing_cli'
        ? t('settings.harnessSettings.kimiCliMissing')
        : undefined;

  const signedIn =
    !compact && (status === 'ready' || (status === 'checking' && setup?.modelReady === true));
  const regionLabel = t(
    region === 'global'
      ? 'settings.harnessSettings.kimiRegionGlobal'
      : 'settings.harnessSettings.kimiRegionCn',
  );
  const showRegionSummary = Boolean(setup?.region || regionTouched);
  const accountSummary = pending
    ? t('settings.harnessSettings.kimiLoginPending')
    : showRegionSummary
      ? `${t('settings.connections.signedIn')} · ${regionLabel}`
      : t('settings.connections.signedIn');

  const controls = (
    <>
      <div className="cr-kimi-region">
        <span className="cr-kimi-region-label">
          {t('settings.harnessSettings.kimiRegionLabel')}
        </span>
        <div
          className="cr-kimi-region-options"
          role="group"
          aria-label={t('settings.harnessSettings.kimiRegionLabel')}
        >
          <Button
            size="sm"
            variant="ghost"
            className="cr-kimi-region-btn"
            aria-pressed={region === 'mainland-cn'}
            isDisabled={pending || busy || disabled}
            onPress={() => chooseRegion('mainland-cn')}
          >
            {t('settings.harnessSettings.kimiRegionCn')}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="cr-kimi-region-btn"
            aria-pressed={region === 'global'}
            isDisabled={pending || busy || disabled}
            onPress={() => chooseRegion('global')}
          >
            {t('settings.harnessSettings.kimiRegionGlobal')}
          </Button>
        </div>
      </div>
      {canSignInInApp && (
        <div className="cr-kimi-login-actions">
          <Button
            size="sm"
            variant={pending || signedIn ? 'secondary' : 'primary'}
            isDisabled={busy || disabled}
            onPress={() => void toggleSignIn()}
          >
            {t(
              pending
                ? 'settings.connections.cancel'
                : signedIn
                  ? 'settings.harnessSettings.kimiReloginButton'
                  : 'settings.harnessSettings.kimiLoginButton',
            )}
          </Button>
          {pending && (
            <span role="status" className="cr-kimi-pending">
              {t('settings.harnessSettings.kimiLoginPending')}
            </span>
          )}
        </div>
      )}
      {pending && (verificationUrl || userCode) && (
        <div className="cr-kimi-device" role="status">
          <p>{t('settings.harnessSettings.kimiDeviceFallback')}</p>
          <div className="cr-kimi-device-row">
            {verificationUrl && (
              <a href={verificationUrl} target="_blank" rel="noreferrer">
                {t('settings.harnessSettings.kimiOpenVerificationUrl')}
              </a>
            )}
            {userCode && (
              <span className="cr-kimi-device-code">
                <span>{t('settings.harnessSettings.kimiDeviceCodeLabel')}</span>
                <CliCode inline>{userCode}</CliCode>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => void copyValue(userCode, 'code')}
                >
                  {t(
                    copiedTarget === 'code'
                      ? 'desktop.referencePreview.copied'
                      : 'settings.harnessSettings.kimiCopyCode',
                  )}
                </Button>
              </span>
            )}
          </div>
        </div>
      )}
      <div className="cr-kimi-command">
        <CliCode>{commandText}</CliCode>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => void copyValue(commandText, 'command')}
        >
          {t(
            copiedTarget === 'command'
              ? 'desktop.referencePreview.copied'
              : 'settings.harnessSettings.kimiCopyCommand',
          )}
        </Button>
      </div>
      <p className="cr-kimi-note">{t('settings.harnessSettings.kimiModelDiscoveryNote')}</p>
      <p className="cr-kimi-docs">
        <a href={KIMI_DOCS_URL} target="_blank" rel="noreferrer">
          {t('settings.harnessSettings.kimiDocsLink')}
        </a>
      </p>
    </>
  );

  const toasts = (
    <>
      {blockingKind && blockingMessage && dismissedKey !== blockingKind && (
        <FeedbackToast blocking onDismiss={() => setDismissedKey(blockingKind)}>
          {blockingMessage}
        </FeedbackToast>
      )}
      {loginError && (
        <FeedbackToast
          event={loginError}
          tone="danger"
          onDismiss={() =>
            setLoginError((current) => (current === loginError ? undefined : current))
          }
        >
          {t('settings.harnessSettings.kimiLoginFailed')}
        </FeedbackToast>
      )}
      {copyError && (
        <FeedbackToast
          event={copyError}
          tone="danger"
          onDismiss={() => setCopyError((current) => (current === copyError ? undefined : current))}
        >
          {t('settings.devices.copyFailed')}
        </FeedbackToast>
      )}
    </>
  );

  if (compact) {
    return (
      <div className="cr-kimi-guidance">
        <p className="cr-kimi-note">{t('settings.harnessSettings.kimiSignIn')}</p>
        {controls}
        {toasts}
      </div>
    );
  }

  if (signedIn) {
    return (
      <div className="grouped-settings cr-groups">
        <Card className="settings-group cr-account-group">
          <Disclosure
            className="cr-signed cr-kimi-signed"
            isExpanded={pending || detailsOpen}
            onExpandedChange={(open) => {
              if (!pending) setDetailsOpen(open);
            }}
          >
            <Disclosure.Heading>
              <Disclosure.Trigger className="cr-navigation">
                <span className="cr-account-label">
                  <span>{t('settings.harnessSettings.kimiAccount')}</span>
                  <small>{accountSummary}</small>
                </span>
                <span className="rt-value">{t('settings.models.manage')}</span>
                <Disclosure.Indicator />
              </Disclosure.Trigger>
            </Disclosure.Heading>
            <Disclosure.Content>
              <Disclosure.Body className="cr-section cr-kimi-guidance cr-kimi-signed-body">
                {controls}
              </Disclosure.Body>
            </Disclosure.Content>
          </Disclosure>
          {toasts}
        </Card>
      </div>
    );
  }

  return (
    <div className="grouped-settings cr-groups">
      <Card className="settings-group cr-account-group">
        <section className="cr-section cr-kimi-guidance">
          <div className="cr-copy">
            <h3>{t('settings.harnessSettings.kimiAccount')}</h3>
            <p>{t('settings.harnessSettings.kimiSignIn')}</p>
          </div>
          {controls}
          {toasts}
        </section>
      </Card>
    </div>
  );
}
