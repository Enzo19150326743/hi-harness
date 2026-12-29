import { Button } from '@heroui/react/button';
import { useEffect, useRef, useState } from 'react';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import type { MessageKey } from '../../i18n/locale-messages.js';
import { FeedbackToast } from '../../ui/result-toast.js';

function isLoginLink(value: string) {
  const url = new URL(value);
  if (url.username || url.password) return false;
  return (
    url.origin === 'https://www.workbuddy.cn' ||
    (url.origin === 'https://copilot.tencent.com' &&
      url.pathname === '/login' &&
      url.searchParams.get('platform') === 'CLI')
  );
}

export function WorkBuddySetup({
  disabled,
  ready = false,
  onRefreshed,
}: {
  disabled: boolean;
  ready?: boolean;
  onRefreshed(): void;
}) {
  const [link, setLink] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey>();
  const refresh = useRef(onRefreshed);
  refresh.current = onRefreshed;
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  useEffect(() => {
    if (!link) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    async function poll() {
      try {
        const result = await client.harnessSetupStatus('workbuddy');
        if (disposed) return;
        failures = 0;
        if (result.actionPending) {
          timer = setTimeout(poll, 1500);
          return;
        }
        setLink(undefined);
        if (result.modelReady) refresh.current();
        else setError('settings.harnessSettings.workBuddyFailed');
      } catch {
        if (disposed) return;
        if (++failures < 3) {
          timer = setTimeout(poll, 1500 * failures);
          return;
        }
        setLink(undefined);
        setError('settings.harnessSettings.workBuddyFailed');
      }
    }
    timer = setTimeout(poll, 1500);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [link]);
  async function configure() {
    const id = ++generation.current;
    setBusy(true);
    setError(undefined);
    try {
      const result = link
        ? await client.cancelWorkBuddyLogin()
        : await client.startWorkBuddyLogin();
      if (id !== generation.current) return;
      if (result.status === 'completed') refresh.current();
      else if (result.status === 'cancelled') setLink(undefined);
      else if (!result.setup.localRuntime) setError('settings.harnessSettings.workBuddyLocal');
      else if (result.authorizationUrl && isLoginLink(result.authorizationUrl))
        setLink(result.authorizationUrl);
      else setError('settings.harnessSettings.workBuddyFailed');
    } catch {
      if (id === generation.current) setError('settings.harnessSettings.workBuddyFailed');
    } finally {
      if (id === generation.current) setBusy(false);
    }
  }
  return (
    <div className="cr-row-actions">
      {link && (
        <a className="pill" href={link} target="_blank" rel="noreferrer">
          {t('settings.harnessSettings.workBuddyOpen')}
        </a>
      )}
      <Button
        size="sm"
        variant="secondary"
        isDisabled={busy || disabled}
        onPress={() => void configure()}
      >
        {t(
          link
            ? 'settings.connections.cancel'
            : ready
              ? 'settings.harnessSettings.workBuddyVerify'
              : 'settings.harnessSettings.workBuddyLogin',
        )}
      </Button>
      {error && (
        <FeedbackToast tone="danger" onDismiss={() => setError(undefined)}>
          {t(error)}
        </FeedbackToast>
      )}
    </div>
  );
}
