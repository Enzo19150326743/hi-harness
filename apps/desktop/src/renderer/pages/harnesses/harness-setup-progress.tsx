import { useEffect, useEffectEvent, useSyncExternalStore } from 'react';
import type { RuntimeKind } from '@hi-harness/contracts';
import { desktopIdentity } from '../../host/account-client.js';
import { client } from '../../host/chat-client.js';
import { t } from '../../i18n/locale.js';

import { createInstallTasks, type InstallTask } from './install-tasks.js';

type LocalHarness = Parameters<typeof client.installHarness>[0];
type Phase = 'download' | 'connect';
type Progress = { phase: Phase; steps: readonly Phase[] };

const installations = createInstallTasks(client);
export const installHarness = installations.install;
export const clearInstallFailure = installations.clearFailure;

export function useInstallations({
  enabled,
  connectionRevision,
  onSettled,
}: {
  enabled: boolean;
  connectionRevision: number;
  onSettled(kind: LocalHarness, result: InstallTask | undefined): void;
}) {
  const identity = desktopIdentity();
  const settled = useEffectEvent(onSettled);
  useEffect(() => {
    if (!enabled) return;
    let stop: (() => void) | undefined;
    const visibility = () => {
      stop?.();
      stop = document.hidden ? undefined : installations.watch(settled);
    };
    visibility();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      stop?.();
    };
  }, [enabled, connectionRevision, identity]);
  return useSyncExternalStore(installations.subscribe, installations.getSnapshot);
}

export const cancelInstallation = installations.cancel;
const listeners = new Set<() => void>();
let snapshot: { active: Partial<Record<RuntimeKind, Progress>>; revision: number } = {
  active: {},
  revision: 0,
};
function notify() {
  for (const listener of listeners) listener();
}
window.addEventListener('hh-identity-changed', () => {
  installations.reset();
  snapshot = { active: {}, revision: snapshot.revision + 1 };
  notify();
});
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function useHarnessSetup() {
  return useSyncExternalStore(subscribe, () => snapshot);
}

// The installing request includes package download, installation and the Runtime's CLI probe.
export async function setupHarness(kind: LocalHarness, installed: boolean) {
  if (snapshot.active[kind]) throw new Error('harness_connecting');
  const identity = desktopIdentity();
  const needsConnection = kind === 'openclaw' || (kind === 'opencode' && installed);
  const steps: Phase[] = [];
  if (!installed) steps.push('download');
  if (needsConnection) steps.push('connect');
  const report = (phase: Phase) => {
    if (desktopIdentity() !== identity) throw new Error('identity_changed');
    snapshot = { ...snapshot, active: { ...snapshot.active, [kind]: { phase, steps } } };
    notify();
  };
  try {
    if (!installed) {
      report('download');
      try {
        await installHarness(kind);
        if (installations.getSnapshot()[kind]?.phase !== 'succeeded')
          throw new Error('harness_install_unconfirmed');
      } catch (cause) {
        if (
          cause instanceof Error &&
          (cause.message === 'harness_install_cancelled' ||
            cause.message === 'harness_install_unconfirmed')
        )
          throw cause;
        throw new Error('harness_install_failed', { cause });
      }
    }
    if (needsConnection) {
      report('connect');
      return await client.connectHarness(kind);
    }
  } finally {
    if (desktopIdentity() === identity) {
      const active = { ...snapshot.active };
      delete active[kind];
      snapshot = { active, revision: snapshot.revision + 1 };
      notify();
    }
  }
}

export function setupLabel({ phase }: Progress) {
  return t(
    phase === 'download'
      ? 'settings.harnessSettings.downloadingAndInstalling'
      : 'settings.harnessSettings.connecting2',
  );
}

export function HarnessSetupProgress({ progress }: { progress: Progress }) {
  const current = progress.steps.indexOf(progress.phase);
  return (
    <ol className="harness-setup-progress" aria-label={setupLabel(progress)}>
      {progress.steps.map((step, i) => (
        <li
          key={step}
          data-state={i < current ? 'done' : i === current ? 'active' : 'pending'}
          aria-current={i === current ? 'step' : undefined}
        >
          <span aria-hidden="true" className="harness-step-track" />
          {i < current && <span aria-hidden="true">✓ </span>}
          {t(
            step === 'download'
              ? 'settings.harnessSettings.downloadAndInstall'
              : 'settings.harnessSettings.connect',
          )}
        </li>
      ))}
    </ol>
  );
}
