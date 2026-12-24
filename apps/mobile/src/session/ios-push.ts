import { mobileNoticeKinds, type MobileNoticeKind } from '@hi-harness/contracts';
import type { GatewayClient } from '@hi-harness/client-sdk';
import {
  deletePreference,
  loginId,
  readPreference,
  writePreference,
  type SavedRuntimeProfile,
} from '../storage/profiles';

type Registration =
  | { token: string; fingerprint: string; installationId?: string; appId?: string }
  | { failed: true };

interface NativePush {
  addListener(event: 'opened', callback: () => void): { remove(): void };
  pendingOpen(deviceId: string): Promise<string | null>;
  finishOpen(deviceId: string, reference: string): Promise<boolean>;
  setVisibleChat(deviceId: string, conversation: string | null): Promise<void>;
  delivered(deviceId: string): Promise<string[]>;
  clearRead(deviceId: string, references: string[]): Promise<void>;
  permission(prompt: boolean): Promise<'allowed' | 'denied' | 'unknown'>;
  register(): Promise<void>;
  addListener(event: 'registration', callback: (result: Registration) => void): { remove(): void };
  clearDelivered(deviceId: string): Promise<void>;
}

export function iosPushModule() {
  return globalThis.expo?.modules?.HhPush as NativePush | undefined;
}

// iOS permission is app-wide. Preferences are scoped to one login and device grant.
function preference(profile: SavedRuntimeProfile) {
  return 'ios-push:' + JSON.stringify([loginId(profile), profile.deviceId]);
}

export function forgetPush(profile: SavedRuntimeProfile) {
  const native = iosPushModule();
  if (!native) return;
  deletePreference(preference(profile));
  void native.clearDelivered(profile.deviceId).catch(() => {
    console.warn('Could not clear delivered notifications for this sign-in');
  });
}

export interface PushStatus {
  phase:
    | 'off'
    | 'disabling'
    | 'disableFailed'
    | 'needsPermission'
    | 'denied'
    | 'registering'
    | 'registrationFailed'
    | 'bindingFailed'
    | 'ready'
    | 'sending'
    | 'accepted'
    | 'sendFailed';
  fingerprint?: string;
}

export function createIosPush(
  native: NativePush,
  profile: SavedRuntimeProfile,
  gateway: Pick<GatewayClient, 'request'>,
  current: () => boolean,
  publish: (status: PushStatus) => void,
  onError: (error: unknown) => void,
  canRetry: () => boolean = () => true,
) {
  const key = preference(profile);
  const paired = profile.transportKind === 'direct-e2ee' || profile.transportKind === 'hub';
  const kindKey = (kind: MobileNoticeKind) => key + ':' + kind;
  const kinds = () => mobileNoticeKinds.filter((kind) => readPreference(kindKey(kind)) !== '0');
  const enabled = () => {
    const saved = readPreference(key);
    return saved === '1' || (saved === null && paired);
  };
  const registeredKey = key + ':registered';
  const controller = new AbortController();
  const active = () => !controller.signal.aborted && current();
  let listener: { remove(): void } | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let latest: Extract<Registration, { token: string }> | undefined;
  let generation = 0;
  let disabling = false;
  let registering = false;
  let sending = false;
  let pending = Promise.resolve();

  // Retry failed registration only. Healthy registrations never run a timer.
  const retryDelays = [5_000, 30_000, 120_000];
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryIndex = 0;
  let needsRetry = false;

  function cancelRetry() {
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    retryTimer = undefined;
    needsRetry = false;
  }

  function retryIfNeeded() {
    if (!needsRetry || !active() || !canRetry()) return;
    void register(false, true);
  }

  function scheduleRetry() {
    if (!active() || retryTimer !== undefined) return;
    needsRetry = true;
    const delay = retryDelays[retryIndex];
    if (delay === undefined || !canRetry()) return;
    retryIndex++;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      retryIfNeeded();
    }, delay);
  }

  function reset() {
    cancelRetry();
    generation++;
    if (timeout !== undefined) clearTimeout(timeout);
    registering = false;
    listener?.remove();
    listener = undefined;
    latest = undefined;
  }

  function registrationFailed() {
    reset();
    if (active()) publish({ phase: 'registrationFailed' });
    scheduleRetry();
  }

  function report(
    registration: Extract<Registration, { token: string }>,
    selected: MobileNoticeKind[],
  ) {
    const { token, installationId, appId } = registration;
    return gateway.request<{ ok: boolean }>(
      'POST',
      '/v1/devices/push',
      appId && installationId
        ? {
            v: 2,
            provider: 'apns',
            token,
            appId,
            installationId,
            kinds: selected,
          }
        : { token },
      controller.signal,
    );
  }

  // Keep rotating tokens in order. A late response cannot replace a newer binding.
  function bind(registration: NonNullable<typeof latest>, test: boolean) {
    cancelRetry();
    const { fingerprint } = registration;
    const valid = () => active() && latest === registration;
    const { signal } = controller;
    pending = pending.then(async () => {
      try {
        if (!valid()) return;
        const bound = await report(registration, kinds());
        if (bound?.ok !== true) throw Error('Push registration failed');
        if (!valid()) return;
        writePreference(registeredKey, '1');
        retryIndex = 0;
        if (test) {
          const result = await gateway.request<{ accepted: boolean }>(
            'POST',
            '/v1/devices/push/test',
            {},
            signal,
          );
          if (result?.accepted !== true) throw Error('Push failed');
        }
        if (valid()) publish({ phase: test ? 'accepted' : 'ready', fingerprint });
      } catch (error) {
        if (!valid()) return;
        publish({ phase: test ? 'sendFailed' : 'bindingFailed', fingerprint });
        if (!test) scheduleRetry();
        onError(error);
      } finally {
        if (test) sending = false;
      }
    });
  }

  function receive(result: Registration) {
    if (!active()) return;
    if ('failed' in result) return registrationFailed();
    if (timeout !== undefined) clearTimeout(timeout);
    registering = false;
    if (latest?.token === result.token) return;
    latest = result;
    publish({ phase: 'registering', fingerprint: result.fingerprint });
    bind(result, false);
  }

  // Remove only this login's push address. Pairing remains active.
  async function removeAddress() {
    const result = await gateway.request<{ ok: boolean }>(
      'POST',
      '/v1/devices/push/disable',
      {},
      controller.signal,
    );
    if (result?.ok !== true) throw Error('Push removal failed');
    if (active()) deletePreference(registeredKey);
  }

  function disable(retrying = false) {
    if (!active() || disabling) return;
    disabling = true;
    if (!retrying) retryIndex = 0;
    reset();
    void native
      .clearDelivered(profile.deviceId)
      .catch(() => console.warn('Could not clear delivered notifications'));
    writePreference(key, 'pending-disable');
    publish({ phase: 'disabling' });
    pending = pending.then(async () => {
      try {
        if (!active()) return;
        await removeAddress();
        if (!active()) return;
        writePreference(key, '0');
        publish({ phase: 'off' });
      } catch (error) {
        if (active()) {
          publish({ phase: 'disableFailed' });
          scheduleRetry();
          onError(error);
        }
      } finally {
        disabling = false;
      }
    });
  }

  async function register(prompt: boolean, retrying = false) {
    if (!active() || registering || sending || disabling) return;
    if (!retrying) retryIndex = 0;
    const previous = readPreference(key);
    if (!prompt && previous === 'pending-disable') return disable(retrying);
    if (!prompt && !enabled()) {
      publish({ phase: 'off' });
      return;
    }
    if (prompt) writePreference(key, '1');
    reset();
    const attempt = generation;
    const isCurrent = () => active() && attempt === generation;
    registering = true;
    publish({ phase: 'registering' });
    try {
      const status = await native.permission(prompt);
      if (!isCurrent()) return;
      if (status !== 'allowed') {
        registering = false;
        publish({ phase: status === 'denied' ? 'denied' : 'needsPermission' });
        // Returning from Settings will register the current address again.
        if (readPreference(registeredKey) === '1') {
          pending = pending.then(async () => {
            if (!isCurrent()) return;
            try {
              await removeAddress();
            } catch (error) {
              if (isCurrent()) {
                scheduleRetry();
                onError(error);
              }
            }
          });
        }
        return;
      }
      listener = native.addListener('registration', (result) => {
        if (isCurrent()) receive(result);
      });
      timeout = setTimeout(registrationFailed, 15_000);
      await native.register();
    } catch {
      if (isCurrent()) registrationFailed();
    }
  }

  return {
    register: (prompt: boolean) => register(prompt),
    kinds,
    setKind(kind: MobileNoticeKind, allowed: boolean) {
      if (!active() || disabling || sending || registering || !enabled()) return;
      retryIndex = 0;
      writePreference(kindKey(kind), allowed ? '1' : '0');
      if (latest) {
        latest = { ...latest };
        publish({ phase: 'registering', fingerprint: latest.fingerprint });
        bind(latest, false);
      } else void register(false);
    },
    retryIfNeeded,
    disable: () => disable(),
    sendTest() {
      if (!active() || !latest || registering || sending) return;
      sending = true;
      publish({ phase: 'sending', fingerprint: latest.fingerprint });
      // Bind a rotated token before asking the host to send a diagnostic.
      bind(latest, true);
    },
    stop() {
      controller.abort();
      reset();
    },
  };
}
