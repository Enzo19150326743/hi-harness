import type { Identity } from '@hi-harness/secure-transport/client';
import {
  deleteDeviceToken,
  deleteHubDeviceIdentity,
  loadDeviceToken,
  loadHubDeviceIdentity,
  saveDeviceToken,
  saveHubDeviceIdentity,
} from './credentials';
import {
  clearScopedStorageForAccount,
  deleteSavedLogin,
  getMobileDatabase,
  listSavedLogins,
  loginId,
  upsertSavedProfile,
  type SavedRuntimeProfile,
} from './profiles';
import { forgetPush } from '../session/ios-push';
import type { MobileAppStateStore } from '../state/app-state';

function credentialKey(profile: SavedRuntimeProfile) {
  return 'hostId' in profile && profile.keyId
    ? profile.profileId + '.' + profile.keyId
    : profile.profileId;
}

export function loadCredential(profile: SavedRuntimeProfile) {
  return pending.then(() => readCredential(profile));
}

export async function alternativeLogin(
  current: SavedRuntimeProfile,
  profiles: readonly SavedRuntimeProfile[],
) {
  const methods = current.transportKind === 'hub' ? ['direct-e2ee', 'direct'] : ['hub'];
  for (const method of methods) {
    const candidate = profiles.find(
      (p) =>
        p.runtimeId === current.runtimeId &&
        p.accountId === current.accountId &&
        (p.transportKind ?? 'direct') === method,
    );
    if (candidate && (await loadCredential(candidate))) return candidate;
  }
  return null;
}

async function readCredential(profile: SavedRuntimeProfile) {
  return 'hostId' in profile
    ? loadHubDeviceIdentity(credentialKey(profile))
    : loadDeviceToken(profile.profileId);
}

function forgetCredential(profile: SavedRuntimeProfile) {
  return 'hostId' in profile
    ? deleteHubDeviceIdentity(credentialKey(profile))
    : deleteDeviceToken(profile.profileId);
}

// Serialize Keychain writes and their SQLite commits. A cancelled write must finish
// rolling back before a later login can read or replace the same device credential.
let pending: Promise<void> = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const result = pending.then(operation);
  pending = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

// Run on the same queue as key writes, but outside the login that replaced the key.
export function retryIdentityCleanup(): Promise<void> {
  return serialize(async () => {
    const db = getMobileDatabase();
    const retired = db.getAllSync<{ credential_ref: string }>(
      'SELECT credential_ref FROM retired_device_identities',
    );
    if (!retired.length) return;
    const inUse = new Set(
      listSavedLogins()
        .filter((p) => 'hostId' in p)
        .map(credentialKey),
    );
    for (const { credential_ref: key } of retired) {
      try {
        // Another saved route may still use this identity or have reclaimed it.
        if (!inUse.has(key)) await deleteHubDeviceIdentity(key);
        db.runSync('DELETE FROM retired_device_identities WHERE credential_ref = ?', [key]);
      } catch {
        // Keep the row for the next launch or foreground transition.
        console.warn('Device identity cleanup deferred');
      }
    }
  }).catch(() => {
    console.warn('Device identity cleanup unavailable');
  });
}

export function commitLogin(
  profile: SavedRuntimeProfile,
  credential: string | Identity,
  isCurrent: () => boolean,
  restoring: boolean,
) {
  return serialize(async () => {
    if (!isCurrent()) return false;
    const saved = listSavedLogins();
    const previous = saved.find((p) => loginId(p) === loginId(profile));
    const key = credentialKey(profile);
    const writeIdentity =
      typeof credential !== 'string' && (!previous || credentialKey(previous) !== key);
    const writeToken = typeof credential === 'string' && !restoring;
    const oldToken = writeToken && previous ? await loadDeviceToken(profile.profileId) : null;
    if (!isCurrent()) return false;
    if (writeIdentity) await saveHubDeviceIdentity(key, credential);
    if (writeToken) await saveDeviceToken(profile.profileId, credential);
    const retired =
      writeIdentity && previous && 'hostId' in previous ? credentialKey(previous) : undefined;
    let committed = false;
    try {
      if (!isCurrent()) return false;
      upsertSavedProfile(profile, retired);
      committed = true;
    } finally {
      if (!committed) {
        if (writeIdentity) await deleteHubDeviceIdentity(key);
        if (writeToken) {
          if (oldToken) await saveDeviceToken(profile.profileId, oldToken);
          else await deleteDeviceToken(profile.profileId);
        }
      }
    }
    if (previous && previous.deviceId !== profile.deviceId) forgetPush(previous);
    if (retired) void retryIdentityCleanup();
    return true;
  });
}

export function clearLogin(
  target: SavedRuntimeProfile,
  appState: MobileAppStateStore,
  remove: boolean,
) {
  return serialize(async () => {
    const saved = listSavedLogins();
    const current = saved.find((p) => loginId(p) === loginId(target));
    if (
      !current ||
      credentialKey(current) !== credentialKey(target) ||
      current.deviceId !== target.deviceId
    )
      return;
    const siblings = saved.filter(
      (p) =>
        p.runtimeId === target.runtimeId &&
        p.accountId === target.accountId &&
        loginId(p) !== loginId(target),
    );
    // A locked or temporarily inaccessible keystore is not proof of a missing login.
    const credentials = await Promise.allSettled(siblings.map(readCredential));
    const retainCache = credentials.some(
      (result) => result.status === 'rejected' || !!result.value,
    );
    const shared =
      'hostId' in target &&
      siblings.some((p) => 'hostId' in p && credentialKey(p) === credentialKey(target));
    forgetPush(target);
    if (!shared) await forgetCredential(target);
    if (remove) deleteSavedLogin(target);
    if (!retainCache) {
      clearScopedStorageForAccount(target.runtimeId, target.accountId);
      appState.clearAccountSession(target.runtimeId, target.accountId, {
        keepProfileForRelogin: !remove || siblings.length > 0,
      });
    }
  });
}
