import { Button } from '@heroui/react/button';
import { useState, useEffect } from 'react';
import type { OpenCodeSetupStatus } from '@hi-harness/contracts';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';
import { CliCode } from '../../ui/cli-code.js';
import { LoadingLabel } from '../../ui/loading.js';
import { FeedbackToast } from '../../ui/result-toast.js';

export function OpenCodeLogin({ revision }: { revision: number }) {
  const [refresh, setRefresh] = useState(0);
  const [status, setStatus] = useState<OpenCodeSetupStatus | null>();
  useEffect(() => {
    let active = true;
    setStatus(undefined);
    void client.openCodeSetup().then(
      (value) => {
        if (active) setStatus(value);
      },
      () => {
        if (active) setStatus(null);
      },
    );
    return () => {
      active = false;
    };
  }, [revision, refresh]);
  return (
    <section className="rt-credentials">
      <h3>
        {t('settings.harnessSettings.openCodeLogin')}
        <span
          role="status"
          className={status?.hasCredentials ? 'settings-list-status ready' : 'settings-list-status'}
        >
          {status &&
            t(
              status.hasCredentials
                ? 'settings.connections.signedIn'
                : 'settings.connections.signedOut',
            )}
        </span>
      </h3>
      {status === undefined ? (
        <LoadingLabel>{t('settings.harnessSettings.loading')}</LoadingLabel>
      ) : status === null ? (
        <FeedbackToast blocking>
          {t('settings.harnessSettings.couldNotLoadConnectionStatus')}
        </FeedbackToast>
      ) : (
        <>
          <p>
            {t(
              status.hasCredentials
                ? 'settings.harnessSettings.openCodeSignedIn'
                : 'settings.harnessSettings.openCodeSignedOut',
            )}
          </p>
          <p>{t('settings.harnessSettings.openCodeLoginHint')}</p>
          <CliCode>{status.command}</CliCode>
        </>
      )}
      <Button
        variant="secondary"
        isDisabled={status === undefined}
        onPress={() => setRefresh((value) => value + 1)}
      >
        {t('settings.harnessSettings.openCodeRefreshLogin')}
      </Button>
    </section>
  );
}
